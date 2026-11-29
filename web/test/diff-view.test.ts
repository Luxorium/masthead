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
    expect(container.querySelectorAll('.row.add')).toHaveLength(40);
    await fireEvent.click(screen.getByRole('button', { name: 'Show all 60 lines' }));
    expect(container.querySelectorAll('.row.add')).toHaveLength(60);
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
    expect(container.textContent).toContain('looks like binary');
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
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull();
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
