# Commands and files in the message box

[Back to the guide](README.md)

> New in 0.3.0.

The message box can show two lists as you type: the commands the agent program can run (type `/`),
and the files in the chat's folder (type `@`).

## Commands: type /

1. Type `/` at the very start of the message box. A list, **Commands**, opens just above the box.
2. Keep typing to narrow it down. Each row shows the command, what to type after it (if anything)
   and what it does.
3. Choose one: move with the arrow keys and press Enter or Tab, or click or tap it. The command goes
   into the box with a space after it, so you can add words.
4. Send the message as usual. It is sent exactly as you typed it.

Enter on a command you have typed out in full sends it at once. Esc closes the list and leaves what
you typed. A message that starts with a path such as `/home/me/notes.md` or `/tmp`, or with any `/word`
that is not a command, is sent as ordinary text.

What the list holds:

- **/compact**, **Tidy the team now: archive finished helpers and free up memory**, which is
  Masthead's own. It is there when you write to the main assistant in a chat that has started. See
  [Tidying a long chat](tidying-a-long-chat.md).
- The commands and skills of the agent program you are writing to. They take a moment to appear;
  until then the list says **Looking for more commands…**.

When you write to a helper directly, the list is the one of that helper's program. In a team that
uses both Claude Code and Codex, it can differ from the main assistant's.

### On Claude Code

The list shows your own commands and skills, your project's and your plugins', and four of Claude
Code's own:

- `/init` and `/code-review` (also `/review`) run as a normal reply. Anything they want to change
  goes through the usual permission requests.
- `/context` and `/usage` (also `/cost` and `/stats`) only report. They use none of your plan.

To find the list, Masthead starts Claude Code briefly in the chat's folder and sends it nothing, so
it costs nothing. It runs none of your hooks and starts none of your connected services, so commands
from connected services are not in the list. They still work when you type them.

A skill or command you add while a chat is running appears after the list refreshes. If the list
is temporarily unavailable, reopen it after a few seconds to retry. Masthead asks you to retry a
command or skill it cannot check. Paths like `/home/me/notes.md` still go through as chat. An agent
that is already running learns of it when it next starts. Until then it may say it does not know it.

### On Codex

Codex runs skills, written as `$name`. Type `/` as above: choosing a skill puts `$name` in the box.
The list shows your own skills and your project's, only those that are switched on. A `/` at the
start means nothing special to Codex. If Codex is not running yet, opening the list starts it.

## What is not passed on

Masthead keeps the team in its own hands: it sets each agent's model and thinking time, decides what
agents may do, and starts every helper itself. So most of the agent program's own commands are not
passed on. If you send one, nothing is sent: your text goes back into the box and one line says why,
for example "/login isn’t available in Masthead. Sign-in, plans and billing stay in the agent program
itself."

Not passed on:

- changing the model, thinking time or speed (change them in Masthead's settings);
- permissions and the program's own settings (change them in Masthead's settings);
- signing in, plans and billing (do these in the program itself);
- the session itself, such as clearing, resuming or renaming it (Masthead looks after it);
- starting other agents, or scheduling work for later;
- commands that need the program's own screen, such as its help or its theme;
- commands that change this computer's setup, such as installing an add-on (run these in the
  program itself);
- **/compact** sent to a helper, or with a picture (send it on its own to the main assistant);
- `/code-review` with `ultra` (a paid review in the cloud) or `max` (Masthead has no such level);
- the program's other commands and skills, including ones a later version adds, until Masthead
  has checked them;
- on Codex, Codex's own skills.

Your own commands and skills are always passed on. If one has exactly the same name as one of the
program's own, the program runs its own, so Masthead treats it as that one.

## Files: type @

1. Type `@` at the start of a word, anywhere in your message. A list, **Files in this chat’s
   folder**, opens.
2. Type part of the file's name. The letters only need to be in order: `@rdme` finds `README.md`.
   Each row shows the file's name and the folder it is in.
3. Choose one as with commands. The path goes into the box, for example `@docs/plan.md`.

While it looks, the list says **Looking…**. It says **No matching files** when nothing matches, and
**More files match: keep typing to narrow it down** when there are more than it shows (at most 50).
Esc closes the list and leaves the `@` text as you typed it.

Which files: those in the chat's folder and the folders inside it (for a new chat, the folder chosen
under the box). In a project kept with git, files that git ignores are left out. Elsewhere, folders
such as `node_modules`, `.git`, `dist` and `build` are skipped. Masthead only looks at the names: it
never opens a file, and never lists anything outside the folder. Type a relative path such as
`@docs/plan.md` to search by path. The folder sets the scope of suggestions. Agent permissions
still control other file access.

What the agent does with it:

- **Claude Code** reads the file as part of your message.
- **Codex** sees the path as plain text and can open the file itself.

## On a phone or a small window

The lists work the same way; tap a row to choose it. Each row is large enough to tap. If a question
card is open above the message box, the list opens between the card and the box and is shorter, so
both stay in view. A device that may only read, or only answer approvals and stop work, has no
message box, so it has no lists either.
