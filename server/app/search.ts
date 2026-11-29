// Search in the text of saved chats, for the chat list's search box (page: web/src/lib/find). Read-only,
// with no index and nothing written: each request reads the newest part of each transcript from disk.
// The work per request is capped (see LIMITS) so a large data folder cannot stall the server, and a chat
// that cannot be read is skipped. The search term and the snippets are never logged.

import type { Item } from '../../shared/protocol.js';

/** What one request may do at most. */
export const SEARCH_LIMITS = {
  /** Chats in the answer (one hit each: the newest matching message). */
  results: 20,
  /** Newest items read from each agent's transcript. */
  itemsPerTranscript: 400,
  /** Transcripts read per request (newest chats first, each chat's main agent first). */
  transcripts: 300,
  /** Time spent before the answer is sent with what was found so far. */
  ms: 250,
  /** Longest search term taken. */
  queryChars: 200,
  /** Characters of message text around the match in a snippet. */
  snippetChars: 120,
};

export interface SearchHit {
  convId: string;
  agentId: string;
  itemId: string;
  snippet: string;
}

export interface SearchResult {
  hits: SearchHit[];
  /** True when a cap stopped the search before every transcript was read. */
  partial: boolean;
}

export interface SearchSource {
  chats(): Array<{ id: string; agents: string[] }>;
  items(convId: string, agentId: string, limit: number, deadline: number): Promise<{ items: Item[]; partial: boolean }>;
}

/** Asynchronous, cooperative search. A superseded request may stop after its current disk read. */
export async function searchChats(source: SearchSource, query: string, { cancelled = (): boolean => false, limits = SEARCH_LIMITS, now = Date.now } = {}): Promise<SearchResult> {
  const term = query.trim().slice(0, limits.queryChars).toLowerCase();
  if (term.length < 2) return { hits: [], partial: false };
  const words = term.split(/\s+/).filter(Boolean);
  const deadline = now() + limits.ms;
  const hits: SearchHit[] = [];
  let read = 0;
  let partial = false;
  let chats: ReturnType<SearchSource['chats']>;
  try { chats = source.chats(); } catch { return { hits, partial: true }; }
  for (const chat of chats) {
    for (const agentId of chat.agents) {
      if (cancelled() || read >= limits.transcripts || now() >= deadline) return { hits, partial: true };
      read++;
      let page: Awaited<ReturnType<SearchSource['items']>>;
      try { page = await source.items(chat.id, agentId, limits.itemsPerTranscript, deadline); }
      catch { partial = true; continue; }
      partial ||= page.partial;
      if (cancelled() || now() >= deadline) return { hits, partial: true };
      for (let i = page.items.length - 1; i >= 0; i--) {
        if (now() >= deadline || cancelled()) return { hits, partial: true };
        const item = page.items[i]!;
        const text = textOf(item);
        if (!text) continue;
        const lower = text.toLowerCase();
        if (!words.every((w) => lower.includes(w))) continue;
        hits.push({ convId: chat.id, agentId, itemId: item.id, snippet: snippetAround(text, lower.indexOf(words[0]!), words[0]!.length) });
        break;
      }
      if (hits.at(-1)?.convId === chat.id) break;
    }
    if (hits.length >= limits.results) return { hits, partial: true };
  }
  return { hits, partial };
}

/** The searchable words of an item: what the person wrote, answers and reports. Not thinking or tools. */
function textOf(item: Item): string | null {
  if (item.kind === 'user' || item.kind === 'text' || item.kind === 'inbound') return item.text;
  return null;
}

/** A short, one-line piece of the text around the match, with … where it was cut. */
export function snippetAround(text: string, at: number, length: number, size = SEARCH_LIMITS.snippetChars): string {
  // The sidebar truncates to one line, so leave only a little context before the match.
  const before = Math.max(0, Math.min(8, Math.floor((size - length) / 3)));
  let start = Math.max(0, at - before);
  let end = Math.min(text.length, start + Math.max(size, length));
  // Do not cut a surrogate pair in half.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? '')) start--;
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end++;
  const piece = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${piece}${end < text.length ? '…' : ''}`;
}
