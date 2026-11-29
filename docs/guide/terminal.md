# Chat in a terminal

Run `masthead` from an interactive terminal, or use `masthead chat`. Masthead opens a new chat
in your current folder. Type a message and press Enter. The chat appears in the browser too
when you open Masthead with `masthead open`.

## Choose a folder, team or chat

- `/new` starts over in the folder where you ran Masthead. Use `/new some folder` to choose another
  folder. Paths with spaces work as written. Relative paths start from the folder where you ran
  Masthead, and `~` starts from your home folder.
- `/profiles` lists the saved team profiles and their tiers. Enter `/profile N` to choose a profile
  for the new chat. This choice leaves the default profile in Settings as it was.
- `/history` lists saved chats. Enter `/resume N` with a displayed number to continue one.
- `/team` lists agents and their status, including helpers waiting without a working place.
  Enter `/agent NAME` or `/agent N` to read and message a helper. Enter `/lead` to return to
  the main assistant.
- `/transcript` shows the messages already loaded in this view. Use `/older` to load an earlier
  page, or `/details N` to read the input and result of a numbered tool call.

## Answer requests

Masthead assigns each open request a number. Use `/pending` to list requests in this chat,
or `/review N` to read one in full. On small terminals, press Enter for the next page or
type `q` and press Enter to return.

- For a permission request, enter `/allow N` to allow it once, or `/deny N` to decline.
- For a question, enter `/answer N`. Type an option number or your own answer at each prompt.
  When multiple choices are offered, enter numbers separated by commas. Use `/text VALUE` to
  enter a literal answer such as a number. Use `/back` to leave the question open.
- For a folder review, read the listed settings and paths. Enter `/trust N` to approve those
  settings, or `/cancel N` to cancel the held work. A blocked review only offers cancellation.
  See [Folder startup review](../wiki/Folder-Startup-Review.md).

## Keys and commands

| Key or command | What it does |
| --- | --- |
| Enter | Send a message or run a terminal command. |
| Tab | Complete a command starting with `/`, or show matching commands. |
| Up and Down | Recall earlier input from this terminal session. |
| Ctrl+C | Clear the current input or leave an open page or answer form. With an empty prompt, detach. |
| Ctrl+D | Detach when the input is empty. |
| `/help` | Show the terminal commands. |
| `/send TEXT` | Send text exactly as a message, useful for passing a slash command to an agent. |
| `/stop` | Stop the whole chat, including its helpers. |
| `/quit` | Detach. Work in the conversation can continue. |

Set `NO_COLOR=1` to turn off colors. In a basic terminal with `TERM=dumb`, Masthead prints
plain lines and uses the terminal's line input. Draft previews, Tab completion and the
terminal client's history keys require cursor control.

For browser controls such as Settings, attaching pictures, or reviewing standing approval
rules, use `masthead open`. The browser and terminal share the same saved chats and active team.
