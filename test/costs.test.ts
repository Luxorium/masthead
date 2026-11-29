// Costs and tokens counted once however often an agent is resumed (0.3.0). Claude Code's total_cost_usd
// is a running total that a resumed session goes on from (sdk.d.ts; seen live with 2.1.332), so the
// stand-in below keeps one total per session across processes, as Claude Code saves it with the session.
// 0.2.1 added every process's total again: the figures it would have shown are noted per test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Options, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { Agent, type AgentHost, type TurnOutcome } from '../server/runtime/agent.ts';
import { storedMeter, UsageMeter } from '../server/runtime/meter.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import { App } from '../server/app/app.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import type { Conversation } from '../server/core/conversation.ts';
import type { AgentInfo, AgentUsage } from '../shared/protocol.ts';

const usage = (over: Partial<AgentUsage> = {}): AgentUsage => ({ context: 0, contextMax: 1, output: 0, costUsd: 0, turns: 0, ...over });
/** Cents, so sums compare exactly. */
const cents = (usd: number) => Math.round(usd * 100);

// ---- the meter on its own ----

test('meter: growth is added; a stale lower total is ignored; a zero after a total is ignored', () => {
  const u = usage();
  const m = new UsageMeter({}, 's1');
  m.apply(u, 'cost', 0.1);
  m.apply(u, 'cost', 0.25);
  assert.equal(cents(u.costUsd), 25, 'growth within a process');
  m.apply(u, 'cost', 0.25);
  assert.equal(cents(u.costUsd), 25, 'the same total again adds nothing');
  m.apply(u, 'cost', 0.4);
  assert.equal(cents(u.costUsd), 40, 'a resumed process goes on from the saved total: only the growth');
  m.apply(u, 'cost', 0);
  assert.equal(cents(u.costUsd), 40, 'a zeroed result (crash, failed start) says nothing');
  m.apply(u, 'cost', 0.45);
  assert.equal(cents(u.costUsd), 45, 'and the next real total is counted from before it');
  m.apply(u, 'cost', 0.05);
  assert.equal(cents(u.costUsd), 45, 'keep the high-water mark on the same id');
  assert.deepEqual(m.stored, { cost: 0.45 });
  m.sessionStarted('s2');
  m.apply(u, 'cost', 0.6);
  assert.equal(cents(u.costUsd), 105, 'all of the new session counts, even when its first total is larger');
});

test('meter: another session id counts from zero; output totals work the same way', () => {
  const u = usage({ output: 100 });
  const m = new UsageMeter({ output: 100 }, 's1');
  m.apply(u, 'output', 150);
  assert.equal(u.output, 150);
  m.sessionStarted('s1');
  m.apply(u, 'output', 170);
  assert.equal(u.output, 170, 'the same session goes on');
  m.sessionStarted('s2');
  m.apply(u, 'output', 30);
  assert.equal(u.output, 200, "a new session's first total is all new");
  assert.deepEqual(m.stored, { output: 30 });
});

test('meter: a figure saved before 0.3.0 stays marked and only new deltas are added', () => {
  const u = usage({ costUsd: 2000.38, turns: 54, costOld: true });
  const m = new UsageMeter(null, 's1');
  assert.equal(m.stored, undefined, 'nothing to store while it holds the old figure');
  m.apply(u, 'cost', 0);
  assert.equal(u.costUsd, 2000.38, 'a zero never replaces it');
  m.apply(u, 'cost', 62.85);
  assert.equal(u.costUsd, 2000.38);
  assert.equal(u.costOld, true);
  m.apply(u, 'cost', 63);
  assert.equal(cents(u.costUsd), 200053, 'counted the new way from then on');
  assert.deepEqual(m.stored, { cost: 63 });
});

test('meter: a pre-0.3.0 agent that starts another session keeps its figure and adds the new one', () => {
  const u = usage({ costUsd: 5, turns: 3, costOld: true });
  const m = new UsageMeter(null, 's1');
  m.sessionStarted('s2');
  m.apply(u, 'cost', 0.5);
  assert.equal(cents(u.costUsd), 550);
  assert.equal(u.costOld, true, 'the old part is still the old figure');
});

test('meter: stored data is read defensively', () => {
  assert.equal(storedMeter(undefined), null, 'absent: saved before 0.3.0');
  assert.equal(storedMeter('x'), null);
  assert.equal(storedMeter([1]), null);
  assert.deepEqual(storedMeter({}), {});
  assert.deepEqual(storedMeter({ cost: 1.5, output: -3, extra: 1 }), { cost: 1.5 });
  assert.deepEqual(storedMeter({ cost: Number.NaN, output: 7 }), { output: 7 });
});

// ---- the runtime with Claude Code's adapter and a stand-in that keeps totals per session ----

/** Claude Code as far as costs go: one running total per session, saved at each result and resumed from. */
class Claude {
  /** The total each session saved (what a resumed process starts from). */
  readonly saved = new Map<string, number>();
  readonly processes: Proc[] = [];
  /** USD per turn and per compaction. */
  turnCost = 0.25;
  compactCost = 0.5;
  /** The next resumed process first reports a background command that the stop ended (num_turns 0). */
  noticeOnResume = false;

  query = (({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    const p = new Proc(this, prompt, options);
    this.processes.push(p);
    return p.q;
  }) as unknown as AgentHost['query'];
}

class Proc {
  private out: unknown[] = [];
  private wake: (() => void) | null = null;
  private ended = false;
  readonly session: string;
  private total: number;
  /** A message whose turn the test keeps running (no result) until it ends the process. */
  hold = false;
  readonly q: Query;

  constructor(
    private cc: Claude,
    prompt: AsyncIterable<SDKUserMessage>,
    options: Options,
  ) {
    this.session = options.resume ?? `session-${cc.processes.length + 1}`;
    // A resumed session goes on from the total it saved.
    this.total = cc.saved.get(this.session) ?? 0;
    if (options.resume && cc.noticeOnResume) {
      cc.noticeOnResume = false;
      this.say({ type: 'system', subtype: 'init', session_id: this.session, capabilities: ['interrupt_receipt_v1'] });
      this.say({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, total_cost_usd: this.total, origin: { kind: 'task-notification' } });
    }
    void (async () => {
      for await (const m of prompt) this.answer(m);
      this.end();
    })();
    const self = this;
    this.q = {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (self.out.length > 0) yield self.out.shift();
          if (self.ended) return;
          await new Promise<void>((r) => (self.wake = r));
          self.wake = null;
        }
      },
      close: () => self.end(),
      interrupt: async () => {},
      applyFlagSettings: async () => {},
      setModel: async () => {},
      setPermissionMode: async (mode: string) => ({ mode }),
      getContextUsage: async () => ({ totalTokens: 1234, maxTokens: 200_000 }),
    } as unknown as Query;
  }

  private answer(m: SDKUserMessage): void {
    const uuid = m.uuid as string;
    const text = typeof m.message.content === 'string' ? m.message.content : '';
    if (text === '/compact') {
      this.say({ type: 'system', subtype: 'init', session_id: this.session, capabilities: ['interrupt_receipt_v1'] });
      this.say({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 5000, post_tokens: 900 } });
      this.total += this.cc.compactCost;
      this.save();
      this.say({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, local_command: 'compact', total_cost_usd: this.total, user_message_uuids: [uuid] });
      return;
    }
    this.say({ type: 'system', subtype: 'init', session_id: this.session, capabilities: ['interrupt_receipt_v1'] });
    this.say({ type: 'stream_event', event: { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } } });
    this.say({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 2 } } });
    this.say({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 5 } } });
    if (this.hold) return; // cut off before its result: its cost is never reported (or saved)
    this.total += this.cc.turnCost;
    this.save();
    this.say({ type: 'result', subtype: 'success', is_error: false, result: `answer to ${text}`, num_turns: 1, total_cost_usd: this.total, user_message_uuids: [uuid] });
  }

  private save(): void {
    this.cc.saved.set(this.session, this.total);
  }
  private say(m: Record<string, unknown>): void {
    this.out.push(m);
    this.wake?.();
  }
  end(): void {
    this.ended = true;
    this.wake?.();
  }
}

function info(over: Partial<AgentInfo> = {}): AgentInfo {
  return { id: randomUUID(), convId: 'conv', name: 'bravo', tier: 'sonnet', parentId: 'parent', title: '', task: 'task', status: 'queued', model: 'claude-sonnet-5-5', effort: 'low', createdAt: 1, usage: usage(), ...over };
}

function host(cc: Claude) {
  const turns: TurnOutcome[] = [];
  const scheduler = new Scheduler(() => 5);
  const h: AgentHost = {
    cwd: '/tmp',
    scheduler,
    settings: defaultSettings,
    claudePath: () => '/usr/bin/false',
    parentName: () => 'alpha',
    tools: () => [],
    agentChanged: () => {},
    itemChanged: () => {},
    draftChanged: () => {},
    rateLimit: () => {},
    askPermission: async () => ({ decision: 'allow' }),
    turnEnded: (_a, outcome) => void turns.push(outcome),
    backgroundIdle: () => {},
    processLost: (a) => scheduler.release(a.tier, a.id),
    query: cc.query,
  };
  return { h, turns };
}

async function until(cond: () => boolean): Promise<void> {
  const end = Date.now() + 3000;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2));
  }
}

/** A message, its turn to the end, and the process closed as when the agent finishes (done). */
async function wake(a: Agent, turns: TurnOutcome[], text: string): Promise<void> {
  const n = turns.length;
  a.deliver(text);
  await until(() => turns.length > n);
  a.end('done');
  await until(() => !a.hasProcess);
}

/** A finished agent that is woken `times` more times: each wake is a new process resuming the session. */
async function resumed(times: number) {
  const cc = new Claude();
  const { h, turns } = host(cc);
  const a = new Agent(info(), h, { owesReport: true, seed: 'task' });
  a.start();
  await until(() => turns.length === 1);
  a.end('done');
  await until(() => !a.hasProcess);
  for (let i = 0; i < times; i++) await wake(a, turns, `more ${i}`);
  return { a, cc, turns };
}

test('costs: an agent resumed once costs the sum of its turns (0.2.1 showed 0.25 + 0.50 = 0.75)', async () => {
  const { a, cc } = await resumed(1);
  assert.equal(cc.processes.length, 2);
  assert.equal(cents(a.info.usage.costUsd), 50);
  assert.equal(a.info.usage.turns, 2);
  assert.equal(a.info.usage.output, 10, 'cumulative deltas within a request count once');
});

test('costs: resumed twice (0.2.1: 0.25 + 0.50 + 0.75 = 1.50)', async () => {
  const { a, cc } = await resumed(2);
  assert.equal(cc.processes.length, 3);
  assert.equal(cents(a.info.usage.costUsd), 75);
  assert.equal(a.info.usage.turns, 3);
});

test('costs: resumed 40 times equals Claude Code\'s own total (0.2.1: about 20 times as much)', async () => {
  const { a, cc } = await resumed(40);
  assert.equal(cc.processes.length, 41);
  assert.equal(cents(a.info.usage.costUsd), cents(cc.saved.get('session-1')!));
  assert.equal(cents(a.info.usage.costUsd), 41 * 25);
  assert.equal(a.info.usage.turns, 41);
});

test('costs: a restart in between keeps counting once (the meter is stored with the agent)', async () => {
  const { a, cc } = await resumed(1);
  // As Conversation.toStored / restore do: through JSON, then a new Agent in a new app.
  const stored = JSON.parse(JSON.stringify({ info: a.info, sessionId: a.sessionId, meter: a.meterStored }));
  assert.deepEqual(stored.meter, { cost: 0.5 });
  const { h, turns } = host(cc);
  const b = new Agent(stored.info, h, { sessionId: stored.sessionId, meter: storedMeter(stored.meter) });
  assert.equal(b.info.usage.costOld, undefined, 'counted the new way: no mark');
  await wake(b, turns, 'after the restart');
  await wake(b, turns, 'and again');
  assert.equal(cents(b.info.usage.costUsd), 100, 'four turns of 0.25');
  assert.equal(cents(b.info.usage.costUsd), cents(cc.saved.get('session-1')!));
  assert.equal(b.info.usage.turns, 4);
});

test('costs: a compaction in between (its own process, quietly) is counted once and is no turn', async () => {
  const { a, cc } = await resumed(1);
  const r = await a.compact();
  assert.deepEqual(r, { ok: true });
  await until(() => !a.hasProcess);
  assert.equal(cc.processes.length, 3, 'the compaction resumed the session in its own process');
  assert.equal(cents(a.info.usage.costUsd), 100, 'two turns and the compaction');
  assert.equal(a.info.usage.turns, 2, 'a compaction is no turn for Claude Code');
  const n = a.info.usage.turns;
  a.deliver('after compacting');
  await until(() => a.info.usage.turns > n);
  a.end('done');
  await until(() => !a.hasProcess);
  assert.equal(cents(a.info.usage.costUsd), 125);
  assert.equal(cents(a.info.usage.costUsd), cents(cc.saved.get('session-1')!));
});

test('costs: an interrupted turn is still marked incomplete, and later resumes count once', async () => {
  const { a, cc } = await resumed(1);
  a.deliver('a long job');
  await until(() => a.status === 'running' && cc.processes.length === 3);
  // This process never answers the message: it is stopped mid-turn.
  cc.processes[2]!.hold = true;
  a.deliver('slow');
  await until(() => a.info.usage.output >= 20);
  a.end('stopped');
  await until(() => !a.hasProcess);
  assert.equal(a.info.usage.costPartial, true, '0.2.1 behaviour kept: the cut-off turn\'s cost never came');
  const before = a.info.usage.costUsd;
  const n = a.info.usage.turns;
  a.deliver('go on');
  await until(() => a.info.usage.turns > n);
  a.end('done');
  await until(() => !a.hasProcess);
  assert.equal(cents(a.info.usage.costUsd - before), 25, 'only the new turn is added');
  assert.equal(cents(a.info.usage.costUsd), cents(cc.saved.get('session-1')!));
  assert.equal(a.info.usage.costPartial, true);
});

test('turns: a resume that only reports a stopped background command (num_turns 0) is no turn', async () => {
  const { a, cc, turns } = await resumed(1);
  cc.noticeOnResume = true;
  await wake(a, turns, 'back again');
  assert.equal(turns.at(-1)!.text, 'answer to back again');
  assert.equal(a.info.usage.turns, 3, 'the notice is not counted; the turn for the message is');
  assert.equal(cents(a.info.usage.costUsd), 75);
});

test('costs: a session that went missing starts again from zero; its old cost stays', async () => {
  const { a } = await resumed(1);
  // As startFresh does when Claude Code lost the session: no session to resume, so a new one begins.
  a.sessionId = null;
  const n = a.info.usage.turns;
  a.deliver('fresh');
  await until(() => a.info.usage.turns > n);
  a.end('done');
  await until(() => !a.hasProcess);
  assert.notEqual(a.sessionId, 'session-1');
  assert.equal(cents(a.info.usage.costUsd), 75, "the old session's 0.50 plus the new one's 0.25");
});

// ---- data saved by 0.2.1 ----

test('stored 0.2.1 chat (real Claude Code, two restarts): its inflated cost loads marked, survives saving, and the next run preserves it as uncertain', async () => {
  // test/fixtures/v0.2.1-costs/README.md: stored 0.00389976 after three processes; the session's real total was 0.00189397.
  const fixtures = join(import.meta.dirname, 'fixtures', 'v0.2.1-costs', 'conversations');
  const dir = mkdtempSync(join(tmpdir(), 'mh-costs-021-'));
  cpSync(fixtures, join(dir, 'conversations'), { recursive: true });
  const registry = new BackendRegistry({ env: { MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1' } });
  const app = new App({ store: new Store(join(dir, 'conversations')), settingsFile: join(dir, 's.json'), settings: defaultSettings(), registry, scratchRoot: null });
  const convs = (app as unknown as { conversations: Map<string, Conversation> }).conversations;
  assert.equal(convs.size, readdirSync(fixtures).length, 'every 0.2.1 chat loads');
  const conv = [...convs.values()][0]!;
  const loaded = conv.lead.info.usage;
  assert.equal(loaded.costUsd, 0.00389976, 'the old figure is kept until the program reports');
  assert.equal(loaded.costOld, true, 'marked: may be too high');
  assert.match(conv.list(conv.lead), /\$0\.00 \(may be too high\)/);
  const saved = conv.toStored().agents.find((a) => a.info.parentId === null)!;
  assert.equal(saved.meter, undefined, 'saving it again does not pretend it was counted the new way');
  app.shutdown();

  // The next run: Claude Code resumes the session from the total it saved.
  const cc = new Claude();
  const { h, turns } = host(cc);
  const agent = new Agent(structuredClone(saved.info), h, { sessionId: saved.sessionId, meter: storedMeter(saved.meter) });
  assert.equal(agent.info.usage.costOld, true);
  const real = 0.00189397;
  cc.saved.set(saved.sessionId!, real);
  cc.turnCost = 0.0002;
  await wake(agent, turns, 'and now');
  assert.equal(agent.info.usage.costOld, true);
  assert.equal(agent.info.usage.costUsd, 0.00389976, 'one current-session total cannot reconstruct lifetime usage');
  assert.equal(agent.info.usage.turns, 4);
  assert.deepEqual(storedMeter(agent.meterStored), { cost: real + 0.0002 });
});
