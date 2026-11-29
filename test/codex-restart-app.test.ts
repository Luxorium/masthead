// The shared Codex app-server ending under a running App (the scripted fake, two chats): only the chat
// that was working is told, in Masthead's own words; no output of the server reaches any transcript; an open
// approval card is withdrawn; the working agent carries on; the idle chat carries on when used.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { App } from '../server/app/app.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import { FakeCodex } from '../server/backends/codex/testing/fake-app-server.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';

const STDERR = '\u001b[2m22:30:39\u001b[0m \u001b[33mWARN\u001b[0m codex_core: /home/someone/private/secret-plan.ts: fn leakMe() { return 42 }';

async function setup(permissionMode: 'default' | 'bypassPermissions') {
  const dir = mkdtempSync(join(tmpdir(), 'mh-codex-restart-'));
  const fake = new FakeCodex();
  const logged: string[] = [];
  const registry = new BackendRegistry({
    env: {},
    claude: { path: null, version: null } as never,
    codex: { path: '/fake/codex', dataDir: join(dir, 'codex'), env: {}, runCli: fake.runCli, spawnAppServer: fake.spawnAppServer, log: (l) => void logged.push(l), restartDelaysMs: [5, 10] },
  });
  await registry.detectAll();
  const app = new App({ store: new Store(join(dir, 'c')), settings: { ...defaultSettings(), defaultCwd: dir, permissionMode }, settingsFile: join(dir, 's.json'), registry });
  app.backendsDetected();
  const msgs: Array<Record<string, any>> = [];
  const client = { send: (m: unknown) => void msgs.push(structuredClone(m) as never) };
  app.connect(client);
  const until = async (what: string, ok: () => boolean, ms = 5000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const start = async (text: string) => {
    const from = msgs.length;
    app.handle(client, { t: 'send', convId: null, cwd: dir, profile: 'codex', text } as never);
    await until('created', () => msgs.slice(from).some((m) => m.t === 'created'));
    return msgs.slice(from).find((m) => m.t === 'created')!.convId as string;
  };
  const items = (conv: string) => msgs.filter((m) => m.t === 'item' && m.convId === conv).map((m) => m.item);
  const lead = (conv: string) => msgs.filter((m) => m.t === 'agent' && m.agent.convId === conv && m.agent.parentId == null).at(-1)?.agent;
  return { app, fake, logged, msgs, client, until, start, items, lead };
}

test('codex restart in the app: only the working chat gets one notice; nothing of the server output anywhere; both carry on', async () => {
  const { app, fake, logged, msgs, client, until, start, items, lead } = await setup('bypassPermissions');
  const idle = await start('Reply with exactly the word OLIVE');
  await until('idle chat answered', () => items(idle).some((i) => i.kind === 'text' && i.text === 'OLIVE') && lead(idle)?.status === 'idle');
  const busy = await start('HANG');
  await until('the command runs', () => items(busy).some((i) => i.kind === 'tool' && !i.done));
  const idleBefore = items(idle).length;
  fake.server.exit(STDERR, 'SIGTERM');
  await until('carried on', () => items(busy).some((i) => i.kind === 'text' && /cut off mid-turn/.test(i.text)) && lead(busy)?.status === 'idle');
  const notices = items(busy).filter((i) => i.kind === 'notice');
  assert.deepEqual(notices.map((n) => [n.level, n.text]), [['info', 'Codex stopped unexpectedly while this agent was working. It is running again, and the agent was asked to carry on.']]);
  assert.ok(items(busy).some((i) => i.kind === 'tool' && i.done && i.isError && /Codex stopped before this finished/.test(i.result)), 'the cut-off command is closed');
  assert.equal(items(idle).length, idleBefore, 'the idle chat got nothing');
  assert.doesNotMatch(JSON.stringify(msgs), /secret-plan|leakMe|WARN|\\u001b/, 'no server output reached the page or any transcript');
  assert.ok(logged.some((l) => /secret-plan/.test(l)), 'it is in Masthead\'s log');
  // The idle chat carries on when the person writes.
  app.handle(client, { t: 'send', convId: idle, text: 'What word did you reply with before?' } as never);
  await until('idle chat reopened', () => items(idle).filter((i) => i.kind === 'text' && i.text === 'OLIVE').length === 2);
  assert.equal(items(idle).some((i) => i.kind === 'notice'), false);
  assert.equal(fake.servers.length, 2);
  app.shutdown();
});

test('codex restart in the app: a helper cut off is named in the main chat; the main assistant, only waiting, is not told it was cut off', async () => {
  const { app, fake, msgs, until, start, lead } = await setup('bypassPermissions');
  const conv = await start('Call the tool spawn_agent with input {"title":"leaf","task":"HANG"}');
  const helperTool = () => fake.server.calls('turn/start').some((p) => /HANG/.test(JSON.stringify(p.input)) && !/spawn_agent/.test(JSON.stringify(p.input)));
  await until('the helper runs its command', helperTool);
  await new Promise((r) => setTimeout(r, 30));
  fake.server.exit(STDERR);
  const leadId = lead(conv)!.id as string;
  const notices = (mine: boolean) => msgs.filter((m) => m.t === 'item' && m.convId === conv && (m.agentId === leadId) === mine && m.item.kind === 'notice').map((m) => m.item.text as string);
  await until('named in the main chat', () => notices(true).length > 0);
  assert.deepEqual(notices(true).map((t) => t.replace(/^\w+/, 'NAME')), ['NAME (leaf): Codex stopped unexpectedly while this agent was working. It is running again, and the agent was asked to carry on.']);
  await until('in the helper\'s own transcript too', () => notices(false).length > 0);
  assert.deepEqual(notices(false), ['Codex stopped unexpectedly while this agent was working. It is running again, and the agent was asked to carry on.']);
  app.shutdown();
});

test('codex restart in the app: an open approval card is withdrawn, then the turn carries on', async () => {
  const { app, fake, msgs, until, start, items, lead } = await setup('default');
  const conv = await start('Run the shell command `rm -rf build`');
  await until('a card', () => msgs.some((m) => m.t === 'permission_request'));
  const req = msgs.find((m) => m.t === 'permission_request')!.request;
  fake.server.exit(STDERR);
  await until('card withdrawn', () => msgs.some((m) => m.t === 'permission_resolved' && m.requestId === req.id));
  await until('carried on', () => lead(conv)?.status === 'idle');
  assert.equal(items(conv).filter((i) => i.kind === 'notice').length, 1);
  assert.doesNotMatch(JSON.stringify(msgs), /secret-plan|leakMe/);
  app.shutdown();
});

/** The person writes while the main assistant works, then presses Stop (`down`: while Codex is being started again). */
async function writeThenStop(down: boolean) {
  const { app, fake, msgs, client, until, start, items, lead } = await setup('bypassPermissions');
  const conv = await start('HANG');
  await until('the command runs', () => items(conv).some((i) => i.kind === 'tool' && !i.done));
  if (down) {
    fake.server.exit(STDERR);
    await until('waiting', () => /Codex stopped/.test(lead(conv)?.activity ?? ''));
  }
  app.handle(client, { t: 'send', convId: conv, text: 'Reply with exactly the word MANGO' } as never);
  if (!down) await until('steered', () => fake.server.calls('turn/steer').length === 1);
  app.handle(client, { t: 'interrupt', convId: conv } as never);
  await until('stopped', () => lead(conv)?.status === 'idle');
  if (down) await until('reopened', () => fake.servers.length === 2 && fake.server.calls('thread/resume').length === 1);
  await new Promise((r) => setTimeout(r, 100));
  // What the page shows, but the command's own card (its result says how it ended).
  const shown = items(conv).filter((i) => i.kind !== 'tool').map((i) => `${i.kind}:${i.text ?? ''}`);
  const status = lead(conv)?.status;
  const turnStarts = fake.servers.reduce((n, x) => n + x.calls('turn/start').length, 0);
  app.shutdown();
  return { shown, status, turnStarts };
}

test('codex restart in the app: written while Codex is down, then Stop: the page shows what it shows for written mid-turn, then Stop, on a healthy server', async () => {
  const ordinary = await writeThenStop(false);
  // The ordinary case: the two messages and "Stopped.", nothing else (no Codex notice, no "counts it as answered"); idle; one turn only.
  assert.deepEqual(ordinary, { shown: ['user:HANG', 'user:Reply with exactly the word MANGO', 'notice:Stopped.'], status: 'idle', turnStarts: 1 });
  assert.deepEqual(await writeThenStop(true), ordinary);
});
