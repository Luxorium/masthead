# server/settings/settings.ts and server/paths.ts

**Role:** `server/paths.ts` decides where Masthead keeps its files. `server/settings/settings.ts` builds the default settings and checks every settings object that comes from the settings file or from a page. It also migrates a 0.1.x settings file and keeps the built-in team profiles. The concepts are explained on [Team profiles and settings](Team-Profiles-and-Settings.md). This page goes through the code.

`server/config.ts` from 0.1.x no longer exists. Its parts now live in `server/paths.ts` (folders), `server/settings/settings.ts` (settings), `server/storage/atomic.ts` (`writeFileAtomic`), `server/transport/auth.ts` (the local secret) and `server/backends/claude/env.ts` (finding Claude Code, the agents' environment).

## server/paths.ts

### Constants

| Name | Value |
|---|---|
| `DEFAULT_PORT` | `7717` |
| `HOME` | `os.homedir()` |
| `CONFIG_DIR` | `appDirs(process.platform, process.env, HOME).config`, worked out once when the module loads |
| `DATA_DIR` | `appDirs(...).data` |
| `SETTINGS_FILE` | `<CONFIG_DIR>/settings.json` |
| `CONVERSATIONS_DIR` | `<DATA_DIR>/conversations` |
| `SECRET_FILE` | `<DATA_DIR>/secret`, the local server's secret (see [Security model](Security-Model.md)) |
| `LOG_FILE` | `<DATA_DIR>/masthead.log`, Masthead's own capped log (0.3.0, [logfile.ts](Source-Service.md#logfilets)) |

### `appDirs(platform, env, home)`

Returns `{ config, data }`. It is a pure function, so tests can try each platform. Rules, in order:

1. The platform default:
   - Linux and other systems: `~/.config/masthead` and `~/.local/share/masthead`, the same XDG folders 0.1.x used.
   - macOS (`darwin`): `~/Library/Application Support/Masthead` for both.
   - Windows (`win32`): `%APPDATA%\Masthead` for config and `%LOCALAPPDATA%\Masthead` for data. Without those variables it uses `<home>\AppData\Roaming` and `<home>\AppData\Local`. Windows path rules (`path.win32`) apply.
2. `XDG_CONFIG_HOME` / `XDG_DATA_HOME`, when set, replace the base folder on **every** platform (`<XDG_…>/masthead`).
3. `MASTHEAD_CONFIG_DIR` / `MASTHEAD_DATA_DIR`, when set, are used exactly as given and win over everything else.

The macOS and Windows locations are new in 0.2.0. No earlier install existed there, so nothing has to move.

`paths.ts` also exports `mastheadCommand(platform)` (`masthead.cmd` on Windows, else `masthead`) and the `AppDirs` type. See [server/paths.ts](Source-Paths.md) for the full page.

## server/settings/settings.ts

The module-level patterns used for validation:

- `MODEL_ID` = `/^[A-Za-z0-9._\-\[\]:]{1,80}$/`
- `PROFILE_ID` = `/^[a-z0-9][a-z0-9-]{0,30}$/`
- `BACKEND_ID` = `/^[a-z0-9][a-z0-9-]{0,30}$/`

### `claudeProfile()`

Returns a new copy of the built-in Claude team profile: id `claude` (`CLAUDE_PROFILE`), label "Claude", `builtIn: true`, and four tiers whose ids are the 0.1.x tier names:

| id | model | effort | max | lean | colour |
|---|---|---|---|---|---|
| `lead` | `claude-fable-5-2` | `xhigh` | 1 | false | amber |
| `opus` | `claude-opus-5-5` | `xhigh` | 3 | false | violet |
| `sonnet` | `claude-sonnet-5-5` | `high` | 4 | true | blue |
| `haiku` | `claude-haiku-5-5` | `medium` | 4 | true | teal |

Every tier has `backend: 'claude-code'` and a label from `modelLabel(model)` ("Opus 5.5" and so on).

### Limit constants

- `MESSAGE_RATE_LIMIT` = `200`: the default for `messageRateLimit` (messages between agents in one chat in a minute, checked by `server/core/guard.ts`).
- `MESSAGE_LOOP_LIMIT` = `100`: the default for `messageLoopLimit` (messages between the same two agents in 10 minutes).
- `MESSAGE_LIMIT_MAX` = `10_000`: the most either message limit may be set to.
- `BACKGROUND_WAIT_MINUTES` = `0`: the default for `backgroundWaitMinutes` (no limit).

The default message numbers come from real use of 0.2.1: at most 40 messages per pair in 10 minutes and 78 per chat in a minute, so the defaults are over twice that.

### `defaultSettings()`

The settings used when no file exists or it cannot be read: `version: 2`, `profiles: [claudeProfile()]`, `defaultProfile: 'claude'`, `permissionMode: 'inherit'`, `autoEffort: true`, `leanSubagents: true`, `leanOpus: false`, `collapseReports: false`, `maxRunMinutes: 0`, `keepAgentProcesses: false`, `agentMemoryLimitMb: 0`, `keepAwake: true`, `autoCompact: true`, `compactTokens: DEFAULT_COMPACT_TOKENS` (200,000, from `server/core/tidy.ts`; 0.3.0), `defaultCwd: HOME`, `messageRateLimit: 200`, `messageLoopLimit: 100`, `backgroundWaitMinutes: 0`, `parkWhileWaiting: true`. The function passes the result through `withCompat()`, which fills in `tiers`.

`MAX_AGENT_MEMORY_MB` = 1,048,576 (1 TB) and `MIN_AGENT_MEMORY_MB` = 256 bound `agentMemoryLimitMb` (0.3.0).

### `clampInt(v, lo, hi, fallback)` (internal)

A number is truncated and clamped to `lo..hi`. Anything else gives `fallback`.

### `absoluteFolder(p, paths = path)`

A type guard: `p` is a non-empty string of at most 4096 characters, and `paths.isAbsolute(p)` is true. It uses the platform's own path rules, so `C:\x` passes on Windows and `/x` passes elsewhere. Tests pass `path.win32` or `path.posix` as `paths`. Used for `defaultCwd`.

### `claude(s)` (internal)

The `claude` profile of `s`. Callers make sure it exists.

### `withCompat(s)` (internal)

Rebuilds the compatibility fields from the claude profile and returns `s`, which it changes in place:

- `tiers`: for each of `lead`, `opus`, `sonnet`, `haiku`, the tier's `{ model, effort, max }`;
- `leanSubagents`: `sonnet.lean && haiku.lean`;
- `leanOpus`: `opus.lean`.

Every function that returns settings ends with this call, so the compatibility view always matches the profile.

### `parseTier(raw, base, first)` (internal)

One tier from untrusted input, laid over a copy of `base`. The caller fixes the tier's id and position. Each field is taken only if it is valid:

- `model` must match `MODEL_ID`. If the label was the default one made from the old model, the label follows the new model.
- `label`: a non-empty string after trimming, cut to 40 characters.
- `backend`: each tier keeps its own, so the tiers of one profile may name different programs (a mixed team; the page offers this from 0.3.0). A string that matches `BACKEND_ID` is taken and clears any `unusable` mark. This checks the form only. Whether the backend exists is decided at run time ([Backend interface](Backend-Interface.md)). A string that does not match is still kept (cut to 80 characters), never swapped for `claude-code`, and the tier gets `unusable: '"<backend>" is not a valid agent program name.'`, so it cannot start.
- `effort`: one of `low`, `medium`, `high`, `xhigh`.
- `max`: `clampInt` to 0–12 (`MAX_PER_TIER`). This is **never** taken for the first tier.
- `lean`: a boolean.
- `colour`: one of `PALETTE`.

Input that is not an object returns `base` unchanged.

### `parseProfiles(raw, prev)` (internal)

The profile list from untrusted input. `prev` is the current list.

- An item is dropped if it is not an object, if its `id` does not match `PROFILE_ID`, or if its id was already seen.
- The `claude` profile always keeps its four tiers and their ids. Only their settings can change: `parseTier(tiersIn[i], base[i], i === 0)`. Here `base` is the previous claude profile, or `claudeProfile()` if there was none.
- Any other profile needs 1 to `MAX_TIERS` (5) tiers, or it is dropped. Tier `i` gets the id `<profile>:<i>` whatever the input says. A tier has no previous value when the profile is new or now has more tiers. Such a tier starts from: backend `claude-code`, no model, effort `medium`, max 1 for the first tier and 2 for the others, lean for every tier except the first, and colour `PALETTE[i % 8]`. An empty label becomes `modelLabel(model)`. A profile in which any tier ends up without a model is dropped.
- `label`: trimmed, at most 40 characters. If it is missing, the previous label is kept, or the id is used. `description`: whitespace collapsed, at most 200 characters, otherwise the previous one.
- `builtIn` is true for `claude` and for any profile that was built in before. Input cannot make a profile built-in.
- If `claude` is missing from the input, the previous one (or `claudeProfile()`) is put first.

### `applyCompat(d, r, trusted)` (internal)

Applies the 0.1.x shape (`tiers.<lead|opus|sonnet|haiku>` plus `leanSubagents` and `leanOpus`) to the claude profile of `d`. Every tier goes through `parseTier`, so the lead's `max` is never taken. With `trusted` (a whole settings object, whose view fields only repeat its own profile), the lead's `max` is removed before parsing. In that case the lean switches change only when they differ from what the profile already holds. Without `trusted`, any boolean given is applied. `leanSubagents` sets both `sonnet` and `haiku`.

### `sanitizeSettings(raw, base = defaultSettings())`

**The one place settings are validated.** It always returns valid settings. Anything missing, unknown or malformed keeps its value from `base`, so a partial patch changes only what it names. Steps:

1. Take a `structuredClone` of `base`. Set `version = 2`. Make sure a `claude` profile exists.
2. `applyCompat(d, base, true)`: if code changed `base.tiers` directly, that change wins over the profile.
3. If `raw` is not an object, return `withCompat(d)`.
4. If `raw.profiles` is an array, run `parseProfiles`, then `applyCompat(d, raw, true)`. A view field that differs from the new profile counts as a change. Otherwise run `applyCompat(d, raw, false)`. This branch is how a **0.1.x file** and a page that still sends `tiers` reach the claude profile.
5. `defaultProfile` is taken if it names an existing profile. If the current default no longer exists, it falls back to `claude`.
6. `permissionMode` must be one of `PERMISSION_CHOICES`. `autoEffort`, `collapseReports`, `keepAwake` and `autoCompact` must be booleans. A `keepAwake` or `autoCompact` that is still missing (a file or `base` made before the field existed) becomes `true`, so automatic tidying starts on for existing installs. See [Compact team](Compact-Team.md). `leanNoticeDone` (0.3.0, optional) is taken only when it is `true`, so once the person has answered the connected-services notice no patch can make it show again; a missing field means not answered yet. `maxRunMinutes` is clamped to 0–1440. `keepAgentProcesses` must be a boolean; one still missing becomes `false`. `agentMemoryLimitMb` is a whole number (`clampInt`, so fractions are cut) clamped to 0–`MAX_AGENT_MEMORY_MB`, and then 1–255 is raised to `MIN_AGENT_MEMORY_MB` (`memoryLimit()`: an agent program alone needs about that); a non-number keeps the base value, and a base without one gives 0. `compactTokens` is `clampInt` to `MIN_COMPACT_TOKENS`..`MAX_COMPACT_TOKENS` (20,000–2,000,000, from `server/core/tidy.ts`); a missing or malformed one keeps `base`'s, or becomes `DEFAULT_COMPACT_TOKENS` (200,000) when `base` has none. All three were added in 0.3.0 within format 2, so a 0.2.x file loads with keeping off, no memory limit and the default `compactTokens`, and needs no migration (`test/settings.test.ts` for the first two, `test/tidy.test.ts` for `compactTokens`). `defaultCwd` must pass `absoluteFolder`.

7. The 0.3.0 fields. `messageRateLimit` and `messageLoopLimit` are clamped to 0–10,000, and `backgroundWaitMinutes` to 0–1440. `parkWhileWaiting` must be a boolean. A field that is missing or malformed keeps its value from `base`; one that `base` lacks too (a `base` made before the fields existed) gets its default. Loading a file uses the defaults as `base`, so a 0.2.x file gets `200`, `100`, `0` and `true`. A page patch keeps the current value. On the Settings page the four sit under Advanced ("Show team controls").
8. Return `withCompat(d)`.

### `SETTINGS_FORMAT`

`2`, the settings format this Masthead writes.

### `v2CopyOf(file)`

The name of the sibling copy written on every save: `settings.json` becomes `settings.v2.json` (any other name gets `.v2` appended). Masthead 0.1.x never touches that file, so going back to 0.1.x (which rewrites `settings.json` without the teams) and returning does not lose the teams.

### `settingsProblem(file = SETTINGS_FILE)`

Why `file` is not being saved, or `undefined`. The reason comes from a module-level `readOnly` map that `loadSettings` fills when the file is from a newer Masthead. `App` shows it to the person as a `settings` problem.

### `readJson(file)` and `V1_FIELDS` (internal)

`readJson` returns the parsed object, or `null` when the file cannot be read, is not JSON, or holds an array or a non-object. `V1_FIELDS` lists what 0.1.x could change in its file: `tiers`, `leanSubagents`, `leanOpus`, `permissionMode`, `autoEffort`, `collapseReports`, `maxRunMinutes`, `defaultCwd`.

### `loadSettings(file = SETTINGS_FILE)`

1. Clears any `readOnly` note for `file`. No file: `defaultSettings()`.
2. A file `readJson` cannot use is first copied to `<file>.unreadable-<Date.now()>` (a failed copy is ignored), then `defaultSettings()` is returned.
3. A `version` above `SETTINGS_FORMAT` (a newer Masthead): the file is marked read-only with "These settings are from a newer Masthead (format N). This version will not change them; it runs on its defaults until you update." and `defaultSettings()` is returned. `saveSettings` then never writes it.
4. No `version` (a 0.1.x file): the file is copied to `<file>.v1.bak` once only (never if that backup exists; a failed copy is ignored). If a v2 copy (`v2CopyOf(file)`) with `version: 2` exists, the person went back to 0.1.x and returned: the result is `sanitizeSettings(older, sanitizeSettings(copy))`, where `older` holds only the `V1_FIELDS` found in the file. So the teams and 0.2.0-only fields come from the copy.
5. Otherwise `sanitizeSettings(raw)` over the defaults, so the migration happens in memory. The file is written in the new format at the next save.

### `saveSettings(s, file = SETTINGS_FILE)`

Does nothing for a file marked read-only (from a newer Masthead). Otherwise writes `JSON.stringify(s, null, 2)` plus a newline with `writeFileAtomic` (see [Storage](Source-Storage.md#atomicts)) to `file` and to `v2CopyOf(file)`. Each file gets mode `0600`, and its folder is created with mode `0700`.

### `chatsUsing(id, convProfiles)`

How many of the given conversation profile ids are `id`. A missing id counts as `claude`. `App` uses it before deleting a team.

### `freshProfileIds(rawProfiles, current, heldByChats)`

Used by `App` on every settings update that carries `profiles`. A raw profile whose `id` is not in the current settings but is still held by a chat (a deleted team, so a new team would reuse its id) gets the first free `<id>-<n>`, starting at 2. Free means not taken by a current profile, a held id or another raw profile. Every other profile is returned unchanged. Tested in `test/settings.test.ts` and `test/protocol-v2.test.ts`.

### `deleteProfile(s, id)`

The settings without profile `id`, validated through `sanitizeSettings({ profiles: ... }, s)`. Returns `s` unchanged for `claude` (it cannot be deleted) or an unknown id. `App` refuses first while chats use the team ("N chats use this team.", with `inUse`), unless the page sends the request again with `force: true`; when `deleteProfile` returns `s` unchanged, `App` answers "This team cannot be deleted."

### `tierLimit(s, tier)`

The scheduler's limit for a tier id. The `Scheduler` in `App` is built with `(tier) => tierLimit(this.currentSettings, tier)`. It returns `Infinity` for the first tier of any profile (each conversation always has its lead) and the tier's `max` for any other tier. For an id no profile has any more (the profile was deleted or shrank), conversations still on it run on their own copy of the team: an id ending in `:0` is a lead and gives `Infinity`; otherwise it gives the `max` recorded by `rememberTeam`, or `0` when none was recorded. A 0 means agents of that tier cannot start ([Scheduler](Source-Core-Scheduler.md)).

### `rememberTeam(tiers)`

Records each tier of a conversation's copy of its team (`ConversationMeta.team`) by id in the module-level `teamCopies` map, for `tierLimit` once the profile itself is gone. `Conversation` calls it when a conversation is created and when one is restored.

### `withBuiltInProfiles(s, generated)`

Adds generated built-in profiles that `s` does not hold yet. Today the only one is the Codex team that `codexProfile()` in `server/backends/registry.ts` builds from the installed Codex's model list. It returns `s` itself (the same object) when there is nothing to add. Otherwise it validates the result through `sanitizeSettings({ profiles: [...s.profiles, ...extra] }, s)` and marks the new profiles `builtIn`. A stored copy always wins, even one the person edited. `App.backendsDetected()` calls this function after backend detection and saves only if the object changed.

### `resetProfile(s, id, generated = [])`

Puts built-in profile `id` back to its defaults: `claude` from `claudeProfile()`, any other id from `generated`. It returns `s` unchanged when the profile is unknown or not built in, or when no fresh copy exists (for example, Codex is no longer detected). The fresh copy goes through `sanitizeSettings` with a base that lacks the old profile, so none of the old tier values carry over. `App` calls this function for the page's `{t:'reset_profile', id}` message, which `App` refuses with "Only a built-in team can be reset." for other profiles.

## Callers

- `server/app/app.ts`: `loadSettings` in the constructor (unless settings were passed in), `sanitizeSettings(msg.settings, currentSettings)` for `{t:'settings'}`, `saveSettings` in `updateSettings()`, `tierLimit` for the scheduler, `withBuiltInProfiles` in `backendsDetected()`, `chatsUsing` and `deleteProfile` for `delete_profile`, `resetProfile` for `reset_profile`, and `settingsProblem` for the problems list.
- `server/core/conversation.ts`: `rememberTeam` on create and restore.
- Tests: `test/settings.test.ts`.

Not verified by running: this page was written from the code. The tests were not run for it. The 0.3.0 fields (`keepAgentProcesses`, `agentMemoryLimitMb`, `LOG_FILE`) were added on branch `work/agent-scopes` for 0.3.0-beta.1 (2026-11-28), read from the code; `test/settings.test.ts` passed then (20 tests).

## Related pages

[Team profiles and settings](Team-Profiles-and-Settings.md) · [Configuration and settings](Configuration-and-Settings.md) · [Storage](Source-Storage.md) · [Storage on disk](Storage-on-Disk.md) · [shared/protocol.ts](Source-Shared-Protocol.md) · [Compact team](Compact-Team.md)
