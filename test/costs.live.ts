// A small real-Claude test: one Haiku session across three separate CLI processes.
// Run with node --import tsx test/costs.live.ts (uses real Claude usage).
import assert from 'node:assert/strict';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { findClaude } from '../server/backends/claude/env.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import { Agent, type AgentHost, type TurnOutcome } from '../server/runtime/agent.ts';
import { defaultSettings } from '../server/settings/settings.ts';

const claude = findClaude();
assert.ok(claude.path, 'Claude Code was not found');
const cwd = mkdtempSync(join(tmpdir(), 'masthead-costs-live-'));
const reported: { id: string; total: number }[] = [];
const outcomes: TurnOutcome[] = [];
let processes = 0;
let failure = '';
const scheduler = new Scheduler(() => 1);
const host: AgentHost = {
  cwd,
  scheduler,
  settings: defaultSettings,
  claudePath: () => claude.path,
  parentName: () => 'alpha',
  tools: () => [],
  agentChanged: () => {},
  itemChanged: () => {},
  draftChanged: () => {},
  rateLimit: () => {},
  askPermission: async () => ({ decision: 'deny' }),
  turnEnded: (_a, outcome) => { outcomes.push(outcome); },
  processLost: (a, message) => { failure = message; scheduler.release(a.tier, a.id); },
  query: (options) => {
    processes++;
    return new Proxy(query(options), {
      get(target, key) {
        if (key === Symbol.asyncIterator) {
          return async function* () {
            for await (const message of target) {
              if (message.type === 'result' && message.subtype === 'success' && !message.is_error && message.num_turns > 0) {
                reported.push({ id: message.session_id, total: message.total_cost_usd });
              }
              yield message;
            }
          };
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  },
};

const a = new Agent({
  id: randomUUID(), convId: 'live-costs', tier: 'sonnet', name: 'bravo', parentId: 'alpha', title: '',
  task: '', status: 'queued', effort: 'low', model: 'claude-haiku-5-5', createdAt: Date.now(),
  usage: { context: 0, contextMax: 1_000_000, output: 0, costUsd: 0, turns: 0 },
}, host, { owesReport: true, seed: 'Reply with only ONE.' });

async function until(what: string, ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (!ready()) {
    assert.ok(!failure, failure);
    assert.ok(Date.now() < deadline, `Timed out waiting for ${what}`);
    await delay(50);
  }
}

try {
  for (const [index, word] of ['ONE', 'TWO', 'THREE'].entries()) {
    if (index === 0) a.start();
    else a.deliver(`Reply with only ${word}.`);
    await until(`turn ${index + 1}`, () => outcomes.length > index);
    const outcome = outcomes[index]!;
    assert.ok(!outcome.error && !outcome.usageLimit && !outcome.interrupted, outcome.error ?? 'The turn did not finish normally');
    const observed = reported[index]!;
    assert.equal(observed.id, reported[0]!.id);
    assert.ok(observed.total > 0);
    assert.ok(Math.abs(a.info.usage.costUsd - observed.total) < 1e-10);
    assert.equal(a.info.usage.turns, index + 1);
    a.end('done');
    await until('process to close', () => !a.hasProcess);
  }
  assert.equal(processes, 3);
  console.log('Passed: two resumes, three processes, one Claude Code session total.');
} finally {
  if (a.hasProcess) a.end('stopped');
  rmSync(cwd, { recursive: true, force: true });
}
