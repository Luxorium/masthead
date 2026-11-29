// Live: tidying (0.3.0) on the real Claude Code on this machine, every tier Haiku at low effort, with the
// memory threshold set low (compactTokens 25,000). Real (small) usage, so not part of `npm test`.
// Run: node --import tsx test/tidy.live.ts
//  1. A lead in one long turn (it reads five large files one after another) is compacted during that turn
//     by its own program, because Masthead launched it with a small memory window; the turn carries on to
//     its last word.
//  2. A helper whose memory is past the threshold finishes; woken again, it compacts first (shown queued,
//     never done, meanwhile), then does the new work; one report per piece of work; it still knows its
//     task and who started it; the history records the compaction.
// Everything runs in a fresh temp folder; no server, no port, no data folder. Removed when all passed.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Conversation, type ConversationHost } from '../server/core/conversation.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import { ClaudeBackend } from '../server/backends/claude/session.ts';
import { findClaude } from '../server/backends/claude/env.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import type { Agent } from '../server/runtime/agent.ts';
import type { Item, Settings } from '../shared/protocol.ts';
import { finishWorkFolder } from './workdir.ts';

const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
let failed = false;
const check = (name: string, ok: boolean) => {
  log(ok ? `PASS ${name}` : `FAIL ${name}`);
  if (!ok) failed = true;
};
const HAIKU = 'claude-haiku-5-5';
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'masthead-tidy-live-')));
const claude = findClaude();
const backend = new ClaudeBackend({ path: claude.path, version: claude.version });

const settings: Settings = (() => {
  const s = defaultSettings();
  for (const p of s.profiles) for (const t of p.tiers) Object.assign(t, { model: HAIKU, effort: 'low' });
  for (const t of Object.values(s.tiers)) Object.assign(t, { model: HAIKU, effort: 'low' });
  return { ...s, defaultCwd: cwd, permissionMode: 'bypassPermissions', autoEffort: false, keepAwake: false, compactTokens: 25_000 };
})();

// Files of varied words, about 15k tokens each (under the Read tool's limit per call).
const WORDS = 'amber basalt cobalt dune ember fjord granite harbor iris jasper kelp lagoon meadow nectar onyx prairie quartz reef sable tundra umber valley willow xenon yarrow zephyr'.split(' ');
function writeBig(name: string, seed: number): void {
  const lines: string[] = [];
  for (let i = 0; i < 650; i++) {
    const w = Array.from({ length: 11 }, (_, k) => WORDS[(i * 7 + k * 13 + seed * 5 + ((i * k) % 17)) % WORDS.length]);
    lines.push(`${name} ${String(i).padStart(4, '0')}: ${w.join(' ')} ${(i * 7919 + seed) % 100000}`);
  }
  writeFileSync(join(cwd, name), `${lines.join('\n')}\n`);
}
for (const [i, n] of ['one.txt', 'two.txt', 'three.txt', 'four.txt', 'five.txt', 'helper.txt'].entries()) writeBig(n, i);

const items: Array<{ agent: string; item: Item; at: number }> = [];
const statuses: Array<{ agent: string; status: string }> = [];
const host: ConversationHost = {
  scheduler: new Scheduler(() => 4),
  settings: () => settings,
  claudePath: () => claude.path,
  agentChanged(_c, a) {
    if (statuses.filter((s) => s.agent === a.name).at(-1)?.status !== a.status) statuses.push({ agent: a.name, status: a.status });
  },
  itemChanged(_c, a, item) {
    items.push({ agent: a.name, item, at: Date.now() });
  },
  draftChanged() {},
  metaChanged() {},
  rateLimit() {},
  askPermission: async () => ({ decision: 'allow' }),
  cancelPermissions() {},
  backend: () => backend,
};
const wait = async (what: string, cond: () => boolean, ms = 300_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
};
const notices = (agent: string, re: RegExp) => items.filter((x) => x.agent === agent && x.item.kind === 'notice' && re.test(x.item.text));
const texts = (agent: string) => items.filter((x) => x.agent === agent && x.item.kind === 'text').map((x) => (x.item as { text: string }).text);
const reports = (to: string, from: string) => items.filter((x) => x.agent === to && x.item.kind === 'inbound' && x.item.via === 'report' && x.item.from === from);

const convs: Conversation[] = [];
try {
  if (!claude.path) throw new Error('Claude Code was not found');

  // 1. The lead in one long turn.
  const a = Conversation.create(host, cwd);
  convs.push(a);
  const lead = a.lead;
  let turnsBefore = 0;
  a.userSend('Use the Read tool to read these files one at a time, in this order, each in full: one.txt, two.txt, three.txt, four.txt, five.txt. Do not use any other tool and do not summarize them. After reading the last one, reply with only the word FINISHED.', undefined);
  await wait('the lead starts', () => lead.status === 'running');
  turnsBefore = lead.info.usage.turns;
  await wait('the lead is compacted during its turn', () => notices('alpha', /summarized/).length > 0);
  const compactedAt = notices('alpha', /summarized/)[0]!.at;
  check('the lead was compacted while its turn was still running', lead.info.usage.turns === turnsBefore && lead.status === 'running');
  await wait('the lead finishes its turn', () => lead.status === 'idle');
  check('the same turn went on to its last word', /FINISHED/.test(texts('alpha').join('\n')) && items.some((x) => x.agent === 'alpha' && x.item.kind === 'text' && x.at > compactedAt));
  check('one turn', lead.info.usage.turns === turnsBefore + 1);
  await wait('the context size is read', () => lead.info.usage.contextMax !== 1_000_000, 20_000).catch(() => undefined);
  log('lead memory', lead.info.usage.context, 'of', lead.info.usage.contextMax);
  check('the lead runs with the window Masthead set (cut to at least 100k)', lead.info.usage.contextMax === 100_000);

  // 2. A helper woken again and again.
  const b = Conversation.create(host, cwd);
  convs.push(b);
  b.spawn(b.lead, 'reader', 'Use the Read tool to read helper.txt in full. Then reply with only the word ONE.', undefined);
  const bravo = [...b.agents.values()].find((x) => x.name === 'bravo') as Agent;
  await wait('first report', () => reports('alpha', 'bravo').length === 1);
  await wait('the lead settles', () => b.lead.status === 'idle', 120_000);
  log('helper memory after its first piece of work', bravo.info.usage.context);
  check('its memory is past the threshold', bravo.info.usage.context >= 25_000);
  statuses.length = 0;
  b.message(b.lead, 'bravo', 'Reply with only the word TWO.');
  check('woken with a full memory it shows queued, not done', bravo.status === 'queued');
  await wait('second report', () => reports('alpha', 'bravo').length === 2);
  const run = b.meta.compactHistory?.find((r) => r.trigger === 'helper-memory');
  check('it compacted before the new work (history: helper-memory, bravo)', !!run && run.compacted.includes('bravo'));
  check('its memory is smaller now', bravo.info.usage.context < 25_000);
  check('the new work was done', /TWO/i.test((reports('alpha', 'bravo')[1]!.item as { text: string }).text));
  const seen = statuses.filter((s) => s.agent === 'bravo').map((s) => s.status);
  check(`never shown done while it had work (${seen.join(' ')})`, seen.indexOf('done') === seen.length - 1);
  await wait('the lead settles again', () => b.lead.status === 'idle', 120_000);
  b.message(b.lead, 'bravo', 'Which file did your original task ask you to read? Reply with only the file name.');
  await wait('third report', () => reports('alpha', 'bravo').length === 3);
  const file = (reports('alpha', 'bravo')[2]!.item as { text: string }).text;
  log('its task:', JSON.stringify(file.slice(0, 200)));
  check('it still knows its task (helper.txt)', /helper\.txt/i.test(file));
  await wait('the lead settles once more', () => b.lead.status === 'idle', 120_000);
  b.message(b.lead, 'bravo', 'Which agent started you? Reply with only its name.');
  await wait('fourth report', () => reports('alpha', 'bravo').length === 4);
  const parent = (reports('alpha', 'bravo')[3]!.item as { text: string }).text;
  log('started by:', JSON.stringify(parent.slice(0, 200)));
  check('it still knows who started it (alpha)', /alpha/i.test(parent));
  check('one report per piece of work', reports('alpha', 'bravo').length === 4);
} catch (e) {
  log('FAILED:', (e as Error).message);
  failed = true;
}
for (const c of convs) c.shutdown();
log(failed ? 'finished WITH FAILURES' : 'finished all passed');
setTimeout(() => {
  finishWorkFolder(cwd, failed, log);
  process.exit(failed ? 1 : 0);
}, 1500);
