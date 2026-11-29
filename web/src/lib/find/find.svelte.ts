// Page state for chat search, the shortcut list and exporting (web/src/lib/find). Nothing here is the
// server's business; the single-key switch is kept per device, like the theme.

import { tick } from 'svelte';
import { displayName } from '../../../../shared/protocol.ts';
import { store } from '../store.svelte.ts';
import { T } from '../text.ts';
import { ui } from '../ui.svelte.ts';
import { chatMarkdown, safeFileName } from './exportChat.ts';
import { filterChats, stepChat, type ChatFilter } from './filter.ts';

const SINGLE_KEYS = 'masthead.singleKeys';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Find {
  /** What is typed in the chat list's search box. */
  query = $state('');
  /** "Needs you", "Working", or neither. */
  filter = $state<ChatFilter>('all');
  /** The keyboard shortcut list is open. */
  shortcutsOpen = $state(false);
  /** Single-key shortcuts (? / j k m); a person may turn them off (WCAG 2.1.4). On by default. */
  singleKeys = $state(read(SINGLE_KEYS) !== '0');
  /** A polite announcement for screen readers ("Copied", "Opened …"). */
  announce = $state('');
  /** An export is gathering the older messages. */
  exporting = $state(false);

  /** Answers waiting per chat, the same counts the list's badges show. */
  waiting = (id: string) => store.waitingIn(id);
  /** The chats the list shows: those matching the search and the filter, in the list's order. */
  shown = $derived(filterChats(store.conversations, this.query, this.filter, this.waiting));
  /** A search or a filter is on. */
  active = $derived(this.query.trim() !== '' || this.filter !== 'all');
  /** Answers waiting across every chat: the tab title's count. */
  waitingTotal = $derived(store.conversations.reduce((n, c) => n + store.waitingIn(c.id), 0));
  needsCount = $derived(store.conversations.filter((c) => store.waitingIn(c.id) > 0).length);
  workingCount = $derived(store.conversations.filter((c) => c.busy).length);

  private announceTimer: ReturnType<typeof setTimeout> | null = null;

  /** Says something to screen readers; the same words twice are still read twice. */
  say(words: string): void {
    this.announce = '';
    if (this.announceTimer) clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => (this.announce = words), 60);
  }

  setFilter(f: ChatFilter): void {
    this.filter = this.filter === f ? 'all' : f;
  }

  clear(): void {
    this.query = '';
    this.filter = 'all';
  }

  setSingleKeys(on: boolean): void {
    this.singleKeys = on;
    try {
      localStorage.setItem(SINGLE_KEYS, on ? '1' : '0');
    } catch {
      // Private mode: the choice lasts for this page load.
    }
  }

  /** Opens the chat list (if hidden) and puts the cursor in its search box. */
  async focusSearch(): Promise<void> {
    if (!ui.sidebarOpen) ui.sidebarOpen = true;
    await tick();
    const box = document.getElementById('chat-search') as HTMLInputElement | null;
    box?.focus();
    box?.select();
  }

  /** The next or previous chat in the list as shown (the search applies while the list is open). */
  async step(dir: 1 | -1): Promise<void> {
    const list = ui.sidebarOpen && this.active ? this.shown : store.conversations;
    const id = stepChat(
      list.map((c) => c.id),
      store.convId,
      dir,
    );
    if (!id) return;
    store.open(id);
    const title = store.conversations.find((c) => c.id === id)?.title ?? '';
    this.say(T.find.opened(title));
    // The message box takes focus when a chat opens; keep it on the list (or the chat) instead, so the
    // next j or k press moves on rather than typing a letter.
    await tick();
    await sleep(0);
    const row = document.querySelector<HTMLElement>('aside.left .row.active .open');
    if (row && row.offsetParent !== null) row.focus();
    else focusChat();
  }

  /** Puts the cursor in the message box, closing a drawer that covers it. */
  async focusMessage(): Promise<void> {
    if (ui.narrow && ui.sidebarOpen) ui.sidebarOpen = false;
    if (!ui.wide && ui.teamOpen) ui.toggleTeam(false);
    await tick();
    document.getElementById('message')?.focus();
  }

  /** ↑ in an empty message box: the last message the person sent here, back in the box to edit. */
  recall(): boolean {
    const last = [...store.viewItems].reverse().find((i) => i.kind === 'user' && i.text.trim());
    if (!last || last.kind !== 'user') return false;
    const draft = store.composerFor(store.composerKey);
    if (draft.text !== '') return false;
    draft.text = last.text;
    void tick().then(() => {
      const box = document.getElementById('message') as HTMLTextAreaElement | null;
      if (!box) return;
      box.setSelectionRange(box.value.length, box.value.length);
      box.scrollTop = box.scrollHeight;
    });
    return true;
  }

  /** Downloads the chat on screen (the main chat, or the helper's chat being viewed) as Markdown. */
  async exportChat(): Promise<void> {
    const conv = store.conv;
    const agent = store.viewAgent;
    if (!conv || !agent || this.exporting) return;
    this.exporting = true;
    try {
      const whole = await loadAll(agent.id);
      // Another chat was opened meanwhile: its messages are gone from the page, so there is nothing to save.
      if (store.conv?.id !== conv.id || store.viewAgent?.id !== agent.id) return;
      const helper = agent.parentId ? { title: agent.title } : null;
      const md = chatMarkdown({
        title: conv.title,
        cwd: conv.cwd,
        createdAt: conv.createdAt,
        exportedAt: Date.now(),
        agentName: agent.name,
        helper,
        items: store.items[agent.id] ?? [],
        incomplete: !whole,
      });
      const file = safeFileName(conv.title, helper ? displayName(agent.name) : undefined);
      download(md, file);
      this.say(T.find.exported(file));
    } finally {
      this.exporting = false;
    }
  }
}

/** Moves focus into the chat itself (its scrolling area), out of the message box. */
export function focusChat(): boolean {
  const area = document.querySelector<HTMLElement>('main .scroll');
  if (!area) return false;
  if (!area.hasAttribute('tabindex')) area.tabIndex = -1;
  area.focus({ preventScroll: true });
  return true;
}

/**
 * Loads every older page of an agent's chat (protocol 2 sends the newest page first). False when it
 * could not finish: the connection dropped, another chat was opened, or it took over 20 seconds.
 */
async function loadAll(agentId: string, timeoutMs = 20_000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (store.viewAgent?.id !== agentId) return false;
    const items = store.items[agentId];
    const page = store.pages[agentId];
    if (items && (!page || !page.more)) return true;
    if (Date.now() > until || !store.connected) return false;
    if (items && page && !page.loading) store.loadEarlier(agentId);
    await sleep(40);
  }
}

function download(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const find = new Find();
