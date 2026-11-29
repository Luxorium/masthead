# server/core/scheduler.ts

**Role:** limits how many agents of each tier run at once across **all** conversations, and decides who goes next when a place frees up. A waiting agent may **park** (0.3.0): it gives its place back and keeps its process, and asks for a place again when it has work (see [Slot scheduling](Slot-Scheduling.md#parking)). The concepts and a diagram are on [Slot scheduling](Slot-Scheduling.md); this page is the code reference. The file imports only the `Tier` type from `shared/protocol.ts`.

## `class SlotCancelled extends Error`

The error a queued request is rejected with when `cancel()` drops it (message "cancelled while waiting for a slot"). `Agent.ensureProcess()` in `server/runtime/agent.ts` checks for it with `instanceof`, so a stop while queued is not reported as a failure.

## `class TierOff extends Error`

The error a request is rejected with when its tier's limit is 0: at once in `acquire()`, or for requests already queued when `limitsChanged()` finds the tier off. Its message is "This tier was switched off in the settings while the agent was waiting to start." and `toString()` returns just that, because `ensureProcess()` passes `String(error)` to `processLost()` and the agent shows it as its error. The agent then fails and reports to its parent.

## `interface Waiter` (private)

A queued request: `id` (agent id), `owner` (who asked, used for fairness), `seq` (order of arrival), `since` (when it started waiting, ms since 1970, for the page), `resume` (a parked agent asking for its place back), and the promise's `grant()` / `refuse(reason)`. A parked agent keeps the `owner` and `seq` it first got its slot with.

## `interface SlotTier` and `interface SlotWaiter` (exported)

The shapes `snapshot()` returns. `SlotTier`: `tier`, `limit` (-1 for unlimited), `working`, `queued`, `parked`. `SlotWaiter`: `id`, `tier`, `since`, `resume`.

## `class Scheduler`

Constructed by `App` (`server/app/app.ts`) as `new Scheduler((tier) => tierLimit(this.currentSettings, tier))`. The constructor also takes an optional `now` (default `Date.now`), which gives `SlotWaiter.since`. `tierLimit()` (`server/settings/settings.ts`) looks the tier id up in every team profile: `Infinity` for a profile's first tier (its lead), the tier's `max` for the others. For a tier id no profile has any more, it uses the conversation's remembered copy of its team (`rememberTeam`): `Infinity` for an id ending in `:0`, else the copy's `max`, else 0 ([server/settings/settings.ts](Source-Settings.md#tierlimits-tier)). Taking the limit as a **function** means the scheduler always reads the current settings; no update call is needed for the numbers themselves. Tier ids are strings: `lead`/`opus`/`sonnet`/`haiku` for the Claude profile, `<profile>:<index>` for others (see [Team profiles and settings](Team-Profiles-and-Settings.md)).

The class comment says a tier never has more than twice its limit of processes: at most `limit` agents of a tier work, and at most `limit` are parked.

### State

- `active: Map<Tier, Map<agentId, owner>>`: who holds a slot, and for whom.
- `queue: Map<Tier, Waiter[]>`: waiting requests, from agents that never started and from parked agents asking for their place back.
- `parkedSet: Map<Tier, Map<agentId, { owner, seq }>>`: parked agents, with the owner and the `seq` they first got a slot with.
- `seqOf: Map<agentId, seq>`: the `seq` each agent holding a slot was granted with; its place in line if it parks.
- `seq`: a counter giving each request its order of arrival.
- `listener`: the one `onChange` callback, or none.

`activeOf(tier)`, `queueOf(tier)` and `parkedOf(tier)` (private) create the inner collections on first use.

### Methods

| Method | Behaviour |
|---|---|
| `cap(tier)` (private) | `Infinity` when the limit function returns `Infinity`, as `tierLimit` does for the first tier of every team, whatever it is called (the real rule). The tier id `lead` (the built-in Claude team's first tier) is also unlimited, as an extra guard for limit functions that do not say so. Otherwise `max(0, limit(tier))`. |
| `running(tier)`, `queued(tier)` | Counts, used by `Conversation.spawn()` to say in its reply whether the new agent will queue. |
| `parked(tier)`, `isParked(tier, id)` | How many agents of the tier are parked; whether this one is. `Conversation.placesLine()` reads `parked()` for `list_agents`. |
| `acquire(tier, id, owner)` | Returns a promise. Resolves at once if the agent already holds a slot. Rejects at once with `TierOff` if the cap is 0, so a paused or parked agent whose tier is switched off fails and reports instead of queuing for ever. A parked agent is taken out of the parked set and asks again with its old `owner` and `seq`: it resolves at once if there is room and no parked agent with a lower `seq` is queued ahead of it. A newcomer resolves at once if there is room **and** nobody is queued (so it never jumps the queue). Otherwise it adds a `Waiter` (`resume` true for a parked agent) and calls `pump()`. |
| `park(tier, id)` | Gives the slot back while the agent only waits, keeping its `seq` so it keeps its place in line. Refused (false) for an unlimited tier, for an agent without a slot, and when `limit` agents of the tier are parked already (the parked cap). On success it calls `pump()`, so the next queued request starts. |
| `release(tier, id)` | Removes the agent from `active`, or forgets it if it was parked (the place is given up for good: the agent ended, paused or lost its process). If it held a slot, calls `pump()`. Safe to call twice. |
| `cancel(tier, id)` | Removes a queued waiter and rejects it with `SlotCancelled`. Returns whether one was found. It does not touch a parked agent. |
| `limitsChanged()` | For every tier with a queue: if its cap is now 0, removes every waiter and rejects it with `TierOff`; otherwise `pump()`, so a raised limit starts waiters. Lowering a limit stops nothing that already runs. |
| `snapshot()` | `{ tiers, queue }` for the page. `tiers`: every tier with anyone working, queued or parked (others are left out), with `limit` (-1 for unlimited). `queue`: every queued request, parked agents asking back first, then by `seq`. |
| `onChange(fn)` | Sets the one listener (`null` clears it). It is called after every change of who holds, waits for or has parked a slot. `App` uses it (below). |
| `pump(tier)` (private) | While there are waiters and room: a request from a parked agent goes first (the lowest `seq` among them). Otherwise it picks the waiter whose owner has the fewest active agents (ties: smallest `seq`). The chosen one moves to `active` with its `seq`, and its `grant()` is called. |

### Why "fewest running for the same owner"

The owner is the parent agent's id (the conversation id for a lead). Choosing the parent with the smallest current share means a parent that queued ten agents cannot hold back a sibling parent that queued one. Ties go to whoever asked first, so within one parent the order is first-come, first-served. Parked agents hold no slot, so they are not counted in their owner's load. A parked agent asking for its place back is not compared by owner: it goes first, in `seq` order.

### Parking

An agent that only waits, for agents it started, for an answer, or inside the `wait_for_news` tool, gives its place back instead of keeping it. The agent side is in [Source-Runtime](Source-Runtime.md#parking). The place goes to a queued request, and the parked agent keeps its process. When it has work again it asks with `acquire()`, and its request goes ahead of agents that never started. Two limits keep this fair: a parked agent is served in the order it first got a place, and at most `limit` agents of a tier are parked at once. Past that cap `park()` is refused and the agent keeps its place. A usage-limit pause still releases the slot (`releaseSlot` effect, see [server/core/machine.ts](Source-Core-Machine.md#effect)); the agent asks again when it resumes.

### The page's view: `snapshot()` and `onChange()`

`App` (`server/app/app.ts`) registers `onChange(() => this.slotsChanged())` and clears it with `onChange(null)` at shutdown. `slotsChanged()` sends the `slots` message to every version 2 tab, at most every `SLOTS_MS` (250 ms), and once to each tab when it connects (`greeted`). The message is built from `snapshot()`, so levels with nobody working, queued or parked are left out. The protocol version is unchanged; a page that does not know the message ignores it. See [Browser/server protocol](Browser-Server-Protocol.md).

## Callers

- `Agent.ensureProcess()` (`server/runtime/agent.ts`): `acquire` with `owner` = `parentId ?? convId`. It shows `queued` only when the slot is not granted within a microtask. If the agent was ended while waiting and the grant lands afterwards, it `release`s the slot again.
- `Agent.reclaimPlace()` (`server/runtime/agent.ts`): `acquire` for a parked agent, with the same owner. Used when a parked agent gets work (`deliver()`), when a `wait_for_news` ends, and when a turn starts by itself while parked. Optional compaction calls `tryReclaim()` and skips the helper if a place is unavailable.
- `Agent.park()`: `park`.
- `Agent.launch()` failure paths (a tier marked `unusable` in the settings, no backend, `open()` throws), `Agent.end()`, `Agent.dispose()`, and `closeQuietly()` (closing a process opened only to compact): `release`; `end()` and `dispose()` also `cancel`. `release` also forgets a parked agent.
- `Agent.compact()`: `cancel` when no slot came free within a minute, so the request cannot launch later outside the compaction.
- `Conversation.exec()` for the `releaseSlot` effect (a pause or a lost process): `release`.
- `Conversation.spawn()`: `running`, `queued`.
- `Conversation.placesLine()` (`list_agents`): `running`, `queued`, `parked`.
- `App.updateSettings()` (`server/app/app.ts`): `limitsChanged`.
- `App`: `onChange` (above) and `snapshot()` for the `slots` message.

## Tests

`test/unit.test.ts` has five scheduler tests: the limit is never exceeded and the next waiter starts when one finishes; tiers are separate and the lead is never limited; a freed slot goes to the parent with fewest running; cancelling frees a place and raising the limit starts waiters; asking twice for the same agent holds one slot. `test/conversation.test.ts` checks, through a `Conversation`, that switching a tier off fails its queued agents and reports to the parent, and that `acquire()` refuses at once with `TierOff` on a tier at 0. `test/waiting.test.ts` has the parking tests (their names start with "parking: ") and a Scheduler unit test, "scheduler: park is refused for an unlimited level, without a place and at the cap; the queue lists agents asking back first". Read for this page, not run.

## Related pages

[Slot scheduling](Slot-Scheduling.md) · [server/core/conversation.ts](Source-Core-Conversation.md) · [server/runtime/agent.ts](Source-Runtime.md) · [Team profiles and settings](Team-Profiles-and-Settings.md)
