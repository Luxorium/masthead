import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppState, RateLimitNotice } from '../../shared/protocol.ts';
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

  it('the banner names whose limit it is: Claude for Claude Code and older notices, else the program', () => {
    expect(T.banner.limitNear(planName('claude-code'))).toBe('You are close to your Claude usage limit.');
    expect(T.banner.limitReached(planName(undefined))).toBe("You've reached your Claude usage limit.");
    expect(T.banner.limitReached(planName('codex'))).toBe("You've reached your Codex usage limit.");
    expect(planName('other-agent', 'Other Agent')).toBe('Other Agent');
  });
});
