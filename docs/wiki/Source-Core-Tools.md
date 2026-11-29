# server/core/tools.ts

**Role:** defines the **team tools** an agent uses to work with the rest of its team (`send_message`, `list_agents`, `read_archive`, `compact_team`, `spawn_agent`, `stop_agent`, `set_effort`, `set_agent_effort`). Since 0.2.0 the definitions are written once and are **backend-neutral**: each is a `ToolDef` (`server/backends/types.ts`: `name`, `description`, `input` as a JSON Schema, and `run(input) → Promise<string>`), and each backend binds them its own way (see [Backend interface](Backend-Interface.md)):

- **Claude Code**: `mcpServer()` in `server/backends/claude/mcp.ts` turns the JSON Schemas back into zod shapes and serves the tools from an in-process MCP server named `masthead` (`alwaysLoad: true`), so the model sees them as `mcp__masthead__<name>`. A result whose text starts with `Error:` is marked `isError`. See [Claude backend](Source-Backend-Claude.md).
- **Codex**: dynamic tools; a result starting with `Error:` is returned with `success: false`. See [Codex backend](Source-Backend-Codex.md).
- **Fake backend** (tests): calls `run()` directly. See [Fake backend](Source-Backend-Fake.md).

Every call goes through the conversation, which enforces the tiers and limits. The file comment notes that descriptions are paid for on every request, so they are kept short.

## `TeamActions`

The interface the tools call. `Conversation` (`server/core/conversation.ts`) is the only implementation; every action returns the text the agent sees, starting with `Error:` when the call failed.

| Member | Purpose |
|---|---|
| `spawn(parent, title, task, effort)` | `spawn_agent` |
| `message(from, to, text, wait?)` | `send_message` |
| `list(viewer)` | `list_agents` |
| `stop(caller, name)` | `stop_agent` |
| `setOwnEffort(agent, level, reason)` | `set_effort` |
| `setAgentEffort(caller, name, level)` | `set_agent_effort` |
| `autoEffort()` | Whether automatic effort is on (decides the effort tools). |
| `label(tier)` | The tier's readable name, from its profile; used in the `spawn_agent` description with `withArticle()` from `server/core/prompts.ts` ("Start an Opus 5.5 agent"). |
| `childTier(tier)` | The tier an agent of `tier` may start, from its team profile; null for the last tier. |
| `compactTeam?(caller, keep, note)` | `compact_team` (optional; left out when not implemented) |
| `readArchive?(viewer, name?, page?, search?)` | `read_archive` (optional; left out when not implemented) |
| `lean?(tier)` | Whether agents of that tier run light (`TierSpec.lean`); `Conversation.lean()` reads the conversation's own tier spec. When true, `spawn_agent`'s description says so. |
| `caps?(agent)` | The agent's backend capabilities (`efforts`); all levels when not given. |
| `wait?(agent, seconds)` | `wait` (optional; left out when not implemented). Resolves with the text of why it ended. |
| `waitMax?(agent)` | The longest `wait` for the agent's backend: `WAIT_MAX_SECONDS`, 900. |

What each action checks and replies is on [server/core/conversation.ts](Source-Core-Conversation.md#teamactions-implementation).

## Private helpers

- `str(min, max, description?)`: a string schema with `minLength` / `maxLength`, and a `description` when given.
- `object(properties, required)`: an object schema with `additionalProperties: false`.
- `s(v)`: reads an argument as a string, `''` if it is not one. A guard only: the schema already says what it must be.

## `teamToolDefs(agent, team)`

Builds the tool list for one agent. Inside it:

- `child = team.childTier(agent.tier)`; `isLead` = `agent.info.parentId === null`.
- `levels`: the backend's effort levels (`team.caps?.(agent)?.efforts`, else all of `EFFORTS`), kept only if they are in `EFFORTS`, so there is never a `max` level.
- `effort(description?)`: an enum schema over `levels`; `level(v)` returns `v` if it is one of `levels`, else `undefined`.
- `add(name, description, input, run)`: pushes a `ToolDef` whose `run` passes the raw input (or `{}`) to the handler.

| Tool | Who gets it | Input | Calls |
|---|---|---|---|
| `send_message` | everyone | `to` (1–80 characters), `message` (1–20,000); for sub-agents also `wait` (boolean) | `team.message(agent, to, message, wait === true)` |
| `list_agents` | everyone | none | `team.list(agent)` |
| `wait_for_news` | everyone, when `team.wait` exists (the lead too) | `seconds` (integer from 1 to `waitMax`, required) | `team.wait(agent, seconds)` |
| `read_archive` | everyone, when `team.readArchive` exists | `name` (1–80), `page` (integer ≥ 1), `search` (1–100); all optional | `team.readArchive(agent, name, page ?? 1, search)` |
| `compact_team` | the lead only, when `team.compactTeam` exists | `keep` (required: up to 100 items, each `{ name (1–80, required), why (0–200) }` or a bare name string (1–80), because leads often send a plain list of names), `note` (0–500) | `team.compactTeam(agent, keep, note)`, with a bare name read as `{ name, why: '' }` |
| `spawn_agent` | agents whose tier has a child tier | `title` (1–60), `task` (1–60,000), `effort` (only if the backend has effort levels) | `team.spawn()`, with an unknown effort read as left out |
| `stop_agent` | agents whose tier has a child tier | `name` (1–80) | `team.stop()` |
| `set_effort` | everyone, when automatic effort is on and the backend has effort levels | `level`, `reason` (1–500) | `team.setOwnEffort()`, or "Error: unknown effort level." |
| `set_agent_effort` | as `set_effort`, and only with a child tier | `name` (1–80), `level` | `team.setAgentEffort()`, or "Error: unknown effort level." |

The tool descriptions, as the model reads them:

- **`send_message`**: "Send a short message to another agent in this conversation by name, e.g. "charlie" ("lead" and "parent" also work). A finished agent resumes with its context to read it. Use it to ask a question, pass on a finding or answer a message. It returns once delivered; any answer arrives later as a message." The `wait` input: "You need the answer to continue: end your turn and you resume when it arrives. Parent or lead only".
- **`list_agents`**: "List the agents in this conversation: name, tier, status, effort, who started each and its task."
- **`wait_for_news`**: "Wait up to "seconds" for something outside the team, e.g. a build, a deploy or a set time; use it instead of sleep. Returns early, saying why, when a message, a report or the person reaches you, or one of your background commands ends. To wait only for reports or the person, end your turn instead: you are woken." The clause ", or one of your background commands ends" is left out when the backend's `caps.background` is false (Codex). `seconds`: an integer from 1 to the maximum, required.
- **`read_archive`**: "Read a finished or archived helper's chat by name, a page at a time. No name: the archived helpers and their reports." A finished helper is one that is done, stopped or failed, archived or not; never the lead or a working helper. `search`: "Only lines with this word".
- **`compact_team`**: "When asked to tidy the team: name the finished helpers to keep and why. The rest are archived; their chats stay readable." `keep`: "Names, or {name, why}". `note`: "One line for the person". The lead has the tool all the time; calling it when no tidying was asked returns "Error: nobody asked to tidy the team now." See [Compact team](Compact-Team.md).
- **`spawn_agent`**: "Start a <label> agent on a task. It knows only what you write in "task". It is given the next name from the phonetic alphabet (bravo, charlie, …); the reply tells you which. Returns at once; the agent's report arrives later as an <agent-report> message." When `team.lean?.(child)` is true it adds " It has no connected services (the person's MCP servers and connectors)." `title`: "A few words on its job, shown to the person, e.g. "Review the API layer"". `task`: "Everything the agent needs: goal, paths, constraints, what to send back". `effort`: "Thinking effort to start at. Leave out for low; raise only for work that needs careful reasoning".
- **`stop_agent`**: "Stop an agent you started, or one started below it, together with everything under it. Only for work that is no longer wanted: a stopped agent sends no report. Never use it to wait for or collect a result."
- **`set_effort`**: for the lead, "Change your own thinking effort from your next step on. Low is right for most work. Raise it when the task needs careful multi-step reasoning, subtle debugging or a design decision, or when you catch yourself making mistakes; lower it again afterwards. Change it at the start of a piece of work, not repeatedly." For others, "Ask to change your own thinking effort. Low is right for most work. Lowering applies at once. Raising needs the approval of the agent that started you: this sends the request and returns; keep working at your current level. If approved, the new level applies by itself from your next step; no message is sent. list_agents shows your current effort." `reason`: "One sentence on why".
- **`set_agent_effort`**: "Set the thinking effort of an agent you started, or of one started below it. Use it to approve or adjust an effort request, or to raise or lower effort as the work changes."

## `send_message` and `wait`

Only sub-agents get the `wait` input; the lead's schema has just `to` and `message`, because the lead is never left waiting for an answer. `Conversation.message()` then decides whether the wait counts: only a sub-agent may wait, and only for its **parent or the lead**, who are bound to see the question. If it counts, the sender gets an answer hold in its machine state (see [server/core/machine.ts](Source-Core-Machine.md)), the target's envelope gets the `'wait'` hint (see [server/core/prompts.ts](Source-Core-Prompts.md#messageenvelopefrom-tier-text-hint)), and the reply ends "End your turn when you have nothing else to do; you resume when the answer arrives." A wait for anyone else is not honoured: the message is still delivered and the reply ends "(Not waiting: you can wait only for your parent or the lead.)" This `wait` input is not the `wait_for_news` tool, which is described below.

## The wait tool

The wait tool (`wait_for_news`) lets an agent wait for something outside the team (a build, a deploy, a set time) instead of using `sleep`. It returns early when something reaches the agent. It is named `wait_for_news`, not `wait`, because Codex 0.172.0 has a top-level `wait` tool for exec cells that shadows a dynamic tool of the same name (`failed to parse function arguments: missing field cell_id`). The rules and the texts it returns are in [Source-Core-Conversation](Source-Core-Conversation.md#the-wait-tool-and-parking).

- **Schema**: `{ seconds: integer, minimum 1, maximum: waitMax }`, required `seconds`. Nothing else.
- **The cap**: `WAIT_MAX_SECONDS = 900` in `server/core/wait.ts`. `Conversation.waitMax()` returns it for every backend. The schema's maximum is `team.waitMax` (a literal 900 in `tools.ts` only when a `TeamActions` gives none). `Conversation.wait()` clamps a larger value.
- **Measured at 900 s** (live on both programs; section 6 of the 0.3.0 design, `docs/plans/0.3.0/waiting-and-limits.md`):
  - Claude Code 2.1.332 (Agent SDK 0.3.332, in-process MCP server with Masthead's timeout of 20 minutes): started 2.1 s, returned 902.2 s, turn ended normally.
  - Codex 0.172.0 (dynamic tools, no timeout set by Masthead): started 3.8 s, returned 903.9 s, turn ended normally.
- **Measured, the same version**: Claude Code 2.1.332 blocks a foreground `sleep 30` itself ("Blocked: sleep 30 followed by … use Monitor with an until-loop … or run_in_background"). Older versions did not. Use the tool instead of `sleep`.
- **Timeout**: `mcpServer()` (`server/backends/claude/mcp.ts`) passes `timeout: TEAM_TOOL_TIMEOUT_MS` (20 minutes, `server/backends/types.ts`) to the in-process server. It overrides a `MCP_TOOL_TIMEOUT` the person may have set, so a shorter limit cannot cut a wait short.
- **Background clause**: the description names background commands only for backends that report them (`caps.background`: Claude Code yes, Codex no). On Codex no background command wakes a wait.

## Callers

`Conversation.tools(agent)` returns `teamToolDefs(agent, this)`; `Agent.launch()` (`server/runtime/agent.ts`) gets it through its private `toolsForSession()` (which also records the names in `teamTools`) and passes it as the session's `tools` to `backend.open()`. The list is built once per launch.

## Two layers of enforcement

`teamToolDefs()` leaves out the tools an agent may not use, so the model never sees them. The `Conversation` methods check again anyway (tier, ancestry, limits, settings), because the tool list is fixed when a process launches while the settings can change afterwards. For example, if automatic effort is switched off while an agent is running, the agent still has `set_effort`, but calling it returns "Error: automatic effort is switched off in the settings."

## Tests

`test/prompts.test.ts` ("tools: one neutral definition per agent; spawn only with a child tier; effort tools only with levels" and "tools: compact_team accepts plain names as well as {name, why}"). The actions behind the tools are tested in `test/conversation.test.ts` (`compact_team` and `read_archive` in the "compact: …", "auto: …" and "archived helpers …" tests). `wait` is tested in `test/waiting.test.ts` (tests named "wait: …") and live in `test/waiting.live.ts` (see [Live tests](Live-Tests.md)). Read for this page, not run.

## Related pages

[Team rules](Team-Rules.md) · [Compact team](Compact-Team.md) · [server/core/conversation.ts](Source-Core-Conversation.md) · [server/core/prompts.ts](Source-Core-Prompts.md) · [Backend interface](Backend-Interface.md) · [Thinking effort](Thinking-Effort.md)
