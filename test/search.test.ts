// Search in saved chats' text (server/app/search.ts and the `search` message): plain-text matching, the
// caps on results and work, odd characters, an empty store, a chat that cannot be read, roles, and that
// neither the term nor a snippet reaches a log. Everything is written to a temporary folder.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { App, type Client } from '../server/app/app.ts';
import { SEARCH_LIMITS, searchChats, snippetAround, type SearchSource } from '../server/app/search.ts';
import { allowedMessage } from '../server/remote/authorise.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { readSearchItems } from '../server/storage/transcript.ts';
import { Store } from '../server/storage/store.ts';
import type { AgentInfo, Item } from '../shared/protocol.ts';

let n = 0;
const item = (kind: 'user' | 'text' | 'thinking' | 'notice', text: string): Item =>
  (kind === 'notice' ? { id: `i${++n}`, ts: 0, kind, level: 'info', text } : { id: `i${++n}`, ts: 0, kind, text }) as Item;

/** A source over plain arrays: chats newest first, transcripts by "conv/agent". */
function source(chats: Array<{ id: string; agents: string[] }>, items: Record<string, Item[] | Error>): SearchSource & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    chats: () => chats,
    items: async (convId, agentId, limit) => {
      reads.push(`${convId}/${agentId}`);
      const got = items[`${convId}/${agentId}`];
      if (got instanceof Error) throw got;
      return { items: (got ?? []).slice(-limit), partial: false };
    },
  };
}

test('search: plain text in any case finds the chat, with the newest matching message and a snippet', async () => {
  const s = source(
    [{ id: 'c1', agents: ['lead', 'bravo'] }, { id: 'c2', agents: ['lead'] }],
    {
      'c1/lead': [item('user', 'Please check the Invoice totals'), item('text', 'The invoice totals are off by 3.')],
      'c1/bravo': [item('text', 'invoice again')],
      'c2/lead': [item('text', 'Nothing here')],
    },
  );
  const r = await searchChats(s, '  INVOICE ');
  assert.equal(r.partial, false);
  assert.equal(r.hits.length, 1, 'one hit per chat');
  assert.equal(r.hits[0]!.convId, 'c1');
  assert.equal(r.hits[0]!.agentId, 'lead');
  assert.equal(r.hits[0]!.snippet, 'The invoice totals are off by 3.');
  // The main agent matched, so its helpers were not read.
  assert.deepEqual(s.reads, ['c1/lead', 'c2/lead']);
});

test('search: every word must be in the same message, in any order', async () => {
  const s = source([{ id: 'c1', agents: ['lead'] }, { id: 'c2', agents: ['lead'] }], {
    'c1/lead': [item('text', 'totals for March are on the invoice')],
    'c2/lead': [item('text', 'the invoice'), item('text', 'March')],
  });
  const r = await searchChats(s, 'invoice  march');
  assert.deepEqual(r.hits.map((h) => h.convId), ['c1'], 'c2 has the words only in different messages');
  assert.ok(r.hits[0]!.snippet.includes('invoice'));
});

test("search: a helper's chat is searched when the main one has no match", async () => {
  const s = source([{ id: 'c1', agents: ['lead', 'bravo'] }], { 'c1/lead': [item('text', 'no')], 'c1/bravo': [item('text', 'found the needle')] });
  assert.deepEqual((await searchChats(s, 'needle')).hits.map((h) => h.agentId), ['bravo']);
});

test('search: thinking, tools and notices are not searched', async () => {
  const tool = { id: 't', ts: 0, kind: 'tool', name: 'Read', input: { file_path: 'needle.ts' }, result: 'needle', done: true } as Item;
  const s = source([{ id: 'c1', agents: ['lead'] }], { 'c1/lead': [item('thinking', 'needle'), tool, item('notice', 'needle')] });
  assert.deepEqual((await searchChats(s, 'needle')).hits, []);
});

test('search: odd characters are plain text, never a pattern', async () => {
  const s = source([{ id: 'c1', agents: ['lead'] }, { id: 'c2', agents: ['lead'] }], {
    'c1/lead': [item('text', 'Use a.*b and (x|y) [1] \\d+ $HOME "quotes" <b>tag</b> 😀 Café')],
    'c2/lead': [item('text', 'aXXXb and xy')],
  });
  for (const q of ['a.*b', '(x|y)', '[1]', '\\d+', '$HOME', '"quotes"', '<b>', '😀', 'café', 'CAFÉ']) {
    assert.deepEqual((await searchChats(s, q)).hits.map((h) => h.convId), ['c1'], q);
  }
  assert.deepEqual((await searchChats(s, '.*')).hits.map((h) => h.convId), ['c1']);
});

test('search: a term under 2 characters, or only spaces, finds nothing and reads nothing', async () => {
  const s = source([{ id: 'c1', agents: ['lead'] }], { 'c1/lead': [item('text', 'a b c')] });
  assert.deepEqual((await searchChats(s, 'a')), { hits: [], partial: false });
  assert.deepEqual((await searchChats(s, '    ')), { hits: [], partial: false });
  assert.deepEqual(s.reads, []);
});

test('search: an empty store, or one whose list cannot be read', async () => {
  assert.deepEqual((await searchChats(source([], {}), 'anything')), { hits: [], partial: false });
  const broken: SearchSource = { chats: () => { throw new Error('disk'); }, items: async () => ({ items: [], partial: false }) };
  assert.deepEqual((await searchChats(broken, 'anything')), { hits: [], partial: true });
});

test('search: a chat that fails to load is skipped; the search goes on', async () => {
  const s = source([{ id: 'bad', agents: ['lead'] }, { id: 'good', agents: ['lead'] }], { 'bad/lead': new Error('damaged file'), 'good/lead': [item('text', 'needle')] });
  const r = await searchChats(s, 'needle');
  assert.deepEqual(r.hits.map((h) => h.convId), ['good']);
  assert.equal(r.partial, true);
});

test('search: caps the results', async () => {
  const chats = Array.from({ length: 50 }, (_, i) => ({ id: `c${i}`, agents: ['lead'] }));
  const items = Object.fromEntries(chats.map((c) => [`${c.id}/lead`, [item('text', 'needle')]]));
  const s = source(chats, items);
  const r = await searchChats(s, 'needle');
  assert.equal(r.hits.length, SEARCH_LIMITS.results);
  assert.equal(r.partial, true);
  assert.equal(s.reads.length, SEARCH_LIMITS.results, 'stops reading once full');
  assert.deepEqual(r.hits.map((h) => h.convId), chats.slice(0, SEARCH_LIMITS.results).map((c) => c.id), 'newest chats first');
});

test('search: caps the transcripts read and the items per transcript', async () => {
  const chats = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, agents: ['lead', 'bravo'] }));
  const s = source(chats, {});
  const r = await searchChats(s, 'needle', { limits: { ...SEARCH_LIMITS, transcripts: 5 } });
  assert.equal(s.reads.length, 5);
  assert.equal(r.partial, true);
  // Only the newest items of a transcript are read.
  const old = source([{ id: 'c1', agents: ['lead'] }], { 'c1/lead': [item('text', 'needle'), ...Array.from({ length: 10 }, () => item('text', 'other'))] });
  assert.deepEqual((await searchChats(old, 'needle', { limits: { ...SEARCH_LIMITS, itemsPerTranscript: 10 } })).hits, []);
  assert.equal((await searchChats(old, 'needle', { limits: { ...SEARCH_LIMITS, itemsPerTranscript: 11 } })).hits.length, 1);
});

test('search: caps the time spent', async () => {
  let clock = 0;
  const chats = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, agents: ['lead'] }));
  const s: SearchSource = {
    chats: () => chats,
    items: async () => {
      clock += 100; // each read takes 100 ms
      return { items: [item('text', 'nothing')], partial: false };
    },
  };
  const r = await searchChats(s, 'needle', { now: () => clock });
  assert.equal(r.partial, true);
  assert.ok(clock <= 400, `stopped after ${clock} ms`);
});

test('search: the term is cut to its longest length', async () => {
  const long = 'x'.repeat(SEARCH_LIMITS.queryChars + 50);
  const s = source([{ id: 'c1', agents: ['lead'] }], { 'c1/lead': [item('text', 'x'.repeat(SEARCH_LIMITS.queryChars))] });
  assert.equal((await searchChats(s, long)).hits.length, 1);
});

test('search: snippets are one short line, cut with …, never splitting a character', () => {
  const text = `${'start '.repeat(40)}the needle is here\nand\tthen ${'end '.repeat(40)}`;
  const at = text.indexOf('needle');
  const sn = snippetAround(text, at, 6);
  assert.ok(sn.startsWith('…') && sn.endsWith('…'), sn);
  assert.ok(sn.includes('the needle is here and then'), sn);
  assert.ok(!/[\n\t]/.test(sn));
  assert.ok(sn.length <= SEARCH_LIMITS.snippetChars + 4, `${sn.length}`);
  assert.equal(snippetAround('short needle', 6, 6), 'short needle');
  const emoji = '😀'.repeat(100);
  for (const at2 of [1, 3, 99]) assert.ok(!/^…?[\uDC00-\uDFFF]|[\uD800-\uDBFF]…?$/.test(snippetAround(emoji, at2, 2)), `at ${at2}`);
});

test('search: any role that may read chats may search; the message is answered only to the asker', () => {
  for (const role of ['read', 'approve', 'full', 'local'] as const) assert.equal(allowedMessage(role, 'search'), true, role);
});

test('search: the app answers `search` from saved chats, for a read-only device too, and logs nothing of it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'masthead-search-'));
  const store = new Store(join(dir, 'conversations'));
  const lead = (convId: string, leadId: string): AgentInfo =>
    ({ id: leadId, convId, name: 'alpha', tier: 'lead', parentId: null, title: '', task: '', status: 'idle', effort: 'low', model: 'claude-haiku-5-5', createdAt: 1, usage: { context: 0, contextMax: 1, output: 0, costUsd: 0, turns: 0 } }) as AgentInfo;
  for (const [id, updatedAt, words] of [['old', 1, 'the zanzibar plan'], ['new', 2, 'zanzibar again, newer'], ['none', 3, 'nothing to see']] as const) {
    store.saveConversation({ meta: { id, title: `Chat ${id}`, cwd: dir, createdAt: 1, updatedAt, leadId: `L-${id}` }, agents: [{ info: lead(id, `L-${id}`), sessionId: null, owesReport: false }] });
    store.appendItem(id, `L-${id}`, item('text', words));
  }
  const app = new App({ store, settingsFile: join(dir, 'settings.json'), settings: defaultSettings(), claude: { path: null, version: null, error: 'no claude here' } });
  // This test checks results and role handling, not elapsed wall time on a loaded CI host.
  const clock = mock.method(Date, 'now', () => 1000);
  const logged: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(saved) as (keyof typeof saved)[]) console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
  try {
    const got: Record<string, unknown>[] = [];
    const local: Client = { send: (m) => void got.push(structuredClone(m) as Record<string, unknown>) };
    app.connect(local);
    got.length = 0;
    app.handle(local, { t: 'search', query: 'ZANZIBAR', ref: 'r1' });
    while (!got.some((m) => m.t === 'search_results')) await new Promise((r) => setImmediate(r));
    const res = got.at(-1) as { t: string; ref: string; hits: { convId: string; snippet: string }[]; partial: boolean };
    assert.equal(res.t, 'search_results');
    assert.equal(res.ref, 'r1');
    assert.deepEqual(res.hits.map((h) => h.convId), ['new', 'old'], 'newest chat first');
    assert.equal(res.partial, false);
    // A read-only device, after its protocol 2 hello.
    const seen: Record<string, unknown>[] = [];
    const dev: Client = { send: (m) => void seen.push(m as Record<string, unknown>), role: 'read', deviceId: 'nPHONE' };
    app.connect(dev);
    app.handle(dev, { t: 'hello', protocol: 2, caps: [] });
    seen.length = 0;
    app.handle(dev, { t: 'search', query: 'zanzibar' });
    while (!seen.some((m) => m.t === 'search_results')) await new Promise((r) => setImmediate(r));
    assert.equal(seen.at(-1)?.t, 'search_results');
    assert.equal((seen.at(-1) as { hits: unknown[] }).hits.length, 2);
    // A malformed term is just no term.
    app.handle(local, { t: 'search', query: { nope: 1 } });
    while (got.filter((m) => m.t === 'search_results').length < 2) await new Promise((r) => setImmediate(r));
    assert.deepEqual((got.at(-1) as { hits: unknown[] }).hits, []);
  } finally {
    clock.mock.restore();
    Object.assign(console, saved);
  }
  assert.ok(!logged.some((l) => /zanzibar/i.test(l)), `logged: ${logged.join(' | ')}`);
});

test('search reader bounds large transcript reads and yields to other work', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'masthead-find-bound-'));
  const file = join(dir, 'items.jsonl');
  writeFileSync(file, `${JSON.stringify(item('text', 'x'.repeat(3 * 1024 * 1024)))}\n`);
  let yielded = false;
  setImmediate(() => { yielded = true; });
  const result = await readSearchItems(file, 400, Date.now() + 10_000);
  assert.equal(yielded, true);
  assert.equal(result.partial, true);
  assert.deepEqual(result.items, []);
});

test('search coalesces each client to its latest query and runs only one search at a time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'masthead-find-queue-'));
  const store = new Store(join(dir, 'conversations'));
  const lead = { id: 'lead', convId: 'c', name: 'alpha', tier: 'lead', parentId: null, title: '', task: '', status: 'idle', effort: 'low', model: 'test', createdAt: 1, usage: { context: 0, contextMax: 1, output: 0, costUsd: 0, turns: 0 } } as AgentInfo;
  store.saveConversation({ meta: { id: 'c', title: 'Chat', cwd: dir, createdAt: 1, updatedAt: 1, leadId: 'lead' }, agents: [{ info: lead, sessionId: null, owesReport: false }] });
  const app = new App({ store, settingsFile: join(dir, 'settings.json'), settings: defaultSettings(), claude: { path: null, version: null, error: 'not installed' } });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let reads = 0;
  let active = 0;
  let maxActive = 0;
  store.searchItems = async () => {
    reads++;
    active++;
    maxActive = Math.max(maxActive, active);
    if (reads === 1) await gate;
    active--;
    return { items: [item('text', 'latest other')], partial: false };
  };
  const a: Record<string, unknown>[] = [];
  const b: Record<string, unknown>[] = [];
  const ca: Client = { send: (m) => a.push(m as Record<string, unknown>) };
  const cb: Client = { send: (m) => b.push(m as Record<string, unknown>) };
  app.connect(ca); app.connect(cb);
  app.handle(ca, { t: 'search', query: 'first', ref: 'first' });
  app.handle(ca, { t: 'search', query: 'middle', ref: 'middle' });
  app.handle(ca, { t: 'search', query: 'latest', ref: 'latest' });
  app.handle(cb, { t: 'search', query: 'other', ref: 'other' });
  release();
  for (let i = 0; i < 100 && (!a.some((m) => m.ref === 'latest') || !b.some((m) => m.ref === 'other')); i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(a.filter((m) => m.t === 'search_results').map((m) => m.ref), ['latest']);
  assert.deepEqual(b.filter((m) => m.t === 'search_results').map((m) => m.ref), ['other']);
  assert.equal(maxActive, 1);
  assert.equal(reads, 3);
});
