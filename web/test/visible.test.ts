import { describe, expect, it } from 'vitest';
import { hasHidden, hiddenParts, markOf, showHidden } from '../src/lib/visible.ts';

describe('visible: hidden characters as marks', () => {
  const marked = [0x0, 0x7, 0xb, 0xd, 0x1b, 0x7f, 0x85, 0x9f, 0xad, 0x61c, 0x180e, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff, 0xe0041, 0xe007f];
  it.each(marked.map((c) => [c.toString(16), c]))('marks U+%s', (_, c) => {
    const ch = String.fromCodePoint(c as number);
    expect(hasHidden(`a${ch}b`)).toBe(true);
    expect(showHidden(`a${ch}b`)).toBe(`a⟨U+${(c as number).toString(16).toUpperCase().padStart(4, '0')}⟩b`);
  });
  it('turns a right-to-left override in a path into a mark, so the path reads as it is', () => {
    expect(showHidden('/w/run\u202Etxt.sh')).toBe('/w/run⟨U+202E⟩txt.sh');
  });
  it('leaves tabs, newlines, accents, other scripts and plain emoji alone', () => {
    const plain = 'a\tb\nc é 日本語 مرحبا 👋 x';
    expect(hasHidden(plain)).toBe(false);
    expect(showHidden(plain)).toBe(plain);
  });
  it('cuts a text into plain runs and marks', () => {
    expect(hiddenParts('x\u2066y\u2069')).toEqual([
      { text: 'x', hidden: false },
      { text: '⟨U+2066⟩', hidden: true },
      { text: 'y', hidden: false },
      { text: '⟨U+2069⟩', hidden: true },
    ]);
    expect(hiddenParts('plain')).toEqual([{ text: 'plain', hidden: false }]);
  });
  it('takes odd input without throwing', () => {
    for (const v of [undefined, null, 5, {}, ['a'], '']) {
      expect(hasHidden(v)).toBe(false);
      expect(hiddenParts(v)).toEqual([]);
    }
    expect(showHidden(undefined)).toBe('');
    expect(showHidden(7)).toBe('');
    expect(markOf('\u{E0001}')).toBe('⟨U+E0001⟩');
  });
  it('answers the same on repeated calls (no regular-expression state carried over)', () => {
    for (let i = 0; i < 3; i++) expect(hasHidden('a\u200Bb')).toBe(true);
  });
});
