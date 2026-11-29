// Agents' systemd scopes (server/service/scopes.ts), with a fake ScopeDeps: nothing here runs systemctl
// or systemd-run, reads /proc or /sys, or signals a process. The fake answers `systemctl list-units` from
// a list of units, matching the glob as systemctl would, and records every other call.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { RunResult } from '../server/service/types.ts';
import {
  AgentScopes,
  GO_SCRIPT,
  KEEP_CHECK_MS,
  KEEP_MS,
  OUTCOME_WAIT_MS,
  RETRY_AFTER_MS,
  STOP_TIMEOUT_S,
  agentKey,
  createAgentScopes,
  idPart,
  instanceId,
  instancePattern,
  listScopes,
  listUnits,
  ownServiceUnit,
  parentPid,
  parseScope,
  scopeDescription,
  scopeName,
  scopeSupport,
  lastScopeDecision,
  strays,
  type RunScope,
  type ScopeDeps,
  type ScopeSettings,
} from '../server/service/scopes.ts';

const INST = 'feed1234';
const SERVICE_CGROUP = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/masthead.service\n';

interface FakeUnit {
  unit: string;
  active: string;
  description?: string;
}

type Script = (cmd: string, args: readonly string[]) => RunResult | undefined;

function globRe(glob: string): RegExp {
  return new RegExp(`^${glob.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
}

function fake(o: { units?: FakeUnit[]; files?: Record<string, string>; script?: Script; exists?: (p: string) => boolean } = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  const timers: Array<{ ms: number; fn: () => void; cleared: boolean }> = [];
  const files: Record<string, string> = { ...(o.files ?? {}) };
  let n = 0;
  const f = {
    clock: 1_000_000,
    units: o.units ?? [],
    script: o.script,
    calls,
    logs,
    sleeps,
    timers,
    files,
    deps: undefined as unknown as ScopeDeps,
  };
  const answer = (cmd: string, args: readonly string[]): RunResult => {
    if (cmd === 'systemctl' && args[1] === 'list-units') {
      const re = globRe(args.at(-1)!);
      const rows = f.units.filter((u) => re.test(u.unit)).map((u) => ({ unit: u.unit, load: 'loaded', active: u.active, sub: u.active === 'active' ? 'running' : 'dead', description: u.description ?? '' }));
      return { status: 0, stdout: JSON.stringify(rows), stderr: '' };
    }
    return f.script?.(cmd, args) ?? { status: 0, stdout: '', stderr: '' };
  };
  f.deps = {
    run: async (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      return answer(cmd, args);
    },
    runSync: (cmd, args) => {
      calls.push(`sync ${cmd} ${args.join(' ')}`);
      return answer(cmd, args);
    },
    readFile: (p) => {
      if (p in files) return files[p]!;
      throw new Error(`ENOENT: ${p}`);
    },
    exists: o.exists ?? ((p) => p === '/sys/fs/cgroup/cgroup.controllers'),
    now: () => f.clock,
    random: () => `abc${String(++n).padStart(3, '0')}`,
    sleep: async (ms) => {
      sleeps.push(ms);
      f.clock += ms;
    },
    every: (ms, fn) => {
      const t = { ms, fn, cleared: false };
      timers.push(t);
      return () => {
        t.cleared = true;
      };
    },
    log: (line) => void logs.push(line),
  };
  return f;
}

type Fake = ReturnType<typeof fake>;

function scopes(f: Fake, s: Partial<ScopeSettings> = {}) {
  const settings: ScopeSettings = { keepAgentProcesses: false, agentMemoryLimitMb: 0, ...s };
  return { sc: new AgentScopes({ instance: INST, service: 'masthead.service', deps: f.deps, settings: () => settings }), settings };
}

/** Lets every queued promise and microtask run (the fake's calls resolve at once). */
const flush = () => new Promise<void>((r) => setImmediate(r));
const stopped = (unit: string) => [`systemctl --user stop ${unit}`, `systemctl --user reset-failed ${unit}`];
const unitOf = (r: { args: string[] }) => r.args.find((a) => a.startsWith('--unit='))!.slice('--unit='.length);

/** Starts a run of an agent's program and returns it with its unit. */
function start(sc: AgentScopes, conv: string, agent: string, name = 'Bravo') {
  const run = sc.forAgent(conv, agent, name) as RunScope;
  const unit = unitOf(run.wrap('claude', ['--print']));
  return { run, unit };
}

// ---- names ----

test('scopes: names: the instance id is 8 hex characters of the data folder, the same each time', () => {
  const id = instanceId('/home/a/.local/share/masthead');
  assert.match(id, /^[0-9a-f]{8}$/);
  assert.equal(id, instanceId('/home/a/.local/share/masthead'));
  assert.equal(id, createHash('sha256').update('/home/a/.local/share/masthead').digest('hex').slice(0, 8));
  assert.notEqual(id, instanceId('/tmp/test-data'), 'another data folder, another instance');
  assert.equal(instancePattern('feed1234'), 'masthead-feed1234-*.scope');
});

test('scopes: names: ids keep letters and digits only; keys, unit names and parsing them back', () => {
  assert.equal(idPart('0b6f2c1e-9a4d-4e2b-8c7a-1d2e3f4a5b6c'), '0b6f2c1e9a4d4e2b8c7a1d2e3f4a5b6c');
  assert.equal(idPart('a.b/c d'), 'abcd');
  assert.equal(idPart('x'.repeat(50)), 'x'.repeat(40), 'at most 40');
  assert.equal(idPart('---'), 'x', 'never empty');
  assert.equal(idPart(''), 'x');
  assert.equal(agentKey('c-1', 'a-2'), 'c1-a2');
  assert.equal(scopeName('feed1234', 'c1-a2', 'ab-c!1'), 'masthead-feed1234-c1-a2-abc1.scope');
  assert.equal(scopeName('feed1234', 'codex', 'abc123'), 'masthead-feed1234-codex-abc123.scope');

  assert.deepEqual(parseScope('feed1234', 'masthead-feed1234-c1-a2-abc123.scope'), { key: 'c1-a2', conv: 'c1' });
  assert.deepEqual(parseScope('feed1234', 'masthead-feed1234-codex-abc123.scope'), { shared: 'codex' });
  assert.deepEqual(parseScope('feed1234', scopeName('feed1234', agentKey('c-1', 'a-2'), 'f00d01')), { key: 'c1-a2', conv: 'c1' }, 'round trip');
  assert.equal(parseScope('feed1234', 'masthead-beef5678-c1-a2-abc123.scope'), null, 'another instance');
  assert.equal(parseScope('feed1234', 'masthead-feed1234-c1-a2-abc123.service'), null, 'not a scope');
  assert.equal(parseScope('feed1234', 'masthead-feed1234-a-b-c-d.scope'), null, 'too many parts');
  assert.equal(parseScope('feed1234', 'masthead-feed1234-only.scope'), null, 'too few parts');
  assert.equal(parseScope('feed1234', 'masthead-feed1234-c1--abc123.scope'), null, 'an empty part');
  assert.equal(parseScope('feed1234', 'masthead-feed1234-c_1-a2-abc123.scope'), null, 'a character outside [A-Za-z0-9]');
  assert.equal(parseScope('feed1234', 'run-u12.scope'), null);
});

test('scopes: names: the description has the agent name (cleaned) and a short chat id, nothing else', () => {
  assert.equal(scopeDescription('Bravo', '0b6f2c1e-9a4d-4e2b-8c7a-1d2e3f4a5b6c'), 'Masthead agent Bravo (chat 0b6f2c1e)');
  assert.equal(scopeDescription('Bravo <x>; $(rm -rf ~)\n', 'c-1'), 'Masthead agent Bravo x rm -rf  (chat c1)');
  assert.equal(scopeDescription('!!!', 'c-1'), 'Masthead agent agent (chat c1)', 'nothing left: "agent"');
  assert.equal(scopeDescription('n'.repeat(60), 'c'), `Masthead agent ${'n'.repeat(40)} (chat c)`);
  // There is no way to pass a chat title or task: only the name and the id.
  assert.equal(scopeDescription.length, 2);
});

// ---- when it applies ----

test('scopes: own service unit: a user service, else null', () => {
  assert.equal(ownServiceUnit(SERVICE_CGROUP), 'masthead.service');
  assert.equal(ownServiceUnit('0::/user.slice/user-1000.slice/user@1000.service/app.slice/run-u12.service'), 'run-u12.service', 'a test server as its own transient unit');
  assert.equal(ownServiceUnit('0::/user.slice/user-1000.slice/user@1000.service/app.slice/masthead@x.service\n'), null, 'a template instance ("@") is not taken');
  assert.equal(ownServiceUnit('0::/system.slice/masthead.service\n'), null, 'a system service');
  assert.equal(ownServiceUnit('0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.scope'), null, 'a scope');
  assert.equal(ownServiceUnit('0::/user.slice/user-1000.slice/session-2.scope'), null, 'a login session');
  assert.equal(ownServiceUnit('0::/user.slice/user-1000.slice/user@1000.service'), null, 'the user manager itself');
  assert.equal(ownServiceUnit('0::/user.slice/user-1000.slice/user@1000.service/user@1000.service'), null, 'never user@….service');
  assert.equal(ownServiceUnit('12:memory:/user.slice\n1:name=systemd:/user.slice/user-1000.slice/user@1000.service/app.slice/masthead.service\n0::/user.slice/user-1000.slice/user@1000.service/app.slice/masthead.service\n'), null, 'hybrid cgroups');
  assert.equal(ownServiceUnit('1:name=systemd:/user.slice/user-1000.slice/user@1000.service/app.slice/masthead.service\n'), null, 'cgroup v1');
  assert.equal(ownServiceUnit(''), null);
});

test('scopes: support: each reason not to, and the probe when everything holds', () => {
  const env = { INVOCATION_ID: 'abc' };
  const support = (o: { platform?: NodeJS.Platform; env?: Record<string, string | undefined>; files?: Record<string, string>; exists?: boolean; probe?: RunResult }) => {
    const f = fake({ files: o.files ?? { '/proc/self/cgroup': SERVICE_CGROUP }, exists: () => o.exists ?? true, script: (cmd) => (cmd === 'systemd-run' ? o.probe : undefined) });
    return { r: scopeSupport(o.platform ?? 'linux', o.env ?? env, f.deps, INST), f };
  };
  for (const p of ['darwin', 'win32'] as const) {
    const { r, f } = support({ platform: p });
    assert.deepEqual(r, { on: false, why: `not used on ${p}` });
    assert.deepEqual([...f.calls], []);
  }
  assert.deepEqual(support({ env: { ...env, MASTHEAD_AGENT_SCOPES: 'off' } }).r, { on: false, why: 'switched off with MASTHEAD_AGENT_SCOPES=off' });
  assert.deepEqual(support({ env: {} }).r, { on: false, why: 'Masthead is not running as a systemd service' });
  // Started from a shell inside some service (it inherits INVOCATION_ID): not the unit's main process.
  assert.deepEqual(support({ env: { ...env, SYSTEMD_EXEC_PID: String(process.pid + 1) } }).r, { on: false, why: 'Masthead was started from inside another service, not as one' });
  assert.equal(support({ env: { ...env, SYSTEMD_EXEC_PID: String(process.pid) } }).r.on, true, 'the main process itself');
  assert.deepEqual(support({ exists: false }).r, { on: false, why: 'the system does not use cgroup v2 only' });
  assert.deepEqual(support({ files: {} }).r, { on: false, why: 'its cgroup cannot be read' });
  assert.deepEqual(support({ files: { '/proc/self/cgroup': '0::/system.slice/masthead.service\n' } }).r, { on: false, why: 'Masthead is not running as a systemd user service on cgroup v2' });
  assert.deepEqual(support({ probe: { status: 1, stdout: '', stderr: 'Failed to connect to bus: No medium found\n' } }).r, { on: false, why: 'systemd-run cannot make a scope here: Failed to connect to bus: No medium found' });
  assert.deepEqual(support({ probe: { status: null, stdout: '', stderr: '' } }).r, { on: false, why: 'systemd-run cannot make a scope here: it could not be started' });
  assert.deepEqual(support({ probe: { status: 2, stdout: '', stderr: '' } }).r, { on: false, why: 'systemd-run cannot make a scope here: exit code 2' });

  const { r, f } = support({});
  assert.deepEqual(r, { on: true, service: 'masthead.service' });
  assert.deepEqual(f.calls, [`sync systemd-run --user --scope --quiet --collect --unit=masthead-${INST}-probe-abc001.scope -- true`]);
});

// ---- the wrapped command ----

test('scopes: wrap: by default bound to the service, OOMPolicy=stop, 3 s to stop, no memory limit; the program comes last', () => {
  const f = fake();
  const { sc } = scopes(f);
  const run = sc.forAgent('chat-1', 'ag-1', 'Bravo')!;
  const w = run.wrap('/usr/bin/claude', ['--print', 'two words']);
  assert.equal(w.command, 'systemd-run');
  assert.deepEqual(w.args, [
    '--user', '--scope', '--quiet',
    `--unit=masthead-${INST}-chat1-ag1-abc001.scope`,
    '--description=Masthead agent Bravo (chat chat1)',
    '-p', 'OOMPolicy=stop',
    '-p', `TimeoutStopSec=${STOP_TIMEOUT_S}`,
    '-p', 'BindsTo=masthead.service',
    '-p', 'After=masthead.service',
    '--', '/bin/sh', '-c', GO_SCRIPT, '/usr/bin/claude', '--print', 'two words',
  ]);
  assert.equal(STOP_TIMEOUT_S, 3);
  assert.equal((run as RunScope).unit, `masthead-${INST}-chat1-ag1-abc001.scope`);
  assert.ok(!w.args.some((a) => a.startsWith('MemoryMax')));
  assert.deepEqual([...f.calls], [], 'wrapping runs nothing');
});

test('scopes: wrap: keeping is not bound to the service; a limit adds MemoryMax and no swap; Codex never gets the limit', () => {
  const f = fake();
  const keep = scopes(f, { keepAgentProcesses: true }).sc.forAgent('c', 'a', 'Alpha')!.wrap('claude', []).args;
  assert.ok(!keep.some((a) => a.startsWith('BindsTo=') || a.startsWith('After=')));
  assert.ok(keep.includes('OOMPolicy=stop') && keep.includes(`TimeoutStopSec=${STOP_TIMEOUT_S}`));

  const { sc, settings } = scopes(fake(), { agentMemoryLimitMb: 2048 });
  const limited = sc.forAgent('c', 'a', 'Alpha')!.wrap('claude', ['-x']).args;
  const props = limited.slice(0, limited.indexOf('--'));
  assert.deepEqual(props.slice(-4), ['-p', 'MemoryMax=2048M', '-p', 'MemorySwapMax=0']);
  assert.deepEqual(limited.slice(limited.indexOf('--')), ['--', '/bin/sh', '-c', GO_SCRIPT, 'claude', '-x']);

  const shared = sc.forShared('codex')!;
  const sw = shared.wrap('codex', ['app-server']);
  assert.equal(unitOf(sw), `masthead-${INST}-codex-abc002.scope`);
  assert.ok(sw.args.includes('--description=Masthead codex (shared by its agents)'));
  assert.ok(!sw.args.some((a) => a.startsWith('MemoryMax') || a.startsWith('MemorySwapMax')), 'the shared app-server has no per-agent limit');
  assert.ok(sw.args.includes('BindsTo=masthead.service'));
  assert.deepEqual(sw.args.slice(sw.args.indexOf('--')), ['--', '/bin/sh', '-c', GO_SCRIPT, 'codex', 'app-server']);

  settings.agentMemoryLimitMb = 1000.9;
  assert.ok(sc.forAgent('c', 'a', 'Alpha')!.wrap('claude', []).args.includes('MemoryMax=1000M'), 'whole megabytes');
});

// ---- lifetimes ----

test('scopes: a program that exits while its agent lives leaves a leftover; the agent ending stops it', async () => {
  const f = fake();
  const { sc } = scopes(f);
  const { run, unit } = start(sc, 'chat-1', 'ag-1');
  run.exited();
  await flush();
  assert.deepEqual([...f.calls], [], 'what it left runs on with the agent');
  sc.agentEnded('chat-1', 'ag-1');
  await flush();
  assert.deepEqual(f.calls, stopped(unit));
  f.calls.length = 0;
  sc.agentEnded('chat-1', 'ag-1');
  sc.agentEnded('chat-9', 'nobody');
  await flush();
  assert.deepEqual([...f.calls], [], 'nothing left to stop; an unknown agent is no error');
});

test('scopes: the agent ending stops its leftovers now, and a still-running program when it exits', async () => {
  const f = fake();
  const { sc } = scopes(f);
  const one = start(sc, 'chat-1', 'ag-1');
  one.run.exited();
  const two = start(sc, 'chat-1', 'ag-1');
  await flush();
  sc.agentEnded('chat-1', 'ag-1');
  await flush();
  assert.deepEqual(f.calls, stopped(one.unit), 'the running program is not stopped by this');
  f.calls.length = 0;
  two.run.exited();
  await flush();
  assert.deepEqual(f.calls, stopped(two.unit));
});

test('scopes: stop() stops the scope at once, then resets it', async () => {
  const f = fake();
  const { sc } = scopes(f);
  const { run, unit } = start(sc, 'chat-1', 'ag-1');
  run.stop();
  await flush();
  assert.deepEqual(f.calls, [`systemctl --user stop ${unit}`, `systemctl --user reset-failed ${unit}`]);
  // Its program then exits, a second stop comes, the agent ends: the stopped scope is not stopped again.
  run.exited();
  run.stop();
  await flush();
  sc.agentEnded('chat-1', 'ag-1');
  await flush();
  assert.deepEqual(f.calls, stopped(unit), 'not a leftover: stopped once');
});

test('scopes: Stop all in a chat stops the leftovers of that chat only', async () => {
  const f = fake();
  const { sc } = scopes(f);
  const a = start(sc, 'chat-1', 'ag-1');
  const b = start(sc, 'chat-1', 'ag-2');
  const other = start(sc, 'chat-2', 'ag-1');
  for (const x of [a, b, other]) x.run.exited();
  const running = start(sc, 'chat-1', 'ag-3');
  await flush();
  sc.conversationStopped('chat-1');
  await flush();
  const stops = f.calls.filter((c) => c.includes(' stop '));
  assert.deepEqual(stops.sort(), [`systemctl --user stop ${a.unit}`, `systemctl --user stop ${b.unit}`].sort());
  assert.ok(!f.calls.some((c) => c.includes(other.unit)), "another chat's leftovers stay");
  assert.ok(!f.calls.some((c) => c.includes(` stop ${running.unit}`)), 'a running program is not stopped (no kill without deps.kill)');
});

test('scopes: deleting a chat stops its leftovers and its running programs, not another chat\'s', async () => {
  const f = fake();
  const { sc } = scopes(f);
  const left = start(sc, 'chat-1', 'ag-1');
  left.run.exited();
  const running = start(sc, 'chat-1', 'ag-2');
  const other = start(sc, 'chat-2', 'ag-1');
  other.run.exited();
  await flush();
  sc.conversationDeleted('chat-1');
  await flush();
  assert.deepEqual(f.calls.filter((c) => c.includes(' stop ')).sort(), [`systemctl --user stop ${left.unit}`, `systemctl --user stop ${running.unit}`].sort());
  assert.ok(!f.calls.some((c) => c.includes(other.unit)));
  assert.ok(f.calls.includes(`systemctl --user reset-failed ${running.unit}`));
});

test('scopes: after shutdown nothing is stopped one by one; by default one stop of the whole instance', async () => {
  const f = fake();
  const { sc } = scopes(f);
  const a = start(sc, 'chat-1', 'ag-1');
  a.run.exited();
  const b = start(sc, 'chat-1', 'ag-2');
  await flush();
  sc.shutdown();
  assert.deepEqual(f.calls, [`sync systemctl --user stop --no-block masthead-${INST}-*.scope`]);
  sc.shutdown();
  sc.agentEnded('chat-1', 'ag-1');
  sc.conversationStopped('chat-1');
  sc.conversationDeleted('chat-1');
  b.run.stop();
  b.run.exited();
  await flush();
  assert.deepEqual(f.calls, [`sync systemctl --user stop --no-block masthead-${INST}-*.scope`], 'once');
  assert.equal(sc.active, false);
  assert.equal(sc.forAgent('chat-1', 'ag-1', 'Bravo'), undefined);
  assert.equal(sc.forShared('codex'), undefined);
});

test('scopes: shutdown with keepAgentProcesses runs nothing', async () => {
  const f = fake();
  const { sc } = scopes(f, { keepAgentProcesses: true });
  const a = start(sc, 'chat-1', 'ag-1');
  a.run.exited();
  const b = start(sc, 'chat-1', 'ag-2');
  await flush();
  sc.shutdown();
  sc.agentEnded('chat-1', 'ag-1');
  b.run.stop();
  b.run.exited();
  await flush();
  assert.deepEqual([...f.calls], []);
});

test('scopes: a failed start is said once; scopes rest for RETRY_AFTER_MS, then are tried again', async () => {
  const f = fake();
  const { sc } = scopes(f);
  const run = sc.forAgent('chat-1', 'ag-1', 'Bravo') as RunScope;
  const firstUnit = unitOf(run.wrap('claude', []));
  run.failed('Failed to start transient scope unit: Access denied\n');
  assert.equal(run.unit, null);
  assert.equal(f.logs.length, 1);
  assert.match(f.logs[0]!, /could not be started in its own systemd scope \(Failed to start transient scope unit: Access denied\); agents start inside Masthead's service for the next 10 minutes/);
  assert.equal(sc.active, false);
  assert.equal(sc.forAgent('chat-1', 'ag-1', 'Bravo'), undefined, 'the old way meanwhile');
  f.clock += RETRY_AFTER_MS - 1;
  assert.equal(sc.active, false);
  f.clock += 1;
  assert.equal(sc.active, true);
  const again = sc.forAgent('chat-1', 'ag-1', 'Bravo')!;
  const secondUnit = unitOf(again.wrap('claude', []));
  again.failed('slow');
  assert.equal(f.logs.length, 1, 'said once');
  assert.equal(sc.active, false);
  // Failed units are stopped even if the manager created a scope before reporting failure.
  sc.agentEnded('chat-1', 'ag-1');
  await flush();
  assert.deepEqual([...f.calls].sort(), [...stopped(firstUnit), ...stopped(secondUnit)].sort());
});

test('scopes: retry failed-start cleanup after an in-flight scope creation', async () => {
  const f = fake();
  const delayed: Array<() => void> = [];
  f.deps.later = (_ms, fn) => delayed.push(fn);
  const { sc } = scopes(f, { keepAgentProcesses: true });
  const { run, unit } = start(sc, 'chat-1', 'ag-1');
  run.failed('timed out');
  await flush();
  assert.deepEqual(f.calls, stopped(unit));
  f.calls.length = 0;
  delayed[0]!();
  await flush();
  assert.deepEqual(f.calls, stopped(unit));
});

// ---- why it ended ----

const showing = (...answers: Array<string | RunResult>): Script => {
  let i = 0;
  return (cmd, args) => {
    if (cmd !== 'systemctl' || args[1] !== 'show') return undefined;
    const a = answers[Math.min(i++, answers.length - 1)]!;
    return typeof a === 'string' ? { status: 0, stdout: a, stderr: '' } : a;
  };
};

test('scopes: outcome: Result=oom-kill is out of memory, with the limit when MemoryMax has one', async () => {
  const f = fake({ script: showing('Result=oom-kill\nActiveState=failed\nControlGroup=\nMemoryMax=2147483648\n') });
  const { sc } = scopes(f);
  assert.deepEqual(await sc.outcome('u.scope'), { outOfMemory: true, limitBytes: 2147483648 });
  assert.deepEqual(f.calls, ['systemctl --user show -p Result -p ActiveState -p ControlGroup -p MemoryMax u.scope']);
  f.script = showing('Result=oom-kill\nActiveState=failed\nControlGroup=\nMemoryMax=infinity\n');
  assert.deepEqual(await sc.outcome('u.scope'), { outOfMemory: true, limitBytes: null });
  assert.deepEqual(await sc.outcome(null), { outOfMemory: false, limitBytes: null }, 'no unit: nothing to ask');
});

test('scopes: outcome: oom_kill in memory.events while the cgroup exists', async () => {
  const cg = '/user.slice/user-1000.slice/user@1000.service/app.slice/u.scope';
  const f = fake({
    script: showing(`Result=success\nActiveState=deactivating\nControlGroup=${cg}\nMemoryMax=536870912\n`),
    files: { [`/sys/fs/cgroup${cg}/memory.events`]: 'low 0\nhigh 0\nmax 12\noom 1\noom_kill 1\noom_group_kill 0\n' },
  });
  const { sc } = scopes(f);
  assert.deepEqual(await sc.outcome('u.scope'), { outOfMemory: true, limitBytes: 536870912 });
  f.files[`/sys/fs/cgroup${cg}/memory.events`] = 'low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\noom_group_kill 0\n';
  f.script = showing(`Result=success\nActiveState=inactive\nControlGroup=${cg}\nMemoryMax=infinity\n`);
  assert.deepEqual(await sc.outcome('u.scope'), { outOfMemory: false, limitBytes: null });
});

test('scopes: outcome: inactive or not found is not out of memory, at once', async () => {
  const f = fake({ script: showing('Result=success\nActiveState=inactive\nControlGroup=\nMemoryMax=infinity\n') });
  const { sc } = scopes(f);
  assert.deepEqual(await sc.outcome('u.scope'), { outOfMemory: false, limitBytes: null });
  f.script = showing('LoadState=not-found\nResult=success\nActiveState=inactive\nControlGroup=\nMemoryMax=infinity\n');
  assert.deepEqual(await sc.outcome('gone.scope'), { outOfMemory: false, limitBytes: null });
  f.script = showing({ status: 1, stdout: '', stderr: 'Failed to connect to bus' });
  assert.deepEqual(await sc.outcome('u.scope'), { outOfMemory: false, limitBytes: null });
  assert.deepEqual(f.sleeps, [], 'no waiting');
  assert.equal(f.calls.length, 3);
});

test('scopes: outcome: while still active it asks again, up to OUTCOME_WAIT_MS', async () => {
  const f = fake({ script: showing('Result=success\nActiveState=active\nControlGroup=\nMemoryMax=infinity\n') });
  const { sc } = scopes(f);
  const t0 = f.clock;
  assert.deepEqual(await sc.outcome('u.scope'), { outOfMemory: false, limitBytes: null });
  assert.ok(f.clock - t0 >= OUTCOME_WAIT_MS);
  assert.ok(f.clock - t0 < OUTCOME_WAIT_MS + 1000, 'not much longer');
  assert.equal(f.calls.length, f.sleeps.length + 1);
  assert.ok(f.sleeps.length >= 2 && f.sleeps.every((ms) => ms > 0));

  // systemd records the kill on the third look.
  f.calls.length = 0;
  f.sleeps.length = 0;
  f.script = showing('Result=success\nActiveState=active\nControlGroup=\nMemoryMax=1073741824\n', 'Result=success\nActiveState=deactivating\nControlGroup=\nMemoryMax=1073741824\n', 'Result=oom-kill\nActiveState=failed\nControlGroup=\nMemoryMax=1073741824\n');
  assert.deepEqual(await sc.outcome('u.scope'), { outOfMemory: true, limitBytes: 1073741824 });
  assert.equal(f.calls.length, 3);
  assert.equal(f.sleeps.length, 2);
});

test('scopes: a run asks for its outcome once, and is stopped only after the answer', async () => {
  const f = fake({ script: showing('Result=success\nActiveState=active\nControlGroup=\nMemoryMax=infinity\n', 'Result=oom-kill\nActiveState=failed\nControlGroup=\nMemoryMax=infinity\n') });
  const { sc } = scopes(f);
  const { run, unit } = start(sc, 'chat-1', 'ag-1');
  sc.agentEnded('chat-1', 'ag-1'); // so its exit stops the scope
  const p = run.outcome();
  assert.equal(run.outcome(), p, 'the same answer');
  run.exited();
  assert.deepEqual(await p, { outOfMemory: true, limitBytes: null });
  await flush();
  const shows = f.calls.filter((c) => c.includes(' show '));
  assert.equal(shows.length, 2);
  assert.deepEqual(f.calls.slice(shows.length), stopped(unit), 'the stop comes after the Result was read');
});

// ---- after a restart ----

const U = {
  kept: `masthead-${INST}-chat1-ag1-aaa111.scope`,
  failed: `masthead-${INST}-chat1-ag2-aaa222.scope`,
  inactive: `masthead-${INST}-chat1-ag3-aaa333.scope`,
  codex: `masthead-${INST}-codex-aaa444.scope`,
  unknown: `masthead-${INST}-chat9-gone-aaa555.scope`,
  foreign: 'masthead-beef5678-chat1-ag1-bbb111.scope',
};
const leftUnits = (): FakeUnit[] => [
  { unit: U.kept, active: 'active', description: 'Masthead agent Alpha (chat chat1)' },
  { unit: U.failed, active: 'failed' },
  { unit: U.inactive, active: 'inactive' },
  { unit: U.codex, active: 'active' },
  { unit: U.unknown, active: 'active' },
  { unit: U.foreign, active: 'active' },
];
const keepable = (k: string) => k === 'chat1-ag1' || k === 'chat1-ag2' || k === 'chat1-ag3';

test('scopes: settling by default: failed ones reset, every live one of this instance stopped', async () => {
  const f = fake({ units: leftUnits() });
  const { sc } = scopes(f);
  assert.deepEqual(sc.settleLeftovers(keepable), { kept: 0, stopped: 3 });
  await flush();
  assert.equal(f.calls[0], `sync systemctl --user list-units --type=scope --all --output=json --no-pager masthead-${INST}-*.scope`);
  assert.deepEqual(f.calls.slice(1).sort(), [`systemctl --user reset-failed ${U.failed}`, ...stopped(U.kept), ...stopped(U.codex), ...stopped(U.unknown)].sort());
  assert.ok(!f.calls.some((c) => c.includes(U.inactive) || c.includes(U.foreign)));
  assert.deepEqual(f.logs, ['Masthead: 0 agent scope(s) from before this start kept, 3 stopped.']);
  assert.deepEqual(f.timers, [], 'nothing kept: no check');
  assert.equal(sc.restartLine('chat-1', 'ag-1', true), '(Masthead restarted: programs you had left running were stopped.)');
  assert.equal(sc.restartLine('chat-1', 'ag-1', false), null);
});

test('scopes: settling with nothing left says nothing', () => {
  const f = fake();
  const { sc } = scopes(f, { keepAgentProcesses: true });
  assert.deepEqual(sc.settleLeftovers(() => true), { kept: 0, stopped: 0 });
  assert.deepEqual(f.logs, []);
});

test('scopes: settling with keepAgentProcesses keeps the scopes of agents that still exist, for KEEP_MS', async () => {
  const f = fake({ units: leftUnits() });
  const { sc } = scopes(f, { keepAgentProcesses: true });
  assert.deepEqual(sc.settleLeftovers(keepable), { kept: 1, stopped: 2 });
  await flush();
  assert.deepEqual(f.calls.slice(1).sort(), [`systemctl --user reset-failed ${U.failed}`, ...stopped(U.codex), ...stopped(U.unknown)].sort(), 'Codex and unknown agents are stopped');
  assert.deepEqual(f.logs, ['Masthead: 1 agent scope(s) from before this start kept, 2 stopped.']);
  assert.equal(sc.restartLine('chat-1', 'ag-1', false), '(Masthead restarted: programs you had left running are still running.)');
  assert.equal(sc.restartLine('chat-1', 'ag-1', true), '(Masthead restarted: programs you had left running are still running.)');
  assert.equal(f.timers.length, 1);
  assert.equal(f.timers[0]!.ms, KEEP_CHECK_MS);

  f.calls.length = 0;
  f.clock += KEEP_MS - 1;
  f.timers[0]!.fn();
  await flush();
  assert.deepEqual([...f.calls], [], 'not yet');
  f.clock += 1;
  f.timers[0]!.fn();
  await flush();
  assert.deepEqual(f.calls, stopped(U.kept), 'not woken within KEEP_MS: stopped');
  assert.equal(sc.restartLine('chat-1', 'ag-1', true), '(Masthead restarted: programs you had left running were stopped.)');
  assert.equal(f.timers[0]!.cleared, true, 'the check ends when nothing is kept');
});

test('scopes: a kept scope of an agent that is woken again lives until the agent ends', async () => {
  const f = fake({ units: leftUnits() });
  const { sc } = scopes(f, { keepAgentProcesses: true });
  sc.settleLeftovers(keepable);
  await flush();
  f.calls.length = 0;
  const run = start(sc, 'chat-1', 'ag-1');
  assert.equal(f.timers[0]!.cleared, true, 'nothing waits on the deadline any more');
  f.clock += KEEP_MS + 1;
  f.timers[0]!.fn(); // a late tick
  await flush();
  assert.deepEqual([...f.calls], []);
  run.run.exited();
  await flush();
  assert.deepEqual([...f.calls], [], 'its next program ending is not the agent ending');
  sc.agentEnded('chat-1', 'ag-1');
  await flush();
  assert.deepEqual(f.calls.filter((c) => c.includes(' stop ')).sort(), [`systemctl --user stop ${U.kept}`, `systemctl --user stop ${run.unit}`].sort());
});

test('scopes: switching keeping off stops what is kept', async () => {
  const f = fake({ units: leftUnits() });
  const { sc, settings } = scopes(f, { keepAgentProcesses: true });
  sc.settleLeftovers(keepable);
  await flush();
  f.calls.length = 0;
  sc.settingsChanged();
  await flush();
  assert.deepEqual([...f.calls], [], 'still on: nothing');
  settings.keepAgentProcesses = false;
  sc.settingsChanged();
  await flush();
  assert.deepEqual(f.calls, stopped(U.kept));
  assert.equal(sc.restartLine('chat-1', 'ag-1', true), '(Masthead restarted: programs you had left running were stopped.)');
});

test('scopes: a new memory limit applies at once to running and leftover scopes, not to Codex', async () => {
  const f = fake();
  const { sc, settings } = scopes(f);
  const left = start(sc, 'chat-1', 'ag-1');
  left.run.exited();
  const running = start(sc, 'chat-1', 'ag-1');
  const codex = sc.forShared('codex')!;
  const codexUnit = unitOf(codex.wrap('codex', ['app-server']));
  await flush();
  sc.settingsChanged();
  await flush();
  assert.deepEqual([...f.calls], [], 'the limit did not change');
  settings.agentMemoryLimitMb = 2048;
  sc.settingsChanged();
  await flush();
  assert.deepEqual(f.calls.sort(), [
    `systemctl --user set-property --runtime ${running.unit} MemoryMax=2048M MemorySwapMax=0`,
    `systemctl --user set-property --runtime ${left.unit} MemoryMax=2048M MemorySwapMax=0`,
  ].sort());
  assert.ok(!f.calls.some((c) => c.includes(codexUnit)));
  f.calls.length = 0;
  sc.settingsChanged();
  await flush();
  assert.deepEqual([...f.calls], [], 'the same again: nothing');
  settings.agentMemoryLimitMb = 0;
  sc.settingsChanged();
  await flush();
  assert.deepEqual(f.calls.sort(), [
    `systemctl --user set-property --runtime ${running.unit} MemoryMax=infinity MemorySwapMax=infinity`,
    `systemctl --user set-property --runtime ${left.unit} MemoryMax=infinity MemorySwapMax=infinity`,
  ].sort());
});

test('scopes: the restart line', () => {
  const f = fake({ units: [{ unit: U.kept, active: 'active' }] });
  const { sc } = scopes(f, { keepAgentProcesses: true });
  sc.settleLeftovers(() => true);
  assert.equal(sc.restartLine('chat-1', 'ag-1', true), '(Masthead restarted: programs you had left running are still running.)');
  assert.equal(sc.restartLine('chat-1', 'ag-2', true), '(Masthead restarted: programs you had left running were stopped.)');
  assert.equal(sc.restartLine('chat-1', 'ag-2', false), null);
});

// ---- stray programs ----

test('scopes: the parent pid from /proc/<pid>/stat, even with spaces and brackets in the name', () => {
  assert.equal(parentPid('4242 (claude) S 1000 4242 4242 0 -1 4194560 ...'), 1000);
  assert.equal(parentPid('77 (my (odd) prog) R 5 77 77 0'), 5);
  assert.equal(parentPid('1 (systemd) S 0 1 1 0'), null, 'no parent');
  assert.equal(parentPid(''), null);
  assert.equal(parentPid('garbage'), null);
});

test('scopes: strays: what descends from the agent program stays; what left it goes', () => {
  const MASTHEAD = 100;
  const USER_MANAGER = 900;
  // 200 the agent program; 201 an MCP server, 202 its browser; 300 a setsid'd daemon (parent: the user manager);
  // 301 that daemon's child (it descends from a stray, not from the program).
  const parents: Record<number, number | null> = { 200: MASTHEAD, 201: 200, 202: 201, 300: USER_MANAGER, 301: 300 };
  const parentOf = (p: number) => parents[p] ?? null;
  assert.deepEqual(strays([200, 201, 202, 300, 301], parentOf, MASTHEAD), [300, 301]);
  assert.deepEqual(strays([202, 201, 300, 200], parentOf, MASTHEAD), [300], 'order of cgroup.procs does not matter');
  assert.deepEqual(strays([200, 201, 202], parentOf, MASTHEAD), []);
  assert.deepEqual(strays([300, 301], parentOf, MASTHEAD), [], 'no agent program: touch nothing');
  const two = (p: number) => (p === 201 ? MASTHEAD : parentOf(p));
  assert.deepEqual(strays([200, 201, 300], two, MASTHEAD), [], 'two candidates: touch nothing');
  assert.deepEqual(strays([], parentOf, MASTHEAD), []);
  // 400 ended between reading cgroup.procs and its /proc/<pid>/stat: its parent cannot be read, so it is left alone.
  assert.deepEqual(strays([200, 201, 400, 300], parentOf, MASTHEAD), [300]);
});

function strayDeps(f: Fake, withKill = true) {
  const kills: string[] = [];
  const later: Array<{ ms: number; fn: () => void }> = [];
  const cg = '/user.slice/user-1000.slice/user@1000.service/app.slice/s.scope';
  f.script = (cmd, args) => (cmd === 'systemctl' && args[1] === 'show' ? { status: 0, stdout: `ControlGroup=${cg}\n`, stderr: '' } : undefined);
  f.files[`/sys/fs/cgroup${cg}/cgroup.procs`] = '200\n201\n202\n300\n';
  f.files['/proc/200/stat'] = '200 (claude) S 100 200 200 0';
  f.files['/proc/201/stat'] = '201 (node) S 200 200 200 0';
  f.files['/proc/202/stat'] = '202 (chromium) S 201 200 200 0';
  f.files['/proc/300/stat'] = '300 (dev server) S 900 300 300 0';
  if (withKill) {
    f.deps.pid = 100;
    f.deps.kill = (pid, sig) => void kills.push(`${pid} ${sig}`);
    f.deps.later = (ms, fn) => void later.push({ ms, fn });
  }
  return { kills, later, cg };
}

test('scopes: stopStrays sends SIGTERM to strays, then SIGKILL to those still in the scope', async () => {
  const f = fake();
  const { kills, later, cg } = strayDeps(f);
  const { sc } = scopes(f);
  assert.deepEqual(await sc.stopStrays('s.scope'), [300]);
  assert.deepEqual(f.calls, ['systemctl --user show -p ControlGroup s.scope']);
  assert.deepEqual(kills, ['300 SIGTERM']);
  assert.equal(later.length, 1);
  assert.equal(later[0]!.ms, STOP_TIMEOUT_S * 1000);
  later[0]!.fn();
  assert.deepEqual(kills, ['300 SIGTERM', '300 SIGKILL'], 'still there');

  // Gone by then: no SIGKILL (its pid may be someone else's now).
  kills.length = 0;
  later.length = 0;
  await sc.stopStrays('s.scope');
  f.files[`/sys/fs/cgroup${cg}/cgroup.procs`] = '200\n201\n202\n';
  later[0]!.fn();
  assert.deepEqual(kills, ['300 SIGTERM']);
  // The scope gone by then: nothing either.
  kills.length = 0;
  later.length = 0;
  f.files[`/sys/fs/cgroup${cg}/cgroup.procs`] = '200\n300\n';
  await sc.stopStrays('s.scope');
  delete f.files[`/sys/fs/cgroup${cg}/cgroup.procs`];
  later[0]!.fn();
  assert.deepEqual(kills, ['300 SIGTERM']);
});

test('scopes: stopStrays does nothing without deps.kill, or when the scope cannot be read', async () => {
  const f = fake();
  strayDeps(f, false);
  const { sc } = scopes(f);
  assert.deepEqual(await sc.stopStrays('s.scope'), []);
  assert.deepEqual([...f.calls], [], 'not even a look');

  const g = fake();
  const { kills, later } = strayDeps(g);
  const { sc: sc2 } = scopes(g);
  g.script = () => ({ status: 1, stdout: '', stderr: 'no bus' });
  assert.deepEqual(await sc2.stopStrays('s.scope'), []);
  g.script = () => ({ status: 0, stdout: 'ControlGroup=\n', stderr: '' });
  assert.deepEqual(await sc2.stopStrays('s.scope'), [], 'no cgroup (gone)');
  g.script = () => ({ status: 0, stdout: 'ControlGroup=/x.scope\n', stderr: '' });
  assert.deepEqual(await sc2.stopStrays('s.scope'), [], 'cgroup.procs unreadable');
  assert.deepEqual([kills, later], [[], []]);
});

test('scopes: Stop all in a chat also stops what its running programs left behind', async () => {
  const f = fake();
  const { kills } = strayDeps(f);
  const { sc } = scopes(f);
  const lead = start(sc, 'chat-1', 'ag-1');
  start(sc, 'chat-2', 'ag-1'); // another chat: not looked at
  sc.conversationStopped('chat-1');
  await flush();
  assert.deepEqual(f.calls, [`systemctl --user show -p ControlGroup ${lead.unit}`]);
  assert.deepEqual(kills, ['300 SIGTERM']);
});

// ---- listing for the doctor ----

test('scopes: list-units rows; nothing when systemctl fails or answers nonsense', () => {
  assert.deepEqual(listUnits({ status: 0, stdout: JSON.stringify([{ unit: 'a.scope', load: 'loaded', active: 'active', sub: 'running', description: 'A' }, { load: 'x' }, { unit: 'b.scope' }]), stderr: '' }), [
    { unit: 'a.scope', active: 'active', sub: 'running', description: 'A' },
    { unit: 'b.scope', active: '', sub: '', description: '' },
  ]);
  assert.deepEqual(listUnits({ status: 1, stdout: '[]', stderr: 'no bus' }), []);
  assert.deepEqual(listUnits({ status: 0, stdout: 'not json', stderr: '' }), []);
  assert.deepEqual(listUnits({ status: 0, stdout: '', stderr: '' }), []);
});

test('scopes: listScopes: live scopes with name, memory (anon) and start, largest first', () => {
  const u = (s: string) => `masthead-${INST}-${s}.scope`;
  const f = fake({
    units: [
      { unit: u('chat1-ag1-a1'), active: 'active', description: 'Masthead agent Alpha (chat chat1)' },
      { unit: u('chat1-ag2-a2'), active: 'active', description: 'Masthead agent Bravo (chat chat1)' },
      { unit: u('codex-a3'), active: 'active', description: 'Masthead codex (shared by its agents)' },
      { unit: u('chat1-ag3-a4'), active: 'inactive', description: 'Masthead agent Gone (chat chat1)' },
      { unit: u('chat2-ag1-a5'), active: 'deactivating', description: 'something else' },
      { unit: 'masthead-beef5678-chat1-ag1-a6.scope', active: 'active', description: 'Masthead agent Other (chat chat1)' },
    ],
    files: {
      '/sys/fs/cgroup/app.slice/a1/memory.stat': 'anon 300\nfile 99999\n',
      '/sys/fs/cgroup/app.slice/a2/memory.stat': 'file 1\nanon 5000\n',
      '/sys/fs/cgroup/app.slice/a3/memory.stat': 'anon 1000\n',
    },
    script: (cmd, args) =>
      args[1] === 'show'
        ? {
            status: 0,
            stdout: [
              `Id=${u('chat1-ag1-a1')}\nControlGroup=/app.slice/a1\nActiveEnterTimestamp=@1764370000\n`,
              `Id=${u('chat1-ag2-a2')}\nControlGroup=/app.slice/a2\nActiveEnterTimestamp=@1764371000\n`,
              `Id=${u('codex-a3')}\nControlGroup=/app.slice/a3\nActiveEnterTimestamp=\n`,
              `Id=${u('chat2-ag1-a5')}\nControlGroup=\nActiveEnterTimestamp=@1764372000\n`,
            ].join('\n'),
            stderr: '',
          }
        : undefined,
  });
  const list = listScopes(f.deps, INST);
  assert.deepEqual(list, [
    { unit: u('chat1-ag2-a2'), name: 'Bravo', description: 'Masthead agent Bravo (chat chat1)', active: 'active', memoryBytes: 5000, since: 1764371000_000 },
    { unit: u('codex-a3'), name: 'Codex', description: 'Masthead codex (shared by its agents)', active: 'active', memoryBytes: 1000, since: null },
    { unit: u('chat1-ag1-a1'), name: 'Alpha', description: 'Masthead agent Alpha (chat chat1)', active: 'active', memoryBytes: 300, since: 1764370000_000 },
    { unit: u('chat2-ag1-a5'), name: u('chat2-ag1-a5'), description: 'something else', active: 'deactivating', memoryBytes: null, since: 1764372000_000 },
  ]);
  assert.deepEqual(f.calls, [
    `sync systemctl --user list-units --type=scope --all --output=json --no-pager masthead-${INST}-*.scope`,
    `sync systemctl --user show --timestamp=unix -p Id -p ControlGroup -p ActiveEnterTimestamp ${u('chat1-ag1-a1')} ${u('chat1-ag2-a2')} ${u('codex-a3')} ${u('chat2-ag1-a5')}`,
  ]);

  const none = fake();
  assert.deepEqual(listScopes(none.deps, INST), []);
  assert.equal(none.calls.length, 1, 'no show when nothing runs');
});

// ---- Masthead's own ----

test('scopes: createAgentScopes is off on macOS and Windows and runs nothing there', () => {
  for (const platform of ['darwin', 'win32'] as const) {
    const f = fake({ units: [{ unit: `masthead-${instanceId('/data')}-c-a-x.scope`, active: 'active' }] });
    assert.equal(createAgentScopes({ platform, env: { INVOCATION_ID: 'x' }, dataDir: '/data', settings: () => ({ keepAgentProcesses: false, agentMemoryLimitMb: 0 }), deps: f.deps }), null);
    assert.deepEqual([...f.calls], []);
    assert.deepEqual(f.logs, []);
  }
});

test('scopes: createAgentScopes on Linux without the service stops or resets what this data folder left, nothing else', async () => {
  const inst = instanceId('/data');
  const mine = `masthead-${inst}-c1-a1-x1.scope`;
  const myFailed = `masthead-${inst}-c1-a2-x2.scope`;
  const other = `masthead-${instanceId('/other')}-c1-a1-x3.scope`;
  const f = fake({ units: [{ unit: mine, active: 'active' }, { unit: myFailed, active: 'failed' }, { unit: other, active: 'active' }] });
  const r = createAgentScopes({ platform: 'linux', env: {}, dataDir: '/data', settings: () => ({ keepAgentProcesses: true, agentMemoryLimitMb: 0 }), deps: f.deps });
  assert.equal(r, null);
  await flush();
  assert.deepEqual(f.calls, [
    `sync systemctl --user list-units --type=scope --all --output=json --no-pager masthead-${inst}-*.scope`,
    `systemctl --user stop ${mine}`,
    `systemctl --user reset-failed ${myFailed}`,
  ]);
  assert.deepEqual(f.logs, ["Masthead: agents run inside Masthead's own process group (Masthead is not running as a systemd service)."]);
});

test('scopes: createAgentScopes as a user service makes the manager, bound to its own unit', () => {
  const f = fake({ files: { '/proc/self/cgroup': SERVICE_CGROUP }, units: [{ unit: `masthead-${instanceId('/data')}-c-a-x.scope`, active: 'active' }] });
  const r = createAgentScopes({ platform: 'linux', env: { INVOCATION_ID: 'x' }, dataDir: '/data', settings: () => ({ keepAgentProcesses: false, agentMemoryLimitMb: 0 }), deps: f.deps });
  assert.ok(r);
  assert.equal(r.instance, instanceId('/data'));
  assert.equal(r.service, 'masthead.service');
  assert.deepEqual(f.calls, [`sync systemd-run --user --scope --quiet --collect --unit=masthead-${instanceId('/data')}-probe-abc001.scope -- true`], 'only the probe; leftovers wait for settleLeftovers');
  assert.deepEqual(f.logs, [`Masthead: each agent runs in its own systemd scope (masthead-${instanceId('/data')}-*.scope), outside masthead.service.`]);
});

test("scopes: the last start's decision from Masthead's own log", () => {
  assert.equal(lastScopeDecision(''), null);
  const log = [
    '2026-11-28T10:00:00.000Z Masthead: each agent runs in its own systemd scope (masthead-abcd1234-*.scope), outside masthead.service.',
    '2026-11-28T10:00:01.000Z Masthead 0.3.0 is running at http://127.0.0.1:7717',
    "2026-11-28T11:00:00.000Z Masthead: agents run inside Masthead's own process group (systemd-run cannot make a scope here: Failed to connect to bus (x)).",
    'not a log line',
  ].join('\n');
  assert.deepEqual(lastScopeDecision(log), { scopes: false, why: 'systemd-run cannot make a scope here: Failed to connect to bus (x)', at: Date.parse('2026-11-28T11:00:00.000Z') });
  assert.deepEqual(lastScopeDecision(log.split('\n').slice(0, 2).join('\n')), { scopes: true, why: null, at: Date.parse('2026-11-28T10:00:00.000Z') });
});
