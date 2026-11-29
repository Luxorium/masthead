// Live: Agent.compact() on the real Codex CLI: a finished agent (ended as done, no process) is resumed
// quietly, compacts its memory (thread/compact/start), is closed again, and still remembers. Not part of
// `npm test` (real, small Codex usage). Run: MASTHEAD_CODEX=/usr/bin/codex node --import tsx test/codex-compact.live.ts
// Cheapest model (MASTHEAD_CODEX_MODEL, default gpt-6-luna) at low effort, in a temp folder; every thread
// it creates is deleted afterwards (`codex delete --force <id>`).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Agent, type AgentHost, type TurnOutcome } from '../server/runtime/agent.ts';
import { CodexBackend } from '../server/backends/codex/index.ts';
import type { SessionEvents, SessionSpec } from '../server/backends/types.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import type { Item } from '../shared/protocol.ts';
import { finishWorkFolder } from './workdir.ts';

const model = process.env.MASTHEAD_CODEX_MODEL ?? 'gpt-6-luna';
const codexPath = process.env.MASTHEAD_CODEX || '/usr/bin/codex';
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
let failed = false;
const check = (name: string, ok: boolean) => {
  log(ok ? `PASS ${name}` : `FAIL ${name}`);
  if (!ok) failed = true;
};
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'masthead-codex-compact-')));
// The rebuilt model catalogue goes in a folder of its own, removed at the end.
const dataDir = mkdtempSync(join(tmpdir(), 'masthead-codex-compact-data-'));
const settings = { ...defaultSettings(), permissionMode: 'default' as const };
for (const p of settings.profiles) for (const t of p.tiers) Object.assign(t, { model, effort: 'low' });
const backend = new CodexBackend({ path: codexPath, dataDir });
// Remember every thread, to delete it afterwards.
const created = new Set<string>();
const open = backend.open.bind(backend);
backend.open = (spec: SessionSpec, ev: SessionEvents) =>
  open(spec, new Proxy(ev, { get: (t, k) => (k === 'sessionStarted' ? (id: string) => (created.add(id), t.sessionStarted(id)) : (t as any)[k]) }));
const turns: TurnOutcome[] = [];
const items: Item[] = [];
const statuses: string[] = [];
const sched = new Scheduler(() => 4);
const host: AgentHost = {
  cwd,
  scheduler: sched,
  settings: () => settings,
  claudePath: () => null,
  parentName: () => 'alpha',
  tools: () => [],
  agentChanged: (a) => void (statuses.at(-1) !== a.status && statuses.push(a.status)),
  itemChanged: (_a, i) => void items.push(i),
  draftChanged: () => {},
  rateLimit: () => {},
  askPermission: async () => ({ decision: 'deny', message: 'not in this test' }),
  turnEnded: (_a, o) => void turns.push(o),
  processLost: (_a, m) => log('LOST', m),
  backend: () => backend,
};
const wait = async (what: string, cond: () => boolean, ms = 240_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};
const info = {
  id: randomUUID(), convId: 'c', name: 'bravo', tier: 'sonnet', parentId: 'p', title: '', task: '', status: 'queued',
  model, effort: 'low', createdAt: Date.now(), usage: { context: 0, contextMax: 0, output: 0, costUsd: 0, turns: 0 },
} as never;
let a: Agent | null = null;
try {
  a = new Agent(info, host, { owesReport: true, seed: 'Reply with exactly the word PLUM.' });
  a.start();
  await wait('first turn', () => turns.length === 1);
  log('first turn:', JSON.stringify(turns[0]!.text), 'thread', a.sessionId);
  a.end('done');
  await wait('process gone', () => !a!.hasProcess, 60_000);
  log('ended as done; process gone, status', a.status);
  const before = a.info.usage.context;
  statuses.length = 0;
  const r = await a.compact();
  log('compact:', JSON.stringify(r), 'context', before, '->', a.info.usage.context);
  check('compaction succeeded', r.ok);
  check('it was no turn', turns.length === 1);
  check('the status stayed done', a.status === 'done' && !statuses.includes('running'));
  if (r.ok) {
    check('the summary notice appeared', items.some((i) => i.kind === 'notice' && (i as { text: string }).text === 'Earlier context was summarized to free up space.'));
    await wait('closed again', () => !a!.hasProcess, 30_000);
    check('its slot was given back', sched.running('sonnet') === 0);
    a.deliver('What word did you reply with before? Answer with the word only.');
    await wait('second turn', () => turns.length === 2);
    log('second turn:', JSON.stringify(turns[1]!.text));
    check('it still remembers after compaction', /PLUM/i.test(turns[1]!.text));
  }
  a.end('done');
} catch (e) {
  log('FAILED:', (e as Error).message);
  failed = true;
}
try {
  a?.dispose();
  await new Promise((r) => setTimeout(r, 1500));
  await backend.dispose();
} catch (e) {
  log('cleanup:', (e as Error).message);
}
for (const id of created) {
  try {
    execFileSync(codexPath, ['delete', '--force', id], { stdio: 'ignore', timeout: 30_000 });
    log('deleted thread', id);
  } catch (e) {
    log('could not delete thread', id, (e as Error).message);
  }
}
log(failed ? 'finished WITH FAILURES' : 'finished all passed');
rmSync(dataDir, { recursive: true, force: true });
finishWorkFolder(cwd, failed, log);
process.exit(failed ? 1 : 0);
