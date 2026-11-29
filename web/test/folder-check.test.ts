import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FolderCheckCard from '../src/lib/FolderCheckCard.svelte';
import type { FolderCheckRequest } from '../../shared/protocol.ts';
import { Store, store } from '../src/lib/store.svelte.ts';

const check = (over: Partial<FolderCheckRequest> = {}): FolderCheckRequest => ({
  id: 'f1', cwd: '/work\u202e', programs: ['claude-code', 'codex'], codexTrust: true,
  entries: [{ program: 'claude-code', kind: 'hooks', path: '/work/.claude/\u202ehooks', detail: 'hook\u202e', change: 'new' }], ...over,
});

function connected() {
  const s = new Store();
  const sent: Record<string, unknown>[] = [];
  (s as unknown as { ws: unknown }).ws = { readyState: 1, send: (value: string) => sent.push(JSON.parse(value)) };
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  s.connected = true;
  return { s, sent };
}

describe('folder checks', () => {
  beforeEach(() => { history.replaceState(null, '', '/'); store.folderChecks = []; });
  afterEach(() => vi.unstubAllGlobals());

  it('holds a new send until cancelled, preserving its exact text, attachments, and later typing', () => {
    const { s, sent } = connected();
    const key = s.composerKey;
    const image = { url: 'blob:one', name: 'a', size: 1, mediaType: 'image/png', data: 'abc' } as const;
    s.composerFor(key).text = '  hello  ';
    s.composerFor(key).images = [image];
    expect(s.sendMessage(key)).toBe(true);
    const ref = sent.at(-1)!.ref as string;
    s.receive({ t: 'folder_check', check: check(), ref } as never);
    expect(s.creating).toBe(true);
    expect(s.currentFolderChecks).toHaveLength(1);
    s.composerFor(key).text = 'later';
    s.receive({ t: 'folder_check_resolved', id: 'f1', trusted: false } as never);
    s.receive({ t: 'error', ref, message: 'Not started.' });
    expect(s.creating).toBe(false);
    expect(s.composerFor(key).text).toBe('  hello  \nlater');
    expect(s.composerFor(key).images).toEqual([image]);
  });

  it('preserves the blocked draft if disconnected after the broadcast but before its ref', () => {
    const { s } = connected();
    const key = s.composerKey;
    s.composerFor(key).text = 'first';
    s.sendMessage(key);
    s.receive({ t: 'folder_check', check: check() } as never);
    s.composerFor(key).text = 'later';
    (s as unknown as { dropped(): void }).dropped();
    expect(s.composerFor(key).text).toBe('first\nlater');
    expect(s.currentFolderChecks).toHaveLength(0);
  });

  it('scopes cards to their chat, accepts snapshots and resolves without sending a duplicate', () => {
    const { s, sent } = connected();
    s.folderChecks = [check({ id: 'draft' }), check({ id: 'chat', convId: 'c1' })];
    expect(s.currentFolderChecks.map((c) => c.id)).toEqual(['draft']);
    s.convId = 'c1';
    expect(s.currentFolderChecks.map((c) => c.id)).toEqual(['chat']);
    expect(s.answerFolderCheck('chat', 'trust')).toBe(true);
    expect(sent).toEqual([{ t: 'folder_check_answer', id: 'chat', decision: 'trust' }]);
    s.receive({ t: 'folder_check_resolved', id: 'chat', trusted: true } as never);
    expect(s.currentFolderChecks).toHaveLength(0);
  });

  it('only exposes checks and answers to full-access remote devices', () => {
    const { s, sent } = connected();
    vi.stubGlobal('location', { protocol: 'https:' });
    s.folderChecks = [check()];
    for (const role of ['read', 'approve'] as const) {
      s.deviceRole = role;
      expect(s.currentFolderChecks).toHaveLength(0);
      expect(s.answerFolderCheck('f1', 'trust')).toBe(false);
    }
    s.deviceRole = 'full';
    expect(s.currentFolderChecks).toHaveLength(1);
    expect(s.answerFolderCheck('f1', 'cancel')).toBe(true);
    expect(sent).toEqual([{ t: 'folder_check_answer', id: 'f1', decision: 'cancel' }]);
  });

  it('restores existing-chat checks from the state snapshot', () => {
    const { s } = connected();
    s.folderChecks = [check({ id: 'old-draft' })];
    s.receive({ t: 'state', state: {
      settings: { defaultCwd: '/work' }, conversations: [], claude: {}, usage: [],
      folderChecks: [check({ convId: 'c1' })],
    } } as never);
    expect(s.currentFolderChecks).toHaveLength(0);
    s.convId = 'c1';
    expect(s.currentFolderChecks.map((c) => c.id)).toEqual(['f1']);
    expect(s.waitingIn('c1')).toBe(1);
    s.convId = null;
    expect(s.currentFolderChecks).toHaveLength(0);
  });

  it('shows visible paths and details, requires a deliberate confirmation, and starts on Don’t start', async () => {
    store.folderChecks = [check()];
    const answer = vi.spyOn(store, 'answerFolderCheck').mockReturnValue(true);
    render(FolderCheckCard, { request: check() });
    expect(screen.getByText('/work⟨U+202E⟩')).toBeTruthy();
    expect(screen.getByText('/work/.claude/⟨U+202E⟩hooks')).toBeTruthy();
    expect(screen.getByText('hook⟨U+202E⟩')).toBeTruthy();
    expect(screen.getByText(/outside Masthead/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: "Don't start" }));
    await fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Confirm folder trust' }));
    expect(answer).not.toHaveBeenCalled();
    await fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(answer).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(answer).toHaveBeenCalledWith('f1', 'trust');
    // If the server rejects an answer, the same confirmation remains usable.
    await fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(answer).toHaveBeenCalledTimes(2);
    answer.mockRestore();
  });

  it('disables Start when the server cannot fingerprint the folder', () => {
    render(FolderCheckCard, { request: check({ blocked: true }) });
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
