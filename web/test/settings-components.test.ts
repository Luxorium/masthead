import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BackendsSection from '../src/lib/settings/BackendsSection.svelte';
import ProfileChip from '../src/lib/settings/ProfileChip.svelte';
import ProfilesSection from '../src/lib/settings/ProfilesSection.svelte';
import SettingsView from '../src/lib/SettingsView.svelte';
import { store } from '../src/lib/store.svelte.ts';
import { ui } from '../src/lib/ui.svelte.ts';
import { backends, claude, codex, mixedTeam, settings } from './settings-fixtures.ts';

beforeEach(() => {
  store.settings = settings();
  store.backends = backends() as unknown as Record<string, unknown>[];
});
afterEach(() => vi.restoreAllMocks());

describe('BackendsSection', () => {
  it('shows each program with one plain next step and its note', async () => {
    store.backends = [
      ...backends().slice(0, 1),
      { id: 'codex', label: 'Codex', available: false, path: null, version: null, signedIn: null, models: [] },
      { id: 'other', label: 'Other', available: false, path: '/x', version: '1.0.0', signedIn: false, models: [] },
      { id: 'new', label: 'Newer', available: true, path: '/y', version: '0.180.0', signedIn: true, warning: 'Codex 0.180.0 has not been tested with Masthead.', models: [] },
    ] as unknown as Record<string, unknown>[];
    render(BackendsSection);
    expect(screen.getByText('Install Codex, then press “Check again”.')).toBeTruthy();
    expect(screen.getByText('Sign in to Other in a terminal, then press “Check again”.')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toMatch(/has not been tested/);
    const request = vi.spyOn(store, 'request').mockReturnValue(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(request).toHaveBeenCalledWith({ t: 'check_backends' });
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
  });
});

describe('ProfilesSection', () => {
  // Changing a team's levels is in Advanced; Simple shows the teams and the choice for new chats.
  beforeEach(() => ui.setAdvanced(true));
  afterEach(() => ui.setAdvanced(false));

  it('in Simple shows the teams without the editor buttons, and says where they are', () => {
    ui.setAdvanced(false);
    render(ProfilesSection);
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
    expect(screen.getByText(/turn on “Show team controls” above/)).toBeTruthy();
  });

  it('shows the Codex team as a proposal; using it sets the team for new chats', async () => {
    const update = vi.spyOn(store, 'updateSettings');
    render(ProfilesSection);
    const proposal = screen.getByRole('region', { name: 'A team for Codex is ready' });
    expect(within(proposal).getByText('Main assistant: GPT-6.2-Astra')).toBeTruthy();
    await fireEvent.click(within(proposal).getByRole('button', { name: 'Use it for new chats' }));
    expect(update).toHaveBeenCalled();
    expect(store.settings!.defaultProfile).toBe('codex');
    expect(screen.queryByRole('region', { name: 'A team for Codex is ready' })).toBeNull();
  });

  it('edits a team with the program’s real models, refuses a bad team in plain words, then saves', async () => {
    const update = vi.spyOn(store, 'updateSettings');
    render(ProfilesSection);
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Claude' }));
    const model = screen.getAllByLabelText('Model')[1] as HTMLSelectElement;
    expect([...model.options].map((o) => o.textContent)).toEqual(['Fable 5.2', 'Opus 5.5', 'Haiku 5.5']);
    await fireEvent.change(model, { target: { value: 'claude-haiku-5-5' } });
    const thinking = screen.getAllByLabelText('Longest thinking time')[1] as HTMLSelectElement;
    expect([...thinking.options].map((o) => o.textContent)).toEqual(['Short', 'Medium', 'Long']);
    await fireEvent.input(screen.getByLabelText('Team name'), { target: { value: '' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert').textContent).toMatch('Give the team a name.');
    expect(update).not.toHaveBeenCalled();
    await fireEvent.input(screen.getByLabelText('Team name'), { target: { value: 'My Claude' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add a helper level' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(update).toHaveBeenCalledTimes(1);
    const saved = store.settings!.profiles.find((p) => p.id === 'claude')!;
    expect(saved.label).toBe('My Claude');
    expect(saved.tiers[1]!.model).toBe('claude-haiku-5-5');
    expect(saved.tiers[1]!.label).toBe('Haiku 5.5');
    expect(saved.tiers[1]!.effort).toBe('high');
    expect(saved.tiers).toHaveLength(3);
  });

  it('copies; removing asks the server, and a team chats use is removed only after a second yes', async () => {
    window.confirm = vi.fn(() => true);
    const request = vi.spyOn(store, 'request').mockReturnValue(true);
    render(ProfilesSection);
    await fireEvent.click(screen.getAllByRole('button', { name: 'Make a copy' })[0]!);
    const copy = store.settings!.profiles.find((p) => p.label === 'Claude (copy)')!;
    expect(copy).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove team' }));
    expect(request).toHaveBeenLastCalledWith({ t: 'delete_profile', id: copy.id });
    // The server says 3 chats use it; the person confirms again and it is sent with force.
    (store as unknown as { listeners: Map<string, Set<(m: Record<string, unknown>) => void>> }).listeners.get('error')!.forEach((fn) => fn({ t: 'error', code: 'refused', message: 'in use', inUse: { id: copy.id, chats: 3 } }));
    expect((window.confirm as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]).toMatch(/^3 chats use the team “Claude \(copy\)”/);
    expect(request).toHaveBeenLastCalledWith({ t: 'delete_profile', id: copy.id, force: true });
    // Asked again and the person says no: the team stays and the page says why in its own words.
    (window.confirm as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const sent = request.mock.calls.length;
    (store as unknown as { listeners: Map<string, Set<(m: Record<string, unknown>) => void>> }).listeners.get('error')!.forEach((fn) => fn({ t: 'error', code: 'refused', message: 'in use', inUse: { id: copy.id, chats: 1 } }));
    expect(request.mock.calls.length).toBe(sent);
    expect(store.error).toBe('Kept “Claude (copy)”: 1 chat uses it.');
    await fireEvent.click(screen.getAllByRole('button', { name: 'Reset to the built-in team' })[0]!);
    expect(request).toHaveBeenLastCalledWith({ t: 'reset_profile', id: 'claude' });
  });

  it('a level whose program name is invalid shows why', () => {
    const p = claude();
    p.tiers[1]!.unusable = 'Unknown agent program “x y”.';
    store.settings = settings([p, codex()]);
    render(ProfilesSection);
    expect(screen.getByText(/Unknown agent program “x y”\./)).toBeTruthy();
  });

  it('a team whose program is not ready says so and cannot be the team for new chats', () => {
    store.backends = backends(false) as unknown as Record<string, unknown>[];
    render(ProfilesSection);
    expect(screen.getByText('Needs Codex, which is not ready on this computer.')).toBeTruthy();
    const pick = screen.getByLabelText('Team for new chats') as HTMLSelectElement;
    expect([...pick.options].find((o) => o.value === 'codex')!.disabled).toBe(true);
    expect(screen.queryByRole('region', { name: 'A team for Codex is ready' })).toBeNull();
  });
});

describe('TeamEditor: which program each level runs on', () => {
  beforeEach(() => ui.setAdvanced(true));
  afterEach(() => ui.setAdvanced(false));
  const PER_LEVEL = 'Choose a program for each level';
  const programs = () => screen.getAllByLabelText('Runs on') as HTMLSelectElement[];
  const editor = () => screen.getByRole('form');

  it('uses plain labels, and the thinking label follows automatic thinking', async () => {
    store.backends = backends(false) as unknown as Record<string, unknown>[];
    render(ProfilesSection);
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Claude' }));
    const form = within(editor());
    expect(form.getAllByLabelText('Runs on')).toHaveLength(1);
    expect(form.getAllByLabelText('Longest thinking time')).toHaveLength(2);
    expect(form.getAllByLabelText('Name')).toHaveLength(2);
    expect(form.getAllByLabelText('How many can work at once')).toHaveLength(1);
    expect(form.getAllByLabelText('Leave out connected services')).toHaveLength(2);
    expect(form.getAllByText('Agents on this level cannot use the services and tools you connected (such as a mail account), so they start faster and use less.')).toHaveLength(2);
    expect(form.getByText('There is always one main assistant.')).toBeTruthy();
    expect(form.queryByText(/Agent program|Thinking time up to|Helpers at a time|Name shown|Keep light/)).toBeNull();
    // Only one program is ready and the team uses one: no per-level choice.
    expect(form.queryByLabelText(PER_LEVEL)).toBeNull();
    await fireEvent.click(form.getByRole('button', { name: 'Cancel' }));
    store.settings = { ...settings(), autoEffort: false };
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Claude' }));
    expect(within(editor()).getAllByLabelText('Thinking time')).toHaveLength(2);
  });

  it('offers a program per level when two are ready; ticked, each level has its own picker', async () => {
    const update = vi.spyOn(store, 'updateSettings');
    render(ProfilesSection);
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Claude' }));
    const each = screen.getByLabelText(PER_LEVEL) as HTMLInputElement;
    expect(each.checked).toBe(false);
    expect(programs()).toHaveLength(1);
    await fireEvent.click(each);
    expect(programs()).toHaveLength(2);
    // The main assistant's picker now changes only its own level, and the other way round.
    await fireEvent.change(programs()[1]!, { target: { value: 'codex' } });
    expect(programs().map((x) => x.value)).toEqual(['claude-code', 'codex']);
    expect((screen.getAllByLabelText('Model')[1] as HTMLSelectElement).value).toBe('gpt-6-luna');
    expect(screen.queryByText(/Chats already started/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(update).toHaveBeenCalledTimes(1);
    expect(store.settings!.profiles.find((p) => p.id === 'claude')!.tiers.map((t) => t.backend)).toEqual(['claude-code', 'codex']);
    // The team list now says which program each level uses.
    expect(screen.getByText('Main assistant: Fable 5.2 (Claude Code)')).toBeTruthy();
    expect(screen.getByText('Level 2 helper: GPT-6-Luna (Codex)')).toBeTruthy();
  });

  it('starts ticked for a team that mixes; unticking moves every level to the main assistant’s program', async () => {
    store.settings = settings([claude(), codex(), mixedTeam()]);
    render(ProfilesSection);
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Mixed' }));
    const each = screen.getByLabelText(PER_LEVEL) as HTMLInputElement;
    expect(each.checked).toBe(true);
    expect(programs().map((x) => x.value)).toEqual(['claude-code', 'codex']);
    await fireEvent.click(each);
    expect(programs()).toHaveLength(1);
    expect(screen.getAllByLabelText('Model').map((x) => (x as HTMLSelectElement).value)).toEqual(['claude-fable-5-2', 'claude-opus-5-5']);
    // Cancel undoes it.
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(store.settings!.profiles.find((p) => p.id === 'mixed')!.tiers[1]!.backend).toBe('codex');
  });

  it('with one program ready, unticking keeps the checkbox (and its focus) so it can be ticked again', async () => {
    store.backends = backends(false) as unknown as Record<string, unknown>[];
    store.settings = settings([claude(), codex(), mixedTeam()]);
    render(ProfilesSection);
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Mixed' }));
    const each = screen.getByLabelText(PER_LEVEL) as HTMLInputElement;
    each.focus();
    await fireEvent.click(each);
    // The team no longer mixes, but the checkbox stays where it was, with focus.
    expect(programs()).toHaveLength(1);
    expect(screen.getByLabelText(PER_LEVEL)).toBe(each);
    expect(each.checked).toBe(false);
    expect(document.activeElement).toBe(each);
    await fireEvent.click(each);
    expect(each.checked).toBe(true);
    expect(programs()).toHaveLength(2);
  });

  it('a mixed team keeps the choice when its helper program is not ready, and notes that level', async () => {
    store.backends = backends(false) as unknown as Record<string, unknown>[];
    store.settings = settings([claude(), codex(), mixedTeam()]);
    const update = vi.spyOn(store, 'updateSettings');
    render(ProfilesSection);
    // The team list: still usable, one line for the level.
    expect(screen.getByText('Level 2 needs Codex, which is not ready on this computer; the rest of the team works.')).toBeTruthy();
    const pick = screen.getByLabelText('Team for new chats') as HTMLSelectElement;
    expect([...pick.options].find((o) => o.value === 'mixed')!.disabled).toBe(false);
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Mixed' }));
    expect((screen.getByLabelText(PER_LEVEL) as HTMLInputElement).checked).toBe(true);
    const note = within(editor()).getByRole('note');
    expect(note.textContent).toBe('Codex is not ready on this computer, so helpers on this level cannot start. The rest of the team works.');
    expect(note.closest('li')!.querySelector('.title')!.textContent).toBe('Level 2 helper: GPT-6-Luna');
    // A helper level on a program that is not ready can be saved.
    await fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('moving the main assistant moves the whole team and says what happens to chats already started', async () => {
    render(ProfilesSection);
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Claude' }));
    await fireEvent.change(programs()[0]!, { target: { value: 'codex' } });
    expect(screen.getAllByLabelText('Model').map((x) => (x as HTMLSelectElement).value)).toEqual(['gpt-6.2-astra', 'gpt-6-luna']);
    expect(screen.getByText('Chats already started keep the program they run on; new chats use the new one.')).toBeTruthy();
    // The picker is described by the hint, so a screen reader hears it with the picker.
    const hint = document.getElementById(programs()[0]!.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe('Chats already started keep the program they run on; new chats use the new one.');
    await fireEvent.change(programs()[0]!, { target: { value: 'claude-code' } });
    expect(screen.queryByText(/Chats already started/)).toBeNull();
    expect(programs()[0]!.hasAttribute('aria-describedby')).toBe(false);
  });

  it('a team on one program lists its levels without program names', () => {
    render(ProfilesSection);
    expect(screen.getByText('Level 2 helper: Opus 5.5')).toBeTruthy();
    expect(screen.queryByText(/\((Claude Code|Codex)\)$/)).toBeNull();
  });
});

describe('ProfileChip', () => {
  it('opens a menu of usable teams, picks one, and closes with Esc returning focus', async () => {
    const onchange = vi.fn();
    render(ProfileChip, { value: 'claude', onchange });
    const chip = screen.getByRole('button', { name: 'Uses Claude' });
    await fireEvent.click(chip);
    const menu = screen.getByRole('menu', { name: 'Choose which AI works on this chat' });
    expect(within(menu).getAllByRole('menuitemradio').map((i) => i.textContent?.trim())).toEqual(['Claude', 'Codex']);
    await fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(chip);
    await fireEvent.click(chip);
    await fireEvent.click(screen.getByRole('menuitemradio', { name: 'Codex' }));
    expect(onchange).toHaveBeenCalledWith('codex');
  });

  it('when the asked-for team cannot start, picks the one it shows', () => {
    store.backends = backends(false) as unknown as Record<string, unknown>[];
    const onchange = vi.fn();
    render(ProfileChip, { value: 'codex', onchange });
    expect(screen.getByRole('button', { name: 'Uses Claude' })).toBeTruthy();
    expect(onchange).toHaveBeenCalledWith('claude');
  });

  it('lists only teams that can start', async () => {
    store.backends = backends(false) as unknown as Record<string, unknown>[];
    render(ProfileChip, { value: 'claude', onchange: () => {} });
    await fireEvent.click(screen.getByRole('button', { name: 'Uses Claude' }));
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1);
  });
});

describe('When to ask you', () => {
  const inherit = () => [...(screen.getByLabelText('When to ask you') as HTMLSelectElement).options].find((o) => o.value === 'inherit')!.textContent;

  it('names the programs the teams run on', async () => {
    store.settings = settings([codex()], 'codex');
    const view = render(SettingsView);
    expect(inherit()).toBe('As set in Codex');
    view.unmount();
    store.settings = settings([claude(), mixedTeam()]);
    render(SettingsView);
    expect(inherit()).toBe('As set in each program');
  });

  it('says Claude Code for Claude teams, as before', () => {
    store.settings = settings([claude()]);
    render(SettingsView);
    expect(inherit()).toBe('As set in Claude Code');
  });
});
