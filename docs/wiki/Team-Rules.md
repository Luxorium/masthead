# Team rules

This page lists the rules of a Masthead team in 0.2.0 and where each one is enforced. The rules live in the `Conversation` class (`server/core/conversation.ts`), which implements the `TeamActions` interface the agents' tools call (`server/core/tools.ts`). Every change to an agent's life cycle goes through the state machine in `server/core/machine.ts`; [State machine](State-Machine.md) explains it. Two groups of rules have their own pages: [Slot scheduling](Slot-Scheduling.md) and [Thinking effort](Thinking-Effort.md).

## Tiers come from a team profile

A **team profile** (`TeamProfile` in `shared/protocol.ts`) is an ordered list of 1 to 5 tiers (`MAX_TIERS`). Index 0 is the lead's tier; an agent of tier *i* may start only tier *i + 1*; the last tier starts nothing (`childTierOf()`). Each tier (`TierSpec`) names its backend, model, label, effort ceiling, how many may run at once (`max`), whether it is lean, and a colour. Profiles are edited in the settings; see [Team profiles and settings](Team-Profiles-and-Settings.md).

- The built-in Claude profile (`claudeProfile()` in `server/settings/settings.ts`) keeps the 0.1.x tier ids: `lead` (Fable 5.2), `opus` (Opus 5.5), `sonnet` (Sonnet 5.5), `haiku` (Haiku 5.5). Tiers of every other profile have ids `<profile>:<index>`, from `<profile>:0`.
- A conversation is created on one profile (`Conversation.create(host, cwd, profileId)`): the one asked for, else the settings' `defaultProfile`, else the Claude profile. It is stored as `meta.profileId`. The lead gets that profile's first tier.
- The **lead** is the agent with no parent (`isLead()`: `info.parentId === null`), whatever its tier id. Each conversation has exactly one, created with it, named `alpha`.

```mermaid
flowchart TD
  P([The person]) <--> L["alpha — tier 0 (lead)<br/>one per conversation"]
  L -- spawn_agent --> O1["bravo — tier 1"]
  L -- spawn_agent --> O2["echo — tier 1"]
  O1 -- spawn_agent --> S1["charlie — tier 2"]
  S1 -- spawn_agent --> H1["delta — tier 3"]
  H1 -. "last tier: starts nothing" .- X[ ]
  style X fill:none,stroke:none
```

The rule "only the tier directly below" is enforced twice: an agent of the last tier gets no `spawn_agent`, `stop_agent` or `set_agent_effort` tools (`teamToolDefs()` builds them only when `childTier()` is not null), and `spawn()` returns "Error: <label> agents cannot start other agents." when there is no child tier.

Tier names shown to agents and people come from `Conversation.label(tier)`: the tier's `label`, or `modelLabel(model)` ("Opus 5.5") when it has none. A tier whose profile was deleted reads as switched off (`spec()` returns it with `max: 0`), so its agents still show and can be stopped, but none start.

A sub-agent's model is fixed when it is created (`newInfo()` copies it). The runtime re-reads the lead's model from its tier at each launch and on a settings change (`launch()` and `applySettings()` in `server/runtime/agent.ts`, using `Agent.isLead`: no parent), for every profile, while the tier stays on the lead's own program (`followsTierModel()`). An agent whose tier no profile lists any more keeps its own model and effort.

## Mixed teams

From 0.3.0 the tiers of one profile may run on different programs. Each agent's program is fixed when it is created: `newInfo()` copies the tier's `backend` into `AgentInfo.backend`, as it copies `model`, and `Conversation.backendId(agent)` reads it back (the tier's backend for an agent without one). A helper keeps its program when its tier is moved; so does a lead, together with its model. Older conversations get the field on load (`programOfTier()`, see [Team profiles and settings](Team-Profiles-and-Settings.md#mixed-teams)).

- **A tier whose program cannot be used now** (missing, too old, signed out): `spawn()` refuses with "Error: <label> agents cannot start: <Program> is not available on this computer. Do this work yourself or ask another agent, and tell the person if it matters.", naming the program (`host.backendLabel()`). Agents never get the person-facing reason (`host.backendProblem()`, with its install or sign-in steps), so they do not try to act on it. The rest of the team works.
- **Waking**: `message()` refuses to wake an agent that is not live when its own program cannot be used: 'Error: "X" cannot be woken: <Program> is not available on this computer. Do this work yourself or ask another agent.'.
- **Launching**: a launch that finds the agent's program gone (e.g. signed out while the agent waited for a slot) fails with the program's reason instead of the neutral "No agent backend is available" text (`Agent.noBackend()` in `server/runtime/agent.ts`): the person's notice keeps its install or sign-in step, the parent's report says only "<Program> is not available on this computer.".
- **Effort**: each tool lists the levels of the program it acts on (`spawn_agent` the child tier's, `set_agent_effort` those of every tier below), and `setAgentEffort()` refuses a level the target's program lacks. See [Thinking effort](Thinking-Effort.md#levels-per-backend).
- **`list_agents`** adds " on <Program>" after each agent's tier when the conversation's agents use more than one program.

## Names and titles

Names come from the radio alphabet in order of creation (`AGENT_NAMES`, `agentName()` in `shared/protocol.ts`): the lead is `alpha`, then `bravo`, `charlie`, … `zulu`, then `alpha-ii`, `bravo-ii`, … (shown as "Alpha II" by `displayName()`). `spawn()` takes `agentName(agents.size)` and moves on while that name is taken. The code comment: "Names are handed out in order, so the person can call any agent by a name they can say."

The parent gives a **title** instead: a few words on the job, cut to 60 characters, stored in `AgentInfo.title`. The lead's title is empty.

`find(name, relativeTo)` resolves a name: `parent` is the caller's parent, `lead` the lead, otherwise the name case-insensitively, then as a slug (so "Bravo " finds `bravo`).

## Limits per conversation

| Limit | Value | Where |
|---|---|---|
| Agents in one conversation | 200 (`MAX_AGENTS`) | `spawn()`: "Error: this conversation already has 200 agents. Reuse one with send_message." |
| Messages between agents | 1000 (`MAX_AGENT_MESSAGES`) | `message()` and an effort request to a parent (`setOwnEffort()`) both count and both refuse at the cap: "Error: this conversation has reached its limit of messages between agents." The counter is saved with the conversation. |
| Task text kept in `AgentInfo.task` | 400 characters (`TASK_PREVIEW`) | Only the stored preview is cut; the agent receives the full task as its seed. |
| Agents of a tier running at once | The tier's `max`, 0–12 (`MAX_PER_TIER`); the first tier of any profile is unlimited | The `Scheduler`, app-wide; see [Slot scheduling](Slot-Scheduling.md). `max` 0 switches the tier off: `spawn()` refuses ("Error: <label> agents are switched off in the settings. Do this work yourself."), queued agents of the tier fail, and a finished agent of the tier cannot be woken. |
| Run time of one piece of work | `maxRunMinutes`, 0 (off) to 1440 | The `Tick` event; see [State machine](State-Machine.md) row 21. Never the lead. |

## Starting an agent

`spawn_agent` (`title`, `task`, optional `effort` when the child tier's program has effort levels) calls `Conversation.spawn()`, which:

1. finds the child tier, and refuses if there is none, if its `max` is 0, if its program cannot be used now (see [Mixed teams](#mixed-teams)), at 200 agents, or for an empty task;
2. picks the name and cleans the title;
3. works out the starting effort (with automatic effort on, the `effort` argument or `low`, capped at the tier's ceiling; with it off, the ceiling);
4. creates the `Agent` with `owesReport: true` and the task as its seed, and stores `initial(false)` as its machine state (`queued`, owes a report);
5. adds a `task` inbound item to the new agent's transcript and calls `agent.start()`, which asks the scheduler for a slot;
6. returns at once, for example: 'Started Opus 5.5 agent "bravo" (Review the API layer) at low effort. Its report will arrive as a message when it finishes.' It adds " (queued: N may run at once)" when the tier is full or has a queue.

Walkthrough: [An agent starting another](Walkthrough-Starting-an-Agent.md).

## Reports

A **report** is a sub-agent's final message, delivered to its parent.

- An agent owes a report (`AgentState.owesReport`, mirrored in `Agent.owesReport`) from the moment it is spawned. When it is woken after finishing, `message()` and `userSend()` apply `Woken`; a message from another agent sets the debt again if the parent can receive a report (it is the lead, or live). A message from the person does not (`parentCanReceive: false`). An agent that is still live keeps the debt it has.
- When a sub-agent finishes (the machine's `finish()`), the `report` effect runs `Conversation.report()`: the parent gets an `inbound` item (`via: 'report'`) and, through `deliverTo()`, the text in `reportEnvelope()`: `<agent-report from="charlie" tier="sonnet" status="done"> … </agent-report>`. Envelope tags inside the text are escaped to `&lt;…`. An empty report reads "(The agent ended without writing a report.)".
- The text is what the agent said since it last took up work: the final text of every turn in that run, oldest first (`Agent.handleResult()` in `server/runtime/agent.ts`).
- A failed agent's report starts "The agent failed: <error>", followed by "Its last message:" and its text if it had one.
- A report is delivered only if the parent is the lead or live; otherwise it is dropped.
- An agent that ends without owing a report emits `childEndedQuietly`; the shell runs `settle(parent)`, which feeds the parent `ChildEnded { reported: false }`. A parent that was waiting on nothing else then goes `idle` (the lead) or finishes `done` with its last text.

The system prompt tells sub-agents their last message is their report (`systemAppend()` in `server/core/prompts.ts`). Walkthrough: [A report coming back](Walkthrough-Report-Coming-Back.md).

## Waiting

A sub-agent whose turn ends does not finish while something holds it: live children, an answer it waits for, background commands, or a usage-limit pause. It goes `waiting` and keeps its slot (except during a pause). The lead goes `waiting` the same way, or `idle` when nothing holds it. A sub-agent whose turn ends with an error fails at once and its children are stopped. The details, the usage-limit pause, the run-time limit and the 10-minute background cap are in [State machine](State-Machine.md).

## Waiting for an answer

Only a sub-agent can wait: the lead's `send_message` has no `wait` input. `message()` counts a wait only toward the asker's parent or the lead; otherwise the reply adds " (Not waiting: you can wait only for your parent or the lead.)". A counted wait adds " End your turn when you have nothing else to do; you resume when the answer arrives." and applies `Asked` to the asker.

- The recipient's envelope ends with '"charlie" is waiting for your answer: reply with send_message to "charlie".' When the recipient is the lead, a notice makes the question plain to the person: '"charlie" is waiting for an answer to this. You can also answer it yourself by messaging charlie directly.'
- The wait ends (`AnswerArrived`) when any message from the recipient arrives, or the person messages the asker.
- When the recipient's turn ends unanswered, `checkWaitsOn()` sends one reminder for all its waiters (notice "Reminded: "charlie" still waiting for an answer."). After that, a non-lead recipient's askers get 'No answer from "X"; carry on with your best judgment or report what you have.', and so they do at once when the person interrupted the recipient's turn or the recipient ends. The lead's askers keep waiting, because the lead may be asking the person.
- `info.waitingFor` holds the recipient's name for the page; `list_agents` shows "waiting for your answer" or "waiting for an answer from X". Waits live in memory only.

## Messaging

`send_message` calls `Conversation.message(from, to, text, wait)`:

- Any agent can message any agent in the conversation by name, including the lead and finished agents. It cannot message itself ("Error: that is you."), an archived helper (see below), an agent the person stopped ('Error: the person stopped "X"; only they can wake it.'), a finished agent of a tier that is off, or an agent that is not live on a program that cannot be used now ('Error: "X" cannot be woken: <Program> is not available on this computer. Do this work yourself or ask another agent.').
- A finished target is woken (`Woken`, then the message is delivered and its runtime resumes the session).
- The target gets an `inbound` item and the text in `messageEnvelope()`. When the sender is not the target's parent, the line 'To answer, use send_message to "X".' follows; a message from the parent gets none, because the report answers it.
- Messages to an agent paused at a usage limit are held and delivered in order when the pause ends.
- The reply is 'Delivered to "X" (status).', where status is the target's status before, "the lead", or "was done, now resuming". When the sender woke an agent that reports to someone else: ' Its report goes to "Y"; it answers you only with send_message.'

`list_agents` (`Conversation.list()`) gives one line per agent that is not archived: its status (with the activity when running; "paused until HH:MM (usage limit)"; "waiting on a background command for 4m"), "for 3m" while live or "ended 5m ago", context and cost when non-zero, effort, who started it, and its title. When the conversation's agents use more than one program, each line names the agent's program after its tier ("- bravo: <label> on Codex, …", the name from `host.backendLabel()`).

The person can type to any agent directly (`userSend()` with an `agentId`); the message goes in as a plain user message, not in an envelope, and passes a usage-limit pause.

## Who may ask the person

Only the lead talks to the person. It asks with the team tool `ask_person`, which `teamToolDefs()` gives to the lead only and `Conversation.ask()` checks again; it returns at once, the person sees a card, and their answer arrives as their message ([Permissions and questions](Permissions-and-Questions.md)). Since 0.3.0 Claude Code's own `AskUserQuestion` is disallowed for every agent. The runtime still opens each session with `canAskPerson: this.isLead` (`launch()` in `server/runtime/agent.ts`): the Codex backend answers a non-lead's `request_user_input` with no answers. Sub-agents' prompt says "You cannot ask the person anything. If you are blocked, ask "X" with send_message and wait: true." Tool approval requests are separate: any agent's tool use can raise one; see [Safety model](Safety-Model.md).

## Stopping

- `stop_agent` (`Conversation.stop()`) stops an agent the caller started or any agent below it (`isAncestor()`), with everything under it. It applies `Stop { by: 'agent' }`: no report, not marked, the target's parent is settled. Only agents with a child tier get the tool.
- The person stops one agent (`stopAgent()`) or everything (`stopAll()`). `Stop { by: 'person' }` marks agents that were working (`stoppedByPerson`), drops what was held for them, and reports `stopped` to a parent that was owed a report.
- Stopping the lead stops its subtree, interrupts its turn and ends its pause; the lead keeps its session and goes `idle` if nothing else holds it.

Walkthrough: [Stopping an agent](Walkthrough-Stopping-an-Agent.md).

## Archived helpers and tidying the team

A team compaction ("tidying the team") archives finished helpers the lead chose not to keep and compacts the memory of everyone who stays, the lead last. By default it starts by itself once about 10 helpers have finished (checked at the lead's turn ends, when reports arrive, when helpers end and every 2 minutes while the team works) or, between the lead's turns, once the lead's memory is past 70 % or the `compactTokens` setting (200k tokens by default), or at once when the person types `/compact`; since 0.3.0 a helper whose own memory is full also compacts between two pieces of work; with the setting "Tidy the team automatically" off, the person confirms on a card. Full flow: [Compact team](Compact-Team.md).

An archived helper is a finished helper that has left the team:

- the lead is never archived, nor a helper that is working;
- no agent can wake it: `send_message` returns 'Error: "X" is archived and cannot be woken. Read its chat with read_archive.'; `stop_agent` answers '"X" is archived (not running).'; `set_agent_effort` treats it as unknown;
- the person cannot message it either ('"X" is archived. Restore it from the archived helpers to message it.'), but may restore it, after which the usual rules apply;
- `list_agents` leaves it out and ends with a count: "N archived helpers: read their chats with read_archive.";
- every agent can read archived chats with `read_archive` (a list, or one chat a page at a time, optionally only lines with a word); with a name it also reads any other finished helper (done, stopped or failed), archived or not, but never the lead or a helper still working;
- its name stays taken, so a new agent never gets it.

## Effort

With automatic effort on, the lead starts at low and a sub-agent at the level its parent chose (low by default), capped at its tier's ceiling. The lead changes its own effort; the others ask their parent; any agent may set the effort of an agent below it. The machine resets an agent to low when a piece of work ends. Full rules: [Thinking effort](Thinking-Effort.md).

Related pages: [State machine](State-Machine.md) · [Compact team](Compact-Team.md) · [Source: core/conversation.ts](Source-Core-Conversation.md) · [Source: core/tools.ts](Source-Core-Tools.md) · [Source: core/prompts.ts](Source-Core-Prompts.md) · [Team profiles and settings](Team-Profiles-and-Settings.md)
