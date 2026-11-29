import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  sanitizeTerminalText,
  terminalGraphemes,
  terminalTextWidth,
  truncateTerminalText,
} from '../server/terminal/text.ts';

test('terminal text: ESC, C0/C1, and OSC control bytes become visible text', () => {
  const raw = '\u001b]0;title\u0007 body\u009d8;;https://example.test\u009c\u001b[31mred\u001b[0m';
  assert.equal(
    sanitizeTerminalText(raw),
    '\\x1B]0;title\\x07 body\\x9D8;;https://example.test\\x9C\\x1B[31mred\\x1B[0m',
  );
  assert.equal(sanitizeTerminalText('a\u0000\u007f\u0085z'), 'a\\x00\\x7F\\x85z');
});

test('terminal text: tabs and LF survive only in content mode', () => {
  assert.equal(sanitizeTerminalText('one\ttwo\nthree'), 'one\\x09two\\x0Athree');
  assert.equal(sanitizeTerminalText('one\ttwo\nthree', { content: true }), 'one\ttwo\nthree');
  assert.equal(sanitizeTerminalText('a\rb\u2028c\u2029d', { content: true }), 'a\\x0Db\\u2028c\\u2029d');
});

test('terminal text: bidi formatting controls are escaped while joining emoji remains intact', () => {
  const value = 'left\u202eexe\u2066safe\u2069 👩‍👩‍👧‍👦';
  assert.equal(sanitizeTerminalText(value), 'left\\u202Eexe\\u2066safe\\u2069 👩‍👩‍👧‍👦');
});

test('terminal text: graphemes keep combining marks, flags, and joined emoji together', () => {
  assert.deepEqual(terminalGraphemes('e\u0301🇺🇸👩‍👩‍👧‍👦'), ['e\u0301', '🇺🇸', '👩‍👩‍👧‍👦']);
});

test('terminal text: width uses terminal cells for wide characters and tab stops', () => {
  assert.equal(terminalTextWidth('abc'), 3);
  assert.equal(terminalTextWidth('界a'), 3);
  assert.equal(terminalTextWidth('e\u0301'), 1);
  assert.equal(terminalTextWidth('\u05b0'), 0, 'standalone combining marks use no cells');
  assert.equal(terminalTextWidth('🇺🇸👩‍👩‍👧‍👦'), 4);
  assert.equal(terminalTextWidth('1234567\tx'), 9);
  assert.equal(terminalTextWidth('one\ntoolong'), 7);
  assert.equal(terminalTextWidth('\u001b[31mX'), 9, 'escaped controls have their visible width');
});

test('terminal text: truncation respects cell limits and never splits a grapheme', () => {
  assert.equal(truncateTerminalText('abcdef', 4), 'abc…');
  assert.equal(truncateTerminalText('a界bc', 4), 'a界…');
  assert.equal(truncateTerminalText('e\u0301xy', 2), 'e\u0301…');
  assert.equal(truncateTerminalText('🇺🇸xy', 3), '🇺🇸…');
  assert.equal(truncateTerminalText('a\nbcdef', 3), 'a\nbc…');
  assert.equal(truncateTerminalText('abcdef', 2, '>>'), '>>');
  assert.equal(terminalTextWidth(truncateTerminalText('\u001b[31m12345', 8)), 8);
});
