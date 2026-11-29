# 0.3.0: clickable answer choices

Written 2026-11-28 by quebec, for 0.3.0-beta.1. Background: 0.2.1 Nitro finding 6 ("the main
assistant's questions got buried; the person pasted them back") and its Deferred list
(`docs/plans/0.2.1/README.md`).

**Status:** built on `work/choices`. The lead (alpha) accepted the design with changes, applied
below: storage stays at format 2 (optional fields only, as `leadCut` and `autoCompact` were added);
no protocol bump; a dismissed question is mentioned to the lead with its next delivery; the tool
description tells the lead to end its turn. How it works now: `docs/wiki/Permissions-and-Questions.md`.

## What happens today (branch `next`, 51e1063)

**(a) Claude Code's own question tool, `AskUserQuestion`.** Only the lead may use it
(`server/backends/claude/session.ts:199` disallows it for every other agent). Its call reaches the SDK's
`canUseTool` (`session.ts:257-270`), becomes a `PermissionAsk` of kind `question`, and
`App.askPermission()` (`server/app/app.ts:243`) shows it as a card above the message box
(`web/src/App.svelte:210`, `web/src/lib/PermissionCard.svelte`): options as buttons, multi-select, a
"Something else…" box, **Answer** and **Don't answer**. The answer goes back as `updatedInput.answers`. Tried on
real Claude Code 2.1.332 with Haiku 5.5 in a throwaway folder (SDK 0.3.332):
- `default`, `acceptEdits` and `bypassPermissions` all call `canUseTool` for it (bypass too, although the
  SDK warns that it would not), and the model receives "Your questions have been answered: …".
- `CLAUDE_CODE_USER_DIALOG_TIMEOUT_MS=8000` with a 20 s answer: still answered, so the 5-minute
  "dialog expiry" for remote clients does not apply to an SDK host.
- While it waits, the lead's turn stays open: the lead shows as working, the keep-awake hold stays on,
  and the Stop button replaces Send.
- **A restart loses it.** The request lives only in `App.pending` (memory); the process is killed, the
  card disappears, and the transcript keeps a tool line "Asking you a question" with no answer.

**(b) Codex's `request_user_input`.** Handled in `server/backends/codex/index.ts:706-717` as a question
card too (single-select only; `isOther`/`isSecret` ignored). But **Codex does not call it in a Masthead
thread**: Masthead runs Codex in its Default collaboration mode, where the tool is off
(`codex features list` on 0.172.0: `default_mode_request_user_input  under development  false`). Tried
on real Codex 0.172.0 with gpt-6-luna through Masthead's own `CodexBackend`: asked to use
`request_user_input`, it ended the turn with an empty answer and no request. The same thread did call a
Masthead dynamic tool `ask_person` that returned at once (see below). Codex's newer non-blocking
questions (`agentMessage.questions`, `send_message_to_user_async`) are also "under development" and off.

**(c) A question written as plain text.** Shown as text. Since 0.2.1, **Waiting for your answer**
(`web/src/lib/transcript/AnswerMarker.svelte`, `openQuestion()` in `web/src/lib/progress.ts:99`) appears
above the message box when the lead's text ended with "?", more came after it, and the person has not
written since; a click scrolls to the question. Answering means typing.

## The design

### One route on both programs: a Masthead tool `ask_person`, non-blocking

The lead (only the lead: `canAskPerson`) gets a team tool `ask_person`, defined once in
`server/core/tools.ts` and bound by each backend as it binds the others (Claude Code: in-process MCP;
Codex: dynamic tool). Claude Code's own `AskUserQuestion` is disallowed for every agent, so there is one
way to ask on both programs.

- **Input:** `questions`: 1 to 4, each `{question, options: 2-6 × {label, description?}, multiSelect?}`.
  The page always adds a free-text "Something else…" box.
- **Description** (one sentence of "when", one of "then stop"): "Ask the person to choose: they see
  your options as buttons and can also type their own answer. Use it instead of ending a message with
  a question. The answer arrives later as their message: end your turn unless you have other work
  that does not depend on it."
- **It returns at once** with "Shown to the person as a card. Their answer arrives later as their
  message: end your turn now unless you have other work that does not depend on it." Nothing blocks, so: no tool time-outs on either program; the lead is idle while the person
  thinks (no keep-awake hold, no Stop button, helpers' reports are handled as usual); and the question
  **survives a restart**, because it is saved with the conversation, not held by a process.
- **Permission modes:** Masthead's own tools never reach the person (Claude Code: `canUseTool` allows
  `mcp__masthead__…`; Codex: dynamic tools need no approval), so it behaves the same in every mode,
  including bypass. `autoAllowPending()` already never auto-answers questions.
- **The card:** the open question is registered as a `PermissionRequest` of kind `question` with
  `toolName: 'ask_person'`. Everything the page already does for questions applies unchanged: the card
  pinned in the dock above the message box (desktop and phone), the badge in the sidebar and for tabs not
  subscribed to the conversation (`approval` summaries), the read-only device gate, and focus on arrival.
- **Answering:** the existing `{t:'permission', requestId, decision, answers}` message. For an
  `ask_person` request the server does not resolve a backend promise: it closes the question and sends
  the answer **as the person's message to the lead**, through `Conversation.userSend()`, so it is stored
  and delivered like anything they type. Its text is readable on its own and by the lead:
  `Which database? → Postgres` (one line per question; several picks and typed text joined with ", ").
  The stored user item also carries `answers: [{question, answer}]` so the page can show it as an answer.
- **Don't answer** (the card's second button, `decision: 'deny'`) closes the question and starts no
  turn; the transcript gets the notice "You closed the question without answering." So that the lead
  does not wait for ever, the next thing delivered to it (a report, an agent's message) begins with
  "[The person closed your question without answering.]", once. If the person types instead, their
  message is the answer and no line is added.
- **Still open when the lead is woken** (a helper's report while the person has not answered): what
  is delivered begins with "[Your question to the person is still open; their answer will come as
  their message. Do not ask it again.]".
- **A question closes** when it is answered or dismissed, when the person sends the lead any other
  message (they answered in their own words), or when the lead asks a new one (one open `ask_person`
  question per conversation; the new one replaces it). Stopping the lead or a restart does not close it.
  Masthead shutting down does not deny it (`App.shutdown()`), and `cancelPermissions()` skips it.

### Prompt

No new line in the lead's prompt. The tool description carries the "when" in one sentence ("Use it
instead of ending a message with a question"), and only the lead has the tool. On Claude Code the lead
loses `AskUserQuestion`'s much longer description, so the net prompt is shorter.

### Plain-text questions: no quick-reply buttons

Left out. A list just before a closing question is as often a summary of what was done ("1. fixed X
2. added Y. Anything else?") as a set of choices, and "A or B?" splits wrongly ("fix it or not?",
"keep going or stop here and write the docs?"). A wrong button sends a wrong instruction in one click,
which is worse than typing. With `ask_person` the lead has a reliable way to offer choices, and the
existing **Waiting for your answer** keeps plain-text questions findable. It is hidden while a question
card is open (the card is the better pointer).

### The card

- **One click:** a single question without multi-select is answered by clicking an option. Several
  questions, multi-select or typed text: pick, then **Answer**.
- **Keyboard:** number keys 1-9 pick an option of the question that holds focus (the first unanswered one
  when focus is on the card itself); each option shows its number and has `aria-keyshortcuts`. Not while
  typing in the text box. Enter in the text box answers when every question has an answer.
- **Focus:** as today, the card takes focus on arrival unless the person is typing; after answering or
  dismissing, focus goes to the message box. A polite live region in the dock announces "Alpha asks: …"
  when a question arrives, also when focus stays where it was.
- **Phone:** options at least 44 px high (`pointer: coarse`), the card scrolls within at most half the
  screen height so the message box stays visible.
- **In the chat afterwards:** the `ask_person` tool call is drawn as the question with its options; the
  answer is drawn as the person's message headed "Your answer", one line per question. A question that
  was dismissed or replaced is simply followed by whatever came next.

### Devices

`read` cannot answer (the server already refuses `permission` from it; the card shows no buttons). `approve`
may answer, as it may answer every approval and the program's own question card today, including the
typed "Something else" (`docs/wiki/Remote-Access.md` role table; `server/remote/authorise.ts` APPROVE).

### Codex's own `request_user_input`

Kept as it is, for a person whose Codex configuration turns it on: it still shows the blocking card.
Not in scope: its `isOther`/`isSecret` flags.

## Format changes

- **`conversation.json` stays format 2** (the lead's decision, following `leadCut`, `keepAwake` and
  `autoCompact`): new optional `ask` (the open question: `{id, agentId, questions, ts}`) and
  `askDismissed`. A 0.2.x Masthead reading the file ignores them: a waiting card is not shown there
  (the question stays in the chat). Test: a real 0.2.1-beta.1 conversation, made by that version's own
  code on the fake backend (`test/fixtures/v0.2.1`), loads unchanged and can then ask.
- **Transcript items:** a `user` item may carry `answers: Array<{question, answer}>`; its `text` says
  the same in words, so older pages and versions show it as a plain message.
- **Page protocol:** no new message and `PROTOCOL_VERSION` stays 2; the only change is that optional
  item field, listed in `docs/wiki/Browser-Server-Protocol.md`. A page from before the update shows
  the card with its "Don't answer" button (which dismisses) and the answer as plain text.

## Files

`server/core/tools.ts` (the tool), `server/core/conversation.ts` (`ask`, `answerAsk`, `dismissAsk`,
closing on a person's message, `toStored`/`restore`), `server/app/app.ts` (pending entry, answer path,
shutdown and cancel skip it, restore), `server/backends/claude/session.ts` (`AskUserQuestion` disallowed
for all), `server/backends/claude/mcp.ts` (arrays and objects in tool schemas: today they reach Claude
Code as "any"), `server/backends/fake/` (`[[ask]]`, `[[ask-several]]`), `server/core/ask.ts` (new: the
tool, checks, wording), `server/storage/store.ts`, `shared/protocol.ts`, `shared/toolline.ts`; `web/src/lib/PermissionCard.svelte`,
`web/src/lib/transcript/QuestionItem.svelte` (new), `UserItem.svelte`, `Transcript.svelte`,
`AnswerMarker.svelte`, `progress.ts`, `tools.ts`, `App.svelte` (live region), `text.ts`.

## Tests

- Unit: the tool only for the lead and its schema; ask → card; answer → user item with `answers` and the
  text delivered to the lead; dismiss → notice, nothing delivered; a typed message closes it; a new ask
  replaces it; stop, `cancelPermissions` and shutdown keep it; save → restore → the card is back and an
  answer reaches the lead; a read device is refused; a real 0.2.1 conversation loads; zod schema for
  arrays and objects (`test/ask.test.ts`).
- Page (vitest): one click answers a single question; multi-select and several questions need Answer;
  number keys; typed text; the "Don't answer" title; read-only shows no buttons; focus to the message
  box; the answer and question drawn in the transcript (`web/test/ask-card.test.ts`).
- Browser (`test/ui.e2e.mjs`, fake backend): ask, click, free text, multi-select, keyboard, phone layout.
- Live: real Claude Code (Haiku) lead asks with `ask_person` and gets the answer; real Codex the same.

## Open questions

1. Settled by the lead: format 2, no protocol bump.
2. One click sends a single-select answer at once, with no confirm. A mis-click is corrected by typing.
3. A typed message to the lead closes the open question even if it was about something else; the lead
   can ask again.
