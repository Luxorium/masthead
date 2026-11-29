# Text and words in the page (text.ts, words.ts)

Every word the page shows lives in `web/src/lib/text.ts`, and the words for statuses, sizes and paths are built in `web/src/lib/words.ts`. This page describes Masthead 0.2.0.

## `text.ts`

The file's own reason: plain language for anybody, no team jargon on first sight, and one file for wording reviews (and for any translation). There are no translations.

It exports one object, `T` (declared `as const`), and five functions (`friendlyError`, `programName`, and since 0.3.0 `planName`, `askWords` and `leanNoticeBody`). Entries are plain strings, or functions that take what varies (a name, a count, a time) and return a string. The groups:

| Group | Used for |
|---|---|
| `app`, `signIn`, `firstRun` | Name, signed-out screen, first-run screen |
| `shell` | Header, chat list, Team button, skip link, live-region "replied", breadcrumbs |
| `banner` | Usage-limit banner; `limitReached(plan)` and `limitNear(plan)` name whose limit (0.3.0) |
| `empty` | New-chat heading, intro and the labels and draft text for the three example actions |
| `composer` | Message box placeholders, Stop, folder chip, picture errors |
| `transcript` | Show earlier, inbound headings, thinking, tool labels |
| `status` | Agent statuses (used by `words.ts`) |
| `team` | Team panel: "This chat uses the team …" (`usesTeam`), outline, Hide finished, the "N finished: …" row, expand and collapse labels, panel width, Stop (the tooltip `stopTitle(name)`, "Stop Bravo and its helpers", since 0.2.1), levels ("How many can work at once", "Longest thinking time"; 0.3.0: `runsOn(program)`, "Runs on Codex", on a mixed team's levels, and `modelOn(model, program)` for the outline's row label in a chat on more than one program) |
| `progress` | 0.2.1: a helper's time on what it is doing ("under 1 min", "4 min", "1 h 5 min", "over …", the " · " separator), "Waiting for 2 helpers: Bravo, Charlie", show/hide what each helper is doing, "Open Bravo's chat", "Waiting for your answer" and its tooltip |
| `preview` | The team outline's preview: "Report from", "Message from" and "Thinking…" |
| `compact` | Tidying the team ([Compact team](Compact-Team.md)): the setting and per-chat switch, the card, progress lines and Cancel, the "Archived helpers (M)" row, the Archived note, Restore, and the `/compact` row of the **Commands** menu (`slashCompact`, `slashCompactHelp`) |
| `usage` | Usage meter (with "not reported yet", `notReported`, since 0.2.1) and the names of usage windows; 0.3.0: `span(minutes)` names a Codex window by its length ("This week", "5 hours") and `spanOf(span, limit)` adds the limit for one other than the main one; `of(program, what)`, "Codex: 80% used", the closed line when more than one program has reported |
| `settings` | Settings view: General, ask modes, thinking, Appearance, About. The `inherit` ask mode is not in `askChoices`/`askShort` since 0.3.0: `askInherit(program)`, `askInheritShort(program)`, `askInheritEach` and `askInheritEachShort`, put together by `askWords()` |
| `leanNotice` | 0.3.0: the one-time notice about helpers that leave out connected services: its label, `body(teams, many)`, `and(first, last)`, the buttons "Let them use connected services" and "Keep as it is", and what is read out after each (`allowed`, "Those helpers can now use connected services."; `kept`, "Kept as it is.") |
| `effort` | Thinking time names: Short, Medium, Long, Longest |
| `images` | Viewer and thumbnails |
| `card` | Approval cards |
| `device` | Settings > This device, role lines |
| `remote` | Remote sign-in, device requests (since 0.2.1 one help line per role in `request.roleHelp`, an Allow button that names the role, `request.allow(role)`, and the warning only for Everything), roles (in the order "Read only", "Answer approvals and stop work", "Everything"), Remote access section, audit events (`event()`), `when()` |
| `teams` | Agent programs, teams (with `moreInAdvanced`, the Simple pointer to "Show team controls"; 0.3.0 `levelNotReady(n, program)`), levels (0.3.0: "Runs on", "Choose a program for each level", `titleOn()`, `programChanged`, `notReady(program)`, and the plain labels "Name", "Longest thinking time"/"Thinking time", "How many can work at once", "Leave out connected services"), problems (the one-program problem is gone), the team chip |
| `folder` | The folder picker |
| `wants` | The "wants to …" phrase per tool on approval cards (Codex's `shell` and `apply_patch` too, since 0.3.0) |
| `diff` | File changes drawn as diffs (0.3.0): the verb per action and tense ("Edited", "Editing", "Edit"), "+14 −1" and "14 lines added, 1 removed", "38 lines", "Added:"/"Removed:" for screen readers, "Line 40", "Show all N lines", "Show the first N of M lines", "N more lines are not shown here.", not text, empty file, "Moved, with no other change.", replace-all ("every match" on the closed line) and notebook-cell notes, line-ending and spaces-only notes, "…N characters left out…", "N non-text files not counted", "Change N files" (a failed change), the hidden-character notes for a change and a command, "Not all of this change is shown here. Show details has all of it.", "Replaces the whole file if it already exists.", the `grantRoot` line, "Changes", "Command", "In <folder>" |
| `menus` | 0.3.0: the message box's menus. `commands` "Commands" and `files` "Files in this chat’s folder" (the listboxes' names), `looking` "Looking…", `lookingCommands` "Looking for more commands…", `noFiles` "No matching files", `more` "More files match: keep typing to narrow it down", and `found(n)` "1 suggestion" / "N suggestions" for the live region ([Composer](Source-Web-Components.md#composersvelte)) |
| `errors` | `notConnected` |
| `find` | Chat search and filters ("Search chats", "Clear search", "Show only", "Needs you", "Working", "No chats match.", "Show all chats", `shown(n)` for the live region), Copy under an answer ("Copy", "Copy this answer", "Copied", "Couldn't copy" and its longer tip), the ⋯ menu ("Chat options", "Rename", "Export as Markdown", "Preparing…", `exported(file)`), `opened(title)` for j and k, the exported file's words (`untitled`, `fileFallback` "chat", Folder, Started, Exported, Helper's chat, the incomplete line, You, Problem:, `mdPictures(n)`), and the shortcut list ("Keyboard shortcuts", "Show keyboard shortcuts", "Use single-key shortcuts" with its help line, the note, and `keys`, an array of `{ key, what }` with `spoken` for ↑). Code-block Copy in `markdown.ts` uses `copied`, `copyFailedShort` and `copy` too ([Finding, copying and shortcuts](Source-Web-Components.md#finding-copying-and-shortcuts-find)). |

Three private helpers: `plural(n, one, many)`; `roleWord(role)`, a device role in the page's words ("everything", "answer approvals and stop work", "read only") for the audit lines; and `when(ts)`, a short local date and time (also exposed as `T.remote.when`).

The plain words follow the plan's table (`docs/plans/0.2.0/web.md` 0.4): "main assistant" and "helper", not lead and sub-agent; levels named by their model; "Thinking time" with Short to Longest, not effort; "When to ask you"; "Allow for this session"; "Don't answer"; "Memory used"; "Waiting its turn". Model names stay where a choice is made. 0.3.0 replaced reported jargon in the team editor and panel (`docs/plans/0.3.0/mixed-teams.md` 2.3): "Agent program" → "Runs on", "Thinking time up to" → "Longest thinking time", "Helpers at a time" → "How many can work at once", "Name shown" → "Name", "Keep light" → "Leave out connected services", "The main assistant is always one." → "There is always one main assistant.".

`T.remote` and `T.teams` were moved in from `remote/text.ts` and `settings/text.ts`, which now only export `RT = T.remote` and `ST = T.teams`, so existing imports keep working.

### The jargon test

`web/test/text.test.ts` walks every string in `T` (calling each function with sample arguments) and fails if any matches `\b(tiers?|sub-?agents?|lead|effort)\b`, case-insensitive. Model names (Opus, Sonnet) are allowed there, because levels are called by their model. The browser test is stricter on the first screen: the visible text of the first load must not contain tier, Opus, Sonnet, Haiku, effort, sub-agent or lead ([Page tests](Source-Web-Tests.md#browser-test-testuie2emjs)).

### Words outside `text.ts`

`web/test/no-inline-text.test.ts` scans the markup of every `.svelte` file (text between tags and the `aria-label`, `title`, `placeholder` and `alt` attributes) and fails on English written inline; only "Masthead" and "Copy" are allowed ([Page tests](Source-Web-Tests.md#test-files)). It does not read scripts, so a few words are still set in TypeScript: `markdown.ts` ("Copy" in the code-block HTML; "Copied" and "Couldn't copy" now come from `T.find`), `RemoteSignIn` (its "this device" default), `images.ts` (the upload failure) and `store.send()` (its own not-connected sentence). The jargon test does not see these.

### `friendlyError`

`friendlyError(message)` rewrites known server messages into plain words with one next action. App passes every toast through it. Anything not listed is shown as the server wrote it.

| Server says | Shown |
|---|---|
| The message is too long. | That message is too long to send (over 400,000 characters). Put the text in a file in the folder and mention its name. |
| That conversation no longer exists. | This chat was deleted in another window. Pick another chat or start a new one. |
| The message is empty. | Type a message first. |
| Unsupported image. | That picture could not be used. Only PNG, JPEG, GIF and WebP pictures can be attached. |
| … is not a folder. | The same sentence, then "Choose another folder under the message box." |

A refused command (0.3.0) is not listed: its line, such as "/model isn’t available in Masthead. Masthead sets each agent’s model, effort and speed. Change them in Settings.", is written in plain words on the server (`REASONS` in `server/core/commands.ts`, [Team rules](Team-Rules.md#commands-typed-in-the-message-box)) and shown as it is.

### `programName`

`programName(id, label?)` gives a program's name for people when the server's list does not have it (not installed): the label if given, else "Claude Code", "Codex" or "the test program" for the known ids, else the id with dashes as spaces and a capital first letter. The team settings, the usage meter, the team panel and "When to ask you" use it so a person never sees a raw id.

### `planName`

`planName(notice, label?)` (0.3.0): whose usage limit the banner names. The program is `noticeProgram(notice)` from `shared/protocol.ts`, the rule the usage meter and the server use (its `backend`, else Codex for a Codex window id such as `codex:300m`, else Claude Code). "Claude" for `claude-code`, else `programName(id, label?.(id))`, such as "Codex"; `label` looks up the program's label (App passes one from `store.backends`).

### `askWords`

`askWords(mode, programs, short?)` (0.3.0): a "When to ask you" choice in words, `short` for the line under the message box. `inherit` leaves it to the programs' own settings, so it names the programs the teams run on (`programs`, by name, from `askPrograms()` in `settings/logic.ts`): one program, "As set in Codex" ("Codex settings"); more than one, "As set in each program" ("Each program’s settings"); none, Claude Code (the default team). Other modes come from `askChoices` or `askShort`, else the mode itself. Used by SettingsView and the Composer.

### `leanNoticeBody`

`leanNoticeBody(teams)` (0.3.0): the connected-services notice for these team names, each in curly quotes and listed as “A”, “B” and “C”, with "team" or "teams" to match: 'In the team “Claude”, the first level of helpers cannot use your connected services, such as a mail account. Since version 0.2.1 new teams let them.' ([LeanNotice](Source-Web-Components.md#leannoticesvelte)).

## `words.ts`

Words for statuses, sizes and paths, shared by every component that shows an agent. `store.svelte.ts` re-exports most of them.

- `fmtTokens(n)`: `950`, `12k`, `1.5k`, `1.00M`.
- `shortPath(path, home)`: replaces the home folder with `~`. Windows paths (`C:\…`) are compared without case.
- `childPath(parent, name)`: joins with the parent's own separator (`\` on Windows).
- `statusWords(agent, helpers)`: what an agent is doing, wherever the page shows one. Paused until a time (usage limit), inside the wait tool ("Waiting · until 14:05", or "Waiting for 2 helpers · until 14:05" when `helpers` are live), waiting for a named agent, its `activity` while running, failed or stopped with a short reason, else `STATUS_LABEL`. A waiting agent that gave its working place back (`parked`) ends with "· place freed". The comment asks that a new sub-state be added here as one line.
- `clockTime(ms)`: a time of day for "until …" lines, as the person's system writes it.
- `waitsOnPurpose(agent)`: inside the wait tool (`waitUntil` set while running or waiting).
- `holdsPlace(agent)`: holds one of its level's working places (running, or waiting and not `parked`); the same count as the server's limits.
- `dotClass(agent)`: the status dot's class; an agent waiting on purpose shows the waiting dot.
- `shortReason(error)`: known server reasons named plainly ("by you", "run-time limit", "by Bravo", "Alpha ended first", "Masthead was closed"), anything else cut to its first sentence and 60 characters.
- `STATUS_LABEL`: the word per status, from `T.status`. `waiting` covers both waiting on its helpers and on a command left running in the background.

Tested in `web/test/words.test.ts`.

## Related pages

[Web front end](Source-Web-Front-End.md) · [Web components](Source-Web-Components.md) · [Glossary](Glossary.md) · [Page tests](Source-Web-Tests.md)
