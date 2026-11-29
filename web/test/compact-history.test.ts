// The tidying history (store.compactHistory, team/CompactHistory.svelte) and the memory size setting
// (Settings.compactTokens in SettingsView).
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInfo, AppState, CompactRun, Settings } from '../../shared/protocol.ts';
import SettingsView from '../src/lib/SettingsView.svelte';
import CompactHistory from '../src/lib/team/CompactHistory.svelte';
import { nameCount, runWhat, runWhen } from '../src/lib/team/history.ts';
import { Store, store } from '../src/lib/store.svelte.ts';
import { backends, settings } from './settings-fixtures.ts';

const run = (over: Partial<CompactRun> = {}): CompactRun => ({
  at: Date.now(), ms: 70_000, trigger: 'turn-end', outcome: 'done', archived: [], compacted: [], failed: [], ...over,
});

describe('the store keeps the open chat’s tidying history', () => {
  const conv = { id: 'c1', title: 't', cwd: '/w', createdAt: 0, updatedAt: 0, leadId: 'L' };
  const lead = { id: 'L', convId: 'c1', name: 'alpha', tier: 'lead', parentId: null, status: 'idle' } as unknown as AgentInfo;
  beforeEach(() => history.replaceState(null, '', '/#/c/c1'));

  function v2store() {
    const s = new Store();
    (s as unknown as { ws: unknown }).ws = { readyState: 1, send: () => {} };
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    s.connected = true;
    const state = { version: 't', settings: settings(), conversations: [conv], claude: { path: '/c', version: '1' }, home: '/h', usage: [], pending: [] } as unknown as AppState;
    s.receive({ t: 'state', protocol: 2, state } as never);
    return s;
  }

  it('from the snapshot, then from each compact message that carries it', () => {
    const s = v2store();
    const first = run({ at: 1, archived: ['bravo'] });
    s.receive({ t: 'conversation', conv: { ...conv, compactHistory: [first] }, agents: [lead], pending: [], drafts: {}, seq: 1 } as never);
    expect(s.compactHistory).toEqual([first]);
    const second = run({ at: 2, compacted: ['alpha'] });
    s.receive({ t: 'compact', convId: 'c1', seq: 2, compact: null, history: [first, second] } as never);
    expect(s.compactHistory).toEqual([first, second]);
    // Without `history` (an older server, or only the progress changed) the list stays.
    s.receive({ t: 'compact', convId: 'c1', seq: 3, compact: null } as never);
    expect(s.compactHistory).toHaveLength(2);
    // Another chat's history is not this one's.
    s.receive({ t: 'compact', convId: 'c2', compact: null, history: [] } as never);
    expect(s.compactHistory).toHaveLength(2);
  });

  it('is empty for a chat never tidied, and cleared when another chat opens', () => {
    const s = v2store();
    s.receive({ t: 'conversation', conv: { ...conv, compactHistory: [run()] }, agents: [lead], pending: [], drafts: {}, seq: 1 } as never);
    s.open('c2');
    expect(s.compactHistory).toEqual([]);
    s.receive({ t: 'conversation', conv: { ...conv, id: 'c2' }, agents: [], pending: [], drafts: {}, seq: 1 } as never);
    expect(s.compactHistory).toEqual([]);
  });
});

describe('history words', () => {
  it('counts a capped name list by its "+N more"', () => {
    expect(nameCount(['bravo', 'charlie'])).toBe(2);
    expect(nameCount(['bravo', '+12 more'])).toBe(13);
  });
  it('says what a run did', () => {
    expect(runWhat(run({ archived: ['a', 'b', 'c'], compacted: ['d', 'e', 'f', 'g', 'h'] }))).toBe('archived 3, compacted 5');
    expect(runWhat(run({ compacted: ['d'], failed: [{ name: 'e', why: 'still working' }] }))).toBe('compacted 1, 1 could not be compacted');
    expect(runWhat(run({ outcome: 'cancelled', archived: ['a'] }))).toBe('cancelled');
    expect(runWhat(run())).toBe('nothing to do');
  });
  it('shows the day only for a run before today', () => {
    const now = new Date(2026, 10, 28, 15, 0).getTime();
    const today = new Date(2026, 10, 28, 14, 5).getTime();
    const earlier = new Date(2026, 10, 20, 14, 5).getTime();
    expect(runWhen(today, now)).toBe(new Date(today).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    expect(runWhen(earlier, now)).not.toBe(runWhen(today, now));
    expect(runWhen(earlier, now)).toContain(new Date(today).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  });
});

describe('CompactHistory', () => {
  afterEach(() => (store.compactHistory = []));

  it('shows nothing for a chat never tidied', () => {
    store.compactHistory = [];
    render(CompactHistory);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the last run on one line', () => {
    store.compactHistory = [run({ at: 1, archived: ['x'] }), run({ archived: ['a', 'b', 'c'], compacted: ['d', 'e', 'f', 'g', 'h'] })];
    render(CompactHistory);
    const line = screen.getByRole('button');
    expect(line.textContent?.trim()).toMatch(/^Last tidied .+: archived 3, compacted 5$/);
    expect(line.getAttribute('aria-expanded')).toBe('false');
  });

  it('says when an agent could not be compacted, and when a run was cancelled', () => {
    store.compactHistory = [run({ compacted: ['alpha'], failed: [{ name: 'bravo', why: 'still working' }] })];
    const { unmount } = render(CompactHistory);
    expect(screen.getByRole('button').textContent).toMatch(/compacted 1, 1 could not be compacted$/);
    unmount();
    store.compactHistory = [run({ outcome: 'cancelled' })];
    render(CompactHistory);
    expect(screen.getByRole('button').textContent).toMatch(/: cancelled$/);
  });

  it('opens the runs newest first, with trigger, reason, names, failures and duration', async () => {
    store.compactHistory = [
      run({ at: Date.now() - 60_000, trigger: 'person', outcome: 'cancelled', ms: 5_000 }),
      run({ trigger: 'turn-end', reason: 'the team has 16 finished helpers', archived: ['charlie', 'alpha-ii', '+12 more'], compacted: ['alpha'], failed: [{ name: 'bravo', why: 'still working' }], ms: 70_000 }),
    ];
    render(CompactHistory);
    await fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('true');
    const items = within(screen.getByRole('list', { name: 'Earlier tidying' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const [newest, oldest] = items.map((li) => li.textContent ?? '');
    expect(newest).toContain('The main assistant finished a reply');
    expect(newest).toContain('Why: the team has 16 finished helpers');
    expect(newest).toContain('Archived: Charlie, Alpha II, +12 more');
    expect(newest).toContain('Compacted: Alpha');
    expect(newest).toContain('Bravo could not be compacted: still working');
    expect(newest).toContain('took 1 min 10 s');
    expect(oldest).toContain('You typed /compact');
    expect(oldest).toContain('cancelled');
    expect(oldest).toContain('took 5 s');
  });
});

describe('the memory size setting', () => {
  beforeEach(() => {
    store.backends = backends() as unknown as Record<string, unknown>[];
    store.deviceRole = null;
  });
  afterEach(() => vi.restoreAllMocks());
  const withTidying = (over: Partial<Settings>) => ({ ...settings(), autoCompact: true, compactTokens: 200_000, ...over }) as Settings;
  const control = () => screen.getByLabelText(/^Tidy an assistant’s memory when it reaches/) as HTMLSelectElement;

  it('offers the sizes, marks the default and saves the chosen number', async () => {
    store.settings = withTidying({});
    const update = vi.spyOn(store, 'updateSettings').mockImplementation((change) => change(store.settings!));
    render(SettingsView);
    expect([...control().options].map((o) => o.textContent)).toEqual(['100k tokens', '150k tokens', '200k tokens (default)', '300k tokens', '500k tokens']);
    expect(control().value).toBe('200000');
    await fireEvent.change(control(), { target: { value: '300000' } });
    expect(update).toHaveBeenCalledTimes(1);
    expect(store.settings!.compactTokens).toBe(300_000);
  });

  it('keeps a value set elsewhere among the choices', () => {
    store.settings = withTidying({ compactTokens: 250_000 });
    render(SettingsView);
    expect([...control().options].map((o) => o.value)).toEqual(['100000', '150000', '200000', '250000', '300000', '500000']);
    expect(control().value).toBe('250000');
  });

  it('is greyed out while automatic tidying is off, and absent on a server without it', () => {
    store.settings = withTidying({ autoCompact: false });
    const { unmount } = render(SettingsView);
    expect(control().disabled).toBe(true);
    unmount();
    store.settings = settings();
    render(SettingsView);
    expect(screen.queryByLabelText(/^Tidy an assistant’s memory when it reaches/)).toBeNull();
  });
});
