// Agents' scopes as the core and runtime use them: the one-time restart line, an out-of-memory end, the
// host calls that stop an agent's programs, and the Claude Code session started in a scope. Fake backend,
// fake query and fake process tree: nothing here runs systemd-run or Claude Code.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { ChildProcess } from 'node:child_process';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeBackend } from '../server/backends/claude/session.ts';
import { FakeBackend } from '../server/backends/fake/index.ts';
import type { TreeDeps } from '../server/backends/proctree.ts';
import type { Content, ProcessScope, ScopeOutcome, Session, SessionEvents, SessionSpec } from '../server/backends/types.ts';
import { Conversation, type ConversationHost } from '../server/core/conversation.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import { Agent, type AgentHost } from '../server/runtime/agent.ts';
import { defaultSettings, tierLimit } from '../server/settings/settings.ts';
import type { AgentInfo, Item, Settings } from '../shared/protocol.ts';
import { Recorder, spec } from './backend-conformance.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = () => new Promise((r) => setImmediate(r));
async function until(what: string, cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(5);
  }
}

/** A conversation host on a backend that records the scope calls. */
function convHost(backend: FakeBackend) {
  const settings: Settings = defaultSettings();
  const scheduler = new Scheduler((t) => tierLimit(settings, t));
  const items: Array<{ agent: string; item: Item }> = [];
  const calls: string[] = [];
  const host: ConversationHost = {
    scheduler,
    settings: () => settings,
    claudePath: () => null,
    agentChanged() {},
    itemChanged(_c, a, item) {
      items.push({ agent: a.name, item });
    },
    draftChanged() {},
    metaChanged() {},
    rateLimit() {},
    askPermission: async () => ({ decision: 'allow' }),
    cancelPermissions() {},
    backend: () => backend,
    conversationStopped: (convId) => void calls.push(`conversationStopped ${convId}`),
    agentProcessesEnded: (convId, agentId) => void calls.push(`agentProcessesEnded ${convId} ${agentId}`),
  };
  return { host, items, calls, settings, scheduler };
}

const notices = (items: Array<{ agent: string; item: Item }>, agent: string) =>
  items.filter((x) => x.agent === agent && x.item.kind === 'notice').map((x) => x.item as Item & { text: string; level: string });
const byName = (conv: Conversation, name: string) => [...conv.agents.values()].find((a) => a.name === name)!;
const texts = (contents: Content[]) => contents.map((c) => (typeof c === 'string' ? c : c.map((p) => (p.type === 'text' ? p.text : '[image]')).join('')));

// ---- (a) the restart line ----

/** A chat whose helper bravo was working when the server died, saved and restored on `backend`. */
async function restored(restartLine: (convId: string, agentId: string, cutOff: boolean) => string | null, edit: (saved: any) => void = () => {}) {
  const backend = new FakeBackend({ slowMs: 400 });
  const first = convHost(backend);
  const conv = Conversation.create(first.host, '/tmp');
  conv.spawn(conv.lead, 'Audit web page', 'Count slowly please', undefined);
  await until('bravo running', () => byName(conv, 'bravo')?.status === 'running');
  const saved = JSON.parse(JSON.stringify(conv.toStored()));
  for (const a of conv.agents.values()) a.dispose();
  edit(saved);
  const asked: Array<[string, string, boolean]> = [];
  const t = convHost(backend);
  t.host.restartLine = (convId, agentId, cutOff) => (asked.push([convId, agentId, cutOff]), restartLine(convId, agentId, cutOff));
  const from = backend.sessions.length;
  const again = Conversation.restore(t.host, saved);
  return { backend, again, asked, t, saved, from };
}

test('restart line: the lead and a helper cut off by the restart each get theirs, on the first message delivered, once', async () => {
  let ids: { lead: string; bravo: string } = { lead: '', bravo: '' };
  // As the real one in the default mode: a line only for an agent counted as cut off.
  const r = await restored((_c, agentId, cutOff) => (agentId === ids.lead ? (cutOff ? '(LEAD: your programs were stopped.)' : null) : agentId === ids.bravo ? '(BRAVO: your programs are still running.)' : null), (saved) => {
    ids = { lead: saved.meta.leadId, bravo: saved.agents.find((a: { info: AgentInfo }) => a.info.name === 'bravo').info.id };
  });
  const { again, asked, backend, from } = r;
  assert.deepEqual(asked, [
    [again.meta.id, ids.lead, false],
    [again.meta.id, ids.bravo, true],
    [again.meta.id, ids.lead, true],
  ], 'at restore the lead only for kept programs, the cut-off helper as cut off; then the lead again for its restart turn');
  const bravo = byName(again, 'bravo');
  assert.equal(bravo.status, 'stopped');
  assert.equal(bravo.restartLine, '(BRAVO: your programs are still running.)', 'kept until bravo gets a message');

  // The lead gets a turn of its own after the restart (R1): that is its first message, and it carries the line.
  await until('the lead acts', () => r.t.items.some((x) => x.agent === 'alpha' && x.item.kind === 'text'));
  // Only the lead has run since the restore, so far.
  const leadSent = () => texts(backend.sessions.slice(from).flatMap((s) => s.received.map((m) => m.content)));
  const firstLead = leadSent()[0]!;
  assert.ok(firstLead.startsWith('(LEAD: your programs were stopped.)\n\n'), firstLead);
  assert.match(firstLead, /bravo \(Audit web page, started by alpha\)/, 'the line is on the restart turn itself, not a message of its own');
  assert.equal(again.lead.restartLine, null);
  await until('idle', () => again.lead.status === 'idle');
  again.userSend('hello', undefined);
  await until('second turn', () => leadSent().length === 2);
  assert.equal(leadSent()[1], 'hello', 'once');

  // Bravo: its next message carries its line, the one after does not.
  const before = backend.sessions.length;
  assert.match(again.message(again.lead, 'bravo', 'Reply with exactly the word B'), /^Delivered to "bravo"/);
  await until('bravo answers', () => bravo.status !== 'running' && bravo.status !== 'queued' && backend.sessions.length > before, 3000);
  const bravoSent = () => texts(backend.sessions.slice(before).flatMap((s) => s.received.map((m) => m.content)));
  assert.equal(bravoSent().length, 1);
  assert.ok(bravoSent()[0]!.startsWith('(BRAVO: your programs are still running.)\n\n'), bravoSent()[0]);
  assert.match(bravoSent()[0]!, /Reply with exactly the word B/);
  assert.equal(bravo.restartLine, null);
  again.message(again.lead, 'bravo', 'Reply with exactly the word C');
  await until('bravo again', () => bravoSent().length === 2);
  assert.doesNotMatch(bravoSent()[1]!, /BRAVO:/);
  again.shutdown();
});

test('restart line: an archived agent is not asked and gets none', async () => {
  let bravoId = '';
  const r = await restored(() => '(a line)', (saved) => {
    const b = saved.agents.find((a: { info: AgentInfo }) => a.info.name === 'bravo');
    bravoId = b.info.id;
    Object.assign(b.info, { status: 'done', archived: Date.now() });
  });
  assert.deepEqual(r.asked.map((a) => a[1]), [r.again.meta.leadId], 'only the lead');
  assert.equal(r.asked[0]![2], false, 'not cut off: no restart turn here, so only kept programs would give it a line');
  assert.equal(r.again.agents.get(bravoId)!.restartLine, null);
  r.again.shutdown();
});

test('restart line: a helper that was not cut off is asked with cutOff false; null means no line', async () => {
  const r = await restored(() => null, (saved) => {
    const b = saved.agents.find((a: { info: AgentInfo }) => a.info.name === 'bravo');
    b.info.status = 'done';
  });
  assert.deepEqual(r.asked.map((a) => a[2]), [false, false], 'nothing was cut off: no restart turn, no line unless programs were kept');
  for (const a of r.again.agents.values()) assert.equal(a.restartLine, null);
  r.again.shutdown();
});

test('restart line: a kept helper gets the current status when messaged after its programs stop', async () => {
  let bravoId = '';
  let kept = true;
  const r = await restored((_conv, agent, cutOff) => {
    if (agent !== bravoId) return null;
    return kept ? '(programs are still running)' : cutOff ? '(programs were stopped)' : null;
  }, (saved) => {
    const bravo = saved.agents.find((a: { info: AgentInfo }) => a.info.name === 'bravo');
    bravoId = bravo.info.id;
    bravo.info.status = 'done';
  });
  assert.equal(byName(r.again, 'bravo').restartLine, '(programs are still running)');
  kept = false; // expiry, Stop all, or turning keeping off
  assert.match(r.again.message(r.again.lead, 'bravo', 'Reply with exactly the word B'), /^Delivered/);
  await until('bravo receives the message', () => r.backend.sessions.slice(r.from).some((s) => s.received.length));
  const received = texts(r.backend.sessions.slice(r.from).flatMap((s) => s.received.map((m) => m.content)));
  assert.ok(received[0]!.startsWith('(programs were stopped)\n\n'), received[0]);
  assert.equal(byName(r.again, 'bravo').restartLine, null);
  r.again.shutdown();
});

/** An AgentHost on a backend, recording what the runtime tells it. */
function agentHost(backend: FakeBackend) {
  const scheduler = new Scheduler(() => 4);
  const calls: string[] = [];
  const turns: string[] = [];
  const host: AgentHost = {
    cwd: '/tmp',
    scheduler,
    settings: defaultSettings,
    claudePath: () => null,
    parentName: () => 'alpha',
    tools: () => [],
    agentChanged: () => {},
    itemChanged: () => {},
    draftChanged: () => {},
    rateLimit: () => {},
    askPermission: async () => ({ decision: 'allow' }),
    turnEnded: (a, o) => void turns.push(`${a.name}: ${o.text}`),
    processLost: (a, m, _u, oom) => {
      calls.push(`processLost ${m}${oom ? ' (out of memory)' : ''}`);
      scheduler.release(a.tier, a.id);
    },
    processesEnded: (a) => void calls.push(`processesEnded ${a.name}`),
    backend: () => backend,
  };
  return { host, calls, turns };
}

function info(name: string, over: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id: `id-${name}`,
    convId: 'conv',
    name,
    tier: 'sonnet',
    parentId: 'parent',
    title: '',
    task: 'task',
    status: 'idle',
    model: 'claude-sonnet-5-5',
    effort: 'low',
    createdAt: Date.now(),
    usage: { context: 0, contextMax: 1_000_000, output: 0, costUsd: 0, turns: 0 },
    ...over,
  };
}

test('restart line: with held messages it goes on the first of them, once', async () => {
  const backend = new FakeBackend();
  const { host, turns } = agentHost(backend);
  const a = new Agent(info('golf'), host);
  a.restartLine = '(Masthead restarted: programs you had left running were stopped.)';
  // Messages held from a process a usage limit closed (Agent.holdUnanswered), sent again before the next one.
  (a as unknown as { held: Content[] }).held.push('Older message', [{ type: 'text', text: 'Older with parts' }]);
  a.deliver('New message');
  await until('received', () => (backend.sessions[0]?.received.length ?? 0) === 3);
  assert.deepEqual(texts(backend.sessions[0]!.received.map((m) => m.content)), [
    '(Masthead restarted: programs you had left running were stopped.)\n\nOlder message',
    'Older with parts',
    'New message',
  ]);
  await until('turn ended', () => turns.length >= 1);
  a.deliver('Again');
  await until('received again', () => backend.sessions.flatMap((s) => s.received).length === 4);
  assert.equal(texts(backend.sessions.flatMap((s) => s.received.map((m) => m.content)))[3], 'Again');

  // Held content in parts gets the line as a part of its own.
  const b = new Agent(info('hotel', { id: 'id-hotel' }), host);
  b.restartLine = '(line)';
  (b as unknown as { held: Content[] }).held.push([{ type: 'text', text: 'parts' }]);
  b.deliver('next');
  await until('received', () => backend.sessions.length === 2 && backend.sessions[1]!.received.length === 2);
  assert.deepEqual(backend.sessions[1]!.received[0]!.content, [{ type: 'text', text: '(line)' }, { type: 'text', text: 'parts' }]);
  a.end('done');
  b.end('done');
});

// ---- (b) an out-of-memory end ----

/** The fake backend, with every unexpected end reported as an out-of-memory kill under a 2 GB limit. */
class OomBackend extends FakeBackend {
  override open(s: SessionSpec, events: SessionEvents): Session {
    const oom: ScopeOutcome = { outOfMemory: true, limitBytes: 2 * 1024 ** 3 };
    const ev = new Proxy(events, {
      get: (t, k, rcv) => (k === 'exited' ? (r: Parameters<SessionEvents['exited']>[0]) => t.exited({ ...r, outOfMemory: oom }) : Reflect.get(t, k, rcv)),
    });
    return super.open(s, ev);
  }
}

const OOM_TEXT = 'Stopped because it ran out of memory: its programs passed the limit of 2 GB per agent, so the system stopped them. A message resumes it.';

test('out of memory: a helper\'s end is told in the lead\'s transcript too, as "<name>: <message>"', async () => {
  const { host, items } = convHost(new OomBackend());
  const conv = Conversation.create(host, '/tmp');
  conv.spawn(conv.lead, 'Build', '[[crash]]', undefined);
  const bravo = byName(conv, 'bravo');
  await until('bravo lost', () => bravo.status === 'failed');
  assert.equal(bravo.info.error, OOM_TEXT);
  const lead = notices(items, 'alpha').filter((n) => n.text.startsWith('bravo: '));
  assert.deepEqual(lead.map((n) => [n.level, n.text]), [['error', `bravo: ${OOM_TEXT}`]]);
  conv.shutdown();
});

test('out of memory: the lead\'s own end adds no extra notice', async () => {
  const { host, items } = convHost(new OomBackend());
  const conv = Conversation.create(host, '/tmp');
  conv.userSend('[[crash]]', undefined);
  await until('lead lost', () => notices(items, 'alpha').length > 0);
  await sleep(20);
  assert.deepEqual(notices(items, 'alpha').map((n) => [n.level, n.text]), [['error', OOM_TEXT]], 'its own notice only, no "alpha: …" copy');
  conv.shutdown();
});

test('out of memory: processLost(…, true) copies a helper\'s message to the lead as "<name>: <message>", not the lead\'s', async () => {
  const { host, items } = convHost(new FakeBackend({ slowMs: 300 }));
  const conv = Conversation.create(host, '/tmp');
  conv.spawn(conv.lead, 'A', 'Count slowly please', undefined);
  const bravo = byName(conv, 'bravo');
  await until('bravo running', () => bravo.status === 'running');
  const lead = () => notices(items, 'alpha').map((n) => [n.level, n.text]);
  const before = lead().length;
  conv.processLost(bravo, 'Out of memory.', undefined, true);
  assert.deepEqual(lead().slice(before), [['error', 'bravo: Out of memory.']]);
  assert.equal(bravo.status, 'failed');
  // Not out of memory: no copy.
  conv.spawn(conv.lead, 'B', 'Count slowly please', undefined);
  const charlie = byName(conv, 'charlie');
  await until('charlie running', () => charlie.status === 'running');
  const mid = lead().length;
  conv.processLost(charlie, 'Some other end.', undefined, false);
  assert.ok(!lead().slice(mid).some(([, t]) => t === 'charlie: Some other end.'));
  // The lead itself: no "<name>: " copy of its own message.
  const n = lead().length;
  conv.processLost(conv.lead, 'Out of memory.', undefined, true);
  assert.ok(!lead().slice(n).some(([, t]) => t === 'alpha: Out of memory.'));
  conv.shutdown();
});

// ---- (c) the host calls that stop programs ----

test('host calls: Stop on the lead and Stop all tell conversationStopped once; Stop on a helper does not', async () => {
  const { host, calls } = convHost(new FakeBackend({ slowMs: 300 }));
  const conv = Conversation.create(host, '/tmp');
  conv.spawn(conv.lead, 'A', 'Count slowly please', undefined);
  await until('bravo running', () => byName(conv, 'bravo')?.status === 'running');
  calls.length = 0;
  conv.stopAgent(byName(conv, 'bravo').id, 'Stopped by the person.');
  assert.deepEqual(calls.filter((c) => c.startsWith('conversationStopped')), [], 'one helper: not the whole chat');
  assert.ok(calls.includes(`agentProcessesEnded ${conv.meta.id} ${byName(conv, 'bravo').id}`), 'the helper ending ends its programs');
  calls.length = 0;
  conv.stopAgent(conv.lead.id, 'Stopped by the person.');
  assert.deepEqual(calls.filter((c) => c.startsWith('conversationStopped')), [`conversationStopped ${conv.meta.id}`]);
  calls.length = 0;
  conv.stopAll();
  assert.deepEqual(calls.filter((c) => c.startsWith('conversationStopped')), [`conversationStopped ${conv.meta.id}`], 'Stop all goes through it, once');
  conv.shutdown();
});

test('host calls: archiving a helper ends its programs (agentProcessesEnded)', async () => {
  const backend = new FakeBackend();
  const { host, calls, settings } = convHost(backend);
  Object.assign(settings, { autoCompact: false });
  const conv = Conversation.create(host, '/tmp');
  conv.spawn(conv.lead, 'A', 'Reply with exactly the word A', undefined);
  conv.spawn(conv.lead, 'B', 'Reply with exactly the word B', undefined);
  await until('both done', () => ['bravo', 'charlie'].every((n) => byName(conv, n)?.status === 'done'));
  await until('lead idle', () => conv.lead.status === 'idle');
  const charlie = byName(conv, 'charlie');
  conv.startCompact('');
  await until('asked', () => conv.meta.compact?.phase === 'asked' || conv.meta.compact?.phase === 'proposed');
  if (conv.meta.compact!.phase === 'asked') conv.compactTeam(conv.lead, [{ name: 'bravo', why: 'needed' }], '');
  await until('proposed', () => conv.meta.compact?.phase === 'proposed');
  calls.length = 0;
  const keep = conv.meta.compact!.keep.map((k) => k.name);
  conv.answerCompact(conv.meta.compact!.id, keep, true);
  await tick();
  assert.notEqual(charlie.info.archived, undefined);
  assert.ok(calls.includes(`agentProcessesEnded ${conv.meta.id} ${charlie.id}`), calls.join('\n'));
  for (const name of keep) assert.ok(!calls.includes(`agentProcessesEnded ${conv.meta.id} ${byName(conv, name).id}`), `${name} is kept`);
  conv.shutdown();
});

test('host calls: Agent.end() tells the host its processes ended, whatever the status', () => {
  for (const status of ['done', 'failed', 'stopped'] as const) {
    const { host, calls } = agentHost(new FakeBackend());
    const a = new Agent(info('india'), host);
    a.end(status);
    assert.deepEqual(calls, ['processesEnded india'], status);
  }
});

// ---- (d) the Claude Code session in a scope ----

function fakeChild(pid: number) {
  const c = new EventEmitter() as EventEmitter & Record<string, any>;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const fd3 = new PassThrough();
  Object.assign(c, { pid, exitCode: null, signalCode: null, killed: false, stdin, stdout, stderr, fd3, stdio: [stdin, stdout, stderr, fd3] });
  c.kill = () => true;
  c.exit = (code: number | null, signal: string | null = null) => {
    c.exitCode = code;
    c.signalCode = signal;
    c.emit('exit', code, signal);
  };
  return c as unknown as ChildProcess & { fd3: PassThrough; exit(code: number | null, signal?: string | null): void };
}

function claude(outcome: ScopeOutcome) {
  const child = fakeChild(4242);
  const kills: string[] = [];
  const spawned: Array<{ command: string; args: string[]; env: Record<string, string | undefined> }> = [];
  const treeDeps: TreeDeps = {
    platform: 'linux',
    spawn: (command, args, o) => (spawned.push({ command, args, env: { ...(o.env ?? {}) } }), child),
    kill: (pid, sig) => void kills.push(`kill ${pid} ${sig}`),
    execFile: (_f, _a, cb) => cb(null),
    setTimeout: () => undefined,
  };
  const scopeCalls: string[] = [];
  const scope: ProcessScope = {
    wrap: (command, args) => (scopeCalls.push(`wrap ${command} ${args.join(' ')}`), { command: 'systemd-run', args: ['--user', '--scope', '--', '/bin/sh', '-c', 'GO', command, ...args] }),
    failed: (why) => void scopeCalls.push(`failed ${why}`),
    stop: () => void scopeCalls.push('stop'),
    exited: () => void scopeCalls.push('exited'),
    outcome: async () => (scopeCalls.push('outcome'), outcome),
  };
  let options: Options | undefined;
  let end: (e?: Error) => void = () => {};
  const query = ((args: { options: Options }) => {
    options = args.options;
    return {
      async *[Symbol.asyncIterator]() {
        await new Promise<void>((res, rej) => (end = (e) => (e ? rej(e) : res())));
      },
      close() {
        end();
      },
    };
  }) as never;
  const backend = new ClaudeBackend({ path: '/fake/claude', query, treeDeps });
  const r = new Recorder();
  const session = backend.open(spec({ model: 'm', scope }), r);
  const spawn = () => {
    const abort = new AbortController();
    const p = options!.spawnClaudeCodeProcess!({ command: '/fake/claude', args: ['--print'], cwd: '/tmp', env: { PATH: '/bin', JOURNAL_STREAM: '8:1', INVOCATION_ID: 'x' }, signal: abort.signal });
    return { p, abort };
  };
  return { child, kills, spawned, scopeCalls, session, r, spawn, end: (e?: Error) => end(e) };
}

test('claude session: Claude Code is started through the scope (systemd-run), without the service variables', async () => {
  const c = claude({ outOfMemory: false, limitBytes: null });
  c.spawn();
  assert.deepEqual(c.scopeCalls, ['wrap /fake/claude --print']);
  assert.equal(c.spawned[0]!.command, 'systemd-run');
  assert.deepEqual(c.spawned[0]!.args.slice(-2), ['/fake/claude', '--print']);
  assert.deepEqual(c.spawned[0]!.env, { PATH: '/bin' }, 'JOURNAL_STREAM and INVOCATION_ID stay with the service');
  c.session.close('now');
});

test('claude session: kill() ends the process group and the scope; abort too', async () => {
  const c = claude({ outOfMemory: false, limitBytes: null });
  const { p } = c.spawn();
  c.child.fd3.write('go');
  await tick();
  p.kill('SIGTERM');
  assert.deepEqual(c.kills, ['kill -4242 SIGTERM']);
  assert.deepEqual(c.scopeCalls.slice(1), ['stop']);
  c.session.close('now');

  const d = claude({ outOfMemory: false, limitBytes: null });
  const { abort } = d.spawn();
  d.child.fd3.write('go');
  await tick();
  abort.abort();
  assert.deepEqual(d.scopeCalls.slice(1), ['stop'], "the SDK's abort after its close window");
  d.session.close('now');
});

test('claude session: an unexpected end asks the scope, and an out-of-memory kill reaches exited', async () => {
  const oom: ScopeOutcome = { outOfMemory: true, limitBytes: 2 * 1024 ** 3 };
  const c = claude(oom);
  c.spawn();
  c.child.fd3.write('go');
  await tick();
  c.child.exit(null, 'SIGKILL');
  c.end(new Error('Claude Code process terminated by signal SIGKILL'));
  await c.r.until('exited', () => c.r.exitedWith !== null, 2000);
  assert.deepEqual((c.r.exitedWith as { outOfMemory?: ScopeOutcome }).outOfMemory, oom);
  assert.match(c.r.exitedWith!.failure ?? '', /SIGKILL/);
  assert.deepEqual(c.scopeCalls, ['wrap /fake/claude --print', 'exited', 'outcome']);

  // Not out of memory: exited without it.
  const d = claude({ outOfMemory: false, limitBytes: null });
  d.spawn();
  d.child.fd3.write('go');
  await tick();
  d.child.exit(1);
  d.end(new Error('Claude Code process exited with code 1'));
  await d.r.until('exited', () => d.r.exitedWith !== null, 2000);
  assert.equal((d.r.exitedWith as { outOfMemory?: ScopeOutcome }).outOfMemory, undefined);
});

test('claude session: an end Masthead asked for asks no outcome and reports no exit', async () => {
  const c = claude({ outOfMemory: true, limitBytes: null });
  c.spawn();
  c.child.fd3.write('go');
  await tick();
  c.session.close('now');
  c.child.exit(null, 'SIGTERM');
  await sleep(20);
  assert.ok(!c.scopeCalls.includes('outcome'), 'closeRequested: nothing to ask');
  assert.equal(c.r.exitedWith, null);
});
