// The message guard (0.3.0): catches agents messaging each other in a loop, and a chat sending more
// messages than anybody could follow, and asks the person. It replaces 0.2.x's fixed 1,000 per chat.
// Pure: no Node APIs, the clock and the saved state come from the caller (Conversation).
import type { GuardTrip, MessageGuardState } from '../../shared/protocol.js';

/** The settings `messageRateLimit` and `messageLoopLimit`; 0 switches that check off. */
export interface GuardLimits {
  rate: number;
  loop: number;
}

export const RATE_WINDOW_MS = 60_000;
export const LOOP_WINDOW_MS = 10 * 60_000;
/** Allow more doubles a limit for the chat, up to this many times the setting. */
export const MAX_FACTOR = 64;
/** Looping pairs shown individually on the guard card. */
export const MAX_LOOPS = 10;
/** More than the number of distinct pairs in a 200-agent conversation. */
const MAX_STOPPED_PAIRS = 20_000;

export type GuardResult = { ok: true } | { ok: false; kind: 'loop' | 'rate'; text: string; tripped: boolean; notice?: string };

const NAME_MAX = 80;

/** Two names in either order, as one key. */
function pairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

function samePair(t: { a: string; b: string }, x: string, y: string): boolean {
  return (t.a === x && t.b === y) || (t.a === y && t.b === x);
}

const int = (v: unknown, lo: number, hi: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.trunc(v))) : undefined;

function cleanTrip(raw: unknown): GuardTrip | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const at = int(r.at, 0, Number.MAX_SAFE_INTEGER);
  const limit = int(r.limit, 0, Number.MAX_SAFE_INTEGER);
  if (at === undefined || limit === undefined) return undefined;
  return { at, last: int(r.last, at, Number.MAX_SAFE_INTEGER) ?? at, held: int(r.held, 0, Number.MAX_SAFE_INTEGER) ?? 0, limit };
}

function cleanFactor(v: unknown): number | undefined {
  const n = int(v, 1, MAX_FACTOR);
  return n !== undefined && n > 1 ? n : undefined;
}

/** A saved guard state from an untrusted file: anything malformed is dropped; undefined when nothing is left. */
export function sanitizeGuardState(raw: unknown): MessageGuardState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: MessageGuardState = {};
  const rate = cleanTrip(r.rate);
  if (rate) out.rate = rate;
  if (Array.isArray(r.loops)) {
    const loops: NonNullable<MessageGuardState['loops']> = [];
    for (const item of r.loops) {
      const t = cleanTrip(item);
      const { a, b } = (item ?? {}) as { a?: unknown; b?: unknown };
      if (!t || typeof a !== 'string' || typeof b !== 'string' || !a || !b || a === b) continue;
      if (loops.some((l) => samePair(l, a, b))) continue;
      loops.push({ a: a.slice(0, NAME_MAX), b: b.slice(0, NAME_MAX), ...t });
    }
    if (loops.length) out.loops = loops.slice(-MAX_LOOPS);
  }
  if (r.more && typeof r.more === 'object') {
    const m = r.more as Record<string, unknown>;
    const pairs = int(m.pairs, 0, Number.MAX_SAFE_INTEGER) ?? 0;
    if (pairs > 0) {
      const stopped = new Set<string>();
      if (Array.isArray(m.stopped)) {
        for (const key of m.stopped.slice(0, MAX_STOPPED_PAIRS)) {
          if (typeof key !== 'string' || key.length > NAME_MAX * 2 + 1) continue;
          const [a, b, extra] = key.split('\u0000');
          if (a && b && a < b && extra === undefined) stopped.add(key);
        }
      }
      out.more = { pairs, held: int(m.held, 0, Number.MAX_SAFE_INTEGER) ?? 0, ...(stopped.size ? { stopped: [...stopped] } : {}) };
    }
  }
  const rf = cleanFactor(r.rateFactor);
  const lf = cleanFactor(r.loopFactor);
  if (rf) out.rateFactor = rf;
  if (lf) out.loopFactor = lf;
  return Object.keys(out).length ? out : undefined;
}

/** Times inside a rolling window, oldest first. */
class Window {
  private times: number[] = [];
  private head = 0;

  constructor(private span: number) {}

  /** How many fall within the window ending at `now`. */
  count(now: number): number {
    while (this.head < this.times.length && this.times[this.head]! <= now - this.span) this.head++;
    if (this.head > 1024 && this.head * 2 > this.times.length) {
      this.times = this.times.slice(this.head);
      this.head = 0;
    }
    return this.times.length - this.head;
  }

  add(now: number): void {
    this.times.push(now);
  }
}

/**
 * Counts messages between agents in one conversation and refuses them past two limits:
 *
 * - **Loop:** more than `loop` (× the chat's loop factor) messages between the same two agents, either
 *   way, within LOOP_WINDOW_MS stops that pair. It stays stopped (every later message of the pair is
 *   refused) until the person presses Allow more: a loop does not end by itself.
 * - **Rate:** more than `rate` (× the rate factor) messages between agents in the whole chat within
 *   RATE_WINDOW_MS. A throttle: messages over the budget are refused until the window rolls on. The trip
 *   is recorded once, for the person's card, and stays until they press Allow more (later refusals only
 *   add to its count held back); the throttle itself eases on its own as the minute rolls on.
 *
 * Only messages that pass are counted in the windows. A limit of 0 switches that check off: nothing is
 * refused and a trip recorded earlier is cleared at the next message. Allow more clears every trip and
 * doubles the factor of each kind that tripped (up to MAX_FACTOR). Trips, counts held back and factors
 * are saved (`save`, only when they change); the windows are memory only.
 */
export class MessageGuard {
  private state: MessageGuardState | undefined;
  private loaded = false;
  private rate = new Window(RATE_WINDOW_MS);
  private pairs = new Map<string, Window>();
  /** Looping pairs past MAX_LOOPS, stopped like the others until Allow more. */
  private extra = new Set<string>();
  private lastSweep = 0;

  constructor(
    private opts: {
      limits: () => GuardLimits;
      now: () => number;
      load: () => MessageGuardState | undefined;
      save: (s: MessageGuardState | undefined) => void;
    },
  ) {}

  /** The saved part as it is now (a copy). */
  snapshot(): MessageGuardState | undefined {
    const s = this.st();
    return s ? structuredClone(s) : undefined;
  }

  /** Before a message from agent `from` to agent `to` (names) is passed on. ok: counted and may go. */
  check(from: string, to: string): GuardResult {
    const now = this.opts.now();
    const { rate, loop } = this.opts.limits();
    let s = this.st();
    let changed = false;
    // A check switched off refuses nothing; what it tripped before no longer applies.
    if (!(loop > 0) && (s?.loops || s?.more || this.extra.size)) {
      s = this.edit((d) => {
        delete d.loops;
        delete d.more;
      });
      this.extra.clear();
      changed = true;
    }
    if (!(rate > 0) && s?.rate) {
      s = this.edit((d) => delete d.rate);
      changed = true;
    }
    const key = pairKey(from, to);

    // 1. A pair that is stopped stays stopped.
    if (loop > 0) {
      const trip = s?.loops?.find((t) => samePair(t, from, to));
      if (trip) {
        this.edit(() => {
          trip.held++;
          trip.last = now;
        });
        this.flush();
        return { ok: false, kind: 'loop', text: loopText(trip.a, trip.b, trip.limit), tripped: false };
      }
      if (this.extra.has(key)) {
        this.edit((d) => {
          if (d.more) d.more.held++;
        });
        this.flush();
        return { ok: false, kind: 'loop', text: loopText(from, to, this.effective(loop, s?.loopFactor)), tripped: false };
      }
    }

    // 2. The chat's budget for this minute.
    if (rate > 0) {
      const limit = this.effective(rate, s?.rateFactor);
      if (this.rate.count(now) >= limit) {
        const fresh = !s?.rate;
        this.edit((d) => {
          if (d.rate) {
            d.rate.held++;
            d.rate.last = now;
          } else d.rate = { at: now, last: now, held: 1, limit };
        });
        this.flush();
        return { ok: false, kind: 'rate', text: rateText(limit), tripped: fresh, ...(fresh ? { notice: rateNotice(limit) } : {}) };
      }
    }

    // 3. This pair's last 10 minutes.
    let pair: Window | undefined;
    if (loop > 0) {
      this.sweep(now);
      pair = this.pairs.get(key);
      if (!pair) this.pairs.set(key, (pair = new Window(LOOP_WINDOW_MS)));
      const limit = this.effective(loop, s?.loopFactor);
      if (pair.count(now) >= limit) {
        this.edit((d) => {
          const loops = (d.loops ??= []);
          if (loops.length < MAX_LOOPS) loops.push({ a: from, b: to, at: now, last: now, held: 1, limit });
          else {
            this.extra.add(key);
            const more = (d.more ??= { pairs: 0, held: 0 });
            more.pairs++;
            more.held++;
            (more.stopped ??= []).push(key);
          }
        });
        this.flush();
        return { ok: false, kind: 'loop', text: loopText(from, to, limit), tripped: true, notice: loopNotice(from, to, limit) };
      }
    }

    if (rate > 0) this.rate.add(now);
    pair?.add(now);
    if (changed) this.flush();
    return { ok: true };
  }

  /** The person pressed Allow more: every trip is cleared and each kind that tripped gets twice the room. */
  allowMore(): void {
    const s = this.st();
    if (!s?.rate && !s?.loops && !s?.more) return;
    this.edit((d) => {
      if (d.rate) d.rateFactor = Math.min(MAX_FACTOR, (d.rateFactor ?? 1) * 2);
      if (d.loops || d.more) d.loopFactor = Math.min(MAX_FACTOR, (d.loopFactor ?? 1) * 2);
      delete d.rate;
      delete d.loops;
      delete d.more;
    });
    this.extra.clear();
    this.flush();
  }

  private effective(limit: number, factor: number | undefined): number {
    return Math.trunc(limit) * (factor ?? 1);
  }

  private st(): MessageGuardState | undefined {
    if (!this.loaded) {
      this.loaded = true;
      this.state = sanitizeGuardState(this.opts.load());
      this.extra = new Set(this.state?.more?.stopped);
    }
    return this.state;
  }

  /** Changes the saved part (creating it if needed); `flush` saves it. */
  private edit(fn: (d: MessageGuardState) => void): MessageGuardState {
    const d = (this.state ??= {});
    fn(d);
    return d;
  }

  private flush(): void {
    const s = this.state;
    if (s) {
      if (!s.loops?.length) delete s.loops;
      if (!s.more?.pairs) delete s.more;
    }
    this.state = s && Object.keys(s).length ? s : undefined;
    this.opts.save(this.state ? structuredClone(this.state) : undefined);
  }

  /** Forgets pairs with nothing in their window, at most once a window. */
  private sweep(now: number): void {
    if (now - this.lastSweep < LOOP_WINDOW_MS) return;
    this.lastSweep = now;
    for (const [k, w] of this.pairs) if (w.count(now) === 0) this.pairs.delete(k);
  }
}

// ---- the words: to the agent refused, and the one notice for the person ----

function loopText(a: string, b: string, limit: number): string {
  return `Error: Masthead stopped passing messages between "${a}" and "${b}": ${limit + 1} in 10 minutes looks like a loop. Do not send it again; put what you need in your report, or end your turn. The person was asked whether to allow more.`;
}

function rateText(limit: number): string {
  return `Error: agents in this chat sent more than ${limit} messages in a minute, so Masthead is holding messages back. Wait a minute or end your turn; put what you need in your report. The person was told.`;
}

function loopNotice(a: string, b: string, limit: number): string {
  return `"${a}" and "${b}" sent each other ${limit + 1} messages in 10 minutes, which looks like a loop, so Masthead stopped passing them on. Allow more on the card lets them carry on.`;
}

function rateNotice(limit: number): string {
  return `Agents in this chat sent more than ${limit} messages in a minute, so Masthead is holding some back. Allow more on the card raises the limit for this chat.`;
}
