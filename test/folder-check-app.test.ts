import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { App, type Client } from '../server/app/app.ts';
import { FakeBackend } from '../server/backends/fake/index.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import type { SessionEvents, SessionSpec } from '../server/backends/types.ts';
import { Store } from '../server/storage/store.ts';

const fixture = join(import.meta.dirname, 'fixtures/v0.2.1');
const savedId = 'd1fe15f5-52bd-4889-ab87-517b11108871';

function setup(t: TestContext, upgrade = false) {
  const dir = mkdtempSync(join(tmpdir(), 'mh-folder-app-'));
  const work = join(dir, 'work');
  const data = join(dir, 'conversations');
  const settingsFile = join(dir, 'settings.json');
  const config = join(work, '.claude', 'settings.json');
  const marker = join(dir, 'fake-started');
  mkdirSync(join(work, '.claude'), { recursive: true });
  const hooks = (...commands: string[]) => writeFileSync(config, JSON.stringify({
    hooks: { SessionStart: [{ hooks: commands.map((command) => ({ type: 'command', command })) }] },
  }));
  hooks('dummy-folder-hook-a');
  if (upgrade) {
    mkdirSync(data);
    cpSync(join(fixture, 'format'), join(data, 'format'));
    cpSync(join(fixture, 'conversations', savedId), join(data, savedId), { recursive: true });
    cpSync(join(fixture, 'settings.json'), settingsFile);
    const file = join(data, savedId, 'conversation.json');
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    stored.meta.cwd = work;
    writeFileSync(file, JSON.stringify(stored));
  }
  class MarkerBackend extends FakeBackend {
    discoveries = 0;
    async commands(cwd: string) {
      this.discoveries++;
      return super.commands(cwd);
    }
    open(spec: SessionSpec, events: SessionEvents) {
      writeFileSync(marker, 'fake backend was opened');
      return super.open(spec, events);
    }
  }
  const backend = new MarkerBackend({ id: 'claude-code', stepMs: 1 });
  class ParsedConfigBackend extends FakeBackend {
    async projectConfig(cwd: string) {
      const configDir = join(cwd, '.codex');
      const text = readFileSync(join(configDir, 'config.toml'), 'utf8');
      const layer = text.startsWith('model')
        ? { model: 'dummy-model', personality: 'friendly' }
        : text.startsWith('[mcp_servers.dummy]')
          ? { mcp_servers: { dummy: { command: 'dummy-service' } } }
          : {};
      return new Map<string, Record<string, unknown>>([[configDir, layer]]);
    }
  }
  const codex = new ParsedConfigBackend({ id: 'codex', stepMs: 1 });
  const make = () => new App({
    store: new Store(data),
    settingsFile,
    registry: new BackendRegistry({ env: { MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1' }, extra: [backend, codex] }),
  });
  if (upgrade) backend.stored.set('fake-2f2fd8e0-6699-4865-82ae-be02d169dd87', { lastWord: null });
  let app = make();
  t.after(() => { app.shutdown(); rmSync(dir, { recursive: true, force: true }); });

  function tab(role?: Client['role'], capable = true) {
    const events: Record<string, any>[] = [];
    const client: Client = { role, send: (event) => events.push(event as Record<string, unknown>) };
    app.connect(client);
    const send = (msg: object) => app.handle(client, msg);
    send({ t: 'hello', protocol: 2, caps: capable ? ['folder-check'] : [] });
    return { events, send, latest: (type: string) => events.findLast((event) => event.t === type) };
  }
  return {
    work, marker, make, backend, codex, hooks, tab, settingsFile,
    restart() { app.shutdown(); app = make(); },
  };
}

async function until(f: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (f()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(f(), 'the fake did not reach the expected state');
}

test('full and local may answer, declines launch nothing, changed contents invalidate old cards, and trust persists', async (t) => {
  const { tab, work, marker, backend, hooks, settingsFile, restart } = setup(t);
  const browser = tab('full');
  const request = { t: 'send', convId: null, cwd: work, text: 'Reply with exactly the word YES', ref: 'msg' };
  const old = tab(undefined, false);
  old.send(request);
  assert.match(old.latest('error')?.message, /Review this folder/);
  assert.equal(old.latest('error')?.ref, 'msg');
  browser.send({ t: 'commands', cwd: work, ref: 'menu' });
  await until(() => !!browser.latest('commands'));
  assert.equal(backend.discoveries, 0);
  browser.send(request);
  let review = browser.latest('folder_check')?.check;
  assert.ok(review);
  assert.match(review.entries[0].detail, /dummy-folder-hook-a/);
  assert.equal(browser.latest('created'), undefined);
  assert.equal(existsSync(marker), false);
  for (const role of ['approve', 'read'] as const) {
    const other = tab(role);
    assert.equal(other.latest('state')?.state.folderChecks, undefined);
    other.send({ t: 'folder_check_answer', id: review.id, decision: 'trust' });
    assert.equal(other.latest('error')?.code, 'refused');
  }
  browser.send({ t: 'folder_check_answer', id: review.id, decision: 'cancel' });
  await until(() => browser.latest('error')?.ref === request.ref);
  assert.equal(existsSync(marker), false);
  assert.equal(browser.latest('created'), undefined);

  browser.send(request);
  review = browser.latest('folder_check')?.check;
  hooks('dummy-folder-hook-replaced');
  browser.send({ t: 'folder_check_answer', id: review.id, decision: 'trust' });
  assert.equal(existsSync(marker), false);
  assert.match(browser.latest('error')?.message, /settings changed/);
  const changed = browser.latest('folder_check')?.check;
  assert.notEqual(changed.id, review.id);
  browser.send({ t: 'folder_check_answer', id: changed.id, decision: 'trust' });
  await until(() => backend.sessions.length === 1);
  assert.equal(existsSync(marker), true);
  assert.equal(browser.events.filter((event) => event.t === 'created').length, 1);
  const saved = readFileSync(settingsFile, 'utf8');
  assert.match(saved, /"folderChecks"/);
  assert.doesNotMatch(saved, /dummy-folder-hook-replaced/);

  restart();
  const local = tab();
  assert.equal(local.latest('state')?.state.settings.folderChecks, undefined);
  local.send({ t: 'settings', settings: { folderChecks: {} } });
  local.send({ ...request, text: 'Reply with exactly the word RESTARTED' });
  await until(() => backend.sessions.some((session) => session.received.some((message) => message.content === 'Reply with exactly the word RESTARTED')));
  assert.equal(local.latest('folder_check'), undefined);
});

test('a 0.2.1 saved chat is grandfathered and only its added hook needs review', async (t) => {
  const { tab, hooks, backend, restart } = setup(t, true);
  const before = tab();
  before.send({ t: 'send', convId: savedId, text: 'Reply with exactly the word FIRST' });
  await until(() => backend.sessions.length === 1);
  assert.equal(before.latest('folder_check'), undefined);
  restart();

  hooks('dummy-folder-hook-a', 'dummy-folder-hook-b');
  const current = tab();
  current.send({ t: 'send', convId: savedId, text: 'Reply with exactly the word SECOND' });
  const review = current.latest('folder_check')?.check;
  assert.ok(review);
  assert.equal(review.convId, savedId);
  assert.deepEqual(review.entries.map((entry: { change: string; detail: string }) => [entry.change, entry.detail]), [['new', 'SessionStart — dummy-folder-hook-b']]);
  assert.equal(backend.sessions.length, 1);
  current.send({ t: 'folder_check_answer', id: review.id, decision: 'trust' });
  await until(() => backend.sessions.length === 2);
});


test('only startup effects in parsed Codex config need consent and malformed config blocks', async (t) => {
  const { tab, work, codex } = setup(t);
  const local = tab();
  const settings = local.latest('state')?.state.settings;
  const tiers = [{ ...settings.profiles[0].tiers[0], backend: 'codex', model: 'dummy-model' }];
  local.send({ t: 'settings', settings: {
    profiles: [...settings.profiles, { id: 'fixture-codex', label: 'Fixture Codex', tiers }],
    permissionMode: 'default',
  } });
  const physicalWork = realpathSync(work);
  mkdirSync(join(physicalWork, '.codex'));
  const config = join(physicalWork, '.codex', 'config.toml');
  const msg = { t: 'send', convId: null, cwd: physicalWork, profile: 'fixture-codex', text: 'Reply with exactly OK', ref: 'codex' };

  writeFileSync(config, '[bad');
  local.send(msg);
  await until(() => local.latest('folder_check')?.check.blocked === true);
  const broken = local.latest('folder_check')?.check;
  assert.equal(broken.entries[0].kind, 'unreadable');
  local.send({ t: 'folder_check_answer', id: broken.id, decision: 'trust' });
  assert.match(local.latest('error')?.message, /could not read/);
  assert.equal(codex.sessions.length, 0);
  local.send({ t: 'folder_check_answer', id: broken.id, decision: 'cancel' });
  await until(() => local.latest('error')?.ref === msg.ref);

  writeFileSync(config, 'model = "dummy-model"');
  local.send(msg);
  await until(() => codex.sessions.length === 1);
  assert.equal(local.latest('folder_check')?.check.id, broken.id, 'harmless preferences produce no new card');

  writeFileSync(config, '[mcp_servers.dummy]\ncommand = "dummy-service"');
  local.send(msg);
  await until(() => local.latest('folder_check')?.check.id !== broken.id);
  const review = local.latest('folder_check')?.check;
  assert.ok(review.codexTrust);
  assert.equal(review.entries[0].detail, 'dummy — dummy-service');
  assert.equal(codex.sessions.length, 1);
  local.send({ t: 'folder_check_answer', id: review.id, decision: 'trust' });
  await until(() => codex.sessions.length === 2);
});
