# Terminal client

The terminal is another local Masthead client. It uses the same version 2 protocol as the
browser and keeps display state for one conversation at a time. The server remains responsible
for starting work, enforcing permissions and scheduling agents. Closing the terminal connection
detaches its view. [Command-line launcher](Command-Line-Launcher.md) · [Terminal guide](../guide/terminal.md)

## Session

[session.ts](../../server/terminal/session.ts) negotiates version 2 after the client subscribes to
transport events. It requests a conversation snapshot and one agent transcript page at a time,
merging paged items with live items by ID. It asks for replay after a sequence gap and a full
draft after a missing draft delta. Conversation and agent IDs scope incoming events. Another
client can resolve an approval or question while the terminal is attached.

The session sends normal messages for text, stop, permission and folder checks. It keeps a
new conversation's first send associated with its request until the server creates the
conversation or reports an error. Profile choice applies to the next new send.

## Keyboard and display

[client.ts](../../server/terminal/client.ts) consumes an already connected
`TerminalConnection`. It assigns request numbers, keeps the numbered history and team
selections bound to displayed IDs, runs the question form, and pages long views. The plain
fallback uses Node's line reader. A terminal with cursor control gets a bounded live draft
area, one editable prompt row and completed transcript output in scrollback.

[editor.ts](../../server/terminal/editor.ts) handles grapheme-aware movement, history, slash
completion and bracketed paste where the terminal supports it. Paste stages input until the
person presses Enter. The client restores the raw input mode and disables bracketed paste
when it exits.

[render.ts](../../server/terminal/render.ts) formats plain rows. [text.ts](../../server/terminal/text.ts)
escapes control sequences and bidi formatting characters and measures displayed graphemes.
Commands and paths in consent views are preserved across wrapped rows. Only the client emits
terminal control sequences, for styling and cursor placement. `NO_COLOR` suppresses styling.

## Tests

- [terminal-client.test.ts](../../test/terminal-client.test.ts) exercises the keyboard and
  plain fallback, with a real App and Hub using the fake backend for folder checks and decisions.
- [terminal-session.test.ts](../../test/terminal-session.test.ts) checks snapshots, paging,
  replay, draft gaps and pending requests.
- [terminal-render.test.ts](../../test/terminal-render.test.ts) and
  [terminal-text.test.ts](../../test/terminal-text.test.ts) check safe wrapping and display.
