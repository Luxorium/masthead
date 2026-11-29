// 0.3.0 waiting (docs/plans/0.3.0/waiting-and-limits.md §1 and §4b): the wait tool (`wait_for_news`) and parking, on
// the fake backend. The wait's timer is a manual one the tests fire themselves, so nothing here sleeps
// for the length of a wait; the fake's own turns take a few milliseconds of real time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeBackend, type FakeSession } from '../server/backends/fake/index.ts';
import type { SessionEvents } from '../server/backends/types.ts';
import { Conversation, type ConversationHost } from '../server/core/conversation.ts';
import { RESUME_NOTE } from '../server/core/machine.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import type { Agent } from '../server/runtime/agent.ts';
import { defaultSettings, tierLimit } from '../server/settings/settings.ts';
import type { Item, Settings } from '../shared/protocol.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, cond: () => boolean, ms = 4000): Promise<void> {
  const end = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(3);
  }
}

const WAIT30 = 'Call the tool wait_for_news with input {"seconds": 30}';
/** A task that makes the fake agent start a helper with `task`. */
const spawnTask = (title: string, task: string) => `Call the tool spawn_agent with input ${JSON.stringify({ title, task })}`;

/** Wall clock for the conversation, `every` for its 30 s tick, and `after` timers fired by hand (the waits). */
function manualClock() {
  const c = { t: Date.now(), tick: null as null | (() => void) };
  const timers: Array<{ ms: number; fn: () => void; done: boolean }> = [];
  const clock = {
    now: () => c.t,
    every: (_ms: number, fn: () => void) => {
      c.tick = fn;
      return () => {
        if (c.tick === fn) c.tick = null;
      };
    },
    after: (ms: number, fn: () => void) => {
      const tm = { ms, fn, done: false };
      timers.push(tm);
      return () => void (tm.done = true);
    },
  };
  const pending = () => timers.filter((t) => !t.done);
  return {
    c,
    clock,
    pending,
    /** Fires the oldest pending timer (the wait that began first). */
    fireNext() {
      const tm = pending()[0];
      assert.ok(tm, 'a wait timer to fire');
      tm.done = true;
      tm.fn();
    },
    fireAll() {
      for (const tm of pending()) {
        tm.done = true;
        tm.fn();
      }
    },
    advance(ms: number) {
      c.t += ms;
    },
  };
}

type Clock = ReturnType<typeof manualClock>;

/** A host on the fake backend with a manual clock; tier limits from `limits`, else the settings. */
function makeHost(o: { limits?: Record<string, number>; stepMs?: number; slowMs?: number; clock?: Clock } = {}) {
  const backend = new FakeBackend({ stepMs: o.stepMs ?? 0, slowMs: o.slowMs ?? 50 });
  const settings: Settings = defaultSettings();
  const limits = new Map<string, number>(Object.entries(o.limits ?? {}));
  const scheduler = new Scheduler((t) => limits.get(t) ?? tierLimit(settings, t));
  const items: Array<{ agent: string; item: Item }> = [];
  /** Every status an agent showed, in order, as "name:status". */
  const log: string[] = [];
  const shown = new Map<string, string>();
  const clock = o.clock ?? manualClock();
  const host: ConversationHost = {
    scheduler,
    settings: () => settings,
    claudePath: () => null,
    agentChanged(_c, a) {
      if (shown.get(a.id) !== a.status) {
        shown.set(a.id, a.status);
        log.push(`${a.name}:${a.status}`);
      }
    },
    itemChanged(_c, a, item) {
      items.push({ agent: a.name, item });
    },
    draftChanged() {},
    metaChanged() {},
    rateLimit() {},
    askPermission: async () => ({ decision: 'allow' }) as never,
    cancelPermissions() {},
    backend: () => backend,
    clock: clock.clock,
  };
  return { host, backend, settings, limits, scheduler, items, log, clock };
}

/** Records every call of `wait_for_news` and what it returned (tools bind conv.wait when a process starts). */
function captureWaits(conv: Conversation) {
  const calls: Array<{ agent: string; seconds: number; result?: string }> = [];
  const orig = conv.wait.bind(conv);
  conv.wait = async (agent: Agent, seconds: number) => {
    const rec: { agent: string; seconds: number; result?: string } = { agent: agent.name, seconds };
    calls.push(rec);
    const r = await orig(agent, seconds);
    rec.result = r;
    return r;
  };
  return calls;
}

function wrap(h: ReturnType<typeof makeHost>, conv: Conversation) {
  const waits = captureWaits(conv);
  const beganStep = new Set<string>();
  const stepStarted = conv.stepStarted.bind(conv);
  conv.stepStarted = (agent) => {
    stepStarted(agent);
    beganStep.add(agent.id);
  };
  const byName = (name: string): Agent => {
    const a = [...conv.agents.values()].find((x) => x.name === name);
    assert.ok(a, `an agent named ${name}`);
    return a;
  };
  const has = (name: string) => [...conv.agents.values()].some((x) => x.name === name);
  /** What `name`'s n-th wait returned (undefined while it is still waiting). */
  const result = (name: string, n = 0) => waits.filter((w) => w.agent === name)[n]?.result;
  /** The fake sessions an agent ran in, oldest first. */
  const sessionsOf = (a: Agent): FakeSession[] => h.backend.sessions.filter((s) => s.sessionId !== null && s.sessionId === a.sessionId);
  const notices = (agent: string) => h.items.filter((x) => x.agent === agent && x.item.kind === 'notice').map((x) => (x.item as { text: string }).text);
  /** Nothing held, parked or queued on these tiers (no slot left behind). */
  const empty = (...tiers: string[]) => {
    for (const t of tiers) {
      assert.equal(h.scheduler.running(t), 0, `${t}: nobody holds a place`);
      assert.equal(h.scheduler.parked(t), 0, `${t}: nobody parked`);
      assert.equal(h.scheduler.queued(t), 0, `${t}: nobody queued`);
    }
  };
  return { ...h, conv, waits, beganStep, byName, has, result, sessionsOf, notices, empty };
}

function rig(o: Parameters<typeof makeHost>[0] & { setup?: (s: Settings) => void } = {}) {
  const h = makeHost(o);
  o.setup?.(h.settings);
  return wrap(h, Conversation.create(h.host, '/tmp'));
}

/** The agent's process dies at the usage limit, as Claude Code's does (a rejected limit, then the exit). */
function dieAtLimit(r: ReturnType<typeof rig>, agent: Agent, seconds = 60) {
  const s = r.sessionsOf(agent).at(-1) as unknown as { ev: SessionEvents; dead: boolean; end(): void };
  s.dead = true;
  s.ev.rateLimit({ status: 'rejected', type: 'five_hour', utilization: 1, resetsAt: Math.floor(r.clock.c.t / 1000) + seconds });
  s.ev.exited({ failure: "You've hit your usage limit.", apiError: 'rate_limit' });
  s.end();
}

// ---- the wait tool ----

test('wait: a message from another agent, a child\'s report and the person writing each end it early, saying which', async () => {
  // A message from another agent.
  {
    const r = rig();
    r.conv.spawn(r.conv.lead, 'Waiter', WAIT30, undefined);
    const bravo = r.byName('bravo');
    await until('bravo waits', () => bravo.info.waitUntil !== undefined);
    assert.match(r.conv.message(r.conv.lead, 'bravo', 'The build is green.'), /^Delivered to "bravo"/);
    await until('its wait ends', () => r.result('bravo') !== undefined);
    assert.equal(r.result('bravo'), 'A message from "alpha" arrived.');
    r.conv.shutdown();
  }
  // A report from a child it started.
  {
    const r = rig();
    r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
    const bravo = r.byName('bravo');
    await until('charlie waits', () => r.has('charlie') && r.byName('charlie').info.waitUntil !== undefined && bravo.status === 'waiting');
    r.conv.message(r.conv.lead, 'bravo', WAIT30);
    await until('bravo waits too', () => bravo.info.waitUntil !== undefined);
    r.clock.fireNext(); // charlie's wait began first: it ends, charlie reports
    await until('bravo\'s wait ends', () => r.result('bravo') !== undefined);
    assert.equal(r.result('charlie'), 'Waited 30 s; nothing arrived.');
    assert.equal(r.result('bravo'), 'A report from "charlie" arrived.');
    r.conv.shutdown();
  }
  // The person writing to it.
  {
    const r = rig();
    r.conv.spawn(r.conv.lead, 'Waiter', WAIT30, undefined);
    const bravo = r.byName('bravo');
    await until('bravo waits', () => bravo.info.waitUntil !== undefined);
    r.conv.userSend('Stop waiting, please.', undefined, bravo.id);
    await until('its wait ends', () => r.result('bravo') !== undefined);
    assert.equal(r.result('bravo'), 'The person wrote to you.');
    r.conv.shutdown();
  }
});

test('wait: returns at once when delivery follows the start of the step in the same millisecond', async (t) => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  // Each fake step starts after 80 ms: the message arrives between the start of the turn and the wait call.
  const r = rig({ stepMs: 80 });
  r.conv.spawn(r.conv.lead, 'Waiter', WAIT30, undefined);
  const bravo = r.byName('bravo');
  await until('bravo\'s step began', () => r.beganStep.has(bravo.id));
  assert.equal(r.waits.length, 0, 'it has not called wait yet');
  r.conv.message(r.conv.lead, 'bravo', 'Here is the answer you need.');
  await until('the wait returns', () => r.result('bravo') !== undefined);
  assert.equal(r.result('bravo'), 'A message from "alpha" arrived before you called wait_for_news.');
  assert.equal(bravo.info.waitUntil, undefined, 'it never showed as waiting');
  assert.equal(r.clock.pending().length, 0, 'no timer was started');
  r.conv.shutdown();
});

test('wait: the timer ends it with "nothing arrived"; waitUntil is set meanwhile and list_agents shows it', async () => {
  const r = rig();
  r.conv.spawn(r.conv.lead, 'Waiter', WAIT30, undefined);
  const bravo = r.byName('bravo');
  await until('bravo waits', () => bravo.info.waitUntil !== undefined);
  assert.equal(bravo.info.waitUntil, r.clock.c.t + 30_000);
  assert.equal(r.waits[0]!.seconds, 30);
  assert.match(r.conv.list(r.conv.lead), /^- bravo: [^\n]*waiting \(wait_for_news\) until \d{1,2}:\d{2}/m);
  r.clock.fireNext();
  await until('the wait returns', () => r.result('bravo') !== undefined);
  assert.equal(r.result('bravo'), 'Waited 30 s; nothing arrived.');
  await until('waitUntil cleared', () => bravo.info.waitUntil === undefined);
  await until('bravo finishes', () => bravo.status === 'done');
  r.empty('opus');
  r.conv.shutdown();
});

test('wait: a message that starts a new step is already read by that step', async (t) => {
  const r = rig();
  t.after(() => r.conv.shutdown());
  r.conv.userSend('Reply with exactly the word READY', undefined);
  await until('the existing lead session is idle', () => r.conv.lead.hasProcess && r.conv.lead.status === 'idle');
  r.conv.userSend(WAIT30, undefined);
  await until('the lead waits', () => r.conv.lead.info.waitUntil !== undefined);
  assert.equal(r.result('alpha'), undefined, 'the tool did not wake on the prompt that called it');
  r.clock.fireNext();
  await until('the tool returns', () => r.result('alpha') !== undefined);
  assert.equal(r.result('alpha'), 'Waited 30 s; nothing arrived.');
});

test('wait: the run clock stops during a wait (a helper working as long is stopped)', async () => {
  const r = rig({ slowMs: 400, setup: (s) => void (s.maxRunMinutes = 1) });
  r.conv.spawn(r.conv.lead, 'Waiter', WAIT30, undefined);
  r.conv.spawn(r.conv.lead, 'Worker', 'Count slowly', undefined);
  const bravo = r.byName('bravo');
  const charlie = r.byName('charlie');
  await until('bravo waits, charlie works', () => bravo.info.waitUntil !== undefined && charlie.status === 'running' && r.beganStep.has(charlie.id));
  r.clock.advance(3 * 60_000);
  r.conv.tick();
  assert.equal(charlie.status, 'stopped', 'working for 3 minutes passes the 1-minute limit');
  assert.ok(bravo.live, 'waiting for 3 minutes does not');
  assert.notEqual(bravo.status, 'stopped');
  assert.equal(r.result('bravo'), undefined, 'still waiting');
  r.conv.shutdown();
});

test('wait: stop_agent during a wait settles the wait, clears waitUntil and stops the agent', async () => {
  const r = rig();
  r.conv.spawn(r.conv.lead, 'Waiter', WAIT30, undefined);
  const bravo = r.byName('bravo');
  await until('bravo waits', () => bravo.info.waitUntil !== undefined);
  assert.match(r.conv.stop(r.conv.lead, 'bravo'), /^Stopped "bravo"/);
  await until('the wait settles', () => r.result('bravo') !== undefined);
  assert.equal(r.result('bravo'), 'The wait was cancelled.');
  assert.equal(bravo.info.waitUntil, undefined);
  assert.equal(bravo.status, 'stopped');
  assert.equal(r.clock.pending().length, 0, 'its timer is gone');
  r.empty('opus');
  r.conv.shutdown();
});

test('wait: interrupting the lead ends its wait without waiting for the backend turn to end', async () => {
  const r = rig();
  r.conv.userSend(WAIT30, undefined);
  await until('the lead waits', () => r.conv.lead.info.waitUntil !== undefined);
  await r.conv.interruptLead();
  assert.equal(r.conv.lead.info.waitUntil, undefined);
  assert.equal(r.clock.pending().length, 0, 'its timer is gone');
  await until('the tool returns', () => r.result('alpha') !== undefined);
  assert.equal(r.result('alpha'), 'The wait was cancelled.');
  await until('the lead is idle', () => r.conv.lead.status === 'idle');
  r.conv.shutdown();
});

test('wait: a process lost at the usage limit during a wait pauses the agent and never leaves it showing the wait', async () => {
  const r = rig();
  r.conv.spawn(r.conv.lead, 'Waiter', WAIT30, undefined);
  const bravo = r.byName('bravo');
  await until('bravo waits', () => bravo.info.waitUntil !== undefined);
  dieAtLimit(r, bravo);
  await until('paused', () => bravo.info.pausedUntil !== undefined);
  assert.equal(bravo.info.waitUntil, undefined, 'no longer shown waiting until a time');
  assert.equal(bravo.status, 'waiting', 'paused at the limit');
  assert.equal(bravo.parked, false);
  assert.equal(bravo.info.parked, undefined);
  await until('the wait settles', () => r.result('bravo') !== undefined);
  assert.equal(r.result('bravo'), 'The wait was cancelled.');
  assert.equal(r.clock.pending().length, 0);
  r.empty('opus');
  // After the reset it resumes in a new process, which gets the note.
  r.clock.advance(2 * 60_000);
  r.conv.tick();
  await until('resumed with the note', () => r.sessionsOf(bravo).some((s) => s.received.some((m) => String(m.content) === RESUME_NOTE)));
  assert.equal(bravo.info.pausedUntil, undefined);
  r.conv.shutdown();
});

test('wait: a restart during a wait clears it; the helper reads stopped by a restart, the lead is told; a lead mid-wait is marked cut', async () => {
  const r = rig();
  r.conv.spawn(r.conv.lead, 'Waiter', WAIT30, undefined);
  const bravo = r.byName('bravo');
  await until('bravo waits', () => bravo.info.waitUntil !== undefined && bravo.parked);
  const saved = JSON.parse(JSON.stringify(r.conv.toStored()));
  const savedBravo = saved.agents.find((a: { info: { name: string } }) => a.info.name === 'bravo');
  assert.ok(savedBravo.info.waitUntil !== undefined && savedBravo.info.parked === true, 'what was saved shows the wait');
  for (const a of r.conv.agents.values()) a.dispose(); // the server dies
  const h2 = makeHost();
  const again = wrap(h2, Conversation.restore(h2.host, saved));
  const b2 = again.byName('bravo');
  assert.equal(b2.status, 'stopped');
  assert.equal(b2.info.waitUntil, undefined);
  assert.equal(b2.info.parked, undefined);
  assert.match(again.conv.list(again.conv.lead), /- bravo: [^\n]*stopped by a restart/i);
  await until('the lead is told', () => again.notices('alpha').some((t) => /restart/i.test(t) && /bravo/.test(t)));
  again.conv.shutdown();

  // The lead itself inside a wait when the server dies.
  const l = rig();
  l.conv.userSend(WAIT30, undefined);
  await until('the lead waits', () => l.conv.lead.info.waitUntil !== undefined);
  assert.equal(l.conv.lead.parked, false);
  const savedLead = JSON.parse(JSON.stringify(l.conv.toStored()));
  for (const a of l.conv.agents.values()) a.dispose();
  const h3 = makeHost();
  const back = Conversation.restore(h3.host, savedLead);
  assert.equal(back.meta.leadCut, true, 'the lead was cut off mid-turn');
  assert.equal(back.lead.info.waitUntil, undefined);
  assert.equal(back.lead.status, 'idle');
  back.shutdown();
});

test('wait: a parked helper whose wait ends while its level is full returns only once it has its place back', async () => {
  const r = rig({ limits: { opus: 1 } });
  r.conv.spawn(r.conv.lead, 'First', WAIT30, undefined);
  const bravo = r.byName('bravo');
  await until('bravo waits, parked', () => bravo.info.waitUntil !== undefined && bravo.parked);
  assert.equal(r.scheduler.running('opus'), 0, 'its place is free');
  r.conv.spawn(r.conv.lead, 'Second', WAIT30, undefined);
  const charlie = r.byName('charlie');
  await until('charlie waits holding the place', () => charlie.info.waitUntil !== undefined);
  assert.equal(charlie.parked, false, 'the parked cap (1) is reached');
  assert.equal(r.scheduler.running('opus'), 1);
  r.clock.fireNext(); // bravo's timer
  await until('bravo asks for its place', () => bravo.status === 'queued');
  await sleep(20);
  assert.equal(r.result('bravo'), undefined, 'the tool has not returned: bravo has no place');
  assert.match(await r.conv.wait(bravo, 30), /already waiting/);
  assert.equal(r.scheduler.queued('opus'), 1);
  r.conv.stop(r.conv.lead, 'charlie'); // frees the place
  await until('bravo\'s wait returns', () => r.result('bravo') !== undefined);
  assert.equal(r.result('bravo'), 'Waited 30 s; nothing arrived.');
  assert.equal(bravo.parked, false);
  await until('bravo finishes', () => bravo.status === 'done');
  r.empty('opus');
  r.conv.shutdown();
});

test('wait: a helper losing its process while queued to reclaim a place drops the request', async () => {
  const r = rig({ limits: { opus: 1 } });
  r.conv.spawn(r.conv.lead, 'First', WAIT30, undefined);
  const bravo = r.byName('bravo');
  await until('bravo waits, parked', () => bravo.info.waitUntil !== undefined && bravo.parked);
  r.conv.spawn(r.conv.lead, 'Second', WAIT30, undefined);
  await until('charlie waits holding his place', () => r.byName('charlie').info.waitUntil !== undefined);
  r.clock.fireNext(); // bravo's timer
  await until('bravo queues to reclaim its place', () => bravo.status === 'queued');
  dieAtLimit(r, bravo);
  await until('the wait cancels', () => r.result('bravo') !== undefined);
  assert.equal(r.result('bravo'), 'The wait was cancelled.');
  assert.equal(r.scheduler.queued('opus'), 0);
  r.conv.stop(r.conv.lead, 'charlie');
  r.empty('opus');
  r.conv.shutdown();
});

// ---- parking ----

test('parking: a helper waiting on its own child gives its place back, and a queued newcomer of its level starts', async () => {
  const r = rig({ limits: { opus: 1 } });
  r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
  r.conv.spawn(r.conv.lead, 'Newcomer', 'Reply with exactly the word NEW', undefined);
  const bravo = r.byName('bravo');
  const charlie = r.byName('charlie');
  assert.equal(charlie.status, 'queued', 'the only place is bravo\'s');
  await until('bravo parks', () => bravo.parked);
  assert.equal(bravo.status, 'waiting');
  assert.equal(bravo.info.parked, true);
  assert.equal(r.scheduler.isParked('opus', bravo.id), true);
  await until('the newcomer ran', () => charlie.status === 'done');
  assert.equal(r.scheduler.running('opus'), 0, 'bravo holds no place while it waits');
  assert.equal(r.scheduler.parked('opus'), 1);
  assert.match(r.conv.list(r.conv.lead), /Places for Opus 5\.5 agents: 0 of \d+ working, 1 waiting without one \(all chats\)\./);
  r.conv.shutdown();
});

test('parking: when the child reports, the parked parent gets its place before a newcomer queued earlier', async () => {
  const r = rig({ limits: { opus: 1 } });
  r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
  const bravo = r.byName('bravo');
  await until('bravo parks, charlie waits', () => bravo.parked && r.has('charlie') && r.byName('charlie').info.waitUntil !== undefined);
  r.conv.spawn(r.conv.lead, 'Holder', WAIT30, undefined); // takes the free place and keeps it (parked cap reached)
  const delta = r.byName('delta');
  await until('delta waits holding the place', () => delta.info.waitUntil !== undefined);
  r.conv.spawn(r.conv.lead, 'Newcomer', 'Reply with exactly the word NEW', undefined);
  const echo = r.byName('echo');
  assert.equal(echo.status, 'queued');
  r.clock.fireNext(); // charlie's wait: it reports to bravo
  await until('bravo asks for its place back', () => bravo.status === 'queued');
  const q = r.scheduler.snapshot().queue.filter((w) => w.tier === 'opus');
  assert.deepEqual(q.map((w) => [w.id, w.resume]), [[bravo.id, true], [echo.id, false]], 'the parent goes first');
  const mark = r.log.length;
  r.clock.fireNext(); // delta's wait: delta finishes and frees the place
  await until('everyone done', () => [bravo, delta, echo].every((a) => a.status === 'done'));
  const after = r.log.slice(mark);
  const bravoRan = after.indexOf('bravo:running');
  const echoRan = after.indexOf('echo:running');
  assert.ok(bravoRan >= 0 && echoRan > bravoRan, `bravo before echo: ${after.join(', ')}`);
  r.empty('opus', 'sonnet');
  r.conv.shutdown();
});

test('parking: no deadlock when every working agent waits on a child; newcomers fill in and everything finishes', async () => {
  const r = rig({ limits: { opus: 2 } });
  r.conv.spawn(r.conv.lead, 'P1', spawnTask('C1', WAIT30), undefined);
  r.conv.spawn(r.conv.lead, 'P2', spawnTask('C2', WAIT30), undefined);
  r.conv.spawn(r.conv.lead, 'N1', 'Reply with exactly the word ONE', undefined);
  r.conv.spawn(r.conv.lead, 'N2', 'Reply with exactly the word TWO', undefined);
  const [bravo, charlie, delta, echo] = ['bravo', 'charlie', 'delta', 'echo'].map(r.byName);
  assert.deepEqual([delta!.status, echo!.status], ['queued', 'queued']);
  await until('the newcomers ran while the parents waited', () => delta!.status === 'done' && echo!.status === 'done');
  assert.ok(bravo!.parked && charlie!.parked, 'both parents parked');
  await until('both children wait', () => r.clock.pending().length === 2);
  r.clock.fireAll();
  await until('everything done', () => [...r.conv.agents.values()].every((a) => a === r.conv.lead || a.status === 'done'));
  r.empty('opus', 'sonnet');
  r.conv.shutdown();
});

test('parking: at most as many parked as the level\'s limit; past that a waiting agent keeps its place', async () => {
  const r = rig({ limits: { opus: 1 } });
  r.conv.spawn(r.conv.lead, 'P1', spawnTask('C1', WAIT30), undefined);
  const bravo = r.byName('bravo');
  await until('bravo parks', () => bravo.parked);
  r.conv.spawn(r.conv.lead, 'P2', spawnTask('C2', WAIT30), undefined);
  const delta = r.byName('delta'); // charlie is bravo's child
  await until('delta waits on its child', () => delta.status === 'waiting' && r.clock.pending().length === 2);
  assert.equal(delta.parked, false);
  assert.equal(delta.info.parked, undefined);
  assert.equal(r.scheduler.running('opus'), 1, 'delta keeps its place');
  assert.equal(r.scheduler.parked('opus'), 1, 'one parked: the cap');
  r.conv.shutdown();
});

test('parking: stop_agent and stop all on a parked agent leave no place held or parked', async () => {
  {
    const r = rig({ limits: { opus: 1 } });
    r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
    const bravo = r.byName('bravo');
    await until('bravo parks', () => bravo.parked && r.clock.pending().length === 1);
    assert.match(r.conv.stop(r.conv.lead, 'bravo'), /^Stopped "bravo"/);
    assert.equal(bravo.status, 'stopped');
    assert.equal(r.byName('charlie').status, 'stopped');
    assert.equal(bravo.info.parked, undefined);
    r.empty('opus', 'sonnet');
    r.conv.shutdown();
  }
  {
    const r = rig({ limits: { opus: 1 } });
    r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
    const bravo = r.byName('bravo');
    await until('bravo parks', () => bravo.parked && r.clock.pending().length === 1);
    r.conv.stopAll();
    assert.equal(bravo.status, 'stopped');
    assert.equal(r.byName('charlie').status, 'stopped');
    r.empty('opus', 'sonnet');
    r.conv.shutdown();
  }
});

test('parking: the run clock is stopped while parked', async () => {
  const r = rig({ limits: { opus: 1 }, setup: (s) => void (s.maxRunMinutes = 1) });
  r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
  const bravo = r.byName('bravo');
  await until('bravo parks', () => bravo.parked && r.clock.pending().length === 1);
  r.clock.advance(3 * 60_000);
  r.conv.tick();
  assert.equal(bravo.status, 'waiting');
  assert.ok(bravo.parked);
  assert.ok(r.byName('charlie').live, 'nor the child inside wait');
  r.conv.shutdown();
});

test('parking: a parked agent woken into the usage limit pauses, then resumes with a place', async () => {
  const r = rig({ limits: { opus: 1 } });
  r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
  const bravo = r.byName('bravo');
  await until('bravo parks', () => bravo.parked && r.clock.pending().length === 1);
  r.conv.message(r.conv.lead, 'bravo', '[[limit 60s]]');
  await until('paused', () => bravo.info.pausedUntil !== undefined);
  assert.equal(bravo.parked, false);
  assert.equal(r.scheduler.running('opus'), 0, 'a pause gives the place back');
  assert.equal(r.scheduler.parked('opus'), 0, 'and it is not parked');
  const mark = r.log.length;
  r.clock.advance(2 * 60_000);
  r.conv.tick();
  await until('resumed with the note', () => r.sessionsOf(bravo).some((s) => s.received.some((m) => String(m.content) === RESUME_NOTE)));
  await until('its turn over, still waiting on charlie', () => bravo.status === 'waiting' && bravo.info.pausedUntil === undefined);
  assert.ok(r.log.slice(mark).includes('bravo:running'), `it worked again: ${r.log.slice(mark).join(', ')}`);
  await until('parked again', () => bravo.parked);
  r.clock.fireAll();
  await until('bravo done', () => bravo.status === 'done');
  r.empty('opus', 'sonnet');
  r.conv.shutdown();
});

test('parking: after a restart a parked agent is stopped and no longer parked', async () => {
  const r = rig({ limits: { opus: 1 } });
  r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
  const bravo = r.byName('bravo');
  await until('bravo parks', () => bravo.parked && r.clock.pending().length === 1);
  const saved = JSON.parse(JSON.stringify(r.conv.toStored()));
  for (const a of r.conv.agents.values()) a.dispose();
  const h2 = makeHost({ limits: { opus: 1 } });
  const again = wrap(h2, Conversation.restore(h2.host, saved));
  const b2 = again.byName('bravo');
  assert.equal(b2.status, 'stopped');
  assert.equal(b2.parked, false);
  assert.equal(b2.info.parked, undefined);
  assert.equal(again.byName('charlie').status, 'stopped');
  assert.equal(again.byName('charlie').info.waitUntil, undefined);
  again.empty('opus', 'sonnet');
  again.conv.shutdown();
});

test('parking: tidying compacts a parked helper quietly in a place of its own, then it parks again', async () => {
  const r = rig({ limits: { opus: 1 } });
  r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
  const bravo = r.byName('bravo');
  await until('bravo parks', () => bravo.parked && r.clock.pending().length === 1);
  const mark = r.log.length;
  r.conv.startCompact('');
  await until('tidied', () => r.conv.meta.compact?.phase === 'done', 6000);
  const session = r.sessionsOf(bravo).at(-1)!;
  assert.equal(session.compactions, 1, 'bravo compacted');
  assert.ok(bravo.parked, 'and gave its place back again');
  assert.equal(bravo.status, 'waiting');
  assert.ok(!r.log.slice(mark).includes('bravo:queued'), `quietly: ${r.log.slice(mark).join(', ')}`);
  assert.equal(r.scheduler.running('opus'), 0);
  r.conv.shutdown();
});

test('parking: tidying skips a parked helper when its tier is full and never adds a slot request', async (t) => {
  const r = rig({ limits: { opus: 1 } });
  t.after(() => r.conv.shutdown());
  r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
  const bravo = r.byName('bravo');
  await until('bravo parks', () => bravo.parked && r.clock.pending().length === 1);
  r.conv.spawn(r.conv.lead, 'Occupied', WAIT30, undefined);
  const occupant = r.byName('delta');
  await until('occupant holds the one place', () => occupant.info.waitUntil !== undefined && r.scheduler.running('opus') === 1);
  r.conv.startCompact('');
  await until('tidy finishes without a place opening', () => r.conv.meta.compact?.phase === 'done');
  assert.equal(r.sessionsOf(bravo).at(-1)?.compactions, 0);
  assert.ok(bravo.parked);
  assert.equal(r.scheduler.queued('opus'), 0);
  assert.match(r.conv.meta.compact?.failed.find((entry) => entry.name === 'bravo')?.why ?? '', /No free place/);
});

test('parking: the lead is never parked, waiting on helpers or inside wait', async () => {
  const r = rig();
  r.conv.userSend(spawnTask('Helper', WAIT30), undefined);
  await until('the lead waits on bravo', () => r.has('bravo') && r.conv.lead.status === 'waiting' && r.byName('bravo').info.waitUntil !== undefined);
  assert.equal(r.conv.lead.parked, false);
  assert.equal(r.conv.lead.info.parked, undefined);
  r.conv.userSend(WAIT30, undefined);
  await until('the lead in wait', () => r.conv.lead.info.waitUntil !== undefined);
  assert.equal(r.conv.lead.parked, false);
  assert.equal(r.scheduler.parked('lead'), 0);
  r.clock.fireAll();
  r.conv.shutdown();
});

test('parking: with parkWhileWaiting off nobody parks', async () => {
  const r = rig({ limits: { opus: 1 }, setup: (s) => void (s.parkWhileWaiting = false) });
  r.conv.spawn(r.conv.lead, 'Parent', spawnTask('Child', WAIT30), undefined);
  const bravo = r.byName('bravo');
  await until('bravo waits on its child, which waits', () => bravo.status === 'waiting' && r.has('charlie') && r.byName('charlie').info.waitUntil !== undefined);
  await sleep(20);
  assert.equal(bravo.parked, false);
  assert.equal(r.byName('charlie').parked, false, 'not inside wait either');
  assert.equal(r.scheduler.running('opus'), 1);
  assert.equal(r.scheduler.running('sonnet'), 1);
  assert.equal(r.scheduler.parked('opus') + r.scheduler.parked('sonnet'), 0);
  r.conv.shutdown();
});

test('scheduler: park is refused for an unlimited level, without a place and at the cap; the queue lists agents asking back first', async () => {
  const limit = new Map<string, number>([['opus', 1]]);
  const s = new Scheduler((t) => limit.get(t) ?? Infinity);
  // Unlimited levels: the lead, and any level the limit function calls unlimited.
  await s.acquire('lead', 'L', 'c');
  assert.equal(s.park('lead', 'L'), false);
  await s.acquire('team:0', 'T', 'c');
  assert.equal(s.park('team:0', 'T'), false);
  // No place held.
  assert.equal(s.park('opus', 'nobody'), false);
  // One parked per place at most.
  await s.acquire('opus', 'a', 'p');
  assert.equal(s.park('opus', 'a'), true);
  assert.equal(s.park('opus', 'a'), false, 'already parked');
  await s.acquire('opus', 'b', 'p');
  assert.equal(s.running('opus'), 1);
  assert.equal(s.park('opus', 'b'), false, 'the cap: one parked for a limit of one');
  // A newcomer queues, then the parked one asks back: it is listed (and served) first.
  const granted: string[] = [];
  void s.acquire('opus', 'c', 'p').then(() => granted.push('c'));
  void s.acquire('opus', 'a', 'p').then(() => granted.push('a'));
  const snap = s.snapshot();
  assert.deepEqual(snap.queue.map((w) => [w.id, w.resume]), [['a', true], ['c', false]]);
  assert.deepEqual(snap.tiers.find((t) => t.tier === 'opus'), { tier: 'opus', limit: 1, working: 1, queued: 2, parked: 0 });
  assert.equal(snap.tiers.find((t) => t.tier === 'lead')!.limit, -1);
  s.release('opus', 'b');
  await sleep(0);
  assert.deepEqual(granted, ['a']);
  s.release('opus', 'a');
  await sleep(0);
  assert.deepEqual(granted, ['a', 'c']);
  // Releasing a parked agent forgets it.
  assert.equal(s.park('opus', 'c'), true);
  s.release('opus', 'c');
  assert.equal(s.parked('opus'), 0);
  assert.equal(s.running('opus'), 0);
});
