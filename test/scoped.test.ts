// Starting an agent program in its scope (server/backends/scoped.ts) and why a program ended
// (server/backends/exitreason.ts). Fake TreeDeps and a fake ProcessScope: nothing is spawned or signalled.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, type Readable } from 'node:stream';
import { test } from 'node:test';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { GO_SCRIPT } from '../server/service/scopes.ts';
import type { TreeDeps } from '../server/backends/proctree.ts';
import { SCOPE_START_MS, SERVICE_VARS, startProgram, withoutServiceVars } from '../server/backends/scoped.ts';
import { exitReason, formatLimit } from '../server/backends/exitreason.ts';
import type { ProcessScope } from '../server/backends/types.ts';

type FakeChild = ChildProcess & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; fd3: PassThrough; exit(code: number | null, signal?: NodeJS.Signals | null): void };

function fakeChild(pid: number | undefined): FakeChild {
  const c = new EventEmitter() as EventEmitter & Record<string, any>;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const fd3 = new PassThrough();
  Object.assign(c, { pid, exitCode: null, signalCode: null, killed: false, stdin, stdout, stderr, fd3, stdio: [stdin, stdout, stderr, fd3] });
  c.kill = (sig?: string) => ((c.killedWith = sig ?? 'SIGTERM'), true);
  c.exit = (code: number | null, signal: NodeJS.Signals | null = null) => {
    c.exitCode = code;
    c.signalCode = signal;
    c.emit('exit', code, signal);
  };
  return c as unknown as FakeChild;
}

function deps(children: FakeChild[]) {
  const kills: string[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const spawned: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
  const d: TreeDeps = {
    platform: 'linux',
    spawn: (command, args, options) => {
      spawned.push({ command, args, options });
      const c = children.shift();
      if (!c) throw new Error('spawn ENOENT');
      return c;
    },
    kill: (pid, sig) => void kills.push(`kill ${pid} ${sig}`),
    execFile: (_f, _a, cb) => cb(null),
    setTimeout: (fn, ms) => void timers.push({ fn, ms }),
  };
  return { d, kills, timers, spawned };
}

function fakeScope() {
  const calls: string[] = [];
  const scope: ProcessScope = {
    wrap: (command, args) => (calls.push(`wrap ${command} ${args.join(' ')}`), { command: 'systemd-run', args: ['--user', '--scope', '--', '/bin/sh', '-c', 'GO', command, ...args] }),
    failed: (why) => void calls.push(`failed ${why}`),
    stop: () => void calls.push('stop'),
    exited: () => void calls.push('exited'),
    outcome: async () => ({ outOfMemory: false, limitBytes: null }),
  };
  return { scope, calls };
}

function collect(s: Pick<Readable, 'on'> | null | undefined) {
  const got = { text: '' };
  s!.on('data', (d: Buffer | string) => (got.text += String(d)));
  return got;
}

function exits(c: ChildProcess) {
  const seen: Array<[number | null, string | null]> = [];
  c.on('exit', (code, signal) => seen.push([code, signal]));
  return seen;
}

const tick = () => new Promise<void>((r) => setImmediate(r));
const OPTS = (): SpawnOptions => ({ cwd: '/work', env: { PATH: '/bin' }, stdio: ['pipe', 'pipe', 'pipe'] });

test('scope wrapper waits for acknowledgement and never starts after its control pipe closes', async () => {
  if (process.platform === 'win32') return;
  const child = spawn('/bin/sh', ['-c', GO_SCRIPT, '/bin/sh', '-c', 'printf started'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  const control = child.stdio[3] as PassThrough;
  const out = collect(child.stdout);
  await new Promise<void>((resolve) => control.once('data', () => resolve()));
  assert.equal(out.text, '', 'the program has not started before acknowledgement');
  control.end();
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
  assert.notEqual(code, 0);
  assert.equal(out.text, '', 'closing the control pipe cannot launch the program');
});

test('scope wrapper starts its program only after acknowledgement', async () => {
  if (process.platform === 'win32') return;
  const child = spawn('/bin/sh', ['-c', GO_SCRIPT, '/bin/sh', '-c', 'printf started'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  const control = child.stdio[3] as PassThrough;
  const out = collect(child.stdout);
  await new Promise<void>((resolve) => control.once('data', () => resolve()));
  assert.equal(out.text, '');
  control.end('go\n');
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
  assert.equal(code, 0);
  assert.equal(out.text, 'started');
});

test('scoped start: without a scope it is exactly spawnTree, and stop is killTree', () => {
  const child = fakeChild(4242);
  const { d, kills, spawned } = deps([child]);
  const opts = OPTS();
  const st = startProgram('claude', ['--print'], opts, undefined, d);
  assert.equal(st.child, child, 'the process itself, no stand-in');
  assert.deepEqual(spawned, [{ command: 'claude', args: ['--print'], options: { ...opts, windowsHide: true, detached: true } }]);
  st.stop();
  assert.deepEqual(kills, ['kill -4242 SIGTERM']);
});

test('scoped start: systemd-run with four pipes; nothing reaches the program before "go"; then it is the program', async () => {
  const a = fakeChild(5001);
  const { d, spawned, timers } = deps([a]);
  const { scope, calls } = fakeScope();
  const opts = OPTS();
  const st = startProgram('claude', ['--print'], opts, scope, d);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0]!.command, 'systemd-run');
  assert.deepEqual(spawned[0]!.args, ['--user', '--scope', '--', '/bin/sh', '-c', 'GO', 'claude', '--print']);
  assert.deepEqual(spawned[0]!.options, { ...opts, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], windowsHide: true, detached: true });
  assert.deepEqual(calls, ['wrap claude --print']);
  assert.equal(timers.length, 1);
  assert.equal(timers[0]!.ms, SCOPE_START_MS);

  const child = st.child;
  const toProgram = collect(a.stdin);
  const out = collect(child.stdout);
  const err = collect(child.stderr);
  const ended = exits(child);
  child.stdin!.write('first message\n');
  a.stderr!.write('a word from systemd-run\n');
  await tick();
  assert.equal(toProgram.text, '', 'held until the scope exists');
  assert.equal(child.pid, undefined);
  assert.equal(err.text, '');

  a.fd3.write('go');
  await tick();
  assert.equal(child.pid, 5001);
  assert.equal(toProgram.text, 'first message\n', 'what was written before "go" arrives now');
  assert.equal(err.text, 'a word from systemd-run\n', 'early stderr is passed on');
  child.stdin!.write('second\n');
  a.stdout!.write('{"type":"system"}\n');
  a.stderr!.write('later\n');
  await tick();
  assert.equal(toProgram.text, 'first message\nsecond\n');
  assert.equal(out.text, '{"type":"system"}\n');
  assert.equal(err.text, 'a word from systemd-run\nlater\n');

  timers[0]!.fn(); // the start timeout after "go": nothing
  assert.equal(spawned.length, 1);
  a.exit(0);
  assert.deepEqual(ended, [[0, null]]);
  assert.equal(child.exitCode, 0);
  assert.deepEqual(calls, ['wrap claude --print', 'exited']);
});

test('scoped start: systemd-run ending before "go" starts the program the old way, and it works', async () => {
  const a = fakeChild(5001);
  const b = fakeChild(5002);
  const { d, spawned, kills } = deps([a, b]);
  const { scope, calls } = fakeScope();
  const opts = OPTS();
  const st = startProgram('claude', ['--print'], opts, scope, d);
  const child = st.child;
  const out = collect(child.stdout);
  const err = collect(child.stderr);
  const ended = exits(child);
  child.stdin!.write('hello\n');
  a.stderr!.write('Failed to start transient scope unit: Access denied\n');
  await tick();
  a.exit(1);
  assert.deepEqual(calls, ['wrap claude --print', 'failed systemd-run ended (1): Failed to start transient scope unit: Access denied']);
  assert.deepEqual(spawned[1], { command: 'claude', args: ['--print'], options: { ...opts, windowsHide: true, detached: true } }, 'the original command and options');
  assert.deepEqual(kills, [], 'systemd-run had ended already');

  const toB = collect(b.stdin);
  await tick();
  assert.equal(child.pid, 5002);
  assert.equal(toB.text, 'hello\n');
  b.stdout!.write('out\n');
  b.stderr!.write('err\n');
  await tick();
  assert.equal(out.text, 'out\n');
  assert.equal(err.text, 'err\n', "systemd-run's own words are only in the reason");
  b.exit(2);
  assert.deepEqual(ended, [[2, null]]);
  assert.ok(!calls.includes('exited'), 'it ran outside the scope');
  st.stop(); // after its end: nothing
  assert.deepEqual(kills, []);
});

test('scoped start: systemd-run failing to start at all (error) also falls back', async () => {
  const a = fakeChild(undefined);
  const b = fakeChild(5002);
  const { d, spawned } = deps([a, b]);
  const { scope, calls } = fakeScope();
  const st = startProgram('claude', [], OPTS(), scope, d);
  a.emit('error', new Error('spawn systemd-run ENOENT'));
  assert.deepEqual(calls, ['wrap claude ', 'failed spawn systemd-run ENOENT']);
  assert.equal(spawned.length, 2);
  assert.equal(st.child.pid, 5002);
});

test('scoped start: a synchronous systemd-run spawn failure falls back', () => {
  const b = fakeChild(5002);
  const { d, spawned } = deps([b]);
  const spawnChild = d.spawn;
  d.spawn = (command, args, options) => {
    if (command === 'systemd-run') throw new Error('scope spawn failed');
    return spawnChild(command, args, options);
  };
  const { scope, calls } = fakeScope();
  const st = startProgram('claude', [], OPTS(), scope, d);
  assert.equal(st.child, b);
  assert.equal(spawned[0]!.command, 'claude');
  assert.deepEqual(calls, ['wrap claude ', 'failed scope spawn failed']);
});

test('scoped start: no "go" in time: the old way, systemd-run is ended, a late "go" is ignored', async () => {
  const a = fakeChild(5001);
  const b = fakeChild(5002);
  const { d, spawned, kills, timers } = deps([a, b]);
  const { scope, calls } = fakeScope();
  const st = startProgram('claude', ['-x'], OPTS(), scope, d, 1234);
  const ended = exits(st.child);
  assert.equal(timers[0]!.ms, 1234);
  timers[0]!.fn();
  assert.deepEqual(calls, ['wrap claude -x', 'failed systemd-run did not start the program within 1.234 s']);
  assert.deepEqual(kills, ['kill -5001 SIGTERM'], 'the slow systemd-run is ended');
  assert.equal(spawned.length, 2);
  assert.equal(spawned[1]!.command, 'claude');
  assert.equal(st.child.pid, 5002);
  a.fd3.write('go');
  await tick();
  a.exit(null, 'SIGTERM');
  assert.equal(st.child.pid, 5002);
  assert.deepEqual(ended, [], "systemd-run's end is not the program's");
  b.exit(0);
  assert.deepEqual(ended, [[0, null]]);
  assert.deepEqual(calls, ['wrap claude -x', 'failed systemd-run did not start the program within 1.234 s'], 'failed once, no exited');
});

test('scoped start: the old-way start throwing is a failed start', async () => {
  const a = fakeChild(5001);
  const { d } = deps([a]); // no second child: spawn throws
  const { scope } = fakeScope();
  const st = startProgram('claude', [], OPTS(), scope, d);
  const errors: string[] = [];
  st.child.on('error', (e: Error) => errors.push(e.message));
  const ended = exits(st.child);
  a.exit(1);
  await tick();
  assert.deepEqual(errors, ['spawn ENOENT']);
  assert.deepEqual(ended, [[1, null]]);
});

test('scoped start: stop after "go" ends the process group and the scope', async () => {
  const a = fakeChild(5001);
  const { d, kills } = deps([a]);
  const { scope, calls } = fakeScope();
  const st = startProgram('claude', [], OPTS(), scope, d);
  a.fd3.write('go');
  await tick();
  st.stop();
  assert.deepEqual(kills, ['kill -5001 SIGTERM']);
  assert.deepEqual(calls.slice(1), ['stop']);
});

test('scoped start: stop after the old-way start ends that process only', async () => {
  const a = fakeChild(5001);
  const b = fakeChild(5002);
  const { d, kills } = deps([a, b]);
  const { scope, calls } = fakeScope();
  const st = startProgram('claude', [], OPTS(), scope, d);
  a.exit(1);
  st.stop();
  assert.deepEqual(kills, ['kill -5002 SIGTERM']);
  assert.ok(!calls.includes('stop'), 'there is no scope to stop');
});

test('scoped start: stop before "go" ends systemd-run and the scope; the stand-in ends, no old-way start', async () => {
  const a = fakeChild(5001);
  const { d, kills, spawned, timers } = deps([a]);
  const { scope, calls } = fakeScope();
  const st = startProgram('claude', [], OPTS(), scope, d);
  const ended = exits(st.child);
  st.stop();
  assert.deepEqual(calls, ['wrap claude ', 'stop']);
  assert.deepEqual(kills, ['kill -5001 SIGTERM']);
  assert.deepEqual(ended, [], 'ends when systemd-run has');
  a.exit(null, 'SIGTERM');
  assert.deepEqual(ended, [[null, 'SIGTERM']]);
  assert.equal(st.child.signalCode, 'SIGTERM');
  timers[0]!.fn();
  a.fd3.write('go');
  await tick();
  assert.equal(spawned.length, 1, 'never started the old way');
  assert.ok(!calls.some((c) => c.startsWith('failed')), 'not a failure');
  assert.equal(st.child.pid, undefined);
});

test('scoped start: stop before systemd-run even has a pid ends the stand-in at once', () => {
  const a = fakeChild(undefined);
  const { d, kills, spawned } = deps([a]);
  const { scope, calls } = fakeScope();
  const st = startProgram('claude', [], OPTS(), scope, d);
  const ended = exits(st.child);
  st.stop();
  assert.deepEqual(ended, [[null, 'SIGTERM']]);
  assert.deepEqual(kills, []);
  assert.deepEqual(calls, ['wrap claude ', 'stop']);
  assert.equal(spawned.length, 1);
  // Node then reports the failed spawn (an 'error', no 'exit'): the stand-in has ended once already.
  a.emit('error', new Error('spawn systemd-run EAGAIN'));
  a.exit(-11);
  assert.deepEqual(ended, [[null, 'SIGTERM']], 'exit is emitted once');
});

test('scoped start: the service variables are removed from an agent\'s environment', () => {
  const env = { PATH: '/bin', HOME: '/h', JOURNAL_STREAM: '8:1234', INVOCATION_ID: 'abc', SYSTEMD_EXEC_PID: '7', MANAGERPID: '1', NOTIFY_SOCKET: '/run/x', MASTHEAD_DATA_DIR: '/d' };
  const out = withoutServiceVars(env);
  assert.deepEqual(out, { PATH: '/bin', HOME: '/h', MASTHEAD_DATA_DIR: '/d' });
  assert.equal(env.JOURNAL_STREAM, '8:1234', 'the input is not changed');
  const all = Object.fromEntries(SERVICE_VARS.map((k) => [k, 'x']));
  assert.deepEqual(withoutServiceVars({ ...all, A: 'a' }), { A: 'a' });
  const clean = { PATH: '/bin', HOME: '/h' };
  assert.equal(withoutServiceVars(clean), clean, 'none present: the same object');
});

// ---- exitreason ----

const GB = 1024 ** 3;

test('exit reason: each kind and its words', () => {
  assert.deepEqual(exitReason({ outcome: { outOfMemory: true, limitBytes: 2 * GB } }), {
    kind: 'out-of-memory',
    limitBytes: 2 * GB,
    text: 'ran out of memory: its programs passed the limit of 2 GB per agent, so the system stopped them',
  });
  assert.deepEqual(exitReason({ outcome: { outOfMemory: true, limitBytes: null } }), {
    kind: 'out-of-memory',
    limitBytes: null,
    text: 'ran out of memory: the computer had none left, so the system stopped its programs',
  });
  assert.deepEqual(exitReason({ requested: true, signal: 'SIGTERM' }), { kind: 'stopped', limitBytes: null, text: 'was stopped by Masthead' });
  assert.deepEqual(exitReason({ signal: 'SIGKILL', code: null }), { kind: 'killed', limitBytes: null, text: 'was ended from outside Masthead (SIGKILL)' });
  assert.deepEqual(exitReason({ code: 1 }), { kind: 'exited', limitBytes: null, text: 'ended by itself (exit code 1)' });
  assert.deepEqual(exitReason({ code: 0, outcome: { outOfMemory: false, limitBytes: 2 * GB } }), { kind: 'exited', limitBytes: null, text: 'ended by itself (exit code 0)' });
  assert.deepEqual(exitReason({}), { kind: 'unknown', limitBytes: null, text: 'ended for a reason Masthead cannot tell' });
  assert.deepEqual(exitReason({ code: null, signal: null, outcome: null }).kind, 'unknown');
});

test('exit reason: out of memory wins over a requested stop and a signal', () => {
  const r = exitReason({ requested: true, signal: 'SIGTERM', code: 143, outcome: { outOfMemory: true, limitBytes: 512 * 1024 ** 2 } });
  assert.equal(r.kind, 'out-of-memory');
  assert.equal(r.limitBytes, 512 * 1024 ** 2);
  assert.match(r.text, /limit of 512 MB per agent/);
  assert.equal(exitReason({ signal: 'SIGKILL', outcome: { outOfMemory: true, limitBytes: null } }).kind, 'out-of-memory');
});

test('exit reason: limits in GB from 1 GB, else MB', () => {
  assert.equal(formatLimit(GB), '1 GB');
  assert.equal(formatLimit(2 * GB), '2 GB');
  assert.equal(formatLimit(3.5 * GB), '3.5 GB');
  assert.equal(formatLimit(1536 * 1024 ** 2), '1.5 GB');
  assert.equal(formatLimit(512 * 1024 ** 2), '512 MB');
  assert.equal(formatLimit(256 * 1024 ** 2), '256 MB');
  assert.equal(formatLimit(1023 * 1024 ** 2), '1023 MB');
});

test('codex: the app-server end reason for its restart notice comes from exitReason()', async () => {
  const { endReasonOf } = await import('../server/backends/codex/cli.ts');
  const { exitReason } = await import('../server/backends/exitreason.ts');
  const of = (f: Parameters<typeof exitReason>[0]) => endReasonOf({ exitReason: async () => exitReason(f) });
  assert.equal(await of({ outcome: { outOfMemory: true, limitBytes: null } }), 'oom');
  assert.equal(await of({ requested: true, signal: 'SIGTERM' }), 'stopped');
  assert.equal(await of({ signal: 'SIGTERM' }), 'killed');
  assert.equal(await of({ code: 1 }), 'unknown');
  assert.equal(await endReasonOf({}), 'unknown', 'a process without exitReason');
});

test('exit reason: crash signals are a crash, kill signals from outside a kill, other signals are not guessed', async () => {
  const { exitReason, CRASH_SIGNALS, KILL_SIGNALS } = await import('../server/backends/exitreason.ts');
  const { endReasonOf } = await import('../server/backends/codex/cli.ts');
  for (const signal of ['SIGSEGV', 'SIGABRT', 'SIGBUS', 'SIGILL', 'SIGFPE']) {
    assert.ok(CRASH_SIGNALS.includes(signal));
    assert.deepEqual(exitReason({ signal }), { kind: 'crashed', limitBytes: null, text: `crashed (${signal})` });
    assert.equal(await endReasonOf({ exitReason: async () => exitReason({ signal }) }), 'unknown', 'Codex says "stopped unexpectedly"');
  }
  for (const signal of ['SIGKILL', 'SIGTERM', 'SIGINT', 'SIGHUP']) {
    assert.ok(KILL_SIGNALS.includes(signal));
    assert.equal(exitReason({ signal }).kind, 'killed');
    assert.equal(exitReason({ signal, requested: true }).kind, 'stopped', 'sent by Masthead');
  }
  assert.deepEqual(exitReason({ signal: 'SIGUSR1' }), { kind: 'unknown', limitBytes: null, text: 'ended on signal SIGUSR1' });
  assert.equal(exitReason({ signal: 'SIGSEGV', outcome: { outOfMemory: true, limitBytes: null } }).kind, 'out-of-memory', 'memory first');
});
