# Team rules

This page lists the rules of a Masthead team in 0.3.0 and where each one is enforced. The rules live in the `Conversation` class (`server/core/conversation.ts`), which implements the `TeamActions` interface the agents' tools call (`server/core/tools.ts`). Every change to an agent's life cycle goes through the state machine in `server/core/machine.ts`; [State machine](State-Machine.md) explains it. Two groups of rules have their own pages: [Slot scheduling](Slot-Scheduling.md) and [Thinking effort](Thinking-Effort.md).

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
| Messages between agents | The message guard: `messageRateLimit` (default 200) in the whole chat in a minute, `messageLoopLimit` (default 100) between the same two agents in 10 minutes; 0 switches either off | `message()` and an effort request to a parent (`setOwnEffort()`) go through `guardMessage()`; reports never do. See [Message guard](#message-guard). The 0.2.x cap of 1,000 is gone: the counter (`agentMessages`) is still kept and saved, never enforced. |
| One `wait_for_news` | 1 to 900 seconds (`WAIT_MAX_SECONDS`) | `Conversation.wait()` clamps `seconds`; see [The wait tool](#the-wait-tool). |
| Waiting on background commands alone | `backgroundWaitMinutes`, 0 (no limit, the default) to 1440 | The `Tick` event ends such a helper only when the setting is above 0; see [Background commands](#background-commands). |
| Task text kept in `AgentInfo.task` | 400 characters (`TASK_PREVIEW`) | Only the stored preview is cut; the agent receives the full task as its seed. |
| Agents of a tier running at once | The tier's `max`, 0–12 (`MAX_PER_TIER`); the first tier of any profile is unlimited | The `Scheduler`, app-wide; see [Slot scheduling](Slot-Scheduling.md). `max` 0 switches the tier off: `spawn()` refuses ("Error: <label> agents are switched off in the settings. Do this work yourself."), queued agents of the tier fail, and a finished agent of the tier cannot be woken. |
| Run time of one piece of work | `maxRunMinutes`, 0 (off) to 1440 | The `Tick` event; see [State machine](State-Machine.md) row 21. Never the lead. Time on an approval card, in `wait_for_news` or between turns does not count: [the run clock](State-Machine.md#the-run-clock). |

## Message guard

`MessageGuard` (`server/core/guard.ts`) replaces 0.2.x's fixed cap of 1,000 messages a chat. `Conversation.guardMessage()` calls `check(from, to)` before a message between agents (`message()`) and before an effort request to a parent (`setOwnEffort()`). Reports are never counted or refused: they are how work ends.

- **Loop:** more than `messageLoopLimit` messages between the same two agents, either way, within 10 minutes (`LOOP_WINDOW_MS`) stops that pair. It stays stopped until the person presses Allow more: a loop does not end by itself. Other pairs are not touched.
- **Rate:** more than `messageRateLimit` messages between agents in the whole chat within one minute (`RATE_WINDOW_MS`). A throttle: messages over the budget are refused until the minute rolls on.
- Only messages that pass are counted. 0 switches a check off, and what it had tripped is cleared at the next message.
- **Why 200 and 100:** in real use of 0.2.1 the busiest pair sent 40 messages in 10 minutes and the busiest chat 78 in a minute; the defaults are over twice that (`MESSAGE_RATE_LIMIT`, `MESSAGE_LOOP_LIMIT` in `server/settings/settings.ts`).

The agent refused reads, for a loop, 'Error: Masthead stopped passing messages between "bravo" and "charlie": 101 in 10 minutes looks like a loop. Do not send it again; put what you need in your report, or end your turn. The person was asked whether to allow more.', and for the rate, 'Error: agents in this chat sent more than 200 messages in a minute, so Masthead is holding messages back. Wait a minute or end your turn; put what you need in your report. The person was told.'

The person is told once per trip: a notice in the lead's chat, and a card (`GuardCard.svelte`) with what happened, how many messages were held back and **Allow more**. Allow more sends `allow_messages`; `allowMoreMessages()` clears every trip and doubles, for this chat only, the limit of each kind that tripped (up to 64 times the setting, `MAX_FACTOR`). It needs the approve role or more: this computer, full and approve devices may send it; a read-only device sees the card without the button and the server refuses the message. A rate trip stays on the card until Allow more; later refusals add to its count.

Trips, counts held back and the chat's doubled limits are saved in `meta.messageGuard` (at most 10 looping pairs by name). The rolling windows are memory only: a restart starts them afresh.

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

A sub-agent whose turn ends does not finish while something holds it: live children, an answer it waits for, background commands, or a usage-limit pause. It goes `waiting`. A sub-agent waiting only on its helpers or an answer gives its working place to others (it **parks**) unless the setting `parkWhileWaiting` is off; it asks for the place back before it works again. See [Parking](Slot-Scheduling.md#parking). The lead goes `waiting` the same way, or `idle` when nothing holds it. A sub-agent whose turn ends with an error fails at once and its children are stopped. The details, the usage-limit pause and the run-time limit are in [State machine](State-Machine.md).

### The wait tool

The wait tool, `wait_for_news` (every agent, both programs), waits up to `seconds` (1 to 900) for something outside the team, such as a build, a deploy or a set time, instead of `sleep`. While an agent is inside a shell call nothing reaches it; `wait_for_news` returns as soon as something does. It is not called `wait` because Codex has a tool of its own by that name, which hides a team tool with the same name ([Codex backend](Source-Backend-Codex.md)). `Conversation.wait()`:

- returns early, saying why, when a message or report is delivered to the agent, the person writes to it, or (Claude Code only) one of its background commands ends: 'A report from "charlie" arrived.', 'A message from "charlie" arrived.', 'The person wrote to you.', 'A background command of yours ended.';
- returns at once when something was delivered after the agent's current step began, adding " before you called wait_for_news";
- otherwise ends with "Waited 30 s; nothing arrived.";
- returns "Error: you are already waiting." for a second wait, and "The wait was cancelled." when the turn, the process or the agent ends first.

The agent stays `running` (phase) and the run clock stops. A sub-agent with no background work and no approval card open parks during the wait, and takes its place back before the tool returns. `AgentInfo.waitUntil` holds when the wait ends, for the page ("Waiting · until 14:05").

### Background commands

A helper that has ended its turn and waits only on its own background commands keeps its process and its working place: Claude Code starts a turn by itself when a command ends, which Masthead cannot hold back, so it is never parked. Its report comes when the command ends.

- Its parent sees a line at once: '"bravo" has finished its turn but is waiting on a background command; its report comes when that ends.'
- After 10 minutes (`BACKGROUND_TELL_MS`) the parent is told once, as a message it reads, if it can still receive a report: '"bravo" ended its turn 10 minutes ago, but a background command it started is still running; its report comes when the command ends. To have it report sooner, message it; if the command is no longer needed, stop it with stop_agent.' (`tellBackgroundLong()`). Never again for the same piece of work.
- By default nothing is ended for waiting on a background command. With `backgroundWaitMinutes` above 0 the helper is finished after that many minutes, with its last text and "A background command was still running when Masthead closed this agent." ([State machine](State-Machine.md) row 22).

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
- Messages to an agent paused at a usage limit are held and delivered in order when the pause ends. A message to a parked agent waits in its backlog until it has its working place back ([Parking](Slot-Scheduling.md#parking)).
- The message guard may refuse it first ([Message guard](#message-guard)). A message ends a `wait_for_news` the target is in.
- The reply is 'Delivered to "X" (status).', where status is the target's status before, "the lead", or "was done, now resuming". When the sender woke an agent that reports to someone else: ' Its report goes to "Y"; it answers you only with send_message.'

`list_agents` (`Conversation.list()`) gives one line per agent that is not archived: its status (with the activity when running; "paused until HH:MM (usage limit)"; "waiting on a background command for 4m"; "waiting (wait_for_news) until 14:05"; ", not holding a working place" for a parked agent), "for 3m" while live or "ended 5m ago", context and cost when non-zero, effort, who started it, and its title. For an agent that can start helpers, the first line counts the working places of that level across all chats (`placesLine()`): "Places for Sonnet 5.5 agents: 3 of 4 working, 2 queued, 1 waiting without one (all chats)." (the queued and waiting parts only when not 0). When the conversation's agents use more than one program, each line names the agent's program after its tier (`host.backendLabel()`).

The person can type to any agent directly (`userSend()` with an `agentId`); the message goes in as a plain user message, not in an envelope, and passes a usage-limit pause.

## Commands typed in the message box

0.3.0, `server/core/commands.ts`. The person can type an agent program's own command or skill in the message box. Because every start, message and effort change goes through Masthead's team, a message that names one is checked on the server before it is sent (`App.checkCommand()` in `send`, for the program of the agent it goes to; [Source-App](Source-App.md#checkcommandbackend-cwd-text)). A refused message is not sent: the tab gets a `refused` error with one line, "/name isn’t available in Masthead. " and the reason, and the page puts the text back in the box. The `/` menu offers only what passes ([the menu](#the-menu-menucommands)).

**How a program runs commands** (`prefixOf()`): Claude Code (and the fake) runs `/name` when it is the first word of the message; Codex runs a skill named as `$name` anywhere in the text (Codex 0.172, seen live; `/name` is only text to it). Any other program runs none. The name must be followed by a space or the end, so a path such as `/home/me/x` is not a command.

**Which row a typed name runs** (`resolveCommand()`, as sdk.d.ts describes `SlashCommand.builtin`): a built-in row of that name, then any row of that name, then a row that has it as an alias. So the person's own command that shares a built-in's alias (their own `/new`, an alias of `/clear`) runs and passes, and one named exactly like a built-in (their own `/clear`) is hidden by the built-in: refused and left out of the menu.

**What passes:**

- The person's own skills and commands (user, project and plugin), with any arguments. On Codex, skills of scope `user`, `admin` and `repo`.
- On Claude Code, the built-ins in `ALLOW`: `/init`, `/code-review` (alias `/review`), `/context`, `/usage` (aliases `/cost`, `/stats`). Each was tried live with Haiku through the Agent SDK (Claude Code 2.1.332): `/init` and `/review` run as normal turns whose tool use goes through the usual approvals; `/context` and `/usage` only report, at no cost. `/code-review` or `/review` with the word `ultra` (a paid cloud review) or `max` (Masthead has no max) is refused: "/code-review ultra and max aren’t available in Masthead. Leave the level out, or use low, medium, high or xhigh."
- A name the program does not know and `REFUSE` does not name: the program answers for itself.

**What is refused** (`REFUSE`, and the reason shown):

| Group | Claude Code names | Reason shown |
|---|---|---|
| Model, effort and speed | `model`, `effort`, `fast`, `advisor` | Masthead sets each agent’s model, effort and speed. Change them in Settings. |
| Permissions and settings | `permissions`, `allowed-tools`, `auto-mode-setup`, `fewer-permission-prompts`, `sandbox`, `add-dir`, `update-config`, `config`, `settings`, `hooks`, `plan` | Masthead decides what agents may do. Change it in Settings. |
| Sign-in, plans and billing | `login`, `logout`, `usage-credits`, `extra-usage`, `upgrade`, `privacy-settings`, `design`, `design-consent`, `design-revoke`, `design-sync`, `ultrareview`, `passes`, `feedback`, `bug`, `install-slack-app` | Sign-in, plans and billing stay in the agent program itself. |
| The session itself | `clear`, `reset`, `new`, `resume`, `continue`, `branch`, `fork`, `rewind`, `checkpoint`, `rename`, `name`, `color`, `autocompact`, `export`, `exit`, `quit`, `goal`, `focus`, `output-style`, `debug`, `reload-plugins`, `reload-skills`, `btw`, `recap` | Masthead looks after each agent’s session itself. |
| `/compact` to a helper, with a picture, or as a new chat's first message | `compact` (on any program that lists it) | To tidy the team, send /compact on its own to the main assistant. (On its own to the lead, `/compact` is Masthead's own team tidy-up and is not checked; see [Compact team](Compact-Team.md).) |
| Starting agents | `agents`, `list-agents`, `peers`, `batch`, `deep-research`, `workflow-authoring`, `__remote-workflow`, `workflow-launch-exec`, `tasks`, `bashes`, `send-to-project`, `teleport`, `remote-control`, `rc`, `remote-env` | Only Masthead starts agents, through its team. |
| Scheduling | `loop`, `proactive`, `schedule`, `routines` | Masthead does not let agents schedule work for later. |
| The program's own screens | `theme`, `vim`, `statusline`, `keybindings`, `help`, `status`, `memory`, `skills`, `release-notes`, `stickers`, `mobile`, `skill-doctor`, `insights` | It needs the agent program’s own screen. |
| Changes to this computer's setup | `doctor`, `checkup`, `ide`, `heapdump`, `import`, `terminal-setup`, `mcp`, `plugin`, `plugins`, `install-github-app`, `plugin-authoring`, `run-skill-generator` | It changes this computer’s setup. Run it in the agent program itself. (`/doctor` was seen running shell checks unasked, `/ide` installing an editor extension.) |
| Not yet vetted | `dataviz`, `verify`, `simplify`, `claude-api`, `run`, `security-review`, `team-onboarding`, `claude-approvals` | Masthead passes on your own commands and skills, and only a few of the program’s own. |

Codex's own (`system`) skills at the time are refused when named with `$`: `create-statusline` (screen), `skill-installer` and `skill-creator` (this computer's setup), `imagegen` and `openai-docs` (not vetted), `review-agent` (starting agents).

**Built-ins not in either list.** The program's list marks its own commands (`builtin`), so any other built-in, such as one a later Claude Code adds, is refused until it is vetted, with the "not yet vetted" reason. The names above still refuse when the list is not known yet.

**When the list is due for discovery.** If the message may name a command, `ComposerCommands.prepare()` waits up to ten seconds for a list from the target program in this folder. Subsequent sends to the chat stay in order. If discovery fails, the last successful list supplies built-ins only and the fixed `REFUSE` names still apply. Unknown names go through as ordinary text. Opening the `/` menu can start the same discovery before sending.

**Only the person's messages are checked.** A message from another agent reaches a Claude Code agent inside an `<agent-message>` envelope, so it never starts with a command. Codex runs a `$name` anywhere in the text, and messages, tasks and reports between agents are not checked, so an agent could name a Codex skill in a message to a Codex agent (read from the code, not tried).

### Nothing in front of a command: `startsWithCommand()`

Claude Code runs a command only when it is the very first thing in the message. So when the person's
text starts with a name the agent's program runs (`startsWithCommand(backendId, text, list)`: the
leading `/name` resolves in the program's list for the folder; before the list is known, only the
built-ins in `ALLOW` count), Masthead puts nothing in front of it: the "sent while answering" line,
the tidy hint, the restart note (`Conversation.userSend`), the post-compaction note and the effort note (`Agent.userMessage`)
wait for the next message. The conversation asks the app (`ConversationHost.isCommand`, answered by
`ComposerCommands.isCommand` from the lists it already has; no new ask).

Any other text that starts with `/` is ordinary text: a path such as `/home/me/notes.md is out of date`
(a `/` inside the first word) or a word that is no command, such as `/tmp looks full`. It is neither
refused nor held back, and gets the usual lines. Seen live with Claude Code 2.1.332 on Haiku: both
reach the model as text (no "unknown command"), and the lead answers them. Codex treats `/` as text
anyway (`test/composer.test.ts` checks the text reaches `turn/start` unchanged).

A skill or command added while an agent's session is running is listed in the menu (the list is asked
of a new short-lived Claude Code), but that running session loads skills only when it starts, so it
may answer that it does not know it until it next starts (seen live). Masthead does not pass
`/reload-skills` (it changes the session).

### The menu: `menuCommands()`

What the `/` menu offers for an agent on a program: exactly what `commandRefusal()` lets through. For each name (case-insensitive, first row wins) it takes the row a typed name runs (`resolveCommand()`), so a person's command hidden by a refused built-in is left out; names starting with `__` are left out. The person's own come first, then the allowed built-ins, each sorted by name. Each becomes an `AgentCommand` (`insert` is `/name` or `$name`); the description and hint are made one line, cut at 160 characters. Masthead's own `/compact` is added by the page, for the lead of a chat that has started.

Tested in `test/composer.test.ts` (the "commands: …" tests).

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
