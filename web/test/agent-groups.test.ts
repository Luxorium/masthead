// The two settings that apply only when each agent's programs run in a group of their own
// (state.agentGroups: Linux, Masthead as a systemd user service): keepAgentProcesses and agentMemoryLimitMb.
import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState, Settings } from '../../shared/protocol.ts';
import SettingsView from '../src/lib/SettingsView.svelte';
import { Store, store } from '../src/lib/store.svelte.ts';
import { T } from '../src/lib/text.ts';
import { backends, settings } from './settings-fixtures.ts';

const keepBox = () => screen.queryByRole('checkbox', { name: (n) => n.startsWith(T.settings.keepAgentProcesses) });
const memorySelect = () => screen.queryByRole('combobox', { name: (n) => n.startsWith(T.settings.memoryLimit) }) as HTMLSelectElement | null;

describe('agentGroups in the store', () => {
  it('is read from every state and false when the server leaves it out', () => {
    const s = new Store();
    (s as unknown as { ws: unknown }).ws = { readyState: 1, send: () => {} };
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const state = { version: 't', settings: settings(), conversations: [], claude: { path: '/c', version: '1' }, home: '/h', usage: [] } as unknown as AppState;
    expect(s.agentGroups).toBe(false);
    s.receive({ t: 'state', protocol: 2, state: { ...state, pending: [], agentGroups: true } } as never);
    expect(s.agentGroups).toBe(true);
    s.receive({ t: 'state', protocol: 2, state: { ...state, pending: [] } } as never);
    expect(s.agentGroups).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe('the settings for agent groups', () => {
  let sent: { t: string; settings?: Partial<Settings> }[] = [];
  beforeEach(() => {
    sent = [];
    store.settings = { ...settings(), keepAgentProcesses: false, agentMemoryLimitMb: 0 };
    store.backends = backends() as unknown as Record<string, unknown>[];
    vi.spyOn(store, 'send').mockImplementation((m) => (sent.push(m as { t: string }), true));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    store.agentGroups = false;
  });

  it('are hidden where agents do not run in groups of their own', () => {
    render(SettingsView);
    expect(keepBox()).toBeNull();
    expect(memorySelect()).toBeNull();
  });

  it('are hidden for an older server whose settings lack them', () => {
    store.agentGroups = true;
    store.settings = settings();
    render(SettingsView);
    expect(keepBox()).toBeNull();
    expect(memorySelect()).toBeNull();
  });

  it('show both controls and save changes when agents run in groups', async () => {
    store.agentGroups = true;
    render(SettingsView);
    const box = keepBox() as HTMLInputElement;
    expect(box.checked).toBe(false);
    await fireEvent.click(box);
    expect(store.settings!.keepAgentProcesses).toBe(true);
    expect(sent.at(-1)).toEqual({ t: 'settings', settings: { keepAgentProcesses: true } });

    const select = memorySelect()!;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Off', '1 GB', '2 GB', '4 GB', '8 GB', '16 GB']);
    select.value = '4096';
    await fireEvent.change(select);
    expect(store.settings!.agentMemoryLimitMb).toBe(4096);
    expect(sent.at(-1)).toEqual({ t: 'settings', settings: { agentMemoryLimitMb: 4096 } });
  });

  it('keeps a memory limit that is not in the list as an extra choice', () => {
    store.agentGroups = true;
    store.settings = { ...store.settings!, agentMemoryLimitMb: 3000 };
    render(SettingsView);
    const select = memorySelect()!;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Off', '1 GB', '2 GB', '3000 MB', '4 GB', '8 GB', '16 GB']);
    expect(select.selectedOptions[0]?.textContent).toBe('3000 MB');
  });
});
