import { describe, expect, it } from 'vitest';
import { changeStat, fileChanges, lineDiff, looksBinary, MAX_LINE_CHARS, MAX_LINES, parseUnified, shellCommand, splitLines, type DiffLine } from '../src/lib/diff.ts';

/** Lines as "+a", "-b", " c", "@12" for short assertions. */
const flat = (lines: DiffLine[]) => lines.map((l) => (l.kind === 'gap' ? `@${l.at ?? '?'}` : `${{ add: '+', del: '-', same: ' ' }[l.kind]}${l.text}`));

describe('splitLines', () => {
  it('splits on \\n and \\r\\n and drops the empty line after a final newline', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a')).toEqual(['a']);
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\r\nb')).toEqual(['a', 'b']);
    expect(splitLines('\n')).toEqual(['']);
    expect(splitLines('a\n\n')).toEqual(['a', '']);
  });
});

describe('lineDiff', () => {
  it('keeps the common start and end, removed lines before added ones', () => {
    expect(flat(lineDiff(['a', 'b', 'c'], ['a', 'B', 'c']))).toEqual([' a', '-b', '+B', ' c']);
  });
  it('finds lines kept in the middle', () => {
    expect(flat(lineDiff(['x', 'keep', 'y'], ['keep', 'z']))).toEqual(['-x', ' keep', '-y', '+z']);
  });
  it('handles empty sides', () => {
    expect(flat(lineDiff([], ['a']))).toEqual(['+a']);
    expect(flat(lineDiff(['a'], []))).toEqual(['-a']);
    expect(lineDiff([], [])).toEqual([]);
  });
  it('is all removed then all added when the middle is too big to compare, without hanging', () => {
    const a = Array.from({ length: 1500 }, (_, i) => `old ${i}`);
    const b = Array.from({ length: 1500 }, (_, i) => `new ${i}`);
    const t0 = Date.now();
    const d = lineDiff(a, b);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(d.filter((l) => l.kind === 'del')).toHaveLength(1500);
    expect(d[0]).toEqual({ kind: 'del', text: 'old 0' });
    expect(d[1500]).toEqual({ kind: 'add', text: 'new 0' });
  });
});

describe('parseUnified', () => {
  it('reads hunks as Codex sends them, a first hunk at the top without a gap line', () => {
    expect(flat(parseUnified('@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n'))).toEqual([' one', '-two', '+TWO', ' three']);
  });
  it('marks later hunks with the line they start at, and skips headers and "No newline" notes', () => {
    const text = '--- a/x\n+++ b/x\n@@ -10,2 +12,2 @@\n a\n-b\n+c\n\\ No newline at end of file\n@@ -40 +42 @@\n-d\n+e';
    expect(flat(parseUnified(text))).toEqual(['@12', ' a', '-b', '+c', '@42', '-d', '+e']);
  });
  it('keeps a blank context line that lost its leading space, and an odd hunk header as a plain gap', () => {
    expect(flat(parseUnified('@@ -1,3 +1,3 @@\n a\n\n-b\n@@ odd @@\n+c'))).toEqual([' a', ' ', '-b', '@?', '+c']);
  });
});

describe('looksBinary', () => {
  it('says yes to a NUL or many control characters, no to text with tabs, newlines and colour codes', () => {
    expect(looksBinary('')).toBe(false);
    expect(looksBinary('plain\ttext\r\nmore')).toBe(false);
    expect(looksBinary('\u001b[31mred\u001b[0m text that is mostly words')).toBe(false);
    expect(looksBinary('PNG\u0000\u0001')).toBe(true);
    expect(looksBinary('\u0001\u0002\u0003\u0004abc')).toBe(true);
    expect(looksBinary('���ab')).toBe(true);
  });
});

describe('fileChanges: Claude Code', () => {
  it('draws an Edit with counts and the replace-all flag', () => {
    const [f] = fileChanges('Edit', { file_path: '/w/a.ts', old_string: 'a\nb\nc', new_string: 'a\nB\nB2\nc', replace_all: true })!;
    expect(f).toMatchObject({ path: '/w/a.ts', action: 'edit', added: 2, removed: 1, binary: false, hidden: 0, everyMatch: true });
    expect(flat(f!.lines)).toEqual([' a', '-b', '+B', '+B2', ' c']);
  });
  it('draws a Write as all added lines', () => {
    const [f] = fileChanges('Write', { file_path: '/w/new.md', content: '# Title\n\nText\n' })!;
    expect(f).toMatchObject({ action: 'write', added: 3, removed: 0 });
    expect(changeStat([f!])).toEqual({ kind: 'lines', n: 3 });
  });
  it('draws an empty Write as an empty file', () => {
    const [f] = fileChanges('Write', { file_path: '/w/empty', content: '' })!;
    expect(f).toMatchObject({ action: 'write', added: 0, lines: [] });
  });
  it('draws NotebookEdit cells: new text, a new cell, a deleted cell', () => {
    expect(fileChanges('NotebookEdit', { notebook_path: '/w/n.ipynb', cell_id: 'c1', new_source: 'x = 1\ny = 2' })![0]).toMatchObject({ action: 'cell', added: 2, cell: { id: 'c1', mode: 'replace' } });
    expect(fileChanges('NotebookEdit', { notebook_path: '/w/n.ipynb', new_source: 'z', edit_mode: 'insert' })![0]!.cell).toEqual({ mode: 'insert' });
    const gone = fileChanges('NotebookEdit', { notebook_path: '/w/n.ipynb', cell_id: 'c2', edit_mode: 'delete' })![0]!;
    expect(gone).toMatchObject({ lines: [], cell: { id: 'c2', mode: 'delete' } });
    expect(changeStat([gone])).toBeNull();
  });
});

describe('fileChanges: Codex apply_patch (shapes seen from codex-cli 0.172)', () => {
  const input = {
    changes: [
      { path: '/w/b.txt', kind: { type: 'update', move_path: null }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n' },
      { path: '/w/c.txt', kind: { type: 'delete' }, diff: 'gone\n' },
      { path: '/w/d.txt', kind: { type: 'update', move_path: '/w/e.txt' }, diff: '@@ -1,2 +1,2 @@\n-x\n+y\n keep\n\n\nMoved to: /w/e.txt' },
      { path: '/w/new.txt', kind: { type: 'add' }, diff: 'alpha\nbeta\ngamma\n' },
    ],
    grantRoot: null,
  };
  it('draws every file: an edit, a delete, a move (without the "Moved to" line) and a new file', () => {
    const files = fileChanges('apply_patch', input)!;
    expect(files.map((f) => [f.path, f.action, f.added, f.removed])).toEqual([
      ['/w/b.txt', 'edit', 1, 1],
      ['/w/c.txt', 'delete', 0, 1],
      ['/w/d.txt', 'move', 1, 1],
      ['/w/new.txt', 'create', 3, 0],
    ]);
    expect(files[2]!.movedTo).toBe('/w/e.txt');
    expect(flat(files[2]!.lines)).toEqual(['-x', '+y', ' keep']);
    expect(flat(files[1]!.lines)).toEqual(['-gone']);
    expect(changeStat(files)).toEqual({ kind: 'counts', added: 5, removed: 3 });
  });
  it('takes a kind given as a plain string, and skips changes without a path', () => {
    const files = fileChanges('apply_patch', { changes: [{ path: '/w/a', kind: 'add', diff: 'a' }, { kind: 'add', diff: 'b' }, null, 7] })!;
    expect(files.map((f) => f.action)).toEqual(['create']);
  });
  it('shows an update that is not in hunks as plain lines', () => {
    expect(flat(fileChanges('apply_patch', { changes: [{ path: '/w/a', kind: { type: 'update' }, diff: 'just text' }] })![0]!.lines)).toEqual([' just text']);
  });
});

describe('fileChanges: odd input never throws', () => {
  const odd: Array<[string, unknown]> = [
    ['Edit', null],
    ['Edit', undefined],
    ['Edit', 'a string'],
    ['Edit', [1, 2]],
    ['Edit', {}],
    ['Edit', { file_path: 5, old_string: 'a', new_string: 'b' }],
    ['Edit', { file_path: '/x' }],
    ['Write', { file_path: '/x', content: 42 }],
    ['NotebookEdit', { notebook_path: '/x' }],
    ['apply_patch', { changes: 'nope' }],
    ['apply_patch', { changes: [] }],
    ['apply_patch', { changes: [{ nothing: true }] }],
    ['apply_patch', null],
    ['Edit', { clipped: '{"file_path":"/x","old_string":"a' }],
    ['Read', { file_path: '/x' }],
    ['mcp__x__y', { file_path: '/x', content: 'a' }],
  ];
  it.each(odd)('%s %j is not recognised (the plain view stays)', (tool, input) => {
    expect(fileChanges(tool, input)).toBeNull();
  });
  it('fills a missing side of an Edit with nothing', () => {
    expect(flat(fileChanges('Edit', { file_path: '/x', new_string: 'a' })![0]!.lines)).toEqual(['+a']);
    expect(flat(fileChanges('Edit', { file_path: '/x', old_string: 'a', new_string: null })![0]!.lines)).toEqual(['-a']);
  });
  it('keeps at most MAX_LINES lines of a huge write, counting them all', () => {
    const content = Array.from({ length: MAX_LINES + 500 }, (_, i) => `line ${i}`).join('\n');
    const [f] = fileChanges('Write', { file_path: '/x', content })!;
    expect(f!.lines).toHaveLength(MAX_LINES);
    expect(f!.hidden).toBe(500);
    expect(f!.added).toBe(MAX_LINES + 500);
  });
  it('cuts a very long line, with an ellipsis', () => {
    const [f] = fileChanges('Write', { file_path: '/x', content: 'y'.repeat(200_000) })!;
    const l = f!.lines[0] as { text: string };
    expect(l.text).toHaveLength(MAX_LINE_CHARS + 1);
    expect(l.text.endsWith('…')).toBe(true);
  });
  it('does not draw binary-looking text', () => {
    const [w] = fileChanges('Write', { file_path: '/x.png', content: '\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR' })!;
    expect(w).toMatchObject({ binary: true, lines: [], added: 0 });
    expect(changeStat([w!])).toBeNull();
    const [e] = fileChanges('Edit', { file_path: '/x', old_string: 'a', new_string: 'b\u0000c' })!;
    expect(e).toMatchObject({ binary: true, lines: [] });
    const [p] = fileChanges('apply_patch', { changes: [{ path: '/x', kind: { type: 'add' }, diff: '\u0000\u0001\u0002' }] })!;
    expect(p).toMatchObject({ binary: true, action: 'create' });
  });
  it('compares a big Edit quickly', () => {
    const before = Array.from({ length: 900 }, (_, i) => `row ${i}`).join('\n');
    const after = before.replace('row 450', 'row 450 changed');
    const t0 = Date.now();
    const [f] = fileChanges('Edit', { file_path: '/x', old_string: before, new_string: after })!;
    expect(Date.now() - t0).toBeLessThan(2000);
    expect([f!.added, f!.removed]).toEqual([1, 1]);
  });
});

describe('changeStat', () => {
  it('is nothing for no files', () => expect(changeStat([])).toBeNull());
  it('counts an edit, and lines for a delete', () => {
    expect(changeStat(fileChanges('Edit', { file_path: '/x', old_string: 'a', new_string: 'b\nc' })!)).toEqual({ kind: 'counts', added: 2, removed: 1 });
    expect(changeStat(fileChanges('apply_patch', { changes: [{ path: '/x', kind: { type: 'delete' }, diff: 'a\nb' }] })!)).toEqual({ kind: 'lines', n: 2 });
  });
});

describe('shellCommand', () => {
  it('reads Bash and Codex shell inputs', () => {
    expect(shellCommand('Bash', { command: 'ls -la', description: 'List files' })).toEqual({ command: 'ls -la', description: 'List files' });
    expect(shellCommand('shell', { command: "/usr/bin/bash -lc 'ls'", cwd: '/w' })).toEqual({ command: "/usr/bin/bash -lc 'ls'", cwd: '/w' });
  });
  it('is null for other tools and odd input', () => {
    expect(shellCommand('Read', { command: 'ls' })).toBeNull();
    expect(shellCommand('Bash', null)).toBeNull();
    expect(shellCommand('Bash', { command: ['ls'] })).toBeNull();
    expect(shellCommand('shell', { command: null, cwd: '/w' })).toBeNull();
    expect(shellCommand('shell', { command: 'ls', cwd: 5 })).toEqual({ command: 'ls' });
  });
});
