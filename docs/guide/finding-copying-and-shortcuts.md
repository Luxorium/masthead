# Finding chats, copying, exporting and keyboard shortcuts

[Back to the guide](README.md)

## Finding a chat

Once you have a chat, a **Search chats** box sits at the top of the chat list.

- Type a few words. The list keeps only the chats whose title or folder holds every word, in any
  order. Capitals and accents do not matter: "cafe" finds "Café".
- **×** (**Clear search**) or Esc empties the box.
- Under the box, **Needs you** shows only the chats with a question or permission request waiting for
  you, and **Working** only the chats where an agent is working. The number beside each says how many
  of your chats that is. Press it again to turn it off. Only one can be on at a time, and it works
  together with the words in the box.
- When nothing matches, the list says **No chats match.** Press **Show all chats** to clear the search
  and the filter.

### Words inside messages

Once you type two letters or more, Masthead also looks for them inside the chats' messages, a moment
after you stop typing. Chats found this way, and not already in the list by their title, show below it
under **In messages**: the chat's title and a bit of the message around your words. While it looks,
and nothing matched a title, the list says **Searching messages…**.

- Every word you typed must be in the same message, in any order and any capitals. Accents count
  here: "cafe" does not find "Café" inside a message.
- It searches your messages, the agents' answers, and the tasks, reports and messages between
  agents, in the main chat and in each helper's chat. It does not search the agents' thinking or tool
  calls.
- It looks at the newest 400 entries of each chat and of each helper's chat, up to 2 MiB per transcript.
  Tool calls and thinking count among them, so in a busy chat that is fewer messages.
- It shows at most 20 chats, newest first, with one message each: the most recent that matches,
  looking in the main chat first.
- **Needs you** and **Working** apply to these chats too.
- When it stopped early (it found 20 chats, reached a byte or time limit, or you have very many), it says **There may be more. Add
  a word to narrow the search.**
- Press a result to open its chat (the helper's chat, if the words were there). If the message is
  among the newest ones the chat shows when it opens, Masthead scrolls to it and highlights it. Otherwise
  it tells you to use **Show earlier** to find it.
- **No chats match.** shows only once the message search has found nothing too.
- It needs a connection to the computer. It only reads your saved chats: nothing is stored or changed,
  and your words are not written to any log.

## The number in the browser tab

While questions or permission requests wait for you, the browser tab's title starts with how many,
for example **(2) Fix the tests · Masthead**. It counts every chat, not only the one on screen: the
same numbers as the badges in the chat list. Over 99 it shows **(99+)**.

That is all it does: no sound, no pop-up notification and nothing for you to allow.

## Copying an answer

Under each answer from an agent there is a **Copy** button. On a computer it shows when you point at
the answer or reach it with Tab; on a phone or tablet it is always there.

- It copies the answer as the agent wrote it, in Markdown (with its `**`, `#` and code marks), ready to
  paste into a document or another chat.
- The button says **Copied** for a moment.
- If the browser does not let Masthead copy, it says **Couldn't copy**. Select the text and copy it
  yourself instead.

Code blocks in an answer have their own **Copy** button, which copies only the code. It too says
**Couldn't copy** when the browser refuses.

## Exporting a chat

To keep a chat as a file, press **⋯** (**Chat options**) next to the chat's title and choose
**Export as Markdown**. While Masthead gathers the older messages the menu says **Preparing…**. Then
your browser downloads a `.md` file named after the chat, to where it saves downloads.

- It exports the chat on screen. If you opened a helper's chat, you get that helper's chat, and the
  file name ends with its name, for example `Fix the tests - Bravo.md`.
- Every device that can read the chat can export it, also one that may only read.
- **Rename** in the same menu shows only on devices that may change things.
- Stay on the chat until the download starts. Opening another chat, or a helper's chat, cancels the
  export: nothing is saved. Choose **Export as Markdown** again when you are back.

The file holds:

- the chat's title, its folder, when it started and when you exported it;
- your messages and the agents' answers in order, as they were written (code included), with a
  heading each time the speaker changes ("You", "Alpha"…);
- questions an agent asked you on a question card, under "Alpha asked you" (with the agent's name),
  one line per question with its choices, for example "Which colour? (Teal, Red)";
- your answers to question cards, under "Your answer", one line per question;
- each tool call as one line, such as "Read `notes.md`", with "(failed)" when it failed;
- tasks, reports and messages between agents, under headings such as "Asked by Alpha", "Bravo
  finished" and "Bravo says";
- notices, as quoted lines; problems start with "Problem:".

It leaves out:

- the agents' thinking;
- pictures: a line says how many were left out, for example "(2 pictures, not included)";
- what a tool was given and what it gave back (only its one line is kept).

A long chat is loaded in full first. If that takes more than 20 seconds, or the connection drops, the
file holds what was loaded and says at the top: "Earlier messages could not be loaded, so this file
starts later in the chat."

## Keyboard shortcuts

Press **?** to see the list (**Keyboard shortcuts**). A phone or tablet has no **?** key: open the list
from **Settings → Keyboard shortcuts → Show keyboard shortcuts** instead. Esc, **×** or a click
outside closes it.

| Key | What it does |
|---|---|
| **?** | Show this list |
| **/** | Search chats |
| **j** | Next chat |
| **k** | Previous chat |
| **m** | Go to the message box |
| **↑** | In an empty message box: bring back your last message |
| **Esc** | Leave the message box, or close a list, menu or panel |
| **1–9** | On a question card: choose that answer |

- **Single keys work when you are not typing.** After writing in a box, press Esc to leave it first.
- They do nothing while you hold Ctrl, Alt or Cmd, inside a menu or another control with arrow keys
  of its own (such as the team panel's list of helpers), on a question or permission card, or while
  the settings or another window is open.
- **j** and **k** go down and up the chat list and stop at the ends. With no chat open, they open the
  top one. While a search or filter is on, they move only through the chats it shows. You can keep
  pressing them.
- **/** shows the chat list if it is hidden and puts the cursor in **Search chats**.
- **m** puts the cursor in the message box, closing the chat list or the team panel if it covers it.
- **↑** puts the last message you sent in the chat on screen back into the empty box, to change and
  send again. It does not send it. It skips your answers to question cards and brings back the last
  message you typed.
- **Esc never stops work.** No key stops, deletes or approves anything. In the search box, Esc first
  clears the search.
- On a keyboard that types another alphabet, the keys where J, K and M are still work.

### Turning single keys off

If the single keys get in your way, for example with a screen reader or voice control, open the list
and untick **Use single-key shortcuts**. The choice is kept in this browser, on this device. **↑** in
an empty message box and **Esc** still work, and so do the number keys on a question card (they
belong to the card and only work while it has the keyboard).
