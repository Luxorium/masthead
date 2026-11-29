# Web components

The Svelte components in `web/src/lib/`, `web/src/lib/transcript/`, `web/src/lib/team/` and `web/src/lib/composer/`, as of Masthead 0.2.0. Each reads from the shared `store` ([Web store](Source-Web-Store.md)) and sends its actions through it; none opens a socket itself. Image components are on [Images](Source-Web-Images.md), and the settings view with its team and remote-access parts on [Settings and remote access](Source-Web-Settings-and-Remote.md). The layout that places them is on [Web front end](Source-Web-Front-End.md#layout-appsvelte).

All visible words come from `T` in `text.ts` ([Text and words](Source-Web-Text.md)), with a few exceptions named below. Agent names are always shown through `displayName()` from `shared/protocol.ts`: "bravo" is shown as "Bravo", "alpha-ii" as "Alpha II". Model names go through `modelLabel()`.

## Who renders what

```
App
├─ RemoteSignIn                      (remote device, not yet approved)
├─ Sidebar ─ UsageMeter, SettingsMenu
├─ main
│  ├─ LeanNotice                     (one-time question, in every view)
│  ├─ SettingsView                   (settings open)
│  ├─ FirstRun                       (no backend can run)
│  ├─ Transcript ─ UserItem, TextItem, ThinkingItem, ToolItem, QuestionItem,
│  │               InboundItem, NoticeItem, DraftView, StatusLine ─ AgentSpan, Expander;
│  │               Thumbs ─ ImageViewer
│  └─ dock: DeviceRequestCard, PermissionCard, CompactCard, CompactProgress,
│           Composer ─ AnswerMarker, SuggestMenu, FolderPicker, ProfileChip (or the
│           "Archived" note; on a device that may not act, the role note instead)
└─ TeamPanel ─ CompactProgress, TeamOutline ─ Expander, AgentSpan, StopControl;
               CompactHistory ─ Expander; TierControls
```

## Sidebar.svelte

The chat list, the left column (or drawer). Props: `onhide` (the ⟨ button hides it) and `onpick` (called after a chat is chosen or started, so App can close the drawer on narrow screens).

- "Masthead" and the hide button at the top.
- "+ New chat" (`store.newConversation()`), only when `store.mayAct`.
- The chats from `store.conversations`, in the order the server sends them. Each row: a pulsing dot when `c.busy`, the title, and a count badge "Needs your answer" from `store.waitingIn(id)` (approval summaries in version 2). The open chat is highlighted.
- Delete (×), only with `mayAct`: the first press turns it into "Delete?" for 3 s; a second press sends `{t:'delete'}`.
- Empty list: "Your chats appear here."
- `UsageMeter`, only once some usage has been reported.
- The foot: a red dot and "Not connected" only while disconnected, then the ⚙ button.

## Transcript.svelte

The open agent's chat: `store.viewItems`, `store.viewDraft` and `store.viewAgent`.

- **New chat:** the heading "What are we working on?", one sentence, and three example prompts. A click puts the example into the composer and focuses the box; it does not send. The plan's variant for an empty folder ("Start a small website…") is not built.
- **Nothing yet:** "Nothing here yet." when the agent on screen has no items and no draft and is neither running nor queued.
- **Windowing:** only the newest 80 items are rendered. "Show earlier (N more items)" adds 80 and keeps the scroll position; when all loaded items are shown and the server has older ones (`store.pages[id].more`), the same button asks for the next page ("Show earlier"). It is disabled while a page loads. See [Rendering speed](Source-Web-Front-End.md#rendering-speed).
- **Items:** each in a wrapper with `content-visibility: auto`, except tool lines. The kinds are rendered by the components under [Transcript items](#transcript-items).
- **Draft and status:** `DraftView` while a draft exists, else `StatusLine`. "Starting…" while a new chat is being created.
- **Scrolling:** the view follows new output only while the reader is within 80 px of the bottom (`pinned`). A ↓ "Jump to latest" button shows otherwise. Opening another chat or agent pins again and resets the window. A picture that finishes loading keeps the view at the bottom; image `load` events do not bubble, so this listens in the capture phase.
- **Showing a question** (0.2.1): each item's wrapper carries `data-item=<id>`. When `progress.focus` is set (by [AnswerMarker](#answermarkersvelte)), an effect clears it and scrolls to that item, widening the window first if it is above the newest page, centred (smoothly unless reduced motion is asked for). It unpins the view, gives the item `tabindex=-1` and focus so a screen reader reads it next, and adds the `highlight` class for 2.6 s: a soft wash that fades, or stays still under reduced motion (`Transcript.svelte` `showItem()`).
- The column's click handler is `handleCopyClick`, for Copy buttons in code blocks.

## Transcript items

The `web/src/lib/transcript/` components. Each takes one `item` prop of its kind (except `DraftView` and `StatusLine`).

- **`UserItem.svelte`:** the person's message in a bubble. 0.2.0 items carry the pictures (`BlobRef[]`), shown with `Thumbs`; 0.1.x items stored only a count, shown as "2 pictures attached". An item with `answers` (0.3.0, the answer to the main assistant's question card) shows "Your answer" and a list of each question with its answer (`<dl>`) in place of the text.
- **`TextItem.svelte`:** the assistant's text, `renderMarkdown` into a `.md` block.
- **`ThinkingItem.svelte`:** a closed `<details>` "Thought" with the thinking as Markdown.
- **`ToolItem.svelte`:** one line from `toolLine()` (verb and target), a running dot while not done, "failed" on errors, and a chevron. A file change ([`fileChanges()`](#diffts-and-diffviewsvelte)) adds its counts to the line: "Edited /w/a.ts (+14 −1)", "Wrote /w/b.md (38 lines)", with "14 lines added, 1 removed" for screen readers. Clicking opens the input and result ("(empty)" if blank). The input is a [`DiffView`](#diffts-and-diffviewsvelte) for a file change, the command text (with what it is for, and "In <folder>" when given) for `Bash` and Codex's `shell`, and pretty JSON for anything else. If the item arrived clipped, opening it calls `store.fetchFull()`; a clipped input is `{clipped}`, so it shows as JSON until the whole item arrives. Tool images show as thumbnails even when the line is closed, because a screenshot is usually the point of the call.
- **`QuestionItem.svelte`** (0.3.0): an `ask_person` call, drawn by `Transcript` in place of `ToolItem` when `askQuestions(item)` (`web/src/lib/tools.ts`) reads its questions: null for any other tool, or for input that is missing or arrived clipped, which then shows as an ordinary tool line. Props `item` and `questions`. A `role="group"` box headed "? Alpha asked you" (`T.card.asked`), each question with "(choose any)" for multi-select, and its options as read-only chips (an option's description as the chip's title). A failed call gets the error border. The live card is in the dock; the answer follows as the person's message.
- **`InboundItem.svelte`:** a task, report or message from another agent: "Asked by Alpha", "Bravo finished", "Bravo says". The name opens that agent's chat. A report that ended other than done shows its status. Tasks start closed; reports start closed when "Show helper reports as one line" (`collapseReports`) is on, showing their first 100 characters as a button that opens them. Show/Hide toggles. The body is Markdown.
- **`NoticeItem.svelte`:** a plain-text notice; `level === 'error'` gets the error style.
- **`DraftView.svelte`:** prop `draft`. A text draft goes through `renderDraft` at most once per animation frame, shown with a `.streaming` class. A thinking draft shows "Thinking…" and its last 140 characters as plain text.
- **`StatusLine.svelte`:** props `agent` and `toolRunning`. What the agent is doing when there is no draft: paused (usage limit), working (its `activity`, or "Working…"; hidden while a tool line is already running), "Waiting its turn…", or waiting. Waiting for a named agent shows the status words. Waiting on live helpers (queued, running or waiting) is a disclosure button (0.2.1): "Waiting for 2 helpers: Bravo, Charlie", with `aria-expanded`, `aria-controls` and an `Expander`, closed at first. Open, a list gives each helper's name (a button that opens its chat, `store.viewOf()`), its status words and its time on them ([AgentSpan](#agentspansvelte)). Otherwise the status words.

## Composer.svelte

The message box, in the dock. App remounts it (inside `{#key store.composerKey}`) when the chat or the agent on screen changes, so each keeps its own text and pictures in `store.composer`. No props.

- **Who it talks to.** New chat: "Ask for anything". The lead: "Reply to Alpha", or "Add to what Alpha is doing" while it runs. A helper on screen: "Message Bravo directly, not Alpha", with a line above, in the helper's colour: "To **Bravo** · <model>" and "Back to Alpha". If that helper is waiting for an answer, a hint says that what is sent here answers it.
- **Sending.** Enter sends (not during IME composition), Shift+Enter is a new line. Send is enabled when there is text or a picture, no picture is uploading or failed, the socket is connected, no new chat is being created, and a backend can run. The textarea (`id="message"`, the skip link's target) grows up to 260 px and takes focus on mount.
- **"Waiting for your answer".** In an existing chat, [AnswerMarker](#answermarkersvelte) sits above the box.
- **Stop.** While the lead runs and the box is empty, ■ replaces ↑ and sends `{t:'interrupt'}`. Under the box, "Stop all" (`{t:'stop_all'}`) shows while any helper is live.
- **Pictures.** + opens a file picker; paste and drop work too. Checks, shrinking and upload: [Images](Source-Web-Images.md#attaching-pictures-composersvelte).
- **Under the box, new chat:** the folder chip ("Folder ~/projects/x"), which opens `FolderPicker`; the team chip `ProfileChip`, when more than one team can start now or when the only one that can is not the default (then the chip names it and the chat starts with it); and on the very first chat, "Agents can read and change files in this folder."
- **Under the box, existing chat:** the folder as a static chip (full path in its tooltip), and Stop all.
- **The menus** (0.3.0; before, a hint that offered only `/compact`). `/` at the very start of the box opens **Commands**: Masthead's own `/compact` ("Tidy the team now: archive finished helpers and free up memory", only to the lead of a chat that has started), then the commands of the program of the agent the box writes to (a helper written to directly gets its own program's list, without `/compact`). `@` at the start of a word opens **Files in this chat’s folder**. State in a `ComposerMenus` ([below](#composermenussveltets)), drawn by [SuggestMenu](#suggestmenusvelte) between any card in the dock and the box, in the page flow, so a question card above pushes up and nothing overlaps; with a card open (`store.convPending` not empty) the menu is `tight`. The text box carries `aria-autocomplete="list"`, `aria-controls` (the listbox while it has rows) and `aria-activedescendant` (the highlighted row), so the keys stay in the box. Keys while a menu is open (not during IME composition): ↑/↓ move; Esc closes it and leaves the text, and does not reach the question card; Tab or Enter chooses the highlighted row, except Enter when the text is already exactly that command, which sends it. Choosing replaces the `/word` or `@word` with the row's `insert` and one space (`applyChoice()`) and puts the caret after it. Typing, clicks, key-ups and focus update the menu (`caretMoved()`); leaving the box closes it. A polite `.sr-only` line says "N suggestions" (`T.menus.found`). Devices that may not send have no box, so no menu. What is sent is the text as typed; the server checks commands ([Team rules](Team-Rules.md#commands-typed-in-the-message-box)), and a refused one comes back into the box with its reason.
- **Advanced only:** the model that will answer, its thinking time, and the short "when to ask" mode (`askWords(mode, askPrograms(profiles, backends), true)`: `inherit` reads "Claude Code settings", "Codex settings" or "Each program’s settings" after the programs the teams use). For a chat without a lead yet it reads the first level of the chat's profile, else the team picked on the new-chat screen, else the default.

## SuggestMenu.svelte

`web/src/lib/composer/SuggestMenu.svelte` (0.3.0): the list under the message box's text for both menus. Props `id`, `label` (the listbox's name: `T.menus.commands` or `T.menus.files`), `items` (`MenuItem[]`), `active`, `status` (one line under the rows), `tight`, `onpick(i)`, `onhover(i)`.

- A `role="listbox"` whose rows are `role="option"` buttons with ids `<id>-<i>`, `aria-selected` on the highlighted one, `tabindex="-1"`; the text box names the highlighted row, so focus never leaves it. `mousedown` is prevented so a click does not blur the box; a click or tap chooses (`onpick`), moving the mouse highlights (`onhover`).
- Each row: the label in bold (a command as it is inserted, `/greet` or `$greet`; a file's name), the hint in a monospace face, then the detail (the description; a file's folder), cut with an ellipsis.
- The highlighted row is scrolled into view as the arrows move it.
- The status line shows **Looking…**, **Looking for more commands…**, **No matching files** or **More files match: keep typing to narrow it down** ([Text](Source-Web-Text.md#textts)).
- Sizes: the list is at most 264 px or 32% of the screen height, whichever is smaller; `tight` (a card is open above the box) makes it 176 px or 20%. On touch screens (`pointer: coarse`), and in the phone layout (`.shell.phone`, under 600 px) whatever the pointer, rows are at least 44 px. Colours come from the theme variables (`--raised`, `--border-strong`, `--accent-soft`, `--muted`, `--faint`), so light and dark both work.

## composer/menus.svelte.ts

`ComposerMenus` (0.3.0): the state behind the two menus, one per message box. The box is remounted for each chat and agent, so nothing outlives its target. `new ComposerMenus(target)` where `target()` gives a `MenuTarget`: `convId`, `agentId?` (a helper written to directly), `cwd?` and `profile?` (a new chat), and `own` (Masthead's own commands: `/compact` for the lead of a chat that has started, else none). It listens for `commands` and `files` replies (`store.listen()`); `destroy()` stops listening.

- **State:** `trigger` (from `triggerAt()`), `active` (the highlighted row), `program` (the program's commands; null until they arrive), `files` (the latest file answer).
- **`items`:** for `/`, `own` then `program`, filtered by `filterCommands()`, each labelled with its `insert`; for `@`, one row per file with `insert: '@path'`, the name as label and its folder as detail.
- **`open`:** there is a trigger, Esc has not dismissed it, and there are rows, or it is the file menu, or the commands are still on their way. So with no commands at all (a helper whose program runs none) the `/` menu stays closed.
- **`status`:** "Looking for more commands…" until the program's list arrives; for files, "Looking…" until an answer for the query typed arrives, "No matching files", or the "More files match" line when `more`.
- **`update(text, caret)`:** after each change; resets the highlight when the menu or its query changes. Esc (`dismiss()`) closes the menu for that word only; it opens again for another word.
- **Asking:** `commands` once per target (`[convId, agentId, cwd, profile]`), again if no answer came within 6 s (a dropped connection); a new chat sends `cwd` and `profile`, an existing one only `convId` and `agentId`. `files` 90 ms after typing pauses, only when the query changed; a new chat sends `cwd`. Each request carries a fresh `ref`, and only the answer to the latest one is used, so an answer to an older search is ignored. Nothing is sent while disconnected.

## composer/suggest.ts

Plain functions for the menus, no DOM or store (0.3.0):

- **`triggerAt(text, caret)`:** `command` when the text before the caret is `/` and a word with no `/` or space, at the very start of the box (so `/home/me/x` is not one); `file` when `@` starts a word (at the start or after a space). Gives the query, where the `/` or `@` is, and where the word ends (the caret may be inside it). Else null.
- **`filterCommands(items, query)`:** names starting with the query (or with a `:`-separated part of the name starting with it) first, then names containing it, then names with its letters in order; the original order within each; case-insensitive.
- **`applyChoice(text, trigger, insert)`:** the word replaced by `insert` and one space (none added when a space already follows); the caret goes after the space.
- **`splitPath(path)`:** a file's name and its folder (empty at the top), for a row.
- **`showHidden(s)`:** a file name from disk with its hidden and direction-changing characters (controls, zero-width marks, bidirectional overrides) shown as marks such as `⟨U+202E⟩`, so a name cannot pass for another; the `@` rows use it for the name and the folder, while the inserted `@path` stays exact. A stand-in until the shared `web/src/lib/visible.ts` lands; then it becomes that import.

## FolderPicker.svelte

The folder chooser for a new chat, a small `role="dialog"` over the composer. Prop `onclose`. On mount it clears `store.dirs` (an old listing must not be shown or chosen) and sends `{t:'dirs', path: store.newCwd}`. A path field (Enter lists it), "‹ Up to …", the subfolders (each lists itself on click), and Cancel / "Use this folder", which sets `store.newCwd`. On Windows the server uses the sentinel `drives:` for the list of drives; the picker shows it as "Drives" and cannot choose it. Child paths use the parent's own separator (`childPath()` in `words.ts`).

Its words are in `T.folder`.

## PermissionCard.svelte

One approval request, in the dock. Prop `request` (a `PermissionRequest`). It is a `role="alertdialog"` card.

- **Focus.** A module-level listener records the last key press. On mount the card takes focus unless a key was pressed in the last 1.5 s, the focused field has text, or another card has focus. It focuses the card, not Allow, so a stray Enter answers nothing.
- **Questions** (`kind === 'question'`): each question as a fieldset (`data-qi`) with its options as toggle buttons (one or many; "(choose any)" after a multi-select question) and a "Something else…" field. Typing in that field clears the picks of a single-choice question, and picking an option of a single-choice question clears the field. Answer is enabled once every question has an answer; "Don't answer" sends `deny`. A question's picks and its free text are joined with ", ". Answers are keyed by question text, as the server expects (both for a backend's own question and for `ask_person`); two questions with the same text share one entry, with both answers joined by " | ".
  - **One click** (0.3.0): with one question and no multi-select, a click on an option answers at once (the buttons then carry no `aria-pressed`).
  - **Number keys** (0.3.0): 1–9 pick an option of the question that holds focus, or of the first unanswered one when focus is on the card; not while typing in a field, nor with Alt, Ctrl or Meta, nor on a read-only device. A single choice moves focus to the next question's first option (or to Answer); a multi-select pick stays on the same question. Each option shows its number and carries `aria-keyshortcuts`; the hint "Keys 1–n choose" (`T.card.keys`) by the buttons is the card's `aria-describedby`. Enter in "Something else" answers once every question has one.
  - **Focus after** (0.3.0): answering or "Don't answer" moves focus to the message box (`#message`) when it was in the card.
  - On an `ask_person` card (`isAskTool(request.toolName)`), "Don't answer" keeps its label and gets a title: "Close it without answering. Alpha is not woken; it hears of it with its next message." (`T.card.skipAskTitle`).
  - **Touch** (`pointer: coarse`): options, the field and the buttons are at least 44 px high, and the key numbers and the hint are hidden. A question card's height is at most 50vh (50dvh where supported) and it scrolls inside.
- **Permissions:** "Bravo wants to run a command" (or the request's `title`), then one of: the command in full, with "In <folder>" when the input has a `cwd` (Codex's `shell`); a file change as a [`DiffView`](#diffts-and-diffviewsvelte) (tense `asked`, folded at 24 lines) in a `role="region"` "Changes" box that scrolls inside the card (at most 40% of the screen height, `tabindex="0"` so the keyboard can scroll it), plus, for Codex's `apply_patch` with a `grantRoot`, "Also asks to write anywhere in <folder> for the rest of this session."; or for other tools the target (only when there is no `title`) and Show details (pretty JSON). Then the description; Deny, "Allow for this session" (only if `canAlways`), Allow.
- **Read-only device** (`!store.mayAnswer`): the card still shows, with the question options and field disabled and, in place of the buttons, "This device is read only, so it cannot answer. Answer on the computer."

The "wants to …" phrases per tool are in `T.wants` (Codex's `shell` and `apply_patch` included); an unknown tool gets `T.wants.other()` with its name (an `mcp__` prefix dropped and `__` shown as " · ").

## diff.ts and DiffView.svelte

How a file change reads (0.3.0). `web/src/lib/diff.ts` is pure (no DOM); `web/src/lib/transcript/DiffView.svelte` draws its result. Both the tool line and the approval card use them.

- **`fileChanges(tool, input)`** gives one `FileDiff` per file, or `null` when the tool or input is not one it knows (the page then keeps its plain view). It knows Claude Code's `Edit` (`file_path`, `old_string`, `new_string`, `replace_all`), `Write` (`file_path`, `content`) and `NotebookEdit` (`notebook_path`, `cell_id`, `new_source`, `edit_mode`), as typed in the SDK's `sdk-tools.d.ts` (the installed SDK has no `MultiEdit`), and Codex's `apply_patch` (`{changes}`, each `{path, kind: {type, move_path}, diff}`, from `protocol/v2/FileUpdateChange.ts`). Seen from codex-cli 0.172: an `add` or `delete` carries the file's whole text; an `update` carries unified-diff hunks with no `---`/`+++` header, and "\n\nMoved to: <path>" after them when the file moves (dropped before drawing). A `kind` given as a plain string is taken too.
- **`FileDiff`:** `path`, `action` (`edit`, `write`, `create`, `delete`, `move`, `cell`), `movedTo`, `lines` (`add`, `del`, `same`, or a `gap` with the line a later hunk starts at), `added` and `removed` (over every line), `hidden` (lines past `MAX_LINES`, 2000), `binary`, `everyMatch` (replace all), `cell` (`{id, mode}`).
- **The line diff** (`lineDiff`) keeps the common start and end and compares the middle with a longest common subsequence, removed lines before added ones. Past a million table cells (old lines × new lines) it shows the middle as all removed, then all added, so a huge edit cannot hang the page. No library: an Edit's two strings are small.
- **Odd input:** `\r\n` endings are read as `\n`; a line over 1000 characters is cut with `…`; text with a NUL, or with more than one in ten control or replacement characters in its first 8 KB, is `binary` and not drawn ("This looks like binary content, so it is not shown."); missing or wrongly typed fields give `null`, never a throw.
- **`changeStat(files)`** is what the closed tool line adds: counts for an edit or move, or several files; a number of lines for a whole file written, created or deleted; nothing for binary text or a deleted notebook cell.
- **`shellCommand(tool, input)`** reads `Bash` (`command`, `description`) and Codex's `shell` (`command`, `cwd`).
- **`DiffView.svelte`:** props `files`, `tense` (`done`, `live` or `asked`: "Edited", "Editing" or "Edit" before the path) and `limit` (40 in the tool line, 24 in the card). Each file has a heading (verb, path, `→` and the new path for a move, `+added −removed` in green and red, with the counts in words for screen readers), a note for replace-all or a notebook cell, then its lines. Every line has a sign column (`+`, `−` or blank) as well as its colour, and screen readers hear "Added:" or "Removed:" before it. Long lines wrap under their text, not under the sign. Past `limit` lines (across all files) a "Show all N lines" button (at least 44 px on touch screens and phones) shows the rest; lines past `MAX_LINES` are then counted ("1 more line is not shown.").

## TeamPanel.svelte

The team, as a column or drawer on the right. Shown only once the lead has started a helper and the person opened it (or Advanced opened it on a wide screen). No props. There is no map view any more: 0.2.0 deleted `TeamMap.svelte`, `store.view` and "Show as a map"; the outline below is the only team view.

- Header "Team" and × (closes the panel).
- **Width.** On wide screens it is a column, 400 px by default. A separator on its left edge (`role="separator"`, `aria-valuemin` 300, `aria-valuemax` 560) is dragged with the pointer, or moved 20 px at a time with ← (wider) and → (narrower); the width is `ui.teamWidth`, kept per device ([ui.svelte.ts](Source-Web-Front-End.md#simple-and-advanced-uisveltets)). As a drawer the `aside` is `min(400px, 88vw)` wide.
- `CompactProgress` (while the team is being tidied); then, when there is more than one team in Settings, "This chat uses the team “<name>”." (the chat's `profileId`, else the default team; shown in Simple too); then the `TeamOutline`.
- With `mayAct`, a per-chat switch "Tidy this chat's team automatically", which sends `{t:'auto_compact', convId, on}`. It is disabled (and shown off) when the setting "Tidy the team automatically" is off, because the person may only switch tidying off per chat ([Compact team](Compact-Team.md)).
- `CompactHistory`: when this chat was last tidied, on every device (it only reads).
- "Memory used: N%": the lead's context against its window. The tokens and all agents' output are in the tooltip, and shown inline in Advanced.
- `TierControls`, in Advanced and with `mayAct`.

## TeamOutline.svelte

`web/src/lib/team/TeamOutline.svelte`: the team as an outline that scrolls only up and down. No props. The rows come from [`outline.ts`](#outlinets).

- **A tree for assistive technology and the keyboard.** `role="tree"`, each agent a `role="treeitem"` with `aria-level`, `aria-expanded` (parents only) and `aria-selected` (the agent on screen), and its children in a `role="group"`. One tab stop (roving `tabindex`): ↓ and ↑ move, Home and End go to the first and last row, → opens a closed branch or moves into it, ← closes an open branch or goes to the parent, Enter or Space opens the agent's chat (or opens a folded row).
- **Rows.** The expander (or a blank of the same width), status dot, name, a badge with the model, in a chat whose agents run on more than one program the agent's program in `--muted` (its own `backend`, else its level's; `programName()`; 0.3.0; it is the first to give way on a narrow panel, cut with an ellipsis, the whole name in its `title`), the title (or "Main assistant"), and on a second line `statusWords()`, cut short with an ellipsis if need be, followed for live helpers (not the lead, not paused at a usage limit; `showsTime()`) by their time on it, " · 4 min" ([AgentSpan](#agentspansvelte)), which is never cut. The time is also in the row's `aria-label`, which reads the model as "<model> on <Program>" in such a chat (`T.team.modelOn`). Clicking a row opens that agent's chat. The level's colour appears only on the model badge. Finished and stopped helpers stay and are dimmed by colour (`--muted`, `--faint`), not opacity, so their words keep AA contrast; a failed one's status line is in `--bad`. Live helpers (queued, running, waiting; never the lead) get a `StopControl` at the right.
- **Guide lines.** Neutral 1 px lines in `--border-strong` join each parent to its children, exact to the pixel by construction. An open parent draws its line once, as one 1 px `.vline` in its row: from the pixel under its expander down to where its last child's corner begins. The line's length comes from `guide()`, an action on the children's `role="group"` that reads the last child's `offsetTop` (again whenever a `ResizeObserver` sees the parent or the group change size) into `--vend`. Each child draws only its own `.tick`: a 1 px line from the parent's line to its expander (├), or on towards its dot for a leaf; the last child's tick is a corner with a rounded bend (└) that starts where the line stops. Every position is a whole number of CSS pixels taken from the variables on `.outline`: `--tw` (indent per level and expander column, 20 px; 16 px under 600 px), `--gx` (the line's x, the middle pixel of the 13 px expander, which sits at `--gx` − 6; 9 px, 7 px on phones), `--pad` (the row's top padding, 4 px), `--line` (the first line's fixed height, 24 px to hold the 24 px Stop; 44 px on touch screens), `--bt` (the expander's top in that line, 5 px; 15 px on touch), `--ty` (the tick's y, `--pad` + `--bt` + 6) and `--r` (the corner's radius, 4 px). Text lines have pixel line heights (20 px, and 18 px for the status line and preview), so no row is a fraction of a pixel tall. The browser test checks the joins to the pixel at pixel ratios 1 and 1.5 ([Page tests](Source-Web-Tests.md#browser-test-testuie2emjs)). On phones the job title is hidden.
- **Preview.** Hovering or focusing a row for 300 ms shows, below the row and inside the panel, the agent's task and its last four chat lines (from the last 14 items), plus its live draft; "loading" until the transcript arrives, and a "nothing yet" line when there is nothing to show. If that transcript is not loaded, the preview fetches it and drops it again when it closes (`store.dropItems()`), so hovering across a big team does not keep every transcript in memory. While a pointer is pressed anywhere on the page the preview does not change; the last change asked for (a blur's close, a hover's switch) is made after the release's click. Pressing a control moves the focus at once, and a focused row's preview closing then would move the rows and controls below it from under the pointer, losing the click. The preview is `aria-hidden`; it never makes the panel scroll sideways.
- **Hide finished.** A checkbox above the tree, `ui.hideFinished`, kept per device and off by default. When on, each parent's finished helpers (done or stopped, with nothing live or failed under them) fold into one row, "N finished: Bravo, Charlie"; clicking it, or Enter, opens that group again. Failed helpers are never folded.
- **Branches.** Closed branches (`ui.collapsed`) and opened folded groups (`ui.openGroups`) are kept while the chat is open and forgotten when another chat is opened (`ui.teamOf()`).
- **Archived helpers.** When a tidy-up archived helpers (`store.archivedAgents`), a row "Archived helpers (M)" under the tree opens a list, newest first: name, model badge, the program in a chat whose agents use more than one, title and "archived <when>". Clicking one opens its chat read-only; with `mayAct`, Restore sends `restore_agent` ([Compact team](Compact-Team.md)). The row's − / + is the same `Expander` as the tree's.

The preview's "Report from", "Message from" and "Thinking…" come from `T.preview`.

## outline.ts

`web/src/lib/team/outline.ts`, pure and tested without a page (`web/test/team-outline.test.ts`).

- `outlineRows(agents, { collapsed, hideFinished, openGroups })`: the rows top to bottom from the lead (depth 1), children in start order (`createdAt`). A collapsed branch's children are left out. With `hideFinished`, each parent's finished helpers (not failed, and with nothing live or failed under them) become one `folded` row after the others, unless the parent's group was opened. A row is `{kind:'agent', agent, depth, hasChildren, expanded, parentId}` or `{kind:'folded', parentId, depth, agents, key}`.
- `outlineTree(agents, opts)`: the same rows as nested nodes, so each parent's children sit in one group for drawing the guides.
- `indent(depth)`: 16 px a level for the first three, then 6 px. It is tested but no longer used by `TeamOutline`, which indents by `--tw`.

## Expander.svelte

`web/src/lib/team/Expander.svelte`: the small − / + box of the outline's branches and of the "Archived helpers" row, so the two cannot differ. Prop: `open`. A 13 px square (border included, so its middle is a whole pixel) with a 1 px `--guide` border and 3 px corners; the − and + are 1 px bars, not text, crossing on the middle pixel, so font metrics cannot move them. `aria-hidden`: the button around it carries the label.

## CompactCard.svelte

`web/src/lib/team/CompactCard.svelte`, in the dock. The tidy-up proposal, shown only when `store.compact` is in phase `proposed`, which happens when automatic tidying is off. A `role="alertdialog"` "Tidy the team?" with "Keep N, archive M", the lead's note if any, and every helper named with its job and a tick to keep it. The proposal's keeps start ticked; helpers that must stay ("Stays: still working, or needed by a helper that stays") are ticked and cannot be unticked; the others show the lead's reason. With `mayAnswer`, "Not now" and "Tidy up" call `store.answerCompact(keep, accept)`. Without it the ticks are disabled and a note says "This device is read only, so it cannot choose. Choose on the computer."

## CompactProgress.svelte

`web/src/lib/team/CompactProgress.svelte`, in the dock and at the top of the team panel. While a tidy-up is asked, archiving or compacting, a `role="status"` line: "Tidying the team: deciding who to keep…", "…archiving finished helpers…" or "Tidying the team… N of M", with Cancel (`store.cancelCompact()`) when `mayAnswer`.

## CompactHistory.svelte

`web/src/lib/team/CompactHistory.svelte`, in the team panel below the per-chat tidying switch. No props; it reads `store.compactHistory` (the chat's last tidying runs, oldest first) and shows nothing while that is empty.

- **One line** about the newest run, "Last tidied 14:05: archived 3, compacted 5", with ", 1 could not be compacted" when an agent failed, "nothing to do" when the run did neither, and "cancelled" for a cancelled run. It is a button with `aria-expanded` and the same `Expander` as the team outline.
- **Opened**, a list "Earlier tidying" of every run, newest first. Each shows its time, what set it off ("You typed /compact", "The main assistant finished a reply", "A helper’s report reached the main assistant", "A helper finished its work", "A regular check while the team worked", "A helper’s memory was full"; an unknown trigger is shown as sent), "Why: <reason>" when the run has one, "cancelled", "Archived: …" and "Compacted: …" with the names through `displayName()`, one line per agent that could not be compacted with why (in `--bad`), and "took 1 min 10 s".
- The time is local: the time alone for a run today, with the day before that.

The words come from `T.compact` and the helpers in `web/src/lib/team/history.ts`, which is pure: `nameCount()` (a capped list ending in "+12 more" counts those too), `nameList()`, `runWhen()`, `runWhat()` and `triggerWords()`. Tested in `web/test/compact-history.test.ts`.

## TierControls.svelte

`web/src/lib/team/TierControls.svelte`, Advanced only. The levels of this chat's team: the profile from `store.conv.profileId`, else the default profile ([tiers.ts](Source-Web-Styles.md#tier-colours-tiersts)). For each level: its label in its colour and "The one you talk to" or "Started by <level above>". On a team whose levels run on different programs (`mixed()`), each level also says "Runs on <Program>" (0.3.0). Levels after the first get "How many can work at once" with how many are working and waiting now, and a − / + stepper from 0 ("Off") to `MAX_PER_TIER` (12). Every level gets a "Thinking time" select ("Longest thinking time" when automatic thinking is on). Before 0.3.0 these read "Helpers at a time" and "Thinking time up to".

If the chat's team was removed in Settings but the chat keeps its stored copy (`conv.team`), those levels are shown in their own colours with "This chat’s team was removed in Settings…", and every control is disabled.

A change edits that level inside the profile list and saves it through `store.updateSettings()`; the server takes the whole profile list. The select lists the thinking times the level's model offers when its program reported them (plus the level's current one), else every effort in `EFFORTS` (`low` to `xhigh`); before 0.3.0 it always listed all four. The team editor in Settings limits them the same way ([TeamEditor](Source-Web-Settings-and-Remote.md#teameditorsvelte)).

## SettingsMenu.svelte

The ⚙ button at the foot of the chat list (`id="settings-gear"`). It opens the settings view in place of the chat, or closes it if open (`ui.openSettings()` / `ui.closeSettings()`), with `aria-expanded`. The 0.1.x settings popup is gone; the view is on [Settings and remote access](Source-Web-Settings-and-Remote.md#settingsviewsvelte).

## StopControl.svelte

The "Stop ■" that stops a live helper and everything under it. Props: `agent` and `placement` (only `'row'` now). It sends `{t:'stop_agent', convId, agentId}` and renders nothing without `store.mayStop` (any device role but `read`). Since 0.2.1 the word "Stop" is always shown beside the square (before, only on hover, focus or touch); its tooltip is "Stop Bravo and its helpers" and its label "Stop Bravo". On touch screens the target is 44 px. Used by `TeamOutline`.

## FirstRun.svelte

Shown instead of the chat when `store.canRun` is false (no backend reported available and no Claude Code found; [Web store](Source-Web-Store.md#state)). "Masthead needs Claude Code to work", one sentence on why, how to install and sign in (backticks shown as code), "What Masthead saw" (a closed `<details>`) with the Claude Code error if any, and "Reload this page". Its words and the error it shows are about Claude Code only.

## LeanNotice.svelte

A one-time question under the header in every view (0.3.0), placed by App after the banners, for people updating (the server marks it answered on a new install). It shows only on a page that may change settings (`store.mayAct`), and not while a team editor is open (`ui.teamEditors`, counted by TeamEditor, whose Save would put back its old copy of the team), when `leanNoticeTeams(settings)` ([settings/lean.ts](Source-Web-Settings-and-Remote.md#settingsleants)) finds saved teams whose second level leaves out connected services, the default before 0.2.1. A `role="region"` labelled "Connected services for helpers" says, for example, 'In the team “Claude”, the first level of helpers cannot use your connected services, such as a mail account. Since version 0.2.1 new teams let them.' (several teams: 'In the teams “A”, “B” and “C”, …', `leanNoticeBody()`). "Let them use connected services" and "Keep as it is" both send `store.updateSettings()` with `answerLeanNotice()`: "Let them" passes the ids of the teams shown, so only those change. Nothing changes before a click, and either answer sets `leanNoticeDone`, so it is not shown again. The answer is read out by a polite status that stays mounted ("Those helpers can now use connected services." or "Kept as it is.", `.sr-only`), and focus moves to the message box (`#message`), else the open settings view. Buttons are 44 px tall on touch screens. Tests: `web/test/lean-notice.test.ts`.

## UsageMeter.svelte

The usage line in the sidebar foot: "Usage" and the window closest to its limit ("N% used" or "limit reached"), across every program; when more than one program has reported, it names the program, "Codex: 80% used" (`T.usage.of`, 0.3.0). It opens into every window with a bar, the percent and the reset time: Claude Code's windows in the order `T.usage.names` lists them, then Codex windows shortest first, then any other. Since 0.3.0 the notices are grouped by the program that sent them (`noticeProgram()` from `shared/protocol.ts`, the rule the server and the usage banner use too: `backend`; a notice without one counts as Codex when its type matches `CODEX_WINDOW`, `<limit>:<minutes>m` or `<limit>:primary`, else Claude Code), in the order the programs first appear. When more than one program has reported, each group sits under the program's name (`programName()`) and each bar's label starts with it ("Codex: 5 hours"); with one program the list looks as before. A Codex window is named by its length (`T.usage.span`: "This week" for 10,080 minutes, else "N days", "N hours" or "N minutes"; a window that gave no length is "Usage limit"), with the limit's id in brackets for a limit other than `codex`. `utilization` of 1 or less is read as a fraction, because the SDK does not say its scale. Reset times within 20 hours show only the time. Any other window type not in `T.usage.names` is shown by its type with `_` as spaces. Shown only once usage has been reported (Sidebar checks `store.usage` has a key). Entries that are not objects are dropped (0.2.1); if none is left, the closed line says "not reported yet" (`T.usage.notReported`) in `--faint`.

## AgentSpan.svelte

`web/src/lib/AgentSpan.svelte` (0.2.1): " · 4 min" after what an agent is doing, its time on its current activity, from `progress.span(agentId)` ([Web store](Source-Web-Store.md#progress-without-asking-progressts-progresssveltets)). Prop `agentId`. It renders nothing while the span is empty. It holds the 15 s clock open while mounted (`$effect(() => progress.useClock())`), and only it reads the clock, so a tick redraws nothing else. `white-space: pre` keeps the separator's spaces in a flex row. Used by `TeamOutline` and `StatusLine`.

## AnswerMarker.svelte

`web/src/lib/transcript/AnswerMarker.svelte` (0.2.1), mounted by the `Composer` above the box in an existing chat. A button "? Waiting for your answer" (tooltip "Alpha asked you a question. Show it") when the main assistant's chat is on screen, no question card is open in it (0.3.0: the card already points at what is asked), and `openQuestion()` finds a question in it that more items came after and the person has not answered ([progress.ts](Source-Web-Store.md#progress-without-asking-progressts-progresssveltets)). A click calls `progress.showItem(id)`, and `Transcript` scrolls to the question, highlights it and focuses it. It goes as soon as the person writes. Not shown while a helper's chat is open. 44 px tall on touch screens.

## statusWords() and STATUS_LABEL

These moved to `words.ts`; the store re-exports them. See [Text and words](Source-Web-Text.md#wordsts).

## Related pages

[Web front end](Source-Web-Front-End.md) · [Web store](Source-Web-Store.md) · [Text and words](Source-Web-Text.md) · [Images](Source-Web-Images.md) · [Settings and remote access](Source-Web-Settings-and-Remote.md) · [Styles](Source-Web-Styles.md) · [Permissions and questions](Permissions-and-Questions.md)
