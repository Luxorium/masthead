import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState, RateLimitNotice } from '../../shared/protocol.ts';
import App from '../src/App.svelte';
import UsageMeter from '../src/lib/UsageMeter.svelte';
import { store } from '../src/lib/store.svelte.ts';
import { T, planName } from '../src/lib/text.ts';
import { backends, settings } from './settings-fixtures.ts';

const n = (type: string, utilization: number, backend?: string): RateLimitNotice => ({ status: 'allowed', type, utilization, ...(backend ? { backend } : {}) });

/** The usage as the server sends it in `state`, so the store keys it. */
function usage(notices: RateLimitNotice[]): void {
  store.receive({ t: 'state', state: { version: 't', settings: settings(), conversations: [], claude: { path: '/c', version: '1' }, home: '/h', pending: [], usage: notices, backends: backends() } as unknown as AppState });
}

async function open(): Promise<{ names: string[]; headings: string[] }> {
  render(UsageMeter);
  await fireEvent.click(screen.getByRole('button', { name: /Usage/ }));
  return {
    names: screen.getAllByRole('progressbar').map((b) => b.getAttribute('aria-label') ?? ''),
    headings: screen.queryAllByRole('heading').map((h) => h.textContent ?? ''),
  };
}

describe('UsageMeter', () => {
  beforeEach(() => usage([]));
  afterEach(() => vi.restoreAllMocks());

  it('one program: its windows in one list, as before', async () => {
    usage([n('seven_day', 0.2, 'claude-code'), n('five_hour', 0.5, 'claude-code')]);
    expect(await open()).toEqual({ names: ['This session (5 hours)', 'This week, all models'], headings: [] });
  });

  it('names Codex windows by their length', async () => {
    usage([n('codex:10080m', 0.1, 'codex'), n('codex:300m', 0.3, 'codex'), n('codex:1440m', 0.3, 'codex'), n('codex:90m', 0.3, 'codex'), n('other:300m', 0.3, 'codex')]);
    expect(await open()).toEqual({ names: ['1.5 hours', '5 hours', '5 hours (other)', '1 day', 'This week'], headings: [] });
  });

  it('two programs: each program’s windows under its name, the same window kept apart per program', async () => {
    usage([n('codex:300m', 0.3, 'codex'), n('five_hour', 0.5, 'claude-code'), n('codex:10080m', 0.1, 'codex')]);
    store.receive({ t: 'rate_limit', notice: n('five_hour', 0.9, 'claude-code') });
    const { names, headings } = await open();
    expect(headings).toEqual(['Claude Code', 'Codex']);
    expect(names).toEqual(['Claude Code: This session (5 hours)', 'Codex: 5 hours', 'Codex: This week']);
    expect(screen.getByText('90% used', { selector: '.pct' })).toBeTruthy();
  });

  it('tells notices without a program apart by their window', async () => {
    usage([n('five_hour', 0.5), n('codex:300m', 0.3)]);
    expect((await open()).headings).toEqual(['Claude Code', 'Codex']);
  });

  it('the closed line names whose window it is only when more than one program has reported', () => {
    const closed = () => screen.getByRole('button', { name: /Usage/ }).textContent ?? '';
    usage([n('five_hour', 0.5, 'claude-code')]);
    const one = render(UsageMeter);
    expect(closed()).toMatch(/Usage\s*50% used/);
    one.unmount();
    usage([n('codex:300m', 0.8), n('five_hour', 0.5, 'claude-code')]);
    render(UsageMeter);
    expect(closed()).toContain('Codex: 80% used');
  });

  it('the banner names whose limit it is: Claude for Claude Code and older notices, else the program', () => {
    expect(T.banner.limitNear(planName({ backend: 'claude-code' }))).toBe('You are close to your Claude usage limit.');
    expect(T.banner.limitReached(planName({ type: 'five_hour' }))).toBe("You've reached your Claude usage limit.");
    expect(T.banner.limitReached(planName({ backend: 'codex' }))).toBe("You've reached your Codex usage limit.");
    expect(planName({ backend: 'other-agent' }, (id) => (id === 'other-agent' ? 'Other Agent' : undefined))).toBe('Other Agent');
  });

  it('the banner agrees with the meter: a Codex window from before 0.3.0 (no program) is Codex’s limit', () => {
    vi.spyOn(store, 'connect').mockImplementation(() => {});
    usage([{ status: 'allowed_warning', type: 'codex:300m' }]);
    render(App);
    expect(screen.getByText(/You are close to your Codex usage limit\./)).toBeTruthy();
  });
});
