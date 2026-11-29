// Why a program, or the group it ran in, ended: in plain words, the same way for every backend. The
// Claude Code adapter uses it for an out-of-memory stop; the Codex app-server exposes it for its exit
// handling (AppServerProcess.exitReason in codex/cli.ts).
import type { ScopeOutcome } from './types.js';

export type ExitKind = 'out-of-memory' | 'stopped' | 'killed' | 'crashed' | 'exited' | 'unknown';

/** Signals someone sends to end a program: when Masthead did not send it, something outside Masthead did. */
export const KILL_SIGNALS = ['SIGKILL', 'SIGTERM', 'SIGINT', 'SIGHUP'];
/** Signals a program gets from its own fault: a crash, not a stop from outside. */
export const CRASH_SIGNALS = ['SIGSEGV', 'SIGABRT', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGTRAP', 'SIGSYS'];

export interface ExitFacts {
  /** Masthead asked it to end. */
  requested?: boolean;
  /** The exit code, when it exited by itself. */
  code?: number | null;
  /** The signal that ended it, when one did. */
  signal?: string | null;
  /** What its group says, when it ran in one (ProcessScope.outcome). */
  outcome?: ScopeOutcome | null;
}

export interface ExitReason {
  kind: ExitKind;
  /** The group's memory limit in bytes, for an out-of-memory end under a limit. */
  limitBytes: number | null;
  /** A clause to follow the program's name: "Codex ran out of memory (…)". No log lines, no paths. */
  text: string;
}

export function formatLimit(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

/**
 * Out of memory wins over everything else (a group stopped for memory also sends its programs
 * SIGTERM); then a stop Masthead asked for; then a crash signal; then a kill signal from outside; then an
 * exit code. Another signal is not guessed at. A program that exits with code 0 on SIGTERM (Codex 0.172
 * does) reads as having ended by itself: the code alone cannot tell.
 */
export function exitReason(f: ExitFacts): ExitReason {
  const o = f.outcome;
  if (o?.outOfMemory) {
    const limit = o.limitBytes;
    return {
      kind: 'out-of-memory',
      limitBytes: limit,
      text: limit ? `ran out of memory: its programs passed the limit of ${formatLimit(limit)} per agent, so the system stopped them` : 'ran out of memory: the computer had none left, so the system stopped its programs',
    };
  }
  if (f.requested) return { kind: 'stopped', limitBytes: null, text: 'was stopped by Masthead' };
  if (f.signal && CRASH_SIGNALS.includes(f.signal)) return { kind: 'crashed', limitBytes: null, text: `crashed (${f.signal})` };
  if (f.signal && KILL_SIGNALS.includes(f.signal)) return { kind: 'killed', limitBytes: null, text: `was ended from outside Masthead (${f.signal})` };
  if (f.signal) return { kind: 'unknown', limitBytes: null, text: `ended on signal ${f.signal}` };
  if (typeof f.code === 'number') return { kind: 'exited', limitBytes: null, text: `ended by itself (exit code ${f.code})` };
  return { kind: 'unknown', limitBytes: null, text: 'ended for a reason Masthead cannot tell' };
}
