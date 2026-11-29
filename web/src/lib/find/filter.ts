// The chat list's search and its two filters, as pure functions (tested in web/test/find-filter.test.ts).
// No DOM and no store: the sidebar and the next/previous-chat keys both use them.

export type ChatFilter = 'all' | 'needs' | 'working';

/** What a chat row needs for searching: its title, its folder, and whether it is working. */
export interface Searchable {
  id: string;
  title: string;
  cwd: string;
  busy?: boolean;
}

/** Lower case without accents, so "Cafe" finds "Café" and "ÉTÉ" finds "été". */
export function fold(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
}

/** The words of a search; every one must appear in the title or the folder, in any order. */
export function queryWords(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/**
 * Folded title and folder per chat, by their text: typing re-runs the filter on every key, and folding
 * hundreds of titles each time is the only real work. Cleared when it grows past a few thousand.
 */
const folded = new Map<string, string>();
function haystack(c: Searchable): string {
  const key = `${c.title}\n${c.cwd}`;
  let hit = folded.get(key);
  if (hit === undefined) {
    if (folded.size > 4000) folded.clear();
    hit = fold(key);
    folded.set(key, hit);
  }
  return hit;
}

/** Whether a chat's title or folder holds every word. No words: every chat matches. */
export function matches(c: Searchable, words: string[]): boolean {
  if (words.length === 0) return true;
  const h = haystack(c);
  return words.every((w) => h.includes(w));
}

/**
 * The chats to show, in the list's order: those matching the search, then only those that need an
 * answer ("Needs you") or have an agent working ("Working") when that filter is on.
 */
export function filterChats<C extends Searchable>(chats: readonly C[], query: string, filter: ChatFilter, waiting: (id: string) => number): C[] {
  const words = queryWords(query);
  if (words.length === 0 && filter === 'all') return chats as C[];
  return chats.filter((c) => {
    if (filter === 'needs' && waiting(c.id) <= 0) return false;
    if (filter === 'working' && !c.busy) return false;
    return matches(c, words);
  });
}

/** The chat to open with the next (+1) or previous (-1) key: none open starts at the top; the ends stay put. */
export function stepChat(ids: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return ids[0]!;
  const next = at + step;
  return next < 0 || next >= ids.length ? null : ids[next]!;
}

/** The tab's title: the number of answers waiting in front, when there are any ("(2) Fix the tests · Masthead"). */
export function tabTitle(chatTitle: string | null | undefined, waiting: number, app: string): string {
  const name = chatTitle ? `${chatTitle} · ${app}` : app;
  if (!(waiting > 0)) return name;
  return `(${waiting > 99 ? '99+' : Math.floor(waiting)}) ${name}`;
}
