// The message box's menus: `/` for Masthead's and the agent program's commands, `@` for files in the
// chat's folder. The pure helpers, the box driven by keys and clicks against a fake socket, a question
// card open at the same time, and a page that never asked ignoring the replies.
import { fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_LIST_MS, COMMAND_RETRY_MS } from '../../shared/composer.ts';
import type { AgentInfo, PermissionRequest } from '../../shared/protocol.ts';
import Composer from '../src/lib/Composer.svelte';
import PermissionCard from '../src/lib/PermissionCard.svelte';
import { applyChoice, filterCommands, splitPath, triggerAt } from '../src/lib/composer/suggest.ts';
import { Store, store } from '../src/lib/store.svelte.ts';

describe('menu helpers', () => {
  it('opens the command menu only for a first word starting with /, and the file menu for @ at a word start', () => {
    expect(triggerAt('/', 1)).toEqual({ kind: 'command', query: '', start: 0, end: 1 });
    expect(triggerAt('/gre', 4)).toEqual({ kind: 'command', query: 'gre', start: 0, end: 4 });
    expect(triggerAt('/greet now', 10)).toBeNull();
    expect(triggerAt('/home/me/x', 10)).toBeNull();
    expect(triggerAt('/home/me/x', 2)).toBeNull();
    expect(triggerAt('say /greet', 10)).toBeNull();
    expect(triggerAt('look at @src/ma', 15)).toEqual({ kind: 'file', query: 'src/ma', start: 8, end: 15 });
    expect(triggerAt('@', 1)).toEqual({ kind: 'file', query: '', start: 0, end: 1 });
    expect(triggerAt('mail me@example.com', 19)).toBeNull();
    expect(triggerAt('see @ab cd', 6)).toEqual({ kind: 'file', query: 'a', start: 4, end: 7 });
    expect(triggerAt('line one\n@x', 11)?.kind).toBe('file');
  });

  it('filters commands: starts with, then contains, then letters in order', () => {
    const c = (name: string) => ({ name });
    expect(filterCommands([c('review'), c('greet'), c('green-light'), c('agree'), c('tools:greeting')], 'gre').map((x) => x.name)).toEqual(['greet', 'green-light', 'tools:greeting', 'agree']);
    expect(filterCommands([c('code-review')], 'crv').map((x) => x.name)).toEqual(['code-review']);
    expect(filterCommands([c('a'), c('b')], '')).toHaveLength(2);
  });

  it('puts the choice in place of the word, with one space, and the caret after it', () => {
    expect(applyChoice('/gre', triggerAt('/gre', 4)!, '/greet')).toEqual({ text: '/greet ', caret: 7 });
    expect(applyChoice('see @ma please', triggerAt('see @ma please', 7)!, '@src/main.ts')).toEqual({ text: 'see @src/main.ts please', caret: 17 });
    expect(splitPath('src/lib/a.ts')).toEqual({ name: 'a.ts', dir: 'src/lib' });
    expect(splitPath('a.ts')).toEqual({ name: 'a.ts', dir: '' });
  });
});

const agent = (id: string, name: string, parentId: string | null): AgentInfo =>
  ({ id, convId: 'c', name, tier: parentId ? 'sonnet' : 'lead', parentId, title: '', task: '', status: 'idle', model: 'm', effort: 'low', createdAt: 0, usage: { context: 0, contextMax: 1, output: 0, costUsd: 0, turns: 0 } }) as AgentInfo;

let sent: Array<Record<string, any>> = [];

function openChat(view: 'lead' | 'helper' = 'lead') {
  sent = [];
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  (store as unknown as { ws: unknown }).ws = { readyState: 1, send: (s: string) => sent.push(JSON.parse(s)) };
  store.connected = true;
  store.convId = 'c';
  store.agents = { L: agent('L', 'alpha', null), B: agent('B', 'bravo', 'L') };
  store.viewAgentId = view === 'helper' ? 'B' : null;
  store.pending = [];
  store.composer = {};
  store.deviceRole = null;
}

const box = () => document.getElementById('message') as HTMLTextAreaElement;
async function type(text: string) {
  const area = box();
  area.focus();
  await fireEvent.input(area, { target: { value: text } });
  area.setSelectionRange(text.length, text.length);
  await fireEvent.keyUp(area, { key: text.at(-1) ?? '' });
  await tick();
}
async function key(k: string, opts: Record<string, unknown> = {}) {
  await fireEvent.keyDown(box(), { key: k, ...opts });
  await tick();
}
function reply(t: 'commands' | 'files', body: Record<string, unknown>) {
  const asked = [...sent].reverse().find((m) => m.t === t)!;
  store.receive({ t, convId: 'c', ref: asked.ref, ...body } as never);
}

describe('the / menu', () => {
  beforeEach(() => openChat());
  afterEach(() => vi.useRealTimers());

  it('lists /compact at once and the program’s commands when they arrive; arrows, Enter and Tab choose', async () => {
    render(Composer);
    await type('/');
    const list = screen.getByRole('listbox', { name: 'Commands' });
    expect(list.textContent).toContain('/compact');
    expect(screen.getByText('Looking for more commands…')).toBeTruthy();
    expect(sent.find((m) => m.t === 'commands')).toMatchObject({ t: 'commands', convId: 'c' });
    expect(sent.find((m) => m.t === 'commands')?.agentId).toBeUndefined();
    reply('commands', { agentId: 'L', commands: [{ name: 'greet', insert: '/greet', description: 'Says hello' }, { name: 'hello', insert: '/hello', description: 'Yours', hint: '<word>' }] });
    await tick();
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['/compact Tidy the team now: archive finished helpers and free up memory', '/greet Says hello', '/hello <word> Yours']);
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');
    expect(box().getAttribute('aria-activedescendant')).toBe(options[0]!.id);
    expect(box().getAttribute('aria-controls')).toBe(list.id);
    await key('ArrowDown');
    await key('ArrowDown');
    expect(box().getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[2]!.id);
    await key('ArrowDown');
    expect(screen.getAllByRole('option')[0]!.getAttribute('aria-selected')).toBe('true');
    await key('ArrowUp');
    await key('Enter');
    expect(box().value).toBe('/hello ');
    expect(screen.queryByRole('listbox')).toBeNull();
    // Filtering, and Tab choosing.
    await type('/gr');
    expect(screen.getAllByRole('option').map((o) => o.querySelector('.label')?.textContent)).toEqual(['/greet']);
    await key('Tab');
    expect(box().value).toBe('/greet ');
    expect(sent.filter((m) => m.t === 'commands')).toHaveLength(1);
  });

  it('retries failed command discovery and refreshes a successful list in the same composer', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      render(Composer);
      await type('/');
      reply('commands', { agentId: 'L', commands: [], unavailable: true });
      await tick();
      expect(screen.getByText('The command list is temporarily unavailable.')).toBeTruthy();
      await type('/a');
      expect(sent.filter((m) => m.t === 'commands')).toHaveLength(1);
      clock.mockReturnValue(1_000 + COMMAND_RETRY_MS);
      await type('/');
      expect(sent.filter((m) => m.t === 'commands')).toHaveLength(2);
      reply('commands', { agentId: 'L', commands: [] });
      await tick();
      expect(screen.queryByText('The command list is temporarily unavailable.')).toBeNull();
      clock.mockReturnValue(1_000 + COMMAND_RETRY_MS + COMMAND_LIST_MS);
      await type('/g');
      expect(sent.filter((m) => m.t === 'commands')).toHaveLength(3);
      reply('commands', { agentId: 'L', commands: [{ name: 'greet', insert: '/greet', description: 'Says hello' }] });
      await tick();
      expect(screen.getByRole('option').textContent).toContain('/greet');
    } finally {
      clock.mockRestore();
    }
  });

  it('a click or tap chooses; Enter on a command typed in full sends it; Esc leaves the text', async () => {
    const send = vi.spyOn(store, 'sendMessage').mockImplementation(() => true);
    vi.spyOn(store, 'canRun', 'get').mockReturnValue(true);
    render(Composer);
    await type('/');
    reply('commands', { agentId: 'L', commands: [{ name: 'greet', insert: '/greet', description: 'Says hello' }] });
    await tick();
    const greet = screen.getAllByRole('option')[1]!;
    await fireEvent.mouseDown(greet);
    await fireEvent.click(greet);
    await tick();
    expect(box().value).toBe('/greet ');
    await type('/compact');
    expect(screen.getByRole('listbox')).toBeTruthy();
    await key('Enter');
    expect(send).toHaveBeenCalledTimes(1);
    await type('/gre');
    await key('Escape');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box().value).toBe('/gre');
    await type('/gree');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('a helper written to directly gets its own program’s commands, without /compact', async () => {
    openChat('helper');
    render(Composer);
    expect(screen.getByRole('textbox', { name: 'Message to Bravo' })).toBe(box());
    await type('/');
    expect(sent.find((m) => m.t === 'commands')).toMatchObject({ convId: 'c', agentId: 'B' });
    reply('commands', { agentId: 'B', commands: [{ name: 'skill', insert: '$skill', description: 'A Codex skill' }] });
    await tick();
    expect(screen.getAllByRole('option').map((o) => o.querySelector('.label')?.textContent)).toEqual(['$skill']);
    await key('Enter');
    expect(box().value).toBe('$skill ');
  });

  it('Enter sends a slash-leading path even if a command name matches it fuzzily', async () => {
    const send = vi.spyOn(store, 'sendMessage').mockImplementation(() => true);
    vi.spyOn(store, 'canRun', 'get').mockReturnValue(true);
    render(Composer);
    await type('/tmp');
    reply('commands', { agentId: 'L', commands: [{ name: 'template', insert: '/template', description: 'Use a template' }] });
    await tick();
    expect(screen.getByRole('option').textContent).toContain('/template');
    await key('Enter');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('a program with no commands of its own leaves the menu closed for a helper', async () => {
    openChat('helper');
    render(Composer);
    await type('/');
    reply('commands', { agentId: 'B', commands: [] });
    await tick();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('a new chat asks with its folder and team', async () => {
    store.convId = null;
    store.newCwd = '/work/here';
    store.newProfile = 'codex';
    render(Composer);
    await type('/');
    expect(sent.find((m) => m.t === 'commands')).toMatchObject({ t: 'commands', convId: null, cwd: '/work/here', profile: 'codex' });
    store.newProfile = null;
  });
});

describe('the @ menu', () => {
  beforeEach(() => openChat());

  it('searches the folder as you type and puts @path in the box; Esc leaves the @ as typed', async () => {
    render(Composer);
    await type('look at @ma');
    await new Promise((r) => setTimeout(r, 120));
    expect(sent.find((m) => m.t === 'files')).toMatchObject({ t: 'files', convId: 'c', query: 'ma' });
    expect(screen.getByText('Looking…')).toBeTruthy();
    reply('files', { query: 'ma', files: ['src/main.ts', 'Makefile'], more: true });
    await tick();
    const list = screen.getByRole('listbox', { name: 'Files in this chat’s folder' });
    expect(list.textContent).toContain('main.ts');
    expect(list.textContent).toContain('src');
    expect(screen.getByText('More files match: keep typing to narrow it down')).toBeTruthy();
    await key('Enter');
    expect(box().value).toBe('look at @src/main.ts ');
    // A name from disk with a direction-changing character shows it as a mark; the inserted path stays exact.
    await type('see @inv');
    await new Promise((r) => setTimeout(r, 120));
    reply('files', { query: 'inv', files: ['docs/invoice\u202Etxt.exe'] });
    await tick();
    expect(screen.getByRole('listbox').textContent).toContain('invoice⟨U+202E⟩txt.exe');
    await key('Enter');
    expect(box().value).toBe('see @docs/invoice\u202Etxt.exe ');
    await type('and @zz');
    await new Promise((r) => setTimeout(r, 120));
    reply('files', { query: 'zz', files: [] });
    await tick();
    expect(screen.getByText('No matching files')).toBeTruthy();
    await key('Escape');
    expect(screen.queryByText('No matching files')).toBeNull();
    expect(box().value).toBe('and @zz');
  });

  it('ignores an answer to an older search', async () => {
    render(Composer);
    await type('@a');
    await new Promise((r) => setTimeout(r, 120));
    const first = sent.find((m) => m.t === 'files')!;
    await type('@ab');
    await new Promise((r) => setTimeout(r, 120));
    store.receive({ t: 'files', convId: 'c', query: 'a', files: ['old.txt'], ref: first.ref } as never);
    await tick();
    expect(screen.queryByText('old.txt')).toBeNull();
  });

  it('clears old choices immediately, rejects replies during debounce, and cancels a superseded timer', async () => {
    render(Composer);
    await type('@a');
    await new Promise((r) => setTimeout(r, 120));
    const first = sent.find((m) => m.t === 'files')!;
    reply('files', { query: 'a', files: ['apple.txt'] });
    await tick();
    expect(screen.getByRole('option').textContent).toContain('apple.txt');
    await type('@ab');
    expect(screen.queryByRole('option')).toBeNull();
    store.receive({ t: 'files', convId: 'c', query: 'a', files: ['old.txt'], ref: first.ref } as never);
    await tick();
    expect(screen.queryByText('old.txt')).toBeNull();
    // Returning to the cached query must cancel the outstanding debounce for ab.
    await type('@a');
    expect(screen.getByRole('option').textContent).toContain('apple.txt');
    await new Promise((r) => setTimeout(r, 120));
    expect(sent.filter((m) => m.t === 'files')).toHaveLength(1);
  });

  it('searches the new chat folder again and rejects answers from the old folder', async () => {
    store.convId = null;
    store.newCwd = '/work/one';
    render(Composer);
    await type('@a');
    await new Promise((r) => setTimeout(r, 120));
    const first = sent.find((m) => m.t === 'files')!;
    expect(first).toMatchObject({ cwd: '/work/one', query: 'a' });
    reply('files', { convId: null, query: 'a', files: ['one.txt'] });
    await tick();
    expect(screen.getByRole('option').textContent).toContain('one.txt');
    store.newCwd = '/work/two';
    await tick();
    expect(screen.queryByRole('option')).toBeNull();
    store.receive({ t: 'files', convId: null, query: 'a', files: ['old.txt'], ref: first.ref } as never);
    await tick();
    expect(screen.queryByText('old.txt')).toBeNull();
    await new Promise((r) => setTimeout(r, 120));
    const second = sent.filter((m) => m.t === 'files').at(-1)!;
    expect(second).toMatchObject({ cwd: '/work/two', query: 'a' });
    store.newCwd = '/work/three';
    await tick();
    store.receive({ t: 'files', convId: null, query: 'a', files: ['two.txt'], ref: second.ref } as never);
    await tick();
    expect(screen.queryByRole('option')).toBeNull();
    await new Promise((r) => setTimeout(r, 120));
    expect(sent.filter((m) => m.t === 'files').at(-1)).toMatchObject({ cwd: '/work/three', query: 'a' });
    reply('files', { convId: null, query: 'a', files: ['three.txt'] });
    await tick();
    expect(screen.getByRole('option').textContent).toContain('three.txt');
  });

  it('names the message box and announces file search status and errors', async () => {
    render(Composer);
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box());
    await type('@a');
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toContain('Looking');
    await new Promise((r) => setTimeout(r, 120));
    reply('files', { query: 'a', files: [], error: 'Permission denied' });
    await tick();
    expect(screen.getByText('Could not search files: Permission denied')).toBeTruthy();
    expect(screen.queryByText('No matching files')).toBeNull();
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toContain('Permission denied');
  });
});

describe('with a question card open', () => {
  const question: PermissionRequest = {
    id: 'q1', convId: 'c', agentId: 'L', agentName: 'alpha', kind: 'question', toolName: 'ask_person', input: {}, canAlways: false, ts: 0,
    questions: [{ question: 'Which colour?', options: [{ label: 'Teal' }, { label: 'Red' }, { label: 'Amber' }] }],
  };
  beforeEach(() => {
    openChat();
    store.pending = [question];
  });

  it('the menu still opens; number keys typed in the box, or with the menu open, do not answer; Esc closes only the menu', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    const windowEscape = vi.fn();
    window.addEventListener('keydown', windowEscape);
    render(PermissionCard, { request: question });
    render(Composer);
    await type('/');
    reply('commands', { agentId: 'L', commands: [{ name: 'greet', insert: '/greet', description: 'Says hello' }] });
    await tick();
    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeTruthy();
    expect(screen.getByRole('listbox').closest('.suggest')?.classList.contains('tight')).toBe(true);
    await key('1');
    await key('2');
    expect(answer).not.toHaveBeenCalled();
    await type('pick 2');
    await key('2');
    expect(answer).not.toHaveBeenCalled();
    await type('/');
    await key('Escape');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('alertdialog', { name: 'Question from Alpha' })).toBeTruthy();
    expect(windowEscape).not.toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' }));
    window.removeEventListener('keydown', windowEscape);
  });
});

describe('a page that never asked', () => {
  it('ignores commands and files replies (as a 0.2.1 page ignores any message type it does not know)', () => {
    const s = new Store();
    const before = JSON.stringify({ c: s.conversations, a: s.agents, e: s.error, p: s.pending });
    s.receive({ t: 'commands', convId: 'c', agentId: 'L', commands: [{ name: 'x', insert: '/x', description: '' }] } as never);
    s.receive({ t: 'files', convId: 'c', query: '', files: ['a.txt'] } as never);
    expect(JSON.stringify({ c: s.conversations, a: s.agents, e: s.error, p: s.pending })).toBe(before);
  });
});
