// Characters that change how text reads without showing themselves: they can make a path or a line of
// code look like something else (a right-to-left override turns "run‮txt.sh" into "runhs.txt"). Any text
// an agent program supplies for a person to approve goes through here first, so each such character is
// drawn as a visible mark such as ⟨U+202E⟩ instead. Pure (no DOM).
//
// Marked: direction controls (U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069), zero-width and
// invisible ones (U+00AD, U+034F, U+115F, U+1160, U+17B4, U+17B5, U+180E, U+200B–U+200D, U+2060–U+2064,
// U+3164, U+FEFF, U+FFA0, U+FFF9–U+FFFB, the tag characters U+E0000–U+E007F), and every other control
// character except tab and newline (U+0000–U+001F, U+007F–U+009F). A joiner inside an emoji is marked
// too: on an approval card, seeing every such character matters more than a tidy emoji.

const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu;
const ANY = new RegExp(HIDDEN.source, 'u');

/** The mark drawn for one hidden character, such as ⟨U+202E⟩. */
export function markOf(ch: string): string {
  return `⟨U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`;
}

/** Whether a text holds any character this file marks. Not a string: false. */
export function hasHidden(s: unknown): boolean {
  return typeof s === 'string' && ANY.test(s);
}

/** The text with each hidden character replaced by its mark. Not a string: an empty string. */
export function showHidden(s: unknown): string {
  if (typeof s !== 'string') return '';
  return s.replace(HIDDEN, markOf);
}

/** The text cut into plain runs and marks, so a page can draw the marks apart (`hidden: true`). */
export function hiddenParts(s: unknown): { text: string; hidden: boolean }[] {
  if (typeof s !== 'string' || !s) return [];
  const out: { text: string; hidden: boolean }[] = [];
  let at = 0;
  for (const m of s.matchAll(HIDDEN)) {
    if (m.index > at) out.push({ text: s.slice(at, m.index), hidden: false });
    out.push({ text: markOf(m[0]), hidden: true });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at), hidden: false });
  return out;
}
