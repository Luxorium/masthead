# Helpers and the team

[Back to the guide](README.md)

You always talk to one **Main assistant**. When a task is big, it can bring in **helpers**, and
helpers can bring in helpers of their own. Each helper has a name (Bravo, Charlie, …) and a short
title saying what its job is. When a helper finishes, it sends a report to the one that started it.

## Levels

A team has levels, each named after the model it uses. With the built-in Claude team:

1. **Fable**: the main assistant, the one you talk to.
2. **Opus** helpers, started by the main assistant.
3. **Sonnet** helpers, started by Opus helpers.
4. **Haiku** helpers, started by Sonnet helpers. They start no one.

**Each level can start helpers on the level below it.** You can change the levels in
[Teams](teams-and-agent-programs.md).

## The Team panel

1. Press **Team** at the top of the page. It shows **Team · 2 working** (**Team · 2** on a small
   screen) while helpers work.
2. The panel shows the team as an outline: the **Main assistant** at the top, and each helper
   under the one that started it, with its model and its job. On a phone the job has its own line.
   A status label shows whether the helper is **Working**, **Waiting its turn**, **Waiting**,
   **Idle**, **Done**, **Failed** or **Stopped**. A working helper also shows what it is doing right
   now and for how long. When you have more than one team, the panel names the team this chat uses.
   In a chat whose agents run
   on both Claude Code and Codex, each name also shows the program it runs on.
   While the main assistant waits for helpers, **Waiting for N helpers** names them; open it to see
   what each is doing.
3. The small arrow beside a name hides or shows the helpers under it.
4. **Hide finished** folds each helper's finished helpers into one row (for example **3 finished:
   Delta, Echo, Foxtrot**). Click that row to see them again. Helpers that failed are never folded.
5. Rest the pointer on a helper (or move to it with the keyboard) to see its task and its last few
   lines. Click it to read its own chat or to message it directly.
   **Back to …** returns you.
6. **Memory used: …%** shows how full the main assistant's memory of this chat is.
7. When the team has been tidied, **Archived helpers (N)** at the foot of the panel lists the
   helpers that were archived. See [Tidying a long chat](tidying-a-long-chat.md).

## Team controls

Turn on **Show team controls** in the settings to see these in the Team panel:

- **How many can work at once**: how many helpers of a level may work at the same time, across all
  your chats. More than that wait (**Waiting its turn**). **Off** means that level starts none.
- **Thinking time** (or **Longest thinking time** when they decide for themselves): **Short**,
  **Medium**, **Long** or **Longest**, as far as the level's model offers them. Longer thinking is
  more careful and uses more of your plan.
- On a team that uses both Claude Code and Codex, each level says which it **Runs on**.

Other settings that shape the team:

- **Let them decide how long to think** (shown when **Show team controls** is on): everyone starts with short thinking time; the main
  assistant raises its own, helpers ask the one above them.
- **Leave out connected services**, set per level when you edit a team (see
  [Teams and agent programs](teams-and-agent-programs.md)): agents on that level cannot use your
  connected services and tools, so they start faster and use less. The main assistant knows which
  levels cannot.
- **Show helper reports as one line**: reports stay folded until you open them.
- **Longest a helper may work**: a helper still working after this long is stopped, and the one
  that started it is told. **No limit** turns this off.

## When helpers wait for a place

Each level lets only so many helpers work at once, across all your chats (**Helpers at a time**).
The others wait their turn (**Waiting its turn**).

- While helpers of this chat wait, the Team panel shows **Waiting for a place** above the outline:
  for each level, the helpers waiting in this chat in the order they will start, how many more wait
  in other chats, and how many work across all chats (for example **3 of 4 working across all
  chats**).
- The **−** and **+** there change **Helpers at a time (all chats)** for that level. The change
  applies to every chat that uses the team. On another device they show only if it was allowed
  **everything** (see [Using Masthead from your phone](phone.md)).
- **Waiting helpers give their place to others** (Settings, with **Show team controls** on): a
  helper that is only waiting, for example for its own helpers, lets another helper of its level
  work meanwhile, and gets its place back before it carries on. Its line in the Team panel then ends
  with **place freed**. It is on by default. Off, a waiting helper keeps its place: choose off on a
  computer short on memory, because on can mean up to twice as many agent programs open at once.
- Agents can wait for something outside the team (a build, a deploy, a set time) with a wait
  (`wait_for_news`) that ends as soon as a message, a report or you reach them; the Team panel shows **Waiting · until
  14:05**.
- A helper whose own background command is still running (a server, a long build) is no longer cut
  off after 10 minutes. It waits until the command ends; after 10 minutes the one that started it is
  told and can message or stop it. To end such helpers after a while anyway, set **Longest wait on a
  background command** in the settings (with **Show team controls** on).

## Stopping

- The **■ Stop** button next to the message box stops the reply that is running now.
- **Stop all** stops the main assistant and every helper in this chat.
- **Stop** next to one helper in the Team panel stops that helper and everything under it.
- `masthead stop` in a terminal stops Masthead and all work in every chat.

Closing the browser tab does not stop anything.

## Usage

Under the chat list, **Usage** shows how much of your plan you have used: the limit closest to being
reached, such as **80% used** (**not reported yet** until an agent has run). Click it to see every
limit (for example **This session (5 hours)** and **This week, all models** for Claude; Codex limits
are named by their length, such as **5 hours** or **This week**). When both Claude Code and Codex
have reported, the line says whose limit it is, such as **Codex: 80% used**, and each program's
limits are listed under its name. Near the limit a banner says **You are close to your Claude usage
limit.** (or **your Codex usage limit**). At the limit, helpers pause and carry on when it resets.
