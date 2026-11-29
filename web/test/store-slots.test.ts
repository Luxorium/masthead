import { describe, expect, it, vi } from 'vitest';
import type { AgentInfo, AppState, Settings } from '../../shared/protocol.ts';
import { Store } from '../src/lib/store.svelte.ts';

const settings = { profiles: [], permissionMode: 'inherit', defaultCwd: '/home/x' } as unknown as Settings;
const conv = { id: 'c1', title: 't', cwd: '/w', createdAt: 0, updatedAt: 0, leadId: 'L' };
const lead = { id: 'L', convId: 'c1', name: 'alpha', tier: 'lead', parentId: null, status: 'idle' } as unknown as AgentInfo;

function v2store() {
  const store = new Store();
  const sent: Record<string, unknown>[] = [];
  (store as unknown as { ws: unknown }).ws = { readyState: 1, send: (s: string) => sent.push(JSON.parse(s)) };
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  store.connected = true;
  const state = { version: 't', settings, conversations: [conv], claude: { path: '/c', version: '1' }, home: '/h', usage: [], pending: [] } as unknown as AppState;
  store.receive({ t: 'state', protocol: 2, state } as never);
  store.receive({ t: 'conversation', conv, agents: [lead], pending: [], drafts: {}, seq: 3 } as never);
  return { store, sent };
}

/** What a page shows, as plain data. */
const visible = (s: Store) => JSON.parse(JSON.stringify({ app: s.app, settings: s.settings, conversations: s.conversations, convId: s.convId, agents: s.agents, items: s.items, drafts: s.drafts, pending: s.pending, approvals: s.approvals, usage: s.usage, error: s.error }));

describe('store, messages it does not know', () => {
  // A page ignores a message type it does not know (how a 0.2.x page takes the 0.3.0 `slots`): the
  // version 2 switch ends in `default: return false` and the version 1 switch has no default.
  it('ignores an unknown message type without throwing or changing anything', () => {
    const { store, sent } = v2store();
    const before = visible(store);
    const n = sent.length;
    expect(() => store.receive({ t: 'nonsense', convId: 'c1', agents: [{ id: 'X' }] } as never)).not.toThrow();
    expect(visible(store)).toEqual(before);
    expect(store.slots).toBeNull();
    expect(sent.length).toBe(n);
  });
});

describe('store, working places across all chats (slots)', () => {
  const tiers = [{ tier: 'sonnet', limit: 4, working: 4, queued: 2, parked: 1 }];
  const queue = [
    { convId: 'c2', agentId: 'X', tier: 'sonnet', since: 1 },
    { convId: 'c1', agentId: 'B', tier: 'sonnet', since: 2, resume: true },
  ];

  it('keeps the latest picture whole and changes nothing else', () => {
    const { store, sent } = v2store();
    const before = visible(store);
    const n = sent.length;
    store.receive({ t: 'slots', tiers, queue } as never);
    expect(store.slots).toEqual({ tiers, queue });
    store.receive({ t: 'slots', tiers: [], queue: [] } as never);
    expect(store.slots).toEqual({ tiers: [], queue: [] });
    expect(visible(store)).toEqual(before);
    expect(sent.length).toBe(n);
  });

  it('takes a malformed message as empty, not as a crash', () => {
    const { store } = v2store();
    expect(() => store.receive({ t: 'slots' } as never)).not.toThrow();
    expect(store.slots).toEqual({ tiers: [], queue: [] });
  });

  it('forgets it when the connection drops, so stale numbers never show', () => {
    const { store } = v2store();
    store.receive({ t: 'slots', tiers, queue } as never);
    (store as unknown as { dropped(): void }).dropped();
    expect(store.slots).toBeNull();
  });
});
