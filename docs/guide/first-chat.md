# Your first chat

[Back to the guide](README.md)

1. Run `masthead open` (or use its entry in your app launcher). Your browser opens on Masthead.
2. A new chat shows **What are we working on?** If you are in another chat, choose **New chat** at
   the top of the chat list.
3. Under the message box, press **Folder** and choose the folder to work in.
   **Agents can read and change files in this folder.** Pick the project folder, not your whole
   home folder. A chat keeps its folder; to work somewhere else, start a new chat.
4. If you have more than one team, a **Uses …** button (for example **Uses Claude**) next to the
   folder shows which team this chat will use. You
   can change it before you send the first message. See
   [Teams and agent programs](teams-and-agent-programs.md).
5. In the box that says **Ask for anything**, write what you want in your own words. **Explore this
   folder**, **Fix failing tests** and **Draft a README** add an example to the draft. You can edit the
   example before sending, and any text you already wrote stays in the box. Type `/` at the start for
   the agent's commands, or `@` to name a file in the folder. See
   [Commands and files in the message box](commands-and-files.md).
6. Press the **↑** button (**Send**), or Enter.
7. The answer appears under the assistant's name. While it works you see **Working…** or **Thinking…**.

## When a folder has startup settings

Before an agent starts, Masthead checks for settings in the working folder and in the parent folders
its program uses. A folder can tell an agent program to run a hook, connect to a service or allow a
command. **Review this folder before starting** shows the startup settings Masthead found, with the
file and command or rule where it can read them. A folder with no settings to review opens without a
card.

- Choose **Start** and confirm to start the work that was waiting. Masthead remembers the reviewed
  contents for that folder and program. An added or changed item asks again.
- Choose **Don't start** to leave the agent stopped. You can send again later, or choose a different
  folder for a new chat. If a startup file could not be read safely, fix it and send again.
- You can answer on this computer or from a device with permission to do everything. A mixed team
  may show a second review when it first starts an agent on its other program.
- When you upgrade, Masthead remembers the settings currently used by saved chats. Those chats can
  carry on. New or changed items still need a review.

Masthead asks Codex to read its project settings before it opens a thread. A file Codex cannot
read appears on the card and needs to be fixed before starting. Starting Codex with a Masthead
permission mode that chooses a sandbox can mark the folder as trusted in your own Codex settings,
including for Codex outside Masthead.

## While it works

- **You can add to it.** Type in the box ("Add to what … is doing") and send: the main assistant
  reads it at its next step.
- **It may ask for permission.** A **Permission request from …** card appears above the message
  box. Choose **Allow** for this request, **Deny**, or **Deny with a note…** to tell the agent what
  to do instead. You can write up to 500 characters.
- **You can accept a standing rule.** When available, **Don’t ask again…** shows what it will cover
  and how long it lasts. A Claude Code rule applies to this agent until it stops or restarts. A
  Codex thread rule applies to this agent until Codex or Masthead restarts. Codex may also offer a
  separate choice that saves a rule for every Codex session on this computer, including those outside
  Masthead. Standing rules need this computer or a paired device with full control.
- **It may ask you to choose.** See [When the main assistant asks you](#when-the-main-assistant-asks-you)
  below. Chats waiting for you are marked **Needs your answer** in the chat list.
- **You can see what it changed.** When an agent edits or writes a file, its line in the chat says
  so, for example **Edited src/app.ts (+14 −1)** or **Wrote notes.md (38 lines)**. Click the line to
  see the change: removed lines are marked **−** and added lines **+** (and coloured). A card asking
  to change a file shows the same view, so you can read the change before you press **Allow**. A
  long change shows its first lines and a **Show all … lines** button. A very long line is
  shortened around the part that changes, marked **…N characters left out…**, and a very long file
  shows its first 2000 lines. When anything is shortened or left out, the card says so; press
  **Show details** to read all of it. Writing a whole file shows the file's new text, and the card
  says it replaces the file if it already exists. A command shows as the command itself, with the
  folder it runs in when the agent program says.
- **Hidden characters are shown.** Some characters are invisible, or change the direction text
  reads in, and could make a file name or a line look like something else. Masthead shows each one
  as a mark such as **⟨U+202E⟩**, and the card says the change or command contains them.
- **It may bring in helpers.** See [Helpers and the team](helpers-and-team.md).
- **To stop**, press the **■ Stop** button, which takes the place of **↑** while the main
  assistant is working and the box is empty. **Stop all** also stops every helper.
- **Closing the browser tab stops nothing.** The work carries on and the page catches up when you
  come back. Stopping Masthead itself (`masthead stop`) stops the work.

## When the main assistant asks you

When the main assistant needs you to decide, it shows a **Question from …** card above the message
box, with its choices as buttons. The card stays there, above the box, until you answer, however
much the chat moves on; the question also stays in the chat.

- **One question:** click your choice. That is the answer.
- **Several questions, or "choose any":** pick for each, then press **Answer**.
- **None of the choices fits:** type in **Something else…** and press Enter (or **Answer**).
- **On a keyboard:** the number keys pick the choices (1 for the first, and so on).
- **You would rather write:** just type in the message box. Your message is the answer and the
  card goes.
- **Don't answer** closes the card. The main assistant is not woken for it; it is told the next time
  it hears from a helper or from you.

Your answer appears in the chat as your message, under **Your answer**, and the main assistant
carries on from it. While it waits for you it is not working: nothing keeps running, and the card is
still there tomorrow, even after Masthead or the computer restarts.

When the main assistant writes a question in plain text instead, a **Waiting for your answer**
button above the message box takes you to it once other messages have pushed it up the chat;
answer by typing.

## When to ask you

In the settings (⚙ at the foot of the chat list), **When to ask you** chooses how often agents ask
before they act:

| Choice | Meaning |
|---|---|
| **As set in Claude Code** | Follows your own Claude Code settings (the default). It reads **As set in Codex** when your teams use only Codex, and **As set in each program** when they use both |
| **Always ask** | Asks before anything that needs permission |
| **Ask, except for file edits** | Edits files in the folder without asking |
| **Decide automatically** | Lets the program decide what is safe |
| **Never ask (risky)** | Every agent can run any command and change any file without asking |

## Managing chats

- Your chats are listed on the left. **Hide chats** and **Show chats** fold the list away.
- To find one, type in **Search chats** at the top of the list, or press **Needs you** or **Working**.
- To rename a chat, click its title at the top of the page (**Rename**), or choose **Rename** in the
  **⋯** menu beside it.
- **Delete chat** asks **Delete?** once more before it removes it.
- To copy an answer, save a chat as a file (**⋯** → **Export as Markdown**) or move around with the
  keyboard, see [Finding chats, copying, exporting and keyboard shortcuts](finding-copying-and-shortcuts.md).
