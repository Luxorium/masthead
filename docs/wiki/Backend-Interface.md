# Agent backends: the interface (0.2.0)

**Role:** from 0.2.0 Masthead's runtime does not talk to Claude Code directly. It talks to a **backend** through the types in `server/backends/types.ts`, and the backends in use are kept by `server/backends/registry.ts`. A backend knows nothing about teams: it opens sessions, takes messages and reports what happened as neutral events. It never builds protocol items or page text, and it does not decide when an agent's work is over.

Backends in 0.2.0:

| Id | Label | Code | Page |
|---|---|---|---|
| `claude-code` | Claude Code | `server/backends/claude/` | [Claude Code backend](Source-Backend-Claude.md) |
| `codex` | Codex | `server/backends/codex/` | [Codex backend](Source-Backend-Codex.md) |
| `fake` | Fake backend | `server/backends/fake/` | [Fake backend](Source-Backend-Fake.md) |

## `server/backends/types.ts`

### `Backend` (line 261)

| Member | Meaning |
|---|---|
| `id`, `label`, `caps` | Identity and capabilities (`BackendCaps`, below). |
| `detect()` | What is installed: a `BackendInfo`. |
| `models()` | The models this backend offers: `ModelInfo[]`. |
| `open(spec, events)` | Starts a `Session`. Must not throw for an ordinary failure: it reports `events.exited({ failure })` instead. |
| `commands?(cwd)` | Optional (0.3.0): what a message starting with `/name` or `$name` runs in a session in `cwd`, as `BackendCommand[]` (below). Sends no message, saves nothing and runs no hooks; rejects when it cannot tell. Used for the message box's `/` menu and for the command check on `send` ([server/core/commands.ts](Team-Rules.md#commands-typed-in-the-message-box)). Claude Code and Codex have it, and the fake. |
| `dispose?()` | Optional: stops shared processes (for example one app-server per backend) when the app shuts down. |

`BackendId` is `'claude-code' | 'codex' | 'fake'` or any other string.

### `BackendCommand` (line 207)

One command or skill the agent program runs when a message starts with it (0.3.0).

| Field | Meaning |
|---|---|
| `name` | Without its leading character. |
| `description` | One line from the program. |
| `hint?` | What to type after it, for example `<file>`. |
| `aliases?` | Other names that run it. |
| `builtin` | The program's own (built in or bundled), not one the person added. The team rules pass only a few built-ins. |
| `prefix` | How a message runs it: `'/'` (Claude Code) or `'$'` (a Codex skill). |

### `BackendInfo` (line 12)

What detection found. Never holds credentials.

| Field | Meaning |
|---|---|
| `id`, `label` | As on the backend. |
| `available` | It can be used. |
| `path`, `version` | The program found and its version, or `null`. |
| `signedIn` | `null` when it could not be told. |
| `minVersion?` | Lowest version Masthead supports, when there is one. |
| `error?` | Shown on the page when the backend cannot be used (missing, too old, signed out). |
| `warning?` | Usable, but worth saying, for example a version Masthead has not been tested with, or (set by the registry) models that could not be read. |

### `ModelInfo` (line 27)

| Field | Meaning |
|---|---|
| `id`, `label` | The model's id and display name. |
| `efforts` | Masthead levels the model supports. |
| `nativeEffort` | How each Masthead level maps to the backend's own setting. |
| `contextWindow?`, `default?` | Size of the context, and whether it is the backend's default. |
| `description?` | The backend's own one-line description, as it shows it. |
| `order?` | The backend's picker order, lower first. It says nothing about capability. |

### `BackendCaps` (line 42)

| Flag | Meaning |
|---|---|
| `efforts` | Levels that have any effect; `[]` means no effort control. |
| `liveEffort` | An effort change reaches a running session. |
| `liveModel` | `Session.setModel` exists. |
| `resume` | A session can be resumed by id. |
| `images` | Messages may carry images. |
| `interrupt` | A running turn can be interrupted. |
| `background` | Reports background commands. When `false` (Codex), the description of the wait tool (`wait_for_news`) leaves out its background clause, and no background command wakes a wait ([Team tools and long calls](#team-tools-and-long-calls-030)). |
| `permissions` | `'callback'` (asks per tool call), `'mode-only'` (only a permission mode) or `'none'`. |
| `approvalsAlways` | "Always allow" rules can be offered. |
| `questions` | The agent can ask the person a question. |
| `consumedIds` | `false`: turn results do not name the messages they consumed, and the runtime uses its fallback rule. |
| `midTurnDelivery` | `false`: the runtime keeps messages sent during a turn and sends them when the turn ends. |
| `contextUsage` | `Session.contextUsage()` works. |
| `lean` | Can skip the person's own MCP servers. |
| `compact` | `Session.compact()` is available (all three backends: yes). |
| `sessionEnv` | `SessionSpec.env` reaches only this session's process. `false` (Codex): one process serves every session, so the runtime passes no per-agent environment (no scratch `TMPDIR`) and the prompt does not promise one. |

### Capabilities per backend

Read from `CLAUDE_CAPS` (`server/backends/claude/session.ts` line 72), `CODEX_CAPS` (`server/backends/codex/index.ts` line 63) and `FAKE_CAPS` (`server/backends/fake/index.ts` line 21).

| Flag | claude-code | codex | fake |
|---|---|---|---|
| `efforts` | all (`EFFORTS`) | all (`EFFORTS`) | all (`EFFORTS`) |
| `liveEffort` | yes | **no** | yes |
| `liveModel` | yes | yes | yes |
| `resume` | yes | yes | yes |
| `images` | yes | yes | yes |
| `interrupt` | yes | yes | yes |
| `background` | yes | **no** | yes |
| `permissions` | `callback` | `callback` | `callback` |
| `approvalsAlways` | yes | yes | yes |
| `questions` | yes | yes | yes |
| `consumedIds` | yes | yes | yes |
| `midTurnDelivery` | yes | yes | yes |
| `contextUsage` | yes | yes | yes |
| `lean` | yes | yes | yes |
| `compact` | yes | yes | yes |
| `sessionEnv` | yes | **no** | yes |

The fake's flags can be overridden per instance (`new FakeBackend({ caps })`), which is how tests exercise the `consumedIds: false` and `midTurnDelivery: false` paths.

### `SessionSpec` (line 83)

| Field | Meaning |
|---|---|
| `resume?` | Session id to resume. |
| `model`, `effort`, `cwd` | As named. |
| `instructions` | Masthead's system text for this agent. |
| `tools` | The team tools (`ToolDef[]`). |
| `canAskPerson` | `false` for every non-lead. Codex answers a non-lead's `request_user_input` empty, and the fake's `[[question]]` replies without asking; Claude Code no longer reads it, since `AskUserQuestion` is disallowed for every agent. The lead asks with the team tool `ask_person` instead. |
| `permissionMode` | The backend's mode name. |
| `lean` | Skip the person's own MCP servers. |
| `dirs?` | Folders outside `cwd` the agent may use without asking: the agent's temporary folder, the chat's shared folder and an existing legacy folder. Claude Code passes them as `additionalDirectories`; Codex adds them to the thread's `writableRoots` on each `turn/start` while its sandbox is `workspaceWrite`; the fake ignores them. |
| `env` | Extra environment variables (the agent's own scratch folder as `TMPDIR`, only when `caps.sessionEnv`). The adapter builds the process environment and adds or removes no credentials. |
| `memoryWindow?` | New in 0.3.0. The memory window the program should work with, in tokens: it compacts by itself (also mid-turn) near its end. Set only for the lead while automatic tidying is on, to `programWindow(compactTokens)` from `server/core/tidy.ts` ([Compact team](Compact-Team.md#the-leads-program-window)). Read at launch only; the runtime relaunches the process when it changes. Claude Code passes it as `settings.autoCompactWindow` (at least 100,000; [Claude Code backend](Source-Backend-Claude.md#the-memory-window-autocompactwindow)); Codex and the fake ignore it, and the program keeps its own window. |
| `scope?` | New in 0.3.0. A `ProcessScope` (below): the group the agent program and everything it starts run in. Only on Linux with Masthead as a systemd user service, and only for a backend with `caps.sessionEnv` (the runtime asks the host for it; see [scopes.ts](Source-Service.md#scopests)). The Claude adapter starts its process through it; the fake ignores it; Codex never gets one per session (its one app-server has its own, from the app). |

### `ProcessScope` and `ScopeOutcome` (lines 121, 110)

New in 0.3.0. Neutral types for "a group outside Masthead's own" (in practice a transient systemd scope made by `AgentScopes` in `server/service/scopes.ts`). The process tree stop of `proctree.ts` is unchanged; a scope adds a stop that reaches everything in the group.

| Member | Meaning |
|---|---|
| `wrap(command, args)` | The command to start instead: it runs `command` inside the group (`systemd-run … -- /bin/sh -c GO_SCRIPT <command> <args>`). |
| `failed(why)` | The group could not be made, or not in time: the program was started the old way. The scope logs it once and rests. |
| `stop()` | Masthead is stopping the program: end everything in the group too. |
| `exited()` | The program ended. What else it left running is kept until the agent ends. |
| `outcome()` | After an unexpected end: a promise of `ScopeOutcome`, whether the out-of-memory killer acted in the group. |

`ScopeOutcome` is `{ outOfMemory, limitBytes }`: `outOfMemory` when the kernel's out-of-memory killer acted in the group (the whole computer short of memory, or the agent's limit), `limitBytes` the group's limit when it had one.

### `ToolDef` (line 76)

One team tool, bound to the agent whose session it is given to: `run(input)` closes over that agent and returns the result text. `input` is a JSON Schema object (`JSONSchema = Record<string, unknown>`).

### Team tools and long calls (0.3.0)

- `TEAM_TOOL_TIMEOUT_MS` (`server/backends/types.ts` line 79) is 20 minutes: "How long one team tool call may block (the wait tool, `wait_for_news`, holds up to 900 s)." The longest wait is `WAIT_MAX_SECONDS` = 900 s (`server/core/wait.ts` line 7), and a call that blocks for the whole of it must be allowed longer than that. A backend that bounds tool calls gets at least this value, so a limit the person set for their own tools cannot cut a wait short. Only the Claude Code backend uses it, on its in-process MCP server ([Claude Code backend](Source-Backend-Claude.md)). Codex sets no timeout on its dynamic tools.
- `Conversation.waitMax()` returns `WAIT_MAX_SECONDS` for every backend, so the `wait_for_news` maximum is the same on all of them.
- The description of `wait_for_news` (`server/core/tools.ts` line 69) names background commands ("or one of your background commands ends") only when the backend's `caps.background` is not `false`.
- `Session.yieldTool?` (see the `Session` table) has no capability flag of its own: the runtime checks that the method exists.

### `Content`, `TextPart`, `ImagePart` (lines 134-145)

`Content` is a string or an array of `TextPart` (`{ type: 'text', text }`) and `ImagePart` (`{ type: 'image', mediaType, data }`, with `data` base64 **without** the `data:` prefix). Images only if `caps.images`.

### `Session` (line 147)

| Member | Meaning |
|---|---|
| `send(id, content)` | Queues a message. `id` is the runtime's own and comes back in `turnEnded.consumed`. |
| `interrupt()` | Interrupts the running turn. |
| `setEffort(effort)` | May return a promise; a rejection means the change did not reach the session. |
| `setModel?(model)` | Present when `caps.liveModel`. |
| `setPermissionMode?(mode)` | A new permission mode (`SessionSpec.permissionMode`) for a running session, from now on or from the next turn. May return a promise; a throw or rejection means it did not take, and the runtime relaunches the session before its next turn (as it does when the method is absent). Claude Code: the SDK's `setPermissionMode` (`inherit`, and `bypassPermissions` for a session not launched with it, throw "needs a relaunch"); Codex: sent with every later `turn/start` (`inherit` throws); fake: stored. |
| `close(how)` | `'graceful'`: end the input and let the backend finish. `'now'`: end the process at once. |
| `contextUsage?()` | `{ used, max }`. |
| `yieldTool?(toolId)` | Optional (0.3.0). Moves one running foreground tool call (by the `id` of its `toolStarted`) to the background: it keeps running, the call returns at once and the turn goes on. Resolves `true` when it did; `false`, or a rejection, when it cannot. Claude Code only (`ClaudeSession.yieldTool()`, [Claude Code backend](Source-Backend-Claude.md#long-tool-calls-and-backgrounding-030)). `Agent.personWrote()` (`server/runtime/agent.ts` line 1011) is its only caller. |
| `compact?()` | Only if `caps.compact`: compacts the session's memory between turns; resolves when done, rejects on failure. Not a turn: no `turnStarted`, `turnEnded` or text. It may be called right after `open()` (the runtime does, to tidy a finished agent): a backend still opening its session waits for it. Claude Code: the `/compact` command sent as input; Codex: `thread/compact/start` once its thread is open (also reopened, if its app-server ended meanwhile), and `turnCounted()` for the turn Codex runs for it; fake: a short pause and `compacted()`. See [Compact team](Compact-Team.md). |
| `ended` | Settles once the backend process behind the session has fully stopped (after close or exit). |

### `SessionEvents` (line 190)

| Event | Semantics |
|---|---|
| `sessionStarted(id)` | The backend's session id, for resuming later. |
| `turnStarted()` | A turn began (Claude: `system`/`init` or the first stream event). The Claude adapter sends it again for every stream event and assistant message, so it can repeat within a turn. |
| `text(final, isError?)` | A final text block; `isError` when the backend marks it as an error message. |
| `thinking(text)` | A final thinking block. |
| `draft(d)` | Streaming text. `{ kind, append: '' }` **starts a new block** of that kind; `{ kind, append: 'x' }` adds to it; `null` ends the draft. |
| `toolStarted({ id, name, input })`, `toolFinished({ id, result, isError, images? })` | A tool call and its result; `images` are `ImagePart`s from the result. |
| `turnEnded(r)` | A `TurnResult` (below). |
| `rateLimit(n)` | A `RateLimitNotice`; `resetsAt` in **seconds** since the epoch, as the backends report it. |
| `background(activeIds)` | The full set of running background tasks: it **replaces** the previous set. |
| `usage(u)` | `UsageUpdate`: `context` is the current size (absolute), `output` is tokens added since the last update (an increment), `costUsd` (Claude Code) and `outputTotal` (Codex, in place of `output`) are cumulative for the program session and continue across resumes. |
| `exited({ failure?, sessionMissing?, apiError?, outOfMemory? })` | The process ended without being asked to, or a start failed. **Never sent after `Session.close()`.** `sessionMissing` when a resume found no session; `apiError` as in `TurnResult` when the running turn had one; `outOfMemory` (a `ScopeOutcome`, 0.3.0) when the process ran in a scope and the out-of-memory killer ended it. The runtime then fails the agent with a plain out-of-memory message and does not restart it ([Agent life cycle](Agent-Life-Cycle.md#8-process-lost)). |
| `askPermission(ask)` | Returns a promise of a `PermissionAnswer`. |
| `compacted?()` | Optional: earlier context was summarized (also after `Session.compact()`). |
| `activity?(text)` | Optional: a backend-specific state worth showing (for example compacting); `undefined` clears it. |
| `notice?(text)` | Optional: an info notice for the agent's transcript, in Masthead's own short words, never a CLI's output. Codex: "Codex stopped unexpectedly … It is running again, and the agent was asked to carry on." after its shared app-server was started again. The runtime adds it as a `notice` item (level `info`); a helper's also appears in the main chat, named. |
| `turnCounted?()` | Optional: the backend ran a turn of its own that no `turnEnded` reports (Codex runs a requested compaction as a turn). The runtime adds one to `usage.turns`. |

`TurnResult` (line 178): `consumed` is the ids of the runtime's messages this turn consumed. **`null`** means the backend cannot tell (the runtime then counts everything sent as answered); **`[]`** means none, a turn the backend started by itself. `text` is the turn's final text, `error?` a failure, `apiError?` how the backend classed an API error (for example `'rate_limit'`; the runtime decides what a usage limit is), `interrupted` whether it was interrupted.

### `PermissionAsk` and `PermissionAnswer` (lines 226, 237)

`PermissionAsk`: `kind` (`'command' | 'file' | 'tool' | 'question'`), `toolName`, `input`, optional `title` and `description`, `canAlways` (an "always allow" can be offered), `questions?` (for `kind: 'question'`), and `signal`, an `AbortSignal` that fires when the backend withdraws the request.

`PermissionAnswer`: `decision` (`'allow' | 'always' | 'deny'`), `answers?` (question text to answer) and `message?` (sent back with a denial).

## `server/backends/registry.ts`

`BackendStatus` (line 17) is `BackendInfo & { models: ModelInfo[] }`: what the page learns about one backend.

`RegistryOptions` (line 19): `env`, `claude`, `findClaude`, `codex` (options, or `false` to leave Codex out) and, from 0.3.0, `extra?: Backend[]`: more backends for tests only (for example two fakes for a mixed team), each replacing one of the same id.

### `class BackendRegistry` (line 33)

| Member | Behaviour |
|---|---|
| constructor (line 39) | With `MASTHEAD_BACKEND=fake` but no `MASTHEAD_ALLOW_FAKE=1` it **throws** ("for tests only"). With both, it holds a `FakeBackend` (step time from `MASTHEAD_FAKE_STEP_MS`, default 20 ms here), plus the second fake program when `MASTHEAD_FAKE_SECOND` is `1` or `missing` (`secondFake()`, see [Fake backend](Source-Backend-Fake.md)) and any `extra` backends, and returns. Otherwise it holds `ClaudeBackend` (from the `ClaudeInfo` found at start-up), unless `codex: false` `CodexBackend`, and any `extra` backends. Before detection, Claude Code's status is as found at start-up (`signedIn: null`, no models) and Codex has no status at all. |
| `fake` | The `FakeBackend` when selected, else `null`. |
| `detectAll()` (line 72) | Runs every backend's `detect()` in parallel, then `models()` for the available ones. Never throws: a failing `detect()` becomes `available: false` with its message as `error`; a failing `models()` keeps it available with a `warning` ("Its models could not be read: …"). Returns `status()`. |
| `status()` (line 95) | Copies of every status, models included. |
| `get(id)` (line 103) | `undefined` when the status of `id` says `available: false`. Otherwise the backend registered under `id` (also one not yet detected); with the fake selected, the main fake for any id that has no fake of its own (so a second fake detected as not signed in gives `undefined`, and every other program the main fake). Before 0.3.0 the fake answered for every id. |
| `label(id)` (line 110) | A program's name ("Codex") as detection reported it, else the registered backend's `label`, else the id itself. `App.backendLabel()` uses it for `list_agents`. |
| `unavailableReason(id)` (line 115) | "There is no agent backend called …" for an unknown id; else the status's `error`, or "<label> cannot be used right now." |
| `claudeInfo()` (line 122) | Claude Code as the latest detection saw it, in the shape of the page's old `claude` field. |
| `generatedProfiles()` (line 128) | `[codexProfile(models)]` when Codex is detected and available; `[]` with the fake or without Codex. |
| `dispose()` (line 135) | Calls every backend's `dispose?()`, ignoring failures. `App.shutdown()` calls it. |

### When detection runs

- **At start-up, only for a real start**: the `App` constructor (`server/app/app.ts` line 107; the call is on line 127) calls `detectAll()` and then `backendsDetected()` only when neither `claude` nor `registry` was passed in. Tests decide themselves when to detect.
- **On demand**: the page's `check_backends` message (`server/app/app.ts` line 548) runs `detectAll()`, then `backendsDetected()`, then broadcasts `{ t: 'backends', backends }`.

`backendsDetected()` merges `generatedProfiles()` into the settings with `withBuiltInProfiles()`.

### How the page learns about backends

A version 2 page gets `backends: BackendStatus[]` in its `state` (`server/app/app.ts` line 404, only when `hub.isV2(client)`; version 1 pages do not), and a `{ t: 'backends', backends }` message after each `check_backends`. The page keeps both in `store.backends` (`web/src/lib/store.svelte.ts`). Neither the `backends` field, the `backends` message nor `check_backends` is declared in `shared/protocol-v2.ts`: the state there is `Record<string, unknown>`, and the server casts the message.

### `codexProfile(models)` and `server/backends/codex/families.ts`

`codexProfile` (registry line 157) builds the built-in **Codex** team profile from the installed Codex's model list. `codexTeamModels()` (families line 32) orders the models:

1. `parseCodexModel(id)` (families line 12) reads ids shaped `<word>-<version>-<family>`, e.g. `gpt-6.2-astra` → family `astra`, version `[6, 2]`. An id of another shape counts as its own family.
2. For each family only the **newest version** is kept (versions compared number by number).
3. Known families come first, in `CODEX_FAMILY_ORDER` (families line 9): **astra > sol > terra > luna**. This table is data: Codex's own catalogue has no capability rank.
4. Unknown families follow in catalogue order (`order`, else list position).

The profile takes the first **four** at most (one tier if only one model). Tier ids are `codex:0`, `codex:1`, …, `backend: 'codex'`, label = model label, colour from `PALETTE` in turn. Per tier (`TIER_SHAPE`, registry line 138):

| Tier | Wanted effort | max | lean |
|---|---|---|---|
| `codex:0` (lead) | xhigh | 1 | no |
| `codex:1` | xhigh | 3 | no |
| `codex:2` | high | 4 | yes |
| `codex:3` | medium | 4 | yes |

`effortFor()` caps the wanted effort to the highest level the model supports that is not above it (or the model's first level). The profile is `{ id: 'codex', label: 'Codex', builtIn: true, description: "Built from the installed Codex's model list. Change it in the settings." }`.

## `server/backends/proctree.ts`

Stopping a CLI must also stop the commands it started. Ending only the CLI leaves its children behind on Windows (no process groups), and on POSIX a child that ignores its parent's end keeps running.

| Function | Behaviour |
|---|---|
| `spawnTree(command, args, options, deps)` (line 37) | Spawns with `windowsHide: true`; on POSIX also `detached: true`, so the CLI gets its own process group. |
| `killTree(child, deps, graceMs)` (line 45) | Does **nothing** if the child has no pid or has already exited (`exitCode` or `signalCode` set). POSIX: `SIGTERM` to the group (`kill(-pid)`), then `SIGKILL` to the group after `KILL_GRACE_MS` = **3 s** if it has still not exited; if signalling the group fails, the child itself is signalled. Windows: `taskkill /T /F /PID <pid>`; if that fails and the child is still running, `child.kill()`. |

`TreeDeps` (line 13) holds `platform`, `spawn`, `kill`, `execFile` and `setTimeout`, so tests inject them; `realTreeDeps` uses Node's (its timer is `unref`'d). Since 0.3.0 the adapters do not call it directly: the Claude adapter (through the SDK's `spawnClaudeCodeProcess` option, [Claude Code backend](Source-Backend-Claude.md)) and Codex's `server/backends/codex/cli.ts` start their program with `startProgram()` from `scoped.ts` (below), which without a scope is exactly `spawnTree`/`killTree`.

**Verification:** on Linux by unit tests (`test/proctree.test.ts`, `test/codex-proctree.test.ts`) and the Claude live run. The Windows path is checked only by a unit test with injected dependencies; it has **not been run on Windows** and needs a manual Windows check on the release checklist.

## `server/backends/scoped.ts`

New in 0.3.0. Starting an agent program in its own group when there is one (`ProcessScope`), never failing because of it.

| Name | What |
|---|---|
| `startProgram(command, args, options, scope, deps?, startMs?)` | Returns `Started`: `{ child, stop() }`. **Without a scope** it is exactly `spawnTree()`, and `stop()` is `killTree()`. **With a scope** it spawns `scope.wrap(command, args)` through `spawnTree()` with a fourth pipe (file descriptor 3) and returns a stand-in `ChildProcess` (`StandIn`: its own `stdin`/`stdout`/`stderr` pass-throughs, `pid`, `exitCode`, `signalCode`, `kill()`, and the `exit` and `error` events of whichever process ends up running). When `go` arrives on fd 3 the stand-in is attached to that process, then Masthead acknowledges it; the wrapper waits for that acknowledgement before executing the program. Whatever it wrote on stderr before is passed on then. If `systemd-run` exits or fails to spawn first, or `go` does not come within `startMs` (`SCOPE_START_MS`, 3 s), it ends what was starting, calls `scope.failed(why)` to clean up the unit, and spawns the program the old way (`spawnTree`), attached to the same stand-in; if that asynchronous fallback spawn throws, the stand-in emits `error` and an exit with code 1. A synchronous throw from spawning `systemd-run` instead falls back immediately and returns the direct process (or propagates a direct spawn error). So an agent never fails to start because of scopes. When the scoped process exits, `scope.exited()` is called before the stand-in's `exit` is emitted. `stop()`: `killTree()` of the running process, and `scope.stop()` when that is the scoped one; called before anything runs, it cancels the start, stops the scope and ends the stand-in with `SIGTERM`. |
| `SCOPE_START_MS` | 3,000 ms. |
| `SERVICE_VARS` | `JOURNAL_STREAM`, `INVOCATION_ID`, `SYSTEMD_EXEC_PID`, `MANAGERPID`, `NOTIFY_SOCKET`, `WATCHDOG_PID`, `WATCHDOG_USEC`, `LISTEN_FDS`, `LISTEN_PID`, `LISTEN_FDNAMES`: what systemd sets for the service itself. |
| `withoutServiceVars(env)` | `env` without `SERVICE_VARS` (the same object when it has none). Both adapters pass agent programs this, scope or not: with `JOURNAL_STREAM` a program believes its output goes to the journal and writes there directly under the service's name, and `INVOCATION_ID` would make a Masthead started by an agent think it is the service. |

Covered by `test/scoped.test.ts` (with fake tree dependencies). The fallback on a real D-Bus failure has not been seen; the scoped path itself ran in the live test of [scopes.ts](Source-Service.md#scopests).

## `server/backends/exitreason.ts`

New in 0.3.0. Why a program, or the group it ran in, ended, in plain words and the same way for every backend.

| Name | What |
|---|---|
| `ExitFacts` | `requested?` (Masthead asked it to end), `code?`, `signal?`, `outcome?` (a `ScopeOutcome`). |
| `exitReason(facts)` | An `ExitReason` `{ kind, limitBytes, text }`; `text` is a clause to follow the program's name, with no log lines or paths. In order: out of memory (`kind: 'out-of-memory'`; with a limit `ran out of memory: its programs passed the limit of <limit> per agent, so the system stopped them`, without one `ran out of memory: the computer had none left, so the system stopped its programs`; it wins because a group stopped for memory also sends its programs SIGTERM); `requested` → `stopped`, `was stopped by Masthead`; a crash signal (`CRASH_SIGNALS`: SIGSEGV, SIGABRT, SIGBUS, SIGILL, SIGFPE, SIGTRAP, SIGSYS) → `crashed`, `crashed (<signal>)`; a kill signal Masthead did not send (`KILL_SIGNALS`: SIGKILL, SIGTERM, SIGINT, SIGHUP) → `killed`, `was ended from outside Masthead (<signal>)`; any other signal → `unknown`, `ended on signal <signal>`; a code → `exited`, `ended by itself (exit code <n>)`; else `unknown`, `ended for a reason Masthead cannot tell`. |
| `formatLimit(bytes)` | `<n> GB` (one decimal unless whole) from 1 GiB up, else whole `MB`. |

Used by the runtime for an agent's out-of-memory message ([Agent life cycle](Agent-Life-Cycle.md#8-process-lost)), and exposed for Codex as `AppServerProcess.exitReason()` in `codex/cli.ts` ([Codex backend](Source-Backend-Codex.md#process-tree-stop)). Covered by `test/scoped.test.ts`.

## Points to be aware of

- `ClaudeBackend.detect()` does not detect anything itself in 0.2.0: it returns what `findClaude()` found at start-up, and `models()` returns `[]`. So `check_backends` cannot notice a Claude Code installed or updated after start-up, and Claude Code has no model list.
- A Claude Code that was found but whose `--version` failed has a `path` **and** an `error`; it still counts as `available`.
- `get()` returns a backend that has not been detected yet (Codex before `detectAll()` finishes).
- With the fake selected the registry's status has `models: []` until `detectAll()` runs, and `get()` hands out the main fake for every id that has no fake of its own.
- Two defaults for the fake's step time: 20 ms through the registry, 0 ms for `new FakeBackend()` in unit tests.

## Tests

`test/composer.test.ts` (0.3.0): `commands()` of Claude Code (no message, hooks, saved session or MCP servers) and of Codex (`skills/list`), and the cache in `server/app/composer.ts`. `test/registry.test.ts`: Codex team order; the fake needs the allow flag and stands in for every backend; `test/mixed-team.test.ts` (0.3.0): fakes given ids through `extra`, a fake of its own taking the place of the main fake for its id, `MASTHEAD_FAKE_SECOND` (`1` and `missing`), and `label()`; detection reads Codex models and builds its team; a conversation on the generated Codex team on a fake app-server. `test/proctree.test.ts`: POSIX group and grace time, nothing after exit, Windows `taskkill`, the Claude adapter's use. `test/backend-conformance.ts`: the shared conformance suite. `test/registry.test.ts`: Codex team order; the fake needs the allow flag and stands in for every backend; `test/mixed-team.test.ts` (0.3.0): fakes given ids through `extra`, a fake of its own taking the place of the main fake for its id, `MASTHEAD_FAKE_SECOND` (`1` and `missing`), and `label()`; detection reads Codex models and builds its team; a conversation on the generated Codex team on a fake app-server. `test/proctree.test.ts`: POSIX group and grace time, nothing after exit, Windows `taskkill`, the Claude adapter's use. `test/scoped.test.ts`: `startProgram()` with and without a scope, its fallbacks, `withoutServiceVars()`, `exitReason()`. `test/backend-conformance.ts`: the shared conformance suite.

## Related pages

[Claude Code backend](Source-Backend-Claude.md) · [Fake backend](Source-Backend-Fake.md) · [server/app.ts](Source-App.md) · [Agent life cycle](Agent-Life-Cycle.md)
