# Storage on disk

Masthead writes two kinds of files: the **settings** (in the config folder) and the **data**: conversations, their agents, transcripts and images, plus the local secret and the remote-access records (in the data folder). This page lists where these files are, what is in them, how they are written safely, and what a 0.1.x install keeps. Code: `server/paths.ts`, `server/settings/settings.ts` ([settings code](Source-Settings.md)) and `server/storage/` ([storage code](Source-Storage.md)).


Settings format 2 has an optional server-only `folderChecks` map. Its keys identify canonical
folders and agent programs. Values contain startup item identities and SHA-256 hashes. When the
field is missing, the upgrade reads the current settings of folders in saved chats and remembers
them before automatic resume. A page's settings patch cannot set this field. See
[Folder startup review](Folder-Startup-Review.md).

## Where

| What | Linux (default) | macOS | Windows |
|---|---|---|---|
| Config folder (`CONFIG_DIR`) | `~/.config/masthead` | `~/Library/Application Support/Masthead` | `%APPDATA%\Masthead` |
| Data folder (`DATA_DIR`) | `~/.local/share/masthead` | same as config | `%LOCALAPPDATA%\Masthead` |

`XDG_CONFIG_HOME` / `XDG_DATA_HOME` replace the base folder on every platform. `MASTHEAD_CONFIG_DIR` / `MASTHEAD_DATA_DIR` replace the whole path and win over everything else (`appDirs()`). See [Configuration and settings](Configuration-and-Settings.md#environment-variables).

## Layout

```text
<config>/
  settings.json                 settings, format version 2
  settings.json.v1.bak          the 0.1.x settings file, copied once before migration
<data>/
  format                        "2": whole-store format marker
  secret                        the local server's secret (mode 0600)
  remote/                       remote access: devices.json, audit.jsonl (see Remote access)
  usage.json                    the latest usage-limit notice per program and window (0.2.1)
  conversations/
    <conversation id>/          one folder per conversation (id is a UUID)
      conversation.json         the conversation and all its agents, format 2
      conversation.json.v1.bak  the 0.1.x file, copied once before the first rewrite
      items/
        <agent id>.jsonl        one transcript per agent, one item per line
      blobs/
        <sha256>.<png|jpg|gif|webp>   images, named by the hash of their bytes
```

### Usage notices and scratch folders (0.2.1)

- **`<data>/usage.json`**: `{ "version": 1, "notices": [...] }`, the latest usage-limit notice per program and window, so a newly opened tab shows them at once. Since 0.3.0 each notice may carry `backend` (the program that sent it), and notices are kept by `usageKey()`, `<backend>|<type>` (before: by `type` only). Rewritten with `writeFileAtomic` (mode 0600, folder 0700) every time a backend reports one (`App.rateLimit()`, `server/app/app.ts:254-259`). On start `loadUsage()` keeps only notices whose `status` is `allowed`, `allowed_warning` or `rejected` and whose `resetsAt` is still in the future, and gives a notice without `backend` one from its window id: a `type` with a `:` (Codex's `<limit>:<span>`) is `codex`, anything else `claude-code`. A missing, unreadable or other-version file gives none (`server/app/app.ts:42-61`, `:111`). Not written when `App` is given its own store (tests).
- **Scratch folders**: a short folder for each agent and a `shared` folder for its chat. Claude Code gets its own folder as `TMPDIR`; Codex is told where to put its files because sessions share an app-server. The locations are:

  | Linux | macOS | Windows | Custom `MASTHEAD_DATA_DIR` |
  |---|---|---|---|
  | `$XDG_CACHE_HOME/mh` (default `~/.cache/mh`) | `~/Library/Caches/mh` | `%LOCALAPPDATA%\Masthead\Cache\s` | `<data>/s` |

  A chat folder uses an eight-character name reserved by a `.chat` marker holding the full id. An agent's folder name is based on its position in the chat. The previous full-id folder under `masthead/scratch` (Linux), `Masthead/scratch` (macOS), `Masthead\Cache\scratch` (Windows), or `<data>/scratch` stays at its original path and is available to resumed agents. Archiving removes the agent's own folder. Deleting the chat removes both layouts. The startup sweep removes the folders of deleted chats and keeps the existing seven-day policy for inactive chats whose files have not changed. See [scratch.ts](Source-Service.md#scratchts).
- **Restart marker** (Linux service only): `$XDG_RUNTIME_DIR/masthead-last-stop`, written by the unit's `ExecStopPost=` line after each stop, read and removed by the next start (`server/service/laststop.ts:46-57`). `XDG_RUNTIME_DIR` is the per-user runtime folder (normally `/run/user/<uid>`), emptied at logout or reboot.

A backend's own session files are not Masthead's. Claude Code and Codex keep the actual model history that a resume uses in their own folders. Masthead stores only the `sessionId` that points to it.

## Format 2

There are two version markers:

- **The whole-store marker** `<data>/format` holds `2` and a newline. `new Store()` writes it when it is missing or different. A store in a temporary folder whose name is not `conversations`, as in the tests, keeps it inside as `.format`. Today nothing reads it to make a decision. It is there so that a later version can tell what it is opening without reading every file.
- **Per file**: `conversation.json` carries `"format": 2`. A file without `format` is a 0.1.x file and counts as format 1 (`migrateConversation()` in `server/storage/migrate.ts`). A file with a format higher than 2 was written by a newer Masthead; it is skipped and left untouched.

### `conversation.json`

A `StoredConversation`, written as compact JSON:

- `format`: 2.
- `meta`: `id`, `title`, `cwd` (the folder the agents work in), `createdAt`, `updatedAt`, `leadId`, `profileId` (the team profile, new in 0.2.0; missing means `claude`), `team` (the profile's tiers copied at creation), and the optional [team-compaction](Compact-Team.md) fields described below (`compact`, `compactMark`, `compactSuggested`, `autoCompact`), and the optional `messageGuard` (0.3.0, below). `busy` is never stored.
- `agents`: one `StoredAgent` each: `info` (the full `AgentInfo`, with `backend` since 0.3.0, see below), `sessionId` (or null), `owesReport` (saved, but ignored on load: after a restart nobody is waiting for a report), and `seed` (only for an agent that never started, so a later wake-up still has its task). The optional `meter` records the current program session's last cumulative cost or output total alongside the agent. Older recordings with no meter keep their figures and mark affected usage as uncertain once loaded.
  An archived helper is an ordinary entry here whose `info.archived` holds when it was archived (ms since 1970). On load, `Conversation`'s state for it is rebuilt with `archived` set, so it stays out of the team, cannot be woken and is left out of the "closed while working" note.
- `stoppedByPerson` (since 0.1.4): ids of agents the person stopped, which other agents may not wake.
- `agentMessages` (since 0.1.4): how many messages the agents have sent each other. Since 0.3.0 it is still counted and saved, up to 1,000,000 (`MAX_AGENT_MESSAGES`), but nothing is refused because of it: the [message guard](Team-Rules.md#message-guard) does the limiting. Before 0.3.0 the limit was 1000.
- `info.waitUntil` and `info.parked` (0.3.0): saved with `info` as they are, but they mean nothing after a restart. `Conversation.restore()` (`server/core/conversation.ts` line 312) clears both, since the wait and the place belonged to the old process.
- `ask` (0.3.0, optional): the lead's `ask_person` question still waiting for the person, an `OpenAsk` `{id, agentId, questions, ts}`. On load `readOpenAsk()` (`server/core/ask.ts`) checks it again and drops it unless `agentId` is the lead and the questions are valid; a kept one comes back as a card ([Permissions and questions](Permissions-and-Questions.md)).
- `askDismissed` (0.3.0, optional): `true` when the person closed that question without answering and the lead has not been told yet. Ignored when `ask` is also there.

The two `ask` fields are only added, so the format stays 2: there is no migration step and no new backup. A 0.2.x Masthead reads such a file and ignores them; read from `v0.2.1-beta.1`'s code, its `toStored()` writes only `meta`, `agents`, `stoppedByPerson` and `agentMessages`, so its next save drops them. Not tried with a 0.2.x build.

### Team compaction (new in 0.2.0)

What [Compact team](Compact-Team.md) saves, all in `conversation.json` and all optional:

| Field | Holds | Written when |
|---|---|---|
| `agents[].info.archived` | When the helper was archived. Removed (`undefined`) when the person restores it. | Archiving (`Conversation.archiveAndCompact()`), restoring (`restoreAgent()`). |
| `meta.compact` | The `CompactState` of the flow under way or last ended: `phase`, `auto`, `reason`, `keep`, `archive`, `note`, `pending`, `compacted` (optional, completed agents), `failed`, `startedAt`, and since 0.3.0 `trigger` (what set it off; missing in older files, then read as `turn-end` for an automatic flow and `person` otherwise). A finished flow stays as `done` or `cancelled` until the next one replaces it. | Every phase change (`setCompact()`). |
| `meta.compactHistory` | New in 0.3.0. The last 20 tidying runs, oldest first (`CompactRun`: `at`, `ms`, `trigger`, `reason`, `outcome`, `archived`, `compacted`, `failed`; at most 30 names per list). Team tidies and helpers' own compactions. | When a team tidy ends or is cancelled, and after each helper's own compaction (`Conversation.addRun()`). |
| `meta.compactMark` | `{finished, memoryArmed}`: the cool-down for automatic tidying. | When automatic tidying fires, when the person types `/compact`, and when memory is no longer full (under 70 % and under the `compactTokens` setting). |
| `meta.compactSuggested` | `true` once the lead has been told it may suggest `/compact` (automatic tidying off). | That one time. |
| `meta.autoCompact` | `false` when the person switched automatic tidying off for this conversation; absent otherwise. | The `auto_compact` message. |

These go through the same delayed save as any other meta or agent change (`App.metaChanged()` / `agentChanged()` → `scheduleSave`). **Transcripts are untouched**: archiving writes nothing to `items/`, and an archived helper's `.jsonl` stays where it was, read by `read_archive` and `{t:'archive_items'}`. Compacting an agent's memory happens in the backend's own session (Claude Code or Codex), not in Masthead's files.

No format change came with the 0.3.0 fields: both are optional, `conversation.json` stays format 2, and a file without them loads as before. (Not tried: a 0.2.x build reading a file that has them.) Not saved: when a helper's own compaction last failed, so a restart ends its 10-minute wait.

On start-up `Conversation.resumeCompact()` carries on from the saved phase: `asked` becomes `cancelled` (a cancelled run in the history) with a note to type `/compact` again; `archiving` runs the archiving again (it is idempotent); `compacting` continues with `pending`; `proposed` keeps its card.

**Older builds.** 0.2.0-beta.1 does not know these fields. Read from its code (`Conversation.restore()` at tag `v0.2.0-beta.1` copies `meta` and each `info` whole): it keeps them and writes them back, but ignores them, so archived helpers show up again as ordinary finished helpers and a flow under way is not resumed. Going forward again to beta.2 finds the fields still there. Not tried with a beta.1 build.

### Message guard (new in 0.3.0)

`meta.messageGuard` (optional, `MessageGuardState` in `shared/protocol.ts` line 348, kept by `server/core/guard.ts`) holds the trips and allowances of the [message guard](Team-Rules.md#message-guard) for this conversation:

| Field | Holds |
|---|---|
| `rate` | The chat-wide trip: more messages between agents in a minute than the limit. `{ at, last, held, limit }`. |
| `loops` | Pairs of agents stopped as a loop, each `{ a, b, at, last, held, limit }`. At most 10 (`MAX_LOOPS`, `guard.ts` line 17). |
| `more` | Looping pairs past those 10. `pairs` and `held` are the card's counts. `stopped` holds the pair keys so they remain stopped until Allow more, including after a restart. |
| `rateFactor`, `loopFactor` | How often Allow more has doubled that limit: 2, 4 … 64. Absent is 1. |

`at` and `last` are ms since 1970; `held` counts the messages held back since the trip; `limit` is the setting times the chat's factor when it tripped.

- It is saved when a trip, a held-back count or an Allow more changes (`MessageGuard`'s `save` sets `meta.messageGuard` and calls `metaChanged`), so it goes into `conversation.json` with the rest of the meta.
- The rolling counts behind it (messages in the last minute, and per pair in the last 10 minutes) are memory only. A restart starts them afresh.
- On load it goes through `sanitizeGuardState()` (`guard.ts` line 50): a malformed value is dropped, and a longer `loops` list keeps only its last 10 entries.

### Settings (new in 0.3.0)

Four optional fields in `settings.json`. The file stays at settings format 2 (`SETTINGS_FORMAT`, `server/settings/settings.ts` line 247).

| Field | Default | Range |
|---|---|---|
| `messageRateLimit` | 200 | 0 (off) to 10,000 |
| `messageLoopLimit` | 100 | 0 (off) to 10,000 |
| `backgroundWaitMinutes` | 0 (no limit) | 0 to 1440 |
| `parkWhileWaiting` | `true` | `true` or `false` |

`sanitizeSettings()` (line 211) fills any missing one with its default when the file loads and clamps the numbers to their range. A settings file from before 0.3.0 has none of them, so it loads with the defaults. They are set in Settings, Advanced.

### `items/<agent>.jsonl`

JSON Lines: one `Item` per line. The file is **append-only**. When an item changes (for example, a tool call gets its result), a new line with the **same id** is appended. On reading, the last line for each id wins, and the item keeps the position where its id first appeared. Since 0.2.1 a **finished tool** (`kind: 'tool'`, `done: true`) is stored **without its `input`**: the line written when the tool started already has it, and inputs can be large (`withoutRepeatedInput()` in `server/storage/transcript.ts`, called by `Store.appendItem()`). Every reader takes the input from the item's earlier line (`mergeLines()`), so a reader that only kept the last line would lose the input. Files written before 0.2.1, whose finish lines still carry the input, read the same. A line that does not parse, such as a half-written last line after a crash, is skipped.

Images are **not** written into the jsonl. A `user` or `tool` item carries `images: BlobRef[]` (`{ blob, mediaType, w, h, bytes }`) that point to files in `blobs/`. In 0.1.x files a `user` item's `images` is just a count; it is read as it is.

Since 0.3.0 a `user` item may carry `answers: [{question, answer}]`: the message answered the lead's `ask_person` card, and its `text` says the same in words ("Which colour? → Red", one line per question). Older items have no `answers` and load unchanged; a 0.2.x page shows the `text`.

### Images (`blobs/`)

- Each file is named `<sha256 of the bytes>.<ext>`, so the same image is stored once per conversation.
- The type comes from the bytes (`sniffImage()`): only PNG, JPEG, GIF and WebP are accepted, and a declared type must match.
- Limits: at most 5 MB per image, 8192 pixels a side, 40 megapixels, and 500 MB of images per conversation.
- Images are written to a hidden temporary file and renamed into place.
- Unreferenced images are deleted when `App` loads each conversation at start-up (`Store.collectBlobs`): any file in `blobs/` that no item in any of the conversation's transcripts names.
- Deleting a conversation removes its images along with everything else.
- The page fetches them from `GET /blob/<convId>/<hash>?t=<token>` and uploads with `POST /blob?conv=<id>` ([Security model](Security-Model.md)).

## Paging

The page no longer needs a whole transcript at once. `{t:'items', limit, before}` returns the newest `limit` distinct items before byte offset `before` (`readPage()` in `server/storage/transcript.ts`), oldest first, with a `cursor` for the next older page and `more`. The file is read **backwards** in 64 KiB chunks, so a long transcript is never read in full. `App` clamps `limit` to 1–500. Without `limit`, the whole transcript is sent (the version 1 behaviour).

## Transcript compaction (not implemented)

Not to be confused with team compaction above. The 0.2.0 design (`docs/plans/0.2.0/core.md`, section 6) planned rewriting a transcript that holds more than twice as many lines as distinct ids, and optional `items/<agent>.idx` offset files. Neither exists in the code on `next`. Transcripts only grow, and the old lines of a changed item stay in the file.

## When things are written

| Event | Write |
|---|---|
| Transcript item added or changed | Appended at once (`App.itemChanged` → `Store.appendItem`). |
| Agent info or conversation meta changed (including archiving, restoring and each compaction phase) | `conversation.json` rewritten after 400 ms (`SAVE_DELAY_MS`), with the state at that moment (`App.scheduleSave`). |
| App shutdown | All pending saves are written at once (`App.flush`). |
| Settings changed | `settings.json` rewritten at once (`saveSettings`). |
| Image uploaded or sent | `blobs/<hash>.<ext>` written at once (`BlobStore.put`). |
| Conversation deleted | Its whole folder is removed (`Store.deleteConversation`, with retries for Windows). |

Writes go through `App.safely()`. A failure, such as a full disk, is logged once per kind (`transcript`, `conversation`, `settings`, `images`) until a write of that kind works again. It never stops the server.

## Writing safely

- `writeFileAtomic(path, data)` (`server/storage/atomic.ts`) writes `<path>.<pid>.tmp` and renames it over the real file, so a crash leaves either the old file or the new one. It is used for `settings.json`, `conversation.json` and the `format` marker. On Windows the rename is retried for about a second while another program (antivirus, the search indexer) holds the file (`renameRetry`).
- Files are created with mode `0600` and folders with mode `0700`. (On Windows these modes have little effect; the folders' default permissions apply.)
- Every conversation id and agent id used in a path must match `^[A-Za-z0-9_-]{1,64}$`, so a crafted id cannot point outside the conversations folder. Blob names must be 64 hex characters.

### Fields added in 0.3.0 (mixed teams)

All optional, filled on load, and no version changed: storage `FORMAT` stays 2 (`server/storage/migrate.ts`), `usage.json` stays version 1, `settings.json` stays format 2. A version bump would make 0.2.x refuse the files; with optional fields a downgrade still opens them.

| File | Field | Missing (data from 0.2.x) |
|---|---|---|
| `conversation.json` | `agents[].info.backend`: the agent's program, fixed when it was created | `Conversation.restore()` sets it with `programOfTier()`: its tier's backend in the settings (what 0.2.x used), else in `meta.team` (a deleted team's chat stays on its program, where 0.2.x fell back to Claude Code), else `claude-code`. A stored value 0.2.x made wrong for a lead is corrected (`storedProgram()`, see [Coming back to 0.3.0](#coming-back-to-030)). Saved with the next write. |
| `usage.json` | `notices[].backend`: the program that sent the notice | `loadUsage()` tells it from the window id (above). |
| `settings.json` | `leanNoticeDone`: the person answered the one-time notice about teams whose second level leaves out connected services; set from the start on a new install (`loadSettings()` with no file), since the notice is for people updating | Not filled: missing means not answered yet, and the page shows the notice when a team's second level is lean. Only `true` is accepted ([Team profiles and settings](Team-Profiles-and-Settings.md#validation-in-one-place)). |

Test: `test/mixed-team.test.ts` loads `test/fixtures/v0.2.1/`, data written by 0.2.1's own code on its fake backend ([Tests](Source-Tests.md)).

## Reading back

At start-up `App` calls `Store.loadAll()`. It reads every folder whose name is a safe id and whose `conversation.json` parses, has a matching `meta.id` and has a format this version can read. Anything else is skipped, so one bad file does not stop the app. Each conversation is rebuilt with `Conversation.restore()`. Agents that were working are marked stopped, and the lead gets a note naming them. See [Restarting with saved conversations](Walkthrough-Restarting-the-App.md).

Transcripts are not loaded at start-up. They are read when a page asks for them, plus one item per agent for the snapshot a subscribing page gets.

## What stays compatible with 0.1.x

- **0.2.0 reads 0.1.x data unchanged.** The Linux folders are the same. A conversation file without `format` is format 1, which has the same shape. Tier ids `lead`/`opus`/`sonnet`/`haiku` belong to the built-in `claude` profile. A `user` item's image count still loads. A settings file without `version` is migrated into the `claude` profile.
- **Backups before the first rewrite.** `settings.json.v1.bak` is copied when a 0.1.x settings file is loaded. `conversation.json.v1.bak` is copied when a 0.1.x conversation is first saved again. Neither backup is ever overwritten.
- **Going back.** 0.1.x does not know `format` 2, `profiles` or blob references. To downgrade, restore the `.v1.bak` files. Changes made under 0.2.0 after the backup are lost, and images added under 0.2.0 do not show. The transcript `.jsonl` files keep the same line format and have no backup. This page does not claim a 0.1.x build was tried against 0.2.0 data.

## Going back from 0.3.0 to 0.2.x

0.2.x reads 0.3.0 data: the files keep their versions, and it keeps the new fields it does not know in `conversation.json` (its `Conversation.restore()` copies each `info` whole). Read from the 0.2.x code (the commit before the mixed-team changes, `51e1063`), not tried:

- 0.2.x ignores `AgentInfo.backend` and looks each agent's program up by its tier in the settings at every launch (`App.backend(tier)`). A mixed team still runs tier by tier.
- An agent whose tier was moved to another program after it started is resumed on the tier's new program, which does not have its session: it starts afresh without its memory (the runtime's one fresh try after a missing session). A lead gets its tier's model from 0.2.x at every launch, so it then works on the new program. A helper keeps its own model, which the new program does not have, so it fails.
- Conversations of a deleted Codex team run on Claude Code again (0.2.x does not look in `meta.team`).
- 0.2.x's team editor will not save a mixed team until every level uses one program, and lists the team as unusable while any of its programs is not ready.
- `sanitizeSettings()` of 0.2.x drops `leanNoticeDone`, so after the next settings save under 0.2.x the connected-services notice can show once more in 0.3.0.

### Coming back to 0.3.0

0.2.x keeps `AgentInfo.backend` as 0.3.0 saved it, but may have run the agent elsewhere:

- **A lead whose tier 0.2.x moved to another program.** 0.2.x gave it the tier's model and ran it there, so its stored `backend` no longer fits its model. `storedProgram()` in `server/core/conversation.ts`, called by `restore()`, moves a lead to its tier's program when its model is the tier's and its stored program is not (in 0.3.0 itself a lead whose tier moved keeps its old program's model, so it never matches). The tier is the settings', else the one in `meta.team`: 0.2.x kept that copy up to date until the team was deleted. Its `sessionId` is kept: a session 0.2.x started on the new program resumes; one from the old program is not found there, and the lead starts fresh once. Test: "back from 0.2.x" in `test/mixed-team.test.ts`.
- **A helper** keeps its model in 0.2.x too, so its stored program still fits its model, and it runs there again. If 0.2.x replaced its saved session with one on the other program, that session is not found and the helper starts fresh once.

## Related pages

[Storage code](Source-Storage.md) · [Settings code](Source-Settings.md) · [Team profiles and settings](Team-Profiles-and-Settings.md) · [Configuration and settings](Configuration-and-Settings.md) · [Remote access](Remote-Access.md) · [Compact team](Compact-Team.md)
