import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInfo, AgentStatus, ConversationMeta, Settings, TeamProfile } from '../../shared/protocol.ts';
import QueueSection from '../src/lib/team/QueueSection.svelte';
import StatusLine from '../src/lib/transcript/StatusLine.svelte';
import TeamOutline from '../src/lib/team/TeamOutline.svelte';
import { store } from '../src/lib/store.svelte.ts';
import { stepMax } from '../src/lib/tiers.ts';
import { ui } from '../src/lib/ui.svelte.ts';

const team = (): TeamProfile => ({
  id: 'claude', label: 'Claude', builtIn: true,
  tiers: [
    { id: 'lead', label: 'Fable 5.2', backend: 'claude-code', model: 'claude-fable-5-2', effort: 'xhigh', max: 1, lean: false, colour: 'amber' },
    { id: 'opus', label: 'Opus 5.5', backend: 'claude-code', model: 'claude-opus-5-5', effort: 'high', max: 3, lean: true, colour: 'violet' },
    { id: 'sonnet', label: 'Sonnet 5.5', backend: 'claude-code', model: 'claude-sonnet-5-5', effort: 'medium', max: 2, lean: true, colour: 'blue' },
  ],
});
const settings = (): Settings => ({ version: 2, profiles: [team()], defaultProfile: 'claude', permissionMode: 'inherit', autoEffort: true, maxRunMinutes: 0, defaultCwd: '/w' }) as unknown as Settings;
const conv: ConversationMeta = { id: 'c1', title: 't', cwd: '/w', createdAt: 0, updatedAt: 0, leadId: 'alpha' } as ConversationMeta;

let n = 0;
const ag = (name: string, parentId: string | null, status: AgentStatus, tier: string, over: Partial<AgentInfo> = {}): AgentInfo =>
  ({ id: name, convId: 'c1', name, tier, parentId, title: `${name} job`, task: '', status, model: `claude-${tier === 'lead' ? 'fable-5-2' : `${tier}-5-5`}`, effort: 'low', createdAt: n++, usage: { context: 0, contextMax: 1, output: 0, costUsd: 0, turns: 0 }, ...over }) as AgentInfo;

/** alpha (lead) > bravo (opus, running) > charlie running, delta waiting without a place, echo and foxtrot queued; golf (opus) queued. */
function agents(): AgentInfo[] {
  n = 0;
  const now = Date.now();
  return [
    ag('alpha', null, 'waiting', 'lead'),
    ag('bravo', 'alpha', 'running', 'opus'),
    ag('charlie', 'bravo', 'running', 'sonnet'),
    ag('delta', 'bravo', 'waiting', 'sonnet', { parked: true }),
    ag('echo', 'bravo', 'queued', 'sonnet', { activitySince: now - 60_000 }),
    ag('foxtrot', 'bravo', 'queued', 'sonnet', { activitySince: now - 180_000 }),
    // A new helper waits from the start: no status change yet, so no activitySince.
    ag('golf', 'alpha', 'queued', 'opus', { createdAt: now - 300_000 }),
  ];
}

let sent: Record<string, unknown>[] = [];
function setup(list = agents()) {
  sent = [];
  (store as unknown as { ws: unknown }).ws = { readyState: 1, send: (s: string) => sent.push(JSON.parse(s)) };
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  store.settings = settings();
  store.conversations = [conv];
  store.convId = 'c1';
  store.agents = Object.fromEntries(list.map((a) => [a.id, a]));
  store.slots = null;
  store.deviceRole = null;
}

const region = () => screen.queryByRole('region', { name: 'Waiting for a place' });
const level = (name: RegExp) => screen.getByRole('group', { name });
const names = (el: HTMLElement) => within(el).getAllByRole('listitem').map((li) => li.querySelector('.name')!.textContent);

describe('the queue in the Team panel', () => {
  beforeEach(() => setup());

  it('is hidden while no helper of this chat waits for a place', () => {
    setup(agents().map((a) => (a.status === 'queued' ? { ...a, status: 'running' as const } : a)));
    render(QueueSection);
    expect(region()).toBeNull();
  });

  it('lists each level’s waiting helpers in the team’s order, longest waiting first, with this chat’s count before the server says more', () => {
    render(QueueSection);
    expect(region()).not.toBeNull();
    const groups = within(region()!).getAllByRole('group').filter((g) => g.classList.contains('level'));
    expect(groups.map((g) => g.querySelector('.tier-badge')!.textContent)).toEqual(['Opus 5.5', 'Sonnet 5.5']);
    const sonnet = level(/^Sonnet 5\.5$/);
    expect(names(sonnet)).toEqual(['Foxtrot', 'Echo']);
    expect(within(sonnet).getByRole('list', { name: '2 Sonnet 5.5 helpers waiting in this chat' })).toBeTruthy();
    // Charlie works; Delta waits without a place, so it is not counted.
    expect(sonnet.textContent).toContain('1 working in this chat, 2 at a time across all chats');
    expect(sonnet.textContent).toContain('foxtrot job');
    expect(sonnet.textContent).toMatch(/waiting 3 min/);
    expect(sonnet.textContent).not.toContain('other chats');
    expect(level(/^Opus 5\.5$/).textContent).toMatch(/Golf.*waiting 5 min/);
  });

  it('uses the server’s order and app-wide counts, and says how many wait in other chats', () => {
    const now = Date.now();
    store.slots = {
      tiers: [{ tier: 'sonnet', limit: 2, working: 2, queued: 4, parked: 1 }, { tier: 'opus', limit: 3, working: 3, queued: 1, parked: 0 }],
      queue: [
        { convId: 'c9', agentId: 'x1', tier: 'sonnet', since: now - 900_000 },
        { convId: 'c1', agentId: 'echo', tier: 'sonnet', since: now - 125_000, resume: true },
        { convId: 'c9', agentId: 'x2', tier: 'sonnet', since: now - 800_000 },
        { convId: 'c1', agentId: 'foxtrot', tier: 'sonnet', since: now - 30_000 },
        { convId: 'c1', agentId: 'golf', tier: 'opus', since: now - 10_000 },
      ],
    };
    render(QueueSection);
    const sonnet = level(/^Sonnet 5\.5$/);
    expect(names(sonnet)).toEqual(['Echo', 'Foxtrot']);
    expect(sonnet.textContent).toContain('2 of 2 working across all chats');
    expect(sonnet.textContent).toContain('2 more waiting in other chats');
    expect(sonnet.textContent).toMatch(/Echo.*waiting 2 min/);
    expect(sonnet.textContent).toMatch(/Foxtrot.*waiting under 1 min/);
    const opus = level(/^Opus 5\.5$/);
    expect(opus.textContent).toContain('3 of 3 working across all chats');
    expect(opus.textContent).not.toContain('other chat');
  });

  it('also lists a waiting helper the server says is asking for its place back', () => {
    store.slots = { tiers: [], queue: [{ convId: 'c1', agentId: 'delta', tier: 'sonnet', since: Date.now(), resume: true }] };
    render(QueueSection);
    // The server's queue first, then the rest longest waiting first.
    expect(names(level(/^Sonnet 5\.5$/))).toEqual(['Delta', 'Foxtrot', 'Echo']);
  });

  it('+ and − change the level’s limit for all chats, by one, never below 1', async () => {
    render(QueueSection);
    const sonnet = level(/^Sonnet 5\.5$/);
    expect(within(sonnet).getByText('Helpers at a time (all chats)')).toBeTruthy();
    const out = sonnet.querySelector('output')!;
    expect(out.getAttribute('aria-live')).toBe('polite');
    expect(out.textContent).toBe('2');
    await fireEvent.click(screen.getByRole('button', { name: 'More Sonnet 5.5 helpers at a time, in all chats' }));
    expect(sent).toHaveLength(1);
    const patch = sent[0] as { t: string; settings: { profiles: TeamProfile[] } };
    expect(patch.t).toBe('settings');
    expect(Object.keys(patch.settings)).toEqual(['profiles']);
    expect(patch.settings.profiles[0]!.tiers.map((t) => t.max)).toEqual([1, 3, 3]);
    expect(out.textContent).toBe('3');
    const fewer = screen.getByRole('button', { name: 'Fewer Sonnet 5.5 helpers at a time, in all chats' });
    await fireEvent.click(fewer);
    await fireEvent.click(fewer);
    expect(out.textContent).toBe('1');
    expect((sent.at(-1) as { settings: { profiles: TeamProfile[] } }).settings.profiles[0]!.tiers[2]!.max).toBe(1);
    expect((fewer as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(fewer);
    expect(sent).toHaveLength(3);
  });

  it('stops at the most a level may have', async () => {
    store.settings!.profiles[0]!.tiers[2]!.max = 12;
    render(QueueSection);
    expect((screen.getByRole('button', { name: /^More Sonnet 5\.5/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(stepMax(12, 1)).toBe(12);
    expect(stepMax(0, -1, 1)).toBe(0);
    expect(stepMax(3, -1, 1)).toBe(2);
  });

  it('offers − / + only to a page that may change settings', () => {
    store.deviceRole = 'approve';
    render(QueueSection);
    expect(region()).not.toBeNull();
    expect(screen.queryByRole('button', { name: /helpers at a time/ })).toBeNull();
    expect(screen.queryByText('Helpers at a time (all chats)')).toBeNull();
  });

  it('cannot change the limits of a team that was removed', () => {
    store.conversations = [{ ...conv, profileId: 'gone', team: team().tiers.map((t) => ({ ...t, id: `gone:${t.id}` })) }];
    setupGone();
    render(QueueSection);
    for (const b of screen.getAllByRole('button', { name: /helpers at a time/ })) expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/limits cannot be changed here/)).toBeTruthy();
  });
});

/** The removed team's agents carry its own tier ids. */
function setupGone() {
  for (const a of Object.values(store.agents)) store.agents[a.id] = { ...a, tier: `gone:${a.tier}` };
}

describe('waiting on purpose (the wait tool)', () => {
  beforeEach(() => setup());
  const until = new Date(2026, 10, 28, 14, 5).getTime();
  const clock = new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  it('the chat says waiting until a time, never working, even while the tool call runs', () => {
    const bravo = { ...store.agents.bravo!, status: 'running' as const, activity: 'wait', waitUntil: until };
    store.agents = Object.fromEntries(Object.values(store.agents).filter((a) => a.parentId !== 'bravo').map((a) => [a.id, a.id === 'bravo' ? bravo : a]));
    const { container } = render(StatusLine, { agent: bravo, toolRunning: true });
    expect(container.textContent?.trim()).toBe(`Waiting · until ${clock}`);
    expect(container.querySelector('.dot.waiting')).not.toBeNull();
    expect(container.querySelector('.dot.running')).toBeNull();
  });

  it('names its live helpers when it has some', () => {
    const bravo = { ...store.agents.bravo!, status: 'running' as const, waitUntil: until };
    store.agents.bravo = bravo;
    const { container } = render(StatusLine, { agent: bravo, toolRunning: true });
    expect(container.textContent).toContain(`Waiting for 4 helpers · until ${clock}: Charlie, Delta, Echo, Foxtrot`);
  });

  it('the team row shows the waiting dot and words', () => {
    store.agents.bravo = { ...store.agents.bravo!, status: 'running', waitUntil: until };
    ui.teamOf('other');
    ui.setHideFinished(false);
    render(TeamOutline);
    const row = screen.getByRole('treeitem', { name: /^Bravo/ });
    expect(row.querySelector(':scope > .row .dot')!.classList.contains('waiting')).toBe(true);
    expect(row.querySelector(':scope > .row .act')!.textContent).toBe(`Waiting for 4 helpers · until ${clock}`);
    // A helper waiting without a place says so.
    expect(screen.getByRole('treeitem', { name: /^Delta/ }).querySelector('.act')!.textContent).toBe('Waiting · place freed');
  });
});
