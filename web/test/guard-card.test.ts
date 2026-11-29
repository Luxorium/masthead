// The message guard on the page (0.3.0): the card when messages between agents are held back, its
// Allow more for devices that may act, and the four Advanced settings that came with it.
import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMeta, MessageGuardState, Settings } from '../../shared/protocol.ts';
import SettingsView from '../src/lib/SettingsView.svelte';
import GuardCard from '../src/lib/transcript/GuardCard.svelte';
import { store } from '../src/lib/store.svelte.ts';
import { T } from '../src/lib/text.ts';
import { ui } from '../src/lib/ui.svelte.ts';
import { settings } from './settings-fixtures.ts';

function chat(guard?: MessageGuardState) {
  store.conversations = [{ id: 'c', title: 'My chat', cwd: '/tmp', createdAt: 0, updatedAt: 0, leadId: 'alpha', ...(guard ? { messageGuard: guard } : {}) } as ConversationMeta];
  store.convId = 'c';
}

const at = new Date(2026, 10, 28, 14, 5).getTime();

afterEach(() => {
  vi.restoreAllMocks();
  store.deviceRole = null;
  store.conversations = [];
  store.convId = null;
});

describe('the held-back messages card', () => {
  it('is not there while nothing is held back', () => {
    chat();
    const { container } = render(GuardCard);
    expect(container.querySelector('.card')).toBeNull();
    chat({ loopFactor: 2 });
    render(GuardCard);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('says in plain words which agents looped and how many were held back; Allow more asks the server', async () => {
    chat({ loops: [{ a: 'bravo', b: 'charlie', at, last: at, held: 3, limit: 100 }] });
    const request = vi.spyOn(store, 'request').mockReturnValue(true);
    render(GuardCard);
    const card = screen.getByRole('alertdialog', { name: T.guard.title });
    expect(card.textContent).toContain('Bravo and Charlie sent each other 101 messages in 10 minutes, which looks like a loop, so Masthead stopped passing them on.');
    expect(card.textContent).toMatch(/3 messages held back, the last at /);
    await fireEvent.click(screen.getByRole('button', { name: 'Allow more' }));
    expect(request).toHaveBeenCalledWith({ t: 'allow_messages', convId: 'c' });
  });

  it('says when the whole chat sent too many in a minute, and lists more looping pairs', () => {
    chat({ rate: { at, last: at, held: 1, limit: 200 }, more: { pairs: 2, held: 5 } });
    render(GuardCard);
    const card = screen.getByRole('alertdialog');
    expect(card.textContent).toContain('Agents in this chat sent more than 200 messages in a minute, so Masthead is holding some back.');
    expect(card.textContent).toContain('1 message held back');
    expect(card.textContent).toContain('2 more pairs stopped for the same reason (5 held back).');
  });

  it('on an approve device offers Allow more; on a read-only one says why it cannot', () => {
    chat({ rate: { at, last: at, held: 1, limit: 200 } });
    store.deviceRole = 'approve';
    const first = render(GuardCard);
    expect(screen.getByRole('button', { name: 'Allow more' })).toBeTruthy();
    first.unmount();
    store.deviceRole = 'read';
    render(GuardCard);
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow more' })).toBeNull();
    expect(screen.getByRole('note').textContent).toBe(T.device.cannotAllow);
  });
});

describe('the Advanced settings for messages, background commands and waiting', () => {
  let sent: Array<{ t: string; settings?: Record<string, unknown> }> = [];
  const full = (over: Partial<Settings> = {}) =>
    ({ ...settings(), messageRateLimit: 200, messageLoopLimit: 100, backgroundWaitMinutes: 0, parkWhileWaiting: true, ...over }) as Settings;

  beforeEach(() => {
    sent = [];
    vi.spyOn(store, 'send').mockImplementation((m) => (sent.push(m as (typeof sent)[number]), true));
    ui.setAdvanced(true);
  });
  afterEach(() => {
    ui.setAdvanced(false);
    store.settings = null;
  });

  it('are in Advanced only', () => {
    store.settings = full();
    ui.setAdvanced(false);
    render(SettingsView);
    expect(screen.queryByLabelText(T.settings.messageRate)).toBeNull();
    expect(screen.queryByLabelText(T.settings.parkWhileWaiting, { exact: false })).toBeNull();
  });

  it('change each setting with one control, in plain words', async () => {
    store.settings = full();
    render(SettingsView);
    const rate = screen.getByLabelText(T.settings.messageRate) as HTMLSelectElement;
    const loop = screen.getByLabelText(T.settings.messageLoop) as HTMLSelectElement;
    const wait = screen.getByLabelText(T.settings.backgroundWait, { exact: false }) as HTMLSelectElement;
    expect(rate.value).toBe('200');
    expect(loop.value).toBe('100');
    expect(wait.value).toBe('0');
    expect([...wait.options].map((o) => o.text)).toEqual(['No limit', '10 minutes', '30 minutes', '1 hour', '2 hours']);
    expect(rate.options[0]!.text).toBe('No limit');
    await fireEvent.change(rate, { target: { value: '500' } });
    await fireEvent.change(loop, { target: { value: '0' } });
    await fireEvent.change(wait, { target: { value: '30' } });
    await fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(T.settings.parkWhileWaiting) }));
    expect(sent.map((m) => m.settings)).toEqual([{ messageRateLimit: 500 }, { messageLoopLimit: 0 }, { backgroundWaitMinutes: 30 }, { parkWhileWaiting: false }]);
  });

  it('keep a value set in the file that is not one of the choices', () => {
    store.settings = full({ messageRateLimit: 333 });
    render(SettingsView);
    expect((screen.getByLabelText(T.settings.messageRate) as HTMLSelectElement).value).toBe('333');
  });

  it('are left out by a server that does not have them, and read only on a device that may not change settings', () => {
    store.settings = settings();
    const first = render(SettingsView);
    expect(screen.queryByLabelText(T.settings.messageRate)).toBeNull();
    expect(screen.queryByLabelText(T.settings.backgroundWait, { exact: false })).toBeNull();
    first.unmount();
    store.settings = full();
    store.deviceRole = 'approve';
    render(SettingsView);
    expect(screen.getByLabelText(T.settings.messageLoop).closest('fieldset')!.disabled).toBe(true);
  });
});
