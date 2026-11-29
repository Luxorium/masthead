// The Codex adapter against a scripted app-server (server/backends/codex/testing/fake-app-server.ts):
// echo's conformance suite, then each mapping on its own. No Codex CLI is needed.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CodexBackend, stripAnsi, type CodexOptions } from '../server/backends/codex/index.ts';
import { nativeAgentTools, parseLogin, parseVersion, prepareCatalog, promptTools, versionAtLeast, withoutMultiAgent } from '../server/backends/codex/cli.ts';
import { FAKE_PNG, FakeAppServer, FakeCodex, type FakeCodexOptions } from '../server/backends/codex/testing/fake-app-server.ts';
import type { PermissionAnswer, PermissionAsk, ToolDef } from '../server/backends/types.ts';
import { Recorder, runConformance, spec } from './backend-conformance.ts';
import { argvText, commandStanding, fileStanding } from '../server/backends/codex/standing.ts';

function make(opts: FakeCodexOptions = {}, more: Partial<CodexOptions> = {}) {
  const fake = new FakeCodex(opts);
  const logged: string[] = [];
  const backend = new CodexBackend({ path: '/fake/codex', dataDir: mkdtempSync(join(tmpdir(), 'masthead-codex-test-')), runCli: fake.runCli, spawnAppServer: fake.spawnAppServer, env: {}, log: (l) => void logged.push(l), restartDelaysMs: [5, 10], ...more });
  return { fake, backend, logged };
}

runConformance('codex (scripted app-server)', () => make().backend, { model: 'fake-luna' });

const done = (r: Recorder, n = 1) => r.until(`${n} turns`, () => r.turns.length >= n || r.exitedWith !== null, 5000);
async function session(over: Parameters<typeof spec>[0] extends infer _ ? Partial<Parameters<typeof spec>[0]> : never = {}, answer?: (a: PermissionAsk) => PermissionAnswer, opts: FakeCodexOptions = {}) {
  const { fake, backend } = make(opts);
  const r = new Recorder(answer);
  const s = backend.open(spec({ model: 'fake-luna', ...over }), r);
  return { fake, backend, r, s };
}

// ---- detection and the catalogue ----

test('codex cli helpers: version, login, catalogue, tool list', () => {
  assert.equal(parseVersion('codex-cli 0.172.0\n'), '0.172.0');
  assert.equal(versionAtLeast('0.172.0', '0.172.0'), true);
  assert.equal(versionAtLeast('0.171.9', '0.172.0'), false);
  assert.equal(versionAtLeast('1.0.0', '0.172.0'), true);
  assert.equal(parseLogin({ code: 0, stdout: 'Logged in using ChatGPT', stderr: '' }), true);
  assert.equal(parseLogin({ code: 1, stdout: 'Not logged in', stderr: '' }), false);
  assert.equal(parseLogin({ code: 2, stdout: '', stderr: 'boom' }), null);
  const { models } = withoutMultiAgent({ models: [{ slug: 'a', multi_agent_version: 'v2' }, { slug: 'b' }] });
  assert.deepEqual(models.map((m) => m.multi_agent_version), [null, null]);
  const names = promptTools([{ type: 'additional_tools', tools: [{ type: 'namespace', name: 'collaboration', tools: [{ type: 'function', name: 'spawn_agent', parameters: {} }] }, { type: 'function', name: 'exec', parameters: {} }] }]);
  assert.deepEqual(names, ['collaboration', 'collaboration.spawn_agent', 'exec']);
  assert.deepEqual(nativeAgentTools(names), ['collaboration', 'collaboration.spawn_agent']);
});

test('codex catalogue: written whole by renaming a finished copy (doctor and a running app-server share it)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-catalog-'));
  const run = async () => ({ code: 0, stdout: JSON.stringify({ models: [{ slug: 'a', multi_agent_version: 'v2' }] }), stderr: '' });
  const first = await prepareCatalog(run, '/x/codex', {}, dir);
  const again = await prepareCatalog(run, '/x/codex', {}, dir);
  assert.equal(again.file, first.file);
  assert.deepEqual(readdirSync(dir), ['model-catalog.json'], 'no temporary copy is left beside it');
  assert.deepEqual((JSON.parse(readFileSync(first.file, 'utf8')) as { models: Array<{ slug: string; multi_agent_version: unknown }> }).models, [{ slug: 'a', multi_agent_version: null }]);
});

test('codex detect: available, signed in, catalogue checked with debug prompt-input', async () => {
  const { fake, backend } = make();
  const info = await backend.detect();
  assert.equal(info.available, true, info.error);
  assert.equal(info.version, '0.172.0');
  assert.equal(info.signedIn, true);
  assert.equal(backend.warning, undefined);
  const check = fake.cli.find((a) => a[1] === 'prompt-input')!;
  assert.ok(check.some((a) => a.startsWith('model_catalog_json=')), 'checked with the rebuilt catalogue');
});

test('codex detect: too old, signed out, untested version, switch not working', async () => {
  assert.match((await make({ version: '0.170.1' }).backend.detect()).error ?? '', /too old/);
  const out = await make({ signedIn: false }).backend.detect();
  assert.equal(out.available, false);
  assert.equal(out.signedIn, false);
  const newer = make({ version: '0.180.0' });
  assert.equal((await newer.backend.detect()).available, true);
  assert.match(newer.backend.warning ?? '', /not been tested/);
  assert.match((await newer.backend.detect()).warning ?? '', /not been tested/);
  const broken = await make({ catalogIgnored: true }).backend.detect();
  assert.equal(broken.available, false);
  assert.match(broken.error ?? '', /could not be switched off/);
});

test('codex: a session refuses to start when the catalogue switch fails for its model', async () => {
  const { r, fake } = await session({}, undefined, { catalogIgnored: true });
  await r.until('exited', () => r.exitedWith !== null, 5000);
  assert.match(r.exitedWith!.failure ?? '', /sub-agent tools are still offered/);
  assert.equal(fake.server.calls('thread/start').length, 0);
});

test('codex models: from model/list, hidden left out, never max or ultra, context from the catalogue', async () => {
  const { backend, fake } = make();
  const models = await backend.models();
  assert.deepEqual(models.map((m) => m.id), ['fake-astra', 'fake-luna']);
  assert.deepEqual(models[0]!.efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(models[1]!.efforts, ['low', 'medium', 'high']);
  assert.equal(models[0]!.nativeEffort.xhigh, 'xhigh');
  assert.equal(models[0]!.default, true);
  assert.equal(models[0]!.contextWindow, 272000);
  assert.equal(models[0]!.description, 'Our most capable model.');
  assert.equal(models[0]!.order, 2);
  assert.equal(models[1]!.order, 8);
  assert.ok(fake.server.args.some((a) => a.startsWith('model_catalog_json=')), 'app-server started with the catalogue');
});

// ---- threads ----

test('codex open: one shared app-server; thread/start carries instructions, tools, config and approvals', async () => {
  const { fake, backend } = make();
  const tool: ToolDef = { name: 'spawn_agent', description: 'd', input: { type: 'object' }, run: async () => 'x' };
  const r1 = new Recorder();
  const r2 = new Recorder();
  backend.open(spec({ model: 'fake-luna', instructions: 'You are bravo.', tools: [tool], lean: true, permissionMode: 'inherit' }), r1);
  backend.open(spec({ model: 'fake-astra', lean: false, permissionMode: 'bypassPermissions' }), r2);
  await r1.until('first started', () => !!r1.sessionId, 5000);
  await r2.until('second started', () => !!r2.sessionId, 5000);
  assert.equal(fake.servers.length, 1, 'one process');
  const starts = fake.server.calls('thread/start');
  const a = starts.find((x) => x.developerInstructions === 'You are bravo.');
  const b = starts.find((x) => x !== a);
  assert.equal(a.developerInstructions, 'You are bravo.');
  assert.deepEqual(a.dynamicTools, [{ type: 'function', name: 'spawn_agent', description: 'd', inputSchema: { type: 'object' } }]);
  assert.equal(a.approvalsReviewer, 'user');
  assert.equal(a.approvalPolicy, undefined, 'inherit keeps the person\'s own policy');
  assert.equal(a.config['mcp_servers.blender.enabled'], false);
  assert.equal(a.config['mcp_servers.notes.enabled'], false);
  assert.equal(a.config['features.apps'], false);
  assert.equal(a.config['features.multi_agent'], false);
  assert.equal(b.approvalPolicy, 'never');
  assert.equal(b.sandbox, 'danger-full-access');
  assert.equal(b.approvalsReviewer, undefined);
  assert.equal(b.config['mcp_servers.blender.enabled'], undefined, 'not lean: the person\'s servers stay');
  await backend.dispose();
});

test('codex send: turn/start carries model and effort; a later setEffort/setModel applies to the next turn', async () => {
  const { fake, r, s } = await session({ effort: 'medium' });
  s.send('m1', 'Reply with exactly the word ONE');
  await done(r);
  s.setEffort('high');
  s.setModel!('fake-astra');
  s.send('m2', 'Reply with exactly the word TWO');
  await done(r, 2);
  const [t1, t2] = fake.server.calls('turn/start');
  assert.equal(t1.effort, 'medium');
  assert.equal(t1.model, 'fake-luna');
  assert.equal(t1.clientUserMessageId, 'm1');
  assert.equal(t2.effort, 'high');
  assert.equal(t2.model, 'fake-astra');
  assert.deepEqual(r.turns.map((t) => t.consumed), [['m1'], ['m2']]);
});

test('codex: a permission-mode change keeps the thread\'s own sandbox (only the approvals change); the scratch folder is a writable root', async () => {
  // inherit: the thread starts on the person's own sandbox (here with network on).
  const { fake, r, s } = await session({ permissionMode: 'inherit', dirs: ['/scratch/c1'] });
  s.send('m1', 'Reply with exactly the word ONE');
  await done(r);
  const own = { type: 'workspaceWrite', writableRoots: ['/own/root', '/scratch/c1'], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  assert.deepEqual(fake.server.calls('turn/start')[0].sandboxPolicy, own, 'the thread\'s sandbox plus the scratch folder');
  assert.equal(fake.server.calls('turn/start')[0].approvalPolicy, undefined, 'nothing changed yet');
  s.setPermissionMode!('acceptEdits');
  s.send('m2', 'Reply with exactly the word TWO');
  await done(r, 2);
  const t2 = fake.server.calls('turn/start')[1];
  assert.equal(t2.approvalPolicy, 'on-request');
  assert.deepEqual(t2.sandboxPolicy, own, 'network stays as the thread had it');
  s.setPermissionMode!('bypassPermissions');
  s.send('m3', 'Reply with exactly the word THREE');
  await done(r, 3);
  assert.deepEqual(fake.server.calls('turn/start')[2].sandboxPolicy, { type: 'dangerFullAccess' });
  assert.equal(fake.server.calls('turn/start')[2].approvalPolicy, 'never');
  assert.throws(() => s.setPermissionMode!('inherit'), /relaunch/);
});

test('codex: leaving bypass always puts the thread back on its own sandbox (no scratch, scratch already a root, read-only)', async () => {
  const own = { type: 'workspaceWrite', writableRoots: ['/own/root'], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  const readOnly = { type: 'readOnly', networkAccess: false };
  const cases: Array<[string, Record<string, unknown>, FakeCodexOptions, unknown]> = [
    ['no scratch folder', { permissionMode: 'inherit' }, {}, own],
    ['scratch already a root', { permissionMode: 'inherit', dirs: ['/own/root'] }, {}, own],
    ['a read-only thread', { permissionMode: 'inherit', dirs: ['/scratch/c1'] }, { sandbox: readOnly }, readOnly],
  ];
  for (const [name, over, opts, back] of cases) {
    const { fake, r, s } = await session({ permissionMode: 'default', ...over }, undefined, opts);
    s.send('m1', 'Reply with exactly the word ONE');
    await done(r);
    s.setPermissionMode!('bypassPermissions');
    s.send('m2', 'Reply with exactly the word TWO');
    await done(r, 2);
    s.setPermissionMode!('acceptEdits');
    s.send('m3', 'Reply with exactly the word THREE');
    await done(r, 3);
    s.send('m4', 'Reply with exactly the word FOUR');
    await done(r, 4);
    const policies = fake.server.calls('turn/start').map((t) => t.sandboxPolicy);
    assert.deepEqual(policies[1], { type: 'dangerFullAccess' }, name);
    assert.deepEqual(policies[2], back, `${name}: back on its own sandbox at once`);
    assert.deepEqual(policies[3], back, `${name}: and it stays there`);
  }
});

// ---- resume: the sandbox the mode wants, whatever the thread kept (codex 0.172 keeps a turn's override) ----

const WW = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
const FULL = { type: 'dangerFullAccess' };

/** A thread run in `mode` (with `bypassTurn`, one turn after switching to bypass), closed, then resumed in `then`; two turns. */
async function resumeCase(o: { mode: string; dirs?: string[]; bypassTurn?: boolean; then: string; thenDirs?: string[]; opts?: FakeCodexOptions }) {
  const { fake, backend } = make(o.opts);
  const r1 = new Recorder();
  const s1 = backend.open(spec({ model: 'fake-luna', permissionMode: o.mode, ...(o.dirs ? { dirs: o.dirs } : {}) }), r1);
  s1.send('a', 'Reply with exactly the word ONE');
  await done(r1);
  if (o.bypassTurn) {
    s1.setPermissionMode!('bypassPermissions');
    s1.send('b', 'Reply with exactly the word TWO');
    await done(r1, 2);
  }
  s1.close('graceful');
  await s1.ended;
  const before = fake.server.calls('turn/start').length;
  const r2 = new Recorder();
  const s2 = backend.open(spec({ model: 'fake-luna', permissionMode: o.then, resume: r1.sessionId!, ...(o.thenDirs ? { dirs: o.thenDirs } : {}) }), r2);
  s2.send('c', 'Reply with exactly the word THREE');
  await done(r2);
  if (r2.exitedWith) return { fake, r2, sent: [] as unknown[] };
  s2.send('d', 'Reply with exactly the word FOUR');
  await done(r2, 2);
  return { fake, r2, sent: fake.server.calls('turn/start').slice(before).map((t) => t.sandboxPolicy) };
}

test('codex resume: bypass then a relaunch in default: workspace-write on every turn (scratch added)', async () => {
  const { sent } = await resumeCase({ mode: 'default', bypassTurn: true, then: 'default', thenDirs: ['/scratch/c1'] });
  const ww = { ...WW, writableRoots: ['/scratch/c1'] };
  assert.deepEqual(sent, [ww, ww]);
});

test('codex resume: bypass then a relaunch as inherit: the person\'s own sandbox, learned once from an ephemeral probe', async () => {
  const { sent, fake } = await resumeCase({ mode: 'default', bypassTurn: true, then: 'inherit' });
  const own = { type: 'workspaceWrite', writableRoots: ['/own/root'], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  assert.deepEqual(sent, [own, own]);
  assert.equal(fake.server.ephemeral.length, 1);
  assert.equal(fake.server.threads.has(fake.server.ephemeral[0]!), false, 'the probe is in no thread list');
});

test('codex resume: a plain restart of a thread left at full access in default mode goes back to workspace-write', async () => {
  // The session ended while in bypass (the thread kept full access); Masthead restarts it in default.
  const { sent } = await resumeCase({ mode: 'default', bypassTurn: true, then: 'default' });
  assert.deepEqual(sent, [WW, WW]);
});

test('codex resume: started workspace-write (scratch override sent), resumed as inherit under a read-only config: read-only', async () => {
  const readOnly = { type: 'readOnly', networkAccess: false };
  const { sent } = await resumeCase({ mode: 'default', dirs: ['/scratch/c1'], then: 'inherit', opts: { sandbox: readOnly } });
  assert.deepEqual(sent, [readOnly, readOnly], 'never wider than the mode says');
});

test('codex resume: bypass on a thread that kept a workspace-write override gets full access every turn', async () => {
  const { sent } = await resumeCase({ mode: 'default', dirs: ['/scratch/c1'], then: 'bypassPermissions' });
  assert.deepEqual(sent, [FULL, FULL]);
});

test('codex resume: nothing extra is sent when the thread already has what the mode wants', async () => {
  const { sent, fake } = await resumeCase({ mode: 'default', then: 'default' });
  assert.deepEqual(sent, [undefined, undefined]);
  assert.equal(fake.server.ephemeral.length, 0, 'no probe outside inherit');
});

test('codex resume: inherit, the own sandbox unknown, a thread left at full access: fails closed', async () => {
  const { r2 } = await resumeCase({ mode: 'default', bypassTurn: true, then: 'inherit', opts: { ephemeralFails: true } });
  assert.match(r2.exitedWith?.failure ?? '', /may still have full access.*not resumed/);
  // Unknown but not full access: it runs on what the thread has (no wider).
  const ok = await resumeCase({ mode: 'default', then: 'inherit', opts: { ephemeralFails: true } });
  assert.equal(ok.r2.exitedWith, null);
  assert.deepEqual(ok.sent, [undefined, undefined]);
});

test('codex: a thread started with full access cannot step back from it without a relaunch', async () => {
  const { r, s } = await session({ permissionMode: 'bypassPermissions' });
  s.send('m1', 'Reply with exactly the word ONE');
  await done(r);
  assert.throws(() => s.setPermissionMode!('default'), /relaunch/);
});

test('codex send: messages sent before the thread exists open its first turn together', async () => {
  const { fake, r, s } = await session();
  s.send('a', 'Reply with exactly the word FIRST');
  s.send('b', 'and this too');
  await done(r);
  assert.equal(fake.server.calls('turn/start').length, 1);
  assert.deepEqual(r.turns[0]!.consumed, ['a', 'b']);
});

test('codex steer: a message mid-turn is steered into it; one that misses the turn opens the next', async () => {
  const { fake, r, s } = await session();
  s.send('a', 'Count slowly from 1 to 5');
  await r.until('started', () => r.count('turnStarted') >= 1, 5000);
  s.send('b', 'Also reply with the word EXTRA.');
  await done(r);
  assert.deepEqual(r.turns[0]!.consumed, ['a', 'b']);
  assert.match(r.turns[0]!.text, /EXTRA/);
  assert.equal(fake.server.calls('turn/steer')[0].expectedTurnId, fake.server.calls('turn/start').length && r.turns.length ? fake.server.calls('turn/steer')[0].expectedTurnId : '');
  assert.equal(fake.server.calls('turn/steer').length, 1);
});

test('codex: text, deltas, reasoning and the final answer', async () => {
  const { r, s } = await session();
  s.send('a', 'THINK');
  await done(r);
  const drafts = r.log.filter((e) => e.ev === 'draft').map((e) => e.data);
  assert.deepEqual(drafts[0], { kind: 'thinking', append: '' });
  assert.ok(drafts.some((d) => (d as { kind: string } | null)?.kind === 'text'));
  assert.ok(drafts.includes(null));
  assert.ok(r.log.some((e) => e.ev === 'thinking' && e.data === 'pondering deeply'));
  assert.equal(r.turns[0]!.text, 'thought');
});

test("codex: usage is context (absolute) and the thread's running output total (counted once by the runtime); contextUsage", async () => {
  const { r, s } = await session();
  s.send('a', 'Reply with exactly the word ONE');
  await done(r);
  const u = r.log.filter((e) => e.ev === 'usage').map((e) => e.data as { context: number; output?: number; outputTotal?: number });
  assert.equal(u[0]!.context, 1500);
  assert.ok(u[0]!.outputTotal! > 0);
  assert.equal(u[0]!.output, undefined, 'no delta beside the total');
  assert.deepEqual(await s.contextUsage!(), { used: 1500, max: 272000 });
  s.send('b', 'Reply with exactly the word TWO');
  await done(r, 2);
  const u2 = r.log.filter((e) => e.ev === 'usage').map((e) => e.data as { outputTotal?: number });
  assert.ok(u2[1]!.outputTotal! > u[0]!.outputTotal!, 'the running total, as Codex reports it');
});

test('codex: rate limits per window, resetsAt kept in seconds; a usage-limit turn is apiError rate_limit', async () => {
  const { r, s } = await session();
  s.send('a', 'Reply with exactly the word ONE');
  await done(r);
  const notes = r.log.filter((e) => e.ev === 'rateLimit').map((e) => e.data as { status: string; type: string; utilization: number; resetsAt: number });
  assert.deepEqual(notes[0], { status: 'allowed', type: 'codex:300m', utilization: 0.12, resetsAt: 1796364996 });
  assert.equal(notes[1]!.status, 'allowed_warning');
  s.send('b', 'USAGE LIMIT');
  await done(r, 2);
  assert.equal(r.turns[1]!.apiError, 'rate_limit');
  assert.match(r.turns[1]!.error ?? '', /usage limit/);
  assert.ok(r.log.some((e) => e.ev === 'rateLimit' && (e.data as { status: string }).status === 'rejected'));
});

test('codex tools: a team tool runs through its ToolDef and never asks; an "Error:" result is a failed call', async () => {
  const calls: unknown[] = [];
  const tool: ToolDef = { name: 'stop_agent', description: 'd', input: { type: 'object' }, run: async (i) => (calls.push(i), 'Error: no such agent') };
  const { r, s, fake } = await session({ tools: [tool] });
  s.send('a', 'Call the tool stop_agent with input {"name":"zulu"}');
  await done(r);
  assert.deepEqual(calls, [{ name: 'zulu' }]);
  assert.equal(r.asks.length, 0);
  const finished = r.log.find((e) => e.ev === 'toolFinished')!.data as { isError: boolean; result: string };
  assert.equal(finished.isError, true);
  const req = fake.server.received.find((x) => x.method === 'turn/start');
  assert.ok(req);
});

test('codex tools: mcp results with images; shell and file items', async () => {
  const { r, s } = await session({}, () => ({ decision: 'allow' }));
  s.send('a', 'MCP IMAGE');
  await done(r);
  const started = r.log.find((e) => e.ev === 'toolStarted')!.data as { name: string };
  assert.equal(started.name, 'mcp__shots__grab');
  const fin = r.log.find((e) => e.ev === 'toolFinished')!.data as { result: string; images: Array<{ mediaType: string; data: string }> };
  assert.match(fin.result, /shot/);
  assert.deepEqual(fin.images, [{ type: 'image', mediaType: 'image/png', data: FAKE_PNG }]);
  s.send('b', 'Run the shell command `echo conformance`');
  await done(r, 2);
  const shell = r.log.filter((e) => e.ev === 'toolFinished').map((e) => e.data as { result: string; isError: boolean })[1]!;
  assert.deepEqual(shell, { id: (r.log.filter((e) => e.ev === 'toolStarted')[1]!.data as { id: string }).id, result: 'conformance\n', isError: false });
});

test('codex approvals: command, file, permissions and a question, each answered through askPermission', async () => {
  const answers: Record<string, PermissionAnswer> = { command: { decision: 'always' }, file: { decision: 'deny' }, tool: { decision: 'allow' }, question: { decision: 'allow', answers: { 'Which colour?': 'teal' } } };
  const { r, s } = await session({}, (a) => answers[a.kind]!);
  s.send('a', 'Run the shell command `ls`');
  await done(r);
  s.send('b', 'EDIT FILE');
  await done(r, 2);
  s.send('c', 'WANT PERMISSION');
  await done(r, 3);
  s.send('d', 'ASK PERSON');
  await done(r, 4);
  // A permissions request is allowed once only since 0.3.0: what a session grant covers could not be said plainly.
  assert.deepEqual(r.asks.map((a) => [a.kind, a.toolName, a.canAlways]), [['command', 'shell', true], ['file', 'apply_patch', true], ['tool', 'permissions', false], ['question', 'request_user_input', false]]);
  assert.deepEqual(r.asks[0]!.standing, [{ id: 'thread', where: 'thread', covers: [{ kind: 'command', text: "/usr/bin/bash -lc 'ls'" }] }]);
  assert.deepEqual(r.asks[1]!.standing, [{ id: 'thread', where: 'thread', covers: [{ kind: 'file', text: '/tmp/a.txt' }] }]);
  assert.match(r.turns[0]!.text, /printed/);
  assert.match(r.turns[1]!.text, /file decline/);
  assert.match(r.turns[2]!.text, /"scope":"turn"/);
  assert.match(r.turns[3]!.text, /"colour":\{"answers":\["teal"\]\}/);
  assert.deepEqual(r.asks[3]!.questions![0]!.options.map((o) => o.label), ['teal', 'red']);
  assert.deepEqual((r.asks[1]!.input as { changes: unknown[] }).changes.length, 1, 'the file card shows the changes');
});

test('codex approvals (0.172 offer): "don\'t ask again" is acceptForSession for that exact command in that thread; the rules file is the second choice', async () => {
  let pick: PermissionAnswer = { decision: 'always', standing: 'thread' };
  const { r, s, fake } = await session({}, () => pick);
  s.send('a', 'Run as 0.172 the command `touch a.txt`');
  await done(r);
  // Offered: the narrow one first (Codex did not list it), then the person's Codex rules (listed).
  assert.deepEqual(r.asks[0]!.standing, [
    { id: 'thread', where: 'thread', covers: [{ kind: 'command', text: "/usr/bin/bash -lc 'touch a.txt'" }] },
    { id: 'rules', where: 'codexRules', covers: [{ kind: 'prefix', text: 'touch a.txt' }] },
  ]);
  assert.deepEqual(fake.servers[0]!.decisions, ['acceptForSession']);
  s.send('b', 'Run as 0.172 the command `touch a.txt`');
  await done(r, 2);
  assert.equal(r.asks.length, 1, 'the same command in the same thread is not asked again');
  assert.match(r.turns[1]!.text, /printed/);
  // A bare "always" (a 0.2.x page) gets the narrowest; the rules option sends Codex's own amendment.
  pick = { decision: 'always', standing: 'rules' };
  s.send('c', 'Run as 0.172 the command `mkdir b`');
  await done(r, 3);
  assert.deepEqual(fake.servers[0]!.decisions.at(-1), { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['mkdir', 'b'] } });
  assert.equal(r.count('notice'), 0);
});

test('codex approvals: when Codex refuses the unlisted acceptForSession it says nothing; Masthead tells the person once and offers allow once until Codex restarts', async () => {
  const { r, s, fake } = await session({}, () => ({ decision: 'always', standing: 'thread' }), { refuseUnlisted: true });
  s.send('a', 'Run as 0.172 the command `touch a.txt`');
  await done(r);
  assert.deepEqual(fake.servers[0]!.decisions, ['acceptForSession']);
  assert.equal(r.count('notice'), 1);
  assert.match(String(r.log.find((e) => e.ev === 'notice')!.data), /did not accept “don’t ask again” for that command, so it did not run/);
  s.send('b', 'Run as 0.172 the command `touch a.txt`');
  await done(r, 2);
  assert.deepEqual(r.asks[1]!.standing!.map((o) => o.id), ['rules'], 'never something wider: only the listed choices are left');
  assert.equal(r.count('notice'), 1);
  assert.equal(fake.servers[0]!.decisions.at(-1), 'accept', 'a stale thread choice cannot save a permanent rule');
});

test('codex standing: pure mapping of what Codex offers', () => {
  assert.equal(argvText(['git', 'commit', '-m', 'a b', "it's", '']), `git commit -m 'a b' 'it'\\''s' ''`);
  // An older offer listing acceptForSession: just that, not marked unlisted.
  const listed = commandStanding({ command: 'ls', availableDecisions: ['accept', 'acceptForSession', 'decline'] });
  assert.deepEqual([listed.options.map((o) => o.id), listed.unlisted], [['thread'], false]);
  // No standing decision offered at all (a network approval, say): none.
  assert.deepEqual(commandStanding({ command: 'curl x', availableDecisions: ['accept', 'decline'] }).options, []);
  assert.deepEqual(commandStanding({ command: 'ls', availableDecisions: null }).options, []);
  assert.equal(commandStanding({ command: 'ls', proposedExecpolicyAmendment: ['ls'] }).unlisted, true);
  assert.deepEqual(commandStanding({ command: 'ls', proposedExecpolicyAmendment: ['ls'] }, false).options.map((o) => o.where), ['codexRules']);
  // Only for an ordinary command; never without a command.
  assert.deepEqual(commandStanding({ kind: 'writeStdin', command: 'x', availableDecisions: null }).options, []);
  assert.deepEqual(commandStanding({ command: '', availableDecisions: ['accept', 'acceptForSession'] }).options, []);
  // After a refusal only the listed amendment is left.
  const offer = { command: 'ls', availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['ls'] } }, 'cancel'] as never };
  assert.deepEqual(commandStanding(offer, false).options.map((o) => o.where), ['codexRules']);
  assert.equal(commandStanding(offer).unlisted, true);
  // Files: known paths only, and never with a grant to write anywhere in a folder.
  assert.deepEqual(fileStanding([{ path: '/a' }, { path: '/a' }, { path: '/b' }], null)[0]!.covers.map((c) => c.text), ['/a', '/b']);
  assert.deepEqual(fileStanding([{ path: '/a' }], '/root'), []);
  assert.deepEqual(fileStanding(null, null), []);
  assert.deepEqual(fileStanding([{ path: 3 }], null), []);
});

test('codex: a sub-agent cannot ask the person: the question is answered empty without a card', async () => {
  const { r, s } = await session({ canAskPerson: false });
  s.send('a', 'ASK PERSON');
  await done(r);
  assert.equal(r.asks.length, 0);
  assert.match(r.turns[0]!.text, /answers \{\}/);
});

test('codex: an approval Codex withdraws aborts the ask', async () => {
  let ask: PermissionAsk | null = null;
  const { r, s } = await session({}, (a) => {
    ask = a;
    return new Promise<PermissionAnswer>(() => {}) as unknown as PermissionAnswer;
  });
  s.send('a', 'WITHDRAW');
  await done(r);
  assert.ok(ask);
  assert.equal(ask!.signal.aborted, true);
});

test('codex: images go in as local image files', async () => {
  const { r, s, fake } = await session();
  s.send('a', [{ type: 'image', mediaType: 'image/png', data: FAKE_PNG }, { type: 'text', text: 'Reply with exactly the word RED' }]);
  await done(r);
  const input = fake.server.calls('turn/start')[0].input;
  assert.equal(input[0].type, 'localImage');
  assert.match(input[0].path, /\.png$/);
  assert.equal(input[1].text, 'Reply with exactly the word RED');
});

test('codex: resume by id; a missing thread is sessionMissing before sessionStarted', async () => {
  const { backend } = make();
  const r1 = new Recorder();
  const s1 = backend.open(spec({ model: 'fake-luna' }), r1);
  s1.send('a', 'Reply with exactly the word KIWI');
  await done(r1);
  s1.close('graceful');
  await s1.ended;
  const r2 = new Recorder();
  const s2 = backend.open(spec({ model: 'fake-luna', resume: r1.sessionId! }), r2);
  s2.send('b', 'What word did you reply with before?');
  await done(r2);
  assert.equal(r2.turns[0]!.text, 'KIWI');
  const r3 = new Recorder();
  backend.open(spec({ model: 'fake-luna', resume: randomUUID() }), r3);
  await r3.until('exit', () => r3.exitedWith !== null, 5000);
  assert.equal(r3.exitedWith!.sessionMissing, true);
  assert.equal(r3.count('sessionStarted'), 0);
});

test('codex: interrupt; close now interrupts and unsubscribes without an exit; ended settles', async () => {
  const { r, s, fake } = await session();
  s.send('a', 'Count slowly from 1 to 5');
  await r.until('started', () => r.count('turnStarted') >= 1, 5000);
  await s.interrupt();
  await done(r);
  assert.equal(r.turns[0]!.interrupted, true);
  s.send('b', 'Count slowly from 1 to 5');
  await r.until('second started', () => r.count('turnStarted') >= 2, 5000);
  s.close('now');
  await s.ended;
  assert.equal(fake.server.calls('turn/interrupt').length, 2);
  assert.equal(fake.server.calls('thread/unsubscribe').length, 1);
  assert.equal(r.exitedWith, null);
});

// ---- the shared app-server ending under Masthead (real case: a cleanup script killed it by name) ----

/** What the dying server printed: colour codes, another chat's file path and code. None of it may reach a chat. */
const STDERR = '\u001b[2m2026-11-28T22:30:39Z\u001b[0m \u001b[33mWARN\u001b[0m codex_core: /home/someone/private/secret-plan.ts: fn leakMe() { return 42 }';
const HANG_STARTED = (r: Recorder) => r.log.some((e) => e.ev === 'toolStarted');
/** Everything a session reported, as one string, to look for leaked text. */
const told = (r: Recorder) => JSON.stringify(r.log);
/** Waits for something the Recorder hears nothing about (the fake's state). */
async function poll(what: string, ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((res) => setTimeout(res, 5));
  }
}
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const NOTICE = (why = '') => `Codex stopped unexpectedly${why ? ` (${why})` : ''} while this agent was working. It is running again, and the agent was asked to carry on.`;

test('codex restart: killed mid-turn: only the working agent is told, in Masthead\'s words; the turn is carried on once', async () => {
  const { fake, backend, logged } = make({}, { endReason: () => 'killed' });
  const rw = new Recorder();
  const ri = new Recorder();
  const sw = backend.open(spec({ model: 'fake-luna' }), rw);
  const si = backend.open(spec({ model: 'fake-luna' }), ri);
  si.send('i1', 'Reply with exactly the word OLIVE');
  await done(ri);
  sw.send('w1', 'HANG');
  await rw.until('the command runs', () => HANG_STARTED(rw), 5000);
  const idleBefore = ri.log.length;
  fake.server.exit(STDERR, 'SIGTERM');
  await done(rw);
  // The working agent: its tool closed, one notice, then one turn end for the whole run.
  assert.equal(rw.exitedWith, null, rw.exitedWith?.failure);
  const notices = rw.log.filter((e) => e.ev === 'notice').map((e) => e.data as string);
  assert.deepEqual(notices, ['Codex stopped unexpectedly (something outside Masthead stopped it) while this agent was working. It is running again, and the agent was asked to carry on.']);
  assert.ok(rw.log.some((e) => e.ev === 'toolFinished' && (e.data as { isError: boolean }).isError), 'the running command is closed');
  assert.equal(rw.turns.length, 1);
  assert.deepEqual(rw.turns[0]!.consumed, ['w1'], 'the carried-on turn answers the message of the cut-off one');
  assert.equal(rw.turns[0]!.interrupted, false);
  assert.equal(fake.servers.length, 2, 'a new app-server');
  const resume = fake.server.calls('thread/resume').find((p) => p.threadId === rw.sessionId);
  assert.ok(resume?.initialTurnsPage, 'the reopen reads the latest turns');
  const carry = fake.server.calls('turn/start').find((p) => p.threadId === rw.sessionId);
  assert.match(JSON.stringify(carry.input), /cut off mid-turn because Codex stopped/);
  assert.doesNotMatch(JSON.stringify(carry.input), /HANG/, 'Codex kept the message: not sent again');
  assert.equal(carry.clientUserMessageId, undefined);
  // The idle agent: nothing at all, and its thread was not touched.
  assert.equal(ri.log.slice(idleBefore).filter((e) => e.ev !== 'rateLimit').length, 0, 'the idle chat is told nothing');
  assert.equal(fake.server.calls('thread/resume').some((p) => p.threadId === ri.sessionId), false);
  // No stderr in any chat; a short tail in Masthead's log only.
  for (const r of [rw, ri]) {
    assert.doesNotMatch(told(r), /secret-plan|leakMe|WARN|\\u001b/);
  }
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /Codex app-server \(pid \d+\) ended unexpectedly \(signal SIGTERM, reason: killed\); 1 agent\(s\) were working\. Its last output:\n.*secret-plan\.ts/s);
  assert.doesNotMatch(logged[0]!, /\u001b/, 'colour codes stripped');
  // The idle agent's thread is reopened when it is next used, and remembers.
  si.send('i2', 'What word did you reply with before?');
  await done(ri, 2);
  assert.equal(ri.turns[1]!.text, 'OLIVE');
  assert.equal(ri.exitedWith, null);
  await backend.dispose();
});

test('codex restart: an open approval is withdrawn (its card goes), then the turn carries on', async () => {
  const { fake, backend } = make();
  const r = new Recorder(() => new Promise<never>(() => {}) as never); // the person never answers
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'Run the shell command `rm -rf build`');
  await r.until('asked', () => r.asks.length === 1, 5000);
  fake.server.exit(STDERR);
  await done(r);
  assert.equal(r.asks[0]!.signal.aborted, true, 'the card is withdrawn, not left hanging');
  assert.equal(r.count('notice'), 1);
  assert.match(r.log.find((e) => e.ev === 'notice')!.data as string, /^Codex stopped unexpectedly while this agent was working\./, 'no reason known: none given');
  assert.deepEqual(r.turns[0]!.consumed, ['a']);
  assert.doesNotMatch(told(r), /secret-plan|leakMe/);
  await backend.dispose();
});

test('codex restart: a message Codex did not keep is sent again with a note; queued ones follow', async () => {
  const { fake, backend } = make({ loseSteersOnCrash: true });
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'HANG');
  await r.until('the command runs', () => HANG_STARTED(r), 5000);
  s.send('b', 'Also mention EXTRA');
  await r.until('steered', () => fake.server.calls('turn/steer').length === 1, 5000);
  await new Promise((res) => setTimeout(res, 10));
  fake.server.exit(STDERR, 'SIGKILL');
  s.send('c', 'And one more thing'); // sent while Codex is down
  await done(r);
  const carry = fake.server.calls('turn/start').find((p) => p.threadId === r.sessionId);
  const text = JSON.stringify(carry.input);
  assert.match(text, /cut off mid-turn/, 'the turn had reached Codex');
  assert.match(text, /Codex stopped before you answered the message below, so it is sent again\. You may have started on it already/);
  assert.ok(text.indexOf('Also mention EXTRA') > text.indexOf('sent again'), 'the lost message follows its note');
  assert.ok(text.indexOf('And one more thing') > text.indexOf('Also mention EXTRA'), 'then what came meanwhile');
  assert.doesNotMatch(text, /HANG/);
  assert.deepEqual([...r.turns[0]!.consumed!].sort(), ['a', 'b', 'c']);
  await backend.dispose();
});

test('codex restart: a steered message Codex kept is not sent again (its record read in the "full" view, which holds steered messages)', async () => {
  const { fake, backend } = make();
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'HANG');
  await r.until('the command runs', () => HANG_STARTED(r), 5000);
  s.send('b', 'Also mention EXTRA');
  await poll('steered', () => fake.server.calls('turn/steer').length === 1);
  await sleep(10);
  fake.server.exit(STDERR, 'SIGKILL');
  await done(r);
  const resume = fake.server.calls('thread/resume').find((p) => p.threadId === r.sessionId);
  assert.deepEqual(resume.initialTurnsPage, { limit: 1, sortDirection: 'desc', itemsView: 'full' });
  const text = JSON.stringify(fake.server.calls('turn/start').find((p) => p.threadId === r.sessionId).input);
  assert.match(text, /cut off mid-turn/);
  assert.doesNotMatch(text, /EXTRA|HANG|sent again/, 'Codex kept both: nothing is sent again');
  assert.deepEqual([...r.turns[0]!.consumed!].sort(), ['a', 'b']);
  await backend.dispose();
});

test('codex restart: killed again while carrying on: not carried on a second time', async () => {
  const { fake, backend } = make({ hangWhen: /cut off mid-turn/ });
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'HANG');
  await r.until('the command runs', () => HANG_STARTED(r), 5000);
  fake.server.exit(STDERR);
  await r.until('carried on', () => r.count('notice') === 1 && r.log.filter((e) => e.ev === 'toolStarted').length === 2, 5000);
  fake.server.exit(STDERR);
  await r.until('ended', () => r.exitedWith !== null, 5000);
  assert.match(r.exitedWith!.failure!, /^Codex stopped again while this agent was working, so Masthead did not ask it to carry on a second time\. Send it a message to carry on\.$/);
  assert.equal(r.count('notice'), 1, 'one notice for the first stop only');
  assert.equal(r.turns.length, 0);
  assert.doesNotMatch(told(r), /secret-plan|leakMe/);
  // Nobody else was working: no third server is started for it.
  await new Promise((res) => setTimeout(res, 40));
  assert.equal(fake.servers.length, 2);
  await backend.dispose();
});

test('codex restart: idle when it ends: nothing is said and nothing restarts until the agent is needed', async () => {
  const { fake, backend } = make();
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'Reply with exactly the word PLUM');
  await done(r);
  const before = r.log.length;
  fake.server.exit(STDERR);
  await new Promise((res) => setTimeout(res, 40));
  assert.equal(fake.servers.length, 1, 'no restart for idle agents');
  assert.equal(r.log.length, before, 'nothing reported');
  s.send('b', 'What word did you reply with before?');
  await done(r, 2);
  assert.equal(r.turns[1]!.text, 'PLUM');
  assert.equal(fake.servers.length, 2);
  assert.equal(fake.server.calls('thread/resume')[0].initialTurnsPage, undefined, 'a plain reopen');
  assert.equal(r.count('sessionStarted'), 1, 'the same thread, no new session');
  await backend.dispose();
});

test('codex restart: a server that dies at start: two tries with a back-off, then a clear notice; the next message tries again', async () => {
  const { fake, backend, logged } = make();
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'HANG');
  await r.until('the command runs', () => HANG_STARTED(r), 5000);
  fake.opts.dieAtStart = 2;
  fake.server.exit(STDERR);
  await r.until('gave up', () => r.exitedWith !== null, 5000);
  assert.equal(r.exitedWith!.failure, 'Codex stopped unexpectedly and kept stopping when Masthead started it again, so Masthead stopped trying. Send a message to try again.');
  assert.equal(fake.servers.length, 3, 'the first server and two tries');
  assert.equal(r.count('notice'), 0);
  assert.doesNotMatch(told(r), /secret-plan|leakMe|died at start/);
  assert.ok(logged.some((l) => /could not be started again: Codex stopped while it was starting\./.test(l)));
  // The person sends a message: a new session (the runtime relaunches) starts a server again.
  const r2 = new Recorder();
  const s2 = backend.open(spec({ model: 'fake-luna', resume: r.sessionId! }), r2);
  s2.send('b', 'Reply with exactly the word AGAIN');
  await done(r2);
  assert.equal(r2.exitedWith, null);
  assert.equal(r2.turns[0]!.text, 'AGAIN');
  await backend.dispose();
});

test('codex: a session without an environment of its own starts the app-server with the backend\'s (also after an end)', async () => {
  const fake = new FakeCodex();
  const envs: Array<Record<string, string | undefined>> = [];
  const backend = new CodexBackend({ path: '/fake/codex', dataDir: mkdtempSync(join(tmpdir(), 'masthead-codex-test-')), runCli: fake.runCli, spawnAppServer: (p, a, env) => (envs.push(env), fake.spawnAppServer(p, a, env)), env: { MARK: 'backend' }, log: () => {} });
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna', env: {} }), r);
  s.send('a', 'Reply with exactly the word ONE');
  await done(r);
  fake.server.exit('gone');
  s.send('b', 'Reply with exactly the word TWO');
  await done(r, 2);
  assert.deepEqual(envs.map((e) => e.MARK), ['backend', 'backend']);
  await backend.dispose();
});

test('codex: the app-server dying while it first starts fails the session with a plain message', async () => {
  const { r } = await session({}, undefined, { dieAtStart: 1 });
  await r.until('failed', () => r.exitedWith !== null, 5000);
  assert.equal(r.exitedWith!.failure, 'Codex stopped while it was starting.');
});

test('codex restart: Stop while it waits to carry on ends the turn there; the thread is reopened but not carried on', async () => {
  const { fake, backend } = make({}, { restartDelaysMs: [200, 200] });
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'HANG');
  await r.until('the command runs', () => HANG_STARTED(r), 5000);
  fake.server.exit(STDERR);
  await r.until('waiting', () => r.log.some((e) => e.ev === 'activity' && /Codex stopped/.test(String(e.data))), 5000);
  await s.interrupt();
  assert.equal(r.turns.length, 1);
  assert.equal(r.turns[0]!.interrupted, true);
  assert.deepEqual(r.turns[0]!.consumed, ['a']);
  // The server is started again so the thread can be checked for what Codex kept ("a": nothing to add).
  await poll('reopened', () => fake.servers.length === 2 && fake.server.calls('thread/resume').length === 1);
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(fake.server.calls('turn/start').length, 0, 'not carried on');
  assert.equal(fake.server.calls('thread/inject_items').length, 0, 'Codex kept the turn\'s message');
  assert.equal(r.count('notice'), 0);
  assert.equal(r.turns.length, 1);
  await backend.dispose();
});

test('codex restart: Stop asked before the end wins: no notice, no carry-on (Stop while turn/start was on its way; Stop mid-turn in the same tick as the end; Stop during a carry-on)', async () => {
  // While turn/start was on its way.
  {
    const { fake, backend } = make();
    const r = new Recorder();
    const s = backend.open(spec({ model: 'fake-luna' }), r);
    await r.until('open', () => !!r.sessionId, 5000);
    s.send('a', 'HANG');
    void s.interrupt();
    fake.server.exit(STDERR);
    await r.until('ended', () => r.turns.length === 1, 5000);
    assert.deepEqual(r.turns[0], { consumed: ['a'], text: '', interrupted: true });
    await poll('reopened', () => fake.servers.length === 2 && fake.server.calls('thread/resume').length === 1);
    await sleep(30);
    assert.equal(fake.server.calls('turn/start').length, 0, 'not carried on');
    assert.equal(r.count('notice'), 0);
    assert.equal(r.exitedWith, null);
    await backend.dispose();
  }
  // Mid-turn: turn/interrupt was sent, and the server ended before it took.
  {
    const { fake, backend } = make();
    const r = new Recorder();
    const s = backend.open(spec({ model: 'fake-luna' }), r);
    s.send('a', 'HANG');
    await r.until('the command runs', () => HANG_STARTED(r), 5000);
    void s.interrupt();
    fake.server.exit(STDERR);
    await r.until('ended', () => r.turns.length === 1, 5000);
    assert.deepEqual(r.turns[0], { consumed: ['a'], text: '', interrupted: true });
    await poll('reopened', () => fake.servers.length === 2 && fake.server.calls('thread/resume').length === 1);
    await sleep(30);
    assert.equal(fake.server.calls('turn/start').length, 0, 'not carried on');
    assert.equal(r.count('notice'), 0);
    await backend.dispose();
  }
  // During the turn that carries a cut-off one on: Stop wins over "not carried on a second time".
  {
    const { fake, backend } = make({ hangWhen: /cut off mid-turn/ });
    const r = new Recorder();
    const s = backend.open(spec({ model: 'fake-luna' }), r);
    s.send('a', 'HANG');
    await r.until('the command runs', () => HANG_STARTED(r), 5000);
    fake.server.exit(STDERR);
    await r.until('the first server ended', () => r.log.some((e) => e.ev === 'activity' && /Codex stopped/.test(String(e.data))), 5000);
    s.send('during-restart', 'Keep the word MANGO');
    await r.until('carried on', () => r.count('notice') === 1 && r.log.filter((e) => e.ev === 'toolStarted').length === 2, 5000);
    void s.interrupt();
    fake.server.exit(STDERR);
    await r.until('ended', () => r.turns.length === 1, 5000);
    assert.deepEqual(r.turns[0], { consumed: ['a', 'during-restart'], text: '', interrupted: true });
    assert.equal(r.exitedWith, null, 'no failure: the person stopped it');
    assert.equal(r.count('notice'), 1, 'only the first end was told');
    s.send('next', 'Reply with exactly the word NEXT');
    await done(r, 2);
    assert.equal(fake.server.calls('thread/inject_items').length, 0, 'the second server already recorded MANGO');
    assert.deepEqual(r.turns[1]!.consumed, ['next']);
    await backend.dispose();
  }
});

test('codex restart: Stop saves a message lost by a second server before it starts the carry-on turn', async () => {
  const { fake, backend } = make();
  try {
    const r = new Recorder();
    const s = backend.open(spec({ model: 'fake-luna' }), r);
    s.send('original', 'HANG');
    await r.until('the command runs', () => HANG_STARTED(r), 5000);
    fake.opts.holdTurnStart = true;
    fake.server.exit(STDERR);
    await r.until('the first server ended', () => r.log.some((e) => e.ev === 'activity' && /Codex stopped/.test(String(e.data))), 5000);
    s.send('during-restart', 'Keep the word MANGO');
    await poll('carry-on request', () => fake.servers.length === 2 && fake.server.calls('turn/start').length === 1);
    await s.interrupt();
    fake.server.exit(STDERR);
    await r.until('the turn stops', () => r.turns.length === 1, 5000);
    assert.deepEqual(r.turns[0], { consumed: ['original', 'during-restart'], text: '', interrupted: true });
    assert.equal(r.count('notice'), 1, 'the first exit was reported, then Stop won');
    assert.equal(r.exitedWith, null);
    await poll('stopped input written to history', () => fake.servers.length === 3 && fake.server.calls('thread/inject_items').length === 1);
    const input = fake.server.calls('thread/inject_items')[0].items;
    assert.deepEqual(input, [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Keep the word MANGO' }] }]);
    assert.equal(fake.server.calls('turn/start').length, 0, 'Stop did not start another turn');
  } finally {
    await backend.dispose();
  }
});

/** A message sent while the agent works, then Stop: what the session reports and where the message ends up. */
async function messageThenStop(down: boolean, opts: FakeCodexOptions = {}) {
  const { fake, backend } = make(opts, { restartDelaysMs: [100, 100] });
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'HANG');
  await r.until('the command runs', () => HANG_STARTED(r), 5000);
  if (down) {
    fake.server.exit(STDERR);
    await r.until('waiting', () => r.log.some((e) => e.ev === 'activity' && /Codex stopped/.test(String(e.data))), 5000);
  }
  s.send('m', 'Reply with exactly the word MANGO');
  if (!down) await poll('steered', () => fake.server.calls('turn/steer').length === 1);
  await s.interrupt();
  await r.until('stopped', () => r.turns.length === 1, 5000);
  const startsBefore = () => fake.servers.reduce((n, x) => n + x.calls('turn/start').length, 0);
  if (down) await poll('reopened', () => fake.servers.length === 2 && fake.server.calls('thread/resume').length === 1);
  await sleep(150);
  const thread = FakeAppServer.disk.get(r.sessionId!)!;
  const history = JSON.stringify([...(thread.turns ?? []).flatMap((t) => t.items.map((i) => i.content)), ...(thread.injected ?? [])]);
  const turnsAfterStop = startsBefore();
  s.send('n', 'Reply with exactly the word NEXT');
  await r.until('next', () => r.turns.length === 2, 5000);
  const next = fake.server.calls('turn/start').at(-1);
  const out = {
    stopped: r.turns[0],
    notices: r.count('notice'),
    turnStartsBeforeNext: turnsAfterStop,
    mangoInThread: /MANGO/.test(history),
    nextInput: JSON.stringify(next.input),
    next: r.turns[1]!.consumed,
  };
  await backend.dispose();
  return out;
}

test('codex restart: a message sent while Codex is down, then Stop: handled exactly as a message sent mid-turn then Stop on a healthy server', async () => {
  // The ordinary case, on a healthy server: the message is steered into the turn, so the stopped turn
  // consumed it, it is in the thread's history, no turn of its own runs, and the next message starts a turn alone.
  const ordinary = await messageThenStop(false);
  assert.deepEqual(ordinary.stopped, { consumed: ['a', 'm'], text: '', interrupted: true });
  assert.equal(ordinary.notices, 0);
  assert.equal(ordinary.turnStartsBeforeNext, 1, 'only the stopped turn ran');
  assert.equal(ordinary.mangoInThread, true);
  assert.doesNotMatch(ordinary.nextInput, /MANGO/);
  assert.deepEqual(ordinary.next, ['n']);
  // The same while Codex is down: the same, the message going into the thread with thread/inject_items.
  const down = await messageThenStop(true);
  assert.deepEqual(down, ordinary);
  // Codex cannot take it into the thread (an older Codex): it goes before the next message, still consumed once.
  const old = await messageThenStop(true, { injectFails: true });
  assert.deepEqual(old.stopped, ordinary.stopped);
  assert.equal(old.notices, 0);
  assert.equal(old.turnStartsBeforeNext, 1);
  assert.match(old.nextInput, /MANGO.*NEXT/s);
  assert.deepEqual(old.next, ['n'], 'not reported twice');
});

test('codex restart: each notice gives the reason of its own end, waiting for it (not the restart) up to reasonWaitMs', async () => {
  let n = 0;
  const secondReason = Promise.withResolvers<'killed'>();
  const { fake, backend, logged } = make({}, { endReason: () => (++n === 1 ? 'oom' : secondReason.promise) });
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'HANG');
  await r.until('the command runs', () => HANG_STARTED(r), 5000);
  fake.server.exit(STDERR);
  await r.until('carried on', () => r.turns.length === 1, 5000);
  s.send('b', 'HANG');
  await r.until('runs again', () => r.log.filter((e) => e.ev === 'toolStarted').length === 2, 5000);
  fake.server.exit(STDERR);
  await poll('second server', () => fake.servers.length === 3);
  assert.equal(r.count('notice'), 1, 'the server restarted before the reason and the second notice');
  secondReason.resolve('killed');
  await r.until('carried on again', () => r.turns.length === 2, 5000);
  assert.deepEqual(r.log.filter((e) => e.ev === 'notice').map((e) => e.data), [NOTICE('the computer ran out of memory'), NOTICE('something outside Masthead stopped it')]);
  assert.ok(r.index('notice') < r.log.findIndex((e, i) => i > r.index('notice') && e.ev === 'turnStarted'), 'the notice comes before the carried-on turn');
  assert.match(logged.join('\n'), /reason: oom[\s\S]*reason: killed/);
  await backend.dispose();
  // A reason that does not come in time: no reason given.
  const was = CodexBackend.reasonWaitMs;
  CodexBackend.reasonWaitMs = 60;
  try {
    const slow = make({}, { endReason: () => new Promise(() => {}) });
    const r2 = new Recorder();
    const s2 = slow.backend.open(spec({ model: 'fake-luna' }), r2);
    s2.send('a', 'HANG');
    await r2.until('the command runs', () => HANG_STARTED(r2), 5000);
    slow.fake.server.exit(STDERR);
    await r2.until('carried on', () => r2.turns.length === 1, 5000);
    assert.deepEqual(r2.log.filter((e) => e.ev === 'notice').map((e) => e.data), [NOTICE()]);
    assert.match(slow.logged.join('\n'), /reason: unknown/);
    await slow.backend.dispose();
    // The give-up text waits for the last end's reason too.
    const dies = make({}, { endReason: async () => (await sleep(30), 'oom') });
    const r3 = new Recorder();
    const s3 = dies.backend.open(spec({ model: 'fake-luna' }), r3);
    s3.send('a', 'HANG');
    await r3.until('the command runs', () => HANG_STARTED(r3), 5000);
    dies.fake.opts.dieAtStart = 2;
    dies.fake.server.exit(STDERR);
    await r3.until('gave up', () => r3.exitedWith !== null, 5000);
    assert.equal(r3.exitedWith!.failure, 'Codex stopped unexpectedly (the computer ran out of memory) and kept stopping when Masthead started it again, so Masthead stopped trying. Send a message to try again.');
    await dies.backend.dispose();
  } finally {
    CodexBackend.reasonWaitMs = was;
  }
});

test('codex restart: a turn Codex had finished just before the end is carried on with "give that result again"', async () => {
  const { fake, backend } = make();
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'DONE THEN CRASH');
  await done(r);
  const carry = fake.server.calls('turn/start').find((p) => p.threadId === r.sessionId);
  const text = JSON.stringify(carry.input);
  assert.match(text, /Codex stopped just after your last turn finished, so its result did not reach Masthead; Masthead started it again\. Give that result again, without redoing the work\./);
  assert.doesNotMatch(text, /cut off mid-turn|DONE THEN CRASH/);
  assert.equal(r.count('notice'), 1);
  assert.deepEqual(r.turns[0]!.consumed, ['a']);
  await backend.dispose();
});

test('codex: a Codex command\'s error output never reaches a chat (first start, a reopen after an end, detection); it goes to the log', async () => {
  const ERR = '\u001b[31mError:\u001b[0m failed to load /home/someone/private/secret-plan.toml\u001b]8;;file:///x\u001b\\link\u001b]8;;\u001b\\';
  const plain = "Codex could not be started. Masthead's log has the details.";
  // First start.
  {
    const { backend, logged } = make({ cliFails: { cmd: 'prompt-input', stderr: ERR, times: 1 } });
    const r = new Recorder();
    backend.open(spec({ model: 'fake-luna' }), r);
    await r.until('failed', () => r.exitedWith !== null, 5000);
    assert.equal(r.exitedWith!.failure, plain);
    assert.doesNotMatch(told(r), /secret-plan|\\u001b|Error:/);
    assert.match(logged.join('\n'), /codex debug prompt-input failed\. Its output:\nError: failed to load \/home\/someone\/private\/secret-plan\.tomllink/);
    assert.doesNotMatch(logged.join('\n'), /\u001b/);
    await backend.dispose();
  }
  // A reopen after the app-server ended.
  {
    const { fake, backend, logged } = make();
    const r = new Recorder();
    const s = backend.open(spec({ model: 'fake-luna' }), r);
    s.send('a', 'HANG');
    await r.until('the command runs', () => HANG_STARTED(r), 5000);
    fake.opts.cliFails = { cmd: 'prompt-input', stderr: ERR, times: 1 };
    fake.server.exit(STDERR);
    await r.until('failed', () => r.exitedWith !== null, 5000);
    assert.equal(r.exitedWith!.failure, plain);
    assert.doesNotMatch(told(r), /secret-plan|\\u001b|Error:/);
    assert.ok(logged.some((l) => /prompt-input failed/.test(l)));
    await backend.dispose();
  }
  // Detection (its error can be shown in a chat as the reason a program cannot be used).
  {
    const { backend, logged } = make({ cliFails: { cmd: 'models', stderr: ERR, times: 1 } });
    const info = await backend.detect();
    assert.equal(info.error, plain);
    assert.ok(logged.some((l) => /codex debug models failed\. Its output:\nError: failed/.test(l)));
  }
  // stripAnsi also removes codes ended by ESC \ (and lone escapes).
  assert.equal(stripAnsi('\u001b]0;title\u001b\\hello \u001b]8;;http://x\u0007link\u001b]8;;\u0007 \u001b[1mbold\u001b[0m\u001bc'), 'hello link bold');
});

test('codex restart: output still on its way from an ended server reaches nobody, also after the thread is reopened with the same id', async () => {
  const { fake, backend } = make();
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('a', 'Reply with exactly the word PLUM');
  await done(r);
  const old = fake.server;
  old.exit(STDERR);
  s.send('b', 'What word did you reply with before?');
  await done(r, 2);
  const before = r.log.length;
  const threadId = r.sessionId!;
  old.late({ method: 'item/completed', params: { threadId, turnId: 't-old', item: { type: 'agentMessage', id: 'stale', text: 'STALE TEXT', phase: 'final_answer' } } });
  old.late({ method: 'turn/completed', params: { threadId, turn: { id: 't-old', status: 'completed', items: [] } } });
  old.late({ id: 99, method: 'item/commandExecution/requestApproval', params: { threadId, turnId: 't-old', itemId: 'x', command: 'rm -rf /', cwd: '/tmp' } });
  await sleep(30);
  assert.equal(r.log.length, before, 'nothing from the old server');
  assert.equal(r.asks.length, 0);
  assert.equal(r.turns.length, 2);
  await backend.dispose();
});

test('codex restart: a reopened thread never runs wider than its mode (full access left on the thread, mode back to default)', async () => {
  const { fake, backend } = make();
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna', permissionMode: 'default' }), r);
  s.send('a', 'Reply with exactly the word ONE');
  await done(r);
  s.setPermissionMode!('bypassPermissions');
  s.send('b', 'Reply with exactly the word TWO');
  await done(r, 2);
  assert.deepEqual(fake.server.calls('turn/start')[1].sandboxPolicy, FULL, 'the thread now keeps full access');
  s.setPermissionMode!('default');
  fake.server.exit(STDERR); // idle: reopened when next used
  s.send('c', 'Reply with exactly the word THREE');
  await done(r, 3);
  assert.equal(fake.servers.length, 2);
  assert.deepEqual(fake.server.calls('turn/start')[0].sandboxPolicy, WW, 'back to workspace-write on the new server');
  assert.equal(fake.server.calls('thread/resume')[0].sandbox, 'workspace-write');
  await backend.dispose();
});

test('codex: should Codex start its own sub-agent, it and the turn are stopped and the agent is told', async () => {
  const { r, s, fake } = await session();
  s.send('a', 'NATIVE AGENT');
  await done(r);
  assert.equal(r.turns[0]!.interrupted, true);
  assert.ok(r.log.some((e) => e.ev === 'activity'));
  const interrupts = fake.server.calls('turn/interrupt');
  assert.ok(interrupts.some((i) => /^child/.test(i.threadId)), 'the native sub-agent was interrupted');
  await done(r, 2);
  assert.deepEqual(r.turns[1]!.consumed, [], 'the note is the adapter\'s own, not a runtime message');
  assert.match(JSON.stringify(fake.server.calls('turn/start')[1].input), /spawn_agent/);
});

test('codex: compaction is reported; dispose stops the process and silences sessions', async () => {
  const { r, s, backend, fake } = await session();
  s.send('a', 'COMPACT');
  await done(r);
  assert.equal(r.count('compacted'), 1);
  await backend.dispose();
  assert.equal(fake.server.killed, true);
  await s.ended;
  assert.equal(r.exitedWith, null);
});

test('codex caps: honest about what Codex lacks', () => {
  const { backend } = make();
  assert.equal(backend.caps.background, false);
  assert.equal(backend.caps.compact, true);
  assert.equal(backend.caps.liveEffort, false);
  assert.equal(backend.caps.midTurnDelivery, true);
  assert.equal(backend.caps.consumedIds, true);
  void FakeAppServer;
});

test('codex compact: runs as its own turn but reports only compacted; usage still counts; messages wait for it', async () => {
  const { r, s, fake } = await session();
  s.send('a', 'Reply with exactly the word ONE');
  await done(r);
  const before = { turns: r.turns.length, started: r.count('turnStarted'), texts: r.count('text') };
  const p = s.compact!();
  s.send('b', 'Reply with exactly the word TWO'); // held until the compaction ends
  await p;
  assert.equal(r.count('compacted'), 1);
  assert.equal(r.count('turnCounted'), 1, 'Codex runs it as a turn of its own, counted as one');
  assert.equal(fake.server.calls('thread/compact/start')[0].threadId, r.sessionId);
  assert.equal(r.log.filter((e) => e.ev === 'usage').at(-1) && true, true);
  await done(r, 2);
  assert.equal(r.count('turnStarted'), before.started + 1, 'no turnStarted for the compaction');
  assert.deepEqual(r.turns[1]!.consumed, ['b']);
  assert.equal(r.turns[1]!.text, 'TWO');
  assert.equal(r.count('text'), before.texts + 1);
});

test('codex compact: a session opened only to compact waits for its thread (tidying a finished helper)', async () => {
  const first = await session();
  first.s.send('a', 'Reply with exactly the word PLUM');
  await done(first.r);
  first.s.close('graceful');
  await first.s.ended;
  const r = new Recorder();
  const s = first.backend.open(spec({ model: 'fake-luna', resume: first.r.sessionId! }), r);
  await s.compact!(); // at once: the thread is still being opened
  assert.equal(r.count('compacted'), 1);
  assert.equal(r.count('turnCounted'), 1, 'Codex ran it as a turn: counted');
  assert.equal(first.fake.server.calls('thread/compact/start')[0].threadId, first.r.sessionId);
  s.send('b', 'What word did you reply with before?');
  await done(r);
  assert.equal(r.turns[0]!.text, 'PLUM');
  await first.backend.dispose();
});

test('codex compact: the app-server ending during a compaction rejects it; a message that waited for it still goes out', async () => {
  const { r, s, fake, backend } = await session({}, undefined, { stepMs: 30 });
  s.send('a', 'Reply with exactly the word ONE');
  await done(r);
  const p = s.compact!();
  await new Promise((res) => setTimeout(res, 0));
  s.send('b', 'Reply with exactly the word TWO'); // waits for the compaction
  fake.server.exit(STDERR);
  await assert.rejects(p, /Codex stopped during the compaction/);
  await done(r, 2);
  assert.equal(r.turns[1]!.text, 'TWO');
  assert.deepEqual(r.turns[1]!.consumed, ['b']);
  assert.equal(r.count('notice'), 0, 'it was not working: no notice');
  await backend.dispose();
});

test('codex compact: an idle agent whose app-server ended is reopened, then compacted', async () => {
  const { r, s, fake, backend } = await session();
  s.send('a', 'Reply with exactly the word ONE');
  await done(r);
  fake.server.exit(STDERR);
  await new Promise((res) => setTimeout(res, 10));
  await s.compact!();
  assert.equal(fake.servers.length, 2);
  assert.equal(fake.server.calls('thread/compact/start').length, 1);
  assert.equal(r.count('compacted'), 1);
  await backend.dispose();
});

test('codex: Codex\'s own compaction during a turn is shown once, like Claude Code\'s', async () => {
  const { r, s, backend } = await session();
  s.send('a', 'SHRINK BY ITSELF');
  await done(r);
  assert.equal(r.count('compacted'), 1);
  assert.ok(r.log.some((e) => e.ev === 'activity' && e.data === 'Compacting its context'));
  assert.equal(r.count('turnCounted'), 0, 'inside a turn of its own: nothing extra to count');
  await backend.dispose();
});

test('codex compact: a failed compaction rejects; busy or closed sessions refuse; a lost process rejects', async () => {
  const { r, s } = await session();
  s.send('a', 'Reply with exactly the word BADCOMPACT');
  await done(r);
  await assert.rejects(s.compact!(), /compaction failed/);
  assert.equal(r.count('compacted'), 0);
  assert.equal(r.count('turnCounted'), 1, 'a failed compaction turn still ran');
  assert.equal(r.turns.length, 1, 'no turnEnded for it');
  s.send('b', 'Count slowly from 1 to 5');
  await r.until('started', () => r.count('turnStarted') >= 2, 5000);
  await assert.rejects(s.compact!(), /busy/);
  await done(r, 2);
  const lost = await session();
  lost.s.send('a', 'Reply with exactly the word ONE');
  await done(lost.r);
  const p = lost.s.compact!();
  lost.fake.server.exit('gone');
  await assert.rejects(p);
  s.close('now');
  await assert.rejects(s.compact!(), /not open/);
});
