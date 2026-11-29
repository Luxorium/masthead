// Tidying in 0.3.0: when it is checked (turn end, report, a helper finishing, the timer), what each check
// may do while the lead is mid-turn, a helper's own memory, the history, the setting, and the
// must-nevers (no compaction mid-turn, never two tidies, at most 3 compactions, no lost or doubled report,
// no helper shown done while it has work). Runs Conversation and Agent on the fake backend.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Conversation, type ConversationHost } from '../server/core/conversation.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import { DEFAULT_COMPACT_TOKENS, Limiter, programWindow, withRun } from '../server/core/tidy.ts';
import { FakeBackend } from '../server/backends/fake/index.ts';
import { startsWithCommand } from '../server/core/commands.ts';
import { Agent } from '../server/runtime/agent.ts';
import { defaultSettings, loadSettings, sanitizeSettings } from '../server/settings/settings.ts';
import type { CompactRun, Item } from '../shared/protocol.ts';

const tick = () => new Promise((r) => setImmediate(r));

function team(opts: { slowMs?: number; clock?: boolean } = {}) {
  const settings = defaultSettings();
  const backend = new FakeBackend({ slowMs: opts.slowMs ?? 150 });
  const scheduler = new Scheduler(() => 12);
  const items: Array<{ agent: string; item: Item }> = [];
  const statuses: Array<{ agent: string; status: string }> = [];
  const clock = { t: Date.now(), fn: null as null | (() => void) };
  const host: ConversationHost = {
    scheduler,
    settings: () => settings,
    claudePath: () => null,
    agentChanged(_c, a) {
      if (statuses.filter((s) => s.agent === a.name).at(-1)?.status !== a.status) statuses.push({ agent: a.name, status: a.status });
    },
    itemChanged(_c, a, item) {
      items.push({ agent: a.name, item });
    },
    draftChanged() {},
    metaChanged() {},
    rateLimit() {},
    askPermission: async () => ({ decision: 'allow' }),
    cancelPermissions() {},
    backend: () => backend,
    ...(opts.clock ? { clock: { now: () => clock.t, every: (_ms: number, fn: () => void) => ((clock.fn = fn), () => void (clock.fn = null)) } } : {}),
  };
  const conv = Conversation.create(host, '/tmp');
  const byName = (name: string): Agent => [...conv.agents.values()].find((a) => a.name === name)!;
  const wait = async (what: string, cond: () => boolean, ms = 5000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const reports = (to: string, from?: string) => items.filter((x) => x.agent === to && x.item.kind === 'inbound' && x.item.via === 'report' && (!from || x.item.from === from));
  const sessionsOf = (a: Agent) => backend.sessions.filter((s) => s.sessionId === a.sessionId || s.spec.resume === a.sessionId);
  const textOf = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c));
  return { settings, backend, scheduler, items, statuses, host, conv, byName, wait, reports, sessionsOf, textOf, clock };
}

/** Starts n helpers under the lead that each answer at once and finish. */
async function finished(t: ReturnType<typeof team>, n: number, task = 'Reply with exactly the word OK') {
  const before = t.reports('alpha').length;
  for (let i = 0; i < n; i++) t.conv.spawn(t.conv.lead, `job ${i}`, task, undefined);
  await t.wait(`${n} reports`, () => t.reports('alpha').length >= before + n);
}

test('tidy: the thresholds live in one place; the lead\'s program window puts its 70 % mark at the setting', () => {
  assert.equal(DEFAULT_COMPACT_TOKENS, 200_000);
  assert.equal(programWindow(200_000), 285_714);
  assert.equal(Math.round(programWindow(200_000) * 0.7), 200_000);
});

test('tidy: a 0.2.1 settings file (no compactTokens) loads with the default; values are clamped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-tidy-'));
  const file = join(dir, 'settings.json');
  const v021 = { ...defaultSettings() } as Record<string, unknown>;
  delete v021.compactTokens;
  writeFileSync(file, JSON.stringify(v021));
  const s = loadSettings(file);
  assert.equal(s.version, 2, 'no format change');
  assert.equal(s.compactTokens, 200_000);
  assert.equal(sanitizeSettings({ compactTokens: 5 }).compactTokens, 20_000);
  assert.equal(sanitizeSettings({ compactTokens: 9e9 }).compactTokens, 2_000_000);
  assert.equal(sanitizeSettings({ compactTokens: 'lots' }).compactTokens, 200_000);
  assert.equal(sanitizeSettings({ compactTokens: 300_000 }).compactTokens, 300_000);
});

test('tidy: a report reaching a lead mid-turn starts tidying for the helper count; the lead chooses mid-turn, compacts after its turn', async () => {
  const t = team({ slowMs: 600 });
  await finished(t, 9);
  await tick();
  assert.equal(t.conv.meta.compact, undefined, '9 finished helpers are not enough');
  t.conv.userSend('Count slowly please', undefined);
  await t.wait('lead in its turn', () => t.conv.lead.status === 'running' && t.conv.lead.busy);
  t.conv.spawn(t.conv.lead, 'job 9', 'Reply with exactly the word TEN', undefined);
  await t.wait('a tidy starts while the lead works', () => t.conv.meta.compact !== undefined);
  const c = t.conv.meta.compact!;
  assert.ok(c.trigger === 'report' || c.trigger === 'finished', `trigger ${c.trigger}`);
  assert.match(c.reason ?? '', /the team has 10 finished helpers/);
  assert.equal(t.conv.lead.status, 'running', 'started mid-turn');
  await t.wait('archived', () => [...t.conv.agents.values()].some((a) => a.info.archived !== undefined));
  await t.wait('done', () => t.conv.meta.compact?.phase === 'done');
  const leadSession = t.backend.sessions.find((s) => s.spec.resume === undefined && s.sessionId === t.conv.lead.sessionId)!;
  assert.equal(leadSession.compactions, 1, 'the lead compacted once, after its turn');
  assert.equal(t.conv.meta.compactHistory?.length, 1);
  assert.equal(t.conv.meta.compactHistory![0]!.outcome, 'done');
  assert.ok(t.conv.meta.compactHistory![0]!.archived.length >= 9);
});

test('tidy: Stop all does not start a tidy when stopping helpers crosses the threshold', async () => {
  const t = team({ clock: true, slowMs: 600 });
  try {
    await finished(t, 9);
    t.conv.userSend('Count slowly please', undefined);
    t.conv.spawn(t.conv.lead, 'slow helper', 'Count slowly please', undefined);
    await t.wait('both assistants working', () => t.conv.lead.status === 'running' && t.byName('kilo').status === 'running');
    t.conv.stopAll();
    t.clock.t += 2 * 60_000;
    t.clock.fn?.();
    await tick();
    assert.equal(t.conv.meta.compact, undefined);
    await t.wait('lead stops', () => !t.conv.lead.busy);
    assert.equal(t.conv.meta.compact, undefined);
    const lead = t.sessionsOf(t.conv.lead)[0]!;
    assert.equal(lead.received.some((m) => /Call compact_team/.test(t.textOf(m.content))), false);
    t.conv.userSend('Reply with exactly the word RESUME', undefined);
    await t.wait('tidy resumes after new work', () => t.conv.meta.compact?.phase === 'done');
  } finally {
    t.conv.shutdown();
  }
});

test('tidy: a full memory does not start a tidy while the lead is mid-turn; its turn end does', async () => {
  const t = team({ slowMs: 500 });
  await finished(t, 1);
  t.conv.userSend('[[memory 250k]] Count slowly please', undefined);
  await t.wait('lead in its turn, memory full', () => t.conv.lead.busy && t.conv.lead.info.usage.context >= 250_000);
  await finished(t, 1); // a report reaches the lead mid-turn
  await tick();
  assert.equal(t.conv.meta.compact, undefined, "the lead's own program compacts it during a turn");
  await t.wait('a tidy at its turn end', () => t.conv.meta.compact !== undefined);
  assert.equal(t.conv.meta.compact!.trigger, 'turn-end');
  assert.match(t.conv.meta.compact!.reason ?? '', /lead's memory is (at 2\d\dk tokens|\d+% full)/);
});

test('tidy: a helper finishing starts it too (no report to the lead needed), and the timer checks while agents work', async () => {
  // Ten helpers under one Opus helper finish while the lead is in a long turn: none reports to the lead.
  const t = team({ clock: true, slowMs: 1500 });
  t.conv.userSend('Count slowly please', undefined);
  t.conv.spawn(t.conv.lead, 'boss', 'Count slowly please', undefined);
  const boss = t.byName('bravo');
  await t.wait('boss works', () => boss.status === 'running');
  for (let i = 0; i < 10; i++) t.conv.spawn(boss, `job ${i}`, 'Reply with exactly the word OK', undefined);
  await t.wait('started by finishing helpers', () => t.conv.meta.compact !== undefined);
  assert.equal(t.conv.meta.compact!.trigger, 'finished');
  assert.equal(t.reports('alpha').length, 0, 'nothing reached the lead');
  assert.equal(t.conv.lead.status, 'running', 'mid-turn: the helper count may start it');
  t.conv.shutdown();

  // The timer: the lead waits on a helper (between turns) and its memory is full.
  const u = team({ clock: true, slowMs: 3000 });
  u.conv.spawn(u.conv.lead, 'slow', 'Count slowly please', undefined);
  await u.wait('helper working', () => u.byName('bravo').status === 'running');
  u.conv.lead.info.usage.context = 260_000;
  assert.ok(u.clock.fn, 'the shared timer runs while an agent works');
  u.clock.t += 2 * 60_000 + 1;
  u.clock.fn!();
  assert.equal(u.conv.meta.compact?.trigger, 'timer');
  assert.match(u.conv.meta.compact!.reason ?? '', /lead's memory is at 260k tokens/);
  u.conv.shutdown();
});

test('tidy: every trigger at once still makes one tidy (never two at once)', async () => {
  const t = team({ clock: true });
  await finished(t, 12);
  await t.wait('a tidy', () => t.conv.meta.compact !== undefined);
  const id = t.conv.meta.compact!.id;
  t.conv.lead.info.usage.context = 900_000;
  t.clock.t += 10 * 60_000;
  t.clock.fn?.();
  await finished(t, 2);
  await tick();
  assert.equal(t.conv.meta.compact!.id, id, 'still the same tidy');
  await t.wait('done', () => t.conv.meta.compact?.phase === 'done');
  assert.equal(t.conv.meta.compactHistory?.filter((r) => r.trigger !== 'helper-memory').length, 1);
});

test('tidy: not while the lead\'s question card (ask_person) is open; the next check after it closes starts it', async () => {
  const t = team({ clock: true });
  t.conv.ask(t.conv.lead, [{ question: 'Go on?', options: [{ label: 'Yes' }, { label: 'No' }] }]);
  await finished(t, 12);
  await tick();
  t.clock.t += 3 * 60_000;
  t.clock.fn?.();
  assert.equal(t.conv.meta.compact, undefined, 'the person has a question open for the lead');
  t.conv.dismissAsk(t.conv.openQuestion()!.id);
  await finished(t, 1);
  await t.wait('a tidy once the card is gone', () => t.conv.meta.compact !== undefined);
  t.conv.shutdown();
});

test('helper memory: a finished helper with a full memory compacts before its next piece of work; one report each, never shown done meanwhile', async () => {
  const t = team();
  t.conv.spawn(t.conv.lead, 'big', '[[memory 250k]] Reply with exactly the word ONE', undefined);
  const bravo = t.byName('bravo');
  await t.wait('first report', () => t.reports('alpha', 'bravo').length === 1);
  assert.equal(bravo.status, 'done');
  assert.ok(bravo.info.usage.context >= 250_000);
  t.statuses.length = 0;
  t.conv.message(t.conv.lead, 'bravo', 'Reply with exactly the word TWO');
  assert.equal(bravo.status, 'queued', 'it has work: queued, not done, while it compacts');
  await t.wait('second report', () => t.reports('alpha', 'bravo').length === 2);
  await tick();
  assert.equal(t.reports('alpha', 'bravo').length, 2, 'no report lost or doubled');
  assert.match(String((t.reports('alpha', 'bravo')[1]!.item as { text: string }).text), /TWO/);
  const resumed = t.backend.sessions.filter((s) => s.spec.resume === bravo.sessionId);
  assert.equal(resumed.length, 1, 'one process: compaction and the new work');
  assert.equal(resumed[0]!.compactions, 1);
  const sent = t.textOf(resumed[0]!.received[0]!.content);
  assert.match(sent, /^\[Masthead compacted your memory\. You are bravo, started by alpha\. Your task: \[\[memory 250k\]\] Reply with exactly the word ONE\. Your final message is your report to alpha\.\]/);
  assert.match(sent, /Reply with exactly the word TWO/);
  const order = t.statuses.filter((s) => s.agent === 'bravo').map((s) => s.status);
  assert.deepEqual(order.slice(0, 2), ['queued', 'running'], `statuses: ${order.join(' ')}`);
  assert.ok(bravo.info.usage.context < 250_000, 'smaller after');
  const run = t.conv.meta.compactHistory!.at(-1)!;
  assert.equal(run.trigger, 'helper-memory');
  assert.deepEqual(run.compacted, ['bravo']);
  assert.match(run.reason ?? '', /bravo's memory is (at 2\d\dk tokens|\d+% full)/);
});

test('helper memory: a command keeps its leading slash, and the next ordinary message gets the reminder', async () => {
  const t = team();
  try {
    const commands = await t.backend.commands('/tmp');
    t.host.isCommand = (_backend, _cwd, text) => startsWithCommand(t.backend.id, text, commands);
    t.conv.spawn(t.conv.lead, 'big', '[[memory 250k]] Reply with exactly the word ONE', undefined);
    const bravo = t.byName('bravo');
    await t.wait('first report', () => t.reports('alpha', 'bravo').length === 1);
    t.conv.userSend('/greet', undefined, bravo.id);
    await t.wait('command delivered', () => t.sessionsOf(bravo).some((s) => s.received.some((m) => m.content === '/greet')));
    await t.wait('command finished', () => bravo.status === 'done');
    t.conv.userSend('/unknown/path\nReply with exactly the word TWO', undefined, bravo.id);
    await t.wait('reminder delivered', () => t.sessionsOf(bravo).some((s) => s.received.some((m) =>
      t.textOf(m.content).startsWith('[Masthead compacted your memory.') && t.textOf(m.content).endsWith('TWO'))));
  } finally {
    t.conv.shutdown();
  }
});

test('helper memory: a silent compaction times out and delivers the waiting job through a new process', async () => {
  const t = team();
  const timeout = Agent.compactionTimeoutMs;
  Agent.compactionTimeoutMs = 50;
  try {
    t.conv.spawn(t.conv.lead, 'big', '[[memory 250k]] Reply with exactly the word ONE', undefined);
    const bravo = t.byName('bravo');
    await t.wait('first report', () => t.reports('alpha', 'bravo').length === 1);
    const open = t.backend.open.bind(t.backend);
    t.backend.open = (...args) => {
      const session = open(...args);
      if (args[0].resume === bravo.sessionId) session.compact = () => new Promise(() => {});
      return session;
    };
    t.conv.message(t.conv.lead, 'bravo', 'Reply with exactly the word TWO');
    await t.wait('new job reports', () => t.reports('alpha', 'bravo').length === 2);
    assert.match(t.textOf((t.reports('alpha', 'bravo')[1]!.item as { text: string }).text), /TWO/);
    assert.equal(t.sessionsOf(bravo).length, 3);
    assert.match(t.conv.meta.compactHistory?.at(-1)?.failed[0]?.why ?? '', /Compaction took more than/);
  } finally {
    Agent.compactionTimeoutMs = timeout;
    t.conv.shutdown();
  }
});

test('helper memory: a helper that waits on its own helper compacts through its live process; the child\'s report comes after, once', async () => {
  const t = team({ slowMs: 300 });
  t.conv.spawn(t.conv.lead, 'parent', '[[memory 250k]] Count slowly please', undefined);
  const bravo = t.byName('bravo');
  await t.wait('bravo works', () => bravo.status === 'running' && bravo.busy);
  // Its own helper, started during its turn (as spawn_agent would); a background command keeps it going 1.5 s.
  t.conv.spawn(bravo, 'kid', '[[background 1500ms]] Reply with exactly the word KID', undefined);
  await t.wait('bravo waits on its child', () => bravo.status === 'waiting');
  const session = t.backend.sessions.find((s) => s.sessionId === bravo.sessionId)!;
  await t.wait('compacted while waiting', () => session.compactions === 1);
  assert.equal(bravo.status, 'waiting', 'still waiting, same process');
  await t.wait('bravo reports to the lead', () => t.reports('alpha', 'bravo').length === 1, 5000);
  assert.equal(t.reports('bravo', 'charlie').length, 1, 'the child\'s report arrived once');
  const afterReport = session.received.find((m) => /Masthead compacted your memory/.test(t.textOf(m.content)));
  assert.ok(afterReport, 'its next message began with the note');
  assert.match(t.textOf(afterReport!.content), /Still working for you: charlie\.|Your final message is your report to alpha\./);
});

test('helper memory: never mid-turn, never with tidying off, and never more than 3 compactions at once', async () => {
  const t = team();
  for (let i = 0; i < 5; i++) t.conv.spawn(t.conv.lead, `big ${i}`, `[[memory 250k]] Reply with exactly the word W${i}`, undefined);
  await t.wait('5 reports', () => t.reports('alpha').length === 5);
  const helpers = [...t.conv.agents.values()].filter((a) => a !== t.conv.lead);
  let running = 0;
  let most = 0;
  const release: Array<() => void> = [];
  for (const a of helpers) {
    const real = a.compact.bind(a);
    (a as { compact: typeof a.compact }).compact = (o) => {
      running++;
      most = Math.max(most, running);
      return new Promise((r) => release.push(() => void real(o).then((x) => (running--, r(x)))));
    };
  }
  for (const a of helpers) t.conv.message(t.conv.lead, a.name, `Reply with exactly the word NEXT${a.name}`);
  await tick();
  assert.equal(running, 3, 'three compact; the others go straight to work');
  while (release.length) release.shift()!();
  await t.wait('10 reports', () => t.reports('alpha').length === 10);
  assert.equal(most, 3);

  // Mid-turn: the check refuses, and Agent.compact refuses too.
  const u = team({ slowMs: 300 });
  u.conv.spawn(u.conv.lead, 'slow', 'Count slowly please', undefined);
  const b = u.byName('bravo');
  await u.wait('running', () => b.status === 'running' && b.busy);
  b.info.usage.context = 300_000;
  assert.equal((await b.compact()).ok, false);

  // Off: nothing compacts by itself.
  const v = team();
  v.settings.autoCompact = false;
  v.conv.spawn(v.conv.lead, 'big', '[[memory 250k]] Reply with exactly the word ONE', undefined);
  await v.wait('report', () => v.reports('alpha').length === 1);
  v.conv.message(v.conv.lead, 'bravo', 'Reply with exactly the word TWO');
  await v.wait('second report', () => v.reports('alpha').length === 2);
  assert.equal(v.backend.sessions.reduce((n, s) => n + s.compactions, 0), 0);
  assert.equal(v.conv.meta.compactHistory, undefined);
});

test('tidy: the lead\'s program gets a memory window while tidying is automatic; a change relaunches it between turns', async () => {
  const t = team();
  t.conv.userSend('Reply with exactly the word HI', undefined);
  await t.wait('first turn', () => t.conv.lead.status === 'idle' && t.backend.sessions.length === 1);
  assert.equal(t.backend.sessions[0]!.spec.memoryWindow, 285_714);
  t.conv.spawn(t.conv.lead, 'h', 'Reply with exactly the word OK', undefined);
  await t.wait('helper report', () => t.reports('alpha').length === 1);
  const helper = t.backend.sessions.find((s) => s.sessionId === t.byName('bravo').sessionId)!;
  assert.equal(helper.spec.memoryWindow, undefined, 'helpers keep their program\'s own window');
  await t.wait('lead idle', () => t.conv.lead.status === 'idle');
  t.settings.compactTokens = 100_000;
  t.conv.settingsChanged();
  t.conv.userSend('Reply with exactly the word AGAIN', undefined);
  await t.wait('relaunched', () => t.backend.sessions.filter((s) => s.spec.resume === t.conv.lead.sessionId).length === 1);
  assert.equal(t.backend.sessions.find((s) => s.spec.resume === t.conv.lead.sessionId)!.spec.memoryWindow, 142_857);
  await t.wait('idle', () => t.conv.lead.status === 'idle');
  t.conv.setAutoCompact(false);
  t.conv.userSend('Reply with exactly the word OFF', undefined);
  await t.wait('relaunched without a window', () => t.backend.sessions.some((s) => s.spec.resume === t.conv.lead.sessionId && s.spec.memoryWindow === undefined));
});

test('history: done and cancelled runs are kept, at most 20, names capped; read_archive lists the last ones', async () => {
  let h: CompactRun[] | undefined;
  const run = (i: number): CompactRun => ({ at: i, ms: 1000, trigger: 'timer', outcome: 'done', archived: [], compacted: [`a${i}`], failed: [] });
  for (let i = 0; i < 25; i++) h = withRun(h, run(i));
  assert.equal(h!.length, 20);
  assert.equal(h![0]!.at, 5, 'the oldest go first');
  const big = withRun(undefined, { ...run(0), archived: Array.from({ length: 40 }, (_, i) => `x${i}`) });
  assert.equal(big[0]!.archived.length, 31);
  assert.equal(big[0]!.archived.at(-1), '+10 more');

  const t = team();
  await finished(t, 3);
  t.conv.startCompact('');
  t.conv.cancelCompact();
  assert.equal(t.conv.meta.compactHistory!.at(-1)!.outcome, 'cancelled');
  assert.equal(t.conv.meta.compactHistory!.at(-1)!.trigger, 'person');
  t.conv.startCompact('');
  await t.wait('done', () => t.conv.meta.compact?.phase === 'done');
  const last = t.conv.meta.compactHistory!.at(-1)!;
  assert.equal(last.outcome, 'done');
  assert.ok(last.archived.length >= 1);
  const index = t.conv.readArchive(t.conv.lead);
  assert.match(index, /Last tidying runs \(UTC\):\n- \d{4}-\d\d-\d\d \d\d:\d\d, \/compact: cancelled, \d+s\.\n- .*, \/compact: archived \d+/);
});

test('limiter: hands a finished place to the next in line, never more than n at once', async () => {
  const l = new Limiter(2);
  let now = 0;
  let most = 0;
  const job = () => l.run(async () => {
    now++;
    most = Math.max(most, now);
    await tick();
    now--;
  });
  await Promise.all([job(), job(), job(), job(), job()]);
  assert.equal(most, 2);
  assert.equal(l.running, 0);
});
