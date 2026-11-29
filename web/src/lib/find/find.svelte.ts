// Page state for chat search, the shortcut list and exporting (web/src/lib/find). Nothing here is the
// server's business; the single-key switch is kept per device, like the theme.

import { flushSync, tick } from 'svelte';
import { displayName } from '../../../../shared/protocol.ts';
import { store } from '../store.svelte.ts';
import { T } from '../text.ts';
import { ui } from '../ui.svelte.ts';
import { progress } from '../progress.svelte.ts';
import { chatMarkdown, safeFileName } from './exportChat.ts';
import { filterChats, stepChat, type ChatFilter } from './filter.ts';

/** One chat found by the text of its messages (server/app/search.ts). */
export interface TextHit {
  convId: string;
  agentId: string;
  itemId: string;
  snippet: string;
}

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

  // ---- search in the messages' text (the server reads the saved chats; protocol 2 only) ----
  /** What the server found for `hitsQuery`. */
  hits = $state<TextHit[]>([]);
  /** The search the hits are for; hits for an older search are not shown. */
  hitsQuery = $state('');
  /** A cap stopped the server's search early: there may be more. */
  partial = $state(false);
  /** A text search is waiting to be sent or answered. */
  searching = $state(false);
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private searchRef = 0;
  /** The search sent with the latest ref. */
  private askedFor = '';

  /** Chats found only by their messages (not already listed by title), with the filter applied. */
  textHits = $derived.by(() => {
    const q = this.query.trim();
    if (q.length < 2 || this.hitsQuery !== q) return [];
    const listed = new Set(this.shown.map((c) => c.id));
    const byId = new Map(store.conversations.map((c) => [c.id, c]));
    return this.hits.flatMap((hit) => {
      const conv = byId.get(hit.convId);
      if (!conv || listed.has(conv.id)) return [];
      if (this.filter === 'needs' && !(this.waiting(conv.id) > 0)) return [];
      if (this.filter === 'working' && !conv.busy) return [];
      return [{ conv, hit }];
    });
  });

  /** Asks the server to search the messages, a moment after the person stops typing. */
  queueTextSearch(query: string): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    // Invalidate an in-flight response as soon as the query changes, not after the debounce.
    const ref = `find-${++this.searchRef}`;
    const q = query.trim();
    if (q.length < 2 || !store.v2 || !store.connected) {
      this.searching = false;
      return;
    }
    this.searching = true;
    this.searchTimer = setTimeout(() => {
      this.askedFor = q;
      if (!store.connected || !store.request({ t: 'search', query: q, ref })) this.searching = false;
    }, 250);
  }

  /** The server's answer; only the latest search counts. */
  textResults(msg: Record<string, unknown>): void {
    if (msg.ref !== `find-${this.searchRef}` || this.query.trim() !== this.askedFor) return;
    this.hits = Array.isArray(msg.hits) ? (msg.hits as TextHit[]) : [];
    this.partial = msg.partial === true;
    this.hitsQuery = this.askedFor;
    this.searching = false;
  }

  /** Opens a chat found by its text (the helper's chat if the match is there) and shows the message. */
  async openHit(hit: TextHit): Promise<void> {
    const conv = store.conversations.find((c) => c.id === hit.convId);
    if (!conv) return;
    store.open(conv.id, hit.agentId === conv.leadId ? null : hit.agentId);
    // When the message is on the first page loaded, scroll to it and highlight it (Transcript does it).
    for (let i = 0; i < 60; i++) {
      await sleep(50);
      if (store.convId !== conv.id || (store.viewAgentId ?? conv.leadId) !== hit.agentId) return;
      const items = store.items[hit.agentId];
      if (!items) continue;
      if (items.some((it) => it.id === hit.itemId)) progress.showItem(hit.itemId);
      else store.fail('The matching message is older than the messages shown. Use Show earlier to find it.');
      return;
    }
    if (store.convId === conv.id && (store.viewAgentId ?? conv.leadId) === hit.agentId) store.fail('Could not load the matching message. Try opening the chat again.');
  }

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
  focusSearch(): void {
    if (!ui.sidebarOpen) {
      ui.sidebarOpen = true;
      flushSync();
    }
    const box = document.getElementById('chat-search') as HTMLInputElement | null;
    box?.focus();
    box?.select();
  }

  /** The next or previous chat in the list as shown (the search applies while the list is open). */
  step(dir: 1 | -1): void {
    const list = ui.sidebarOpen && this.active ? this.shown : store.conversations;
    const id = stepChat(
      list.map((c) => c.id),
      store.convId,
      dir,
    );
    if (!id) return;
    store.open(id);
    // The message box takes focus when a chat opens. Draw the chat now (flushSync) and put focus back on
    // the list (or the chat) within this same key press, so the next j, k or ? is never typed in the box.
    flushSync();
    const row = document.querySelector<HTMLElement>('aside.left .row.active .open');
    if (row && row.offsetParent !== null) row.focus();
    else focusChat();
    this.say(T.find.opened(store.conversations.find((c) => c.id === id)?.title ?? ''));
  }

  /** Puts the cursor in the message box, closing a drawer that covers it. */
  focusMessage(): void {
    let changed = false;
    if (ui.narrow && ui.sidebarOpen) {
      ui.sidebarOpen = false;
      changed = true;
    }
    if (!ui.wide && ui.teamOpen) {
      ui.toggleTeam(false);
      changed = true;
    }
    if (changed) flushSync();
    document.getElementById('message')?.focus();
  }

  /** ↑ in an empty message box: the last message the person sent here, back in the box to edit. */
  recall(): boolean {
    // A typed message only: an answer to a question card (it carries `answers`) is not one to edit again.
    const typed = (i: (typeof store.viewItems)[number]) => i.kind === 'user' && !!i.text.trim() && !(i as { answers?: unknown[] }).answers?.length;
    const last = [...store.viewItems].reverse().find(typed);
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
  const area = document.querySelector<HTMLElement>('main .scroll, main .new-chat');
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

store.listen('search_results', (msg) => find.textResults(msg));
