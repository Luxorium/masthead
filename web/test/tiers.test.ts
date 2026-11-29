import { render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { describe, expect, it } from 'vitest';
import type { Settings, TeamProfile } from '../../shared/protocol.ts';
import TierControls from '../src/lib/team/TierControls.svelte';
import { store } from '../src/lib/store.svelte.ts';
import { profileById, tierClass } from '../src/lib/tiers.ts';
import { backends, claude, mixedTeam, settings as teamSettings } from './settings-fixtures.ts';

const duo: TeamProfile = {
  id: 'duo', label: 'Duo', builtIn: false,
  tiers: [
    { id: 'duo:1', label: 'Big', backend: 'b', model: 'm1', effort: 'low', max: 1, lean: false, colour: 'rose' },
    { id: 'duo:2', label: 'Small', backend: 'b', model: 'm2', effort: 'medium', max: 3, lean: true, colour: 'green' },
  ],
};
const settings = { profiles: [duo], defaultProfile: 'duo', autoEffort: true, tiers: {} } as unknown as Settings;

describe('tiers from data', () => {
  it('takes the colour from the profile, with 0.1.x names as a fallback', () => {
    expect(tierClass(settings, 'duo:2')).toBe('pal-green');
    expect(tierClass(settings, 'sonnet')).toBe('pal-blue');
    expect(tierClass(settings, 'gone:9')).toBe('pal-slate');
    expect(profileById(settings, 'nope')?.id).toBe('duo');
  });

  it('shows one box per level of the chat\'s profile, named by its label', () => {
    store.settings = settings;
    store.convId = null;
    render(TierControls);
    expect(screen.getByText('Big')).toBeTruthy();
    expect(screen.getByLabelText('More Small helpers')).toBeTruthy();
    expect(screen.queryByLabelText('More Big helpers')).toBeNull();
  });

  it('on a team that mixes programs, each level says which it runs on', () => {
    store.backends = backends() as unknown as Record<string, unknown>[];
    store.settings = teamSettings([claude(), mixedTeam()], 'mixed');
    store.convId = null;
    render(TierControls);
    expect(screen.getByText('Runs on Claude Code')).toBeTruthy();
    expect(screen.getByText('Runs on Codex')).toBeTruthy();
  });

  it('a team on one program does not name it, and offers the thinking times its models have', async () => {
    store.backends = backends() as unknown as Record<string, unknown>[];
    const p = claude();
    p.tiers.push({ ...p.tiers[1]!, id: 'haiku', label: 'Haiku 5.5', model: 'claude-haiku-5-5', effort: 'high' });
    store.settings = teamSettings([p], 'claude');
    store.convId = null;
    render(TierControls);
    expect(screen.queryByText(/^Runs on/)).toBeNull();
    const selects = screen.getAllByLabelText('Longest thinking time') as HTMLSelectElement[];
    const words = (s: HTMLSelectElement) => [...s.options].map((o) => o.textContent);
    expect(words(selects[0]!)).toEqual(['Short', 'Medium', 'Long', 'Longest']);
    expect(words(selects[2]!)).toEqual(['Short', 'Medium', 'Long']);
    // A model the programs did not report: all four.
    store.backends = [];
    await tick();
    expect(screen.getAllByLabelText('Longest thinking time').map((s) => (s as HTMLSelectElement).options.length)).toEqual([4, 4, 4]);
  });
});
