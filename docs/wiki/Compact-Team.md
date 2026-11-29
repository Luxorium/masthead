# Compact team

A long chat gathers many finished helpers, and the lead's memory (its context) fills up. **Compacting the team** ("tidying the team" in the page and the guide) archives the finished helpers the lead no longer needs and compacts the memory of everyone who stays, the lead last. It is new in 0.2.0. In 0.3.0 Masthead checks more often (when reports arrive, when helpers end, every two minutes), a helper whose memory is full compacts on its own, the lead's program gets a memory window that compacts it during a long turn, and every run is kept in a history. The design is `docs/plans/0.2.0/compact.md`; the code is `server/core/tidy.ts` (the thresholds) and the sections "archived helpers and team compaction" and "a helper's own memory" of `server/core/conversation.ts`. The user guide's page is [`docs/guide/tidying-a-long-chat.md`](../guide/tidying-a-long-chat.md).

Everything here was read from the code. It is covered by `test/compact-app.test.ts`, `test/tidy.test.ts` (the 0.3.0 triggers, a helper's own memory, the program window, the history), `test/machine.test.ts`, `web/test/compact.test.ts`, `web/test/compact-history.test.ts` and the live test described on [Live tests](Live-Tests.md).

## When it runs

Every number lives in `server/core/tidy.ts`, whose header comment explains the rules in one place. Before 0.3.0 the numbers were constants in `conversation.ts` and the only automatic check was the lead's turn end.

| Name in `tidy.ts` | Value | What it is |
|---|---|---|
| `TIDY_HELPERS` | 10 | Finished helpers that set off a tidy (and the cool-down between two). |
| `TIDY_MEMORY_SHARE` | 0.7 | The share of an agent's window (`usage.contextMax`) at which its memory counts as full. |
| `compactTokens(settings)` | 200,000 by default (`DEFAULT_COMPACT_TOKENS`) | The setting `compactTokens`: tokens of `usage.context` at which memory counts as full, whichever comes first with the 70 % ([Configuration and settings](Configuration-and-Settings.md)). |
| `TIDY_PARALLEL` | 3 | Compactions at once in one conversation, team tidies and helpers' own together. |
| `TIDY_CHECK_MS` | 2 minutes | How often the timer checks the thresholds while anything works. |
| `HELPER_RETRY_MS` | 10 minutes | How long a helper whose own compaction failed is left alone. |
| `COMPACT_HISTORY_MAX`, `COMPACT_HISTORY_NAMES` | 20, 30 | Runs kept in the history, and names kept per list in one run. |

`memoryFull(usage, tokens)` applies the same rule to the lead and to every helper: full at 70 % of the window or at `compactTokens` tokens, and it says why ("75% full", "at 230k tokens"). A "finished helper" is one that is not the lead, not live and not archived (`archivable()`).

### The person's /compact

Text sent to the lead of an existing conversation that is exactly `/compact`, optionally followed by words, with no images, is not chat: `App` calls `Conversation.startCompact(words)` (see [Browser/server protocol](Browser-Server-Protocol.md)). The words go to the lead as the flow's `note`. It starts a tidy whatever the thresholds say (trigger `person`). Before 0.3.0, sent with images or to a helper it was an ordinary message, so Claude Code ran its own `/compact` on that agent. Since 0.3.0 both are refused on Claude Code ("To tidy the team, send /compact on its own to the main assistant.", [Team rules](Team-Rules.md#commands-typed-in-the-message-box)); to a Codex agent it is plain text.

### Automatic checks: `tidyCheck(trigger)`

Every automatic start goes through `tidyCheck()`. It does nothing unless automatic tidying is on, no tidy is running (`compactRunning()`), the person has no approval or program question open for the lead (`holds.approvals`), the lead's `ask_person` question card is not open (`openAsk`; [The lead's question](Source-Core-Conversation.md#the-leads-question-ask_person)) and the lead is not paused at a usage limit (`holds.pause`). These conditions hold back only the team tidy: a helper's own compaction and the lead's program window do not depend on them. Then it starts a tidy with `startCompact('', { auto: true, trigger, reason })` if either:

- **the helper count**: there are 10 or more finished helpers **and** at least 10 more helpers have finished (archived ones counted) since the last tidy (`meta.compactMark.finished`); or
- **a full memory**: the lead's memory is full, memory is "armed", **and the lead is between turns** (not `running` or `queued`, not busy).

The reason is "the team has N finished helpers", "the lead's memory is N% full" or "the lead's memory is at Nk tokens".

**The cool-down** is `meta.compactMark = {finished, memoryArmed}`. An automatic tidy records the helpers finished so far and disarms memory if memory set it off. A `/compact` records the helpers finished so far and disarms memory. Memory re-arms at a check where it is no longer full; that check starts nothing.

### The triggers

| Trigger | Checked when | Helper count | Full memory |
|---|---|---|---|
| `turn-end` | The lead's turn ends, not interrupted and without an error (`leadTurnEndedForCompact()`), unless that turn end carries on or ends a flow already under way ([Asking the lead](#asking-the-lead), [Compacting memory](#compacting-memory)). | Yes. | Yes. |
| `report` | A helper's report reaches the lead (`report()`). | Yes, also mid-turn. | Only if the lead is between turns. |
| `finished` | Any helper ends: done, failed or stopped (the machine's `end` effect). | Yes, also mid-turn. | Only between turns. |
| `timer` | Every `TIDY_CHECK_MS` on the conversation's shared 30-second timer (`tick()`). With automatic tidying on, the timer runs while any agent is live or the lead is busy (`needsTimer()`). | Yes, also mid-turn. | Only between turns. |
| `person` | The person's `/compact`. | Starts whatever the thresholds say. | — |

`report` and `finished` go through `tidySoon()`: one check just after (`setImmediate`), so a report and the helper ending that sent it make one check, named after the first. Nothing is checked after `shutdown()`.

**Mid-turn**, a tidy started by the helper count works like this: the request to call `compact_team` is delivered into the lead's running turn (Claude Code folds it in at its next step); `compact_team` may be called mid-turn; archiving and the helpers' compaction happen at once; the lead's own compaction waits for its turn end, as in 0.2.x. A lead turn end that was interrupted or failed also lets a flow waiting in `compacting` carry on: the lead is between turns all the same.

A full memory never starts a tidy mid-turn. During a long turn the lead's own program keeps its memory in check (next section).

### The lead's program window

While automatic tidying is on, the lead is launched with a memory window of its own: `Conversation.memoryWindow(agent)` (the `AgentHost` method) gives `programWindow(compactTokens)` = `compactTokens / 0.7`, rounded (285,714 for the default 200,000), so the 70 % mark of that window is the setting. It goes to the backend as `SessionSpec.memoryWindow`; Claude Code takes it as `settings.autoCompactWindow` (at least 100,000) and compacts the lead by itself near the end of that window, also in the middle of a turn ([Claude Code backend](Source-Backend-Claude.md#the-memory-window-autocompactwindow)). Helpers, Codex and agents with tidying off use their program's own window. The fake backend ignores the window passed for a Claude Code lead.

The window is set at launch only. When it changes (the setting `compactTokens`, the setting `autoCompact`, or the chat's switch, whose `setAutoCompact()` calls the lead's `applySettings()`), the lead's process is marked stale and relaunched, same session, at its next message between turns ([Agent life cycle](Agent-Life-Cycle.md#10-resume)).

### Automatic tidying on or off

`autoCompactOn()` is true when the setting `autoCompact` is not `false` **and** the conversation's `meta.autoCompact` is not `false`. The setting ("Tidy the team automatically") is on by default; a missing value becomes `true` ([Configuration and settings](Configuration-and-Settings.md)). The per-chat switch ("Tidy this chat's team automatically") sends `auto_compact`; `setAutoCompact(on)` stores `false` for off and removes the field for on. So the switch can only turn tidying off for one chat: with the setting off, switching it on in a chat changes nothing, and the page shows it disabled.

With automatic tidying off:

- Nothing starts by itself, no helper compacts its own memory, the timer does not run for tidying, and the lead gets no program window.
- Once per conversation, when the team has 10 finished helpers or the lead's memory is full (70 % or `compactTokens`), the person's next message to the lead is prefixed with a line from `compactHint()`: "Masthead: … You may suggest once, in your reply, that the person type /compact to tidy the team." `meta.compactSuggested` is then set, so it is not said again.
- `/compact` still works, and the lead's choice goes to the person on a card (below).

The `auto` flag is taken when a flow starts, so changing the setting does not change a flow already under way.

## A helper's own memory

New in 0.3.0. A helper (never the lead) whose memory is full compacts on its own, without a team tidy, at one of two safe points (`helperMemoryCheck(agent, at)`):

- **`waiting`**: its turn ended and the machine keeps it `waiting` (for its own helpers or an answer). It is checked just after the backend has closed the turn (`setImmediate`), and only if it is still waiting, not busy and its process is up. It compacts through that process. Messages that arrive meanwhile (a child's report) wait in its backlog and go out after the compaction.
- **`wake`**: it had finished (not live) and is given new work, by `send_message` from any agent or by the person's message. The check runs just before the message is delivered, only if it has no process and is not busy: its session is resumed for the compaction (holding a slot), the message waits in the backlog and goes out afterwards into the same process. Meanwhile the helper shows `queued`, never `done` ([Agent life cycle](Agent-Life-Cycle.md#11-compaction-between-pieces-of-work)).

It is skipped, and tried again at its next safe point, when automatic tidying is off, the helper is archived or has no session yet, it is already compacting (`Agent.compacting`), it has background commands running, 3 compactions are already running in the conversation (it never queues for a place), its own compaction failed less than 10 minutes ago (`helperFailed`, kept in memory only), or a team tidy in `compacting` still has it in `pending`. And of course when its memory is not full.

`Agent.compact()` itself refuses during a turn, with a message unanswered or with a start pending, so a helper is never compacted mid-turn. Reports are not touched: a helper's report is sent when its turn ends, before any compaction; a compaction leaves report debt and status as they were (apart from `queued` above). Codex counts its own compaction turn, as in [Compacting memory](#compacting-memory).

Each own compaction adds a run to the history with trigger `helper-memory`, the reason "bravo's memory is at 230k tokens" (or "… N% full"), and `compacted: [bravo]` or `failed: [{ name: 'bravo', why }]`.

## The compaction note

After any compaction of a helper that succeeded, from a team tidy or its own, the helper's next message starts with one line (`compactNote()`), because the summary may have dropped who it works for:

> [Masthead compacted your memory. You are bravo, started by alpha. Your task: Find the slow query. Your final message is your report to alpha. Still working for you: delta.]

"started by …" is there when it has a parent, the report sentence when it owes its parent a report, and "Still working for you" when it has live helpers. The task has its whitespace collapsed and is cut to 300 characters. The lead gets no note. The agent keeps it in `compactNote` and puts it before the next message only, once.

## The shared limit

All compactions of one conversation go through `compactAgent()`, which runs them in one `Limiter` of `TIDY_PARALLEL` (3): the team tidy's helpers, the lead's, and helpers' own. A compaction that finishes hands its place straight to the next one waiting, so a newcomer cannot slip in between. A team tidy's compactions wait for a place; a helper's own compaction never waits (it is skipped when all 3 are taken).

## History

New in 0.3.0. `meta.compactHistory` keeps the last 20 runs, oldest first, saved with the conversation (`CompactRun` in `shared/protocol.ts`): `at` (start, ms), `ms` (how long), `trigger` (`CompactTrigger`: `person`, `turn-end`, `report`, `finished`, `timer`, `helper-memory`), `reason?`, `outcome` (`done` or `cancelled`), `archived` and `compacted` (names) and `failed` (`{ name, why, brief? }`). `withRun()` keeps the newest 20 and caps each list at 30 names (`archived` and `compacted` then end with "+N more").

A run is added (`recordRun()` for a team tidy, `addRun()` for both):

- when a team tidy ends (`done`): `compacted` is everyone in `compactOrder()` but the failed ones;
- when it is cancelled: by the person's Cancel, Not now on the card, the lead not choosing, or a restart in `asked`. `compacted` is empty; `archived` too unless archiving had begun;
- after each helper's own compaction (above).

The trigger is the flow's `CompactState.trigger` (for a flow saved before 0.3.0: `turn-end` if automatic, else `person`). Each run is saved at once, and a `compact` message carrying the whole history goes to every tab.

Where to see it:

- **The page**: "Last tidied 14:05: archived 3, compacted 5" in the Team panel opens the list of runs ([CompactHistory.svelte](Source-Web-Components.md); the words are in `web/src/lib/team/history.ts`).
- **The lead**: `read_archive` without a name ends with "Last tidying runs (UTC):" and the last 5 runs, one line each (`historyLines()`), also when no helper is archived ("No archived helpers." then the runs). A line reads like "- 2026-11-28 14:05, the timer (the lead's memory is at 230k tokens): archived 3; compacted bravo, charlie; not compacted: delta (still working), 1m10s." When a program becomes unavailable, the history uses the short reason in `brief`. The page shows the full reason in `why` and any steps to take. Named archive chats use the short reason on the corresponding failed-start notice.

## The phases

The flow's state is `meta.compact`, a `CompactState` from `shared/protocol.ts`, saved with the conversation. Its `phase` is one of:

| Phase | Meaning | Next |
|---|---|---|
| `asked` | The lead has been asked to choose who to keep. | `proposed` (automatic off) or `archiving` (automatic on) when the lead calls `compact_team`; `cancelled` if it does not. |
| `proposed` | The person sees the card. | `archiving` on Tidy up; `cancelled` on Not now. |
| `archiving` | The chosen helpers are being archived. | `compacting` straight away. |
| `compacting` | Each agent that stays compacts its memory, helpers up to 3 at a time ([the shared limit](#the-shared-limit)), then the lead; `pending` lists who is left. | `done`. |
| `done` | Finished; the summary notice has been added. | A later tidy replaces it. |
| `cancelled` | Stopped by the person, declined on the card, or left unanswered by the lead. | A later tidy replaces it. |

The other fields: `id`, `auto`, `reason?`, `keep` (`CompactKeep[]`: `name`, `why`, `forced?`), `archive` (names), `note`, `pending`, `compacted?` (completed agents), `failed` (`{name, why}`), `startedAt`, and since 0.3.0 `trigger?` (what set it off; [History](#history)). A flow is "running" in any phase but `done` and `cancelled`; a second `/compact` meanwhile only adds the notice "Tidying the team is already under way."

Every change goes through `setCompact()`, which saves the meta and calls `App.compactChanged()`. That sends `{t:'compact', convId, compact, history}` (`history` is `meta.compactHistory`, 0.3.0) and then `{t:'archived', convId, agents}` (the agents with `archived` set) to every tab.

## Asking the lead

`startCompact()` adds the person's `/compact` line to the lead's chat (not for an automatic tidy) and builds the state in phase `asked`. If there is nothing to archive, the lead is not asked: the flow goes straight to `compacting`.

Otherwise the lead is woken and sent one message (during a turn it goes into the running turn): "The person asked to tidy the team" (or "Masthead is tidying the team") with the reason or words, then "Call compact_team with the finished helpers to keep and why (helpers still working are kept anyway)." It ends with either "The rest are archived and everyone who stays compacts its memory; the person is told afterwards." (automatic) or "The person confirms on a card.", and says archived helpers' chats stay readable with `read_archive`.

If the lead finishes the turn with the request settled and has made no proposal, Masthead cancels the flow with the notice "The lead did not choose who to keep, so the team was not tidied." Nothing is archived; the history records a cancelled run.

## Who stays: compact_team

`compact_team` is a lead-only tool ([server/core/tools.ts](Source-Core-Tools.md)): `keep` (up to 100 `{name, why}`) and an optional one-line `note`. `Conversation.compactTeam()`:

1. Refuses if the caller is not the lead ("Error: only the lead tidies the team.") or the phase is not `asked` ("Error: nobody asked to tidy the team now.").
2. Looks up each named helper; the lead, an archived helper or an unknown name is an error ("Error: there is no helper named … in the team."). Each `why` is cut to 200 characters ("kept by the lead" if empty).
3. Adds the helpers that **must** stay, marked `forced`:
   - every live helper (`why`: "still working");
   - every agent above a kept helper, up to the lead (`why`: "started X, which stays").
4. Everything else that is archivable goes into `archive`. The note is cut to 500 characters.

With `auto` the flow moves to `archiving` at once and the tool replies "Archiving N and keeping M; then everyone who stays compacts its memory, you last. The person is told." Otherwise it moves to `proposed` and replies "The person sees a card: keep M, archive N. You will hear the outcome."

## The card (automatic tidying off)

In phase `proposed` the page shows `CompactCard` ([Web components](Source-Web-Components.md#compactcardsvelte)): "Tidy the team?", "Keep N, archive M", the lead's note, and a tick per helper. Forced keeps are ticked and locked ("Stays: still working, or needed by a helper that stays"). The person answers with `compact_answer {convId, id, keep, accept}`, which needs the `approve` role or above.

`answerCompact()` ignores an answer whose `id` is not the flow's or whose phase is not `proposed`.

- **Not now** (`accept: false`): phase `cancelled`, the lead's chat gets "The person declined the team compaction.", and the history records a cancelled run.
- **Tidy up**: the keeps are the forced ones, the lead's keeps still ticked, and any proposed-for-archive helper the person ticked (`why`: "kept by the person"). Every other archivable helper is archived. The flow moves to `archiving`.

## Archiving

`archiveAndCompact()` applies the machine event `Archive` to each named helper that is found, not live and not the lead, and stamps `info.archived` with the time. It can run twice safely (a restart may repeat it). Then the flow moves to `compacting`.

In the [state machine](State-Machine.md) an archived agent has `archived: true` and ignores every event except `Unarchive`. What that means:

- **Nothing is deleted.** The helper stays in `conversation.json` with `info.archived` set, and its transcript in `items/` is untouched ([Storage on disk](Storage-on-Disk.md)).
- **It leaves the team list.** `list_agents` leaves it out and adds a line "N archived helpers: read their chats with read_archive."; the page moves it to the "Archived helpers (M)" row under the team tree ([TeamOutline](Source-Web-Components.md#teamoutlinesvelte)).
- **It cannot be given work.** `send_message` to it returns "Error: … is archived and cannot be woken. Read its chat with read_archive."; the person's message to it is stored with the notice "… is archived. Restore it from the archived helpers to message it." `set_agent_effort` treats it as not in the team.
- **Its chat stays readable.** Agents use `read_archive`: with no name, a list of archived helpers with tier, job, when archived and the first lines of their last reply; with a name, the chat of any finished helper (done, stopped or failed, archived or not; never the lead or a helper still working) as plain text, 12,000 characters a page (`ARCHIVE_PAGE_CHARS`), optionally only lines with a `search` word and one line around each. The page uses `archive_items {convId, agentId, before?, limit?}`, which works like `items` but only for an archived agent ("That agent is not archived here." otherwise); `read` devices may send it. The chat opens read-only, with an Archived note and Restore in place of the composer.

## Compacting memory

`compactOrder()` lists who compacts: every helper that is not archived and has a session or is live, then the lead, last. `runCompact()` runs `TIDY_PARALLEL = 3` workers over the helpers in `pending`; each compaction also takes a place in [the shared limit](#the-shared-limit), so a helper compacting its own memory at the same time leaves one worker waiting. Each name leaves `pending` as its compaction finishes. The lead goes last, after every helper is done (`compactOne()` decides for each):

- A missing or archived agent is recorded as unavailable.
- A helper that is running, queued or busy is skipped and recorded in `failed` as "still working".
- The lead, if still running (usually in the turn that called `compact_team`), is waited for: `runCompact()` stops and the lead's turn end starts it again, also a turn end that was interrupted or failed (0.3.0).
- Otherwise `compactAgent()` calls `Agent.compact({ note })` ([server/runtime/agent.ts](Source-Runtime.md)), with [the compaction note](#the-compaction-note) for a helper, which calls the backend session's `compact()` ([Backend interface](Backend-Interface.md)). An agent without a process has its session resumed quietly for this and closed again. An agent with no session yet counts as done. A failure is recorded in `failed` with its reason, for example "This agent program cannot compact its memory."

Compaction has a five-minute timeout. On timeout Masthead closes the agent's current session process and resumes the same session for its next job. Compaction leaves report debt and status as they were (a finished helper given work meanwhile shows `queued`). New messages wait until compaction finishes. A helper sees the compaction note before its next message. Codex runs a requested compaction as its own turn and uses `turnCounted()` to add it to the agent’s turn count.

## The summary notice

When `pending` is empty the phase becomes `done` and the lead's chat gets an info notice from `compactSummary()`, for example:

> Archived 6 finished helpers and compacted the memory of 3 that stay. Kept: bravo because its findings are still needed. Also kept: charlie (still working). Not compacted: charlie (still working). Archived helpers can be read or restored from the team panel.

With nothing archived it starts "Compacted the memory of N agents." It gives no "memory freed" figure, because the backend only reports the new size after the next turn.

## Cancel

While a flow is running, the progress line ([CompactProgress](Source-Web-Components.md#compactprogresssvelte)) offers **Cancel**, which sends `compact_cancel` (`approve` role or above). `cancelCompact()` sets `cancelled`, adds "Team compaction cancelled." and records a cancelled run in the history. A compaction already running can finish. Pending compactions are skipped. Helpers already archived stay archived. Stop on the lead or Stop all also cancels the flow and holds automatic tidying until the person's next message.

## Restore

**Restore** on an archived helper sends `restore_agent {convId, agentId}` (`full` role or the local page). `restoreAgent()` applies `Unarchive`, clears `info.archived` and saves. The helper is back in the team as a finished helper and can be messaged again. An id that is not archived is ignored.

## After a restart

`Conversation.restore()` calls `resumeCompact()`:

- `asked` becomes `cancelled` with "Masthead restarted before the lead proposed a compaction. Type /compact again to start over." (a cancelled run in the history).
- `proposed` keeps its card.
- `archiving` runs the archiving again.
- `compacting` carries on with `pending`.

`meta.compactHistory` and the names already compacted in an ongoing flow are saved with the conversation. The app sends history with the conversation snapshot and compact broadcasts. The chat list omits it. When a helper's own compaction last failed is not saved, so a restart ends its 10-minute wait.

## Messages

| Message | From | What it does |
|---|---|---|
| `send` with `/compact` | page | `startCompact(words)`. |
| `compact_answer` | page | The card's answer. |
| `compact_cancel` | page | Cancel. |
| `restore_agent` | page | Restore an archived helper. |
| `archive_items` | page | Read an archived helper's chat; the reply has the same name. |
| `auto_compact` | page | The per-chat switch. |
| `compact` | server | The flow's state and, since 0.3.0, `history` (the last runs), to every tab. |
| `archived` | server | The archived agents, to every tab after each `compact`. |

A version 2 tab must be subscribed to the conversation before it sends `compact_answer`, `compact_cancel`, `restore_agent`, `archive_items` or `auto_compact`. Fields and replies: [Browser/server protocol](Browser-Server-Protocol.md). The page keeps the state in `store.compact`, `store.compactHistory` and `store.archivedAgents` ([Web store](Source-Web-Store.md)).

## The fake backend

The fake backend advertises `compact: true`. Its `compact()` waits a moment and calls `compacted()`. Its fake lead answers the tidy message by keeping the first finished helper in `list_agents` ("its findings are still needed") and calling `compact_team` with the note "Tidied by the fake lead." A message with `[[memory 250k]]` (0.3.0) adds that many tokens to the session's reported memory until its next compaction, so tests can fill an agent's memory past the thresholds; the fake ignores the compaction note before a helper's message. See [Fake backend](Source-Backend-Fake.md).

## Related pages

[Team rules](Team-Rules.md) · [State machine](State-Machine.md) · [Source: core/conversation.ts](Source-Core-Conversation.md) · [Source: core/tools.ts](Source-Core-Tools.md) · [Backend interface](Backend-Interface.md) · [Configuration and settings](Configuration-and-Settings.md) · [Storage on disk](Storage-on-Disk.md) · [Browser/server protocol](Browser-Server-Protocol.md) · [Web components](Source-Web-Components.md) · [Web store](Source-Web-Store.md) · [Live tests](Live-Tests.md)
