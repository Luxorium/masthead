# Agent life cycle

This page follows one agent from its start to its end **from the runtime's and the backend's side**: when a process starts, what happens during and after a turn, and how it ends or is resumed. The code is `server/runtime/agent.ts` (the `Agent` class, see [server/runtime/agent.ts](Source-Runtime.md)) and the backend behind it (`server/backends/`, see [Backend interface](Backend-Interface.md); for Claude Code, [Claude Code backend](Source-Backend-Claude.md)).

The statuses, the holds that keep an agent `waiting` (children, an awaited answer, background work, a usage-limit pause), and what an ended turn means for the team are decided by the core state machine: see [State machine](State-Machine.md) and [server/core/machine.ts](Source-Core-Machine.md). This page refers to them but does not repeat them.

## Terms

- **Turn**: one round of work by the model: it reads what it was sent, thinks, calls tools and writes a final message. A turn ends with the backend's `turnEnded` event (for Claude Code, a `result` message).
- **Session**: the backend's saved history of one agent's conversation, identified by a session id. A session outlives a process and can be **resumed**.
- **Process**: the running backend program for one agent. In the runtime the backend's `Session` object (`Agent.session`) stands for it; `hasProcess` is true while there is one.
- **Slot**: permission from the scheduler for one agent of a tier to have a process. See [Slot scheduling](Slot-Scheduling.md).
- **Run**: the turns since the agent last took up work; its outcome text joins all their final texts.

## 1. Start

The conversation creates every `Agent`: the lead (no session, no process, status `idle`), a sub-agent from `spawn_agent` (status `queued`, owing a report, with its task as the **seed**, the first message of a brand-new session), and restored agents (with their saved `sessionId`, or their saved task as seed if they never got a session). `spawn()` then calls `agent.start()`, which is `ensureProcess()`. The lead gets its first process only when its first message arrives.

## 2. Getting a slot

`ensureProcess()` returns at once if a start is already in progress or a usable process exists. Otherwise:

1. `starting = true` (so `busy` is true), and the current **generation** is noted. `end()` and `dispose()` increase it.
2. `scheduler.acquire(tier, id, owner)`, owner = the parent's id (the conversation id for the lead).
3. `queued` is shown only if the slot was not granted by the next microtask.
4. Once granted, it waits for the previous process to have fully exited (`exited`, from `session.ended`), so a resume never overlaps the old process.
5. If the generation changed meanwhile, the agent was ended while it waited (a slot can be granted in the same pass that freed it, after `end()` found nothing left to cancel): the start is dropped and the slot given back, unless a newer start now holds it. A stopped agent is never launched.
6. A cancelled request (`SlotCancelled`, the agent was stopped while queued) is dropped quietly. Any other refusal, such as `TierOff` (the tier was set to 0 while the agent waited), goes to `host.processLost()`, as does an exception thrown by `launch()`.

### Giving the slot back while waiting (parking, 0.3.0)

A sub-agent that only waits (between turns, on its helpers or an answer; or inside the wait tool, `wait_for_news`) gives its slot back and keeps its process: the conversation calls `Agent.park()`, which asks `Scheduler.park()` and, if it agrees, sets `parked` (`info.parked: true`). `park()` does nothing for the lead, without a session, while the process is starting or closing, while compacting, or when already parked. When and why the conversation parks an agent, and the scheduler's rules, are on [Slot scheduling](Slot-Scheduling.md#parking).

A parked agent takes its slot back before it does anything: `reclaimPlace()` calls `scheduler.acquire()` for the parked id and resolves true once it holds the slot (at once if it was not parked), false if it was ended or its tier switched off meanwhile (a refusal other than a cancel goes to `host.processLost()`). It shows `queued` while it waits, unless asked to be quiet, and goes back to its status after. Only one request runs at a time (`reclaiming`). `sessionGone()`, `end()` and `dispose()` clear the parked mark (`unparkLocal()`).

## 3. Opening a session: `launch()`

1. **Backend.** `host.backend(agent)` (the app picks the agent's own program, `AgentInfo.backend`, fixed when it was created; for an agent without one, the backend named by the tier's profile, `claude-code` by default; in each case only if it is available). If there is none, the agent fails with its program's reason (`noBackend()`: for example "Codex is not signed in. Run `codex login`."), or "No agent backend is available: the program this tier runs on was not found on this machine." when the host gives none, and its slot is released. Only tests use the other way in, `host.query`, which builds a Claude Code backend around a stand-in for the SDK's `query()`.
2. **Model and effort.** Tier settings come from the team profile (`findTier`), or the 0.1.x `tiers` view. The lead takes the tier's current model; other agents keep the one they were created with. With automatic effort the agent's level is capped at the tier's ceiling; without, it is the tier's level.
3. **Input.** A new session (no `sessionId`) gets the seed first, then the backlog (messages accepted before the process existed). All of it is kept in `sent`.
4. **Reset per process**: `resumedFrom`, `launchedAutoEffort`, rate-limit notices, the usage-limit flags, `stale`, `inTurn`, the background set, `closing`.
5. **`backend.open(spec, events)`** with `resume` (if there is a session), model, effort, folder, Masthead's system text (`systemAppend()`, given the launch effort and the backend's caps), the team tools bound to this agent (only the lead's include `ask_person`), `canAskPerson` (lead only; read by the Codex and fake backends for the program's own question request, not by Claude Code), the permission mode, `lean` (never the lead) and, new in 0.3.0, `memoryWindow` when `host.memoryWindow(agent)` gives one: the lead's, while automatic tidying is on ([Compact team](Compact-Team.md#the-leads-program-window)). The window is noted as `launchedWindow`. For a backend with one process per session (`caps.sessionEnv`: Claude Code, the fake) it also asks `host.processScope(agent)` and passes the answer as `scope` when there is one (0.3.0: only on Linux with Masthead as a systemd user service; a new scope for every process, see [scopes.ts](Source-Service.md#scopests)).
6. Every message in `sent` is sent with its id; the status becomes `running`. A process opened only for a compaction (section 11) sends nothing and sets no status.

For Claude Code, `open()` starts the Agent SDK's `query()` in streaming-input mode with Claude Code's own system prompt plus Masthead's text, the team tools as an in-process MCP server, the built-in tools that would bypass the team turned off, partial messages for live drafts, adaptive thinking with summarized display, and the process started in its own process tree so a stop ends the commands it started. With a `scope` the process is started inside that systemd scope instead, outside Masthead's own service, so a stop also reaches what left the process tree, and its memory is its own; if the scope cannot be made the process starts the old way. Details on [Claude Code backend](Source-Backend-Claude.md) and [scoped.ts](Backend-Interface.md#serverbackendsscopedts).

## 4. Turns

- **Turn start.** The backend's `turnStarted` (Claude Code: `system/init`, any stream event, any assistant message) sets `inTurn` and cancels the background grace timer and the stall timer (below). It is ignored while the process is being closed. If the agent is `idle` or `waiting` and not paused at the usage limit (`info.pausedUntil`), it becomes `running`: backends also start turns by themselves, for instance when a background command finishes. A turn the backend starts by itself while the agent is parked cannot be held back: the runtime asks for the slot back quietly (`reclaimPlace({ quiet: true })`), and the turn runs before the slot is back.
- **Steps.** The runtime calls `stepStarted()` when a turn begins or a tool returns. The conversation then forgets wakes from earlier model steps. Event order makes a later delivery visible to `wait_for_news` even in the same millisecond.
- **During the turn.** Text, thinking and tool events become transcript items; the live draft is sent at most every 70 ms (a new block is sent at once and clears the activity line); a tool call sets the activity line and its result is clipped to 12,000 characters, with images stored through `host.storeImage`.
- **Messages during a turn** go straight into the running process, each with a new id in `unanswered`.
- **Messages to a parked agent** go to its backlog; `deliver()` calls `reclaimPlace()`, and when the slot is granted `flushBacklog()` sends them the usual way. A message during a compaction waits in the backlog too.
- **The person's message during a long shell call.** Inside a shell call nothing reaches the model until the call returns. `userSend()` calls `personWrote()`: if the session has `yieldTool`, the agent is in a turn and the process is not closing, every open `Bash` or `PowerShell` call (`SHELL_TOOLS`) that has run for at least 10 s (`YIELD_SHELL_AFTER_MS`) is moved to the background. On success the agent's chat gets "Moved the running command to the background so <Name> could read your message."; a refusal or error changes nothing and the message waits as before. Only Claude Code has `yieldTool` (`Query.backgroundTasks()`); on Codex nothing changes. Measured with Claude Code 2.1.332: the command carried on and finished, and the message was answered in the same turn, but Haiku first went on with its task and answered at the end of that turn, so sooner than with the call blocking, not necessarily at once ([Claude Code backend](Source-Backend-Claude.md)).
- **Turn end.** The backend names the ids the turn consumed (Claude Code lists at most 64 in a result; past that the adapter adds the ones Claude Code reported taken up, see [Claude Code backend](Source-Backend-Claude.md)). They leave `unanswered`; a turn the backend started by itself names none (`[]`) and removes none; a backend that cannot tell (`null`, e.g. an older Claude Code that never names them) clears everything, so an agent can never stay busy for ever. A result from a process being closed (an ended agent whose running turn was let finish) stops here: it is no part of any run. Otherwise the turn's final text is added to the run, marked as answering unless the turn consumed nothing (`[]`). Then:
  - if anything is still unanswered, another turn follows; an error is shown as a notice and the agent stays `running`. If no turn has started after `Agent.unansweredGraceMs` (60 s), the rest counts as answered, the notice "A message to this agent got no turn of its own; Masthead counts it as answered." is added and `turnEnded` is called, so the agent never shows working for ever (`stallCheck()`);
  - otherwise the run text is emptied (unless background work runs), the real context size is read while the process is still up, and `host.turnEnded(agent, { text, error, interrupted })` hands the decision to the machine (finish, wait, or go idle).

The outcome text is every turn's final text since the agent took up work, because a message that lands as a turn ends makes the backend run one more turn whose reply is often only "Noted". It starts, though, at the last **full answer**: a text of 400 characters or more (`FULL_ANSWER_CHARS`) from a turn that answered a message it was sent. A later full answer replaces an earlier one (an agent asked again rewrites its report); short texts after it stay with it; and a turn the backend started by itself (a finished background command) never replaces it. At most the newest 8 texts and about 60,000 characters are kept; when older ones were dropped and no full answer cut the start, the text starts with "(earlier text not shown)".

A process that ends mid-turn still counts the turn in `usage.turns` and sets `usage.costPartial`, because the backend reports cost only when a turn finishes.

## 5. Background work

A backend that reports background commands (`caps.background`; Claude Code does) sends the full set of running ones each time it changes. The set belongs to one process.

- A turn that ends while background work runs still calls `turnEnded`; the machine keeps the agent `waiting` (the background hold). The run text is kept.
- While a helper that owes a report is held only by background commands, its parent's transcript says so once (""x" has finished its turn but is waiting on a background command; its report comes when that ends."; `Conversation.tellReportWaits()`; " (at most N minutes)" is added only when the person set `backgroundWaitMinutes`); it is said again after the helper is woken or sent more work.
- Such a helper keeps its process and its slot: it is never parked, because the backend starts a turn by itself when the command ends.
- By default (0.3.0) nothing ends it for waiting: there is no cap unless the person sets `backgroundWaitMinutes` ([State machine](State-Machine.md) row 22). After 10 minutes (`BACKGROUND_TELL_MS`) its parent is told once, as a message it reads (`Conversation.tellBackgroundLong()`); see [Team rules](Team-Rules.md#background-commands).
- When the work ends, the backend starts a turn by itself; its result names no message and its outcome carries the earlier turn's text too (its own text never replaces an earlier full answer).
- If the set empties and no turn starts within 3 s (`BACKGROUND_GRACE_MS`), the runtime calls `host.backgroundIdle(agent)` (only if the same process is still open, not closing, not in a turn and not busy), and the machine releases the hold.
- `end('done')` while background commands run closes the process at once instead of letting it finish, so it never waits for them. What that does to the command was measured with Claude Code 2.1.332: a background `sleep 7777` ran in its own process group, so Masthead's group signal did not reach it directly, but it was gone 6 s after `close('now')` all the same: Claude Code ends its background commands itself when it is closed. Not measured: a Claude Code killed (SIGKILL after the 3 s grace) before it can end them.
- If the process exits instead, the process-lost path runs (section 8).

## 6. Usage limit

A turn counts as stopped by the usage limit only if the latest rate-limit notice of some window this process reported has status `rejected` **and** the error is classed as a rate limit (`apiError: 'rate_limit'`, for Claude Code the assistant message's `error`) or says so. A busy API, a network or a tool error has no rejected notice behind it and is an ordinary error. An interrupted turn never counts.

Then the runtime, before calling the host:

1. moves the messages this process was sent and no turn consumed into `held` (as content, so they do not count as busy; the message the failed turn consumed is already in the session with the error and is not sent again);
2. clears `unanswered`, marks the process `limited`, sets `backgroundStopped` if background work was running;
3. closes the process at once, so nothing stays queued inside it and no turn can start by itself during the pause;
4. calls `turnEnded` with `usageLimit: { resetsAt }` (ms; backends report seconds), even if more input was queued.

Anything the host delivers from inside that `turnEnded` goes to the backlog of a new process, never to the closing one. A result that was already on its way from the closed process is reported with `usageLimit` too (the machine treats repeats as one pause). A process that *dies* at the limit calls `processLost(agent, message, usageLimit)` and holds its messages the same way.

The machine then pauses the agent until `resetsAt` and releases its slot; messages sent to it during the pause are kept by the conversation and delivered when the pause ends. The next `deliver()` sends the runtime's held messages first, under new ids, in a new process that resumes the session. `dropHeld()` forgets them; `end()`, `dispose()` and the machine's `dropHeld` effect (on a stop) call it. See [State machine](State-Machine.md) rows 11, 11a and 20.

## 7. A session that no longer exists

If an agent's session was deleted or moved, a resume cannot work. The backend says so with `exited({ sessionMissing: true })`. Claude Code reports it only as text, so the Claude adapter's rule is narrow: the process was a resume, it ended before reporting `init`, and the failure, the last 4,000 characters of Claude Code's error output, or a result set aside before `init` contains "No conversation found with session ID". Any other failure is reported as a lost process, so a session is never thrown away because of a network or sign-in problem.

The runtime then starts fresh, **once**: it forgets the session id and seed, adds the notice "The earlier session could not be found, so its context is lost. This agent starts fresh.", and launches a new session whose input is a note to the agent saying the same, then every message the old process was sent and never answered, then the backlog. A second missing session in a row is not retried; the flag clears when a session does start.

## 8. Process lost

Codex agents share one app-server, and its end is mostly handled inside the Codex backend: a working agent's turn is carried on once after a restart (the runtime sees one turn and an info notice); a turn the person stopped (before the end, or while it waited) ends as interrupted with no notice, as a healthy one would; an idle agent is told nothing and its thread reopens when next used. Only a second end during the carried-on turn, a restart that keeps failing, or a reopen whose Codex commands fail ("Codex could not be started. Masthead's log has the details.") reaches the runtime as `exited`, and then as below. See [When the app-server ends unexpectedly](Source-Backend-Codex.md#when-the-app-server-ends-unexpectedly).

If the session ends without Masthead asking (`closing` is false) and it is not a missing session, the runtime clears `unanswered` and the run text (after holding messages if it was the usage limit) and calls `host.processLost(agent, failure or 'The agent process ended unexpectedly.', usageLimit?)`. A failed `open()` and a refused slot come the same way. The conversation cancels the agent's open approvals and feeds `ProcessLost` to the machine: an error notice, the slot released, then a pause at the usage limit, or for a sub-agent a failure reported to its parent, or for the lead `waiting`/`idle`.

**Out of memory (0.3.0).** When the process ran in a scope and the backend's `exited` carries `outOfMemory` (the scope's `Result=oom-kill`, or an `oom_kill` count in its `memory.events`; see [scopes.ts](Source-Service.md#scopests)), the runtime calls `processLost(agent, message, undefined, true)` with a plain message built by `exitReason()` ([exitreason.ts](Backend-Interface.md#serverbackendsexitreasonts)): `Stopped because it ran out of memory: its programs passed the limit of <limit> per agent, so the system stopped them. A message resumes it.`, or, without a limit, `Stopped because it ran out of memory: the computer had none left, so the system stopped its programs. A message resumes it.` Nothing restarts it by itself, since memory is probably still short; a message wakes it on its saved session as usual. For a helper the conversation also adds that message as an error notice, `<Name>: <message>`, to the lead's transcript, so the person sees it in the main chat; the lead gets it in the usual failed report. A helper over a 1 GB limit was run this way by `test/scopes.live.ts` (2026-11-28): only it failed, with this message; the lead's scope and Masthead carried on. A whole-computer out-of-memory kill has not been tried.

## 9. Stop, end, dispose

- **`interrupt()`** (the lead's Stop button) ends the current turn and keeps the process and session; only while `running`.
- **`end(status, error?)`** is how the machine's `end` effect ends an agent: it cancels a queued slot request, increases the generation (so a waiting start is dropped), marks `closing`, clears backlog, unanswered messages, run text, held messages and the background set, closes the session (`graceful` for `done` with no background work: the backend finishes on its own; `now` otherwise), calls `host.processesEnded(agent)` (0.3.0: with scopes, what the agent's programs left running is stopped now, and a program still exiting is stopped with its scope when it exits), releases the slot and sets the status. Because `closing` is set, the session's end is not treated as a crash.
- **`dispose()`** does the same but always closes at once and leaves the status alone (and does not call `processesEnded`). `Conversation.shutdown()` uses it for agents that are not live sub-agents (the lead and finished agents); live sub-agents are stopped through the machine with "Masthead was closed while this agent was working.".

**What an agent's programs leave running (0.3.0, Linux service with scopes).** Each run of the program has its own scope. A stop by Masthead (`kill`/abort of the process) stops the whole scope. When the program ends by itself while the agent lives on, what it left running in its scope (a browser it launched, a dev server, a `nohup` job) stays until the agent ends, is archived, its chat is deleted, or the person presses Stop on the lead or Stop all, as it would have stayed inside the service before. A restart of Masthead stops all of it by default; with the setting `keepAgentProcesses` it is kept for its agent (6 hours if the agent is not woken). Without scopes (started by hand, macOS, Windows) a program that left the process group runs until the service or the computer stops, as before. Table of events: [scopes.ts](Source-Service.md#lifetimes).

## 10. Resume

A `done`, `failed` or `stopped` agent has no process but keeps its `sessionId`. When the machine wakes it, `deliver()` puts the message in the backlog and `ensureProcess()` gets a slot (it may queue like a new agent), waits for the old process to have exited, and launches with `resume`. An agent that never got a session gets its saved seed first. Who may wake whom is on [Team rules](Team-Rules.md).

**After a restart (0.3.0, with scopes).** `Conversation.restore()` sets `agent.restartLine` for each agent that is not archived, from the host: `(Masthead restarted: programs you had left running are still running.)` when something of it was kept, `(Masthead restarted: programs you had left running were stopped.)` for a helper the restart stopped while it worked, else nothing; the lead is asked with `cutOff` false there, and again with `cutOff` true by `afterRestart()` when it gets a restart turn, so the line rides on that turn (an idle lead in a quiet chat gets none unless its programs were kept). `deliver()` puts it, once, in front of the first message it sends next (the first held message when there are held ones; for content with pictures as a text part before them), then clears it. Without scopes there is no line. Its effect on a real agent has not been tried; `test/scopes-runtime.test.ts` covers the wiring.

The same path relaunches a **stale** process. Settings the running process cannot take mark it stale: a change of the automatic-effort switch (the tools are built at launch), a model or effort change that did not reach the session (`setModel` missing or rejected, `setEffort` rejected), and (0.3.0) a memory window that is not the one the process was launched with: the setting `compactTokens` or automatic tidying (the setting or the chat's switch) changed for the lead. The next message that arrives between turns (nothing unanswered, no turn running, no background work) closes the process gracefully and resumes the same session in a new process, keeping the slot. It is never relaunched mid-turn: a message during a turn goes into the running process.

## 11. Compaction between pieces of work

`compact({ note? })` shortens the agent's memory through the backend session's `compact()`. The conversation calls it for the team's compact step and, since 0.3.0, for a helper whose own memory is full ([Compact team](Compact-Team.md#a-helpers-own-memory)); at most 3 run at once in a conversation.

- **Never mid-turn.** It refuses (`ok: false`, "It is working; it can be compacted once it is idle.") while a turn runs, a message is unanswered or a start is in progress. An agent with no session yet has nothing to compact (`ok: true`). A second call while one runs gets the same promise; the `compacting` getter is true meanwhile.
- **Without a process** the session is resumed quietly for it: a slot is taken (given up after 60 s with "No free place to run it came up within a minute; try again later."), nothing is sent and no status is set, so a finished agent stays `done`. Afterwards the process is closed again and the slot released, unless messages are waiting.
- **Messages delivered meanwhile** wait in the backlog and are sent afterwards into the same process. An agent that is not live (a finished helper given new work) shows `queued` while its work waits behind the compaction, never `done`.
- **The note.** If the compaction succeeded and the caller gave a `note`, it goes before the agent's next message, once. The conversation gives every helper one (who it is, who started it, its task, whom its final message reports to, which helpers still work for it); the lead gets none.
- **Between turns.** Compaction leaves the run text and report debt unchanged. Codex adds its own compaction turn to the count via `turnCounted()`. The runtime reads the context size again afterwards.

## Checked against a real Claude Code

> 0.3.0-beta.1 (branch `work/agent-scopes`, 2026-11-28): the scope, out-of-memory and restart-line parts above were read from the code; the scope and out-of-memory behaviour was also run with `test/scopes.live.ts` (Linux, systemd 262, cgroup v2, Claude Code on Haiku). The rest of the page is as checked below.

These were checked on 2026-11-27 against Claude Code 2.1.331 (Haiku) with throwaway harnesses that drove the 0.1.4 `Agent` class, before its Claude Code code moved into `server/backends/claude/session.ts`; the adapter says it carries that behaviour over unchanged. They were not run again for this page.

- **Background work:** with `sleep 20` in the background, the turn's result came at 3.5 s, then task updates, an empty `background_tasks_changed` and `init` at 22.8 s, then the self-started turn's result (its `origin.kind` was `task-notification`). The grace path: a task stopped with `Query.stopTask()` gave `task_notification` (stopped) and an empty `background_tasks_changed`, Claude Code started no turn, and `backgroundIdle()` fired 3.0 s later.
- **Missing session:** after the session's `.jsonl` file under `~/.claude/projects/<folder>/` was deleted, the resume wrote an `error_during_execution` result "No conversation found with session ID: …" before any `init`; the notice appeared once and the message was answered by a new session.
- **Lead model change:** after `setModel()`, the next turn's `init` and assistant message named the new model, in the same process.
- **Automatic-effort switch:** the next message started a new process that resumed the same session; its `init` listed the team tools without `set_effort` and `set_agent_effort`, the agent still knew the first message, and the new message was answered.
- **Effort change mid-turn:** `applyFlagSettings({ effortLevel })` sent during a turn applied from the next request of the same turn.
- **Rate limits:** a real `rate_limit_event` carried `utilization` as a fraction (0.33) and `resetsAt` in seconds since the epoch.

`npm run test:live` (real Claude Code, Haiku for every tier; not run for this page) covers background work in its fourth round and, in its sixth round, the automatic-effort relaunch together with a deleted lead session file; the seventh round switches automatic effort back.

## Covered only by tests

- **The usage limit** (a `rejected` notice, held messages, the closed process, late results, a process lost at the limit) has never been seen for real; it is covered by `test/agent.test.ts` with a fake `query` and on the fake backend.
- **A Claude Code that never names consumed messages** (`consumed: null`): unit test only.
- **A failed `setEffort`** relaunching the process: fake backend only (Claude Code's `applyFlagSettings` was not seen to fail).
- **Tool-result images stored as blobs**, **a self-started turn moving a `waiting` agent to `running`**, and **a backend without background tracking**: fake backend only.
- **The generation guard** (an agent ended while waiting for a slot is never launched): unit test only.

The `runtime on fake:` tests in `test/agent.test.ts` run this runtime on the fake backend ([Fake backend](Source-Backend-Fake.md)); the `agent:` tests run it through the Claude adapter with a stand-in for the SDK's `query()`. All 44 passed on 2026-11-28.

## Related pages

[server/runtime/agent.ts](Source-Runtime.md) · [State machine](State-Machine.md) · [server/core/machine.ts](Source-Core-Machine.md) · [server/core/conversation.ts](Source-Core-Conversation.md) · [Backend interface](Backend-Interface.md) · [Claude Code backend](Source-Backend-Claude.md) · [Slot scheduling](Slot-Scheduling.md) · [Team rules](Team-Rules.md)
