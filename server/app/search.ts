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

export interface SearchSource {
  /** The chats to search, newest first, each with its agents (main agent first). */
  chats(): Array<{ id: string; agents: string[] }>;
  /** The newest `limit` items of one agent's transcript, oldest first. May throw (a damaged file). */
  items(convId: string, agentId: string, limit: number): Item[];
}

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

/** The searchable words of an item: what the person wrote, answers and reports. Not thinking or tools. */
function textOf(item: Item): string | null {
  if (item.kind === 'user' || item.kind === 'text' || item.kind === 'inbound') return item.text;
  return null;
}

/** A short, one-line piece of the text around the match, with … where it was cut. */
export function snippetAround(text: string, at: number, length: number, size = SEARCH_LIMITS.snippetChars): string {
  const before = Math.max(0, Math.floor((size - length) / 3));
  let start = Math.max(0, at - before);
  let end = Math.min(text.length, start + Math.max(size, length));
  start = Math.max(0, Math.min(start, end - size));
  // Do not cut a surrogate pair in half.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? '')) start--;
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end++;
  const piece = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${piece}${end < text.length ? '…' : ''}`;
}

/**
 * Finds chats with a message holding every word of `query`: plain text, any case, no patterns. Empty for
 * a term under 2 characters. `now` is for tests.
 */
export function searchChats(source: SearchSource, query: string, limits = SEARCH_LIMITS, now: () => number = Date.now): SearchResult {
  const term = query.trim().slice(0, limits.queryChars).toLowerCase();
  if (term.length < 2) return { hits: [], partial: false };
  // Every word must be in the same message, in any order, as the chat list's title search.
  const words = term.split(/\s+/).filter(Boolean);
  const until = now() + limits.ms;
  const hits: SearchHit[] = [];
  let read = 0;
  let chats: Array<{ id: string; agents: string[] }>;
  try {
    chats = source.chats();
  } catch {
    return { hits: [], partial: true };
  }
  for (const chat of chats) {
    let hit: SearchHit | null = null;
    for (const agentId of chat.agents) {
      if (read >= limits.transcripts || now() > until) return { hits, partial: true };
      read++;
      let items: Item[];
      try {
        items = source.items(chat.id, agentId, limits.itemsPerTranscript);
      } catch {
        continue; // a chat that cannot be read is left out, the search goes on
      }
      // Newest first: the most recent mention is the one worth showing.
      for (let i = items.length - 1; i >= 0; i--) {
        const text = textOf(items[i]!);
        if (!text) continue;
        const lower = text.toLowerCase();
        if (!words.every((w) => lower.includes(w))) continue;
        hit = { convId: chat.id, agentId, itemId: items[i]!.id, snippet: snippetAround(text, lower.indexOf(words[0]!), words[0]!.length) };
        break;
      }
      if (hit) break;
    }
    if (hit) {
      hits.push(hit);
      if (hits.length >= limits.results) return { hits, partial: true };
    }
  }
  return { hits, partial: false };
}
