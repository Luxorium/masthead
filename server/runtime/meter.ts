// Counting what agent programs report as running totals, once.
//
// Claude Code's `total_cost_usd` and Codex's thread token totals are running totals for the whole
// session, and a resumed session goes on from the total it saved (sdk.d.ts, SDKResultSuccess
// total_cost_usd: "a resumed or forked session continues from the total its transcript saved"; seen
// live with Claude Code 2.1.332 and codex-cli 0.172.0). An agent is resumed in a new process every time
// it is woken, restarted or compacted while idle, so adding each process's total counts the earlier
// processes again (0.2.1 did; one helper showed $2,000 for $62.85). The agent keeps the last total its
// program reported for the current session and adds only what grew since.
import type { AgentUsage } from '../../shared/protocol.js';

/** The running totals an agent's program last reported for its current session. Stored with the agent. */
export interface Meter {
  cost?: number;
  output?: number;
}

const FIELD = { cost: 'costUsd', output: 'output' } as const;

export class UsageMeter {
  /**
   * `seen`: what was stored with the agent. null for an agent saved before 0.3.0, whose figures were
   * summed per process: then the program's first report for the same session replaces them.
   * `session`: the session `seen` belongs to (the agent's stored session id).
   */
  constructor(
    private seen: Meter | null,
    private session: string | null,
  ) {}

  /** What to store with the agent; undefined while it still holds a figure from before 0.3.0. */
  get stored(): Meter | undefined {
    return this.seen ? { ...this.seen } : undefined;
  }

  /** A session started (or went on). Another session id counts from zero: its totals start there. */
  sessionStarted(id: string): void {
    if (id === this.session) return;
    this.session = id;
    this.seen = {};
  }

  /**
   * Adds a running total the program reported to the agent's usage. Returns whether a figure changed.
   * - grew: the growth is added (also the first report of a resumed process, which goes on from the
   *   total saved with the session);
   * - smaller: the program's count started again (its session saved no total, or it was cleared), so
   *   all of it is new;
   * - 0 after a larger total: a crashed or failed start reports zeros; it says nothing and is ignored;
   * - an agent saved before 0.3.0: the session's own total replaces the summed figure.
   */
  apply(usage: AgentUsage, which: keyof Meter, total: number): boolean {
    if (!Number.isFinite(total) || total < 0) return false;
    const field = FIELD[which];
    if (this.seen === null) {
      if (total === 0) return false;
      this.seen = { [which]: total };
      usage[field] = total;
      if (which === 'cost') delete usage.costOld;
      return true;
    }
    const last = this.seen[which];
    if (last !== undefined && total === last) return false;
    if (last !== undefined && last > 0 && total === 0) return false;
    usage[field] += last !== undefined && total >= last ? total - last : total;
    this.seen[which] = total;
    return true;
  }
}

/** A stored meter as read back from disk: null when there is none (saved before 0.3.0) or it is not one. */
export function storedMeter(x: unknown): Meter | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const m: Meter = {};
  for (const k of ['cost', 'output'] as const) {
    const v = (x as Record<string, unknown>)[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) m[k] = v;
  }
  return m;
}

/**
 * Marks figures loaded from before 0.3.0 that may be too high: a cost summed over more than one turn
 * (each wake-up added the session's whole total again). One turn means one process, so that figure is right.
 */
export function markOldCost(usage: AgentUsage): void {
  if (usage.costUsd > 0 && usage.turns > 1) usage.costOld = true;
}

/** An agent's cost for list_agents, in few tokens: "$1.23", "≥$1.23" (a cut-off turn's cost never came), "$1.23 (may be too high)". */
export function costFact(u: AgentUsage): string {
  return `${u.costPartial ? '≥' : ''}$${u.costUsd.toFixed(2)}${u.costOld ? ' (may be too high)' : ''}`;
}
