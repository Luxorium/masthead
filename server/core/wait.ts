// The wait tool, `wait_for_news` (0.3.0): a way for an agent to wait that is not `sleep`. A shell call holds the agent
// deaf (a message reaches the model only after the tool returns); it returns as soon as something
// reaches the agent. The conversation records what reached whom (wake) and runs the waits; this file
// keeps the bookkeeping and the words, so the conversation's own edits stay small.

/** The longest one wait may last. Every backend that runs team tools holds a call this long (live-checked). */
export const WAIT_MAX_SECONDS = 900;

/** What ended a wait early: something delivered to the agent, or one of its background commands ending. */
export type Wake =
  | { kind: 'report'; from: string }
  | { kind: 'message'; from: string }
  | { kind: 'person' }
  | { kind: 'background' }
  /** A note from Masthead itself (a reminder, "no answer", a restart notice). */
  | { kind: 'note' };

export type WaitEnd = Wake | 'timeout' | 'cancelled';

/** What the tool returns. `early`: it had arrived before the wait began (the model has not read it yet). */
export function waitText(end: WaitEnd, seconds: number, early = false): string {
  if (end === 'timeout') return `Waited ${seconds} s; nothing arrived.`;
  if (end === 'cancelled') return 'The wait was cancelled.';
  const what =
    end.kind === 'report'
      ? `A report from "${end.from}" arrived`
      : end.kind === 'message'
        ? `A message from "${end.from}" arrived`
        : end.kind === 'person'
          ? 'The person wrote to you'
          : end.kind === 'background'
            ? 'A background command of yours ended'
            : 'Masthead sent you a note';
  return `${what}${early ? ' before you called wait_for_news' : ''}.`;
}

interface Pending {
  end(e: WaitEnd): void;
}

/**
 * The waits of one conversation's agents, by agent id. Times are wall-clock ms (Date.now), the same
 * clock as the runtime's `Agent.stepSince`; the timer comes from the caller so tests need not sleep.
 */
export class Waits {
  private pending = new Map<string, Pending>();
  /** The latest thing delivered to each agent, and when. */
  private last = new Map<string, { at: number; wake: Wake }>();

  constructor(
    private after: (ms: number, fn: () => void) => () => void,
    private now: () => number = Date.now,
  ) {}

  /** Something reached the agent: remembered, and a pending wait ends with it. */
  wake(id: string, wake: Wake): void {
    this.last.set(id, { at: this.now(), wake });
    this.pending.get(id)?.end(wake);
  }

  /** What reached the agent after `since` (its current step began), if anything: the model has not read it yet. */
  since(id: string, since: number): Wake | undefined {
    const l = this.last.get(id);
    return l && l.at > since ? l.wake : undefined;
  }

  waiting(id: string): boolean {
    return this.pending.has(id);
  }

  /** Waits up to `ms`; settles with what ended it. Only one wait per agent: a second one is the caller's error. */
  start(id: string, ms: number): Promise<WaitEnd> {
    return new Promise<WaitEnd>((resolve) => {
      let stop = () => {};
      const p: Pending = {
        end: (e) => {
          if (this.pending.get(id) !== p) return;
          this.pending.delete(id);
          stop();
          resolve(e);
        },
      };
      this.pending.set(id, p);
      stop = this.after(ms, () => p.end('timeout'));
    });
  }

  /** Ends the agent's wait, if any (its turn, process or life ended). Returns whether one was pending. */
  cancel(id: string): boolean {
    const p = this.pending.get(id);
    p?.end('cancelled');
    return !!p;
  }

  /** Forgets the agent (it ended): nothing it was sent before counts for a later wait. */
  forget(id: string): void {
    this.cancel(id);
    this.last.delete(id);
  }
}
