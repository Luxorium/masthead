# Tidying a long chat

[Back to the guide](README.md)

A long chat gathers many finished helpers, and the assistants' memory fills up. Masthead tidies
the team for you, so it stays quick and does not run out of memory.

> New in 0.2.0. Checked more often, with helpers tidied too, in 0.3.0.

## What happens

1. When the team has about 10 finished helpers, or the main assistant's **Memory used** is past
   about 70 % or the size in the settings (200,000 tokens unless you change it; whichever comes
   first), Masthead tidies the team. Helpers that a restart cut off before they finished are always
   kept.
2. The main assistant decides which helpers it still needs. Helpers that are still working, and the
   ones that started a helper that stays, always stay.
3. The others are archived: they leave the team list but nothing is deleted.
4. Everyone who stays has their memory compacted (shortened), the main assistant last.
5. Afterwards the chat says what was done: how many helpers were archived, whose memory was
   compacted, and which helpers were kept and why.

While it runs, the page shows **Tidying the team…** and you can press **Cancel**.

## When it happens

> New in 0.3.0.

- Masthead checks when the main assistant finishes a reply, when a helper's report reaches it, when
  a helper finishes, and every few minutes while the team works. So tidying also happens during a
  long reply: the main assistant picks who to keep as it goes, and its own memory is shortened once
  that reply is done.
- When the main assistant's own memory is full, tidying waits for the end of its reply. During a very
  long reply, the program it runs on shortens its memory by itself when it gets close to the limit.
- A helper whose memory gets full is tidied on its own, between two jobs: when it is waiting for its
  own helpers, or just before it starts on new work you or another assistant gave it. Never in the
  middle of a job, and its report is never lost. Meanwhile it shows **Waiting its turn**.

## How full is full

> New in 0.3.0.

In the settings, **Tidy an assistant's memory when it reaches** sets the size: 100k, 150k, 200k
(the default), 300k or 500k tokens. Lower costs less; higher keeps more detail. It is greyed out
while **Tidy the team automatically** is off.

## When was it last tidied?

> New in 0.3.0.

The Team panel shows a line like **Last tidied 14:05: archived 3, compacted 5**. Click it to see the
earlier times: what started each one, which helpers were archived, whose memory was compacted, and
anyone who could not be.

## Tidy now: /compact

Type `/compact` in the message box and send it to tidy the team at once. Typing `/` lists it as
**/compact** ([Commands and files in the message box](commands-and-files.md)).

## Archived helpers

- **Archived helpers (N)** at the foot of the Team panel lists them, each with when it was archived.
- Click one to read its chat. It cannot be given new work while it is archived.
- **Restore** brings a helper back into the team.
- Helpers in the team can still read archived helpers' chats when they need something from them.

## Turning it off

- In the settings, **Tidy the team automatically** is on by default. Turn it off to be asked first.
  With it off, helpers are not tidied on their own either.
- **Tidy this chat's team automatically**, in the Team panel, can turn it off for one chat only (with the setting off, it
  cannot turn it on for one chat).
- With it off, the main assistant suggests `/compact` once when the team gets large or its memory gets full, and `/compact`
  shows a card, **Tidy the team?**: *Keep N, archive M*, with a tick box for each helper. Helpers
  that must stay are marked **Stays: still working, or needed by a helper that stays**. Press
  **Tidy up**, or **Not now** to leave everything as it is.
