// Words for the tidying history (store.compactHistory, shown by CompactHistory.svelte). Pure, so it
// can be tested without a page.
import { displayName, type CompactRun } from '../../../../shared/protocol.ts';
import { T } from '../text.ts';

/** How many names a capped list stands for: the server ends a long one with "+12 more". */
export function nameCount(names: string[]): number {
  const more = /^\+(\d+) more$/.exec(names.at(-1) ?? '');
  return more ? names.length - 1 + Number(more[1]) : names.length;
}

/** Names as people see them ("Bravo, Alpha II, +12 more"). */
export function nameList(names: string[]): string {
  return names.map((n) => (n.startsWith('+') ? n : displayName(n))).join(', ');
}

/** A run's start in local time: the time alone today, with the day before that. */
export function runWhen(at: number, now = Date.now()): string {
  const d = new Date(at);
  const today = d.toDateString() === new Date(now).toDateString();
  return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/** What a run did, in a few words: "archived 3, compacted 5, 1 could not be compacted", or "cancelled". */
export function runWhat(r: CompactRun): string {
  if (r.outcome === 'cancelled') return T.compact.historyCancelled;
  const archived = nameCount(r.archived);
  const compacted = nameCount(r.compacted);
  const parts = [
    archived > 0 ? T.compact.historyArchived(archived) : '',
    compacted > 0 ? T.compact.historyCompacted(compacted) : '',
    r.failed.length > 0 ? T.compact.historyFailedCount(r.failed.length) : '',
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : T.compact.historyNothing;
}

/** What set a run off, in plain words (an unknown trigger from a newer server is shown as it is). */
export function triggerWords(trigger: string): string {
  return T.compact.triggers[trigger] ?? trigger;
}
