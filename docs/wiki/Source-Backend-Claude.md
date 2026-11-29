# server/backends/claude/

**Role:** the Claude Code backend. One Agent SDK `query()` per session, driven in streaming-input mode, with its messages translated into the neutral events of [the backend interface](Backend-Interface.md). It decides nothing about when an agent's work is over; it only reports. The behaviour is carried over from 0.1.4's `server/agent.ts`.

> Updated for 0.3.0-beta.1 on branch `work/agent-scopes` (2026-11-28): starting the process through `startProgram()` (in a systemd scope when the spec has one), the service variables left out, the out-of-memory outcome on an unexpected end, read from the code; after merging `next` (`AskUserQuestion` turned off in favour of `ask_person`; then the memory window and the 64-id cap on consumed messages), the `session.ts` line numbers were recomputed from the merged source. Claude Code in a scope was run with `test/scopes.live.ts` (Linux, systemd 262, Haiku), including a helper killed for memory under a 1 GB limit.

| File | Contents |
|---|---|
| `session.ts` | `ClaudeBackend`, `ClaudeBackendOptions`, `ClaudeSession`, `Channel`, `DISALLOWED`, `CONSUMED_LIST_CAP`, `MISSING_SESSION`, `CLAUDE_CAPS`, `toolResultText` |
| `mcp.ts` | The in-process MCP server holding the team tools: `MCP_NAME`, `zodShape`, `mcpServer` |
| `commands.ts` | What a message starting with `/name` runs (0.3.0): `claudeCommands`, `fromSdk`, `LIST_TIMEOUT_MS` |
| `env.ts` | Finding Claude Code (`claudeCandidates`, `resolveShim`, `locateClaude`, `findClaude`, types `ClaudeInfo` and `FindDeps`) and the environment it runs in (`agentEnv`) |

## `session.ts`

### `Channel<T>` (line 26)

An async queue used as the session's input stream. `push()` adds an item (ignored once closed), `close()` ends the stream after the items already queued.

### `ClaudeBackend` (line 126)

`id = 'claude-code'`, `label = 'Claude Code'`, `caps = CLAUDE_CAPS` (line 73; table on [the interface page](Backend-Interface.md#capabilities-per-backend)). Options (`ClaudeBackendOptions`): `path`, `version`, `error` as found by `findClaude()` at start-up; `find` (a function that looks for Claude Code again; the registry passes `findClaude` on a real start); and for tests `treeDeps` and `query`.

- `detect()` calls `find` each time when it was given, so "Check again" finds a Claude Code installed later; without `find` (tests that hand in a fixed `claude`) it reports what it was given. `available` needs a path and no error (a binary whose `--version` fails is not usable). `signedIn: null`.
- `models()` returns `[]` (the code comment says it is to be filled from `Query.supportedModels()` in a catalogue step; the tiers name their models directly).
- `open()` returns a `ClaudeSession`.
- `commands(cwd)` (0.3.0, line 154): `claudeCommands(path, cwd, query)` from [commands.ts](#commandsts); tests that hand in a fake `query` get their list from it.

### `ClaudeSession` (line 162)

The constructor calls `query({ prompt: channel, options })`. If that throws, `ended` resolves at once and `exited({ failure })` is sent in a microtask. Otherwise `ended` is the promise of `consume()`, which reads every SDK message.

#### Options (`options()`, line 206)

| SDK option | Value |
|---|---|
| `model`, `effort`, `cwd` | From the spec. |
| `env` | `{ ...agentEnv(), ...spec.env }`. |
| `pathToClaudeCodeExecutable` | The path found, if any. |
| `mcpServers` | `{ masthead: mcpServer(spec.tools) }`. |
| `mcpServersDelivery` | `'argv'`. The option only affects servers Claude Code runs or connects to; in-process servers are not affected (`sdk.d.ts`). Leaving it unset makes the SDK print a deprecation warning when Claude Code is started through `pathToClaudeCodeExecutable` or `spawnClaudeCodeProcess`; `'initialize'` needs a Claude Code at least as new as the SDK's bundled one. |
| `allowedTools` | `['mcp__masthead']`. |
| `disallowedTools` | `DISALLOWED`, the same for every agent. The spec's `canAskPerson` is not read here. |
| `includePartialMessages` | `true` (needed for drafts and usage). |
| `thinking` | `{ type: 'adaptive', display: 'summarized' }`. |
| `strictMcpConfig` | `spec.lean`: lean agents load only Masthead's own tools, not the person's MCP servers. |
| `settings` | Only when the spec has `memoryWindow` (the lead, while automatic tidying is on): `{ autoCompactWindow: max(100,000, memoryWindow) }`, rounded. See [The memory window](#the-memory-window-autocompactwindow). |
| `systemPrompt` | The `claude_code` preset with `spec.instructions` appended. |
| `canUseTool`, `stderr`, `spawnClaudeCodeProcess` | The session's own handlers (below). |
| `resume` | When the spec has one. |
| `additionalDirectories` | `spec.dirs` when it has any (the conversation's scratch folder), so the agent may use it without asking. |
| `permissionMode` | Unless the spec says `'inherit'`; `bypassPermissions` also sets `allowDangerouslySkipPermissions`. |

`DISALLOWED` (line 53): `Agent`, `Task`, `Workflow`, `SendMessage`, `ListAgents`, `EnterPlanMode`, `ExitPlanMode`, `EnterWorktree`, `ExitWorktree`, `ScheduleWakeup`, `CronCreate`, `CronDelete`, `CronList`, `RemoteTrigger`, `SendToProject`, `SendToProjectContext`, `PushNotification`, and since 0.3.0 `AskUserQuestion`: tools that would bypass Masthead's team or start work later or elsewhere, or that it has no screen for. The lead asks the person with Masthead's own `ask_person` instead (`mcp__masthead__ask_person`, see [server/core/tools.ts](Source-Core-Tools.md#ask_person-servercoreaskts)), which works the same on every backend, does not block the turn and survives a restart.

#### Starting the process (`spawnProcess`, line 252)

Through `spawnClaudeCodeProcess` Masthead starts Claude Code itself with `startProgram(command, args, { cwd, env, stdio }, spec.scope, treeDeps)` from [scoped.ts](Backend-Interface.md#serverbackendsscopedts). Without `spec.scope` that is exactly `spawnTree()` from [proctree.ts](Backend-Interface.md#serverbackendsproctreets), so a stop ends the commands it started too. With a scope (Linux, Masthead as a systemd user service, 0.3.0) Claude Code runs inside its own systemd scope, through `systemd-run`, and falls back to the old start if the scope cannot be made within 3 s. The environment is the SDK's with `withoutServiceVars()` applied, scope or not, so Claude Code never gets the service's `JOURNAL_STREAM`, `INVOCATION_ID` and the like. Because a custom spawner gets no stderr handling from the SDK, stderr is read here into `stderrTail` (last 4,000 characters; the missing-session check needs it). The SDK's `kill()` and its abort signal (sent after its own graceful-close window) both call `Started.stop()`: `killTree()` of the process and, when it runs in the scope, the scope's `stop()` (`systemctl --user stop` on the scope).

With a scope it also keeps `procEnd`, a promise settled when the process exits: with null when Masthead asked it to end (`closeRequested`), else with the scope's `outcome()` (whether the out-of-memory killer acted, see [scopes.ts](Source-Service.md#scopests)).

#### Permissions (`canUseTool`, line 295)

| Direction | Rule |
|---|---|
| Masthead's tools | Any tool starting `mcp__masthead__` is allowed without asking: the conversation checks those. |
| SDK → `PermissionAsk` | `kind`: `question` for `AskUserQuestion` (still mapped, though `DISALLOWED` now keeps the tool from every agent), `command` for `Bash`, `file` for `Edit`, `Write`, `NotebookEdit`, else `tool`. `title` from the SDK; `description` is the SDK's `description`, else its `decisionReason`. `canAlways` when it is not a question and the SDK gave `suggestions`. `questions` from the input for a question. `signal` is the SDK's. |
| `PermissionAnswer` → SDK | `deny` → `{ behavior: 'deny', message }` (default "The person declined this."). A question with `answers` → allow with `answers` added to the input. `always` with suggestions → allow with `updatedPermissions: suggestions`. Otherwise allow with the input unchanged. |

#### Methods

| Method | Behaviour |
|---|---|
| `send(id, content)` | Pushes a user message with `uuid: id`; images become base64 image blocks. |
| `interrupt()` | `q.interrupt()`; marks the turn interrupted (unmarked if the call fails). |
| `setEffort(e)` | `q.applyFlagSettings({ effortLevel: e })`; resolves doing nothing when there is no process. |
| `setModel(m)` | `q.setModel(m)`; rejects with "no process" when there is none. |
| `setPermissionMode(mode)` | `q.setPermissionMode(mode)` (line 338). Rejects with "no process" when there is none, with "needs a relaunch" for `inherit` (no mode to send) and for `bypassPermissions` when the session was not launched with it (that needs the launch flag), and with "the mode is X" when the SDK answers another mode. A rejection makes the runtime relaunch the session before its next turn. |
| `close('graceful')` | Closes the input channel. |
| `close('now')` | `q.close()`. Both set `closeRequested`, so no `exited` follows. |
| `contextUsage()` | `q.getContextUsage()` → `{ used: totalTokens, max: maxTokens }`; throws "no process" when there is none. |
| `yieldTool(toolId)` | `q.backgroundTasks(toolId)` (sdk.d.ts line 3652, Agent SDK 0.3.332): the foreground call goes on in the background. Resolves `true` only when the SDK answers `true`; `false` when there is no query, the session is closing, the SDK has no such method, or it finds no foreground task with that id. A rejection (the SDK throws when background tasks are disabled by `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`) passes through. |
| `compact()` | See [Compaction](#compaction-compact). |

#### Message translation (`handle`, line 402; `stream`, line 513)

| SDK message | Neutral events |
|---|---|
| `system` / `init` | Marks `sawInit`. If its `capabilities` list includes `interrupt_receipt_v1`, sets `namesConsumed` (line 413): such a Claude Code names the messages each turn consumes, so a result naming none consumed none. Known from the first `init`, before any result, so the first turn of a resumed session that Claude Code starts by itself (e.g. for a background command the restart killed) cannot count what was sent as answered. Then `turnStarted()` (not while a `compact()` is running) and `sessionStarted(session_id)`. Every turn starts with `init`, also turns Claude Code starts by itself. |
| `system` / `status` with `compacting` | `activity('Compacting its context')`. |
| `system` / `background_tasks_changed` | `background(ids of the tasks that are not ambient)`. |
| `system` / `compact_boundary` | `compacted()`. |
| `stream_event` | `turnStarted()`, then by event: `message_start` with usage → `usage({ context })` where context = input + cache read + cache creation tokens; `message_delta` with `output_tokens` → context grows by it, `usage({ context, output: output_tokens })`; `content_block_start` of text or thinking → `draft({ kind, append: '' })`; `text_delta` / `thinking_delta` → `draft({ kind, append })`. |
| `assistant` | `draft(null)`, `turnStarted()`. Each non-blank text block → `text(text, isError)` (error when the message has `error`); each non-blank thinking block → `thinking()`; each `tool_use` → `toolStarted()`. An `error` is kept as the turn's `apiError` and error text (`<error>: <last text>`). |
| `user` | Each `tool_result` → `toolFinished({ id, result, isError, images? })`. `result` is `toolResultText()` (text blocks, `[image]`, `[tool loaded: name]`, `[type]`); base64 image blocks in the result become `images`. |
| `rate_limit_event` | See below. |
| `command_lifecycle` with `state: 'started'` | The `command_uuid` is added to `started`: the message was taken up by a turn, also one folded into a turn already running. Other states (queued, completed) are ignored. Not in the SDK's types (Claude Code advertises it with the `msg_lifecycle_v1` capability), so it is read defensively in the `default` branch. |
| `result` | `turnEnded()` (see below), after `usage({ costUsd: total_cost_usd })`. |

#### End of a turn (`result`, line 536)

- **Consumed ids:** `user_message_uuids`, else the single `user_message_uuid`. When neither is present: `[]` if this process has already shown it names consumed messages (`namesConsumed`, set by an `init` listing the `interrupt_receipt_v1` capability, a named result, or an `assistant` message with `user_message_uuid`), else `null` (line 562).
- **More than 64 messages in one turn (0.3.0):** a result lists at most `CONSUMED_LIST_CAP = 64` ids (`sdk.d.ts`: "at most 64 entries"). When the list is at the cap, every id `command_lifecycle` reported `started` since the last result counts as consumed too (line 561); under the cap the list alone decides. `started` is emptied at every result. Without this, a lead that folded more than 64 reports and messages into one long turn kept the rest unanswered for ever: its turn end never reached the conversation, so the team was never tidied. Seen with Claude Code 2.1.332 (Haiku): of 71 messages folded into one turn, the result named the first 64. Covered by the `agent:` test "a turn that folded in more messages than a result lists still ends (command_lifecycle fills the gap)".
- **Error:** for a non-success subtype (and not interrupted): the `errors` strings without those starting `[ede_diagnostic]`, joined with `; `, else the assistant error text, else the subtype with `_` as spaces. For `is_error` on a success (not interrupted, and no assistant error already held): the result text, else "The turn ended with an error.".
- **A compaction's result** (one with `local_command: 'compact'` or naming the `/compact` message's id while `compact()` runs) settles `compact()` instead and ends no turn; see below.
- **Text:** the result string, else the last text block.
- **apiError:** the assistant message's `error` from this turn.

#### Missing session

`MISSING_SESSION` (line 70) is `/No conversation found with session ID/`. A `result` that arrives on a resume **before `init`** and names it is set aside rather than reported as a turn. When the process ends (`consume`, line 379) without `close()`, it first waits for `procEnd` when there is one, at most 5 s (and reports nothing if `close()` came meanwhile). `exited` then gets `sessionMissing: true` only if the spec was a resume, no `init` was seen, and the set-aside result, the thrown failure or `stderrTail` names the missing session; and `outOfMemory` (the scope's `ScopeOutcome`) when the scope says the out-of-memory killer acted. Otherwise `exited({ failure, apiError })`. The runtime turns `outOfMemory` into its own message ([Agent life cycle](Agent-Life-Cycle.md#8-process-lost)).

#### Rate limits (line 468)

If `rate_limit_info.unifiedWindows` is present (it is not in the SDK's types, so it is read defensively), one `rateLimit()` per window, with the window's key as `type`: its own `status`, `utilization` and `resetsAt`, falling back to the event's figures for the window of the event's `rateLimitType` (and to status `allowed` for any other window without one). Otherwise one notice from the event's own figures. `resetsAt` is passed on in **seconds**.

## `mcp.ts`

`MCP_NAME = 'masthead'`; the model sees the tools as `mcp__masthead__<name>`. `mcpServer(defs)` (line 52) builds one in-process server with `createSdkMcpServer` (`alwaysLoad: true`, `timeout: TEAM_TOOL_TIMEOUT_MS`, line 62). That `timeout` is this server's tool-call limit, 20 minutes ([Backend interface](Backend-Interface.md#team-tools-and-long-calls-030)). It overrides a `MCP_TOOL_TIMEOUT` the person may have set for their own servers: per the SDK's typings, a per-server `timeout` overrides that environment variable, and without either the SDK bounds nothing. So the wait tool (`wait_for_news`) is not cut short for a call of up to 900 s by that setting. A tool's result is returned as text, with `isError` when the text starts with `Error:`.

The SDK helper takes zod shapes, so `zodShape()` (line 48) turns the top-level `properties` of a `ToolDef`'s JSON Schema back into zod. Supported subset (`zodFor`, line 15):

| JSON Schema | zod |
|---|---|
| `enum` of strings (checked first) | `z.enum` |
| `string` with `minLength` / `maxLength` | `z.string().min().max()` |
| `number`, `integer` with `minimum` / `maximum` | `z.number()` (`.int()` for integer) `.min().max()` |
| `boolean` | `z.boolean()` |
| `array` with `minItems` / `maxItems` (since 0.3.0) | `z.array(item).min().max()`, the item converted the same way (`z.any()` without `items`) |
| `object` with `properties` (since 0.3.0) | `z.object(zodShape(p))`, so nested `required` is kept |
| anything else (an object without `properties`, `anyOf`, enums of non-strings) | `z.any()` |

Before 0.3.0 arrays and objects reached Claude Code as "any" (the comment in `mcp.ts`); `ask_person`'s nested questions need them. Tested by "ask: the tool is the lead's only, …" in `test/ask.test.ts`.

A property's `description` is kept; properties not in `required` become optional.

## `commands.ts`

What Claude Code runs from a message that starts with `/name`, for the message box's `/` menu and the command check on `send` ([Team rules](Team-Rules.md#commands-typed-in-the-message-box)). 0.3.0.

`claudeCommands(path, cwd, query?, timeoutMs = LIST_TIMEOUT_MS)` starts a short-lived Claude Code only to ask: `query({ prompt, options })` with an input stream that never yields, so **no message is sent** and nothing costs usage, then `Query.supportedCommands()`, which answers from the start-up handshake. The options:

| Option | Why |
|---|---|
| `cwd` | The chat's folder: project commands and skills come from there. |
| `env: agentEnv()`, `pathToClaudeCodeExecutable: path` | The same program and environment as an agent ([env.ts](#envts)). |
| `persistSession: false` | No session file is saved. |
| `strictMcpConfig: true` | None of the person's MCP servers start, so MCP prompts are not listed (they still run when typed). |
| `settings: { disableAllHooks: true }` | No hooks run. |
| `stderr: () => {}` | Its output is dropped. |

It waits at most `LIST_TIMEOUT_MS` (10 s), then rejects ("Claude Code did not list its commands in time."). In every case it releases the input stream and calls `close()`. With no `path` it rejects with "Claude Code was not found." Seen with Claude Code 2.1.332: the list came back in about half a second.

`fromSdk(list)` turns the SDK's `SlashCommand[]` into `BackendCommand[]` ([the interface](Backend-Interface.md#backendcommand-line-207)): `name`, `description` (empty when missing), `hint` from `argumentHint`, `aliases`, `builtin: c.builtin === true` (sdk.d.ts: true for Claude Code's own commands and bundled skills, absent for the person's, a project's, a plugin's or an MCP server's), `prefix: '/'`. Rows without a name are dropped.

**Seen live** (Claude Code 2.1.332, Haiku, through the SDK): a custom project command (`/hello world`) and a project skill (`/greet`), sent as messages, both ran. `/init` and `/review` ran as normal turns whose tool use went through the usual approvals; `/context` and `/usage` only reported, at no cost; `/doctor` ran shell checks without being asked, and `/ide` installed an editor extension (both refused since). A message `@path` was expanded: with every read tool switched off, the agent answered with the file's contents, and without the `@` it could not.

The list is the one at start-up: sdk.d.ts says Claude Code can find more skills while it works in a sub-folder, and those are not in the menu (they still run when typed).

## `env.ts`

| Function | Behaviour |
|---|---|
| `claudeCandidates()` (line 51) | Where Claude Code may be, in order: `$MASTHEAD_CLAUDE`, each absolute `PATH` folder, then installer folders: `~/.local/bin`, `~/.claude/local`, `~/.npm-global/bin`, `~/.bun/bin`, `/opt/homebrew/bin` (macOS), `/usr/local/bin`, `/usr/bin`; on Windows `~\.local\bin` and `%APPDATA%\npm` (`~\AppData\Roaming\npm` when `APPDATA` is unset), with each `PATHEXT` extension (`.exe` first). |
| `resolveShim()` (line 78) | Reads the real target (`.exe`, `.js`, `.cjs`, `.mjs`) out of an npm `.cmd`/`.bat` shim, since the SDK starts Claude Code without a shell. |
| `locateClaude()` (line 86) | The first candidate that exists and can run without a shell. |
| `findClaude()` (line 107) | Locates it and runs `--version` (a `.js` entry with this Node; 15 s timeout; with `agentEnv()`). Not found → error "Claude Code was not found. Install it and sign in with `claude`, then restart Masthead."; `--version` fails → path kept, `version: null`, error "Could not run …". |
| `agentEnv()` (line 127) | `process.env` without the variables a running Claude Code session sets about itself (`SESSION_VARS`, line 8: `CLAUDECODE`, `CLAUDE_PID`, `CLAUDE_EFFORT`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SESSION_ID`, …) and any `CLAUDE_CODE_BRIDGE_*`, compared in upper case on Windows; adds `CLAUDE_AGENT_SDK_CLIENT_APP=masthead/<version>`. Credentials pass through untouched. |

## Long tool calls and backgrounding (0.3.0)

Measured on Claude Code 2.1.332 (Agent SDK 0.3.332) for the 0.3.0 design, section 6 (`docs/plans/0.3.0/waiting-and-limits.md`):

- **A blocking team-tool call of 900 s** returns normally, through the in-process MCP server with Masthead's 20-minute timeout: started 2.1 s, returned 902.2 s, turn ended normally.
- **`yieldTool`** (`Query.backgroundTasks(toolUseId)`): with a 30 s foreground Python call running for 8 s, the method returned `true`, the tool returned at once ("Command was manually backgrounded by user …"), the command carried on and finished (output 4242, exit 0), and the message queued just before was answered in the same turn. Haiku first went on with its task (read the output file, polled it) and answered the message at the end of that turn: sooner than with the call blocking, not necessarily at once.
- **Foreground `sleep`:** Claude Code 2.1.332 blocks a foreground `sleep 30` itself ("Blocked: sleep 30 followed by … use Monitor with an until-loop … or run_in_background"); older versions did not. The description of `wait_for_news` tells agents to use it instead of `sleep`.
- **Closing a process with a background command:** the background `sleep 7777` ran in its own process group (pgid = its pid), so Masthead's group signal did not reach it directly; it was gone 6 s after `close('now')` all the same. Claude Code ends its background commands itself when it is closed.
- **Not measured:** a Claude Code killed (SIGKILL after the 3 s grace) before it can end them.

Which calls are moved: `Agent.personWrote()` (`server/runtime/agent.ts` line 1011) runs only for the person's message. It moves every open `Bash` or `PowerShell` call that has run for `YIELD_SHELL_AFTER_MS` (10 s, line 101) or more. On success the chat gets the notice "Moved the running command to the background so <Name> could read your message." Round 4 of [test/waiting.live.ts](Live-Tests.md#claude-code-and-codex-testwaitinglivets) checks this path on this backend.

## Compaction: `compact()`

Claude Code compacts when the user message `/compact` arrives (the SDK has no method for it). `compact()` rejects at once when there is no process ("Claude Code is not running.") or a compaction is already running ("Already compacting."). Seen with Claude Code 2.1.331 (the code comment at `session.ts` line 360; the figures below were recorded earlier with Haiku and not re-run for this page): `system/status` (compacting), `init`, `compact_boundary` (`trigger: 'manual'`, 16,302 → 5,688 tokens, about 3 s), two replayed user messages (the summary and `<local-command-stdout>Compacted</local-command-stdout>`), then a result naming the message's id with `local_command: 'compact'` and empty text; the next turn still knew a word from before. `compact()` sends `/compact` under its own id; while it runs, `init` does not count as a turn start, and that result settles the promise instead of ending a turn (a failed result rejects it with the errors, the result text or "The compaction failed."; the process ending rejects it too). `getContextUsage` did not show the smaller context right after compaction, only after the next turn.

## The memory window (`autoCompactWindow`)

New in 0.3.0. `SessionSpec.memoryWindow` ([Backend interface](Backend-Interface.md#sessionspec-line-83)) becomes the launch option `settings: { autoCompactWindow }`, rounded and at least 100,000 tokens (`MIN_AUTO_COMPACT_WINDOW`; `sdk.d.ts` says a per-model window is "at least 100000"). The core sets it only for the lead while automatic tidying is on, to `compactTokens / 0.7` (285,714 for the default 200,000; [Compact team](Compact-Team.md#the-leads-program-window)), so the 70 % mark of that window is the `compactTokens` setting. Claude Code then compacts the lead by itself near the window's end, also in the middle of a long turn (its `compact_boundary` gives the usual `compacted()` notice). Other backends (Codex, fake) ignore `memoryWindow`. Covered by the `test/agent.test.ts` test "claude adapter: the lead's memory window goes to Claude Code as autoCompactWindow at launch (at least 100k); none without one" (with a fake `query`).

Recorded with Claude Code 2.1.332 when this was written (code comments in `session.ts` and `server/core/tidy.ts`, and the change's notes; not re-run for this page):

- It is taken **only at launch**: changing it through `applyFlagSettings` did not move the threshold (`getContextUsage`). A changed window therefore marks the lead's process stale; it is relaunched (same session) at its next message between turns.
- A window **larger than the model's own** is cut to the model's window (seen with a 200k model).
- Claude Code compacts at the window minus a reserve of about 33k tokens (1,000,000 → 967,000 and 200,000 → 167,000), so at about 253k for the default window. `getContextUsage` reports the window as `maxTokens`, so the page's memory line measures the lead against it.

## Observed with a real Claude Code 2.1.331

Recorded on [Agent life cycle](Agent-Life-Cycle.md) and [the agent](Source-Runtime.md), checked on 2026-11-27 (Haiku):

- **Background work:** the turn's result, then task updates, an empty `background_tasks_changed` and an `init`, then the self-started turn's result. A task stopped with `Query.stopTask()` gave an empty `background_tasks_changed` and no new turn.
- **Missing session:** after the session file was deleted, the resume wrote an `error_during_execution` result "No conversation found with session ID: …" before any `init`.
- **`setModel` mid-conversation:** the next turn's `init` and assistant message named the new model, in the same process.
- **Relaunch after the automatic-effort switch:** a new process resumed the same session with the changed tool list.
- **`applyFlagSettings` sent mid-turn:** applies from the next request of the same turn.
- **Rate limits:** a real event carried `utilization` as a fraction (0.33) and `resetsAt` in seconds since the epoch. A reached limit (status `rejected`) has not been seen for real.

These checks were made before or alongside the move into `server/backends/claude/`; this page's author did not run them again.

## Points to be aware of

- `models()` is empty: the Claude tiers still name their models in the settings.
- `turnStarted()` is sent on every stream event and every assistant message, not once per turn.
- A turn's `text` events can repeat what `turnEnded.text` carries; `turnEnded.text` prefers the result string.
- `exited` carries the `apiError` of the last assistant error only if no `result` cleared it first.
- `namesConsumed` is per process: a new process starts with `null` for unnamed results until its `init` lists `interrupt_receipt_v1` or it names one.
- `unifiedWindows` is outside the SDK's types and could change with any Claude Code release.
- `yieldTool()` returns `false` when the SDK has no `backgroundTasks` method, so an older Agent SDK keeps the call blocking.
- So is `command_lifecycle`. If Claude Code stopped sending it, a turn that folded in more than 64 messages would again leave the rest unanswered; the runtime's 60 s stall fallback is cleared by any turn start, such as one Claude Code starts by itself for a finished background command, which is how the lead stayed busy before 0.3.0.

## Tests

`test/composer.test.ts` (0.3.0): "Claude Code is asked without a message, hooks, saved session or MCP servers, and is closed" checks `claudeCommands()` with a fake `query`, and `fromSdk()`. `test/proctree.test.ts` checks that Claude Code is started through the tree spawner, that the SDK's kill ends the tree, and that stderr still reaches the missing-session check. The agent behaviour above is covered by `test/agent.test.ts` (which drives `ClaudeBackend` through `server/runtime/agent.ts` with a fake `query`) and `npm run test:live` (neither run for this page). `test/proctree.test.ts` checks that Claude Code is started through the tree spawner, that the SDK's kill ends the tree, and that stderr still reaches the missing-session check. `test/scopes-runtime.test.ts` checks the start in a scope (through `systemd-run`, without the service variables), that `kill()` and the abort end both the process group and the scope, that an unexpected end asks the scope and passes `outOfMemory` on, and that an end Masthead asked for asks nothing. The agent behaviour above is covered by `test/agent.test.ts` (which drives `ClaudeBackend` through `server/runtime/agent.ts` with a fake `query`) and `npm run test:live` (neither run for this page).

## Related pages

[Backend interface](Backend-Interface.md) · [Fake backend](Source-Backend-Fake.md) · [Agent life cycle](Agent-Life-Cycle.md) · [the agent](Source-Runtime.md)
