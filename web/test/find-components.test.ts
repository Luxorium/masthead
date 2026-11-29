// The find pieces in the real page: chat search and filters, the tab title, Copy under an answer
// (with a refused clipboard), Export from the chat menu (read-only devices too), and the shortcuts.
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInfo, ConversationMeta, Item, PermissionRequest } from '../../shared/protocol.ts';
import App from '../src/App.svelte';
import Sidebar from '../src/lib/Sidebar.svelte';
import CopyAnswer from '../src/lib/find/CopyAnswer.svelte';
import { copyText } from '../src/lib/find/clipboard.ts';
import { find } from '../src/lib/find/find.svelte.ts';
import { store } from '../src/lib/store.svelte.ts';
import { T } from '../src/lib/text.ts';
import { ui } from '../src/lib/ui.svelte.ts';
import { settings } from './settings-fixtures.ts';

const conv = (id: string, title: string, over: Partial<ConversationMeta> = {}) =>
  ({ id, title, cwd: `/home/me/${id}`, createdAt: 0, updatedAt: 0, leadId: 'alpha', ...over }) as ConversationMeta;
const ag = (name: string, over: Partial<AgentInfo> = {}): AgentInfo =>
  ({ id: name, convId: 'c1', name, tier: 'lead', parentId: null, title: '', task: '', status: 'done', model: 'claude-sonnet-5-5', effort: 'low', createdAt: 0, usage: { context: 0, contextMax: 1, output: 0, costUsd: 0, turns: 0 }, ...over }) as AgentInfo;
const request = (convId: string, rid: string): PermissionRequest =>
  ({ id: rid, convId, agentId: 'alpha', agentName: 'alpha', kind: 'permission', toolName: 'Bash', input: { command: 'ls' }, canAlways: false, ts: 0 }) as PermissionRequest;

let sent: { t: string }[] = [];
beforeEach(() => {
  sent = [];
  vi.spyOn(store, 'connect').mockImplementation(() => {});
  vi.spyOn(store, 'send').mockImplementation((m) => (sent.push(m as { t: string }), true));
  store.connected = true;
  store.conversations = [conv('c1', 'Fix the failing tests'), conv('c2', 'Write a README', { busy: true }), conv('c3', 'Café prices')];
  ui.sidebarOpen = true;
  ui.settingsOpen = false;
});
afterEach(() => {
  vi.restoreAllMocks();
  find.clear();
  find.shortcutsOpen = false;
  find.setSingleKeys(true);
  store.deviceRole = null;
  store.pending = [];
  store.agents = {};
  store.items = {};
  store.conversations = [];
  store.convId = null;
  store.composer = {};
  store.settings = null;
});

const rows = (c: HTMLElement) => [...c.querySelectorAll('nav .row .name')].map((n) => n.textContent);

describe('chat list search and filters', () => {
  it('filters by title and folder as you type, and Clear search brings everything back', async () => {
    const { container } = render(Sidebar, { onhide: () => {} });
    const box = screen.getByRole('searchbox', { name: T.find.search });
    await fireEvent.input(box, { target: { value: 'cafe' } });
    expect(rows(container)).toEqual(['Café prices']);
    await fireEvent.input(box, { target: { value: 'me/c2' } });
    expect(rows(container)).toEqual(['Write a README']);
    await fireEvent.click(screen.getByRole('button', { name: T.find.clearSearch }));
    expect(rows(container)).toHaveLength(3);
    expect(document.activeElement).toBe(box);
  });

  it('says when no chat matches, with a way back', async () => {
    const { container } = render(Sidebar, { onhide: () => {} });
    await fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'zebra' } });
    expect(container.textContent).toContain(T.find.noMatch);
    await fireEvent.click(screen.getByRole('button', { name: T.find.showAll }));
    expect(rows(container)).toHaveLength(3);
  });

  it('Esc in the search box clears it first', async () => {
    render(Sidebar, { onhide: () => {} });
    const box = screen.getByRole('searchbox') as HTMLInputElement;
    await fireEvent.input(box, { target: { value: 'readme' } });
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    box.dispatchEvent(esc);
    await tick();
    expect(esc.defaultPrevented).toBe(true);
    expect(find.query).toBe('');
  });

  it('"Needs you" and "Working" filter, show counts, and turn off when pressed again', async () => {
    store.pending = [request('c3', 'r1'), request('c3', 'r2')];
    const { container } = render(Sidebar, { onhide: () => {} });
    const needs = screen.getByRole('button', { name: new RegExp(`^${T.find.needsYou}( \\d+)?$`) });
    const working = screen.getByRole('button', { name: new RegExp(`^${T.find.working}( \\d+)?$`) });
    expect(needs.textContent).toMatch(/Needs you\s+1/);
    expect(needs.textContent).toContain('1');
    await fireEvent.click(needs);
    expect(needs.getAttribute('aria-pressed')).toBe('true');
    expect(rows(container)).toEqual(['Café prices']);
    await fireEvent.click(working);
    expect(needs.getAttribute('aria-pressed')).toBe('false');
    expect(rows(container)).toEqual(['Write a README']);
    await fireEvent.click(working);
    expect(rows(container)).toHaveLength(3);
  });

  it('words also search the messages: chats found only by text show below, with a snippet, and open', async () => {
    store.v2 = true;
    const asked: Record<string, unknown>[] = [];
    vi.spyOn(store, 'request').mockImplementation((m) => (asked.push(m), true));
    const open = vi.spyOn(store, 'open').mockImplementation(() => {});
    const { container } = render(Sidebar, { onhide: () => {} });
    await fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'needle' } });
    expect(container.textContent).toContain(T.find.searching);
    expect(container.textContent).not.toContain(T.find.noMatch);
    await new Promise((r) => setTimeout(r, 320));
    const req = asked.find((m) => m.t === 'search')!;
    expect(req.query).toBe('needle');
    // An answer to an older search is ignored; the latest one is shown.
    store.receive({ t: 'search_results', ref: 'find-0', hits: [{ convId: 'c3', agentId: 'alpha', itemId: 'x', snippet: 'old' }], partial: false } as never);
    store.receive({ t: 'search_results', ref: req.ref, hits: [{ convId: 'c2', agentId: 'bravo', itemId: 'i9', snippet: '…the needle is here…' }, { convId: 'gone', agentId: 'a', itemId: 'y', snippet: 'deleted chat' }], partial: true } as never);
    await tick();
    const hit = screen.getByRole('button', { name: /Write a README.*the needle is here/ });
    expect(container.textContent).toContain(T.find.inMessages);
    expect(container.textContent).toContain(T.find.mayBeMore);
    expect(container.textContent).not.toContain('old');
    expect(container.textContent).not.toContain('deleted chat');
    expect(container.textContent).not.toContain(T.find.noMatch);
    await fireEvent.click(hit);
    expect(open).toHaveBeenCalledWith('c2', 'bravo');
    // A chat already listed by its title is not listed twice.
    await fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'readme' } });
    await new Promise((r) => setTimeout(r, 320));
    const again = asked.filter((m) => m.t === 'search').at(-1)!;
    store.receive({ t: 'search_results', ref: again.ref, hits: [{ convId: 'c2', agentId: 'alpha', itemId: 'z', snippet: 'readme text' }], partial: false } as never);
    await tick();
    expect(rows(container)).toEqual(['Write a README']);
    expect(container.textContent).not.toContain(T.find.inMessages);
    store.v2 = false;
  });

  it('one letter does not search the messages', async () => {
    store.v2 = true;
    const req = vi.spyOn(store, 'request').mockImplementation(() => true);
    render(Sidebar, { onhide: () => {} });
    await fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'z' } });
    await new Promise((r) => setTimeout(r, 320));
    expect(req).not.toHaveBeenCalled();
    store.v2 = false;
  });

  it('ignores an old response while a new query is waiting for debounce, and reports partial empty searches', async () => {
    store.v2 = true;
    const asked: Record<string, unknown>[] = [];
    vi.spyOn(store, 'request').mockImplementation((m) => (asked.push(m), true));
    const { container } = render(Sidebar, { onhide: () => {} });
    const box = screen.getByRole('searchbox');
    await fireEvent.input(box, { target: { value: 'first' } });
    await new Promise((r) => setTimeout(r, 300));
    const first = asked.at(-1)!;
    await fireEvent.input(box, { target: { value: 'second' } });
    store.receive({ t: 'search_results', ref: first.ref, hits: [], partial: false } as never);
    await tick();
    expect(find.searching).toBe(true);
    expect(container.textContent).not.toContain(T.find.noMatch);
    await new Promise((r) => setTimeout(r, 300));
    store.receive({ t: 'search_results', ref: asked.at(-1)!.ref, hits: [], partial: true } as never);
    await tick();
    expect(container.textContent).toContain(T.find.mayBeMore);
    store.v2 = false;
  });

  it('explains when a search result is older than the loaded messages', async () => {
    store.conversations = [conv('c1', 'Chat')];
    vi.spyOn(store, 'open').mockImplementation((id) => { store.convId = id; store.viewAgentId = null; });
    store.items = { alpha: [{ id: 'new', ts: 1, kind: 'text', text: 'new' }] };
    const fail = vi.spyOn(store, 'fail').mockImplementation(() => {});
    await find.openHit({ convId: 'c1', agentId: 'alpha', itemId: 'old', snippet: 'old' });
    expect(fail).toHaveBeenCalledWith(expect.stringContaining('Show earlier'));
  });

  it('is not shown before there are chats', () => {
    store.conversations = [];
    render(Sidebar, { onhide: () => {} });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByText(T.shell.noChats)).toBeTruthy();
  });

  it('a read-only device can search too', () => {
    store.deviceRole = 'read';
    render(Sidebar, { onhide: () => {} });
    expect(screen.getByRole('searchbox')).toBeTruthy();
  });
});

describe('tab title', () => {
  it('counts the answers waiting in every chat', async () => {
    store.convId = 'c1';
    store.agents = { alpha: ag('alpha') };
    render(App);
    await tick();
    expect(document.title).toBe('Fix the failing tests · Masthead');
    store.pending = [request('c2', 'r1'), request('c3', 'r2')];
    await tick();
    expect(document.title).toBe('(2) Fix the failing tests · Masthead');
    store.pending = [];
    await tick();
    expect(document.title).toBe('Fix the failing tests · Masthead');
  });
});

describe('Copy under an answer', () => {
  it('copies the Markdown source and says Copied', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(CopyAnswer, { text: '**bold** and `code`' });
    const btn = screen.getByRole('button', { name: T.find.copyAnswer });
    await fireEvent.click(btn);
    await waitFor(() => expect(btn.textContent?.trim()).toBe(T.find.copied));
    expect(writeText).toHaveBeenCalledWith('**bold** and `code`');
    await waitFor(() => expect(find.announce).toBe(T.find.copied));
    vi.unstubAllGlobals();
  });

  it('falls back when the clipboard API is refused', async () => {
    const clip = { writeText: vi.fn(async () => Promise.reject(new Error('NotAllowed'))) } as unknown as Clipboard;
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    expect(await copyText('hello', document, clip)).toBe(true);
    expect(exec).toHaveBeenCalledWith('copy');
    // The hidden box is gone again.
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('says it could not copy when nothing works', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    (document as unknown as { execCommand: unknown }).execCommand = () => false;
    render(CopyAnswer, { text: 'x' });
    const btn = screen.getByRole('button', { name: T.find.copyAnswer });
    await fireEvent.click(btn);
    await waitFor(() => expect(btn.textContent?.trim()).toBe(T.find.copyFailedShort));
    await waitFor(() => expect(find.announce).toBe(T.find.copyFailed));
    vi.unstubAllGlobals();
  });
});

describe('Export from the chat menu', () => {
  const items: Item[] = [
    { id: 'u1', ts: 0, kind: 'user', text: 'First question' },
    { id: 't1', ts: 0, kind: 'thinking', text: 'hidden' },
    { id: 'a1', ts: 0, kind: 'text', text: 'The answer' },
  ];
  function open() {
    store.convId = 'c1';
    store.conversations = [conv('c1', 'Fix: the/failing tests?')];
    store.agents = { alpha: ag('alpha') };
    store.items = { alpha: items };
  }

  it('downloads the chat on screen as a .md file with a safe name', async () => {
    open();
    let blob: Blob | null = null;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => ((blob = b as Blob), 'blob:x'));
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    let name = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: T.find.chatMenu }));
    const menu = screen.getByRole('menu');
    expect(screen.getByRole('menuitem', { name: T.find.rename })).toBeTruthy();
    await fireEvent.click(screen.getByRole('menuitem', { name: T.find.export }));
    await waitFor(() => expect(name).toBe('Fix the failing tests.md'));
    const md = await blob!.text();
    expect(md).toContain('# Fix: the/failing tests?');
    expect(md).toContain('First question');
    expect(md).toContain('The answer');
    expect(md).not.toContain('hidden');
    expect(menu.isConnected).toBe(false);
  });

  it('a read-only device may export but not rename', async () => {
    open();
    store.deviceRole = 'read';
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: T.find.chatMenu }));
    expect(screen.queryByRole('menuitem', { name: T.find.rename })).toBeNull();
    expect(screen.getByRole('menuitem', { name: T.find.export })).toBeTruthy();
  });

  it('Esc closes the menu and focus goes back to its button', async () => {
    open();
    render(App);
    const btn = screen.getByRole('button', { name: T.find.chatMenu });
    await fireEvent.click(btn);
    await tick();
    await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });
});

describe('keyboard shortcuts', () => {
  function chatOpen() {
    store.convId = 'c1';
    store.agents = { alpha: ag('alpha', { status: 'running' }) };
    store.items = { alpha: [{ id: 'u1', ts: 0, kind: 'user', text: 'old message' }, { id: 'u2', ts: 0, kind: 'user', text: 'last message' }] };
  }
  const key = (target: EventTarget, k: string, more: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more });
    target.dispatchEvent(e);
    return e;
  };

  it('? opens the list, Esc closes it, and focus returns', async () => {
    chatOpen();
    render(App);
    const btn = screen.getByRole('button', { name: T.find.chatMenu });
    btn.focus();
    key(btn, '?', { shiftKey: true });
    await tick();
    expect(screen.getByRole('heading', { name: T.find.shortcuts })).toBeTruthy();
    for (const k of T.find.keys) expect(document.body.textContent).toContain(k.what);
    key(document.activeElement ?? document.body, 'Escape');
    await tick();
    await tick();
    expect(screen.queryByRole('heading', { name: T.find.shortcuts })).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('j and k open the next and previous chat; typing j in the message box does not', async () => {
    chatOpen();
    const open = vi.spyOn(store, 'open').mockImplementation((id) => void (store.convId = id));
    render(App);
    const box = document.getElementById('message') as HTMLTextAreaElement;
    expect(key(box, 'j').defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
    key(document.body, 'j');
    expect(open).toHaveBeenLastCalledWith('c2');
    // Focus is on the opened chat's row within the same key press, never left in the message box.
    expect(document.activeElement?.closest('.row.active')).toBeTruthy();
    key(document.activeElement!, 'k');
    expect(open).toHaveBeenLastCalledWith('c1');
  });

  it('↑ in the empty message box brings back the last message sent', async () => {
    chatOpen();
    render(App);
    const box = document.getElementById('message') as HTMLTextAreaElement;
    box.focus();
    expect(key(box, 'ArrowUp').defaultPrevented).toBe(true);
    await tick();
    expect(box.value).toBe('last message');
    // Not again once there is text.
    expect(key(box, 'ArrowUp').defaultPrevented).toBe(false);
    // An answer to a question card is not a typed message: ↑ skips it.
    store.items = { alpha: [{ id: 'u1', ts: 0, kind: 'user', text: 'typed one' }, { id: 'u2', ts: 0, kind: 'user', text: 'Which? → A', answers: [{ question: 'Which?', answer: 'A' }] } as Item] };
    box.value = '';
    store.composer[store.composerKey]!.text = '';
    await tick();
    key(box, 'ArrowUp');
    await tick();
    expect(box.value).toBe('typed one');
  });

  it('Esc never stops work: in the message box it only leaves the box', async () => {
    chatOpen();
    render(App);
    const box = document.getElementById('message') as HTMLTextAreaElement;
    box.focus();
    key(box, 'Escape');
    key(document.activeElement ?? document.body, 'Escape');
    key(document.body, 'Escape');
    expect(document.activeElement).not.toBe(box);
    expect(sent.filter((m) => ['interrupt', 'stop_all', 'stop', 'permission', 'delete'].includes(m.t))).toEqual([]);
    // m goes back to the box.
    key(document.body, 'm');
    await tick();
    await tick();
    expect(document.activeElement).toBe(box);
  });

  it('/ opens the chat list and puts the cursor in the search box', async () => {
    chatOpen();
    ui.sidebarOpen = false;
    render(App);
    key(document.body, '/');
    for (let i = 0; i < 4; i++) await tick();
    expect(document.activeElement?.id).toBe('chat-search');
  });

  it('single keys can be turned off in the list; Settings also opens it', async () => {
    chatOpen();
    store.settings = settings();
    render(App);
    ui.settingsOpen = true;
    await tick();
    await fireEvent.click(screen.getByRole('button', { name: T.find.showShortcuts }));
    await tick();
    const toggle = screen.getByRole('checkbox', { name: new RegExp(T.find.singleKeys) }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await fireEvent.click(toggle);
    expect(find.singleKeys).toBe(false);
    expect(localStorage.getItem('masthead.singleKeys')).toBe('0');
    await fireEvent.click(screen.getByRole('button', { name: T.find.closeShortcuts }));
    ui.settingsOpen = false;
    await tick();
    const open = vi.spyOn(store, 'open');
    key(document.body, 'j');
    expect(open).not.toHaveBeenCalled();
  });
});
