# server/app/app.ts

**Role:** the whole application behind the web page: settings, conversations, the slot scheduler, the agent backends, open approval requests, and, when offered, remote access. Its class comment states the key idea: browser tabs are views onto this state, and closing a tab stops nothing. `App` implements `ConversationHost`, so conversations report every change to it, and it saves and publishes. Which tab receives what, in which protocol version, is the [Hub](Source-Clients.md) in `server/app/clients.ts`.

This page also covers `server/app/composer.ts` and `server/app/files.ts`, the server side of the message box's `/` and `@` menus (0.3.0): see [composerMessage()](#composermessage-the-message-boxs-menus).

> Checked against the 0.2.0 source on branch `next`. Behaviour described here is read from the code, not run. Where a test covers a point, its file and name are given; the tests were not run for this page.
>
> Updated for 0.3.0-beta.1 on branch `work/agent-scopes` (2026-11-28): the agents' scopes (`scopes` option, the four hooks, settling at start, shutdown, delete, settings, `agentGroups`), read from the code; the app's part in them was run with `test/scopes.live.ts` on Linux.

## `Client`

Re-exported from `clients.ts` (see [Client and HubHost](Source-Clients.md#client-and-hubhost)). The transport creates one per WebSocket. A client with a `role` is a remote device; one without is the local browser.

## Constants

`IMAGE_TYPES` (PNG, JPEG, GIF, WebP), `MAX_IMAGES = 8`, the exported `MAX_IMAGE_BYTES` (5 MiB) and `MAX_TOTAL_IMAGE_BYTES` (30 MiB), the same limits as the page's composer per the comment, `MAX_TEXT = 400_000` characters, `SAVE_DELAY_MS = 400`.

## Construction

`new App({store?, claude?, settings?, settingsFile?, registry?, remote?, awake?, restartReason?, scratchRoot?, usageFile?, scopes?})`:

1. Keeps `remote` (a `RemoteAccess`) and `awake` (the keep-awake helper), or null. If there is remote access, it subscribes to `remote.onChange()` and sends `{t: 'remote', remote: remote.state()}` to local tabs only (`hub.publishLocal()`), so pairing requests, devices and the switch never reach a device.
2. Remembers `settingsFile` (default `SETTINGS_FILE`) and loads settings from it. Tests pass their own file so they never touch the person's real settings.
3. Claude Code info: when `fakeBackendSelected(process.env)` (the scripted fake backend for the browser test and CI), a stand-in with no path. Otherwise `opts.claude`, or an empty one if a registry was passed, or `findClaude()`. That runs synchronously and can take as long as `claude --version` takes.
4. Agents' scopes (0.3.0): the `scopes` option, or, on a real start without a given `store`, `createAgentScopes({ platform, env, dataDir: DATA_DIR, settings })` ([scopes.ts](Source-Service.md#scopests)): an `AgentScopes` on Linux when Masthead runs as a systemd user service, else null (agents run as before). With scopes, a new registry gets a Codex app-server spawner, `makeSpawnAppServer(realTreeDeps, () => scopes.forShared('codex'))`, so Codex's one app-server runs in its own scope.
   The `BackendRegistry` (given, or new). Only on a real start (neither `claude` nor `registry` given) it calls `registry.detectAll()` in the background and then `backendsDetected()`.
5. The `Store`, and a `Scheduler` whose limit for a tier is `tierLimit(settings, tier)`, which reads the tier's own team profile.
6. `store.loadAll()`; with scopes, before any conversation is restored, `scopes.settleLeftovers(keepable)` (through `safely('agent scopes')`), where `keepable` is the set of `agentKey(convId, agentId)` of every saved agent that is not archived: scopes left from before are kept for those agents with `keepAgentProcesses`, else stopped. Then every saved conversation is restored with `Conversation.restore()`. A lead's `ask_person` question that was open when Masthead stopped is shown again: `conv.openQuestion()` → `askOpened()`. For each, `store.collectBlobs()` (through `safely('images')`) removes pictures no transcript refers to any more.
7. When there is a scratch root (the constructor's `scratchRoot` option; on a real start, without a given `store`, `scratchRoot()` in [server/service/scratch.ts](Source-Service.md#scratchts)), `sweepScratch()` runs 10 seconds later (`SWEEP_DELAY_MS`), off the start-up path. `App.sweepScratch(now?)` calls the module's `sweepScratch()` with `exists` = the conversation is loaded, `busy` = it is busy, and `activeAt` = its `meta.updatedAt`, so an existing chat's folder is kept while the chat was active or anything in the folder changed in the last 7 days. Failures are only logged (`safely('scratch folders')`). Deleting a conversation removes its folder too.

## `ConversationHost` implementation

| Method | Does |
|---|---|
| `backend(tier, backendId?)` | The backend `backendId` (an agent's own program, since 0.3.0), else the one the tier's profile entry names (`findTier()`, default `claude-code`), if the registry has a usable one (`registry.get()`). |
| `backendProblem(backendId)` | Why that program cannot be used now: undefined when `registry.get()` has it, else `registry.unavailableReason()`. Used for `spawn()`, `message()` and launch failures (0.3.0). |
| `backendLabel(backendId)` | `registry.label()`: the program's name for `list_agents` in a mixed team. |
| `backendsDetected()` | Adds generated team profiles (`withBuiltInProfiles()` with `registry.generatedProfiles()`, e.g. a Codex team when Codex is usable); calls `updateSettings()` only if that changed anything. |
| `settings()`, `claudePath()` | Current values. |
| `agentChanged(conv, agent)` | Broadcast `{t:'agent'}`; schedule a save; if the conversation's `busy()` differs from the last recorded value, record it, call `keepAwake()` and broadcast the `{t:'conversations'}` list. |
| `itemChanged(conv, agent, item)` | Ignored if the conversation is no longer the one registered under its id (it was deleted and its processes are winding down). Otherwise append the item to disk (through `safely('transcript')`) and broadcast `{t:'item'}`. |
| `draftChanged(conv, agent, draft)` | Broadcast `{t:'draft'}` (never saved). The Hub turns it into deltas for version 2 tabs. |
| `metaChanged(conv)` | Schedule a save; broadcast the list. |
| `rateLimit(notice)` | Keep it as the latest notice of its program and window (`usageKey()`; sent to later tabs in `AppState.usage`), rewrite `usage.json` when there is a usage file, and broadcast `{t:'rate_limit'}`. The runtime sets `notice.backend`. |
| `askPermission(conv, agent, ask)` | Create a `PermissionRequest` (kind `question` or `permission`; `canAlways` only for a permission the backend says can be remembered), keep it in `pending`, broadcast it, and return a promise settled by the person's answer, by the ask's abort signal ("The request was cancelled."), or by cancellation. Settling removes it and broadcasts `permission_resolved`. See [Permissions and questions](Permissions-and-Questions.md). |
| `cancelPermissions(agentId)` | Deny every pending request from that agent ("The agent was stopped."), except the lead's `ask_person` question (`ask: true`), which stays open when the lead is stopped. |
| `askOpened(conv, ask)` | The lead's `ask_person` question as a card: a `PermissionRequest` with the question's id, kind `question`, `toolName: 'ask_person'` (`ASK_TOOL`), `input: {questions}`, `questions` and `canAlways: false`, kept in `pending` with `ask: true` and broadcast. No backend promise waits on it. Its `resolve` removes it, broadcasts `permission_resolved`, then calls `conv.dismissAsk(id)` for `deny` and `conv.answerAsk(id, answers)` otherwise. `autoAllowPending()` never settles it, as for every question. See [Permissions and questions](Permissions-and-Questions.md). |
| `askClosed(conv, id)` | Removes that card from `pending`, if there, and broadcasts `permission_resolved`. |
| `restartReason()` | Why the server was last restarted, when known: the constructor's `restartReason` option, which `server/main.ts` fills with `lastStopNotice(takeLastStop())` (`server/service/laststop.ts`: "Masthead was restarted because the computer ran out of memory.", else null). A restored conversation shows it once when it was active in the last 6 hours or the restart cut something off in it (`afterRestart()`). |
| `lastItems(convId, agentId, n)` | The last `n` stored items, oldest first (`store.readItems(…, { limit: n })`); `afterRestart()` reads the lead's last 50 to find an unanswered message. |
| `scratchDir(convId)` | Makes (`ensureScratch()`) and returns the conversation's scratch folder, or `undefined` when there is no scratch root or it cannot be made (logged; the agent then uses the system's temporary folder). |
| `processScope(convId, agentId, name)` | 0.3.0: `scopes.forAgent()`, the scope for an agent's next process; undefined without scopes. |
| `agentProcessesEnded(convId, agentId)` | 0.3.0: `scopes.agentEnded()` (an agent ended or was archived). |
| `conversationStopped(convId)` | 0.3.0: `scopes.conversationStopped()` (Stop on the lead, Stop all). |
| `restartLine(convId, agentId, cutOff)` | 0.3.0: `scopes.restartLine()`, or null without scopes. |
| `saveNow(conv)` | Cancels the pending save timer and saves `conv.toStored()` at once (through `safely('conversation')`), if it is still registered. `afterRestart()` calls it so the once-only restart marks are on disk before anything else can happen. |

## Saving, shutdown and keeping awake

- `safely(what, write)`: runs a disk write. A failure is logged once per kind (`transcript`, `conversation`, `settings`, `images`) until one works again; the server carries on.
- `workingCount()`: how many conversations have `busy()` true. `/api/health` reports it as `busy`.
- `scheduleSave(conv)`: if no save is pending, start a 400 ms timer; when it fires, save `conv.toStored()` if the conversation still exists. Changes during those 400 ms are included because state is read when the timer fires.
- `flush()`: write all pending saves now.
- `keepAwake()` (private): `awake.set(true)` while the `keepAwake` setting is not `false` and `workingCount() > 0`, else `awake.set(false)`. It is called when a conversation's busy state changes, on delete, and on every settings update. (A stray doc comment, "Stops every agent and writes everything to disk.", sits above the `awake` field; it belongs to `shutdown()`.)
- `updateSettings(next)` (private): every settings change goes through it. It keeps `next`, saves it with `saveSettings()` (through `safely('settings')`; a file from a newer Masthead is not written, see [Settings](Source-Settings.md#savesettingss-file--settings_file)), calls `keepAwake()`, `scopes.settingsChanged()` (0.3.0: keeping switched off, a new memory limit applied at once), `scheduler.limitsChanged()` and `settingsChanged()` on every conversation, then broadcasts `{t:'settings'}`.
- `shutdown()`: `awake.stop()`, then `scopes.shutdown()` (0.3.0; before the agents are stopped, so stopping them does not stop what `keepAgentProcesses` keeps), deny all pending approvals ("Masthead is shutting down.") except the lead's `ask_person` questions, which are saved with their conversations and shown again at the next start, `shutdown()` every conversation, `flush()`, and dispose the registry.

## For the transport

- `blobs`: the store's `BlobStore`, passed to both listeners' `/blob` routes.
- `hasConversation(convId)`: passed to the listeners as `convExists`, so uploads only go to real conversations.
- `storeImage(convId, data, mediaType)`: decodes base64 and puts it in the blob store. It returns `{ref}`, or `{error}` instead of throwing. Used for inline images in `send`, and through `Conversation.storeImage()` (`server/core/conversation.ts`) for images in tool results.

## Tabs

- `connect(client)`: `hub.add(client)`. If `hub.greets(client)` (a local tab, version 1 until it says otherwise), it sends `{t:'state', state: state(client)}` at once. A remote device gets nothing until its version 2 hello.
- `disconnect(client)`: `hub.remove(client)`.
- `broadcast(msg)`: `hub.publish(msg)`; the Hub decides which tab gets which form.
- `metas()`: each conversation's meta with `busy` added, newest `updatedAt` first.
- `state(client?)`: the `AppState`. It has the version, settings, `metas()`, Claude Code info, home folder, every open approval request and the kept usage notices, and `agentGroups: true` when agents run in scopes (0.3.0; the page then shows the two settings about agents' programs; absent otherwise). When a client is given it adds:
  - `remote` (from `remote.state()`) only for a local client, never for a device;
  - `backends` (`registry.status()`) only for a version 2 client;
  - `problems` only for a version 2 client, and only when there are some: from the private `problems()`, plain-language notes about saved files this run leaves alone: `settingsProblem(settingsFile)` (settings from a newer Masthead, see [Settings](Source-Settings.md#settingsproblemfile--settings_file)) as `what: 'settings'`, and, when the remote-access device list was saved by a newer Masthead (`remote.registry.newerFile`), "The list of allowed devices was saved by a newer version of Masthead. Remote access stays off here so that list is not changed." as `what: 'devices'`;
  - `blobToken` when the client has one.
- The Hub's host functions: `snapshot(convId)` (meta, agents, that conversation's pending requests, and each agent's newest stored item id via `store.readItems(…, {limit: 1})`), `fullItem()` (one stored item, only if the agent belongs to the conversation), and `state(client)`.

## handle(client, raw): the gate

Every message from either listener arrives here. Nothing is thrown out of it.

1. Not an object with a string `t`: "Malformed message.".
2. `hub.admit(client, msg)`: the one gate for what a tab may send (role, version 0 before hello, subscription). See [admit](Source-Clients.md#admitclient-msg-the-gate).
3. `hub.intercept(client, msg)`: the connection messages (`hello` with protocol, `subscribe`, `unsubscribe`, `draft_sync`, `item_full`) end here.
4. A `hello` without protocol from a device: `protocol` error "Say hello with protocol 2.". A device never gets the version 1 state (test "review: a remote device sending a plain v1 hello gets a protocol error, never the v1 state").
5. A `hello` without protocol from a tab already on version 2: it gets `hub.stateV2(client)` again.
6. `remoteMessage()`, then `composerMessage()` (0.3.0), then `dispatch()`.

Any error becomes `hub.error(client, e, ref)`, where `ref` is the message's `ref` when it is a string, cut to 80 characters. Version 2 tabs and devices get a `code` ([errors](Source-Clients.md#errors-clienterror-and-codeofe)).

## remoteMessage(): remote access and profile messages

Returns true for the types it handles. The comment says these come from the local browser only, which the gate enforces, except `forget_me` and `check_backends`.

- **`remote_settings`** (`enabled?`, `port?`, `allowOtherTailnets?`, `allowTagged?`): `remote.configure(msg)` with the raw fields, which validates them. If `enabled` is a boolean it also calls `remote.setEnabled()` in the background. When that reports `ok: false`, the tab gets a `refused` error with the problem and, if given, "Run: <command>". Throws `not_found` "Remote access is not available here." when there is no remote access (`requireRemote()`).
- **`device_decision`** (`requestId`, `decision`, `role?`): `decision` must be `allow` or `deny` ("Allow or deny."). Calls `remote.decide(requestId, decision, role ?? 'read')`: without a role, the most limited one (0.2.1; it was `full`). The page always sends one; its card now starts on `read` (`web/src/lib/remote/DeviceRequestCard.svelte`).
- **`device_revoke`** (`nodeId`): `remote.revoke(nodeId)`.
- **`device_role`** (`nodeId`, `role`): `remote.setRole(nodeId, role)`, which rejects an unknown device or role. The device's open sockets follow at once through [`setRole()`](Source-Transport-Remote.md#disconnectnodeid-and-setrolenodeid-role).
- **`reset_profile`** (`id`): reads the profile id from `msg.id`. Only a built-in profile may be reset (`not_found`, "Only a built-in team can be reset."). Then `updateSettings(resetProfile(settings, id, registry.generatedProfiles()))`. Covered by "reset_profile: a built-in team goes back to how it ships; others and lower roles are refused" in `test/protocol-v2.test.ts`.
- **`check_backends`**: re-runs `registry.detectAll()` in the background, then `backendsDetected()` and a broadcast of `{t:'backends', backends}` to every tab. The comment says any approved device may ask except `read` devices, because it runs programs to check versions.
- **`forget_me`**: a device removing its own approval. It needs `client.deviceId` (`refused`, "Only a paired device can forget itself.") and calls `remote.forget(deviceId)`, which revokes the device, writes a `forget` audit entry and ends its sockets. The gate refuses it from the local browser.
- **`remote_audit`**: sends this tab `{t:'remote_audit', entries: remote.audit()}`.
- **`delete_profile`** (`id`, `force?`): an unknown team is `not_found` ("There is no such team."). If chats use it (`chatsUsing()` over every conversation's `meta.profileId`) and `force` is not true, the tab gets `{t:'error', code:'refused', message, inUse: {id, chats}}` (message "1 chat uses this team." or "N chats use this team.") and nothing changes. Otherwise `updateSettings(deleteProfile(...))`; the built-in Claude team cannot be deleted (`refused`, "This team cannot be deleted."). Tested in `test/protocol-v2.test.ts`.
- **Team compaction** (the flow is in `server/core/conversation.ts`; tested in `test/compact-app.test.ts`):
  - **`compact_answer`** (`convId`, `id`, `keep`, `accept`): `conv.answerCompact(id, keep, accept === true)`; `keep` keeps only strings, at most 200.
  - **`compact_cancel`** (`convId`): `conv.cancelCompact()`.
  - **`restore_agent`** (`convId`, `agentId`): `conv.restoreAgent(agentId)`.
  - **`auto_compact`** (`convId`, `on`): `conv.setAutoCompact(on)`; a non-boolean `on` is `invalid` ("Say on or off.").
  - **`archive_items`** (`convId`, `agentId`, `before?`, `limit?`): like `items`, paged when `limit` is given, and only for an agent with `info.archived` set (`not_found` "That agent is not archived here." otherwise). Replies `{t:'archive_items', convId, agentId, items, cursor?, more?}`.
- **`search`** (`query`, `ref?`, 0.3.0): the chat list's search in the text of saved chats. `runSearches()` calls `searchChats` ([search.ts](#searching-saved-chats-searchts)); a `query` that is not a string is taken as `''`, which finds nothing. Replies to this tab only with `{t:'search_results', ref?, hits, partial}`; `ref` is echoed when it is a string, cut to 80 characters. The `read` role may send it. Search terms and snippets are not logged. The app runs one search at a time across clients; a newer request replaces that client's pending request and cancels its current one. Disconnect also cancels it.
  - **`searchSource()`** supplies chats in `this.conversations`, newest `meta.updatedAt` first, each with its agents' ids: the lead (`meta.leadId`) first, then the others by `createdAt`. Archived helpers are included. `store.searchItems()` uses a search-specific asynchronous reader, rather than the ordinary transcript page reader.

### `/compact` and the compaction hooks

- In **`send`** to an existing conversation, a message to the main assistant (no `agentId`, or the lead's) whose trimmed text is exactly `/compact` or `/compact <words>`, with no images, calls `conv.startCompact(words)` instead of `userSend()`. Since 0.3.0 `/compact` to a helper, or with pictures, is refused by [checkCommand](#checkcommandbackend-cwd-text) ("To tidy the team, send /compact on its own to the main assistant."); only the lead's `/compact` without pictures skips that check.
- **`readItems(convId, agentId)`** (ConversationHost) returns the stored transcript (`store.loadItems`), for the `read_archive` tool.
- **`compactChanged(conv)`** (ConversationHost) does nothing for a conversation that is no longer registered; otherwise it broadcasts `{t:'compact', convId, compact: meta.compact ?? null}` and `{t:'archived', convId, agents}` (the agents with `archived` set) to every tab.

## composerMessage(): the message box's menus

0.3.0. Handles `commands` and `files` ([shared/composer.ts](Source-Shared-Protocol.md#sharedcomposerts); shapes on [Browser/server protocol](Browser-Server-Protocol.md#the-message-boxs-menus-030)) and returns true for them. Each is answered to the asking tab only (`client.send`), with the message's `ref` (cut to 80 characters). The gate has already refused them from `read` and `approve` devices ([allowedMessage](Source-Remote-Access.md#allowedmessagerole-type-and-the-role-table): they are not in either list), and no subscription is needed.

- **The folder:** the conversation's `meta.cwd`; for a new chat (`convId` null), `checkDir(msg.cwd)` or the default folder. An unknown `convId` is `not_found` ("That conversation no longer exists.").
- **`files`** (`query`): `searchFiles(folder, query)` (below). The reply is `{t:'files', convId, query, files, more?, ref}`; a failure (a folder that is not a folder, say) is the same reply with `files: []` and `error`.
- **`commands`** (`agentId?`, `cwd?`, `profile?`): the program of the agent the box writes to: in a conversation, the agent `agentId` (default the lead; an unknown one is `not_found`, "That agent no longer exists.") and `conv.backend(agent)`, so a helper in a mixed team gets its own program's list; for a new chat, the first tier of `profile` (else the default profile, else the first). Then `commands.menu(backend, folder)`; the reply is `{t:'commands', convId, agentId, commands, ref}` (`agentId` null for a new chat). Masthead's own `/compact` is added by the page, not here.

`App.commands` is one `ComposerCommands` for the whole app.

### checkCommand(backend, cwd, text)

Called in `send` before anything is stored or created. Plausible commands wait for `commands.prepare(backend, cwd, text)` to finish discovery. The app then checks `commands.refusal(backend, cwd, text)` and throws `ClientError('refused', reason)` if it gives a reason. So the message is not sent, the page puts the text back in the box ([giveBack](Source-Web-Store.md)) and shows the one line. For a new chat it checks against the lead tier's backend and the new folder; in a conversation, against the target agent's program and `meta.cwd`, except `/compact` to the lead, which is Masthead's own (below). The rule itself: [Team rules](Team-Rules.md#commands-typed-in-the-message-box). Tested by "app: a message starting with a refused command is not sent and says why; the person’s own pass" in `test/composer.test.ts`.

### `server/app/composer.ts`: `ComposerCommands`

Keeps the agent programs' command lists and answers the two questions above. `new ComposerCommands(now = Date.now)`.

- **`list(backend, cwd)`**: null when the backend has no `commands()` or runs none (`prefixOf()`). Otherwise one ask per program and folder (key `<backend id>\0<cwd>`), reused for 60 s (`LIST_MS`), or 10 s after a failure (`RETRY_MS`; the failure is logged as "Masthead could not list <label>'s commands: …" and the list is null). Each discovery has a ten-second deadline. Only built-ins from a successful answer are kept as a fallback for other folders. Expired entries are dropped when a new ask is made.
- **`menu(backend, cwd)`**: `menuCommands(backend.id, list)` ([server/core/commands.ts](Team-Rules.md#commands-typed-in-the-message-box)), or `[]` with no backend or no list.
- **`prepare(backend, cwd, text)`** starts or joins discovery for a message that can name a command if the folder's cached list has expired or is still pending. The app defers sends to that chat while the check runs.
- **`refusal(backend, cwd, text)`** applies the rules against this folder's list after discovery. On failure it uses the program's most recently discovered built-ins plus the fixed names in `REFUSE`.

Tests in `test/composer.test.ts` cover discovery and expiry, built-in fallback and ordered delivery.

### `server/app/files.ts`: the `@` file search

Names of files in one folder, matched fuzzily. Read-only and bounded; the security side is on [Security model](Security-Model.md#the--file-search).

- **`searchFiles(root, query, limit = MAX_FILE_RESULTS)`** (50): `\` in the query becomes `/`. A query over `MAX_FILE_QUERY` (200) characters, starting with `/`, starting with a drive (`C:`), with a `..` part or a NUL matches nothing. Otherwise it lists `realpath(root)` (`listFolder()`), scores every name (an empty query puts shallow, short paths first), sorts best first (ties by path), then checks only what it is about to offer, at most `limit × 4` names: `inside()` checks the canonical parent has no directory link in its path and the canonical file is inside the chat folder. It reads no file contents. `more` is true when the listing was partial or candidates remain unchecked.
- **`fuzzyScore(query, path)`**: case-insensitive. A query that is a plain piece of the path scores highest (1000), more in the file name (+500) and at its start (+200). Otherwise every query character must appear in order (null if not), with more for runs, word starts (after `/ . _ -` or a space) and the file name. Shorter paths win ties.
- **`listFolder(root, now?)`**: a listing is reused for 15 s per folder (`CACHE_MS`); a failed one is forgotten. It tries git first, then the walk, within `LIST_MS` (about 2 s) and `MAX_LIST` (50,000 names); a listing cut short is `partial`. `clearFileCache()` is for tests.
- **In a git work tree:** `git -c core.fsmonitor=false -c core.untrackedCache=false -c core.quotePath=false ls-files --cached --others --exclude-standard -z` in the folder, with `GIT_OPTIONAL_LOCKS=0` and `GIT_TERMINAL_PROMPT=0`. So `.gitignore` is honoured, untracked files are included, git takes no optional locks and does not start an fsmonitor program. A file deleted but still in the index is dropped by the check above. Any error (not a repository, no git) falls back to the walk.
- **Elsewhere, the walk:** breadth-first, names sorted, at most 16 folders deep (`MAX_DEPTH`). It never enters a linked folder or one named in `SKIP`: `node_modules`, `.git`, `.hg`, `.svn`, `.jj`, `bower_components`, `.venv`, `venv`, `__pycache__`, `.mypy_cache`, `.pytest_cache`, `.tox`, `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.parcel-cache`, `.cache`, `.gradle`, `.idea`, `target`, `dist`, `build`, `coverage`. Files and symbolic links are listed; other hidden files and folders are not skipped.

Tested in `test/composer.test.ts` ("files: …": the walk and its skips, nothing outside the folder, names only and the cap, git and `.gitignore`).

## dispatch(): the version 1 messages

One `switch` on `msg.t`. The message shapes are on [Browser/server protocol](Browser-Server-Protocol.md#page--server). Unknown types throw "Unknown request.".

- **`hello`** (version 1): `{t:'state', state: state()}`. It is called without the client, so this reply carries no `remote`, `backends` or `blobToken`, unlike the greeting sent on connect.
- **`open`**: `{t:'conversation'}` with the meta, agent infos and that conversation's pending requests.
- **`items`** (`convId`, `agentId`): the agent must exist (`not_found`).
  - With a numeric `limit` (version 2 paging), `limit` is clamped to 1–500. `before` is used when it is a number ≥ 0, else null. It answers `store.readItems()`: newest page first, with `cursor` (to pass as the next `before`) and `more`.
  - Without `limit`, it answers the whole transcript (`store.loadItems()`).
  - Both include the agent's current draft.
- **`send`**: see [below](#send).
- **`interrupt`**: `conv.interruptLead()`. **`stop_agent`**: `conv.stopAgent(agentId, 'Stopped by the person.')`. **`stop_all`**: `conv.stopAll()`.
- **`permission`**: `answerPermission()`.
- **`settings`**: `updateSettings(sanitizeSettings(raw, current))`, so a partial update changes only the fields it names. When the update carries `profiles`, they first pass through `freshProfileIds(profiles, current, held)`, where `held` is every conversation's `meta.profileId` (default `claude`). A new team that would take the id of a deleted team still used by chats gets a fresh id (`mini` → `mini-2`), so those chats keep the old team's levels.
- **`rename`**: whitespace collapsed, trimmed, cut to 120 characters; an empty result changes nothing. Then `metaChanged()`.
- **`delete`**: `stopAll()` and `shutdown()` on the conversation, remove its `ask_person` card (`askClosed()`), cancel its save timer, forget it and its busy entry, `keepAwake()`, delete its folder, `scopes.conversationDeleted()` (0.3.0: every scope of its agents stopped), remove its scratch folder, and broadcast `deleted` and the new list. The Hub drops its ring and subscriptions.
- **`dirs`**: `listDirs(path)`.

`conv(id)` looks a conversation up or throws `not_found` "That conversation no longer exists.".

### send

1. `text` (a string, else empty) and `images` (inline base64, checked by `checkImages()`). `blobs` holds refs to pictures uploaded beforehand with `POST /blob`. A message with no text, no images and no refs is "The message is empty."; text over 400 000 characters is `too_large`.
2. **New conversation** (`convId` null or missing):
   - The folder is `cwd`, or the default folder, checked by `checkDir()`.
   - **Profile:** a string `profile` must name an existing team profile, else `not_found` "There is no team profile …". Without one, the settings' `defaultProfile` is used.
   - **Lead backend:** the backend of the profile's first tier must be usable, else an error with Claude Code's own error or `registry.unavailableReason()`.
   - **Commands (0.3.0):** `checkCommand()` with that backend and the folder; a refused command creates no conversation.
   - The conversation is created and registered. If the folder differs from `defaultCwd`, it becomes the new default (through `updateSettings()`). `{t:'created', convId, ref}` goes to the requesting tab only.
   - Each inline image is stored with `storeImage()`, since there was no conversation to upload into beforehand; failures are skipped. `blobs` refs are not read for a new conversation.
3. **Existing conversation:** `checkCommand()` for the target agent's program (not for `/compact` to the lead); then `checkRefs()` validates the uploaded refs against this conversation; uploaded and inline pictures together must stay within 30 MiB. Inline images are stored too and their refs put first. The agent gets the inline images plus the uploaded pictures read back as base64 (`imagesOf()`).
4. `conv.userSend(text, images, agentId?, refs?)`. The stored refs go on the person's transcript item; `images` (base64) is what the agent receives.

## Validation helpers

- `answerPermission(msg)`: settles a pending request; unknown ids are ignored (another tab may have answered). `deny` uses the given message or "The person declined this.". A question gets its string answers (for an `ask_person` card they go to `conv.answerAsk()` through the entry's `resolve`; `deny` goes to `conv.dismissAsk()`). `always` is honoured only when the request has `canAlways`; anything else is `allow`.
- `checkRefs(convId, raw, inline)`: null or missing gives none; not an array is `invalid` "Bad image list.". The refs and inline images together may be at most 8. Each ref's `blob` hash must be found in this conversation's store (`not_found` "That picture is not part of this conversation; attach it again."). The real file sizes are summed against 30 MiB. It returns clean refs with the stored media type, numeric `w`/`h` and the real byte count.
- `imagesOf(convId, refs)`: reads each stored picture as base64 for the agent.
- `checkImages(images)`: not an array gives none; more than 8 is `too_large`. Each must have an allowed type and base64 characters only ("Unsupported image."). Its decoded size is worked out from the base64 length less padding, and is limited to 5 MiB each and 30 MiB in total.
- `checkDir(path)`: `expandHome()`, `resolve`, and it must be a folder ("… is not a folder.").
- `listDirs(path)`: non-hidden sub-folders (and links to folders), sorted. The parent is null at `/`. On Windows, above a drive root the parent is the drive list `DRIVES`, and asking for `DRIVES` lists the drives that exist. A read error is returned in `error`, not thrown.
- `isDir(path)`: true for a folder, following links.

## Exported helpers

- `usageKey(n)`: `<backend>|<type>`, where a usage notice is kept: one per program and window, since two programs may both have, say, a five-hour window (0.3.0; before, by `type` only). The page has its own copy in `web/src/lib/state/pure.ts`.
- `loadUsage(file, now?)`: the notices of a `usage.json` (`{ version: 1, notices }`) whose window has not reset yet; a missing, unreadable or other-version file gives none. A notice saved before 0.3.0 has no `backend`: one with a `:` in its `type` (Codex's `<limit>:<span>`) gets `codex`, any other `claude-code`. The constructor loads it into the usage map. See [Storage on disk](Storage-on-Disk.md#usage-notices-and-scratch-folders-021).
- `DRIVES` = `'drives:'`: the folder picker's name for the Windows drive list (not a path any folder can have).
- `expandHome(path, home, platform?)`: replaces a leading `~` (followed by the end or `/`, and on Windows also `\`) with `home`.
- `windowsDrives(exists)`: the roots `A:\` to `Z:\` for which `exists()` is true.

## Searching saved chats (`search.ts`)

`server/app/search.ts` (0.3.0) answers the `search` message above: which saved chats have the typed words in their messages. It is read-only, with no index and no cache: each request reads the newest part of each transcript from disk, and writes nothing. The page side is [MessageHits](Source-Web-Components.md#messagehitssvelte) and `find.queueTextSearch()` ([find.svelte.ts](Source-Web-Components.md#findsveltets)).

`SearchSource` supplies the chats and asynchronously reads each agent's items. `searchChats` returns `{hits, partial}`; a hit is `{convId, agentId, itemId, snippet}`. The bounded reader reads backwards in 64 KiB chunks, up to 2 MiB per transcript, without seeking older tool input; incomplete reads report `partial`.

- **The term:** `query` trimmed, cut to `queryChars`, lower-cased. Under 2 characters: no hits, `partial: false`, and nothing is read.
- **Matching:** the term is split at white space; a message matches when its lower-cased text `includes` every word, in any order (as the title filter in `filter.ts` does for titles). Plain text, any case, no patterns (`.*` or `[a]` are just characters). Accents are not folded, unlike the title filter. The snippet is placed around the first word.
- **What is searched:** the text of `user` (the person's messages, answers to question cards included), `text` (agent answers) and `inbound` (tasks, reports and messages between agents) items. Not `thinking`, `tool`, `notice` or any other kind.
- **Order:** chats as `chats()` gives them (newest first). Within a chat, each agent in turn (main agent first); within an agent, from the newest item back. The first match ends that chat: one hit per chat, the newest matching message of the first agent that has one.
- **Snippet:** `snippetAround(text, at, length, size?)`: about `snippetChars` characters, with at most eight characters before the match, white space collapsed to single spaces so it is one line, with `…` at a cut end. It never splits a surrogate pair.
- **Failures:** a `chats()` that throws gives no hits with `partial: true`; an `items()` failure marks the search partial and skips that agent.
- **Logging:** none. The term and the snippets are never logged.

`SEARCH_LIMITS`, the caps per request. Hitting any of them stops the search and returns what was found with `partial: true`:

| Field | Value | Meaning |
|---|---|---|
| `results` | 20 | Chats in the answer. Reaching 20 counts as partial, even if no more would match. |
| `itemsPerTranscript` | 400 | Newest items read from each agent's transcript; older ones are not searched. |
| `transcripts` | 300 | Transcripts read per request (one per agent, in the order above). |
| `ms` | 250 | Best-effort deadline, checked during reads and matching. An operating-system I/O operation can finish after the deadline. |
| `queryChars` | 200 | Longest search term taken. |
| `snippetChars` | 120 | Characters of message text taken for a snippet (more only when the term is longer), before white space is collapsed and the `…` marks are added. |

The two messages are additive in protocol 2: no new version, capability or on-disk format. Tested in `test/search.test.ts` ([Tests](Source-Tests.md#server-tests-npm-test)).

## Points to be aware of

- `remote_settings`, `device_*` and `remote_audit` are refused for devices only by the gate. `remoteMessage()` itself does not check `client.role` (read from the code, not run).
- In `send` to an existing conversation, uploaded and inline pictures share one 30 MiB cap, checked before anything is stored; the agent receives the inline pictures and every uploaded one, even if storing an inline copy failed (tested in `test/send-images.test.ts`).

## Related pages

[Architecture](Architecture.md) · [Browser/server protocol](Browser-Server-Protocol.md) · [Security model](Security-Model.md) · [Remote access](Remote-Access.md) · [server/app/clients.ts](Source-Clients.md) · [server/transport/http.ts](Source-Http.md) · [server/transport/remote.ts](Source-Transport-Remote.md) · [Permissions and questions](Permissions-and-Questions.md)
