// Live check of the wait tool (`wait_for_news`) and of parking (0.3.0) on a real agent program. It spends real (small)
// usage, so it is not part of `npm test`. Run:
//   node --import tsx test/waiting.live.ts claude    (Haiku for every tier)
//   node --import tsx test/waiting.live.ts codex     (MASTHEAD_CODEX_MODEL, default gpt-6-luna; MASTHEAD_CODEX for the binary)
// Rounds: (1) a wait ends early on a child's report; (2) a wait ends early on a message from another agent,
// and the agent reads it in the same turn; (3) parking: a helper waiting on its own helper gives its place to
// a queued one and gets it back for the report, never more than the limit working; (4) Claude Code only: the
// person's message moves a long foreground shell call to the background; (5) a wait times out at 900 s.
// Run the long check by itself with ROUNDS=5.
// It works in a fresh folder, removed when everything passed; Codex threads it made are deleted.
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Item } from '../shared/protocol.ts';
import { ClaudeBackend } from '../server/backends/claude/session.ts';
import { findClaude } from '../server/backends/claude/env.ts';
import { CodexBackend } from '../server/backends/codex/index.ts';
import type { Backend } from '../server/backends/types.ts';
import { Conversation, type ConversationHost } from '../server/core/conversation.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import type { Agent } from '../server/runtime/agent.ts';
import { defaultSettings, tierLimit } from '../server/settings/settings.ts';
import { finishWorkFolder } from './workdir.ts';

const kind = process.argv[2] === 'codex' ? 'codex' : 'claude';
const dir = mkdtempSync(join(tmpdir(), `masthead-waiting-${kind}-`));
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
const settings = defaultSettings();
const model = kind === 'claude' ? 'claude-haiku-5-5' : (process.env.MASTHEAD_CODEX_MODEL ?? 'gpt-6-luna');
for (const p of settings.profiles) for (const t of p.tiers) Object.assign(t, { model, ...(kind === 'codex' ? { backend: 'codex' } : {}) });
for (const t of Object.values(settings.tiers)) t.model = model;
settings.defaultCwd = dir;
settings.permissionMode = kind === 'claude' ? 'bypassPermissions' : 'default';
settings.autoEffort = true;
const setMax = (id: 'opus' | 'sonnet' | 'haiku', max: number) => {
  for (const p of settings.profiles) for (const t of p.tiers) if (t.id === id) t.max = max;
  settings.tiers[id].max = max;
};
setMax('opus', 1);
setMax('sonnet', 2);

const backend: Backend = kind === 'claude' ? new ClaudeBackend({ path: findClaude().path }) : new CodexBackend();
const scheduler = new Scheduler((tier) => tierLimit(settings, tier));
const items = new Map<string, Item[]>();
const statusSeen = new Map<string, string>();
let rejected: string | undefined;
let cancelled: NodeJS.Signals | undefined;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => (cancelled = signal));
/** ROUNDS=1,3 runs only those rounds. */
const only = new Set((process.env.ROUNDS ?? '').split(',').filter(Boolean).map(Number));
const run = (n: number) => only.size === 0 || only.has(n);
let maxOpusWorking = 0;
let sawParked = false;
const host: ConversationHost = {
  scheduler,
  settings: () => settings,
  claudePath: () => null,
  agentChanged(_c, a) {
    maxOpusWorking = Math.max(maxOpusWorking, scheduler.running('opus'));
    if (a.info.parked) sawParked = true;
    const was = statusSeen.get(a.id);
    const now = `${a.status}${a.info.parked ? ' (parked)' : ''}${a.info.waitUntil ? ' (in wait)' : ''}`;
    if (was !== now) {
      statusSeen.set(a.id, now);
      log(`[${a.name}] ${now}`);
    }
  },
  itemChanged(_c, a, item) {
    const list = items.get(a.id) ?? [];
    const i = list.findIndex((x) => x.id === item.id);
    if (i >= 0) {
      if (item.kind === 'tool' && item.done && !(list[i] as { done?: boolean }).done) log(`[${a.name}] tool result: ${String(item.result ?? '').replace(/\s+/g, ' ').slice(0, 120)}`);
      list[i] = item;
    } else {
      list.push(item);
      if (item.kind === 'text') log(`[${a.name}] says: ${item.text.replace(/\s+/g, ' ').slice(0, 160)}`);
      else if (item.kind === 'tool') log(`[${a.name}] tool ${item.name.replace('mcp__masthead__', 'mh:')} ${JSON.stringify(item.input).slice(0, 120)}`);
      else if (item.kind === 'notice') log(`[${a.name}] notice: ${item.text.slice(0, 160)}`);
    }
    items.set(a.id, list);
  },
  draftChanged() {},
  metaChanged() {},
  rateLimit(info) {
    if (info.status === 'rejected') {
      rejected = `${info.type ?? 'account'} limit${info.resetsAt ? ` resets at ${new Date(info.resetsAt * 1000).toISOString()}` : ''}`;
      log('usage limit rejected the request', info);
    }
  },
  askPermission: async () => ({ decision: 'allow' }),
  cancelPermissions() {},
  backend: () => backend,
  scratchDir: () => dir,
};

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failures.push(name);
};
async function until(what: string, cond: () => boolean, ms = 240_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cancelled) throw new Error(`Interrupted by ${cancelled}`);
    if (rejected) throw new Error(`Blocked by provider quota: ${rejected}`);
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  log(`timed out waiting for: ${what}`);
  return false;
}
const agent = (conv: Conversation, name: string): Agent | undefined => [...conv.agents.values()].find((a) => a.name === name);
const toolItems = (a: Agent | undefined, name: string) => (a ? (items.get(a.id) ?? []) : []).filter((i): i is Item & { kind: 'tool' } => i.kind === 'tool' && i.name.endsWith(name));
const texts = (a: Agent | undefined) => (a ? (items.get(a.id) ?? []) : []).filter((i) => i.kind === 'text').map((i) => (i as { text: string }).text).join('\n');
const settled = (conv: Conversation) => ![...conv.agents.values()].some((a) => a.live);
const convs: Conversation[] = [];

async function roundReport(): Promise<void> {
  log('--- round 1: a wait ends early on a report');
  const conv = Conversation.create(host, dir);
  convs.push(conv);
  conv.userSend(
    'Do these steps in order. 1) Call spawn_agent once with title "Fruit" and task "Reply with exactly the word KIWI." 2) Right after that, call the wait_for_news tool with seconds 600. 3) When it returns, reply with the exact text it returned, then the word from the helper\'s report.',
    undefined,
  );
  const lead = conv.lead;
  await until('the lead waits', () => toolItems(lead, 'wait_for_news').length > 0);
  const w = toolItems(lead, 'wait_for_news')[0];
  await until('the wait returns', () => !!toolItems(lead, 'wait_for_news')[0]?.result, 300_000);
  const done = toolItems(lead, 'wait_for_news')[0];
  const took = done?.result && w ? Date.now() - w.ts : -1;
  check('round 1: the wait returned because of the report', /A report from "bravo" arrived/.test(done?.result ?? ''), done?.result ?? 'no result');
  check('round 1: well before its 600 s', took >= 0 && took < 240_000, `${Math.round(took / 1000)} s after it began`);
  await until('round 1 settles', () => settled(conv) && /KIWI/.test(texts(lead)));
  check('round 1: the lead read the report in the same turn', /KIWI/.test(texts(lead)) && lead.info.usage.turns === 1);
}

async function roundMessage(): Promise<void> {
  log('--- round 2: a wait ends early on a message, read in the same turn');
  const conv = Conversation.create(host, dir);
  convs.push(conv);
  conv.userSend(
    'Call spawn_agent once with title "Waiter" and exactly this task: "Call the wait_for_news tool with seconds 600. When it returns, reply with the exact text it returned, followed by any word a message asked you to add." Then end your turn without doing anything else.',
    undefined,
  );
  await until('bravo waits', () => toolItems(agent(conv, 'bravo'), 'wait_for_news').length > 0);
  const bravo = agent(conv, 'bravo')!;
  const turnsBefore = bravo.info.usage.turns;
  const started = Date.now();
  log(conv.message(conv.lead, 'bravo', 'Add the word PAPAYA to your reply.'));
  await until('the wait returns', () => !!toolItems(bravo, 'wait_for_news')[0]?.result, 120_000);
  const r = toolItems(bravo, 'wait_for_news')[0]?.result ?? '';
  check('round 2: the wait returned because of the message', /A message from "alpha" arrived/.test(r), `${r} after ${((Date.now() - started) / 1000).toFixed(1)} s`);
  check('round 2: waitUntil cleared', bravo.info.waitUntil === undefined);
  await until('bravo reports', () => !bravo.live, 180_000);
  check('round 2: it read the message in the same turn', /PAPAYA/.test(texts(bravo)), texts(bravo).slice(-200));
  check('round 2: one turn for the task and the message', bravo.info.usage.turns === turnsBefore + 1, `${bravo.info.usage.turns - turnsBefore} turns`);
}

async function roundParking(): Promise<void> {
  log('--- round 3: parking (Opus level limited to 1)');
  const conv = Conversation.create(host, dir);
  convs.push(conv);
  sawParked = false;
  maxOpusWorking = 0;
  conv.userSend(
    'Call spawn_agent twice in a row, without waiting in between. First: title "Parent", task "Call spawn_agent once with title \\"Leaf\\" and task \\"Reply with exactly the word FIG.\\" Then end your turn. When its report arrives, reply with the word from it." Second: title "Second", task "Reply with exactly the word PLUM." Then end your turn.',
    undefined,
  );
  await until('two Opus-level helpers exist', () => !!agent(conv, 'charlie'));
  const bravo = agent(conv, 'bravo');
  const charlie = agent(conv, 'charlie');
  let charlieRanWhileBravoLive = false;
  await until('the round settles', () => {
    if (charlie?.status === 'running' && bravo?.live) charlieRanWhileBravoLive = true;
    return settled(conv) && !conv.lead.busy;
  }, 360_000);
  check('round 3: the waiting parent parked', sawParked);
  check('round 3: the queued helper worked while the parent waited', charlieRanWhileBravoLive);
  check('round 3: never more than the limit working', maxOpusWorking <= 1, `max ${maxOpusWorking}`);
  check('round 3: the parent got its place back and reported its child\'s word', bravo?.status === 'done' && /FIG/.test(texts(bravo)), `${bravo?.status}: ${texts(bravo).slice(-120)}`);
  check('round 3: no place left held or parked', scheduler.running('opus') === 0 && scheduler.parked('opus') === 0 && scheduler.queued('opus') === 0);
}

async function roundShell(): Promise<void> {
  log('--- round 4: the person writes during a long foreground shell call');
  const conv = Conversation.create(host, dir);
  convs.push(conv);
  conv.userSend("Run this exact shell command in the foreground and wait for it: `python3 -c 'import time; time.sleep(45); print(4242)'`. Then reply with its output.", undefined);
  const lead = conv.lead;
  await until('the shell call starts', () => toolItems(lead, 'Bash').length > 0);
  await new Promise((r) => setTimeout(r, 12_000));
  const sent = Date.now();
  conv.userSend('Also reply with the word PINEAPPLE.', undefined);
  const moved = await until('the notice', () => (items.get(lead.id) ?? []).some((i) => i.kind === 'notice' && /Moved the running command to the background so Alpha could read your message/.test(i.text)), 20_000);
  check('round 4: the command was moved to the background, with a notice', moved);
  await until('the reply and command output', () => /PINEAPPLE/.test(texts(lead)) && /4242/.test(texts(lead)), 120_000);
  const answered = (Date.now() - sent) / 1000;
  check('round 4: the person was answered', /PINEAPPLE/.test(texts(lead)), `${answered.toFixed(1)} s after writing`);
  check('round 4: the background command kept running', /4242/.test(texts(lead)));
  await until('round 4 settles', () => !lead.busy && !lead.live, 120_000);
}

async function roundTimeout(): Promise<void> {
  log('--- round 5: a 900 s wait returns normally');
  const conv = Conversation.create(host, dir);
  convs.push(conv);
  conv.userSend(
    'Call the wait_for_news tool exactly once with seconds 900. Run no other tools. When it returns, reply with the exact text it returned.',
    undefined,
  );
  const lead = conv.lead;
  const waiting = await until('the 900 s wait starts', () => lead.info.waitUntil !== undefined, 60_000);
  check('round 5: the wait started', waiting);
  if (!waiting) return;
  const deadline = lead.info.waitUntil!;
  const returned = await until('the 900 s wait returns', () => !!toolItems(lead, 'wait_for_news')[0]?.result, 930_000);
  const tool = toolItems(lead, 'wait_for_news')[0];
  const expected = 'Waited 900 s; nothing arrived.';
  check('round 5: the wait reached its deadline and timed out normally', returned && tool?.result === expected && Date.now() >= deadline, tool?.result);
  if (!returned) return;
  await until('round 5 settles', () => settled(conv) && texts(lead).includes(expected), 60_000);
  check('round 5: the model read the result and the turn ended', settled(conv) && texts(lead).includes(expected));
  check('round 5: waitUntil cleared and no second wait', lead.info.waitUntil === undefined && toolItems(lead, 'wait_for_news').length === 1);
}

try {
  if (run(1)) await roundReport();
  if (run(2)) await roundMessage();
  if (run(3)) await roundParking();
  if (kind === 'claude' && run(4)) await roundShell();
  if (only.has(5)) await roundTimeout();
} catch (e) {
  failures.push(String(e));
  log('ERROR', e);
} finally {
  for (const c of convs) c.shutdown();
  await backend.dispose?.();
  if (kind === 'codex') {
    let n = 0;
    for (const c of convs) {
      for (const a of c.agents.values()) {
        if (!a.sessionId) continue;
        try {
          execFileSync(process.env.MASTHEAD_CODEX || '/usr/bin/codex', ['delete', '--force', a.sessionId], { stdio: 'ignore', timeout: 30_000 });
          n++;
        } catch {
          // already gone
        }
      }
    }
    log(`deleted ${n} Codex thread(s)`);
  }
  if (kind === 'claude') await new Promise((r) => setTimeout(r, 3_500));
  log(failures.length ? `FAILED: ${failures.join('; ')}` : 'ALL PASSED');
  finishWorkFolder(dir, failures.length > 0, log);
  process.exit(failures.length ? 1 : 0);
}
