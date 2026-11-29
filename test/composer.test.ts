// The message box's menus on the server: which agent-program commands pass the team rules
// (core/commands.ts), how the lists are asked for and kept (backends, app/composer.ts), the `@` file
// search staying inside the chat's folder (app/files.ts), and the App answering both, refusing commands.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { App, type Client } from '../server/app/app.ts';
import { ComposerCommands } from '../server/app/composer.ts';
import { clearFileCache, fuzzyScore, searchFiles } from '../server/app/files.ts';
import { claudeCommands, fromSdk } from '../server/backends/claude/commands.ts';
import { fromSkills } from '../server/backends/codex/skills.ts';
import { CodexBackend } from '../server/backends/codex/index.ts';
import { FakeCodex } from '../server/backends/codex/testing/fake-app-server.ts';
import { Recorder, spec } from './backend-conformance.ts';
import { FAKE_COMMANDS, FAKE_PNG as PNG } from '../server/backends/fake/index.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import type { Backend, BackendCommand } from '../server/backends/types.ts';
import { COMMAND_LIST_UNAVAILABLE, commandRefusal, menuCommands, resolveCommand, startsWithCommand } from '../server/core/commands.ts';
import { allowedMessage } from '../server/remote/authorise.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** Shaped like Claude Code 2.1.332's supportedCommands() in a project with one skill and one command. */
const CLAUDE_LIST: BackendCommand[] = fromSdk([
  { name: 'greet', description: 'Says the test phrase (project)', argumentHint: '' },
  { name: 'hello', description: 'Test command (project)', argumentHint: '<word>' },
  { name: 'new', description: 'A command of the person called new', argumentHint: '' },
  { name: 'code-review', description: 'Review the current diff', argumentHint: '[low|medium|high|xhigh|max|ultra]', aliases: ['review'], builtin: true },
  { name: 'usage', description: 'Show session cost', argumentHint: '', aliases: ['cost', 'stats'], builtin: true },
  { name: 'context', description: 'Show current context usage', argumentHint: '', builtin: true },
  { name: 'init', description: 'Initialize a new CLAUDE.md file', argumentHint: '', builtin: true },
  { name: 'model', description: 'Set the AI model', argumentHint: '<model>', builtin: true },
  { name: 'clear', description: 'Start a new session', argumentHint: '', aliases: ['reset', 'new'], builtin: true },
  { name: 'loop', description: 'Run a prompt on an interval', argumentHint: '', aliases: ['proactive'], builtin: true },
  { name: 'dataviz', description: 'Charts', argumentHint: '', builtin: true },
  { name: 'compact', description: 'Free up context', argumentHint: '', builtin: true },
  { name: 'brand-new-builtin', description: 'Something a later version adds', argumentHint: '', builtin: true },
  { name: '__remote-workflow', description: 'internal', argumentHint: '', builtin: true },
  { name: 'pdf', description: 'A synced skill', argumentHint: '', aliases: ['skills:pdf'] },
]);

test('commands: the person’s own skills and commands pass, with or without arguments', () => {
  for (const text of ['/greet', '/hello world', '  /greet please', '/pdf', '/skills:pdf', '/new thing']) assert.equal(commandRefusal('claude-code', text, CLAUDE_LIST), null, text);
});

test('commands: only the vetted built-ins pass, by name or alias; ultra and max reviews do not', () => {
  for (const text of ['/init', '/context', '/usage', '/cost', '/stats', '/code-review', '/review', '/code-review high', '/review --fix']) {
    assert.equal(commandRefusal('claude-code', text, CLAUDE_LIST), null, text);
    assert.equal(commandRefusal('claude-code', text, null), null, `${text} (no list)`);
  }
  for (const text of ['/code-review ultra', '/review max', '/code-review --fix ULTRA']) assert.match(commandRefusal('claude-code', text, CLAUDE_LIST) ?? '', /ultra and max/, text);
});

test('commands: model, session, scheduling, internal and unvetted built-ins are refused with one line', () => {
  const cases: Array<[string, RegExp]> = [
    ['/model claude-x', /model, effort and speed/],
    ['/clear', /session/],
    ['/reset', /session/],
    ['/loop 5m /greet', /schedule/],
    ['/proactive', /schedule/],
    ['/dataviz', /only a few of the program’s own/],
    ['/brand-new-builtin', /only a few of the program’s own/],
    ['/__remote-workflow', /starts agents|Only Masthead starts agents/],
    ['/compact', /on its own to the main assistant/],
    ['/MODEL x', /model/],
  ];
  for (const [text, why] of cases) {
    const r = commandRefusal('claude-code', text, CLAUDE_LIST);
    assert.ok(r, text);
    assert.match(r!, why, text);
    assert.ok(!r!.includes('\n'), 'one line');
    assert.ok(r!.startsWith(text.trim().split(/\s/)[0]!), 'names the command');
  }
});

test('commands: with no list yet, the built-in names still refuse what must not pass; unknown names go through', () => {
  for (const text of ['/model x', '/effort max', '/fast', '/login', '/logout', '/permissions', '/resume', '/rewind', '/branch', '/agents', '/schedule', '/ide', '/doctor', '/theme', '/new', '/heapdump', '/config', '/mcp']) {
    assert.ok(commandRefusal('claude-code', text, null), text);
  }
  for (const text of ['/greet', '/my-command x', 'hello /model', '/home/me/notes.txt is broken', '/constructor', 'no command', '']) assert.equal(commandRefusal('claude-code', text, null), null, text);
});

test('commands: a person’s command that shares a built-in’s alias runs instead of it (sdk.d.ts SlashCommand.builtin)', () => {
  assert.equal(resolveCommand('new', CLAUDE_LIST)?.builtin, false);
  assert.equal(resolveCommand('reset', CLAUDE_LIST)?.name, 'clear');
  assert.equal(resolveCommand('review', CLAUDE_LIST)?.name, 'code-review');
  // A person's command named like a built-in is hidden by it: the built-in runs.
  const shadow = [...CLAUDE_LIST, { name: 'model', description: 'mine', builtin: false, prefix: '/' as const }];
  assert.equal(resolveCommand('model', shadow)?.builtin, true);
  assert.ok(commandRefusal('claude-code', '/model', shadow));
});

test('commands: the menu lists what passes, the person’s own first, without internal or hidden ones', () => {
  const menu = menuCommands('claude-code', CLAUDE_LIST);
  assert.deepEqual(menu.map((c) => c.name), ['greet', 'hello', 'new', 'pdf', 'code-review', 'context', 'init', 'usage']);
  assert.equal(menu.find((c) => c.name === 'hello')?.insert, '/hello');
  assert.equal(menu.find((c) => c.name === 'hello')?.hint, '<word>');
  for (const c of menu) assert.equal(commandRefusal('claude-code', c.insert, CLAUDE_LIST), null, c.insert);
});

const CODEX_SKILLS: BackendCommand[] = [
  { name: 'greet', description: 'Says the test phrase', builtin: false, prefix: '$' },
  { name: 'skill-installer', description: 'Install skills', builtin: true, prefix: '$' },
  { name: 'imagegen', description: 'Images', builtin: true, prefix: '$' },
];

test('commands: Codex runs a skill named anywhere as $name; its own skills are refused, `/` text is only text', () => {
  assert.equal(commandRefusal('codex', '$greet', CODEX_SKILLS), null);
  assert.equal(commandRefusal('codex', 'please $greet now', CODEX_SKILLS), null);
  assert.match(commandRefusal('codex', '$skill-installer foo', CODEX_SKILLS) ?? '', /^\$skill-installer isn’t available/);
  assert.ok(commandRefusal('codex', 'first $greet then $imagegen', CODEX_SKILLS));
  assert.ok(commandRefusal('codex', '$skill-installer', null), 'refused by name before the list is known');
  assert.equal(commandRefusal('codex', 'costs $5 and $HOME', CODEX_SKILLS), null);
  assert.equal(commandRefusal('codex', 'a$greet', CODEX_SKILLS), null, 'not at a word start');
  assert.equal(commandRefusal('codex', '/model x', CODEX_SKILLS), null);
  assert.deepEqual(menuCommands('codex', CODEX_SKILLS), [{ name: 'greet', insert: '$greet', description: 'Says the test phrase' }]);
  assert.equal(commandRefusal('some-other-program', '/model', null), null);
  assert.deepEqual(menuCommands('some-other-program', CLAUDE_LIST), []);
});

test('commands: Codex skills/list becomes commands: enabled only, system ones built in', () => {
  const skill = (name: string, scope: string, enabled = true) => ({ name, description: `${name} long`, path: `/x/${name}/SKILL.md`, scope, enabled, pluginId: null }) as never;
  const got = fromSkills({ data: [{ cwd: '/p', skills: [skill('greet', 'repo'), skill('off', 'user', false), skill('imagegen', 'system'), skill('mine', 'user')], errors: [] }] }, '/p');
  assert.deepEqual(got.map((c) => [c.name, c.builtin, c.prefix]), [['greet', false, '$'], ['imagegen', true, '$'], ['mine', false, '$']]);
});

test('commands: Claude Code is asked without a message, hooks, saved session or MCP servers, and is closed', async () => {
  let options: Record<string, any> = {};
  let closed = 0;
  let sent = 0;
  const query = ((args: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    options = args.options;
    void (async () => {
      for await (const _ of args.prompt) sent++;
    })();
    return { supportedCommands: async () => [{ name: 'greet', description: 'd', argumentHint: '' }, { name: 'init', description: 'i', argumentHint: '', builtin: true }], close: () => closed++ };
  }) as never;
  const list = await claudeCommands('/bin/claude', '/proj', query);
  assert.deepEqual(list.map((c) => [c.name, c.builtin]), [['greet', false], ['init', true]]);
  assert.equal(options.persistSession, false);
  assert.equal(options.strictMcpConfig, true);
  assert.deepEqual(options.settings, { disableAllHooks: true });
  assert.equal(options.cwd, '/proj');
  assert.equal(options.pathToClaudeCodeExecutable, '/bin/claude');
  await tick(5);
  assert.equal(sent, 0, 'no message is sent');
  assert.equal(closed, 1);
  // One that never answers is given up and closed.
  const slow = (() => ({ supportedCommands: () => new Promise(() => {}), close: () => closed++ })) as never;
  await assert.rejects(claudeCommands('/bin/claude', '/proj', slow, 20), /in time/);
  assert.equal(closed, 2);
  await assert.rejects(claudeCommands(null, '/proj', query), /not found/);
});

function stubBackend(id: string, lists: Array<BackendCommand[] | Error>): Backend & { asked: number } {
  const b = {
    id,
    label: id,
    asked: 0,
    commands: async () => {
      const next = lists[Math.min(b.asked++, lists.length - 1)]!;
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return b as unknown as Backend & { asked: number };
}

test('commands: a program’s list is kept a minute per folder; a failure is asked again sooner', async () => {
  let now = 1_000_000;
  const c = new ComposerCommands(() => now);
  const b = stubBackend('claude-code', [CLAUDE_LIST]);
  assert.equal((await c.menu(b, '/a'))?.length, 8);
  await c.menu(b, '/a');
  assert.equal(b.asked, 1);
  await c.menu(b, '/b');
  assert.equal(b.asked, 2, 'another folder is asked for');
  now += 61_000;
  await c.menu(b, '/a');
  assert.equal(b.asked, 3);
  const quiet = console.error;
  console.error = () => {};
  try {
    const failing = stubBackend('claude-code', [new Error('no'), CLAUDE_LIST]);
    assert.equal(await c.menu(failing, '/f'), null);
    now += 5_000;
    await c.menu(failing, '/f');
    assert.equal(failing.asked, 1);
    now += 6_000;
    assert.equal((await c.menu(failing, '/f'))?.length, 8);
  } finally {
    console.error = quiet;
  }
  assert.deepEqual(await c.menu(undefined, '/a'), []);
});

test('commands: checking waits for a fresh list for the folder; fallback shares only built-ins', async () => {
  let now = 1_000_000;
  const c = new ComposerCommands(() => now);
  const b = stubBackend('claude-code', [CLAUDE_LIST, CLAUDE_LIST.filter((command) => command.name !== 'new')]);
  assert.equal(c.prepare(b, '/a', 'plain words'), undefined);
  assert.equal(c.prepare(b, '/a', '/tmp/notes.md'), undefined);
  const first = c.prepare(b, '/a', '/new');
  assert.ok(first, 'discovery is needed with no fresh list');
  assert.equal(c.prepare(b, '/a', '/greet'), first, 'another command shares the pending discovery');
  await first;
  assert.equal(b.asked, 1);
  assert.equal(c.refusal(b, '/a', '/new'), null, 'the folder’s list knows the person’s /new');
  assert.equal(c.prepare(b, '/a', '/new'), undefined, 'a fresh list is checked synchronously');
  assert.match(c.refusal(b, '/other', '/brand-new-builtin') ?? '', /only a few/, 'another folder can use the latest built-ins');
  assert.match(c.refusal(b, '/other', '/new') ?? '', /session/, 'another folder does not inherit the person’s /new');
  assert.equal(c.isCommand(b.id, '/other', '/greet'), false);
  now += 61_000;
  await c.prepare(b, '/a', '/new');
  assert.equal(b.asked, 2, 'sending a command refreshes an expired list even with the menu closed');
  assert.match(c.refusal(b, '/a', '/new') ?? '', /session/);
  assert.equal(c.refusal(b, '/a', 'plain words'), null);
  assert.equal(c.refusal(undefined, '/a', '/model'), null);
});

test('commands: a backend that never responds reaches the discovery deadline', async () => {
  const commands = new ComposerCommands(Date.now, 20);
  const backend = stubBackend('claude-code', []);
  backend.commands = () => new Promise(() => {});
  assert.equal(await commands.menu(backend, '/workspace'), null);
});

test('commands: failed discovery keeps unverified invocations from running and leaves paths as chat', async () => {
  let now = 1_000_000;
  const list = new ComposerCommands(() => now);
  const code = stubBackend('claude-code', [CLAUDE_LIST, new Error('unavailable')]);
  await list.list(code, '/workspace');
  now += 61_000;
  await list.prepare(code, '/workspace', '/new-builtin');
  assert.equal(list.refusal(code, '/workspace', '/new-builtin'), COMMAND_LIST_UNAVAILABLE);
  assert.equal(list.refusal(code, '/workspace', '/greet'), COMMAND_LIST_UNAVAILABLE, 'an expired custom command could have become a built-in');
  assert.match(list.refusal(code, '/workspace', '/model') ?? '', /model, effort and speed/);
  assert.equal(list.refusal(code, '/workspace', '/unknown/path'), null);
  assert.equal(list.refusal(code, '/workspace', 'review the notes'), null);
  if (process.platform !== 'win32') {
    assert.equal(list.refusal(code, '/workspace', '/tmp looks full'), null);
    assert.equal(list.literalPath(code, '/workspace', '/tmp looks full'), true);
  }
  const codex = stubBackend('codex', [new Error('unavailable')]);
  await list.prepare(codex, '/workspace', 'try $new-builtin');
  assert.equal(list.refusal(codex, '/workspace', 'try $new-builtin'), COMMAND_LIST_UNAVAILABLE);
});

// ---- files ----

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'mh-files-'));
  mkdirSync(join(root, 'src', 'lib'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
  mkdirSync(join(root, '.git-not'), { recursive: true });
  writeFileSync(join(root, 'README.md'), 'readme');
  writeFileSync(join(root, 'src', 'main.ts'), 'x');
  writeFileSync(join(root, 'src', 'lib', 'store.ts'), 'x');
  writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'x');
  return root;
}

test('files: a folder that is not a repository is walked, skipping dependency folders; matches are fuzzy, best first', async () => {
  clearFileCache();
  const root = folder();
  const all = await searchFiles(root, '');
  assert.ok(all.files.includes('README.md') && all.files.includes('src/lib/store.ts'), JSON.stringify(all));
  assert.ok(!all.files.some((f) => f.startsWith('node_modules')), 'node_modules skipped');
  assert.equal(all.files[0], 'README.md', 'shallow files first with no query');
  assert.deepEqual((await searchFiles(root, 'store')).files, ['src/lib/store.ts']);
  assert.equal((await searchFiles(root, 'slst')).files[0], 'src/lib/store.ts');
  assert.deepEqual((await searchFiles(root, 'zzz')).files, []);
  assert.ok(fuzzyScore('main', 'src/main.ts')! > fuzzyScore('main', 'src/domain/x.ts')!);
  assert.equal(fuzzyScore('q', 'abc'), null);
});

test('files: nothing outside the folder: no parent or absolute paths, links out are left out, linked folders not entered', async () => {
  clearFileCache();
  const outside = mkdtempSync(join(tmpdir(), 'mh-out-'));
  writeFileSync(join(outside, 'secret.txt'), 'no');
  mkdirSync(join(outside, 'deep'));
  writeFileSync(join(outside, 'deep', 'other.txt'), 'no');
  const root = folder();
  symlinkSync(join(outside, 'secret.txt'), join(root, 'link-out.txt'));
  symlinkSync(join(outside, 'deep'), join(root, 'dir-out'));
  symlinkSync(join(root, 'src', 'main.ts'), join(root, 'link-in.ts'));
  for (const q of ['../', '..', '../secret', '/etc/passwd', join(outside, 'secret.txt'), 'src/../../x', 'C:\\Windows', 'a\0b', 'x'.repeat(300)]) {
    assert.deepEqual((await searchFiles(root, q)).files, [], q);
  }
  const all = (await searchFiles(root, '')).files;
  assert.ok(all.includes('link-in.ts'), 'a link inside the folder is offered');
  assert.ok(!all.includes('link-out.txt'), 'a link out is not');
  assert.ok(!all.some((f) => f.startsWith('dir-out')), 'a linked folder is not entered');
  assert.deepEqual((await searchFiles(root, 'secret')).files, []);
  assert.deepEqual((await searchFiles(root, 'other')).files, []);
});

test('files: names only: a file that cannot be read is still listed; results are capped', async () => {
  clearFileCache();
  const root = folder();
  const locked = join(root, 'locked.txt');
  writeFileSync(locked, 'private');
  chmodSync(locked, 0o000);
  for (let i = 0; i < 80; i++) writeFileSync(join(root, `many-${String(i).padStart(2, '0')}.txt`), '');
  try {
    if (process.platform !== 'win32') assert.deepEqual((await searchFiles(root, 'locked')).files, ['locked.txt']);
    const many = await searchFiles(root, 'many');
    assert.equal(many.files.length, 50);
    assert.equal(many.more, true);
    assert.equal((await searchFiles(root, 'many', 5)).files.length, 5);
  } finally {
    chmodSync(locked, 0o600);
  }
});

test('files: a directory moved out of the chat is no longer offered from a cached listing', async () => {
  clearFileCache();
  const outside = mkdtempSync(join(tmpdir(), 'mh-out-'));
  const root = folder();
  assert.deepEqual(await searchFiles(root, 'store'), { files: ['src/lib/store.ts'], more: false });
  const moved = join(outside, 'src');
  renameSync(join(root, 'src'), moved);
  symlinkSync(moved, join(root, 'src'), 'junction');
  assert.deepEqual(await searchFiles(root, 'store'), { files: [], more: false });
});

let hasGit = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  hasGit = false;
}

test('files: in a git repository git lists them, so .gitignore is honoured (untracked files included)', { skip: !hasGit && 'git is not installed' }, async () => {
  clearFileCache();
  const root = folder();
  writeFileSync(join(root, '.gitignore'), 'ignored.log\nbuild-out/\n');
  writeFileSync(join(root, 'ignored.log'), 'x');
  mkdirSync(join(root, 'build-out'));
  writeFileSync(join(root, 'build-out', 'bundle.js'), 'x');
  writeFileSync(join(root, 'untracked.ts'), 'x');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', 'README.md', 'src'], { cwd: root });
  const all = (await searchFiles(root, '')).files;
  assert.ok(all.includes('README.md') && all.includes('untracked.ts') && all.includes('.gitignore'), JSON.stringify(all));
  assert.ok(!all.includes('ignored.log'), 'ignored file left out');
  assert.ok(!all.some((f) => f.startsWith('build-out/')), 'ignored folder left out');
  // A sub-folder of the repository lists only what is inside it.
  clearFileCache();
  const sub = (await searchFiles(join(root, 'src'), '')).files;
  assert.deepEqual(sub.sort(), ['lib/store.ts', 'main.ts']);
});

// ---- the App ----

async function setup() {
  clearFileCache();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mh-comp-')));
  writeFileSync(join(dir, 'notes.md'), 'n');
  const registry = new BackendRegistry({ env: { MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1', MASTHEAD_FAKE_STEP_MS: '1' } });
  const store = new Store(join(dir, '.data'));
  const settings = defaultSettings();
  settings.defaultCwd = dir;
  const app = new App({ store, settingsFile: join(dir, 's.json'), settings, registry });
  const got: Array<Record<string, unknown>> = [];
  const client: Client = { send: (m) => void got.push(JSON.parse(JSON.stringify(m))) };
  app.connect(client);
  return { dir, app, store, client, got };
}

test('app: a message starting with a refused command is not sent and says why; the person’s own pass', async () => {
  const { app, client, got, store } = await setup();
  // The test program has no built-in names of its own in core/commands.ts: its list says which are built in.
  app.handle(client, { t: 'send', convId: null, text: '/model fake-small', ref: 'r0' });
  await tick(50);
  const refusedNew = got.find((m) => m.t === 'error' && m.ref === 'r0');
  assert.match(String(refusedNew?.message), /^\/model isn’t available in Masthead/);
  // (A version 2 tab also gets code 'refused'; this one speaks version 1, which has only the message.)
  assert.equal(got.find((m) => m.t === 'created'), undefined, 'no chat was started');
  app.handle(client, { t: 'send', convId: null, text: '/greet', ref: 'r1' });
  await tick(150);
  const convId = (got.find((m) => m.t === 'created') as { convId: string }).convId;
  const conv = app['conversations'].get(convId)!;
  got.length = 0;
  app.handle(client, { t: 'send', convId, text: '/clear', ref: 'r2' });
  app.handle(client, { t: 'send', convId, text: '/new', ref: 'r3' });
  await tick(100);
  // The test program's built-ins have no reason of their own here, so the general one is given.
  assert.match(String(got.find((m) => m.ref === 'r2')?.message), /^\/clear isn’t available in Masthead\. Masthead passes on your own/);
  assert.match(String(got.find((m) => m.ref === 'r3')?.message), /^\/new isn’t available/, 'an alias of a refused built-in');
  app.handle(client, { t: 'send', convId, agentId: 'unknown-agent', text: '/model', ref: 'invalid-agent' });
  assert.match(String(got.find((m) => m.ref === 'invalid-agent')?.message), /^\/model isn’t available/, 'validation follows the actual target');
  const userTexts = store.loadItems(convId, conv.lead.id).filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text);
  assert.deepEqual(userTexts, ['/greet'], 'refused ones never reached the agent');
  // /compact to the lead stays Masthead's own (tidying the team), not refused.
  got.length = 0;
  app.handle(client, { t: 'send', convId, text: '/compact', ref: 'r4' });
  await tick(50);
  assert.equal(got.find((m) => m.t === 'error' && m.ref === 'r4'), undefined);
  // With a picture it would not tidy the team but reach the program's own /compact: refused.
  app.handle(client, { t: 'send', convId, text: '/compact', images: [{ mediaType: 'image/png', data: PNG }], ref: 'r5' });
  await tick(50);
  assert.match(String(got.find((m) => m.t === 'error' && m.ref === 'r5')?.message), /send \/compact to the main assistant/);
});

test('app: the commands and files menus answer the asking tab with the agent’s program’s list and the folder’s files', async () => {
  const { app, client, got, dir } = await setup();
  app.handle(client, { t: 'commands', convId: null, cwd: dir, ref: 'c1' });
  await tick(30);
  const reply = got.find((m) => m.t === 'commands' && m.ref === 'c1') as { commands: Array<{ name: string; insert: string }>; agentId: unknown };
  assert.deepEqual(reply.commands.map((c) => c.insert), ['/greet', '/hello'], 'the fake’s built-ins are refused, so not offered');
  assert.equal(reply.agentId, null);
  assert.equal(FAKE_COMMANDS.length, 5);
  app.handle(client, { t: 'send', convId: null, text: 'start', ref: 's' });
  await tick(150);
  const convId = (got.find((m) => m.t === 'created') as { convId: string }).convId;
  const leadId = app['conversations'].get(convId)!.lead.id;
  app.handle(client, { t: 'commands', convId, ref: 'c2' });
  app.handle(client, { t: 'files', convId, query: 'note', ref: 'f1' });
  app.handle(client, { t: 'files', convId, query: '../', ref: 'f2' });
  app.handle(client, { t: 'commands', convId, agentId: 'nobody', ref: 'c3' });
  await tick(80);
  assert.equal((got.find((m) => m.ref === 'c2') as { agentId: string }).agentId, leadId);
  assert.deepEqual((got.find((m) => m.ref === 'f1') as { files: string[] }).files, ['notes.md']);
  assert.deepEqual((got.find((m) => m.ref === 'f2') as { files: string[] }).files, []);
  assert.equal(got.find((m) => m.ref === 'c3')?.t, 'error');
  // A folder that is not there is said in the reply, not as an error banner.
  app.handle(client, { t: 'files', convId: null, cwd: join(dir, 'missing'), query: '', ref: 'f3' });
  await tick(30);
  const f3 = got.find((m) => m.ref === 'f3') as { t: string; files: string[]; error?: string };
  assert.equal(f3.t, 'files');
  assert.ok(f3.error);
});

test('app: only tabs that may send messages may use the menus (read and approve devices may not)', () => {
  for (const t of ['commands', 'files']) {
    assert.equal(allowedMessage('local', t), true);
    assert.equal(allowedMessage('full', t), true);
    assert.equal(allowedMessage('approve', t), false);
    assert.equal(allowedMessage('read', t), false);
    assert.equal(allowedMessage('approve', 'send'), allowedMessage('approve', t), 'the same as sending');
  }
});

test('app: a read device that asks is refused by the gate, and nothing is listed', async () => {
  const { app, got } = await setup();
  const device: Client = { send: (m) => void got.push(JSON.parse(JSON.stringify(m))), role: 'read', deviceId: 'n1' };
  app.connect(device);
  app.handle(device, { t: 'hello', protocol: 2 });
  got.length = 0;
  app.handle(device, { t: 'files', convId: null, query: '', ref: 'x' });
  app.handle(device, { t: 'commands', convId: null, ref: 'y' });
  await tick(30);
  assert.deepEqual(got.map((m) => [m.t, m.code]), [['error', 'refused'], ['error', 'refused']]);
});

test('commands: a message that starts with a command reaches the program unchanged, notes wait for the next one', async () => {
  const { app, client, got, dir } = await setup();
  app.handle(client, { t: 'send', convId: null, cwd: dir, text: 'Count slowly to three', ref: 'a' });
  await tick(20);
  const convId = (got.find((m) => m.t === 'created') as { convId: string }).convId;
  const conv = app['conversations'].get(convId)!;
  // Sent while the lead is still answering: an ordinary message would get the "sent while answering" line.
  app.handle(client, { t: 'send', convId, text: '/greet please', ref: 'b' });
  app.handle(client, { t: 'send', convId, text: 'plain words', ref: 'c' });
  app.handle(client, { t: 'send', convId, text: '/tmp looks full', ref: 'd' });
  await tick(400);
  const registry = app.registry as unknown as { get(id: string): { sessions: Array<{ received: Array<{ content: unknown }> }> } };
  const sessions = registry.get('fake').sessions;
  const texts = sessions.flatMap((s) => s.received.map((r) => (typeof r.content === 'string' ? r.content : JSON.stringify(r.content))));
  assert.deepEqual(texts.map((t) => t.split('\n').at(-1)), ['Count slowly to three', '/greet please', 'plain words', '/tmp looks full'], 'the command check preserves send order');
  assert.ok(texts.includes('/greet please'), JSON.stringify(texts));
  assert.ok(texts.some((t) => t !== 'plain words' && t.endsWith('plain words')), 'an ordinary message in the same moment does get the line in front');
  assert.ok(texts.some((t) => t !== '/tmp looks full' && t.endsWith('/tmp looks full')), 'so does text that starts with a path: it is not a command');
  assert.equal(got.find((m) => m.t === 'error' && (m.ref === 'b' || m.ref === 'd')), undefined, 'neither is refused');
  assert.equal(conv.lead.id.length > 0, true);
});

test('commands: only a name the program runs counts as a command; paths and other /words are ordinary text', () => {
  for (const text of ['/greet', '  /greet x', '/review', '/new thing', '/Model x']) assert.equal(startsWithCommand('claude-code', text, CLAUDE_LIST), true, text);
  for (const text of ['/home/user/project/notes.md is out of date', '/tmp looks full', '/tmp', '/etc/hosts', '/usr/bin/env node', 'say /greet', '/ alone', '//comment', '/greet-not-a-command', 'C:/x', '']) {
    assert.equal(startsWithCommand('claude-code', text, CLAUDE_LIST), false, text);
  }
  // Before the list is known only the built-ins Masthead passes count; a refused one never gets this far.
  assert.equal(startsWithCommand('claude-code', '/init', null), true);
  assert.equal(startsWithCommand('claude-code', '/greet', null), false);
  assert.equal(startsWithCommand('claude-code', '/tmp is full', null), false);
  // Codex: `/` is not special, and a skill is run wherever $name is, so nothing is ever held back.
  assert.equal(startsWithCommand('codex', '/greet', CODEX_SKILLS), false);
  assert.equal(startsWithCommand('codex', '$greet', CODEX_SKILLS), false);
  // Paths and unknown /words are never refused either.
  for (const text of ['/home/user/project/notes.md is out of date', '/tmp looks full']) {
    assert.equal(commandRefusal('claude-code', text, CLAUDE_LIST), null, text);
    assert.equal(commandRefusal('claude-code', text, null), null, text);
    assert.equal(commandRefusal('codex', text, CODEX_SKILLS), null, text);
  }
});

test('commands: on Codex, text that starts with / reaches the app-server exactly as typed', async () => {
  const fake = new FakeCodex();
  const backend = new CodexBackend({ path: '/fake/codex', dataDir: mkdtempSync(join(tmpdir(), 'mh-codex-')), runCli: fake.runCli, spawnAppServer: fake.spawnAppServer, env: {} });
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('m1', '/tmp looks full');
  await r.until('a turn', () => r.turns.length >= 1 || r.exitedWith !== null, 5000);
  const input = fake.server.calls('turn/start')[0]?.input;
  assert.deepEqual(input?.filter((p: { type: string }) => p.type === 'text').map((p: { text: string }) => p.text), ['/tmp looks full']);
  await backend.dispose();
});
