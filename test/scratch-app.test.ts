// The scratch folders as the app uses them: agents get theirs as TMPDIR (and as an allowed folder),
// deleting a conversation removes it, and the start-up sweep clears the folders of gone or week-old
// conversations. Fake backend, temporary folders only.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { App, type Client } from '../server/app/app.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { ensureAgentScratch, removeAgentScratch, sweepScratch } from '../server/service/scratch.ts';
import { Store } from '../server/storage/store.ts';
import type { ServerMsg } from '../shared/protocol.ts';

function setup(version021 = false) {
  const dir = mkdtempSync(join(tmpdir(), 'mh-scratch-'));
  const scratchRoot = join(dir, 'data', 's');
  const legacyScratchRoot = join(dir, 'data', 'scratch');
  if (version021) {
    cpSync(join(import.meta.dirname, 'fixtures', 'v0.2.1-costs', 'conversations'), join(dir, 'data', 'conversations'), { recursive: true });
    // The 0.2.1 checkout records this original absolute path in its metadata. Use our test folder.
    const convId = readdirSync(join(dir, 'data', 'conversations'))[0]!;
    const file = join(dir, 'data', 'conversations', convId, 'conversation.json');
    const store = new Store(join(dir, 'data', 'conversations'));
    const stored = store.loadAll()[0]!;
    stored.meta.cwd = dir;
    writeFileSync(file, JSON.stringify({ ...stored, format: 2 }));
    mkdirSync(join(legacyScratchRoot, convId), { recursive: true });
    writeFileSync(join(legacyScratchRoot, convId, 'old-file'), 'kept');
  }
  const registry = new BackendRegistry({ env: { MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1', MASTHEAD_FAKE_STEP_MS: '1' } });
  const app = new App({ store: new Store(join(dir, 'data', 'conversations')), settingsFile: join(dir, 's.json'), settings: { ...defaultSettings(), defaultCwd: dir }, registry, scratchRoot, legacyScratchRoot });
  const got: ServerMsg[] = [];
  const client: Client = { send: (m) => void got.push(m) };
  app.connect(client);
  return { dir, scratchRoot, legacyScratchRoot, registry, app, client };
}

async function until(cond: () => boolean) {
  const end = Date.now() + 3000;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

test('scratch: an agent gets its own folder as TMPDIR and as an allowed folder; deleting the conversation removes it', async () => {
  const { scratchRoot, registry, app, client } = setup();
  app.handle(client, { t: 'send', convId: null, text: 'Reply with exactly the word HI' });
  await until(() => registry.fake!.sessions.length === 1);
  const spec = registry.fake!.sessions[0]!.spec;
  const convId = [...(app as unknown as { conversations: Map<string, unknown> }).conversations.keys()][0]!;
  const folder = join(scratchRoot, convId.slice(0, 8));
  const temp = join(folder, 'a000000');
  assert.equal(spec.env.TMPDIR, temp);
  assert.equal(spec.env.CLAUDE_CODE_TMPDIR, temp);
  assert.deepEqual(spec.dirs, [temp, join(folder, 'shared')]);
  assert.match(spec.instructions, new RegExp(`Your temporary folder is ${folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(existsSync(folder));
  app.handle(client, { t: 'delete', convId });
  assert.equal(existsSync(folder), false);
  app.shutdown();
});

test('scratch: the start-up sweep removes gone and week-old folders, keeps the rest', async () => {
  const { scratchRoot, app, got, client, registry } = setup();
  assert.deepEqual(app.sweepScratch(), [], 'no folder yet: nothing, no error');
  app.handle(client, { t: 'send', convId: null, text: 'Reply with exactly the word HI' });
  await until(() => registry.fake!.sessions.length === 1);
  const convId = [...(app as unknown as { conversations: Map<string, unknown> }).conversations.keys()][0]!;
  ensureAgentScratch(scratchRoot, null, 'gone-conversation', 0);
  const kept = join(scratchRoot, convId.slice(0, 8));
  assert.deepEqual(app.sweepScratch(), ['gone-conversation']);
  assert.ok(existsSync(kept));
  // A week later, folder and conversation unchanged: removed (unless an agent is busy there).
  const old = new Date(Date.now() - 8 * 86_400_000);
  for (const dir of [kept, ...readdirSync(kept).map((name) => join(kept, name))]) utimesSync(dir, old, old);
  await until(() => !app.workingCount());
  assert.deepEqual(app.sweepScratch(), [], 'the conversation itself was active within the week: kept');
  (app as unknown as { conversations: Map<string, { meta: { updatedAt: number } }> }).conversations.get(convId)!.meta.updatedAt = old.getTime();
  assert.deepEqual(app.sweepScratch(), [convId]);
  assert.equal(existsSync(kept), false);
  app.shutdown();
});

test('scratch: a folder that cannot be made leaves the agent on the system temporary folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-scratch-'));
  const registry = new BackendRegistry({ env: { MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1', MASTHEAD_FAKE_STEP_MS: '1' } });
  // A file where the root should be: mkdir fails.
  const blocked = join(dir, 'file');
  (await import('node:fs')).writeFileSync(blocked, '');
  const app = new App({ store: new Store(join(dir, 'c')), settingsFile: join(dir, 's.json'), settings: defaultSettings(), registry, scratchRoot: join(blocked, 'scratch') });
  const client: Client = { send: () => {} };
  const errors: unknown[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    app.handle(client, { t: 'send', convId: null, text: 'Reply with exactly the word HI', cwd: dir });
    await until(() => registry.fake!.sessions.length === 1);
  } finally {
    console.error = orig;
  }
  assert.equal(registry.fake!.sessions[0]!.spec.env.TMPDIR, undefined);
  assert.equal(errors.length, 1);
  app.shutdown();
});

test('scratch: a format-2 chat keeps 0.2.1 files reachable on resume and deletion removes both layouts', async () => {
  const { scratchRoot, legacyScratchRoot, registry, app, client } = setup(true);
  const convId = readdirSync(legacyScratchRoot)[0]!;
  const legacy = join(legacyScratchRoot, convId);
  // First give restore's deferred work a chance to run, just as a connected page would.
  await new Promise<void>((resolve) => setImmediate(resolve));
  app.handle(client, { t: 'send', convId, text: 'Reply with exactly the word HI' });
  await until(() => registry.fake!.sessions.length > 0);
  const spec = registry.fake!.sessions[0]!.spec;
  assert.equal(spec.dirs?.at(-1), legacy);
  assert.ok(spec.instructions.includes(legacy));
  assert.ok(existsSync(join(legacy, 'old-file')));
  assert.equal(dirname(spec.env.TMPDIR!), join(scratchRoot, convId.slice(0, 8)));
  app.handle(client, { t: 'delete', convId });
  assert.equal(existsSync(legacy), false);
  assert.equal(existsSync(dirname(spec.env.TMPDIR!)), false);
  app.shutdown();
});

test('scratch: colliding prefixes keep ownership and only the archived agent folder is removed', () => {
  const { app, scratchRoot } = setup();
  const first = ensureAgentScratch(scratchRoot, null, '12345678-first', 0);
  const helper = ensureAgentScratch(scratchRoot, null, '12345678-first', 1);
  const second = ensureAgentScratch(scratchRoot, null, '12345678-second', 0);
  assert.equal(first.shared, helper.shared);
  assert.notEqual(first.shared, second.shared);
  removeAgentScratch(scratchRoot, '12345678-first', 1);
  assert.equal(existsSync(helper.tmp), false);
  assert.ok(existsSync(first.tmp) && existsSync(first.shared));
  assert.deepEqual(sweepScratch(scratchRoot, { exists: (id) => id === '12345678-second', short: true }), ['12345678-first']);
  assert.equal(ensureAgentScratch(scratchRoot, null, '12345678-second', 0).tmp, second.tmp);
  app.shutdown();
});

test('scratch: archive and sweep never follow links out of the short root', { skip: process.platform === 'win32' }, () => {
  const { app, dir, scratchRoot } = setup();
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep'), '');
  const helper = ensureAgentScratch(scratchRoot, null, '12345678-first', 1);
  symlinkSync(outside, join(helper.tmp, 'linked'), 'dir');
  removeAgentScratch(scratchRoot, '12345678-first', 1);
  symlinkSync(outside, helper.tmp, 'dir');
  assert.deepEqual(sweepScratch(scratchRoot, { exists: () => false, short: true }), ['12345678-first']);
  assert.ok(existsSync(join(outside, 'keep')));
  app.shutdown();
});
