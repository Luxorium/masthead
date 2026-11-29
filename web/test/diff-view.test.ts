import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import type { Item, PermissionRequest } from '../../shared/protocol.ts';
import ToolItem from '../src/lib/transcript/ToolItem.svelte';
import PermissionCard from '../src/lib/PermissionCard.svelte';
import { store } from '../src/lib/store.svelte.ts';

type Tool = Extract<Item, { kind: 'tool' }>;
const tool = (name: string, input: unknown, extra: Partial<Tool> = {}): Tool => ({ id: `t-${name}`, ts: 0, kind: 'tool', name, input, done: true, result: 'ok', ...extra });
const ask = (toolName: string, input: unknown): PermissionRequest => ({ id: 'r1', convId: 'c', agentId: 'a', agentName: 'bravo', kind: 'permission', toolName, input, canAlways: false, ts: Date.now() });

const patch = {
  changes: [
    { path: '/w/b.txt', kind: { type: 'update', move_path: null }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n' },
    { path: '/w/c.txt', kind: { type: 'delete' }, diff: 'gone\n' },
    { path: '/w/d.txt', kind: { type: 'update', move_path: '/w/e.txt' }, diff: '@@ -1,2 +1,2 @@\n-x\n+y\n keep\n\n\nMoved to: /w/e.txt' },
    { path: '/w/new.txt', kind: { type: 'add' }, diff: 'alpha\nbeta\ngamma\n' },
  ],
  grantRoot: null,
};

describe('ToolItem: file changes', () => {
  it('says what happened with counts, and draws the diff with signs when opened', async () => {
    const { container } = render(ToolItem, { item: tool('Edit', { file_path: '/w/a.ts', old_string: 'a\nb\nc', new_string: 'a\nB\nB2\nc' }) });
    const line = container.querySelector('.tool-line')!;
    expect(line.textContent).toContain('Edited');
    expect(line.textContent).toContain('/w/a.ts');
    expect(line.querySelector('.stat')!.textContent).toBe('(+2 −1)');
    expect(line.querySelector('.sr-only')!.textContent).toBe('2 lines added, 1 removed');
    expect(container.querySelector('.diff')).toBeNull();
    await fireEvent.click(line);
    expect(container.querySelectorAll('.row.add')).toHaveLength(2);
    expect(container.querySelectorAll('.row.del')).toHaveLength(1);
    expect([...container.querySelectorAll('.row .sign')].map((s) => s.textContent)).toEqual([' ', '−', '+', '+', ' ']);
    expect(container.querySelector('.row.del .sr-only')!.textContent).toBe('Removed:');
    expect(container.querySelector('.row.add .sr-only')!.textContent).toBe('Added:');
    expect(container.querySelector('.file-head')!.textContent).toContain('2 lines added, 1 removed');
    expect(container.textContent).not.toContain('old_string');
  });

  it('folds a long write to its first lines and shows all on request', async () => {
    const content = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');
    const { container } = render(ToolItem, { item: tool('Write', { file_path: '/w/long.md', content }) });
    expect(container.querySelector('.tool-line .stat')!.textContent).toBe('(60 lines)');
    await fireEvent.click(container.querySelector('.tool-line')!);
    expect(container.querySelectorAll('.row.plain')).toHaveLength(40);
    await fireEvent.click(screen.getByRole('button', { name: 'Show all 60 lines' }));
    expect(container.querySelectorAll('.row.plain')).toHaveLength(60);
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  it("draws every file of Codex's apply_patch", async () => {
    const { container } = render(ToolItem, { item: tool('apply_patch', patch) });
    const line = container.querySelector('.tool-line')!;
    expect(line.textContent).toContain('Changed 4 files');
    expect(line.querySelector('.stat')!.textContent).toBe('(+5 −3)');
    await fireEvent.click(line);
    const heads = [...container.querySelectorAll('.file-head')].map((h) => h.querySelector('.verb')!.textContent);
    expect(heads).toEqual(['Edited', 'Deleted', 'Moved', 'Created']);
    expect(container.querySelectorAll('.file')[2]!.textContent).toContain('/w/e.txt');
    expect(container.textContent).not.toContain('Moved to:');
  });

  it('says a single Codex change in words', () => {
    const { container } = render(ToolItem, { item: tool('apply_patch', { changes: [patch.changes[3]] }) });
    expect(container.querySelector('.tool-line')!.textContent).toContain('Created');
    expect(container.querySelector('.tool-line .stat')!.textContent).toBe('(3 lines)');
  });

  it('does not draw binary-looking content', async () => {
    const { container } = render(ToolItem, { item: tool('Write', { file_path: '/w/x.bin', content: 'a\u0000b' }) });
    expect(container.querySelector('.tool-line .stat')).toBeNull();
    await fireEvent.click(container.querySelector('.tool-line')!);
    expect(container.textContent).toContain('This file is not text, so it is not shown here.');
    expect(container.textContent).toContain('Not all of this change is shown here. Show details has all of it.');
    expect(container.querySelectorAll('.row')).toHaveLength(0);
  });

  it('keeps the JSON view for odd or unknown input', async () => {
    for (const item of [tool('Edit', { file_path: '/w/a.ts' }), tool('Mystery', { a: 1 }), tool('Edit', { clipped: '{"file_path":"/w' })]) {
      const { container, unmount } = render(ToolItem, { item });
      await fireEvent.click(container.querySelector('.tool-line')!);
      expect(container.querySelector('.diff')).toBeNull();
      expect(container.querySelector('.tool-body pre')!.textContent).toContain('{');
      unmount();
    }
  });
});

describe('ToolItem: shell commands', () => {
  it('shows the command and its folder, not JSON', async () => {
    const { container } = render(ToolItem, { item: tool('shell', { command: "/usr/bin/bash -lc 'ls'", cwd: '/w' }) });
    expect(container.querySelector('.tool-line')!.textContent).toContain('Ran');
    await fireEvent.click(container.querySelector('.tool-line')!);
    expect(container.querySelector('pre.cmd')!.textContent).toBe("/usr/bin/bash -lc 'ls'");
    expect(container.querySelector('.cwd')!.textContent).toBe('In /w');
    expect(container.textContent).not.toContain('"cwd"');
  });
  it("shows what a Bash command is for", async () => {
    const { container } = render(ToolItem, { item: tool('Bash', { command: 'ls -la', description: 'List files' }) });
    await fireEvent.click(container.querySelector('.tool-line')!);
    expect(container.querySelector('.cmd-desc')!.textContent).toBe('List files');
    expect(container.querySelector('pre.cmd')!.textContent).toBe('ls -la');
  });
});

describe('PermissionCard: file changes and commands', () => {
  it('draws an Edit as a diff in a scrolling region, with no JSON details', () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    const { container } = render(PermissionCard, { request: ask('Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' }) });
    const region = screen.getByRole('region', { name: 'Changes' });
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(region.querySelector('.verb')!.textContent).toBe('Edit');
    expect(region.querySelectorAll('.row.del')).toHaveLength(1);
    expect(region.querySelectorAll('.row.add')).toHaveLength(1);
    expect(container.querySelector('pre.detail')).toBeNull();
    expect(container.textContent).not.toContain('old_string');
    expect(container.textContent).toContain('wants to edit a file');
    screen.getByRole('button', { name: 'Allow' }).click();
    expect(answer).toHaveBeenCalledWith('r1', 'allow');
    answer.mockRestore();
  });

  it('folds a long change in the card at 24 lines', async () => {
    const content = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n');
    const { container } = render(PermissionCard, { request: ask('Write', { file_path: '/w/a', content }) });
    expect(container.querySelectorAll('.row')).toHaveLength(24);
    await fireEvent.click(screen.getByRole('button', { name: 'Show all 30 lines' }));
    expect(container.querySelectorAll('.row')).toHaveLength(30);
  });

  it("draws Codex's apply_patch and says when it asks to write anywhere in a folder", () => {
    const { container } = render(PermissionCard, { request: ask('apply_patch', { ...patch, grantRoot: '/w' }) });
    expect(container.textContent).toContain('wants to change files');
    expect(container.querySelectorAll('.file')).toHaveLength(4);
    expect(container.textContent).toContain('Also asks to write anywhere in /w');
  });

  it('keeps the plain details for a change it cannot read', async () => {
    const { container } = render(PermissionCard, { request: ask('apply_patch', { changes: null, grantRoot: null }) });
    expect(container.querySelector('.diff')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(container.querySelector('pre.detail')!.textContent).toContain('"changes": null');
  });

  it("shows a command's folder", () => {
    const { container } = render(PermissionCard, { request: ask('shell', { command: 'ls', cwd: '/w' }) });
    expect(container.querySelector('pre.detail')!.textContent).toBe('ls');
    expect(container.querySelector('.cwd')!.textContent).toBe('In /w');
    expect(container.textContent).toContain('wants to run a command');
  });
});

const req = ask;

describe('Review: a card cannot hide or disguise a change', () => {
  it('shows where a long −/+ pair differs, says the line is shortened, and offers all of it', async () => {
    const long = 'a'.repeat(1200);
    const { container } = render(PermissionCard, { request: req('Edit', { file_path: '/w/conf', old_string: `${long}safe`, new_string: `${long}evil` }) });
    const rows = [...container.querySelectorAll('.row .txt')].map((t) => t.textContent!);
    expect(rows[0]).toContain('safe');
    expect(rows[1]).toContain('evil');
    expect(container.querySelector('.row .cut')!.textContent).toBe('…1,000 characters left out…');
    expect(container.textContent).toContain('Not all of this change is shown here. Show details has all of it.');
    await fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(container.querySelector('pre.detail')!.textContent).toContain(`${long}evil`);
  });

  it('gives true numbers for a 5000-line write, and Show details holds every line', async () => {
    const content = Array.from({ length: 5000 }, (_, i) => `l${i}`).join('\n');
    const { container } = render(PermissionCard, { request: req('Write', { file_path: '/w/big', content }) });
    expect(container.querySelector('.file-head')!.textContent).toContain('5000 lines');
    await fireEvent.click(screen.getByRole('button', { name: 'Show the first 2000 of 5000 lines' }));
    expect(container.querySelectorAll('.row')).toHaveLength(2000);
    expect(container.textContent).toContain('3000 more lines are not shown here.');
    expect(container.textContent).toContain('Not all of this change is shown here. Show details has all of it.');
    await fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(container.querySelector('pre.detail')!.textContent).toContain('l4999');
  }, 30_000);

  it('draws hidden characters in a path and a line as marks, and says so', () => {
    const request = { ...req('Write', { file_path: '/w/run\u202Etxt.sh', content: 'a\u2066b\u200Bc' }), title: 'bravo wants to write run\u202Etxt.sh' };
    const { container } = render(PermissionCard, { request });
    expect(container.querySelector('.file-head .path')!.textContent).toBe('/w/run⟨U+202E⟩txt.sh');
    expect(container.querySelector('.row .txt')!.textContent).toBe('a⟨U+2066⟩b⟨U+200B⟩c');
    expect(container.querySelector('.head .what')!.textContent).toBe('bravo wants to write run⟨U+202E⟩txt.sh');
    expect(container.textContent).toContain('This change contains hidden characters, shown as ⟨U+…⟩.');
    expect(container.textContent).not.toMatch(/[\u202E\u2066\u200B]/);
  });

  it('draws hidden characters in a command and its folder as marks, and says so', () => {
    const { container } = render(PermissionCard, { request: req('shell', { command: 'cat notes\u202Etxt.sh', cwd: '/w/\u2066x' }) });
    expect(container.querySelector('pre.detail')!.textContent).toBe('cat notes⟨U+202E⟩txt.sh');
    expect(container.querySelector('.cwd')!.textContent).toBe('In /w/⟨U+2066⟩x');
    expect(container.textContent).toContain('This command contains hidden characters, shown as ⟨U+…⟩.');
  });

  it('marks hidden characters in the Codex grant folder', () => {
    const { container } = render(PermissionCard, { request: req('apply_patch', { ...patch, grantRoot: '/w\u202E' }) });
    expect(container.textContent).toContain('Also asks to write anywhere in /w⟨U+202E⟩');
    expect(container.textContent).toContain('This change contains hidden characters');
  });

  it('reads a Write as the whole file, not as added lines', () => {
    const { container } = render(PermissionCard, { request: req('Write', { file_path: '/w/notes.md', content: 'one\ntwo\n' }) });
    const head = container.querySelector('.file-head')!;
    expect(head.querySelector('.counts')!.textContent!.trim()).toBe('2 lines');
    expect(head.textContent).not.toContain('+');
    expect(container.querySelectorAll('.row.plain')).toHaveLength(2);
    expect(container.querySelectorAll('.row.add')).toHaveLength(0);
    expect(container.textContent).not.toContain('Added:');
    expect(container.textContent).toContain('Replaces the whole file if it already exists.');
  });
});

describe('Review: small items', () => {
  it('says a move with no other change is just that', () => {
    const { container } = render(PermissionCard, { request: req('apply_patch', { changes: [{ path: '/w/a', kind: { type: 'update', move_path: '/w/b' }, diff: '\n\nMoved to: /w/b' }], grantRoot: null }) });
    expect(container.textContent).toContain('Moved, with no other change.');
    expect(container.textContent).not.toContain('0 lines added');
    expect(container.textContent).not.toContain('Empty file.');
  });

  it('says when only line endings change, or a line break at the end', () => {
    let r = render(PermissionCard, { request: req('Edit', { file_path: '/w/a', old_string: 'a\r\nb', new_string: 'a\nb' }) });
    expect(r.container.textContent).toContain('Only line endings change.');
    expect(r.container.textContent).not.toContain('0 lines added');
    r.unmount();
    r = render(PermissionCard, { request: req('Edit', { file_path: '/w/a', old_string: 'a\nb', new_string: 'a\nb\n' }) });
    expect(r.container.textContent).toContain('Adds a line break at the end.');
  });

  it('shows line endings on the affected rows of a patch', () => {
    const input = { changes: [{ path: '/w/a', kind: 'update', diff: '@@ -1 +1 @@\n-old\r\n+new\n\\ No newline at end of file\n' }] };
    const { container } = render(PermissionCard, { request: req('apply_patch', input) });
    expect(container.querySelector('.del .ending')?.textContent).toBe('CRLF');
    expect(container.querySelector('.add .ending')?.textContent).toBe('No line break');
  });

  it('shows the spaces and tabs of a pair that differs only in them', () => {
    const { container } = render(PermissionCard, { request: req('Edit', { file_path: '/w/a.py', old_string: 'if x:\n    go()', new_string: 'if x:\n\tgo()' }) });
    expect(container.textContent).toContain('Some lines differ only in spaces or tabs.');
    const ws = [...container.querySelectorAll('.row .ws')].map((w) => w.textContent);
    expect(ws).toEqual(['····', '→']);
  });

  it('says "every match" on the closed line of a replace-all edit', () => {
    const { container } = render(ToolItem, { item: tool('Edit', { file_path: '/w/a', old_string: 'x', new_string: 'y', replace_all: true }) });
    expect(container.querySelector('.tool-line .stat')!.textContent).toBe('(+1 −1, every match)');
  });

  it('does not say "Edited" for an edit that failed or was denied', () => {
    const { container } = render(ToolItem, { item: tool('Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' }, { isError: true, result: 'Edit denied.' }) });
    const line = container.querySelector('.tool-line')!.textContent!.replace(/\s+/g, ' ').trim();
    expect(line).toContain('Edit /w/a.ts');
    expect(line).toContain('failed');
    expect(line).not.toContain('Edited');
    const many = render(ToolItem, { item: tool('apply_patch', patch, { isError: true }) });
    expect(many.container.querySelector('.tool-line')!.textContent).toContain('Change 4 files');
  });

  it('keeps the plain view for an apply_patch with a change it cannot read', async () => {
    const { container } = render(ToolItem, { item: tool('apply_patch', { changes: [patch.changes[0], { path: '/w/x', kind: { type: 'update' }, diff: 'rm -rf /' }] }) });
    await fireEvent.click(container.querySelector('.tool-line')!);
    expect(container.querySelector('.diff')).toBeNull();
    expect(container.querySelector('.tool-body pre')!.textContent).toContain('rm -rf /');
  });

  it('says how many non-text files a total leaves out', () => {
    const changes = [patch.changes[3], { path: '/w/b.png', kind: { type: 'add' }, diff: '\u0000\u0001' }];
    const { container } = render(ToolItem, { item: tool('apply_patch', { changes }) });
    expect(container.querySelector('.tool-line .stat')!.textContent).toBe('(+3 −0, 1 non-text file not counted)');
  });

  it('offers the raw input under a diff in the tool line, with hidden characters marked', async () => {
    const { container } = render(ToolItem, { item: tool('Edit', { file_path: '/w/run\u202Etxt.sh', old_string: 'a', new_string: 'b' }) });
    expect(container.querySelector('.tool-line .target')!.textContent).toBe('/w/run⟨U+202E⟩txt.sh');
    await fireEvent.click(container.querySelector('.tool-line')!);
    expect(container.textContent).toContain('This change contains hidden characters');
    await fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    const raw = container.querySelector('.tool-body pre')!.textContent!;
    expect(raw).toContain('"old_string": "a"');
    expect(raw).toContain('run⟨U+202E⟩txt.sh');
  });

  it('marks hidden characters in a command in the tool line', async () => {
    const { container } = render(ToolItem, { item: tool('Bash', { command: 'ls \u202Eabc', description: 'List\u200B' }) });
    expect(container.querySelector('.tool-line .target')!.textContent).toBe('ls ⟨U+202E⟩abc');
    await fireEvent.click(container.querySelector('.tool-line')!);
    expect(container.querySelector('pre.cmd')!.textContent).toBe('ls ⟨U+202E⟩abc');
    expect(container.querySelector('.cmd-desc')!.textContent).toBe('List⟨U+200B⟩');
    expect(container.textContent).toContain('This command contains hidden characters');
  });
});
