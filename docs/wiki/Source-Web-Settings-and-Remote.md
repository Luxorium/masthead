# Settings and remote access in the page

The settings view and its parts in Masthead 0.2.0: `web/src/lib/SettingsView.svelte`, `web/src/lib/settings/` (teams and agent programs) and `web/src/lib/remote/` (remote access and device sign-in). What the settings mean is on [Team profiles and settings](Team-Profiles-and-Settings.md) and [Configuration and settings](Configuration-and-Settings.md); remote access as a whole on [Remote access](Remote-Access.md).

## SettingsView.svelte

Settings as a view in place of the chat; it replaced the 0.1.x popup. Opened by the ⚙ button ([SettingsMenu](Source-Web-Components.md#settingsmenusvelte)). It is a `role="dialog"` with `aria-modal="false"`. On mount it focuses its first field or button; Escape or × goes back to the chat and focus returns to ⚙.

Sections, in order:

1. **This device** (only on a remote device): that the browser stays signed in, what its role allows if it is not `full`, and **Forget this device** with one sentence on when to use it ([Signing in](Source-Web-Front-End.md#remote-devices)).
2. **General:** "When to ask you" (the permission mode, each choice in words from `askWords(mode, askPrograms(profiles, backends))`, so `inherit` reads "As set in Claude Code", "As set in Codex" or "As set in each program" after the programs the teams use; "Never ask (risky)" adds a warning line), "Longest a helper may work" (no limit, 15, 30, 60, 120 or 240 minutes, plus the current value if it is something else), "Show helper reports as one line", "Tidy the team automatically" with its help line (`autoCompact`, on by default; shown only if the server's settings have it; off means the person is asked first with a card, see [Compact team](Compact-Team.md)), "Tidy an assistant’s memory when it reaches" (`compactTokens`: 100k, 150k, 200k (the default), 300k or 500k tokens, plus the current value if it is something else; also applies to the suggestion for `/compact` when automatic tidying is off; shown only if the server's settings have it), "Keep this computer awake while helpers are working" (only if the server's settings have `keepAwake`), then, only when the server's state says `agentGroups` (0.3.0: Linux with Masthead as a systemd user service) and its settings have the fields, "Keep agents’ programs running when Masthead restarts" (`keepAgentProcesses`) and "Memory limit per agent" (`agentMemoryLimitMb`: Off, 1, 2, 4, 8 or 16 GB, plus the current value if it is something else, each with a help line), "Show team controls" (Advanced, kept in this browser by `ui`, not on the server), and in Advanced "Let them decide how long to think".
3. **Teams** (`ProfilesSection`).
4. **Agents on this computer** (`BackendsSection`).
5. **Remote access** (`RemoteSection`), only when `store.remote` is set, which is only on this computer's own page.
6. **Appearance:** "Same as this device", Light or Dark (`ui.setTheme`, kept in this browser).
7. **Keyboard shortcuts:** one button, "Show keyboard shortcuts", which sets `find.shortcutsOpen` and opens the shortcut list ([ShortcutsDialog](Source-Web-Components.md#shortcutsdialogsvelte)). It is here because phones have no ? key; the "Use single-key shortcuts" switch is inside that list, kept per device as `masthead.singleKeys`. Outside the disabled fieldsets, so it works on every device.
8. **About:** the Masthead version and the Claude Code version and path, or why it was not found.

The server settings (the General choices except "Show team controls", Teams, Agents, Remote access) sit in `<fieldset>`s disabled when `store.mayAct` is false, so a device with a lesser role sees them but cannot change them. "Show team controls" and Appearance are kept in this browser only, so they work on every device. On a device, This device also shows "To do more, change what this device may do on the computer, in Settings → Remote access." Every server setting goes through `store.updateSettings()`, which sends only what changed.

## Teams and agent programs (`settings/`)

### `settings/types.ts`

What the server sends about the agent programs it found. `BackendModel` (`id`, `label`, `efforts`, optional `contextWindow`, `default`, `description`) and `BackendEntry` (`id`, `label`, `available`, `path`, `version`, `signedIn`, optional `minVersion`, `error`, `warning`, `models`). `readBackends(raw)` reads `store.backends` defensively: entries (and models) without a string `id` are left out, a missing label falls back to the id, `available` is true only when it is exactly `true`, and wrong-typed fields become `null` or are dropped. A non-array gives `[]`.

### `settings/logic.ts`

Plain logic, no Svelte, tested on its own:

- `EFFORT_ORDER`: `low`, `medium`, `high`, `xhigh`. There is no `max`.
- `backendOf`, `modelOf`: lookups.
- `usable(profile, backends)`: a team can start when its **main assistant's** program is reported available (0.3.0; before, every program its levels use). A helper level on a program that is not ready stops only that level. Programs with no report count as not ready. `usableProfiles()` filters a list.
- `mixed(profile)`: whether the team's levels run on more than one program.
- `programsUsed(profiles)`: every program the teams' levels run on, each once, in the order they first appear. `askPrograms(profiles, backends)`: those programs by name (`programName()`), the test program `fake` left out, for the `inherit` wording of "When to ask you" (`askWords()` in [text.ts](Source-Web-Text.md)).
- `levelNote(profile, i, backends)`: for a helper level (`i > 0`) whose program is known and not available, "<Program> is not ready on this computer, so helpers on this level cannot start. The rest of the team works."; else undefined.
- `problems(profile, all, backends)`: every problem in plain words, in the order a person would fix them: no name, a name another team has (case-insensitive), no levels, more than `MAX_TIERS` (5), a level without a model, a model the program no longer offers, a thinking time the model does not offer, helpers outside 0–`MAX_PER_TIER` (12), a helper level at 0 with levels after it (they would never start), and a main assistant's program that reported itself not ready ("<Program> is not ready on this computer, so this team cannot start yet."). Since 0.3.0 there is no one-program rule ("Every level of a team uses the same agent program for now." is gone), and a helper level on a program that is not ready can be saved (its `levelNote()` says so). Models are judged only against a program that is available and reported its list; a program with no report at all gives no problem here (but `usable()` is false when it is the main assistant's).
- `fitEffort(model, want)`: the longest thinking time the model offers that is not above `want`; `want` itself when the model lists none, and the model's first when all it offers are above `want`.
- `freeColour(profile)`: the first palette colour the team does not use.
- `addLevel(profile, backends)`: a new last level (none past `MAX_TIERS`) on the program of the level above, with the next model in the program's list after the level above, thinking time fitted to medium, 2 helpers, a free colour. Connected services as in the built-in teams (since 0.3.0): a new second level uses them (`lean: false`), a third level or deeper leaves them out (`lean: true`); before 0.3.0 every new helper level was lean. On an empty team it makes the main assistant: one at a time, not lean, on the first available program (else `claude-code`).
- `removeLevel(profile, i)`: never the first level.
- `newProfileId(label, all, taken?)`: a slug of at most 32 characters, with `-2`, `-3` … until free of every team id and every id in `taken` (the `profileId`s chats still name), so a removed team's id never comes back and its chats never join a new team.
- `copyOf(profile, all, taken?)` (ProfilesSection passes the chats' `profileId`s): "<name> (copy)" (numbered if taken), not built in, with new ids for the team and its levels.
- `withProgram(profile, i, id, backends, all)`: the team with level `i` moved to program `id`, its model the one at its place in that program's list (or the last); a name the person gave the level stays (through `withModel()`). With `all`, every level not already on `id` moves the same way (one program for the whole team) and levels already on it keep their model.
- `withModel(tier, model, previous)`: sets the model; the label follows the model unless the person renamed the level, and the thinking time is fitted.

### `settings/lean.ts`

The one-time notice about saved teams whose second level leaves out connected services (`lean` on level 2, the default before 0.2.1 that saved teams kept). Plain logic, tested on its own (`web/test/lean-notice.test.ts`); shown by [LeanNotice.svelte](Source-Web-Components.md#leannoticesvelte).

- `leanNoticeTeams(settings)`: the teams with more than one level whose second level is `lean`; `[]` without settings or once `leanNoticeDone` is true.
- `answerLeanNotice(settings, allow)`: applied to a copy for `store.updateSettings()`. `allow` is the ids of the teams the notice named, as shown ("Keep as it is" passes none); only their second level gets `lean: false`, never a team that became lean after the notice was shown, nor a deeper level. Either way `leanNoticeDone = true`, so it is not shown again ([Team profiles and settings](Team-Profiles-and-Settings.md#validation-in-one-place)).

### `settings/text.ts`

`ST`, an alias for `T.teams` in `text.ts` ([Text and words](Source-Web-Text.md)). The strings used to live here.

### `BackendsSection.svelte`

"Agents on this computer": each program the server looked for, with Ready, Not ready or Not found, its version and number of models. The version shows when known; the model count only for a ready program. A program that is not ready gets one next step: install it (no path), sign in to it (`signedIn` false), update it (when its error mentions an old version and the server gave `minVersion`), or the server's error. A `warning` shows as a note. With no programs at all: "No agent program was found on this computer yet." "Check again" sends `check_backends` through `store.request()` and shows "Checking…" until the `backends` reply comes (`store.listen`).

### `ProfilesSection.svelte`

"Teams": each team with its levels as coloured dots and "Main assistant: <model>" / "Level N helper: <model>", a "Built in" tag, its description if it has one, a level's `unusable` note if the server set one, and a warning if its main assistant's program is not ready ("Needs <Program>, which is not ready on this computer."). A team that can start gets one line per helper level whose program is known and not ready instead: "Level N needs <Program>, which is not ready on this computer; the rest of the team works." In a mixed team each level's line names its program too: "Level 2 helper: <model> (Codex)" (`ST.level.titleOn`). The actions below are shown only in Advanced (`ui.advanced`, 0.2.1); in Simple the section shows the teams and "Team for new chats", with one line above the list: "To change, copy or remove a team, turn on “Show team controls” above." Actions per team: Edit (opens `TeamEditor` in place), "Make a copy" (adds the copy and opens it), and "Reset to the built-in team" for a built-in team (sends `reset_profile`) or "Remove team" for the person's own. Remove asks with a `confirm()` and sends `delete_profile`. The server refuses to delete a team that chats use and says how many (`inUse` on the error); the section listens for that error and asks a second `confirm()` naming the count. Yes sends `delete_profile` with `force: true` (those chats keep working with their stored levels); no shows "Kept “<team>”: N chats use it."

"Team for new chats" (a select, when there is more than one team) sets `defaultProfile`; teams that cannot start are disabled in it.

**The Codex proposal.** When the built-in `codex` team exists and can start, and it is not already the default, a box says a team for Codex is ready, with "Use it for new chats" and, in Advanced only, "Change it first". Using or saving it hides the box. That choice is component state, so the box shows again after the settings view is reopened, until Codex is the default.

### `TeamEditor.svelte`

Edits one team on a copy; nothing is sent until Save. The form is `novalidate`, so an out-of-range helper count reaches `problems()` and is refused in plain words instead of by the browser. Props: `profile`, `all`, `backends`, `autoEffort` (default true; ProfilesSection passes the setting), `onsave`, `oncancel`. While mounted it counts itself in `ui.teamEditors`, so the connected-services notice waits ([LeanNotice](Source-Web-Components.md#leannoticesvelte)): Save replaces the whole team with the editor's copy and would undo an answer given meanwhile.

- Team name (at most 40 characters).
- Per level: "Runs on", the program (the list holds programs that reported models or that the team already uses), the model (from the program's real list; a model no longer offered stays shown as the current value), "Longest thinking time" ("Thinking time" when automatic thinking is off; only those the model offers), "Name", "How many can work at once" (not for the first level: "There is always one main assistant."), colour (the eight palette slots), and "Leave out connected services" with the hint "Agents on this level cannot use the services and tools you connected (such as a mail account), so they start faster and use less." Before 0.3.0 these read "Agent program", "Thinking time up to", "Name shown", "Helpers at a time" and "Keep light".
- **Programs** (0.3.0). By default only the main assistant's level has "Runs on", and changing it moves the whole team (`withProgram(…, all = true)`). Under it, the checkbox "Choose a program for each level" is offered when more than one program is available or the team already mixes (`offerPerLevel`), and once offered it stays until the editor closes, so unticking it (or a level's change that ends the mix) never removes the control that has focus and it can be ticked again; it starts ticked for a team that mixes. Ticked, every level has its own "Runs on", and a change moves only that level. Unticking moves every level to the main assistant's program; Cancel still undoes it. When the main assistant's program differs from the saved one, a hint says "Chats already started keep the program they run on; new chats use the new one.", and that level's "Runs on" points to it with `aria-describedby`. A new level takes the program of the level above (`addLevel()`).
- A level's `unusable` note, when the server set one, and its `levelNote()` when its program is not ready.
- Move up and Move down (never above the first level), "Remove this level", and "Add a helper level" up to five levels (`MAX_TIERS`).
- Save checks `problems()`. If any, they show as a list (`role="alert"`, only after the first Save) and nothing is saved. Cancel closes without sending.

Field ids carry a random suffix so two editors cannot clash.

### `ProfileChip.svelte`

The team picker under the message box on the new-chat screen, mounted by the composer when more than one team can start now, or when the only one that can start is not the default. Props: `value` and `onchange`. If `value` names a team that cannot start now, the chip shows the first one that can and calls `onchange` with it, so the new chat starts with the team the chip names. The button reads "Uses <team>" and opens a menu (`role="menu"`, items `menuitemradio`) of the teams that can start, each with its level colours. Focus goes to the checked item; ↑ ↓ move, Escape closes and returns focus to the button, Tab closes.

## Remote access (`remote/`)

### `remote/types.ts`

The shapes the server sends about remote access, copied because the page cannot import server code: `RemoteRole`, `RemoteDevice`, `RemoteRequest`, `RemoteState` (`enabled`, `port`, `available`, `url`, `serve`, `problem`, `command`, `target`, `warning`, `allowOtherTailnets`, `allowTagged`, `devices`, `requests`) and `AuditEntry`. `spacedCode("482913")` gives "482 913", easier to compare by eye.

### `remote/text.ts`

`RT`, an alias for `T.remote` in `text.ts`.

### `RemoteSection.svelte`

The Remote access part of the settings, on the computer's own page only.

- "Allow my other devices to connect" sends `remote_settings` with `enabled`; the status line says "Turning on…" until the state changes or an error comes. Without Tailscale it says so and the switch is disabled.
- When on: the address to open on the other device, with Copy. If copying fails, the text is shown in the toast instead.
- The server's `problem`, the command to run once in a terminal (with Copy), and any `warning`, as sent.
- Port (locked while on), "Allow devices shared from other Tailscale networks", "Allow devices without a user (tagged devices)".
- Allowed devices: name, system, user, address, last use and expiry, a role select (`device_role`; the roles listed Read only, "Answer approvals and stop work", Everything) and Remove (`device_revoke`).
- "Show recent activity" asks for `remote_audit` and lists the newest 50 entries in plain words (`RT.event`).

### `DeviceRequestCard.svelte`

A device asking to be let in, shown above the message box on the computer's own page. Prop `request`. It shows the device, its system, user and address, the code to compare, and "What it may do" as a `<fieldset>` of radio buttons (0.2.1; before, a select that started at Everything): Read only, "Answer approvals and stop work" and Everything, each with one plain line under it (`RT.request.roleHelp`, tied by `aria-describedby`). Read only, the most limited, is chosen until the person picks more. The warning ("Everything lets this device do anything you can do here, including running commands. Choose it only for your own device.") shows only while Everything is chosen. Deny and Allow send `device_decision`; Allow names the role: "Allow, read only", "Allow approvals and stop" or "Allow everything". On touch screens each choice is 44 px tall. It takes focus by the same rule as an approval card ([PermissionCard](Source-Web-Components.md#permissioncardsvelte)).

### `RemoteSignIn.svelte`

What a device sees until it is approved, in place of the whole page. Props: `withdrawn` (shows "This computer withdrew access for this device.") and `onapproved(token)`.

Phases: `checking`, `ready`, `waiting`, `gone`, `refused` and `offline` (the computer could not be reached; Ask again checks again). `checking` asks `/api/remote/whoami` (the server's name for the device is shown if given, else "this device"). Approved with a stored token: hands it over at once. Refused: says why. Otherwise, if a request is already waiting, it goes on polling; else `ready` with "Ask for access".

"Ask for access" posts to `/api/remote/request` and gets a request id, a poll secret and a code. The page shows the code to compare on the computer and polls with `POST /api/remote/request/<id>` and the secret in a JSON body every 2 s. `allowed` with a token → `onapproved`; anything but `pending` → "This device was not allowed, or the request ran out." with Ask again. A failed poll keeps waiting. HTTP 429 says to wait a minute. The request (id, secret, code) is kept in `sessionStorage` under `masthead.pairing`, because asking again while a request waits is refused, and a reload must not lose it.

The two 0.3.0 settings for agents' programs were added to this page on branch `work/agent-scopes` for 0.3.0-beta.1 (2026-11-28), from `web/src/lib/SettingsView.svelte`, `store.svelte.ts` and `text.ts`; `web/test/agent-groups.test.ts` passed then. Not looked at in a browser.

## Related pages

[Web front end](Source-Web-Front-End.md) · [Web store](Source-Web-Store.md) · [Web components](Source-Web-Components.md) · [Team profiles and settings](Team-Profiles-and-Settings.md) · [Remote access](Remote-Access.md) · [Using Masthead from your phone](Using-Masthead-From-Your-Phone.md) · [Page tests](Source-Web-Tests.md)
