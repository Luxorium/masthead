# Configuration and settings

There are two ways to configure Masthead:

- **Settings**: the person changes these in the page's settings and team panels. They are saved to `settings.json`.
- **Environment variables**: read when the program starts.

Command-line options (`--port`, `--no-browser` and the rest) belong to the launcher. They are documented on [Command-line launcher](Command-Line-Launcher.md) and [Building, testing and installing](Building-Testing-Installing.md).

Settings types: `Settings` in `shared/protocol.ts`. Validation and defaults: `server/settings/settings.ts`. Folders: `server/paths.ts`.

## Where the settings file is

`settings.json` in the config folder (`SETTINGS_FILE`):

| Platform | Default path |
|---|---|
| Linux and others | `~/.config/masthead/settings.json` (or `$XDG_CONFIG_HOME/masthead/settings.json`) |
| macOS | `~/Library/Application Support/Masthead/settings.json` |
| Windows | `%APPDATA%\Masthead\settings.json` |

`MASTHEAD_CONFIG_DIR` overrides the folder on every platform. The file is format version 2, and every save also writes a copy, `settings.v2.json` (`v2CopyOf()`). What `loadSettings()` in `server/settings/settings.ts` does with the file it finds:

- A 0.1.x file (no `version`) is backed up to `settings.json.v1.bak` once and migrated in memory. If `settings.v2.json` exists, the person went back to 0.1.x and returned: the copy's teams and 0.2.0-only fields are kept, and only the fields 0.1.x could change come from the file. See [Team profiles and settings](Team-Profiles-and-Settings.md#migration-from-01x).
- A file that cannot be read or parsed is first copied to `settings.json.unreadable-<time>`; then the defaults apply, and the file is overwritten at the next change.
- A file from a newer Masthead (a `version` above 2) is never written: Masthead runs on the defaults in memory and says why.

## Every setting

| Field | Type / range | Default | Meaning |
|---|---|---|---|
| `profiles` | list of team profiles | the built-in `claude` profile (plus `codex` once Codex is detected) | The teams: each tier's backend, model, effort ceiling, `max`, lean switch, label and colour. The source of truth for tiers. See [Team profiles and settings](Team-Profiles-and-Settings.md). |
| `defaultProfile` | an existing profile id | `claude` | The team a new conversation uses unless the person picks another. |
| `tiers.<lead\|opus\|sonnet\|haiku>` | `{model, effort, max}` | from the `claude` profile | Compatibility view of the `claude` profile. Changing it changes the profile. |
| `permissionMode` | `inherit` / `default` / `acceptEdits` / `auto` / `bypassPermissions` | `inherit` | Permission mode for every agent. `inherit` leaves it to the person's own CLI settings. Claude Code receives it as its permission mode (`bypassPermissions` also sets `allowDangerouslySkipPermissions`). Codex maps it to an approval policy and sandbox (`permissions()` in `server/backends/codex/index.ts`). A change reaches running agents at once and allows open approval cards the new mode would not have asked for. See [Permissions and questions](Permissions-and-Questions.md). |
| `autoEffort` | boolean | `true` | Agents start at low effort and raise it with tools when the work needs it: the lead by itself, the others with approval. Off: every agent runs at its tier's effort. See [Thinking effort](Thinking-Effort.md). |
| `leanSubagents` | boolean | `true` | Compatibility view: the `claude` profile's Sonnet and Haiku tiers skip the person's own MCP servers. |
| `leanOpus` | boolean | `false` | Compatibility view: whether the Opus tier skips them too (off in the built-in profile since 0.2.1). |
| `collapseReports` | boolean | `false` | Reports from agents are shown folded shut in a transcript until the person opens them. Display only. |
| `keepAwake` | boolean | `true` | Keep the computer from sleeping while any conversation has agents working (`App.keepAwake()`). Applies at once. |
| `autoCompact` | boolean | `true` | "Tidy the team automatically". When the team has 10 or more finished helpers, or the lead's memory is full (70 % of its window or `compactTokens`) while it is between turns, Masthead asks the lead who to keep, archives the other finished helpers and compacts the memory of everyone who stays, then tells the person in the lead's chat. Checked at the lead's turn ends, when reports reach the lead, when helpers end and every 2 minutes while the team works. Since 0.3.0 it also lets a helper whose memory is full compact between two pieces of work, and gives the lead's program a memory window (see `compactTokens`). Off: none of that; the lead may suggest `/compact` once, and `/compact` shows a card the person confirms. Read at run time, so a change applies at the next check; the lead's program window follows when its process is next relaunched between turns. A conversation can be switched off on its own with the per-chat switch (below). See [Compact team](Compact-Team.md). |
| `compactTokens` | integer 20,000–2,000,000 | `200000` | New in 0.3.0. "Tidy an assistant's memory when it reaches" (the page offers 100k, 150k, 200k, 300k and 500k tokens). An agent's memory counts as full at this many tokens or at 70 % of its window, whichever comes first: the lead's sets off tidying the team (between turns), a helper's makes it compact its own memory between two pieces of work. While automatic tidying is off, the threshold still drives the lead's suggestion to run `/compact`. A Claude Code lead is launched with a window of `compactTokens / 0.7` (285,714 for the default), so it compacts by itself during a long turn ([Compact team](Compact-Team.md#the-leads-program-window)). Optional in the type: a file without it (0.2.x) gets the default when it is loaded; the settings format stays 2. A change reaches the lead's program when it is relaunched (same session) at its next message between turns; the thresholds read it at once. |
| `maxRunMinutes` | integer 0–1440 | `0` (no limit) | The longest a sub-agent may stay live on one piece of work. |
| `messageRateLimit` | integer 0–10,000 | `200` | Most messages between agents in one chat within one minute. Past it, messages are held back until the minute rolls on, and the person sees a card in the chat with Allow more. Allow more doubles the limit that tripped, for that chat only, up to 64 times the setting. `0` is off. |
| `messageLoopLimit` | integer 0–10,000 | `100` | Most messages between the same two agents, either way, within 10 minutes. Past it, that pair is stopped until the person presses Allow more on the card; a loop does not end by itself. Allow more doubles the limit that tripped, for that chat only, up to 64 times the setting. `0` is off. |
| `backgroundWaitMinutes` | integer 0–1440 | `0` (no limit) | The longest a helper may wait on its own background command before Masthead ends it. |
| `parkWhileWaiting` | boolean | `true` | A helper that is waiting with nothing to do (for example, for its own helpers) gives its working place to another agent until it needs it again. Off: it keeps its place. On can mean up to twice as many agent programs open at once. |
| `keepAgentProcesses` | boolean | `false` | 0.3.0, Linux with Masthead as a systemd user service only (the page shows it only when the server's state has `agentGroups: true`). "Keep agents’ programs running when Masthead restarts": what an agent left running (a browser it launched, a dev server, a `nohup` job) is kept through a restart or update, for that agent, until it ends, its chat is deleted, it is archived, Stop all is pressed, or 6 hours pass without it being woken. Off: a restart stops them, as before. Agent programs themselves never survive a restart. Applies to scopes made after the change; turning it off stops what is kept at once. See [scopes.ts](Source-Service.md#lifetimes). |
| `agentMemoryLimitMb` | integer 0 or 256–1,048,576 (1–255 become 256) | `0` (off) | 0.3.0, same condition. "Memory limit per agent": `MemoryMax` with no swap on each agent's scope; past it the system stops that agent's programs and the agent fails with "Stopped because it ran out of memory: …". The page offers Off, 1, 2, 4, 8 and 16 GB (and keeps another stored value as an extra choice). Applies at once to running agents and to every later start. Not applied to Codex, whose one program serves every Codex agent. |
| `leanNoticeDone` | `true`, or missing | missing | 0.3.0: the person answered the one-time notice about teams whose second level leaves out connected services (on the page "Leave out connected services", called "Keep light" before 0.3.0). Only `true` is accepted, and it stays true. Missing: the page shows the notice while such a team exists ([LeanNotice](Source-Web-Components.md#leannoticesvelte)). |
| `defaultCwd` | absolute path for this system | the home folder | The folder a new conversation starts in. It is updated automatically when a conversation is started in a different folder. |
| `version` | `2` | `2` | Settings format. Not changeable. |

**Per-chat switch.** The team panel has a box "Tidy this chat’s team automatically" (`web/src/lib/TeamPanel.svelte`, shown to the local browser and `full` devices). Unticking it sends `{t:'auto_compact', convId, on: false}`, which stores `autoCompact: false` in that conversation's meta (`Conversation.setAutoCompact()`); ticking it again removes the field, so the conversation follows the setting. The box is greyed out while the setting is off: a single conversation cannot switch automatic tidying on when the setting is off. Automatic tidying runs only when both the setting and the conversation allow it (`Conversation.autoCompactOn()`).

An **MCP server** (Model Context Protocol) is an add-on that gives an agent extra tools. Masthead provides its own one, `masthead`, which holds the team tools. A "lean" agent gets only that one.

The page sends changes as `{t:'settings', settings: <patch>}`. The server merges the patch over the current settings with `sanitizeSettings()`, the one place settings are checked: a malformed field keeps its current value. A built-in profile is reset with `{t:'reset_profile', id}`. The full validation table and the list of when each change takes effect are on [Team profiles and settings](Team-Profiles-and-Settings.md#validation-in-one-place).

## Environment variables

### Folders (`server/paths.ts`)

| Variable | Effect |
|---|---|
| `MASTHEAD_CONFIG_DIR` | The config folder (settings), used exactly as given. Wins over everything else. |
| `MASTHEAD_DATA_DIR` | The data folder (conversations, the secret, remote access), used exactly as given. Wins over everything else. |
| `XDG_CONFIG_HOME` | When set, the config folder is `$XDG_CONFIG_HOME/masthead`, on every platform. |
| `XDG_DATA_HOME` | When set, the data folder is `$XDG_DATA_HOME/masthead`, on every platform. |
| `APPDATA`, `LOCALAPPDATA` | Windows only: the base of the config and data folders. |

`masthead stop` reads the local secret from the data folder, so the data-folder variables must match the ones the server was started with. Main prints: "There is no local secret (…) for this data folder, so the Masthead on port N cannot be stopped from here. Use the data folder it was started with (MASTHEAD_DATA_DIR or XDG_DATA_HOME)."

### Server (`server/main.ts`)

| Variable | Effect |
|---|---|
| `MASTHEAD_PORT` | The port when no `--port` is given (parsed in `server/cli.ts`); the default is 7717. See [Command-line launcher](Command-Line-Launcher.md). |
| `MASTHEAD_DEV` | `1` adds the Vite development page (`http://localhost:<port>` and `http://127.0.0.1:<port>`) to the accepted origins (`extraOrigins`), and prints its sign-in address. See [Security model](Security-Model.md). |
| `MASTHEAD_DEV_WEB_PORT` | The port of that Vite page; the default is 7718. An invalid value stops the server with "Invalid MASTHEAD_DEV_WEB_PORT…". |

### Backends (documented on their own pages)

| Variable | Page |
|---|---|
| `MASTHEAD_CLAUDE`: path to the `claude` program, tried before `PATH` | [Claude backend](Source-Backend-Claude.md) |
| `MASTHEAD_CODEX`: path to the `codex` program, tried before `PATH` | [Codex backend](Source-Backend-Codex.md) |
| `MASTHEAD_BACKEND=fake` with `MASTHEAD_ALLOW_FAKE=1` (and `MASTHEAD_FAKE_STEP_MS`): the scripted test backend, for tests only; it also switches Tailscale off | [Fake backend](Source-Backend-Fake.md) |
| `MASTHEAD_TAILSCALE=off`: this instance never runs `tailscale` and shows it as not installed; for test servers | [Tailscale](Source-Remote-Tailscale.md) |

`PATH` is searched for both CLIs. The environment the agents themselves receive is described on [Claude backend](Source-Backend-Claude.md).

### Agents' scopes (`server/service/scopes.ts`)

| Variable | Effect |
|---|---|
| `MASTHEAD_AGENT_SCOPES=off` | 0.3.0, Linux: agents' programs are not put in systemd scopes of their own even when Masthead runs as a systemd user service; they run inside the service as before, and the two settings above are hidden. Read once at start. For the installed service it has to be in the service's environment (for example a drop-in made with `systemctl --user edit masthead.service` holding `[Service]` and `Environment=MASTHEAD_AGENT_SCOPES=off`, then a restart of the service); `masthead doctor` notices it there or in the shell it runs in. Not tried by running. See [scopes.ts](Source-Service.md#when-scopes-are-used). |

`INVOCATION_ID` and `SYSTEMD_EXEC_PID`, which systemd sets for a service, are how Masthead tells that it runs as one (with `/proc/self/cgroup`); they are not settings. Agent programs never get them.

Not verified by running: this page was written from the code. The two 0.3.0 settings and `MASTHEAD_AGENT_SCOPES` were added on branch `work/agent-scopes` for 0.3.0-beta.1 (2026-11-28), also from the code; the settings' effects (keeping through a restart, a 1 GB limit) were run with `test/scopes.live.ts`, the escape hatch was not.

## Related pages

[Team profiles and settings](Team-Profiles-and-Settings.md) · [Settings code](Source-Settings.md) · [Storage on disk](Storage-on-Disk.md) · [Command-line launcher](Command-Line-Launcher.md) · [Building, testing and installing](Building-Testing-Installing.md) · [Compact team](Compact-Team.md)
