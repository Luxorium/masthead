// The approval card's answers (ApprovalActions.svelte): what "don't ask again" covers and where it is
// kept, a deny with a note, the keys, the roles, and an older server that sends no `standing`.
import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PermissionRequest } from '../../shared/protocol.ts';
import PermissionCard from '../src/lib/PermissionCard.svelte';
import { store } from '../src/lib/store.svelte.ts';

const claude = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: 'r1', convId: 'c', agentId: 'a', agentName: 'bravo', kind: 'permission', toolName: 'Bash', input: { command: 'touch a.txt' },
  canAlways: true, ts: 0, standing: [{ id: 'session', where: 'session', covers: [{ kind: 'command', text: 'touch a.txt' }] }], ...over,
});
const codex = (): PermissionRequest => claude({
  toolName: 'shell',
  input: { command: "/usr/bin/bash -lc 'touch a.txt'", cwd: '/w' },
  standing: [
    { id: 'thread', where: 'thread', covers: [{ kind: 'command', text: "/usr/bin/bash -lc 'touch a.txt'" }] },
    { id: 'rules', where: 'codexRules', covers: [{ kind: 'prefix', text: 'touch a.txt' }] },
  ],
});

afterEach(() => {
  store.deviceRole = null;
  vi.restoreAllMocks();
});

describe('approval answers', () => {
  it('allows once, denies, and offers the three others', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: claude() });
    expect(screen.getByRole('button', { name: 'Deny with a note…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Don’t ask again…' }).getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(answer).toHaveBeenCalledWith('r1', 'allow');
  });

  it('"don\'t ask again" says what it covers and for how long; focus lands on the panel so Enter alone does nothing', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: claude() });
    await fireEvent.click(screen.getByRole('button', { name: 'Don’t ask again…' }));
    const panel = screen.getByRole('group', { name: 'Allow, and don’t ask again for:' });
    expect(document.activeElement).toBe(panel);
    expect(panel.textContent).toContain('This exact command: touch a.txt');
    expect(panel.textContent).toContain('For Bravo only, until it stops or restarts.');
    await fireEvent.keyDown(panel, { key: 'Enter' });
    expect(answer).not.toHaveBeenCalled();
    // A screen reader hears what the button covers.
    const ok = screen.getByRole('button', { name: 'Allow and don’t ask again' });
    const described = (ok.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    expect(described).toContain('touch a.txt');
    expect(described).toContain('until it stops or restarts');
    await fireEvent.click(ok);
    expect(answer).toHaveBeenCalledWith('r1', 'always', undefined, { standing: 'session' });
  });

  it('Codex: where to keep it is a choice, the narrowest first; the covers follow the choice', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: codex() });
    await fireEvent.click(screen.getByRole('button', { name: 'Don’t ask again…' }));
    const narrow = screen.getByRole('radio', { name: 'For Bravo only, until Codex or Masthead restarts.' }) as HTMLInputElement;
    const rules = screen.getByRole('radio', { name: /Saved in your Codex rules: every Codex session on this computer/ }) as HTMLInputElement;
    expect(narrow.checked).toBe(true);
    expect(rules.checked).toBe(false);
    expect(screen.getByRole('group', { name: 'Allow, and don’t ask again for:' }).textContent).toContain("This exact command: /usr/bin/bash -lc 'touch a.txt'");
    await fireEvent.click(rules);
    expect(screen.getByRole('group', { name: 'Allow, and don’t ask again for:' }).textContent).toContain('Any command starting with: touch a.txt');
    await fireEvent.click(screen.getByRole('button', { name: 'Allow and don’t ask again' }));
    expect(answer).toHaveBeenCalledWith('r1', 'always', undefined, { standing: 'rules' });
  });

  it('requires explicitly choosing a permanent rule even when it is the sole option', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: claude({ standing: codex().standing!.slice(1) }) });
    await fireEvent.click(screen.getByRole('button', { name: 'Don’t ask again…' }));
    const rules = screen.getByRole<HTMLInputElement>('radio', { name: /Saved in your Codex rules/ });
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Allow and don’t ask again' });
    expect(rules.checked).toBe(false);
    expect(confirm.disabled).toBe(true);
    await fireEvent.click(rules);
    expect(confirm.disabled).toBe(false);
    await fireEvent.click(confirm);
    expect(answer).toHaveBeenCalledWith('r1', 'always', undefined, { standing: 'rules' });
  });

  it('shows a requested folder grant even when the file changes cannot be displayed', () => {
    render(PermissionCard, { request: claude({
      toolName: 'apply_patch', input: { changes: null, grantRoot: '/work' }, canAlways: false, standing: [],
    }) });
    expect(screen.getByText(/Also asks to write anywhere in \/work/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Don’t ask again…' })).toBeNull();
  });

  it('a deny note: Enter denies (never allows), Shift+Enter is a new line, an empty note is a plain deny', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    const { unmount } = render(PermissionCard, { request: claude() });
    await fireEvent.click(screen.getByRole('button', { name: 'Deny with a note…' }));
    const field = screen.getByRole('textbox', { name: 'Tell Bravo what to do instead (optional)' }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    expect(field.maxLength).toBe(500);
    await fireEvent.input(field, { target: { value: 'Use the test folder.' } });
    await fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    expect(answer).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Deny and send note' })).toBeTruthy();
    await fireEvent.keyDown(field, { key: 'Enter' });
    expect(answer).toHaveBeenCalledWith('r1', 'deny', undefined, { message: 'Use the test folder.' });
    unmount();
    answer.mockClear();
    render(PermissionCard, { request: claude({ id: 'r2' }) });
    await fireEvent.click(screen.getByRole('button', { name: 'Deny with a note…' }));
    await fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(answer).toHaveBeenCalledWith('r2', 'deny');
  });

  it('Escape closes a panel and gives focus back to what opened it', async () => {
    render(PermissionCard, { request: claude() });
    const opener = screen.getByRole('button', { name: 'Deny with a note…' });
    await fireEvent.click(opener);
    await fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    await Promise.resolve();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement?.textContent).toBe('Deny with a note…');
  });

  it('an approve device may deny with a note but not choose "don\'t ask again"; a read device answers nothing', () => {
    store.deviceRole = 'approve';
    const { unmount } = render(PermissionCard, { request: claude() });
    expect(screen.queryByRole('button', { name: 'Don’t ask again…' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Deny with a note…' })).toBeTruthy();
    unmount();
    store.deviceRole = 'read';
    render(PermissionCard, { request: claude() });
    expect(screen.queryAllByRole('button').filter((b) => /Allow|Deny/.test(b.textContent ?? ''))).toEqual([]);
    expect(screen.getByRole('note').textContent).toMatch(/read only/);
  });

  it('an older server (no `standing`): the old "Allow for this session" button, sending a bare "always"', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: claude({ standing: undefined }) });
    expect(screen.queryByRole('button', { name: 'Don’t ask again…' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Allow for this session' }));
    expect(answer).toHaveBeenCalledWith('r1', 'always');
  });

  it('hidden and direction-changing characters in a command show as marks', async () => {
    render(PermissionCard, { request: claude({ standing: [{ id: 'session', where: 'session', covers: [{ kind: 'command', text: 'ls ‮txt.exe' }] }] }) });
    await fireEvent.click(screen.getByRole('button', { name: 'Don’t ask again…' }));
    expect(screen.getByRole('group', { name: 'Allow, and don’t ask again for:' }).textContent).toContain('ls ⟨U+202E⟩txt.exe');
  });
});
