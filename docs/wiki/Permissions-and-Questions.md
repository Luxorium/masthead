# Permissions and questions

The agent programs Masthead runs (Claude Code, Codex) ask before they do some things: run a command,
change a file, use a tool. When they ask depends on the **permission mode** and, for Claude Code, the
person's own permission rules. Masthead shows each request in the browser as a card. The same cards
carry **questions**: the main assistant asking the person to choose, with Masthead's own
`ask_person` tool (since 0.3.0; [below](#the-main-assistants-questions-ask_person)). Code:
`askPermission()`, `answerPermission()`, `cancelPermissions()`, `askOpened()` and `askClosed()` in
`server/app/app.ts`; each backend's translation in `server/backends/claude/session.ts`
(`canUseTool`) and `server/backends/codex/index.ts` (approval requests); the questions in
`server/core/ask.ts` and the `ask…` methods of `server/core/conversation.ts`.

## Permission mode

The settings field `permissionMode` (`PermissionChoice` in `shared/protocol.ts`) applies to every
agent. It is read when a session starts, and a change reaches running agents too (see
[Changing the mode while agents run](#changing-the-mode-while-agents-run)).

| Value | Claude Code (`session.ts`) | Codex (`permissions()` in `codex/index.ts`) |
|---|---|---|
| `inherit` (default) | no mode passed: the person's own Claude Code settings decide | only `approvalsReviewer: 'user'`: Codex's own configuration decides |
| `default` | `permissionMode: 'default'` | `approvalPolicy: 'untrusted'`, `sandbox: 'workspace-write'` |
| `acceptEdits`, `auto` | passed as `permissionMode` | `approvalPolicy: 'on-request'`, `sandbox: 'workspace-write'` |
| `bypassPermissions` | passed with `allowDangerouslySkipPermissions: true`; nothing is asked | `approvalPolicy: 'never'`, `sandbox: 'danger-full-access'`; nothing is asked |

The modes belong to the backends; Masthead only passes the choice on. With bypass, every agent can run
any command and change any file without asking, and the settings say so.

### Changing the mode while agents run

When the settings change the mode, `App.updateSettings()` (`server/app/app.ts`) first tells every
conversation (`settingsChanged()`), then calls `autoAllowPending(mode)`:

- **Running sessions.** `Agent.settingsChanged()` (`server/runtime/agent.ts`, line 936) calls the
  session's `setPermissionMode(mode)` at once, so a message delivered right after goes out under the
  new mode. When the backend has no such method, or it throws or rejects, the session is marked stale
  and relaunched (same session) before its next turn. Claude Code switches the live process
  (`inherit`, and `bypassPermissions` for a process not launched with it, need the relaunch); Codex
  sends the new policy with each later `turn/start` (`inherit` needs the relaunch). See
  [Backend interface](Backend-Interface.md).
- **Open approval cards** the new mode would not have asked for are allowed: with
  `bypassPermissions` every open card except questions; with `acceptEdits` the open `file` cards.
  Other modes allow nothing. Each allowed card is settled like an answer (`permission_resolved` goes
  to every tab).

## The approval path

Each backend turns its own request into one neutral `PermissionAsk` (`server/backends/types.ts`):
`kind` (`command`, `file`, `tool` or `question`), the tool name, its input, an optional title and
description, any standing choices, the questions, and an abort signal. The runtime
passes it to the `Conversation`, which passes it to `App.askPermission()`.

- **Claude Code:** the SDK's `canUseTool` callback. Masthead's own team tools (`mcp__masthead__…`) are
  allowed at once and checked by the conversation. `claude/standing.ts` offers only describable allow
  rules from the SDK's suggestions and gives those rules a session destination. Claude Code's own question tool, `AskUserQuestion`, is switched off for every
  agent (`DISALLOWED`); should one still arrive, it becomes a blocking question card as before 0.3.0.
- **Codex:** the app-server's approval requests: a shell command (`commandExecution`), a file change
  (`fileChange`, with the patch), a permissions request, and `request_user_input` as a blocking
  question card. Codex 0.172 does not offer `request_user_input` in its Default collaboration mode,
  which Masthead uses (feature `default_mode_request_user_input`, off), so this path is only reached
  when a person's own Codex configuration turns it on.

```mermaid
sequenceDiagram
  participant B as Backend (Claude Code / Codex)
  participant A as Agent runtime
  participant P as App
  participant T as Browser tabs
  B->>A: its own approval request
  A->>P: askPermission(conv, agent, PermissionAsk)
  P->>T: {t:'permission_request', request} (version 2 tabs: an approval summary to all, the full request to subscribers)
  T->>P: {t:'permission', requestId, decision, answers?, message?, standing?}
  P->>T: {t:'permission_resolved', requestId}
  P-->>A: PermissionAnswer {decision, answers?, message?, note?, standing?}
  A-->>B: allow / deny in the backend's terms
```

`askPermission()` returns a promise; the agent's turn waits until the person answers. There is no time
limit.

### From another device

A device paired through [Remote access](Remote-Access.md) with the `full` or `approve` role can answer
cards, including denial notes and typed answers to the main assistant's questions. A `read`
device sees requests. Standing rules require this computer or a `full` device. A device sees the
full request only for the conversation it is subscribed to.

### The request

A `PermissionRequest` (in `shared/protocol.ts`) carries a fresh id, the conversation and agent (id and name), `kind` (`permission` or `question`), the tool name, the backend's `title` and `description`, the input, `canAlways`, any `questions`, and a timestamp (`App.askPermission()`).

- `standing?` lists the describable choices in order of scope. Each choice names what it covers and
  where it is kept. `canAlways` remains for older pages.
- For a question, `questions` holds each question's text, an optional header, its options and `multiSelect`.

### The answer

`answerPermission()` handles `{t:'permission'}`. `answerFor()` in `server/core/approvals.ts` validates
the role and selected scope and builds the neutral `PermissionAnswer`.

| Decision | Sent back | What the backend does with it |
|---|---|---|
| `deny` | `{decision: 'deny', message, note?}` | Claude Code receives the framed reason in the denial. Codex receives a decline and the note as a separate model message. |
| any answer to a **question** | `{decision: 'allow', answers}` (question text → answer) | `ask_person`: sent to the lead as the person's message (below). Claude Code: added to `AskUserQuestion`'s input. Codex: the `request_user_input` reply. |
| `always` | `{decision: 'always', standing}` | The backend applies the rule on the card. A bare `always` from an older page selects a temporary rule if offered and otherwise allows once. |
| `allow` | `{decision: 'allow'}` | allowed once. |

An answer for an unknown id is ignored. The first answer settles the request, and `permission_resolved`
tells every tab to remove it. A refused standing choice leaves the request open.

### Standing rules

- **Claude Code** applies only the displayed allow rules, and only while the current agent process
  runs. A restart or a helper resuming after its process ended clears them. The app sends no settings
  writes, mode changes or added working directories with the answer.
- **Codex commands** normally offer a temporary rule for the exact command on the asking agent's
  thread, until Codex or Masthead restarts. Codex can also propose a command prefix to save in its
  rules file. The person must actively choose that scope, which also applies to Codex sessions
  outside Masthead. If Codex appears to reject an unlisted thread rule, the command stays unrun.
  Masthead shows a notice and only offers Codex's listed choices until its app-server restarts.
- **Codex file changes** can be approved for the listed files on the current thread. A request also
  asking to write anywhere in a folder has no standing choice. Codex permission grants apply
  to the current turn only.

### Denial notes

`Deny with a note…` trims the note and accepts up to 500 characters. An empty note is an ordinary
denial. A nonempty note appears once in the asking agent's chat. Claude Code receives it with
the denial. For Codex, the conversation sends it as the person's message into the active turn
before returning the decline. If the active turn can't accept a message, Codex gets the note
on its next turn.

### When a request goes away without an answer

- **The backend aborts it** (its `signal` fires, e.g. the turn was interrupted): denied with "The request was cancelled."
- **The agent is stopped or its process is lost**: `Conversation.stopTree()` and `processLost()` call `cancelPermissions(agentId)`, which denies all of that agent's requests with "The agent was stopped."
- **Masthead shuts down**: `App.shutdown()` denies all with "Masthead is shutting down."

In every case `settle()` removes it from `pending` and broadcasts `permission_resolved`. None of
this applies to an `ask_person` question, which belongs to the conversation, not to a process
(below).

Pending requests live only in memory (`ask_person` questions are also saved with their conversation). A version 1 tab gets all of them in `state.pending`; a version 2 tab gets summaries (`{id, convId, agentName, kind}`) for every conversation in `state.pending` and `{t:'approval'}`, and the full requests of a conversation in its subscription snapshot.

## In the page

Each pending request is shown as a card (`web/src/lib/PermissionCard.svelte`) above the message box, and also in the team map view. The sidebar shows a count next to any conversation with requests waiting for an answer. Because `state` carries every open request (`App.state()`), a tab that reconnects sees approvals in conversations it does not have open (the page keeps them in `store.pending`, `web/src/lib/store.svelte.ts`).

- **Who is asking.** Both kinds of card name the agent (`displayName(request.agentName)`), and the card's accessible label is "Permission request from X" or "Question from X". So the person always knows which agent is asking, even for a sub-agent's request.
- **Focus.** A new card is an `alertdialog` and takes keyboard focus when it appears (`onMount`), unless the person is typing: a key pressed in the last 1.5 seconds, text in the field that has focus, or focus already on another card. Focus goes to the card itself, not to its Allow button, so a stray Enter answers nothing.

- **Permission card:** the agent's name and Claude Code's `title`, or else a fixed phrase for common tools ("wants to run a command", "wants to write a file", "wants to edit a file", "wants to edit a notebook", "wants to read a file", "wants to fetch a web page", "wants to search the web"), or "wants to use <tool>" for any other (an MCP tool's `mcp__` prefix removed and `__` shown as " · "), with the target from `toolLine()` underneath when there is no title. A shell command is shown in full, with "In <folder>" when the program gives its working folder (Codex). A file change (Claude Code's Edit, Write and NotebookEdit, Codex's `apply_patch`) is drawn as a diff: each file's path, `+added −removed`, and its lines marked `+` and `−` as well as coloured, folded at 24 lines with "Show all N lines" (see [Web components](Source-Web-Components.md#diffts-and-diffviewsvelte)); a Codex `grantRoot` adds "Also asks to write anywhere in <folder> for the rest of this session.". A Write's text is drawn plain, as the file's new content, with "Replaces the whole file if it already exists.". Nothing is cut silently: a line over 1000 characters is shortened around its first difference with "…N characters left out…" marks, lines past 2000 are counted ("Show the first 2000 of 5000 lines"), and then a line above the buttons says "Not all of this change is shown here. Show details has all of it."; Show details (the raw input) is there for every file change. Hidden characters (direction controls, zero-width and other invisible characters, control characters) in the title, the paths, the lines, a command, its folder or the `grantRoot` folder are drawn as marks such as ⟨U+202E⟩, and the card says "This change contains hidden characters, shown as ⟨U+…⟩." (or "This command contains …"). Other input sits behind "Show details". Claude Code's description, if any, appears below. The buttons are **Deny**, **Deny with a note…**, **Allow**, and **Don’t ask again…** when the backend offers a standing rule and the device may choose it.
- **Question card:** headed "<agent> asks", then each question with its options as buttons (one choice, or several when `multiSelect`, marked "choose any"), plus a "Something else…" box for a typed answer. With **one question and one choice, a click on an option is the answer**. Otherwise **Answer** is enabled once every question has a choice or typed text; Enter in a "Something else…" box answers too. Each answer is sent as the chosen labels and typed text joined with ", ". **Don't answer** sends `deny` (on an `ask_person` card its title says the lead is not woken).
- **Keyboard:** the number keys 1-9 pick an option of the question that holds focus, or of the first unanswered one when focus is on the card itself; a single choice then moves focus to the next question (or to **Answer**), a multi-select question keeps it. Each option shows its number and has `aria-keyshortcuts`; the card is described by "Keys 1–n choose". Keys typed into a text box are text. After answering, focus goes to the message box (`#message`).
- **Phone:** on a touch screen the options and buttons are at least 44 px high, the key numbers are hidden, and a question card scrolls inside itself within half the screen height, so the message box stays in view.
- **Screen readers:** the dock's polite live region reads "<agent> asks: <question>" when a question arrives, also when the card does not take focus.
- **Approval panels.** **Don’t ask again…** opens a panel with scope and coverage. The panel
  takes focus and Enter by itself has no effect there. The note field accepts Enter to deny and
  Shift+Enter for a line break. Escape closes either panel and restores focus to its button.
- The page removes the card as soon as the person answers, without waiting for `permission_resolved`.

The settings choose the permission mode in plain words (the text is in `web/src/lib/text.ts`); with bypass selected the page warns that every agent can run any command and change any file without asking.

`inherit` leaves the choice to each program's own settings, so the page names the programs the saved teams run on (`askWords()` in `text.ts`, fed by `askPrograms()` in `web/src/lib/settings/logic.ts`, which leaves out the test program): "As set in Claude Code" when every team runs on Claude Code (or no program is known), "As set in Codex" when every team runs on Codex, and "As set in each program" when the teams use more than one (0.3.0). The short form under the message box is "Claude Code settings", "Codex settings" or "Each program’s settings". Before 0.3.0 it always said "As set in Claude Code".

## Masthead's own tools skip the person

Masthead's team tools (`send_message`, `spawn_agent`, …) never reach the person. Claude Code shows them as `mcp__masthead__…` and `canUseTool` allows them at once; Codex calls them as dynamic tools, which need no approval. They only act on the team, and every call is checked by the `Conversation` (see [Team rules](Team-Rules.md)).

## The main assistant's questions (`ask_person`)

Since 0.3.0 the lead asks the person through a Masthead team tool, the same on Claude Code (as
`mcp__masthead__ask_person`) and Codex (a dynamic tool). The design and what happened before are in
`docs/plans/0.3.0/answer-choices.md`.

- **The tool** (`askToolDef()` in `server/core/ask.ts`, added for the lead in `teamToolDefs()`): 1 to 4
  questions, each with 2 to 6 options (`label`, optional short `description`) and optional
  `multiSelect`. Its description says to use it instead of ending a message with a question, and to
  end the turn unless other work does not depend on the answer. There is no line for it in the
  lead's prompt. `readQuestions()` checks the input again (the same label twice, the same question
  text twice and empty texts are refused with an `Error:` the model reads).
- **It does not block.** `Conversation.ask()` stores the question as the conversation's one open
  question (`openAsk`; a new one replaces it, its card closing), tells the app (`askOpened`) and
  returns at once: "Shown to the person as a card. Their answer arrives later as their message: end
  your turn now unless you have other work that does not depend on it." The lead is idle while the
  person thinks: no Stop button, no keep-awake hold, no time limit.
- **The card** is a `PermissionRequest` of kind `question` with `toolName: 'ask_person'`, the
  question's id as its id (`App.askOpened()`), so everything above applies: the dock, the badge, the
  roles, `permission_resolved` to every tab. Its pending entry holds no backend promise.
- **Answered:** `answerPermission()` resolves it into `Conversation.answerAsk()`, which sends the
  answer as **the person's message to the lead** through `userSend()`: one line per question,
  `Which database? → Postgres` (`answerMessage()`; a question left out reads "(no answer)", a typed
  answer is cut at 4,000 characters). The stored `user` item also carries `answers:
  [{question, answer}]`, which the page shows under **Your answer**.
- **Not answered** (`deny`): `dismissAsk()` closes it, adds the notice "You closed the question
  without answering." and starts no turn. The next thing an agent or Masthead delivers to the lead
  begins with "[The person closed your question without answering.]", once (`askDismissed`, saved).
- **Still open** when a helper's report or message wakes the lead: what is delivered begins with
  "[Your question to the person is still open; their answer will come as their message. Do not ask
  it again.]".
- **The person writes instead:** any message from the person to the lead closes the open question
  (its card goes) and clears a pending dismissal note; their message is the answer.
- **Stopping and restarting:** stopping the lead, `cancelPermissions()` and `App.shutdown()` leave
  it open. It is saved in `conversation.json` (`ask`, optional, format 2), and at start the app
  shows its card again; an answer then reaches the lead's resumed session. Deleting the conversation
  removes the card.
- **Permission modes:** Masthead's own tools never reach the person, so `ask_person` works the same
  in every mode, including bypass, and `autoAllowPending()` never answers a question.
- **In the chat:** the tool call is drawn as the question with its options
  (`web/src/lib/transcript/QuestionItem.svelte`); **Waiting for your answer** is hidden while a
  question card is open and never points at a question asked with a card (`openQuestion()` in
  `web/src/lib/progress.ts`).

A question the lead writes in plain text gets no buttons: lists before a closing question are often
summaries rather than choices, and a wrong one-click answer is worse than typing (the design doc says
more). **Waiting for your answer** keeps such a question findable.

## Folder startup review

[Folder startup review](Folder-Startup-Review.md) describes the check before a program opens a
session, the local and full device roles, and the saved folder fingerprints.

## Who can ask questions

Only the main assistant may ask the person: only it gets `ask_person` (`teamToolDefs()`; `Conversation.ask()` refuses anyone else), the runtime sets `canAskPerson` in the session spec for it alone (`server/runtime/agent.ts`, used by Codex's `request_user_input` path), and Claude Code's `AskUserQuestion` is disallowed for every agent (`session.ts`). Helpers are told to ask the agent that started them instead. Tool permission requests, however, can come from any agent, and the request names the agent so the person knows who is asking.

## Related pages

[server/app/app.ts](Source-App.md) · [Remote access](Remote-Access.md) · [Browser/server protocol](Browser-Server-Protocol.md) · [Configuration and settings](Configuration-and-Settings.md) · [Security model](Security-Model.md) · [Safety model](Safety-Model.md)
