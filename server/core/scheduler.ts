import type { Tier } from '../../shared/protocol.js';

interface Waiter {
  id: string;
  /** Who asked for the slot; used to share slots fairly between parents. */
  owner: string;
  seq: number;
  /** When it started waiting (ms since 1970), for the page. */
  since: number;
  /** It held a slot before and parked: it goes ahead of agents that never started, in `seq` order. */
  resume: boolean;
  grant: () => void;
  refuse: (reason: Error) => void;
}

/** One tier in `snapshot()`. `limit` -1: unlimited. */
export interface SlotTier {
  tier: Tier;
  limit: number;
  working: number;
  queued: number;
  parked: number;
}

/** A queued request in `snapshot()`, in about the order slots will be handed out within its tier. */
export interface SlotWaiter {
  id: string;
  tier: Tier;
  since: number;
  resume: boolean;
}

export class SlotCancelled extends Error {
  constructor() {
    super('cancelled while waiting for a slot');
  }
}

/** A queued request refused because its tier was switched off (limit 0) while it waited. */
export class TierOff extends Error {
  constructor() {
    super('This tier was switched off in the settings while the agent was waiting to start.');
  }
  // The agent shows String(error); keep it free of an "Error:" prefix.
  override toString(): string {
    return this.message;
  }
}

/**
 * Limits how many agents of each tier work at once, across every conversation.
 *
 * An agent asks for a slot before it starts and gives it back when it finishes, fails or is stopped.
 * An agent that is only waiting (for agents it started, for an answer, or inside `wait_for_news`) may
 * **park** (0.3.0): it gives its slot back but keeps its process, and asks for a slot again before it
 * works; such a request goes ahead of agents that never started, in the order they first got a slot.
 * At most `limit` agents of a tier are parked at once, so a tier never has more than twice its limit of
 * processes. When a slot frees up and no parked agent asks for one, the request from the parent with the
 * fewest running agents of that tier goes first, so one busy parent cannot starve the others; ties go to
 * whoever asked first.
 */
export class Scheduler {
  private active = new Map<Tier, Map<string, string>>(); // tier -> agent id -> owner
  private queue = new Map<Tier, Waiter[]>();
  /** Parked agents: tier -> agent id -> its owner and the seq it first got its slot with. */
  private parkedSet = new Map<Tier, Map<string, { owner: string; seq: number }>>();
  /** The seq each agent holding a slot was granted with (its place in line if it parks). */
  private seqOf = new Map<string, number>();
  private seq = 0;
  private listener: (() => void) | null = null;

  constructor(
    private limit: (tier: Tier) => number,
    private now: () => number = Date.now,
  ) {}

  /** Called after every change of who holds, waits for or parked a slot (the page's queue). */
  onChange(fn: (() => void) | null): void {
    this.listener = fn;
  }

  private changed(): void {
    this.listener?.();
  }

  private parkedOf(tier: Tier): Map<string, { owner: string; seq: number }> {
    let m = this.parkedSet.get(tier);
    if (!m) this.parkedSet.set(tier, (m = new Map()));
    return m;
  }

  private activeOf(tier: Tier): Map<string, string> {
    let m = this.active.get(tier);
    if (!m) this.active.set(tier, (m = new Map()));
    return m;
  }

  private queueOf(tier: Tier): Waiter[] {
    let q = this.queue.get(tier);
    if (!q) this.queue.set(tier, (q = []));
    return q;
  }

  /**
   * The lead is never limited: each conversation always has its one lead. The limit function says so
   * with Infinity for the first tier of every team (tierLimit), whatever that tier is called; `lead`
   * (the built-in Claude team's first tier) is also unlimited for limit functions that do not.
   */
  private cap(tier: Tier): number {
    const limit = this.limit(tier);
    return tier === 'lead' || limit === Infinity ? Infinity : Math.max(0, limit);
  }

  running(tier: Tier): number {
    return this.activeOf(tier).size;
  }

  queued(tier: Tier): number {
    return this.queueOf(tier).length;
  }

  /** Agents of the tier waiting without a slot. */
  parked(tier: Tier): number {
    return this.parkedOf(tier).size;
  }

  isParked(tier: Tier, id: string): boolean {
    return this.parkedOf(tier).has(id);
  }

  /**
   * Resolves when the agent may run. Rejects with SlotCancelled if `cancel` is called first. A parked
   * agent asking again goes ahead of agents that never started.
   */
  acquire(tier: Tier, id: string, owner: string): Promise<void> {
    const active = this.activeOf(tier);
    if (active.has(id)) return Promise.resolve();
    // A tier that is off would keep the request queued for ever (a paused agent resuming, say).
    if (this.cap(tier) === 0) return Promise.reject(new TierOff());
    const parked = this.parkedOf(tier).get(id);
    if (parked && this.tryReclaim(tier, id)) return Promise.resolve();
    if (parked) this.parkedOf(tier).delete(id);
    const q = this.queueOf(tier);
    // A newcomer never jumps ahead of anyone waiting.
    if (!parked && active.size < this.cap(tier) && q.length === 0) {
      active.set(id, owner);
      this.seqOf.set(id, this.seq++);
      this.changed();
      return Promise.resolve();
    }
    return new Promise<void>((grant, refuse) => {
      q.push({ id, owner: parked?.owner ?? owner, seq: parked?.seq ?? this.seq++, since: this.now(), resume: !!parked, grant, refuse });
      this.pump(tier);
      this.changed();
    });
  }

  /** Lets a parked agent take a place immediately, without joining the queue. */
  tryReclaim(tier: Tier, id: string): boolean {
    const parked = this.parkedOf(tier).get(id);
    const active = this.activeOf(tier);
    if (!parked || active.size >= this.cap(tier)) return false;
    if (this.queueOf(tier).some((w) => w.resume && w.seq < parked.seq)) return false;
    this.parkedOf(tier).delete(id);
    active.set(id, parked.owner);
    this.seqOf.set(id, parked.seq);
    this.changed();
    return true;
  }

  /**
   * The agent holding a slot gives it back while it only waits, keeping its place in line for when it
   * asks again (acquire). Refused (false) for an unlimited tier, for an agent without a slot, and when
   * `limit` agents of the tier are parked already.
   */
  park(tier: Tier, id: string): boolean {
    const active = this.activeOf(tier);
    const cap = this.cap(tier);
    if (!active.has(id) || cap === Infinity || this.parkedOf(tier).size >= cap) return false;
    const owner = active.get(id)!;
    active.delete(id);
    this.parkedOf(tier).set(id, { owner, seq: this.seqOf.get(id) ?? this.seq++ });
    this.seqOf.delete(id);
    this.pump(tier);
    this.changed();
    return true;
  }

  /** Gives the slot back for good (the agent ended, paused or lost its process); also forgets a parked one. */
  release(tier: Tier, id: string): void {
    const was = this.activeOf(tier).delete(id);
    const parked = this.parkedOf(tier).delete(id);
    this.seqOf.delete(id);
    if (was) this.pump(tier);
    if (was || parked) this.changed();
  }

  /** Drops a queued request. Returns true if one was waiting. */
  cancel(tier: Tier, id: string): boolean {
    const q = this.queueOf(tier);
    const i = q.findIndex((w) => w.id === id);
    if (i < 0) return false;
    const [w] = q.splice(i, 1);
    w!.refuse(new SlotCancelled());
    this.changed();
    return true;
  }

  /** Every tier with anyone working, queued or parked, and the queue, for the page (app-wide). */
  snapshot(): { tiers: SlotTier[]; queue: SlotWaiter[] } {
    const tiers = new Set<Tier>([...this.active.keys(), ...this.queue.keys(), ...this.parkedSet.keys()]);
    const out: SlotTier[] = [];
    const queue: SlotWaiter[] = [];
    for (const tier of tiers) {
      const working = this.activeOf(tier).size;
      const q = this.queueOf(tier);
      const parked = this.parkedOf(tier).size;
      if (!working && !q.length && !parked) continue;
      const cap = this.cap(tier);
      out.push({ tier, limit: cap === Infinity ? -1 : cap, working, queued: q.length, parked });
      const order = [...q].sort((a, b) => Number(b.resume) - Number(a.resume) || a.seq - b.seq);
      for (const w of order) queue.push({ id: w.id, tier, since: w.since, resume: w.resume });
    }
    return { tiers: out, queue };
  }

  /**
   * Call after the limits change so newly allowed agents start. Requests queued for a tier that is now
   * off would wait for ever, so they are refused with TierOff; the agent then fails and reports.
   */
  limitsChanged(): void {
    for (const [tier, q] of this.queue) {
      if (this.cap(tier) === 0) for (const w of q.splice(0)) w.refuse(new TierOff());
      else this.pump(tier);
    }
    this.changed();
  }

  private pump(tier: Tier): void {
    const active = this.activeOf(tier);
    const q = this.queueOf(tier);
    while (q.length > 0 && active.size < this.cap(tier)) {
      const load = new Map<string, number>();
      for (const owner of active.values()) load.set(owner, (load.get(owner) ?? 0) + 1);
      let best = 0;
      for (let i = 1; i < q.length; i++) {
        const a = q[i]!;
        const b = q[best]!;
        // A parked agent asking for its slot back goes first, in the order it first got one.
        if (a.resume !== b.resume) {
          if (a.resume) best = i;
          continue;
        }
        if (a.resume) {
          if (a.seq < b.seq) best = i;
          continue;
        }
        const la = load.get(a.owner) ?? 0;
        const lb = load.get(b.owner) ?? 0;
        if (la < lb || (la === lb && a.seq < b.seq)) best = i;
      }
      const [w] = q.splice(best, 1);
      active.set(w!.id, w!.owner);
      this.seqOf.set(w!.id, w!.seq);
      w!.grant();
    }
  }
}
