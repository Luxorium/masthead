/**
 * When Masthead tidies a team, in one place (docs/wiki/Compact-Team.md, "When it runs").
 *
 * - An agent's memory is **full** at TIDY_MEMORY_SHARE (70 %) of its window or at `compactTokens`
 *   tokens (setting, default DEFAULT_COMPACT_TOKENS = 200,000), whichever comes first.
 * - **Tidying the team** (the lead chooses who stays, the rest are archived, everyone who stays
 *   compacts) starts when 10 helpers have finished since the last tidy (TIDY_HELPERS), or when the
 *   lead's memory is full. Masthead checks at the lead's turn end, when a report reaches the lead,
 *   when a helper finishes, and every TIDY_CHECK_MS while anything works.
 *   - The helper count may start it at any of those moments, even mid-turn: the lead reads the
 *     request at its next step, archiving and the helpers' compaction are safe, and the lead itself
 *     compacts when its turn ends.
 *   - A full memory starts it only while the lead is between turns. During a turn the lead's own
 *     program compacts it near `programWindow()` (Claude Code's auto-compaction; Masthead sets that
 *     window so that the 70 % mark is `compactTokens`).
 * - **A helper's own memory**: a helper whose memory is full compacts at its next safe point: when its
 *   turn ends and it goes on waiting (its process is up), or, once finished, just before its next piece
 *   of work is delivered. Never during a turn, never with background commands running.
 * - At most TIDY_PARALLEL (3) compactions run at once in a conversation, team tidies and helpers'
 *   own compactions together.
 * - The last COMPACT_HISTORY_MAX runs are kept with the chat (meta.compactHistory).
 */
import type { CompactRun, CompactTrigger, Settings } from '../../shared/protocol.js';

/** Helpers finished since the last tidy that set it off. */
export const TIDY_HELPERS = 10;
/** The share of an agent's window at which its memory counts as full. */
export const TIDY_MEMORY_SHARE = 0.7;
/** The default for the compactTokens setting. */
export const DEFAULT_COMPACT_TOKENS = 200_000;
/** The range the setting is clamped to. */
export const MIN_COMPACT_TOKENS = 20_000;
export const MAX_COMPACT_TOKENS = 2_000_000;
/** How many compactions run at once in one conversation. */
export const TIDY_PARALLEL = 3;
/** How often the thresholds are checked while anything works (on the shared timer). */
export const TIDY_CHECK_MS = 2 * 60_000;
/** How long after a failed own compaction a helper is not tried again. */
export const HELPER_RETRY_MS = 10 * 60_000;
/** Runs kept in meta.compactHistory, and names kept per list in one run. */
export const COMPACT_HISTORY_MAX = 20;
export const COMPACT_HISTORY_NAMES = 30;

/** The compactTokens setting, or its default for settings saved before it existed. */
export function compactTokens(s: Pick<Settings, 'compactTokens'>): number {
  const n = s.compactTokens;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : DEFAULT_COMPACT_TOKENS;
}

/** Whether an agent's memory counts as full, and how to say so ("75% full", "at 230k tokens"). */
export function memoryFull(u: { context: number; contextMax: number }, tokens: number): { full: boolean; words: string } {
  const share = u.contextMax > 0 ? u.context / u.contextMax : 0;
  if (share >= TIDY_MEMORY_SHARE) return { full: true, words: `${Math.round(share * 100)}% full` };
  if (u.context >= tokens) return { full: true, words: `at ${Math.round(u.context / 1000)}k tokens` };
  return { full: false, words: '' };
}

/**
 * The memory window the lead's own program is given while automatic tidying is on, so that its 70 %
 * mark is `tokens`: between turns Masthead tidies there; a turn that runs on lets the program compact
 * by itself near the window's end (Claude Code: at the window minus its reserve, about 33k tokens).
 */
export function programWindow(tokens: number): number {
  return Math.round(tokens / TIDY_MEMORY_SHARE);
}

/** Adds a run to the history, keeping the newest COMPACT_HISTORY_MAX and capping each name list. */
export function withRun(history: CompactRun[] | undefined, run: CompactRun): CompactRun[] {
  const cap = (names: string[]) => (names.length > COMPACT_HISTORY_NAMES ? [...names.slice(0, COMPACT_HISTORY_NAMES), `+${names.length - COMPACT_HISTORY_NAMES} more`] : names);
  const entry: CompactRun = { ...run, archived: cap(run.archived), compacted: cap(run.compacted), failed: run.failed.slice(0, COMPACT_HISTORY_NAMES) };
  return [...(Array.isArray(history) ? history : []), entry].slice(-COMPACT_HISTORY_MAX);
}

const TRIGGER_WORDS: Record<CompactTrigger, string> = {
  person: '/compact',
  'turn-end': "the lead's turn end",
  report: 'a report',
  finished: 'a helper finishing',
  timer: 'the timer',
  'helper-memory': "a helper's memory",
};

/** One line per run, for read_archive's index: "- 2026-11-28 14:05, the timer (the lead's memory is at 230k tokens): archived 3; compacted alpha, charlie; not compacted: bravo (still working), 1m10s." */
export function historyLines(history: CompactRun[] | undefined, at: (ms: number) => string): string[] {
  return (Array.isArray(history) ? history : []).map((r) => {
    const what = [r.archived.length ? `archived ${r.archived.length}` : '', r.compacted.length ? `compacted ${r.compacted.join(', ')}` : '', r.failed.length ? `not compacted: ${r.failed.map((f) => `${f.name} (${f.brief ?? f.why})`).join(', ')}` : '']
      .filter(Boolean)
      .join('; ');
    const s = Math.round(r.ms / 1000);
    return `- ${at(r.at)}, ${TRIGGER_WORDS[r.trigger] ?? r.trigger}${r.reason ? ` (${r.reason})` : ''}: ${r.outcome === 'cancelled' ? 'cancelled' : what || 'nothing to do'}, ${s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`}.`;
  });
}

/** At most `n` tasks at once; the rest wait their turn in order. */
export class Limiter {
  private active = 0;
  private waiting: Array<() => void> = [];
  constructor(private readonly n: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    // A finishing task hands its place straight to the next in line, so a newcomer cannot slip in between.
    if (this.active >= this.n) await new Promise<void>((r) => this.waiting.push(r));
    else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
  get running(): number {
    return this.active;
  }
}
