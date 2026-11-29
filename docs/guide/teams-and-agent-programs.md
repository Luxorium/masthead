# Teams and agent programs

[Back to the guide](README.md)

Masthead does not contain an AI itself. It runs an **agent program** that you have installed and
signed in to on this computer, with your own account. Masthead never asks for or sees your password.

## Agents on this computer

In the settings (⚙ at the foot of the chat list), **Agents on this computer** lists the programs
Masthead found, each marked **Ready**, **Not found** or **Not ready**, with what to do next. After
installing or signing in to one, press **Check again**.

### Claude Code

What it needs:

1. Claude Code installed ([setup](https://code.claude.com/docs/en/setup)).
2. Signed in once: run `claude` in a terminal and follow the steps.

Claude Code uses your Claude plan or your API key, whichever you signed in with. Masthead runs the
Claude Code you installed, never a copy of its own. If Masthead says **Masthead needs Claude Code to
work**, install it, sign in, then restart Masthead.

### Codex

Support for Codex is new in 0.2.0. What it needs:

1. The Codex command-line program, version 0.172.0 or later.
2. Signed in: run `codex login` in a terminal.
3. Press **Check again** in **Agents on this computer**.

When Masthead finds a ready Codex, it offers **A team for Codex is ready**, put together from the
models your Codex offers. Choose **Use it for new chats**, or **Change it first**.

Things that work differently with Codex:

- A change of thinking time does not reach a helper that is already running; it applies from its
  next session.
- Codex helpers do not run commands in the background.
- Codex's highest thinking levels are not used; **Longest** is the most Masthead asks for.
- Codex's own helpers, picture making and goals are switched off: helpers start only through
  Masthead, so the team rules hold.
- Tidying a Codex helper's memory runs as a separate step of its own.

## Teams

**A team is the main assistant and the helpers it may bring in, one level each.** Masthead comes with
a built-in Claude team (Fable, then Opus, Sonnet and Haiku helpers).

- **Team for new chats** chooses the team a new chat starts with. You can also pick one for a single
  chat with the **Uses …** button under the message box (for example **Uses Claude**; its menu is "Choose which AI works on this chat"), before the first message. It shows only when you have more than one team that can start.
- Press **Edit …** (for example **Edit Claude**) to change a team's levels (in the simple view, turn
  on **Show team controls** first). For each level you can set the **Name**, what it **Runs on**
  (the agent program), the **Model**, the **Longest thinking time** (just **Thinking time** when
  **Let them decide how long to think** is off), **How many can work at once**, **Leave out
  connected services** and a **Colour**. Before 0.3.0 these were called **Name shown**, **Agent
  program**, **Thinking time up to**, **Helpers at a time** and **Keep light**. **Add a helper
  level** adds one below; a team can have at most 5 levels.
- **Leave out connected services** means agents on that level cannot use your connected services
  and tools (such as an online shop or a mail service connected to Claude). Since 0.2.1 the second
  level of the built-in teams (Opus in the Claude team) no longer leaves them out; the third and
  fourth levels still do. Since 0.3.0 **Add a helper level** does the same: a new second level uses
  them, a deeper one leaves them out. A team you already saved keeps its setting. After updating,
  Masthead asks you about it once (see
  [A question about connected services](#a-question-about-connected-services)); you can also press
  **Edit …** and untick **Leave out connected services** on that level.
- **A team can use Claude Code and Codex together**: see
  [Using both programs in one team](#using-both-programs-in-one-team).
- If a team's main assistant's program is missing or not signed in, the editor says "<program> is not ready on this computer, so this team cannot start yet."
- **Make a copy** to try changes without losing the original. **Reset to the built-in team** undoes
  your changes to a built-in one. **Remove team** deletes one you made; chats that used it keep their
  history. If you then make a new team with the
  same name, it is a new team: those chats keep the old team's settings.
- A team whose main assistant's program is not ready says **Needs …, which is not ready on this
  computer.**

## Using both programs in one team

From 0.3.0 the levels of one team can run on different programs: for example a Claude Code main
assistant with Codex helpers, or the other way round.

1. Turn on **Show team controls**, then press **Edit …** on a team (or **Make a copy** first).
2. On the main assistant's level, under **Runs on**, tick **Choose a program for each level**. It
   shows when more than one program is ready on this computer, or when the team already mixes them.
3. Choose **Runs on** for each level. The **Model** list follows the program you choose.
4. Press **Save team**.

Without the tick, **Runs on** on the main assistant's level moves the whole team to that program.
Unticking it puts every level back on the main assistant's program; **Cancel** undoes that, and the
box stays until you close the editor, so you can tick it again.

Good to know:

- **Each agent keeps the program it started on.** If you move a level to another program later,
  helpers already started stay where they are; new helpers use the new program.
- **The main assistant too.** If you change the main assistant's program, chats already started keep
  theirs; new chats use the new one. The editor reminds you: "Chats already started keep the program
  they run on; new chats use the new one."
- **Where you see it.** In the team list, a mixed team shows the program after each level, for
  example **Level 2 helper: … (Codex)**. In a chat whose agents use both programs, the Team panel
  shows each agent's program, and with **Show team controls** each level says **Runs on …**.
- **A level whose program is not ready.** A team can start as long as its main assistant's program
  is ready. If a helper level's program is missing or signed out, that level says "Codex is not
  ready on this computer, so helpers on this level cannot start. The rest of the team works.", and
  the team list says **Level 2 needs Codex, which is not ready on this computer; the rest of the
  team works.** The main assistant then does that work itself. Sign in to the program (for Codex,
  `codex login`), then press **Check again** in **Agents on this computer**.
- **When to ask you.** The choice that follows the programs' own settings reads **As set in each
  program** when your teams use both.
- **Usage.** When both programs have reported, **Usage** under the chat list shows each program's
  limits under its name.
- **At a usage limit only that program's agents pause.** Each agent pauses when its own work meets
  its program's limit and carries on when it resets; agents on the other program keep working.

## A question about connected services

After updating, if a team you saved still leaves out connected services on its second level (the
setting before 0.2.1), Masthead asks once, at the top of the page, naming each such team: "In the
team “Claude”, the first level of helpers cannot use your connected services, such as a mail
account. Since version 0.2.1 new teams let them." A new install never asks.

- **Let them use connected services** turns the setting off on the second level of the teams it
  names, and nothing else: other teams and deeper levels keep theirs.
- **Keep as it is** changes nothing.

Either way the question does not come back. Nothing changes until you choose. While you are editing
a team in Settings it waits until you save or cancel. Only this computer, or a device allowed to do
everything, sees it.
