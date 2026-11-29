# server/runtime/agent.ts

**Role:** one member of the team, on whichever backend it runs. An `Agent` owns one backend session at a time (see [Backend interface](Backend-Interface.md)), feeds it messages under ids of its own, and turns the session's neutral events into the app's view of the agent: transcript items, a live draft, a status, usage numbers and an activity line. It decides no team policy: it reports to its host (the `Conversation` in `server/core/conversation.ts`), and the core state machine (`server/core/machine.ts`) decides what an ended turn means. Nothing in this file is specific to Claude Code except the test seam `AgentHost.query` (below); the Claude Code side is in `server/backends/claude/session.ts` ([Claude Code backend](Source-Backend-Claude.md)).

In 0.1.4 a single file, `server/agent.ts`, held both the Claude Code session and this bookkeeping (`git show v0.1.4:server/agent.ts`). The rules below were carried over; the table [Every rule kept from 0.1.x](#every-rule-kept-from-01x-and-where-it-lives-now) says where each one lives now. How an agent moves through its life is on [Agent life cycle](Agent-Life-Cycle.md); statuses and holds are on [State machine](State-Machine.md).

> Updated for 0.3.0-beta.1 on branch `work/agent-scopes` (2026-11-28): the scope hooks (`processScope`, `processesEnded`), the out-of-memory end, the restart line, read from the code; after merging `next` (mixed teams, Codex restarting itself, `helperNotice`; then the tidying that keeps up in long chats: memory window, compaction note), the line numbers of `agent.ts`, `conversation.ts` and `session.ts` on this page were recomputed from the merged source (2026-11-28); `machine.ts` did not change in the merge. The out-of-memory end was run with `test/scopes.live.ts` (a helper over a 1 GB limit, real Claude Code on Haiku); the restart line's effect on a real agent was not.

## Types

### `AgentHost` (line 28)

What an agent needs from the conversation that owns it. `Conversation` implements it (the `// ---- AgentHost ----` section of `server/core/conversation.ts`).

| Member | Purpose | What `Conversation` does |
|---|---|---|
| `cwd` | Folder the agent works in. | The conversation's folder (`meta.cwd`). |
| `scheduler` | The shared slot scheduler ([Slot scheduling](Slot-Scheduling.md)). | The app's. |
| `settings()` | Current settings. | The app's. |
| `claudePath()` | Path to `claude`, or null. Used only to build the test-seam backend (`query`, below). | The app's. |
| `parentName(agent)` | For the system prompt. | The parent's name, or null for the lead. |
| `tools(agent)` | The team tools as neutral `ToolDef`s, bound to this agent. Built once per process, at launch. | `teamToolDefs(agent, this)`. |
| `agentChanged(agent)` | Something on `agent.info` changed. | Feeds a `Status` event to the machine when the runtime's status differs from the machine's phase, forgets messages it held for a non-live agent, passes it up. |
| `itemChanged(agent, item)`, `draftChanged(agent, draft)`, `rateLimit(notice)` | Change notifications. | Passed up to the app. |
| `askPermission(agent, ask)` | An approval or question from the backend. | Feeds `ApprovalOpened`/`ApprovalClosed` around the app's request (approval time does not count toward the run-time limit). |
| `turnEnded(agent, outcome)` | A turn finished and nothing the agent was sent is still unanswered, or the turn hit the usage limit. Also called when background work still runs. | `TurnEnded` event (`conversation.ts` line 781); reads the lead's context size; reminds or releases agents waiting for this one's answer; then the tidying checks: the lead's turn end for team tidying, a helper's for its own memory ([Compact team](Compact-Team.md#when-it-runs)). |
| `processLost(agent, message, usageLimit?, outOfMemory?, brief?)` | The process went away without being asked, or a start failed. `outOfMemory` (0.3.0): the out-of-memory killer ended it in its scope. `brief` (0.3.0): what the parent's report and archived chat say instead of `message` (a program gone at launch). | Cancels open approvals; `ProcessLost` event (`conversation.ts` line 822). With `outOfMemory` for a helper, first adds the message to the lead's transcript as an error notice, `<Name>: <message>`. |
| `helperNotice?(agent, text)` | Optional. A helper's backend sent `notice(text)` (Codex was started again under it). | The lead's transcript gets it named (`conversation.ts` `helperNotice`). |
| `backgroundIdle?(agent)` | Optional. Background work ended, the last turn is over, and no new turn started within `BACKGROUND_GRACE_MS`. | `BackgroundIdle` event (`conversation.ts` line 832). |
| `processScope?(agent)` | Optional, 0.3.0. The group the agent's next process runs in (a systemd scope, Linux service only), or undefined. Asked once per launch, only for a backend with `caps.sessionEnv`. | `host.processScope(convId, agentId, name)`: `App` → `AgentScopes.forAgent()`. |
| `processesEnded?(agent)` | Optional, 0.3.0. The agent ended: what its programs left running goes too. | `host.agentProcessesEnded(convId, agentId)`: `App` → `AgentScopes.agentEnded()`. |
| `backgroundEnded?(agent)` | Optional. A background command ended: a background task id left the set (`backgroundChanged()`). | `Conversation.backgroundEnded()`: a `Waits.wake` of kind `background`, so a wait the agent is in (the wait tool, `wait_for_news`) ends early. |
| `storeImage?(agent, data, mediaType)` | Optional. Stores an image from a tool result; returns `{ ref }` or `{ error }`. | Stores it as a blob of the conversation, or `{ error: 'images are not stored here' }` when the app has no store. |
| `backend?(agent)` | Optional. The backend this agent runs on, or undefined when none can be used; then the agent fails with `backendProblem()`'s reason, or a neutral not-found error (tests use `query`). | `host.backend(agent.tier, backendId(agent))`: the agent's own program (`info.backend`, fixed when it was created; since 0.3.0), else its tier's `backend`; the registry returns undefined for one that is not available. |
| `backendProblem?(agent)` | Optional (0.3.0). Why this agent's program cannot be used now: `{ person, agents }`, for the failure it is given (`noBackend()`). | `Conversation.backendProblem(agent)`: `person` is the registry's reason with its install or sign-in step; `agents` is "<Program> is not available on this computer.", for the parent's report. |
| `memoryWindow?(agent)` | Optional (0.3.0). The memory window to launch this agent's program with, in tokens (`SessionSpec.memoryWindow`); undefined: the program keeps its own. Read at launch only. | For the lead while automatic tidying is on, `programWindow(compactTokens)` from `server/core/tidy.ts` (`compactTokens / 0.7`: 285,714 for the default 200,000); undefined for helpers and with tidying off (`conversation.ts` line 741). |
| `query?` | Optional test seam: a stand-in for the Agent SDK's `query()`. Only tests set it. | Not set. |

### `UsageLimit` (line 75)

`{ resetsAt?: number; backgroundStopped?: true }`: the usage limit stopped the agent. `resetsAt` is in ms since the epoch, if known; `backgroundStopped` is set when background commands were running and were stopped with the process.

### `TurnOutcome` (line 81)

`{ text, error?, interrupted, usageLimit? }`: what the agent said since it last took up work (the run text, below), an error if the turn failed, whether it was interrupted, and a `UsageLimit` when it failed at the usage limit.

### `Msg` (private)

`{ id, content }`: a message the runtime sent or will send. Its `id` (a random UUID) comes back in a turn's `consumed` ids.

`Content` is re-exported from `server/backends/types.ts`: a string, or an array of text and image parts.

## Constants and helpers

| Name | Line | Value / what it does |
|---|---|---|
| `TOOL_RESULT_LIMIT` | 99 | 12,000: tool results are clipped to this many characters for the transcript. |
| `DRAFT_INTERVAL_MS` | 100 | 70: the live draft is sent at most this often. |
| `RUN_TEXT_TURNS`, `RUN_TEXT_CHARS` | 102, 103 | 8 turns and 60,000 characters: the most a run text keeps. |
| `FULL_ANSWER_CHARS` | 105 | 400: a turn text this long, from a turn that answered a message it was sent, is a full answer; the run's outcome starts at the last one (see `runText()`). |
| `BACKGROUND_GRACE_MS` (exported) | 111 | 3,000: how long to wait, after the last background command ends, for the turn the backend starts by itself. The comment records that with Claude Code 2.1.331 `init` followed the empty `background_tasks_changed` within 0.1 s. |
| `clip(text, limit)` (exported) | 113 | Cuts text and appends "… (N more characters not shown)". |
| `describeTool(name, input)` (exported) | 118 | One line for the activity display: `toolLine(name, input, true)` from [shared/toolline.ts](Source-Shared-Toolline.md), verb and target joined, cut to 90 characters. |
| `YIELD_SHELL_AFTER_MS` (exported) | 95 | 10,000: a shell call that has run this long is moved to the background when the person writes (`personWrote()`, below). |
| `SHELL_TOOLS` | 96 | `Bash` and `PowerShell`: the backends' names for a shell call that can be moved to the background (Claude Code). |

## `class Agent` (line 133)

### Public state

- `info: AgentInfo` (read-only reference; its fields are changed in place and broadcast through `agentChanged`).
- `sessionId`: the backend's session id, set from the `sessionStarted` event; null before the first session and after a fresh-session retry.
- `owesReport`: whether it owes its parent a report when it next finishes. The conversation copies it into and out of the machine's state on every event.
- `lastText`: the run text of its most recent run (given to the machine as `ctx.lastText`, used when a parent settles a child that ended without a report).
- `restartLine` (0.3.0): a line to send before the agent's next message after a restart when agents run in scopes; null otherwise. `Conversation.restore()` can defer its lookup until delivery, so it reflects kept programs stopped in the meantime. `deliver()` uses it once.

### Private state

| Field | Meaning |
|---|---|
| `session` | The backend `Session` of the running process, or null. |
| `starting` | A slot request or launch is in progress. |
| `backlog` | Messages accepted while no usable process exists; handed to the next process. |
| `unanswered` | Ids of messages sent to the session that no finished turn has consumed. |
| `seed` | The first message of a brand-new session (a sub-agent's task); dropped once a session id is known. |
| `closing` | Masthead asked the process to end, so its end is not a crash. Stays true for a finished agent. |
| `exited` | Settles when the current process has fully exited (`session.ended`); a new launch waits for it. |
| `meter` | The most recent cumulative cost or token reports for this program session. |
| `openTools` | Tool items waiting for their result, by tool id. |
| `draft`, `draftTimer` | The block being streamed and its throttle timer. |
| `runTexts`, `runAnswers`, `runTextsCut` | Final texts of the turns of the current run; per text, whether its turn answered a message it was sent (false for a turn the backend started by itself); and whether older ones were dropped. |
| `stallTimer` | Runs from a turn that ended with messages still unanswered until the next turn starts (`stallCheck()`). |
| `generation` | Increased by `end()` and `dispose()`; a start waiting for a slot or for the old process checks it. |
| `sent` | Everything put into the current process, so unanswered messages can be sent again (fresh session, usage limit). |
| `resumedFrom` | The session the current process was asked to resume, if any. |
| `freshRetried` | A fresh session was already tried after a missing one; there is never a second try. |
| `background` | Ids of the background tasks the current process reports as running (replace semantics). |
| `idleTimer` | The `BACKGROUND_GRACE_MS` timer. |
| `inTurn` | Between the first sign of a turn and its result. |
| `launchedAutoEffort` | The `autoEffort` setting the current process's tools were built with. |
| `stale` | The running process cannot take a settings change; relaunch it before its next turn. |
| `launchedWindow` | The memory window the current process was launched with (`AgentHost.memoryWindow`), so `applySettings()` can tell when it changed. |
| `limits` | The latest rate-limit notice of each window this process reported (keyed by `type`). |
| `held` | Content of messages a usage-limit turn or loss never answered; sent again first by the next `deliver()`. |
| `limited` | This process hit the usage limit; its later results only repeat that. |
| `lastLimit` | The usage limit this process last reported. |
| `midTurnDelivery` | Whether the current backend takes messages during a turn (`BackendCaps.midTurnDelivery`), set at launch. |
| `backendId` | The id of the backend the current or last session ran on, set at launch (line 508); put on the session's usage notices (0.3.0). |
| `afterTurn` | Messages kept back until the running turn ends, for a backend without mid-turn delivery; emptied by `sessionGone()`. |
| `teamTools` | Names of the team tools given to the current session (from `toolsForSession()`). |
| `compactRun` | The running `compact()` promise; while set, `deliver()` puts messages in `backlog`. |
| `stepAt` | When the model's current step began (wall clock): a turn started, or a tool returned. `stepSince` gives it, for the wait tool (`wait_for_news`). |
| `parkedNow` | The agent gave its place back while only waiting (see [Parking](#parking)); it asks for the place again before it works. |
| `reclaiming` | The request for the place back, while one is under way. |
| `compactNote` | Set by a `compact()` that succeeded and was given a `note`; `userMessage()` puts it before the next message, once, and clears it. |

### Getters

`id`, `name`, `tier`, `status` (from `info`); `isLead` (`parentId === null`: with team profiles the lead's tier id is not always `lead`); `live` (status `queued`, `running` or `waiting`); `hasProcess` (`session !== null`); `pendingSeed` (the task text of an agent whose session has not started yet, otherwise null; the conversation saves it so the task survives a restart); `hasBackgroundWork` (`background` is not empty); `busy` (something unanswered, or a start in progress); `compacting` (`compact()` is running; the conversation reads it so a helper is not compacted twice); `stepSince` (when the current step began); `parked` (`parkedNow`: the agent gave its place back). `hasProcess` is true while a session is open, parked or not.

### Public methods

| Method | Line | What it does |
|---|---|---|
| `constructor(info, host, opts)` | 215 | `opts`: `sessionId`, `owesReport`, `seed` (default none/false). Restores the optional `meter` baseline so resuming a session does not add its earlier totals again. The conversation creates every agent (create, restore, spawn). |
| `setStatus(status, error?)` | 261 | Sets `info.activitySince` to now when the status changes or an activity line is cleared; sets status and error; clears the activity line unless `running`; sets `endedAt` for done/failed/stopped and clears it otherwise; calls `agentChanged` only if something changed. |
| `addItem(item)` | 272 | Gives a `NewItem` an id (unless it has one) and a timestamp, sets `info.lastOutputAt` to that timestamp for a `text`, `thinking` or `tool` item, and passes it to `itemChanged`. |
| `start()` | 280 | `ensureProcess()`. |
| `deliver(content)` | 285 | While `compact()` runs, only puts the message in `backlog` (sent after the compaction) and, for an agent that is not live (a finished helper given new work), shows `queued`, so it never looks done while work waits behind the compaction. While parked, puts it in `backlog` and asks for the place back (`reclaimPlace()`); `flushBacklog()` sends it when the place is granted. Otherwise clears `limited`. Builds the messages to send: the `held` ones first (each under a new id), then this one, all added to `unanswered`. A pending `restartLine` goes in front of the first of them (`<line>`, a blank line, then the text; for content with pictures, a text part first) and is cleared. If the process is `stale` and the agent is between turns (nothing unanswered before this call, no turn running, no background work), closes it gracefully, marks `closing`, puts the messages in `backlog` and calls `ensureProcess()`. Otherwise, with a usable process, keeps each one in `sent` and sends it into the process (or, during a turn on a backend without mid-turn delivery, keeps it in `afterTurn`), then sets `running`; with none, adds them to `backlog` and calls `ensureProcess()`. |
| `dropHeld()` | 328 | Forgets the held messages. Called by `end()`, `dispose()` and the conversation's `dropHeld` effect. |
| `static imageContent(text, images)` | 332 | Plain text, or image parts followed by a text part. |
| `currentDraft()` | 912 | The current draft, for `{t:'items'}` replies. |
| `interrupt()` | 922 | If there is a session and the status is `running`, `session.interrupt()`. Keeps the process and session. |
| `end(status, error?)` | 931 | Cancels a queued slot request, increases `generation`, clears `starting`, marks `closing`, clears backlog, unanswered and run texts, drops held messages, clears `limited`, closes the session (`graceful` for `done` with no background work; `now` for `stopped`, `failed`, or `done` while background commands run), clears the background set, forgets a parked place (`unparkLocal()`), calls `host.processesEnded?.(this)` (0.3.0), releases the slot, sets the status. |
| `dispose()` | 955 | Like `end()` but always closes at once and leaves the status alone. Used by `Conversation.shutdown()` for agents that are not live sub-agents (the lead and finished agents). |
| `setEffort(level)` | 971 | Sets `info.effort`, broadcasts, and calls `session.setEffort(level)` on a running session; if that throws or rejects (and the session is still the same), the process is marked `stale`. |
| `applySettings(settings)` | 992 | Only with a usable process (`launch()` reads settings anyway). Effort: the agent's level capped at the tier's ceiling with `autoEffort`, else the tier's level, through `setEffort()`. Lead only, and only while its tier stays on the lead's program (`followsTierModel()`): a changed model is set on `info` and sent with `session.setModel`; no `setModel`, or a rejection, marks `stale`. A change of `autoEffort` since launch marks `stale` (tools are built at launch), and so does a memory window (`host.memoryWindow`) that differs from `launchedWindow` (it is set at launch only). A changed `permissionMode` (against `permissionMode`, the mode the session has) is sent at once with `session.setPermissionMode(mode)`, so a message delivered right after goes out under it; no such method, a throw or a rejection marks `stale` (line 1018). Called by `Conversation.settingsChanged()`, and for the lead by `Conversation.setAutoCompact()` (the per-chat switch changes its memory window). |
| `compact(opts?)` | 1052 | See [Compaction](#compaction-compact). |
| `refreshContext()` | 1120 | If the session has `contextUsage`, reads `{ used, max }` into `usage.context`/`contextMax` (ignored if the session changed meanwhile or the call fails). |
| `park()` | 938 | Gives the place back while the agent only waits (between turns for its helpers or an answer, or inside the wait tool, `wait_for_news`), keeping its process. Refused (false) for the lead, without a session, while closing or starting, when already parked, while compacting, and when the scheduler refuses (`Scheduler.park`: unlimited tier, no place, or the parked cap). On success sets `parkedNow` and `info.parked`, and calls `agentChanged`. The status does not change. See [Parking](#parking). |
| `reclaimPlace({ quiet? })` | 951 | Resolves true once the agent holds its place again (at once if it was not parked). Resolves false if it was ended meanwhile, or if the request was refused: a refusal other than `SlotCancelled` (for example `TierOff`) goes to `processLost`. Shows `queued` while it waits, unless `quiet`; once granted, a status it shows as `queued` goes back to the one it had before. See [Parking](#parking). |
| `personWrote()` | 1011 | Called after the person's message is delivered. Moves the running shell calls to the background, see [A message from the person during a shell call](#a-message-from-the-person-during-a-shell-call). |

### Private methods

| Method | Line | What it does |
|---|---|---|
| `userMessage(content)` | 337 | Wraps content as a `Msg` with a fresh id and adds the id to `unanswered`. Every message goes through it, so the unanswered rule sees all of them. After a compaction it puts `compactNote` first, once (a line of its own, then a blank line). |
| `ensureProcess()` | 355 | Returns if a start is in progress or a usable process exists. Sets `starting`, notes `generation`, asks the scheduler for a slot (owner = parent id, or the conversation id for the lead), shows `queued` only if the slot was not granted by the next microtask, then waits for `exited`. If the generation changed meanwhile, gives the slot back (unless a newer start or a session now holds it) and does not launch. Otherwise `launch()`; an exception becomes `processLost`. A refused slot: `SlotCancelled` is dropped quietly, anything else (e.g. `TierOff`) goes to `processLost`. |
| `backendFor()` | 400 | `host.backend?.(this)`; if that gives nothing and `host.query` is set (tests), a `ClaudeBackend` with that `query` and `claudePath()`; otherwise null. There is no silent default. |
| `markedUnusable()` | 409 | The tier's settings entry when the settings mark it `unusable` (an invalid program name) and the agent runs on that tier's program (or has none recorded); else undefined. An agent kept on another program is not stopped by its tier's mark. |
| `noBackend()` | 418 | The failure texts when no backend can be had: `host.backendProblem?.(this)` (since 0.3.0: the program's own reason for the person, a short one for the parent's report), else "No agent backend is available: the program this tier runs on was not found on this machine." for both. `launch()` passes `person` as the error and `agents` as `brief`; a compaction refused for it returns both texts, so the archive history can use the short one. |
| `followsTierModel(settings)` | 423 | True for the lead while its tier stays on the lead's program (or the tier is not found, or the lead has no program recorded). A lead whose tier moved to another program keeps its program and model: its session belongs to that program. |
| `launch()` | 429 | See below. |
| `events()` | 524 | The `SessionEvents` given to `backend.open()`; see the table below. |
| `toolsForSession()` | 587 | `host.tools(this)`, recording the names in `teamTools`. |
| `onSessionStarted(id)` | 593 | Clears `freshRetried`; a new id is stored, the seed dropped and the change broadcast. |
| `tierSettings(settings)` | 603 | `findTier(settings, tier)` from the profiles; if the profiles do not list the tier, the 0.1.x `settings.tiers` view, with `lean` from `leanSubagents` (sonnet, haiku) and `leanOpus` (opus); if that has no such tier either (its profile was deleted), the agent's own model and effort with `lean: false`. |
| `onDraft(d)` | 613 | Non-empty streamed text sets `info.lastOutputAt` (sent with the agent's next change, not on its own). `null` ends the draft; `append: ''` starts a new block (clears the activity line, empty draft sent now); text of the same kind is appended (throttled); a different kind starts a new draft. |
| `onUsage(u)` | 625 | Adds incremental Claude Code output, sets the latest context size and passes cumulative backend counters to the usage meter. |
| `sessionGone()` | 633 | Clean-up when a session ends either way: a turn still open (`inTurn`) is counted in `usage.turns` and sets `usage.costPartial` (its cost, reported only at a turn's end, is lost); no session, `afterTurn` emptied, cost carried forward, draft cleared, open tools closed, `inTurn` off, background cleared, a queued place reclaim cancelled, and parked state cleared. |
| `onExited(r)` | 650 | The `exited` event: see [Every rule](#every-rule-kept-from-01x-and-where-it-lives-now) (fresh session, usage limit, process lost). With `r.outOfMemory` (0.3.0) it calls `processLost(this, 'Stopped because it ' + exitReason({ outcome }).text + '. A message resumes it.', undefined, true)` instead of the usual failure, and nothing restarts the agent ([Agent life cycle](Agent-Life-Cycle.md#8-process-lost)). |
| `startFresh()` | 674 | Once per missing session: forgets session and seed, adds the info notice, launches with a note to the agent, the unanswered messages from `sent`, then the backlog. |
| `handleResult(r)` | 693 | The `turnEnded` event: first sends what waited in `afterTurn`; then the usage limit. A result from a process being closed (`closing`: an ended agent whose running turn was let finish) is ignored after that: what it consumed was sent before the end, and its text must not join the next run's report. Then consumed ids, the run text (`addRunText(r.text, consumed === null \|\| consumed.length > 0)`), and `turnEnded` to the host; if messages are still unanswered, `stallCheck()`. |
| `usageLimitFor(error, apiError)` | 769 | The usage-limit rule. |
| `holdUnanswered()` | 780 | Moves the content of every message in `sent` that is still unanswered into `held`. |
| `addRunText(text, answers)`, `runText()`, `clearRunTexts()` | 785, 803, 815 | The run text (see [Run texts](#every-rule-kept-from-01x-and-where-it-lives-now)). |
| `stallCheck()`, `clearStall()` | 858, 848 | After a turn ends with messages still unanswered, waits `Agent.unansweredGraceMs` (a static, 60,000 ms; tests shorten it) for the turn that answers them. If none has started by then (same session, not closing, no turn running), they count as answered: `unanswered` is cleared, the notice "A message to this agent got no turn of its own; Masthead counts it as answered." is added, and `host.turnEnded()` gets the run text (emptied unless background work runs), so an agent never shows working for ever. Cleared by `turnStarted()` and `clearBackground()`. |
| `turnStarted()` | 749 | Ignored while `closing` (a process being closed may still finish a turn). `idle`/`waiting` → `running` unless `info.pausedUntil` is set; sets `inTurn`; cancels the grace timer and the stall timer. Sets `stepAt` when the turn begins. While parked, it asks for the place back quietly (`reclaimPlace({ quiet: true })`): a turn the backend starts by itself while parked (Masthead cannot hold it back, for example after a background command ends) runs before the place is back. |
| `backgroundChanged(ids)`, `clearBackground()`, `checkIdleSoon()` | 833, 841, 879 | The background set and its grace timer. |
| `setActivity(text)` | 890 | Sets the activity line and `info.activitySince`, and broadcasts. |
| `setDraft(draft, now)` | 897 | Sends at once when `now`, otherwise at most once per `DRAFT_INTERVAL_MS`. |
| `closeOpenTools()` | 916 | Marks every tool item still waiting for a result as done. |
| `runCompaction()`, `afterCompaction()`, `closeQuietly()` | 861, 898, 906 | The body of `compact()`, the delivery of what waited meanwhile, and closing a process opened only to compact (gives the slot back). `runCompaction()` first takes a parked agent's place back quietly (`reclaimPlace({ quiet: true })`); if that fails it returns "It was stopped while waiting for a free place.". |
| `unparkLocal()` | 990 | Clears `parkedNow` and `info.parked`. Called when a process is launched (`launch()`), when its session ends (`sessionGone()`), by `end()` and `dispose()`, and when a place is granted to a parked agent. |
| `flushBacklog()` | 998 | Sends what waited for a place, the usual way (`deliver()` again), once the agent is not parked. Called when `reclaimPlace()` succeeds for a message `deliver()` held back. |

### `launch()` in detail

```mermaid
flowchart TD
  A[launch] --> A0{"markedUnusable():<br/>tier marked unusable, on this agent's program?"}
  A0 -- yes --> A1["clear unanswered and backlog, release slot,<br/>processLost('This team's … level can't be used: …')"]
  A0 -- no --> B{backendFor}
  B -- null --> B1["clear unanswered and backlog, release slot,<br/>processLost(noBackend().person, brief: .agents)"]
  B -- backend --> C["tierSettings(settings): lead takes the tier's model<br/>while followsTierModel()"]
  C --> D["effort = autoEffort ? capEffort(effort, ceiling) : ceiling"]
  D --> E["sent = seed (new session only) + backlog; backlog emptied<br/>(a compaction run sends nothing yet and keeps the backlog)"]
  E --> F["reset: resumedFrom, launchedAutoEffort, limits, limited, lastLimit,<br/>stale, inTurn, background, closing, parked (unparkLocal)"]
  F --> G["backend.open(spec, events())<br/>spec: resume?, model, effort, cwd, env (scratchEnv), dirs [scratch]?, instructions = systemAppend(... tmpDir, caps),<br/>tools = toolsForSession() (ask_person for the lead), canAskPerson = lead, permissionMode, lean, memoryWindow?"]
  G -- throws --> G1["release slot, processLost(message)"]
  G -- session --> H["session.send(id, content) for each of sent;<br/>midTurnDelivery from caps; status running (not for a compaction run);<br/>exited = session.ended → sessionGone if still current"]
```

- `lean` is the tier's `lean` flag, never for the lead.
- `instructions` is `systemAppend()` from `server/core/prompts.ts`, given the effort the agent launches at, the scratch folder (`tmpDir`, with `tmpIsEnv` = `caps.sessionEnv`), and the backend's `efforts`, `background` and `midTurnDelivery` caps, so the prompt names only what the backend can do.
- `launch()` gives the backend the agent and shared directories plus any existing legacy chat path. Claude Code receives the agent path as `TMPDIR`; Codex receives the paths in its instructions and sandbox configuration. See [scratch.ts](Source-Service.md#scratchts).
- The scope (0.3.0): for a backend with `caps.sessionEnv` it asks `host.processScope?.(this)` and, with an answer, adds `scope` to the spec, so the process starts in a systemd scope of its own (Linux, Masthead as a user service; [scopes.ts](Source-Service.md#scopests)). Codex (`sessionEnv` false) never gets one here.
- `permissionMode` is noted as the mode the session has, for `applySettings()`.
- `memoryWindow` is `host.memoryWindow?.(this)`, passed only when set (the lead with automatic tidying on) and noted as `launchedWindow`. A backend that has such a setting makes its program compact by itself near the window's end, also mid-turn; Claude Code takes it only at launch, so a change makes the process `stale` (see `applySettings()`).
- A backend's `open()` should not throw for an ordinary failure (it reports `exited({ failure })`); the catch is for the rest.

### Usage meter

`server/runtime/meter.ts` keeps cumulative Claude Code cost and Codex output high-water marks per program session. The runtime adds only growth under the same session id. When a new id starts, the previous lifetime usage stays and the next session counts from zero. Failed or stale reports cannot push the high-water mark back. A restored pre-0.3.0 figure stays marked when Masthead lacks the session history to recover it. A resumed session's first report then provides the baseline for future growth. Claude Code's own post-compaction context snapshot includes the prompt and tools and is distinct from the compacted transcript's token count.

A Codex compaction that runs as a separate turn counts once. Claude Code notices reporting zero model turns and no consumed messages do not count or resolve a pending request.

## Events from the session

| Event | What the runtime does |
|---|---|
| `sessionStarted(id)` | `onSessionStarted`. |
| `turnStarted()` | `turnStarted()`. |
| `text(final, isError)` | A `text` item, or an error notice when `isError`. |
| `thinking(text)` | A `thinking` item. |
| `draft(d)` | `onDraft`. |
| `toolStarted(t)` | A `tool` item with id `tool-<id>`, kept in `openTools`; activity line from `describeTool()`. A team tool reported under its bare name (Codex) is shown as `mcp__masthead__<name>`, the form the page and `describeTool()` know. |
| `toolFinished(t)` | The tool item done, result clipped to 12,000 characters. Images go to `host.storeImage`; the refs are put on the item, a failure is written into the result next to `[image]`. When no tool is open any more, the activity line is cleared. |
| `turnEnded(r)` | `handleResult`. |
| `rateLimit(n)` | Passed to the host with `backend` set to `backendId` (the program it came from; since 0.3.0, so a mixed team's two programs keep their own windows), and kept in `limits` by window. |
| `background(ids)` | `backgroundChanged`. |
| `usage(u)` | `onUsage`. |
| `exited(r)` | `onExited`. |
| `askPermission(ask)` | `host.askPermission`. |
| `compacted()` | Info notice "Earlier context was summarized to free up space." |
| `activity(text)` | Activity line. |
| `notice(text)` | Info notice with the backend's text (Codex: its app-server was started again and the agent asked to carry on); for a helper also `host.helperNotice()`, so the main chat names it. |
| `turnCounted()` | One more in `usage.turns` (Codex: the turn it runs for a requested compaction). |

## Compaction: `compact()`

`compact(opts?: { note? }): Promise<{ ok, error?, brief? }>` compacts the agent's memory: for the team's compact step and, since 0.3.0, for a helper whose own memory is full ([Compact team](Compact-Team.md#a-helpers-own-memory)). The conversation runs every call through one limiter of 3 per conversation. It refuses (`ok: false`) while the agent is in a turn, has unanswered input or is starting; returns `ok: true` with nothing to do for an agent that never had a session; and returns the same promise to a second caller. An agent without a process fails at once when its tier is marked `unusable` (`markedUnusable()`) or no backend can be found (with `noBackend()`'s text), and gives up with "No free place to run it came up within a minute; try again later." when no slot frees within 60 s (the slot request is cancelled). Otherwise its session is resumed quietly: `launch()` sends nothing and sets no status (so a finished agent stays done), holds a slot meanwhile, and `closeQuietly()` closes it and gives the slot back afterwards. Messages delivered during compaction wait in the backlog and are delivered afterwards (`afterCompaction()`), into the same process; a finished agent given work meanwhile shows `queued`, not `done`. If the compaction succeeded and `opts.note` was given, the note is kept in `compactNote` and goes before the next message, once (the conversation gives helpers one saying who they are and what they owe; the lead gets none). `compacting` is true while it runs. Compaction leaves `lastText` and the report debt unchanged. The runtime reads the context size again afterwards. Codex uses `turnCounted()` for the turn it runs to compact. Tested on the fake backend and live on both Claude Code (`test/compact.live.ts`) and Codex (`test/codex-compact.live.ts`).

## Parking

A waiting agent gives its place back and keeps its process (0.3.0), so a helper that only waits for its own helpers, an answer, or the wait tool (`wait_for_news`) does not hold a working place. The scheduler's side is in [Source-Core-Scheduler](Source-Core-Scheduler.md#parking); when the conversation parks an agent is in [Source-Core-Conversation](Source-Core-Conversation.md#the-wait-tool-and-parking).

- **Parking**: `park()` gives the place to a queued request. The status does not change. `info.parked` shows it, and `list_agents` says ", not holding a working place".
- **Work for a parked agent**: `deliver()` puts the message in `backlog`, asks for the place (`reclaimPlace()`), and `flushBacklog()` sends the backlog the usual way once the place is back. The agent does not run without a place.
- **End of a wait**: the wait tool calls `reclaimPlace()` before it returns, so the model never gets the result without a place.
- **A turn the backend starts by itself**: when a parked agent gets a turn it did not ask for (Claude Code, after a background command ends; Masthead cannot hold it back), `turnStarted()` asks for the place quietly, and that turn runs before the place is back.
- **Compaction**: `runCompaction()` takes the place back quietly first (see [Compaction](#compaction-compact)).
- **Ending**: `end()` and `dispose()` forget a parked agent (`unparkLocal()`, `scheduler.release`). A new launch (`launch()`) and the end of a session (`sessionGone()`) clear the parked state too. A place that is refused while the agent waits (for example its tier is switched off) fails the agent with `processLost()`.

## A message from the person during a shell call

The model reads a message only when its turn or tool call returns, so a long shell command would delay the answer. `personWrote()` (called by `Conversation.userSend()` after the message is delivered) moves such a command to the background:

- It does nothing unless the session has `yieldTool` (Claude Code; `Session.yieldTool?` in `server/backends/types.ts`), the agent is in a turn, and it is not closing.
- For each open tool item named in `SHELL_TOOLS` (`Bash`, `PowerShell`) that has run for at least `YIELD_SHELL_AFTER_MS` (10 s), it calls `session.yieldTool(id)`. The command keeps running; the model's call returns at once and the turn goes on, so the model reads the message at its next step.
- When that resolves `true`, and the session is still the same, the agent's transcript gets the notice `Moved the running command to the background so Bravo could read your message.` (the display name, `displayName()`). Errors are ignored: the message waits as before.
- Codex has no `yieldTool`: nothing changes.
- **Measured** (Claude Code 2.1.332): with a 30 s Python call running for 8 s, `backgroundTasks` returned true, the tool returned at once ("Command was manually backgrounded by user …"), the command carried on and finished (output 4242, exit 0), and the message queued just before was answered in the same turn. Haiku first went on with its task (read the output file, polled it) and answered the message at the end of that turn: sooner than with the call blocking, not necessarily at once.

## Every rule kept from 0.1.x and where it lives now

"Runtime" is `server/runtime/agent.ts`; "Claude adapter" is `server/backends/claude/session.ts`; "machine" is `server/core/machine.ts` with its shell `server/core/conversation.ts`.

| Rule | Runtime | Claude adapter | Machine / conversation |
|---|---|---|---|
| **Unanswered / consumed ids.** Every message has an id in `unanswered`; a turn is over for the agent only when nothing is unanswered. `consumed: [...]` removes those ids; `[]` (a turn the backend started by itself) removes none; `null` (cannot tell) clears all, so an agent never stays busy for ever. A turn that ends with something still unanswered starts the stall timer: if no turn starts within `Agent.unansweredGraceMs` (60 s), the rest counts as answered. | `userMessage()`, `handleResult()` (line 693), `stallCheck()` (line 858). | `result()` (line 536) builds `consumed` from `user_message_uuids` or `user_message_uuid`; a list at the cap of 64 (`CONSUMED_LIST_CAP`) is joined by the ids `command_lifecycle` reported started since the last result ([Claude Code backend](Source-Backend-Claude.md)); a result naming none gives `[]` if this process named one before or its `init` listed `interrupt_receipt_v1` (`namesConsumed`, also set by an assistant message's `user_message_uuid`), else `null` (line 562). | Reads `agent.busy` as `ctx.busy`. |
| **Backlog and seed.** Messages accepted with no usable process wait in `backlog`; a new session gets the seed first. The seed is dropped once the session id is known and saved as `pendingSeed` until then. | `deliver()`, `launch()`, `onSessionStarted()`. | — | The conversation saves `pendingSeed`. |
| **Generation ghost-start guard.** A start waiting for a slot or the old process's exit is dropped if `end()`/`dispose()` ran meanwhile; the slot is given back unless a newer start holds it. | `ensureProcess()` (line 355), `end()`, `dispose()`. | — | — |
| **Wait for the old process before a resume.** | `exited` from `session.ended`; `ensureProcess()` waits for it. | `ended` settles when `consume()` finishes (lines 203, 379). | — |
| **Fresh session once on a missing session.** Only for a resume that ended before the session started and whose output names the missing session; never twice in a row; the flag clears when a session starts. Re-sends a note, the unanswered messages, the backlog. | `onExited()` → `startFresh()` (line 674). | Decides `sessionMissing` (line 397): `spec.resume`, no `init` seen, and `MISSING_SESSION` (line 70) in the failure, the stderr tail, or a result set aside before `init` (`missingSaid`, line 497). | — |
| **Stale relaunch between turns.** Set by an `autoEffort` switch since launch, a failed `setModel`/no `setModel`, a failed `setEffort`, a failed or missing `setPermissionMode`, or (0.3.0) a memory window that differs from the one the process was launched with. Acted on only by `deliver()` between turns; the old process closes gracefully and the same session resumes, keeping the slot. Never mid-turn. | `applySettings()`, `setEffort()`, `deliver()`. | `setEffort` → `applyFlagSettings({ effortLevel })` (line 331); `setModel` → `Query.setModel` (line 343). | `settingsChanged()` calls `applySettings()`; `setAutoCompact()` calls it for the lead. |
| **Held messages at a usage limit.** The process is closed (`now`) *before* `turnEnded`, so anything the host delivers from inside it goes to a new process. Only unconsumed messages are held (the consumed one is in the session with the error). Held messages go first, under new ids, on the next `deliver()`. A late result from the closed process is reported with `usageLimit` too. `end()`/`dispose()`/`dropHeld()` forget them. A process lost at the limit holds the same way. | `handleResult()`, `onExited()`, `holdUnanswered()`, `dropHeld()`. | — | The machine pauses (`pause()`, `machine.ts` line 224): `releaseSlot`, `pauseRuntime`; the conversation keeps its own `held` list for messages delivered *during* the pause (`deliverTo()`, `conversation.ts` line 972) and delivers it on `resumeRuntime` (`conversation.ts` line 934); `Stop` emits `dropHeld` (`machine.ts` lines 392, 400). |
| **Usage-limit rule.** Only if the latest notice of some window this process reported is `rejected` **and** `apiError` is `rate_limit` or the error text matches `rate[ _]limit`, `usage limit`, `limit reached` or `hit your limit`. Never for an interrupted turn. `resetsAt` arrives in seconds and is turned into ms. | `usageLimitFor()` (line 769). | Reports `rateLimit` per window (`unifiedWindows`, read defensively) and `apiError` from the assistant message's `error`. | Pause, give up after the 4th window in a row ([State machine](State-Machine.md) rows 11, 11a). |
| **Run texts.** The outcome text is every turn's final text since the agent last took up work, oldest first, joined by blank lines, a repeat of the previous one not added. At most 8 texts and 60,000 characters (the newest always kept). New in 0.2.1: the outcome starts at the **last full answer**, a text of at least `FULL_ANSWER_CHARS` (400) from a turn that answered a message it was sent; an agent asked again rewrites its report, and the later full answer replaces the earlier one. Shorter texts after it ("Noted") are kept with it, and the text of a turn the backend started by itself (`consumed: []`, a finished background command) is never a full answer, so it cannot drop the report written before it; a backend that cannot tell (`null`) counts as answering. "(earlier text not shown)" goes first only when older texts were dropped and no full answer cut the start. The turn of a process being closed adds no text. Emptied when the outcome is sent unless background work runs, and by `end()`, `dispose()`, a lost process and a failed fresh start. | `addRunText(text, answers)`, `runText()`, `clearRunTexts()`. | `turnEnded.text` prefers the result string over the last text block. | Uses `text` and `lastText`. |
| **Background set, 3 s grace, `backgroundIdle`.** The set is per process and replaced on each event; an id that leaves it calls `host.backgroundEnded` (a wait the agent is in ends early); emptied when a process starts or ends and by `end()`/`dispose()`. When it empties, a 3 s timer calls `host.backgroundIdle` only if the same session is open, not closing, not in a turn, not busy and with no background work. `end('done')` with background work closes at once. | `backgroundChanged()`, `checkIdleSoon()`, `end()`. | Non-ambient task ids from `system/background_tasks_changed`. | `holds.background` read fresh; `BackgroundIdle` (row 19); background cap (row 22), which ends nothing unless the person set `backgroundWaitMinutes`. |
| **`turnStarted` moves `idle`/`waiting` to `running`** unless `info.pausedUntil` is set. | `turnStarted()` (line 682). | Sent on `init`, every stream event and every assistant message. | `Status` event (`machine.ts` line 423): ignored while a pause holds the agent. |
| **Draft throttle.** 70 ms; `append: ''` starts a block and clears the activity line. | `onDraft()`, `setDraft()`. | `content_block_start` (text or thinking) → `append: ''`; deltas → appends; an assistant message → `null`. | — |
| **Tool results** clipped to 12,000 characters; images through `host.storeImage`. | `toolFinished` handler. | `toolResultText()` (images as `[image]`) and base64 image parts. | `storeImage` stores a blob. |
| **Context size at every turn end** (read while the process is still up). | `handleResult()` calls `refreshContext()` (line 759) for every agent, before `turnEnded`, when the run ends normally (not at a usage limit, not while more input is unanswered). | `contextUsage()` → `Query.getContextUsage()`. | `turnEnded()` calls it again for the lead (`conversation.ts` line 784). |
| **Tiers read with `findTier`**, falling back to the 0.1.x `tiers` view. | `tierSettings()` (line 603). | — | — |
| **System text with the backend's caps.** | `launch()`: `systemAppend({ …, caps })`. | Appended to the `claude_code` preset. | `server/core/prompts.ts`. |
| **Backend choice.** No silent default: no backend → the agent fails with its program's reason (`noBackend()`, since 0.3.0), or "No agent backend is available: the program this tier runs on was not found on this machine." when the host gives none. `host.query` is only a test seam. | `backendFor()` (line 400), `launch()`. | — | `backend(agent)` (`conversation.ts` line 702) → the app's registry, with the agent's own program. |
| **Neutral texts.** Notices and errors written by the runtime name no CLI ("the program this tier runs on", "The agent process ended unexpectedly."). | `launch()`, `onExited()`. | — | — |

Not in the runtime any more (now in the Claude adapter): the `Channel` input stream, `DISALLOWED` tools, `STDERR_KEEP`, `toolResultText`, the SDK `Options`, the `[ede_diagnostic]` filter and the interrupted flag.

## Points to be aware of

- With `BackendCaps.midTurnDelivery` false, a message delivered during a turn is kept in `afterTurn` (still unanswered, so the agent stays busy) and sent when that turn's result arrives, before the run's end is decided; the next turn is part of the same run. `caps.consumedIds` is not read by the runtime (a `null` from the backend is enough).
- For the lead the context size is read twice per turn end (`handleResult()` and `Conversation.turnEnded()`); harmless.
- If `launch()` threw after `backend.open()` succeeded, the catch in `ensureProcess()` would drop the session without closing it. Nothing after `open()` is expected to throw.
- **Measured** (Claude Code 2.1.332): a background `sleep 7777` ran in its own process group, so Masthead's group signal did not reach it directly; it was gone 6 s after `close('now')`. Claude Code ends its background commands itself when closed. **Not measured**: a Claude Code process killed with SIGKILL (after the 3 s grace) before it can end them.

## Tests

`test/scopes-runtime.test.ts` (0.3.0, 14 tests, passing on 2026-11-28 on branch `work/agent-scopes` before this merge) covers the restart line, the out-of-memory end and the host calls with a fake backend. `test/agent.test.ts` (44 tests; all passed when run for this page on `next` on 2026-11-28, not run after the merge with this branch): the `agent:` tests drive this runtime through `ClaudeBackend` with a fake `query` (the `AgentHost.query` seam); the `runtime on fake:` tests drive it on the fake backend ([Fake backend](Source-Backend-Fake.md)). What was checked against a real Claude Code is listed on [Agent life cycle](Agent-Life-Cycle.md#checked-against-a-real-claude-code). The parking rules are tested on the fake backend in `test/waiting.test.ts`; the person's message during a shell call is checked live in `test/waiting.live.ts` (Claude Code only).

## Related pages

[Agent life cycle](Agent-Life-Cycle.md) · [State machine](State-Machine.md) · [server/core/machine.ts](Source-Core-Machine.md) · [server/core/conversation.ts](Source-Core-Conversation.md) · [Backend interface](Backend-Interface.md) · [Claude Code backend](Source-Backend-Claude.md) · [Fake backend](Source-Backend-Fake.md) · [Permissions and questions](Permissions-and-Questions.md)
