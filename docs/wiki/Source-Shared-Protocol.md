# shared/protocol.ts and shared/protocol-v2.ts

**Role:** the types and small helpers that the server and the page share. Neither file may import Node or browser (DOM) APIs, so both sides can import them. Every WebSocket message is typed here, so the compiler catches a mismatch between page and server.

- `shared/protocol.ts`: the base types (tiers, team profiles, settings, agents, items, conversations, approvals) and the **version 1** messages `ClientMsg` / `ServerMsg`.
- `shared/protocol-v2.ts`: the messages that are new or changed in **protocol version 2**. Its header says it was kept separate while `protocol.ts` was being reworked and that the two were to merge into one file before 0.2.0; at 0.2.0 they are still two files.

- `shared/composer.ts` (0.3.0): the two additive messages of the message box's menus, kept out of the unions above ([below](#sharedcomposerts)).

How the messages are used, step by step, is on [Browser/server protocol](Browser-Server-Protocol.md). This page lists what each file defines.

## shared/protocol.ts

### Version

`VERSION`, the same string as `version` in `package.json` (both read `'0.2.1-beta.1'`). It is used by `server/main.ts` (the start-up line and `--version`), `AppState.version`, the `CLAUDE_AGENT_SDK_CLIENT_APP=masthead/<VERSION>` variable (`server/backends/claude/env.ts`) and the version of the team-tool MCP server (`server/backends/claude/mcp.ts`). `server/settings/settings.ts` imports it but does not use it.

### Tiers (the Claude shape)

- `Tier` = `'lead' | 'opus' | 'sonnet' | 'haiku'`, and `TIERS` lists them from the top down. These are now the ids of the built-in `claude` profile's tiers, kept as a type for code and pages that still use the 0.1.x shape.
- `modelLabel(model)`: turns a model id into the name people use. `claude-opus-5-5` gives "Opus 5.5", `claude-opus-5` gives "Opus 5" and `claude-sonnet-4-5-20250929` gives "Sonnet 4.5". It recognises the families fable, mythos, opus, sonnet and haiku; any other id (a Codex model, for example) is shown unchanged.

### Team profiles

See [Team profiles and settings](Team-Profiles-and-Settings.md) for what these mean.

- `TierId = string`. Ids are unique across all profiles: `lead`/`opus`/`sonnet`/`haiku` for `claude`, `<profileId>:<index>` for the others.
- `PALETTE`: `amber`, `violet`, `blue`, `teal`, `rose`, `green`, `slate`, `orange`. These are colour slots; the page owns the real light and dark colours. `PaletteColour` is the union.
- `TierSpec`: `id`, `label`, `backend`, `model`, `effort` (the ceiling with automatic effort, the fixed level without), `max` (agents of the tier running at once, app-wide; ignored for the first tier), `lean` (skip the person's own MCP servers), `colour`, and `unusable?` (why agents of the tier cannot start, for example an agent program name that is not valid; kept as found).
- `TeamProfile`: `id`, `label`, `description?` (at most 200 characters), `builtIn`, `tiers` (index 0 is the lead; tier i starts tier i+1; the last starts nothing).
- `MAX_TIERS = 5`, `CLAUDE_PROFILE = 'claude'`.
- `profileOfTier(s, tier)`: the profile that holds the tier id.
- `findTier(s, tier)`: the `TierSpec` with that id, in any profile.
- `childTierOf(s, tier)`: the id of the next tier in the same profile, or null for the last tier or an unknown one.
- `isLeadTier(s, tier)`: whether the id is the first tier of its profile.

### Agent names

- `AGENT_NAMES`: `alpha`, `bravo`, `charlie`, … `zulu`. The spellings `juliet` and `xray` are used because they are easy to type.
- `agentName(n)`: the name of the nth agent in a conversation, where 0 is the lead (always `alpha`). After `zulu` a Roman-numeral round is added: `alpha-ii` … `zulu-ii`, then `alpha-iii`, and so on.
- `displayName(name)`: the form people see: "Bravo", "Alpha II".

See [Team rules](Team-Rules.md).

### Effort

- `Effort` = `'low' | 'medium' | 'high' | 'xhigh'`. `EFFORTS` holds them in order. The names shown come from the page (`T.effort` in `web/src/lib/text.ts`: Short, Medium, Long, Longest). There is deliberately no `max` level; the comment that says so sits just above `modelLabel()`.
- `effortRank(e)`: the level's position, 0–3.
- `capEffort(wanted, ceiling)`: the lower of the two.

### Settings

- `TierSettings`: `{ model, effort, max }`, the shape of one entry in the compatibility view `Settings.tiers`.
- `PermissionChoice` / `PERMISSION_CHOICES`: `inherit`, `default`, `acceptEdits`, `auto`, `bypassPermissions`.
- `Settings`: `version: 2`, `profiles`, `defaultProfile`, `tiers` (compatibility view of the `claude` profile), `permissionMode`, `autoEffort`, `leanSubagents` and `leanOpus` (compatibility view), `collapseReports`, `keepAwake`, `autoCompact` (tidy the team automatically; see [Compact team](Compact-Team.md)), `compactTokens?` (0.3.0: the memory size at which an agent's memory counts as full; optional in the type, filled in on load), `maxRunMinutes`, `keepAgentProcesses` and `agentMemoryLimitMb` (0.3.0, added within format 2: agents' programs kept through a restart, and the memory limit per agent in MB, 0 = off; both apply only on Linux with Masthead as a systemd user service), `defaultCwd`, and `leanNoticeDone?` (0.3.0, optional: the person answered the one-time notice about teams whose second level leaves out connected services; missing means not yet). The optional `messageRateLimit?`, `messageLoopLimit?`, `backgroundWaitMinutes?` and `parkWhileWaiting?` fields are filled on load; see the [message guard](Team-Rules.md#message-guard) and [parking](Slot-Scheduling.md#parking). Every field is explained on [Configuration and settings](Configuration-and-Settings.md).
- `MAX_PER_TIER = 12`.
- `SettingsPatch`: what a page sends in `{t:'settings'}`. Any field except `version`, with `tiers` allowed to be partial at both levels. The server merges it with `sanitizeSettings()` ([settings code](Source-Settings.md)).

### Agents

- `AgentStatus`: `queued`, `running`, `waiting`, `idle` (lead only), `done`, `failed`, `stopped`. See [Agent life cycle](Agent-Life-Cycle.md) and [State machine](State-Machine.md).
- `AgentUsage`: `context`, `contextMax`, `output`, `costUsd`, `costPartial?`, `turns`. `costPartial` is true when `costUsd` is short: a session ended mid-turn (stopped, crashed, run-time limit) and the backend reports cost only when a turn finishes, so that turn's cost never arrived (`Agent.sessionGone()` sets it and still counts the turn). Absent means complete.
- `AgentInfo`: `id`, `convId`, `name`, `tier` (typed as `Tier`, but for a non-claude profile it holds a `<profile>:<index>` string; `Conversation.create` casts it with `as Tier`), `parentId`, `title`, `task`, `status`, `model`, `backend?` (0.3.0: the agent program, fixed at creation and filled in for older data on load), `effort`, `createdAt`, `endedAt?`, `usage`, `activity?`, `error?`, `waitingFor?` (the agent it is waiting to hear from), `pausedUntil?` (paused at a usage limit until about this time, in ms since 1970), `activitySince?` (0.2.1, ms since 1970: when its current state began; the runtime sets it when the status or activity line changes (`Agent.setStatus()`, `setActivity()`), the conversation when `waitingFor` or `pausedUntil` changes (`Conversation.show()`); usage updates do not move it), `lastOutputAt?` (0.2.1, ms since 1970: when it last produced output, i.e. a `text`, `thinking` or `tool` item (`Agent.addItem()`) or streamed draft text (`onDraft()`, sent with the agent's next change)), `archived?` (ms since 1970: archived by a team compaction; such a helper cannot be woken, its chat stays readable through `read_archive` and the Archived helpers row, and the person may restore it), `waitUntil?` (0.3.0, ms since 1970: inside the wait tool, `wait_for_news`, until about this time; it reads as waiting, not working) and `parked?` (0.3.0: waiting without holding one of its level's working places, see [Parking](Slot-Scheduling.md#parking)). `Conversation.restore()` clears both: a restored agent is neither waiting nor parked.

### Transcripts

- `Item`: `user` (`text`, `images?`, which is a **count** in 0.1.x files and a `BlobRef[]` from 0.2.0, and `answers?: QuestionAnswer[]` (0.3.0) when the message answered the lead's `ask_person` card; `text` says the same in words), `text`, `thinking`, `tool` (`name`, `input`, `result?`, `isError?`, `done`, `images?: BlobRef[]`), `inbound` (`via: 'task' | 'report' | 'message'`, `from`, `text`, `status?`), `notice` (`level: 'info' | 'error'`, `text`, `brief?` for the version shown to agents by `read_archive`). Each item has an `id` and a `ts`.
- `NewItem`: an `Item` without `id`/`ts` (`id` optional). It is built with a conditional type so that each variant loses those fields separately; a plain `Omit` on the union would merge the variants.
- `Draft`: `{ kind: 'text' | 'thinking', text }`, the block being streamed now.

### Conversations, approvals and images

- `ConversationMeta`: `id`, `title`, `cwd`, `createdAt`, `updatedAt`, `leadId`, `profileId?` (0.2.0; missing in 0.1.x files, which means `claude`), `team?` (the profile's tiers copied when the conversation was created), and five fields for [team compaction](Compact-Team.md), all optional:
  - `compactSuggested?: boolean`: with automatic tidying off, the lead has been told once that it may suggest `/compact`; it is not told again.
  - `autoCompact?: false`: the person switched automatic tidying off for this conversation only. Absent means "follow the setting"; `true` is never stored (`Conversation.setAutoCompact(true)` removes the field).
  - `compactMark?: { finished, memoryArmed }`: the cool-down. `finished` is how many helpers had finished when tidying last fired (it fires again only after 10 more); `memoryArmed` is false until the lead's memory is no longer full (below 70 % and below the `compactTokens` setting, `memoryFull()` in `server/core/tidy.ts`).
  - `compact?: CompactState`: a compaction under way or just ended, saved so a restart carries on.
  - `compactHistory?: CompactRun[]` (0.3.0): the last tidying runs, oldest first, at most 20: team tidies and helpers' own compactions ([Compact team](Compact-Team.md#history)).

  Two more, for restarts (0.2.1; see [Restarting the app](Walkthrough-Restarting-the-App.md#the-leads-turn-after-a-restart)):
  - `leadCut?: boolean`: the lead was cut off mid-turn by a stop (`Conversation.shutdown()`) or a crash (a lead saved as `running`/`queued`, seen by `restore()`); the next start asks it to carry on, once, then clears it.
  - `restartResent?: string`: the item id of the person's message that was sent to the lead again (or announced as unanswered) after a restart; it is never sent twice.

  And one for the [message guard](Team-Rules.md#message-guard) (0.3.0):
  - `messageGuard?: MessageGuardState`: its trips and this chat's doubled limits, absent while there are none. `MessageGuardState` is `{ rate?: GuardTrip, loops?: Array<GuardTrip & { a, b }> (at most 10), more?: { pairs, held }, rateFactor?, loopFactor? }`; a `GuardTrip` is `{ at, last, held, limit }` (when it tripped and last held a message back, how many were held back, the limit it went past). The rolling counts behind it are memory only. `sanitizeGuardState()` cleans it when it is loaded.

  And `busy?` (filled in when the list is sent, never stored).
- `CompactKeep`: `{ name, why, forced? }`, one helper the compaction keeps. `forced` marks helpers kept whatever the lead said: one still working (`why` "still working"), or one above a kept helper ("started bravo, which stays").
- `CompactState`: `id`, `phase` (`'asked' | 'proposed' | 'archiving' | 'compacting' | 'done' | 'cancelled'`), `auto` (automatic tidying was on when it started: no card), `reason?` ("the team has 16 finished helpers"), `keep: CompactKeep[]`, `archive: string[]` (names to archive, or archived), `note`, `pending: string[]` (agents still to compact, the lead last), `compacted?: string[]` (agents already compacted), `failed: CompactFailure[]`, `startedAt`, `trigger?` (0.3.0; missing in older files). The phases are explained on [Compact team](Compact-Team.md).
- `CompactTrigger` (0.3.0): what set a run off: `'person' | 'turn-end' | 'report' | 'finished' | 'timer' | 'helper-memory'`.
- `CompactRun` (0.3.0): one finished tidying run: `at`, `ms`, `trigger`, `reason?`, `outcome` (`'done' | 'cancelled'`), `archived: string[]`, `compacted: string[]` (long lists end with "+N more"), `failed: CompactFailure[]`.
- `CompactFailure`: `{ name, why, brief? }`. The Team panel shows `why`. Agents reading the tidying history see `brief` when present, or `why` otherwise.
- `QuestionOption`, `Question`, `PermissionRequest` (`kind: 'permission' | 'question'`, `canAlways`, `questions?`, …). See [Permissions and questions](Permissions-and-Questions.md).
- `QuestionAnswer` (0.3.0): `{ question, answer }`, one answer to the lead's `ask_person` question, as stored on the person's `user` item.
- `ASK_TOOL` (0.3.0): `'ask_person'`, the name of Masthead's own question tool (`server/core/ask.ts`). `isAskTool(name)` is true for `ask_person` and for `mcp__masthead__ask_person`, the name Claude Code gives it. The app uses `ASK_TOOL` as the card's `toolName`; the page uses `isAskTool()` to draw the call as a question and for the card's "Don't answer" title.
- `OpenAsk` (0.3.0): `{ id, agentId, questions, ts }`, the lead's open `ask_person` question, saved as `ask` in `conversation.json` ([Storage on disk](Storage-on-Disk.md#conversationjson)).
- `BlobRef`: `{ blob, mediaType, w, h, bytes }`, an image stored on the server. `server/storage/blobs.ts` declares the same shape.
- `ImageAttachment`: `{ mediaType, data }`, the image as base64 without a `data:` prefix (images sent inline with a message).
- `RateLimitNotice`: `status`, `type?`, `backend?` (0.3.0: the program that reported it, set by the runtime; missing in notices from before 0.3.0), `utilization?`, `resetsAt?`.
- `AppState`: `version`, `settings`, `conversations`, `claude` (`path`, `version`, `error?`), `home`, `pending`, `usage`, `blobToken?` (per socket; images load from `/blob/<convId>/<hash>?t=<blobToken>`), and `agentGroups?` (0.3.0: `true` when each agent's programs run in a systemd scope of their own, so `keepAgentProcesses` and `agentMemoryLimitMb` apply; absent elsewhere, and an older page ignores it). `agentGroups` was added on branch `work/agent-scopes` for 0.3.0-beta.1 (2026-11-28), read from the code.

### Version 1 messages

`ClientMsg` (page → server): `hello`, `open`, `items` (with optional paging `before`/`limit`; without `limit` the whole transcript comes back), `send` (`convId` null for a new conversation, `cwd?`, `text`, `images?`, `agentId?`, `ref?`, `blobs?` for images already uploaded, `profile?` for a new conversation), `interrupt`, `stop_agent`, `stop_all`, `permission`, `settings`, `reset_profile` (a built-in profile back to its defaults), `delete_profile` (`id`, `force?`: refused with code `refused` and `inUse: { id, chats }` while conversations use the profile, unless `force`), `rename`, `delete`, `dirs`.

`ServerMsg` (server → page): `state`, `conversations`, `conversation`, `created`, `deleted`, `items` (`cursor?`, `more?` when paged), `agent`, `item`, `draft` (whole text), `permission_request`, `permission_resolved`, `settings`, `rate_limit`, `dirs`, `error` (`code?` of `too_large`, `invalid`, `not_found`, `refused`, `protocol`, `ref?`, and `inUse?` for a refused `delete_profile`).

`server/app/app.ts` also sends and accepts messages that are only in the version 2 unions (backends, remote access and the compaction messages below). Remote access is on [Remote access](Remote-Access.md).

## shared/protocol-v2.ts

### Constants and small types

- `PROTOCOL_VERSION = 2`.
- `Capability`: `'drafts-delta' | 'items-paging' | 'blobs' | 'resync'`, what a version 2 page says it can handle.
- `ErrorCode`: `protocol`, `refused`, `not_found`, `too_large`, `invalid`.
- `CLIP_CHARS = 16 * 1024`: live `item` events clip tool input and output beyond this many characters; the page asks for the rest with `item_full`.
- `RING_SIZE = 500`: events kept per conversation so a reconnecting page can resync.
- `ApprovalSummary`: `{ id, convId, agentName, kind }`, enough for a badge on every conversation without sending the request itself.
- `Sequenced<T>` = `T & { seq: number }`: a per-conversation event with its sequence number.
- `BackendModelV2`: `id`, `label`, `efforts`, `nativeEffort`, `contextWindow?`, `default?`, `description?`, `order?`; a copy of `ModelInfo` in `server/backends/types.ts`.
- `BackendStatusV2`: `id`, `label`, `available`, `path`, `version`, `signedIn` (`boolean | null`), `minVersion?`, `error?`, `warning?`, `models: BackendModelV2[]`; a copy of `BackendStatus` in `server/backends/registry.ts`.

### `ClientMsgV2` (page → server, in addition to version 1's)

| Message | Meaning |
|---|---|
| `{t:'hello', protocol, caps?}` | Says the page speaks protocol 2. A remote socket gets nothing until it has said this. |
| `{t:'subscribe', convId, since?, epoch?}` | Start receiving one conversation's events. `since` is the last `seq` the page has, to replay from; `epoch` is the one from `state`, so a `seq` from before a server restart is never replayed. |
| `{t:'unsubscribe', convId}` | Stop. |
| `{t:'draft_sync', convId, agentId}` | There was a gap in a draft's `dseq`; send the whole text once. |
| `{t:'item_full', convId, agentId, itemId}` | The whole of an item that arrived clipped. |
| `{t:'items', convId, agentId, before?, limit?}` | Paged transcript, newest page first; `before` is the previous page's `cursor`. |
| version 1 `send` plus `profile?` | Team profile for a new conversation. |
| `{t:'compact_answer', convId, id, keep: string[], accept}` | The person's answer to the compaction card: the helper names to keep, and go ahead or not. |
| `{t:'compact_cancel', convId}` | Cancel the compaction under way. |
| `{t:'archive_items', convId, agentId, before?, limit?}` | Paged transcript of an archived agent, like `items`. |
| `{t:'restore_agent', convId, agentId}` | Bring an archived helper back into the team. |
| `{t:'auto_compact', convId, on: boolean}` | Automatic tidying on or off for this conversation (`meta.autoCompact`). Local and full devices only. |
| `{t:'search', query, ref?}` | 0.3.0: search the text of saved chats (`server/app/search.ts`); answered with `search_results`. Any role that reads. |
| `{t:'check_backends'}` | Look for the agent programs again; answered with `backends`. |
| `{t:'remote_settings', enabled?, port?, allowOtherTailnets?, allowTagged?}` | Change the remote access settings. |
| `{t:'device_decision', requestId, decision: 'allow' \| 'deny', role?}` | Answer a device's request to connect; `role` is `full`, `approve` or `read`. |
| `{t:'device_revoke', nodeId}` | Remove an approved device. |
| `{t:'device_role', nodeId, role}` | Change a device's role. |
| `{t:'remote_audit'}` | Ask for the remote access log; answered with `remote_audit`. |
| `{t:'forget_me'}` | A remote device asks to be forgotten. |

Starting a compaction has no message of its own: the page sends `/compact` as a `send` to the lead.

Every version 1 `ClientMsg` is also accepted.

### `ServerMsgV2` (server → page)

| Message | Meaning |
|---|---|
| `{t:'state', protocol: 2, epoch, state}` | Version 1's state, but `pending` holds `ApprovalSummary`s, plus `blobToken?`, `backends?` (`BackendStatusV2[]`) and `problems?` (`{ what: 'settings' \| 'devices', message }[]`). `epoch` changes on every server start. |
| `{t:'conversation', conv, agents, pending, drafts, lastItemIds, seq}` | Snapshot on subscribe, or when `since` is too old to replay. `drafts` carry their `dseq`; `lastItemIds` is each agent's newest stored item id, so a reconnecting page fetches only newer ones. |
| `Sequenced` `agent`, `permission_request` | As in version 1, with `seq`. |
| `Sequenced` `item` (`truncated?`) | `truncated`: tool `input`/`result` were clipped. |
| `Sequenced` `draft` (`dseq`, `kind`, `append?` or `text?`) | A draft grew by `append`, or was replaced whole by `text`. `dseq` counts within one draft. |
| `Sequenced` `draft_end` (`itemId?`) | The draft ended; its text arrives as the item `itemId` (absent when the turn was cut off). |
| `{t:'approval', summary}` | Sent to every page, for badges. |
| `{t:'resync', convId}` | The events could not be replayed; the page reloads the conversation, and a snapshot follows. |
| `{t:'item_full', …, item}` | Answer to `item_full`. |
| `{t:'items', …, cursor?, more?}` | Answer to `items`. |
| `{t:'error', code, message, ref?}` | `code` is required in version 2. |
| `{t:'compact', convId, compact: CompactState \| null, history?: CompactRun[]}` | The compaction state of a conversation, on every change; `null` when none. Since 0.3.0 the server also sends `history` (`meta.compactHistory`, `[]` when none). |
| `{t:'archived', convId, agents: AgentInfo[]}` | The conversation's archived agents, sent after each `compact`. |
| `{t:'archive_items', convId, agentId, items, cursor?, more?}` | Answer to `archive_items`. |
| `{t:'search_results', ref?, hits, partial}` | 0.3.0: answer to `search`, to the asking tab only. Each hit is `{convId, agentId, itemId, snippet}`, at most one per chat; `partial` means a cap stopped the search. An older page never asks. |
| `{t:'backends', backends}` | The agent programs found on this computer (version 2 tabs; after `check_backends`). |
| `{t:'remote', remote}` | Remote access state, to local tabs only (shape: `RemoteState` in `server/remote/access.ts`). |
| `{t:'remote_audit', entries}` | The remote access log: `ts`, `event`, and optional `nodeId`, `nodeName`, `user`, `address`, `detail`. |

Every version 1 `ServerMsg` is also part of the union.

### Who uses it

`server/app/app.ts`, `server/app/clients.ts` (the hub that turns `App`'s version 1 events into what each tab asked for: unchanged for version 1 tabs, with subscriptions, `seq` and draft deltas for version 2 tabs), `web/src/lib/store.svelte.ts` and `test/protocol-v2.test.ts`.

Not verified by running: this page was written from the code.

## shared/composer.ts

The message box's two menus: the agent program's commands (`/`) and files in the chat's folder (`@`). Additive page messages in protocol 2, with no version change: a page asks and the server answers that tab only, so a page that never asks never sees them ([Browser/server protocol](Browser-Server-Protocol.md#the-message-boxs-menus-030)). No Node or DOM imports. They are not part of `ClientMsgV2` / `ServerMsgV2`: the server reads them in `App.composerMessage()` and the page sends them with `store.request()` and reads them with `store.listen()`.

| Name | What it is |
|---|---|
| `AgentCommand` | One menu row: `name` (without its leading character), `insert` (what choosing it puts in the box before a space: `/name` for Claude Code, `$name` for a Codex skill), `description` (one line), `hint?` (what to type after it, e.g. `<file>`). |
| `CommandsRequest` | Page → server: `{t:'commands', convId: string \| null, agentId?, cwd?, profile?, ref?}`. `agentId` defaults to the lead; a new chat sends `cwd` and `profile` instead of a `convId`. |
| `CommandsReply` | Server → page: `{t:'commands', convId, agentId: string \| null, commands: AgentCommand[], ref?, unavailable?: true}`. The team rules filter the commands. `unavailable` tells the page to retry a failed discovery. |
| `FilesRequest` | Page → server: `{t:'files', convId, cwd?, query, ref?}`; a new chat sends `cwd`. |
| `FilesReply` | Server → page: `{t:'files', convId, query, files, more?, error?, ref?}`. `files` are relative to the chat's folder, `/`-separated, best first; `more` means more matched (or the folder was too large to list whole); `error` says why nothing could be listed. |
| `MAX_FILE_RESULTS` | 50: at most this many files in one reply. |
| `MAX_FILE_QUERY` | 200: a longer query matches nothing. |

Imported by `server/app/app.ts`, `server/app/composer.ts`, `server/app/files.ts`, `server/core/commands.ts` and `web/src/lib/composer/menus.svelte.ts`. Tested through them in `test/composer.test.ts` and `web/test/composer-menus.test.ts`.

## Related pages

[Browser/server protocol](Browser-Server-Protocol.md) · [shared/toolline.ts](Source-Shared-Toolline.md) · [Team profiles and settings](Team-Profiles-and-Settings.md) · [Glossary](Glossary.md) · [Compact team](Compact-Team.md)
