// Exercises the distribution entry point and a real terminal against a fake service.
// Usage: node test/terminal.e2e.mjs [--masthead <absolute executable path> | --main <absolute main.js path>]
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { connectWeb } from './terminal-web-client.mjs';

const windows = process.platform === 'win32';
assert.ok(windows || process.platform === 'linux' || process.platform === 'darwin',
  'This check requires Windows ConPTY or a POSIX PTY');
const [option, executable, ...extra] = process.argv.slice(2);
assert.ok(!option || ((option === '--main' || option === '--masthead' && !windows) &&
  isAbsolute(executable ?? '') && !extra.length), 'Use --main or --masthead with an absolute path (Windows: --main)');
const main = executable ?? join(import.meta.dirname, '..', 'dist', 'server', 'main.js');
assert.ok(existsSync(main), 'Provide a built checkout or the path to a packaged command');
const launch = option === '--masthead' ? [main] : [process.execPath, main];

let python = 'python3';
let system32;
if (windows) {
  const pythonPath = spawnSync('python', ['-c', 'import sys; print(sys.executable)'], {
    encoding: 'utf8', timeout: 5000, windowsHide: true,
  });
  python = pythonPath.stdout?.trim();
  assert.ok(pythonPath.status === 0 && isAbsolute(python ?? ''), 'Windows smoke needs Python 3 on PATH');
  const windowsRoot = process.env.SystemRoot ?? process.env.WINDIR;
  assert.ok(isAbsolute(windowsRoot ?? ''), 'Windows smoke needs an absolute SystemRoot');
  system32 = join(windowsRoot, 'System32');
  assert.ok(!existsSync(join(system32, 'explorer.exe')), 'Test PATH must exclude the real desktop opener');
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'mh-terminal-')));
const [data, config, home, work, bin] = ['data', 'config', 'home', 'work', 'bin'].map((name) => join(tmp, name));
for (const dir of [data, config, home, work, bin]) mkdirSync(dir);
writeFileSync(join(config, 'settings.json'), JSON.stringify({ permissionMode: 'default', defaultCwd: work }));

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:MASTHEAD_|XDG_|DISPLAY$|WAYLAND_DISPLAY$|DBUS_SESSION_BUS_ADDRESS$|INVOCATION_ID$|NODE_OPTIONS$|PATH$|USERPROFILE$|APPDATA$|LOCALAPPDATA$|TMP$|TEMP$)/i.test(name)));
const opened = join(tmp, 'opened');
Object.assign(env, {
  HOME: home, TMPDIR: tmp, XDG_RUNTIME_DIR: tmp, TERM: 'linux',
  PATH: system32 ?? [bin, process.env.PATH].join(delimiter), QA_OPENER_FILE: opened,
  MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1', MASTHEAD_TAILSCALE: 'off',
  MASTHEAD_AGENT_SCOPES: 'off', MASTHEAD_DATA_DIR: data, MASTHEAD_CONFIG_DIR: config,
});
if (windows) {
  // Keep the Windows ACL tools available while excluding Explorer and user-installed tools.
  Object.assign(env, { USERPROFILE: home, APPDATA: config, LOCALAPPDATA: data, TMP: tmp, TEMP: tmp });
} else {
  writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(bin, process.platform === 'darwin' ? 'open' : 'xdg-open'),
    '#!/bin/sh\nprintf "%s\\n" "$@" >> "$QA_OPENER_FILE"\n', { mode: 0o755 });
}

let key = '';
const children = [];
function run(args, pty = false, entry = launch) {
  const command = [...entry, ...args];
  if (pty) command.unshift(python, join(import.meta.dirname, windows ? 'terminal-conpty.py' : 'terminal-pty.py'));
  const proc = spawn(command[0], command.slice(1), {
    cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const handle = {
    proc, pty, label: `${pty ? 'terminal ' : ''}${args[0] ?? '(bare)'}`,
    output: '', stderr: '', done: false, code: null,
    send(text) { proc.stdin.write(text); },
    read(since = 0) {
      const raw = this.output.slice(since);
      // ConPTY can draw a blank between words by moving the cursor instead of writing a space.
      const rendered = windows ? raw.replace(/\x1b\[(\d*)C/g, (_, n) => ' '.repeat(Math.min(110, Number(n) || 1))) : raw;
      return stripVTControlCharacters(rendered);
    },
    async sees(pattern, since = 0) {
      await until(() => pattern.test(this.read(since)), `terminal output matching ${pattern}`, this);
    },
    async exited() {
      await until(() => this.done, 'command exit');
      assert.equal(this.code, 0, 'command exited with an error');
    },
  };
  proc.stdout.setEncoding('utf8').on('data', (text) => { handle.output += text; });
  proc.stderr.setEncoding('utf8').on('data', (text) => { handle.stderr += text; });
  proc.once('error', (err) => { handle.stderr += err.message; });
  proc.once('close', (code) => { handle.done = true; handle.code = code; });
  proc.stdin.on('error', () => {}); // An earlier exit appears in the captured output and status.
  children.push(handle);
  return handle;
}

async function until(predicate, description, child, timeout = 10_000) {
  const deadline = Date.now() + timeout;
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

async function requestShutdown() {
  const r = await fetch(`${base}/api/shutdown`, {
    method: 'POST', headers: { 'x-masthead': '1', 'x-masthead-key': key }, signal: AbortSignal.timeout(1500),
  });
  assert.equal(r.ok, true, 'authenticated service shutdown');
}

async function stopService() {
  await requestShutdown();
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
  assert.ok(!(opener.output + opener.stderr).includes(key), 'the opening command does not print the key when the opener works');
}

async function checkWindows() {
  // A separate child identifies ConPTY startup failures before Masthead opens a socket.
  const probe = run(['-e', 'console.log("ConPTY probe", !!process.stdin.isTTY, !!process.stdout.isTTY)'], true, [process.execPath]);
  await probe.sees(/ConPTY probe true true/);
  await probe.exited();
  const terminal = run([], true);
  await terminal.sees(/masthead>/);
  terminal.send('Windows PTY witness\r');
  await terminal.sees(/Fake reply: Windows PTY witness/);
  terminal.send('/quit\r');
  await terminal.exited();
  assert.doesNotMatch(terminal.read(), /Could not open the browser|Sign-in address|Masthead is at/);
  assert.ok(!existsSync(join(data, 'open')), 'no browser sign-in file was created');
  await stopService();
  console.log('ok - Windows ConPTY starts bare chat, receives a fake reply and detaches with /quit');
}

async function smoke() {
  env.MASTHEAD_PORT = String(await freePort());
  base = `http://127.0.0.1:${env.MASTHEAD_PORT}`;
  await startService();

  const page = await fetch(base, { signal: AbortSignal.timeout(1500) });
  assert.ok(page.ok && (await page.text()).includes('<title>Masthead</title>'), 'service serves the built web entry');
  if (windows) return checkWindows();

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
}

let passed = false;
try {
  await smoke();
  passed = true;
} catch (error) {
  // The sign-in check reads a fake key. Its value still has no place in diagnostics.
  const safe = (text) => key ? text.replaceAll(key, '[test key]') : text;
  console.error(safe(String(error.stack ?? error)));
  for (const child of children) {
    console.error(`${child.label} (pid ${child.proc.pid ?? 'unknown'}, ${child.done ? 'exit ' + child.code : 'still open'})`);
    if (child.output) console.error(safe(child.read()).slice(-5000));
    if (child.stderr) console.error(safe(child.stderr).slice(-2000));
    if (windows && child.pty) console.error('PTY output (escaped):', JSON.stringify(safe(child.output).slice(-2000)));
  }
} finally {
  await web?.close();
  let shutdown = false;
  if (service && key && !service.done) {
    shutdown = await requestShutdown().then(() => true, () => false);
  }
  const cleanup = await Promise.allSettled(children.filter((p) => !p.done).map(async (child) => {
    const killTree = () => spawnSync(join(system32, 'taskkill.exe'), ['/PID', String(child.proc.pid), '/T', '/F'], {
      stdio: 'ignore', timeout: 3000, windowsHide: true,
    });
    // Kill the failing ConPTY's tree before EOF lets its bridge detach.
    if (windows && child.pty && !passed && child.proc.pid) killTree();
    child.proc.stdin.end();
    if (child === service && !shutdown) child.proc.kill('SIGTERM');
    try {
      await until(() => child.done, 'cleanup', undefined, 7000);
    } catch {
      if (windows && child.proc.pid) killTree();
      if (!child.done) child.proc.kill('SIGKILL');
      await until(() => child.done, 'forced cleanup', undefined, 2000);
    }
  }));
  for (const result of cleanup) {
    if (result.status === 'rejected') {
      console.error(result.reason);
      passed = false;
    }
  }
  try {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.error('Could not remove temporary test directory:', error.message);
    passed = false;
  }
}
process.exitCode = passed ? 0 : 1;
