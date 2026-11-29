import { fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '../../shared/protocol.ts';
import LeanNotice from '../src/lib/LeanNotice.svelte';
import { answerLeanNotice, leanNoticeTeams } from '../src/lib/settings/lean.ts';
import ProfilesSection from '../src/lib/settings/ProfilesSection.svelte';
import { store } from '../src/lib/store.svelte.ts';
import { leanNoticeBody } from '../src/lib/text.ts';
import { ui } from '../src/lib/ui.svelte.ts';
import { backends, claude, codex, mixedTeam, settings } from './settings-fixtures.ts';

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

  it('“let them” clears the second level of the teams named only; “keep” changes nothing else', () => {
    const allow = old();
    answerLeanNotice(allow, ['claude', 'codex']);
    expect(allow.leanNoticeDone).toBe(true);
    expect(allow.profiles.map((p) => p.tiers.map((t) => t.lean))).toEqual([[false, false], [false, false], [false, false]]);
    // A team that became lean after the notice was shown is not in it, so it is left alone.
    const since = old();
    since.profiles[2]!.tiers[1]!.lean = true;
    answerLeanNotice(since, ['claude']);
    expect(since.profiles.map((p) => p.tiers[1]!.lean)).toEqual([false, true, true]);
    const keep = old();
    answerLeanNotice(keep, []);
    expect(keep).toEqual({ ...old(), leanNoticeDone: true });
  });

  it('names the teams in plain words', () => {
    expect(leanNoticeBody(['Claude'])).toBe('In the team “Claude”, the first level of helpers cannot use your connected services, such as a mail account. Since version 0.2.1 new teams let them.');
    expect(leanNoticeBody(['A', 'B', 'C'])).toMatch(/^In the teams “A”, “B” and “C”, the first level of helpers/);
  });
});

describe('LeanNotice', () => {
  beforeEach(() => {
    store.settings = old();
    store.deviceRole = null;
  });
  afterEach(() => {
    store.deviceRole = null;
    ui.setAdvanced(false);
    vi.restoreAllMocks();
  });

  it('after an answer, says what happened and moves focus to the message box', async () => {
    vi.spyOn(store, 'send').mockReturnValue(true);
    const box = document.body.appendChild(Object.assign(document.createElement('textarea'), { id: 'message' }));
    try {
      render(LeanNotice);
      const keep = screen.getByRole('button', { name: 'Keep as it is' });
      keep.focus();
      await fireEvent.click(keep);
      await tick();
      expect(document.activeElement).toBe(box);
      expect(screen.getByRole('status').textContent).toBe('Kept as it is.');
    } finally {
      box.remove();
    }
  });

  it('waits while a team editor is open, whose Save would undo the answer; answered first, Save keeps it', async () => {
    store.backends = backends() as unknown as Record<string, unknown>[];
    ui.setAdvanced(true);
    const send = vi.spyOn(store, 'send').mockReturnValue(true);
    render(LeanNotice);
    render(ProfilesSection);
    expect(screen.getByRole('region', NOTICE)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Claude' }));
    expect(screen.queryByRole('region', NOTICE)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // Closed again: the notice is back, the answer is taken, and an editor opened now starts from it.
    await fireEvent.click(screen.getByRole('button', { name: 'Let them use connected services' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Claude' }));
    await fireEvent.input(screen.getByLabelText('Team name'), { target: { value: 'Mine' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(send).toHaveBeenCalledTimes(2);
    const saved = (send.mock.calls[1]![0] as { settings: Partial<Settings> }).settings.profiles!.find((p) => p.id === 'claude')!;
    expect([saved.label, saved.tiers[1]!.lean]).toEqual(['Mine', false]);
    expect(store.settings!.leanNoticeDone).toBe(true);
  });

  it('“Let them use connected services” saves both changes in one update, then goes away', async () => {
    const send = vi.spyOn(store, 'send').mockReturnValue(true);
    render(LeanNotice);
    expect(screen.getByRole('region', NOTICE).textContent).toMatch('In the teams “Claude” and “Codex”, the first level of helpers');
    await fireEvent.click(screen.getByRole('button', { name: 'Let them use connected services' }));
    expect(send).toHaveBeenCalledTimes(1);
    const patch = (send.mock.calls[0]![0] as { settings: Partial<Settings> }).settings;
    expect(patch.leanNoticeDone).toBe(true);
    expect(patch.profiles!.map((p) => p.tiers[1]!.lean)).toEqual([false, false, false]);
    expect(screen.queryByRole('region', NOTICE)).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Those helpers can now use connected services.');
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
