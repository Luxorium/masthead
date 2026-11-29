import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '../../shared/protocol.ts';
import LeanNotice from '../src/lib/LeanNotice.svelte';
import { answerLeanNotice, leanNoticeTeams } from '../src/lib/settings/lean.ts';
import { store } from '../src/lib/store.svelte.ts';
import { leanNoticeBody } from '../src/lib/text.ts';
import { claude, codex, mixedTeam, settings } from './settings-fixtures.ts';

/** Settings as 0.2.1 saved them: no leanNoticeDone field; Claude's and Codex's second level leave services out. */
const old = (): Settings => settings([claude(), codex(), { ...mixedTeam(), tiers: mixedTeam().tiers.map((t) => ({ ...t, lean: false })) }]);
const NOTICE = { name: 'Connected services for helpers' };

describe('which teams the connected-services notice is about', () => {
  it('shows for 0.2.1 settings with a second level that leaves services out', () => {
    expect('leanNoticeDone' in old()).toBe(false);
    expect(leanNoticeTeams(old()).map((p) => p.id)).toEqual(['claude', 'codex']);
  });

  it('is hidden once answered, with no such team, and without settings', () => {
    expect(leanNoticeTeams({ ...old(), leanNoticeDone: true })).toEqual([]);
    const s = old();
    for (const p of s.profiles) p.tiers[1]!.lean = false;
    expect(leanNoticeTeams(s)).toEqual([]);
    // Only the second level counts; a team of one level has none.
    const deeper = settings([{ ...claude(), tiers: [{ ...claude().tiers[0]!, lean: true }, { ...claude().tiers[1]!, lean: false }, { ...claude().tiers[1]!, id: 'x', lean: true }] }, { ...claude(), id: 'solo', tiers: [{ ...claude().tiers[0]!, lean: true }] }]);
    expect(leanNoticeTeams(deeper)).toEqual([]);
    expect(leanNoticeTeams(null)).toEqual([]);
  });

  it('“let them” clears the second level of those teams only; “keep” changes nothing else', () => {
    const allow = old();
    answerLeanNotice(allow, true);
    expect(allow.leanNoticeDone).toBe(true);
    expect(allow.profiles.map((p) => p.tiers.map((t) => t.lean))).toEqual([[false, false], [false, false], [false, false]]);
    const keep = old();
    answerLeanNotice(keep, false);
    expect(keep).toEqual({ ...old(), leanNoticeDone: true });
  });

  it('names the teams in plain words', () => {
    expect(leanNoticeBody(['Claude'])).toBe('In the team “Claude”, the helpers the main assistant brings in cannot use your connected services, such as a mail account. Since version 0.2.1 they can by default.');
    expect(leanNoticeBody(['A', 'B', 'C'])).toMatch(/^In the teams “A”, “B” and “C”, the helpers/);
  });
});

describe('LeanNotice', () => {
  beforeEach(() => {
    store.settings = old();
    store.deviceRole = null;
  });
  afterEach(() => {
    store.deviceRole = null;
    vi.restoreAllMocks();
  });

  it('“Let them use connected services” saves both changes in one update, then goes away', async () => {
    const send = vi.spyOn(store, 'send').mockReturnValue(true);
    render(LeanNotice);
    expect(screen.getByRole('region', NOTICE).textContent).toMatch('In the teams “Claude” and “Codex”, the helpers');
    await fireEvent.click(screen.getByRole('button', { name: 'Let them use connected services' }));
    expect(send).toHaveBeenCalledTimes(1);
    const patch = (send.mock.calls[0]![0] as { settings: Partial<Settings> }).settings;
    expect(patch.leanNoticeDone).toBe(true);
    expect(patch.profiles!.map((p) => p.tiers[1]!.lean)).toEqual([false, false, false]);
    expect(screen.queryByRole('region', NOTICE)).toBeNull();
  });

  it('“Keep as it is” only records the answer', async () => {
    const send = vi.spyOn(store, 'send').mockReturnValue(true);
    render(LeanNotice);
    await fireEvent.click(screen.getByRole('button', { name: 'Keep as it is' }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toEqual({ t: 'settings', settings: { leanNoticeDone: true } });
    expect(store.settings!.profiles.map((p) => p.tiers[1]!.lean)).toEqual([true, true, false]);
    expect(screen.queryByRole('region', NOTICE)).toBeNull();
  });

  it('is not shown to a device that may not change settings, nor once answered', () => {
    store.deviceRole = 'approve';
    const { unmount } = render(LeanNotice);
    expect(screen.queryByRole('region', NOTICE)).toBeNull();
    unmount();
    store.deviceRole = null;
    store.settings = { ...old(), leanNoticeDone: true };
    render(LeanNotice);
    expect(screen.queryByRole('region', NOTICE)).toBeNull();
  });
});
