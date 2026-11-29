// Exercises the distribution entry point, a POSIX PTY, and the browser protocol against a fake service.
// Usage: node test/terminal.e2e.mjs [--masthead /absolute/path/to/installed/masthead]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { connectWeb } from './terminal-web-client.mjs';

assert.ok(process.platform === 'linux' || process.platform === 'darwin', 'This check requires a POSIX PTY');
const [option, executable, ...extra] = process.argv.slice(2);
assert.ok(!option || (option === '--masthead' && isAbsolute(executable ?? '') && !extra.length),
  'Usage: node test/terminal.e2e.mjs [--masthead /absolute/path/to/installed/masthead]');
const main = join(import.meta.dirname, '..', 'dist', 'server', 'main.js');
assert.ok(existsSync(executable ?? main), 'Provide a built checkout or an installed executable with --masthead');
const launch = executable ? [executable] : [process.execPath, main];
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'mh-terminal-')));
const [data, config, home, work, bin] = ['data', 'config', 'home', 'work', 'bin'].map((name) => join(tmp, name));
for (const dir of [data, config, home, work, bin]) mkdirSync(dir);
writeFileSync(join(config, 'settings.json'), JSON.stringify({ permissionMode: 'default', defaultCwd: work }));

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:MASTHEAD_|XDG_|DISPLAY$|WAYLAND_DISPLAY$|DBUS_SESSION_BUS_ADDRESS$|INVOCATION_ID$|NODE_OPTIONS$)/.test(name)));
const opened = join(tmp, 'opened');
Object.assign(env, {
  HOME: home, TMPDIR: tmp, XDG_RUNTIME_DIR: tmp, TERM: 'linux',
  PATH: [bin, process.env.PATH].join(delimiter), QA_OPENER_FILE: opened,
  MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1', MASTHEAD_TAILSCALE: 'off',
  MASTHEAD_AGENT_SCOPES: 'off', MASTHEAD_DATA_DIR: data, MASTHEAD_CONFIG_DIR: config,
});
writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
writeFileSync(join(bin, process.platform === 'darwin' ? 'open' : 'xdg-open'),
  '#!/bin/sh\nprintf "%s\\n" "$@" >> "$QA_OPENER_FILE"\n', { mode: 0o755 });

let key = '';
const children = [];
function run(args, pty = false) {
  const command = [...launch, ...args];
  if (pty) command.unshift('python3', join(import.meta.dirname, 'terminal-pty.py'));
  const proc = spawn(command[0], command.slice(1), { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const handle = {
    proc, output: '', done: false, code: null,
    send(text) { proc.stdin.write(text); },
    read(since = 0) { return stripVTControlCharacters(this.output.slice(since)); },
    async sees(pattern, since = 0) {
      await until(() => pattern.test(this.read(since)), `terminal output matching ${pattern}`, this);
    },
    async exited() {
      await until(() => this.done, 'command exit');
      assert.equal(this.code, 0, 'command exited with an error');
    },
  };
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.setEncoding('utf8').on('data', (text) => { handle.output += text; });
  }
  proc.once('error', (err) => { handle.output += err.message; });
  proc.once('close', (code) => { handle.done = true; handle.code = code; });
  proc.stdin.on('error', () => {}); // An earlier exit appears in the captured output and status.
  children.push(handle);
  return handle;
}

async function until(predicate, description, child) {
  const deadline = Date.now() + 10_000;
  while (!(await predicate())) {
    if (child?.done || Date.now() >= deadline) throw new Error(`Did not see ${description}`);
    await delay(40);
  }
}

async function freePort() {
  const server = createServer();
  const port = await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  return port === 7717 ? freePort() : port;
}

let web, service, base;
async function startService() {
  service = run(['serve']);
  await until(async () => {
    try {
      const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(500) });
      const health = await r.json();
      return health.name === 'masthead' && health.pid === service.proc.pid;
    } catch {
      return false;
    }
  }, 'healthy isolated fake service', service);
  key = readFileSync(join(data, 'secret'), 'utf8').trim();
}

async function stopService() {
  const r = await fetch(`${base}/api/shutdown`, {
    method: 'POST', headers: { 'x-masthead': '1', 'x-masthead-key': key }, signal: AbortSignal.timeout(1500),
  });
  assert.equal(r.ok, true, 'authenticated service shutdown');
  await service.exited();
}

async function snapshot(convId) {
  const since = web.messages.length;
  web.subscribe(convId);
  return web.waitFor((m) => m.t === 'conversation' && m.conv.id === convId, { since });
}

async function reply(convId, text, since) {
  await web.waitFor((m) => m.t === 'item' && m.convId === convId &&
    m.item.kind === 'text' && m.item.text.includes(text), { since });
}

async function guiEntry(args, usePty) {
  const previous = existsSync(opened) ? readFileSync(opened, 'utf8') : '';
  const opener = run(args, usePty);
  await opener.exited();
  const newArgs = readFileSync(opened, 'utf8').slice(previous.length).trim().split('\n');
  assert.ok(newArgs.length === 1 && !newArgs[0].includes(key), 'opener receives just the sign-in file path');
  assert.equal(statSync(newArgs[0]).mode & 0o777, 0o600);
  assert.ok(readFileSync(newArgs[0], 'utf8').includes(`${base}/#key=${key}`), 'private file contains the sign-in URL');
  assert.ok(!opener.output.includes(key), 'the opening command does not print the key when the opener works');
}

let passed = false;
try {
  env.MASTHEAD_PORT = String(await freePort());
  base = `http://127.0.0.1:${env.MASTHEAD_PORT}`;
  await startService();

  const page = await fetch(base, { signal: AbortSignal.timeout(1500) });
  assert.ok(page.ok && (await page.text()).includes('<title>Masthead</title>'), 'service serves the built web entry');
  await guiEntry(['open'], true);
  await guiEntry([], false); // Legacy graphical shortcuts invoke the bare command without a TTY.
  const noBrowser = run(['--no-browser'], true);
  await noBrowser.exited();
  assert.ok(noBrowser.read().includes(`${base}/#key=${key}`), 'bare --no-browser prints the private URL on a TTY');
  const pipedChat = run(['chat']);
  await until(() => pipedChat.done, 'non-TTY chat exit');
  assert.equal(pipedChat.code, 2, 'explicit chat needs a TTY');
  console.log('ok - serve, open, bare non-TTY, and --no-browser');

  await assert.rejects(connectWeb(base, 'invalid-qa-key'));
  web = await connectWeb(base, key);
  const initial = await web.waitFor((m) => m.t === 'state');
  assert.equal(initial.state.settings.permissionMode, 'default');
  assert.deepEqual(initial.state.conversations, []);
  const terminal = run([], true);
  await terminal.sees(/masthead> /);
  const helpOffset = terminal.output.length;
  terminal.send('/help\r');
  await terminal.sees(/\/resume/, helpOffset);
  await terminal.sees(/\/quit/, helpOffset);
  terminal.send('Terminal QA: pick a colour [[ask]]\r');
  const listing = await web.waitFor((m) => m.t === 'conversations' &&
    m.conversations.some((c) => c.title.includes('Terminal QA')));
  const { id: convId, leadId, cwd } = listing.conversations.find((c) => c.title.includes('Terminal QA'));
  assert.equal(cwd, work, 'bare TTY opens in the current folder');
  const first = await snapshot(convId);
  const question = first.pending.find((r) => r.kind === 'question') ??
    (await web.waitFor((m) => m.t === 'permission_request' && m.request.kind === 'question')).request;
  await terminal.sees(/I asked you\./);
  terminal.send('/pending\r');
  await terminal.sees(/Which colour\?/);
  await terminal.sees(/\/answer 1\b/);
  const answerMark = terminal.output.length;
  let since = web.messages.length;
  web.answer(question.id, 'allow', { answers: { 'Which colour?': 'Red' } });
  await web.waitFor((m) => m.t === 'permission_resolved' && m.requestId === question.id, { since });
  await reply(convId, 'Fake reply: Which colour? → Red', since);
  terminal.send('/lead\r');
  await terminal.sees(/Fake reply: Which colour\?.*Red/, answerMark);
  console.log('ok - bare TTY help and message; web answer reaches the terminal');

  const denyMark = terminal.output.length;
  since = web.messages.length;
  web.message(convId, 'Run the shell command `echo terminal-qa`');
  const { request: permission } = await web.waitFor((m) =>
    m.t === 'permission_request' && m.request.kind === 'permission', { since });
  terminal.send('/pending\r');
  await terminal.sees(/\/deny 2\b/, denyMark);
  const staleMark = terminal.output.length;
  terminal.send('/allow 1\r');
  await terminal.sees(/currently open request number/i, staleMark);
  assert.ok((await snapshot(convId)).pending.some((r) => r.id === permission.id),
    'a resolved number cannot approve a subsequent request');
  terminal.send('/deny 2\r');
  await web.waitFor((m) => m.t === 'permission_resolved' && m.requestId === permission.id, { since });
  await reply(convId, 'Permission denied.', since);
  terminal.send('/lead\r');
  await terminal.sees(/Permission denied\./, denyMark);
  console.log('ok - a command requested from the web waits for a terminal decision');

  const askMark = terminal.output.length;
  since = web.messages.length;
  web.message(convId, 'Ask again [[ask]]');
  const { request: persisted } = await web.waitFor((m) =>
    m.t === 'permission_request' && m.request.kind === 'question', { since });
  await terminal.sees(/I asked you\./, askMark);
  terminal.send('/quit\r');
  await terminal.exited();
  assert.ok((await snapshot(convId)).pending.some((r) => r.id === persisted.id), 'detaching leaves the question open');
  await web.close();
  await stopService();
  await startService();
  web = await connectWeb(base, key);
  const reopened = await snapshot(convId);
  assert.deepEqual(reopened.pending.map((r) => r.id), [persisted.id], 'the same question survives a restart');
  since = web.messages.length;
  web.items(convId, leadId);
  const { items } = await web.waitFor((m) => m.t === 'items' && m.convId === convId, { since });
  assert.ok(items.some((i) => i.kind === 'text' && i.text === 'Permission denied.'));
  assert.ok(items.some((i) => i.kind === 'user' && i.answers?.some((a) => a.answer === 'Red')));

  const resumed = run(['chat'], true);
  await resumed.sees(/masthead> /);
  resumed.send('/history\r');
  await resumed.sees(/Terminal QA: pick a colour/);
  resumed.send('/resume 1\r');
  await resumed.sees(/Permission denied\./);
  resumed.send('/pending\r');
  await resumed.sees(/\/answer 1\b/);
  const chooseMark = resumed.output.length;
  resumed.send('/answer 1\r');
  await resumed.sees(/Which colour\?/, chooseMark);
  await resumed.sees(/answer> /, chooseMark);
  since = web.messages.length;
  resumed.send('2\r');
  await web.waitFor((m) => m.t === 'permission_resolved' && m.requestId === persisted.id, { since });
  await reply(convId, 'Fake reply: Which colour? → Red', since);
  resumed.send('\x04');
  await resumed.exited();
  await stopService();
  console.log('ok - terminal detaches, restores termios, resumes saved chat, answers it, and detaches with Ctrl+D');
  passed = true;
} catch (error) {
  // The sign-in check reads a fake key. Its value still has no place in diagnostics.
  const safe = (text) => key ? text.replaceAll(key, '[test key]') : text;
  console.error(safe(String(error.stack ?? error)));
  for (const child of children) {
    if (child.output) console.error(safe(child.read()).slice(-5000));
  }
} finally {
  await web?.close();
  for (const child of children.filter((p) => !p.done)) {
    child.proc.stdin.end();
    if (child === service) child.proc.kill('SIGTERM');
    try {
      await until(() => child.done, 'cleanup');
    } catch {
      child.proc.kill('SIGKILL');
    }
  }
  rmSync(tmp, { recursive: true, force: true });
}
process.exitCode = passed ? 0 : 1;
