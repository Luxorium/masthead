// The message box's two menus, as plain functions: which menu the text before the caret asks for,
// filtering commands, and what choosing an entry puts in the box. No DOM, no store.

/** `/` at the very start of the box (until the first space), or `@` at the start of a word. */
export interface Trigger {
  kind: 'command' | 'file';
  /** What follows the `/` or `@` up to the caret. */
  query: string;
  /** Where the `/` or `@` is. */
  start: number;
  /** The end of the word it starts (the caret may be inside it). */
  end: number;
}

export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const rest = /^\S*/.exec(text.slice(caret))![0];
  // A slash command is the first word; a path such as /home/me/notes is not one.
  const cmd = /^\/([^\s/]*)$/.exec(before);
  if (cmd && !rest.includes('/')) return { kind: 'command', query: cmd[1]!, start: 0, end: caret + rest.length };
  const at = /(?:^|\s)@(\S*)$/.exec(before);
  if (at) return { kind: 'file', query: at[1]!, start: caret - at[1]!.length - 1, end: caret + rest.length };
  return null;
}

function subsequence(q: string, s: string): boolean {
  let i = 0;
  for (const ch of s) if (ch === q[i]) i++;
  return i === q.length;
}

/** Commands whose name matches `query`: starting with it first, then containing it, then with its letters in order. */
export function filterCommands<C extends { name: string }>(items: readonly C[], query: string): C[] {
  const q = query.toLowerCase();
  if (!q) return [...items];
  const rank = (name: string) => {
    const n = name.toLowerCase();
    if (n.startsWith(q) || n.split(':').some((part) => part.startsWith(q))) return 0;
    if (n.includes(q)) return 1;
    return subsequence(q, n) ? 2 : -1;
  };
  return items
    .map((item, i) => ({ item, i, r: rank(item.name) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}

/** The text after choosing: the trigger's word replaced by `insert` and one space; `caret` goes after the space. */
export function applyChoice(text: string, trigger: Trigger, insert: string): { text: string; caret: number } {
  const tail = text.slice(trigger.end);
  const spaced = /^\s/.test(tail);
  const next = `${text.slice(0, trigger.start)}${insert}${spaced ? '' : ' '}${tail}`;
  return { text: next, caret: trigger.start + insert.length + 1 };
}

/** A file path for a menu row: its name, and the folder it is in (empty at the top). */
export function splitPath(path: string): { name: string; dir: string } {
  const i = path.lastIndexOf('/');
  return i < 0 ? { name: path, dir: '' } : { name: path.slice(i + 1), dir: path.slice(0, i) };
}

/**
 * A file name from disk with its hidden and direction-changing characters (controls, zero-width
 * marks, bidirectional overrides) shown as visible marks, so a name cannot pass for another.
 * Stand-in until the shared web/src/lib/visible.ts lands; then this is replaced by its import.
 */
export function showHidden(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`);
}
