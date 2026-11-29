// Parsing of the `masthead` command line and of the installed service's port.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SIGN_IN_STALE_MS, UsageError, noBrowserCommand, openSignedIn, parseCommand, parseDevWebPort, parsePort, commandPort, serverProves, signInDir, signInUrl, onPath, openersFor, removeLaterArgs, unitPortFrom, writeSignInFile, type Opener } from '../server/cli.ts';

/** File modes and bash exist only on POSIX systems; Windows runners skip those checks. */
const POSIX = process.platform !== 'win32';
import { DEFAULT_PORT } from '../server/paths.ts';
import { proofOf } from '../server/transport/auth.ts';

test('launcher: the port comes from --port, then MASTHEAD_PORT, then the default', () => {
  assert.equal(parsePort([]), DEFAULT_PORT);
  assert.equal(parsePort(['stop']), DEFAULT_PORT);
  assert.equal(parsePort(['--port', '7720']), 7720);
  assert.equal(parsePort(['stop', '--port', '7720']), 7720);
  assert.equal(parsePort(['--port=7721', 'status']), 7721);
  assert.equal(parsePort([], { MASTHEAD_PORT: '7722' }), 7722);
  assert.equal(parsePort(['--port', '7723'], { MASTHEAD_PORT: '7722' }), 7723, '--port wins');
  assert.equal(parsePort([], { MASTHEAD_PORT: '' }), DEFAULT_PORT);
});

test('launcher: without --port, commands follow the installed service port', async () => {
  const svc = (port: number | null, installed = true) => async () => ({ installed, port });
  for (const cmd of ['stop', 'status', 'chat', 'open', 'doctor', 'service']) assert.equal(await commandPort(cmd, [cmd], {}, svc(7727)), 7727, cmd);
  assert.equal(await commandPort('stop', ['stop', '--port', '7720'], {}, svc(7727)), 7720, '--port wins');
  assert.equal(await commandPort('stop', ['stop'], { MASTHEAD_PORT: '7722' }, svc(7727)), 7722, 'MASTHEAD_PORT wins');
  assert.equal(await commandPort('stop', ['stop'], {}, svc(7727, false)), DEFAULT_PORT, 'not installed');
  assert.equal(await commandPort('stop', ['stop'], {}, async () => null), DEFAULT_PORT, 'no service manager');
  assert.equal(await commandPort('stop', ['stop'], {}, async () => { throw new Error('schtasks failed'); }), DEFAULT_PORT, 'query failed');
  let asked = false;
  const spy = async () => ((asked = true), { installed: true, port: 7727 });
  assert.equal(await commandPort('serve', ['serve'], {}, spy), DEFAULT_PORT, 'serve keeps the default');
  assert.equal(await commandPort('version', ['version'], {}, spy), DEFAULT_PORT);
  assert.equal(asked, false, 'the service is not asked for commands without a port');
  await assert.rejects(commandPort('stop', ['stop', '--port', 'x'], {}, svc(7727)), UsageError);
});

test('launcher: a missing or bad port is an error, never a silent fallback', () => {
  for (const args of [['--port'], ['stop', '--port'], ['--port', '--no-browser'], ['--port', ''], ['--port='], ['--port', 'abc'], ['--port', '80'], ['--port', '70000'], ['--port', '7720.5'], ['--port', '0x1e30']]) {
    assert.throws(() => parsePort(args), UsageError, args.join(' '));
  }
  assert.throws(() => parsePort([], { MASTHEAD_PORT: 'x' }), UsageError);
});

test('launcher: the command is the first word that is not an option or the port', () => {
  assert.equal(parseCommand([], false), 'open', 'legacy desktop shortcuts');
  assert.equal(parseCommand(['open'], true), 'open');
  assert.equal(parseCommand(['chat'], false), 'chat', 'explicit chat gets the interactive terminal check');
  assert.equal(parseCommand([], true), 'chat');
  assert.equal(parseCommand(['--no-browser'], true), 'open');
  assert.equal(parseCommand(['--port', '7720'], true), 'chat');
  assert.equal(parseCommand(['--port', '7720', 'stop'], true), 'stop');
  assert.equal(parseCommand(['stop', '--port', '7720'], true), 'stop');
  assert.equal(parseCommand(['--port=7720', 'status'], true), 'status');
  assert.equal(parseCommand(['serve'], true), 'serve');
});

test("launcher: only the unit's own port is handled through systemd", () => {
  assert.equal(unitPortFrom('LoadState=not-found\nEnvironment=\n'), null, 'no unit installed');
  assert.equal(unitPortFrom(''), null);
  assert.equal(unitPortFrom('LoadState=loaded\nEnvironment=PATH=/usr/bin MASTHEAD_CLAUDE=/x/claude\n'), DEFAULT_PORT);
  assert.equal(unitPortFrom('LoadState=loaded\nEnvironment=PATH=/usr/bin MASTHEAD_PORT=7730\n'), 7730);
  assert.equal(unitPortFrom('LoadState=loaded\nEnvironment="PATH=/home/a b/bin" MASTHEAD_PORT=7731\n'), 7731);
  assert.equal(unitPortFrom('LoadState=loaded\nEnvironment=NOT_MASTHEAD_PORT=7732\n'), DEFAULT_PORT);
  assert.equal(unitPortFrom('LoadState=loaded\nEnvironment=MASTHEAD_PORT=12\n'), DEFAULT_PORT, 'a port the server would refuse');
});

test('launcher: the dev page port comes from MASTHEAD_DEV_WEB_PORT, else 7718', () => {
  assert.equal(parseDevWebPort({}), 7718);
  assert.equal(parseDevWebPort({ MASTHEAD_DEV_WEB_PORT: '7740' }), 7740);
  assert.throws(() => parseDevWebPort({ MASTHEAD_DEV_WEB_PORT: 'x' }), UsageError);
  // Same range as --port: a typo must not quietly pick a privileged or impossible port.
  for (const bad of ['80', '70000']) assert.throws(() => parseDevWebPort({ MASTHEAD_DEV_WEB_PORT: bad }), UsageError, bad);
});

const KEY = 'c'.repeat(64);

test('launcher: the key travels in the fragment, and sign-in files go to the runtime folder', () => {
  assert.equal(signInUrl('http://127.0.0.1:7790', KEY), `http://127.0.0.1:7790/#key=${KEY}`);
  assert.equal(signInDir({ XDG_RUNTIME_DIR: '/run/user/1000' }, '/d/masthead', 'linux'), '/run/user/1000/masthead');
  assert.equal(signInDir({}, '/d/masthead', 'linux'), '/d/masthead/open');
  assert.equal(signInDir({ XDG_RUNTIME_DIR: 'relative' }, '/d/masthead', 'linux'), '/d/masthead/open');
});

test('launcher: the sign-in file is private, holds the fragment address, and stale ones are removed', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'masthead-open-')), 'open');
  const target = signInUrl('http://127.0.0.1:7790', KEY);
  const first = writeSignInFile(dir, target);
  if (POSIX) {
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(first).mode & 0o777, 0o600);
  }
  const html = readFileSync(first, 'utf8');
  assert.match(html, new RegExp(`http-equiv="refresh" content="0; url=http://127.0.0.1:7790/#key=${KEY}"`));
  assert.match(html, new RegExp(`<a href="http://127.0.0.1:7790/#key=${KEY}">`));
  writeFileSync(join(dir, 'other.txt'), '');
  const old = (Date.now() - SIGN_IN_STALE_MS - 1000) / 1000;
  utimesSync(first, old, old);
  const second = writeSignInFile(dir, target);
  assert.equal(existsSync(first), false, 'a stale sign-in file is removed');
  assert.equal(existsSync(second), true);
  assert.equal(existsSync(join(dir, 'other.txt')), true, 'other files are left alone');
  // A fresh file belongs to a run that may still be opening it.
  const third = writeSignInFile(dir, target);
  assert.equal(existsSync(second), true, 'a recent sign-in file from a parallel run survives');
  assert.equal(existsSync(third), true);
});

test('launcher: an existing, too-open sign-in folder is made private again', { skip: !POSIX && 'POSIX modes only' }, () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'masthead-open-')), 'open');
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755); // mkdir's mode is masked by umask
  writeSignInFile(dir, signInUrl('http://127.0.0.1:7790', KEY));
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test('launcher: the sign-in file never overwrites one, and the address is HTML-escaped', (t) => {
  const dir = join(mkdtempSync(join(tmpdir(), 'masthead-open-')), 'open');
  // Fix the random name so the second write collides with the first; the sync makes cli.ts's named import see it.
  const real = crypto.randomBytes;
  (crypto as { randomBytes: unknown }).randomBytes = () => Buffer.alloc(6);
  syncBuiltinESMExports();
  t.after(() => {
    crypto.randomBytes = real;
    syncBuiltinESMExports();
  });
  const file = writeSignInFile(dir, 'http://x/"<b>&');
  const html = readFileSync(file, 'utf8');
  assert.match(html, /url=http:\/\/x\/&quot;&lt;b&gt;&amp;"/);
  assert.match(html, /<a href="http:\/\/x\/&quot;&lt;b&gt;&amp;">/);
  assert.ok(!html.includes('"<b>'), 'the raw target never appears');
  assert.throws(() => writeSignInFile(dir, 'http://y/'), { code: 'EEXIST' });
  assert.equal(readFileSync(file, 'utf8'), html, 'the existing file is untouched');
});

function fakeOpener(opts: { has?: string[]; code?: number | null | 'hang' } = {}) {
  const calls: Array<{ kind: string; cmd: string; args: string[] }> = [];
  const lines: string[] = [];
  const opener: Opener = {
    has: (cmd) => (opts.has ?? ['xdg-open']).includes(cmd),
    run: async (cmd, args) => {
      calls.push({ kind: 'run', cmd, args });
      if (opts.code === 'hang') return new Promise<number | null>(() => {});
      return opts.code === undefined ? 0 : opts.code;
    },
    detach: (cmd, args) => void calls.push({ kind: 'detach', cmd, args }),
    log: (line) => void lines.push(line),
  };
  return { opener, calls, lines };
}

test('launcher: the opener gets a file path, never the key, and the file is removed later', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'masthead-open-')), 'open');
  const { opener, calls, lines } = fakeOpener();
  assert.equal(await openSignedIn({ platform: 'linux', node: 'node', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener, tty: false }), true);
  for (const c of calls) assert.ok(!c.args.join(' ').includes(KEY), `${c.cmd} got the key in its arguments`);
  assert.equal(calls[0]!.cmd, 'xdg-open');
  const file = calls[0]!.args[0]!;
  assert.ok(file.startsWith(dir) && existsSync(file));
  assert.deepEqual(calls[1], { kind: 'detach', cmd: 'node', args: removeLaterArgs(file) }, 'removed later by a detached Node, no shell');
  assert.deepEqual(lines, [], 'nothing printed when the browser opened and there is no terminal');

  const gio = fakeOpener({ has: ['gio'] });
  await openSignedIn({ platform: 'linux', node: 'node', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: gio.opener, tty: true });
  assert.deepEqual(gio.lines, ['If the browser did not open signed in, run: masthead --port 7790 --no-browser'], 'in a terminal, one hint line and no key');
  assert.equal(gio.calls[0]!.cmd, 'gio');
  assert.equal(gio.calls[0]!.args[0], 'open');
});

test('launcher: with no opener, or one that fails, the address is printed and no file is left', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'masthead-open-')), 'open');
  const none = fakeOpener({ has: [] });
  assert.equal(await openSignedIn({ platform: 'linux', node: 'node', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: none.opener, tty: true }), false);
  assert.match(none.lines.join('\n'), new RegExp(`http://127.0.0.1:7790/#key=${KEY}`));
  assert.match(none.lines.at(-1)!, /masthead --port \d+ --no-browser/);
  assert.equal(existsSync(dir), false, 'no file written without an opener');

  for (const code of [1, null]) {
    const failing = fakeOpener({ code });
    assert.equal(await openSignedIn({ platform: 'linux', node: 'node', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: failing.opener, tty: true }), false);
    assert.match(failing.lines.join('\n'), /#key=/);
    assert.deepEqual(readdirSync(dir), [], 'the unused file is removed');
    assert.ok(!failing.calls.some((c) => c.kind === 'detach'));
  }
});

test('launcher: a sign-in file that cannot be written is reported, and the address is printed', async () => {
  const base = mkdtempSync(join(tmpdir(), 'masthead-open-'));
  writeFileSync(join(base, 'file'), '');
  const dir = join(base, 'file', 'open'); // under a regular file, so mkdir fails
  const fake = fakeOpener();
  assert.equal(await openSignedIn({ platform: 'linux', node: 'node', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: fake.opener, tty: true }), false);
  assert.match(fake.lines[0]!, /^Could not write the sign-in file/);
  assert.match(fake.lines.join('\n'), new RegExp(`http://127.0.0.1:7790/#key=${KEY}`));
  assert.ok(!fake.calls.some((c) => c.kind === 'run'), 'the opener is not run without a file');
});

test('launcher: without a terminal the key is never printed, only how to get it', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'masthead-open-')), 'open');
  for (const fake of [fakeOpener({ has: [] }), fakeOpener({ code: 1 })]) {
    assert.equal(await openSignedIn({ platform: 'linux', node: 'node', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: fake.opener, tty: false }), false);
    assert.ok(!fake.lines.join('\n').includes(KEY), 'the key stays out of output that may be logged');
    assert.match(fake.lines.join('\n'), /masthead --port \d+ --no-browser/);
  }
});

test('launcher: an opener still running after the wait counts as opened, so masthead never hangs', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'masthead-open-')), 'open');
  const hanging = fakeOpener({ code: 'hang' });
  const t0 = Date.now();
  assert.equal(await openSignedIn({ platform: 'linux', node: 'node', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: hanging.opener, tty: false, waitMs: 50 }), true);
  assert.ok(Date.now() - t0 < 2000, 'returned after the wait, not when the opener ended');
  assert.equal(hanging.calls.at(-1)!.kind, 'detach', 'the file is still removed later');
});

test('launcher: the key goes only to a server that proves it knows it', async () => {
  const PORT = 7790;
  type Reply = { status: number; json(): Promise<unknown> };
  const asked: string[] = [];
  const server = (answer: (nonce: string) => Reply | Promise<Reply>) => async (url: string) => {
    asked.push(url);
    const nonce = new URL(url).searchParams.get('nonce')!;
    return answer(nonce);
  };
  const json = (status: number, body: unknown): Reply => ({ status, json: async () => body });
  const real = server((n) => json(200, { name: 'masthead', proof: proofOf(KEY, PORT, n) }));
  assert.equal(await serverProves('http://127.0.0.1:7790', PORT, KEY, real), true);
  assert.match(asked[0]!, /^http:\/\/127\.0\.0\.1:7790\/api\/proof\?nonce=[0-9a-f]{64}$/);
  assert.ok(!asked[0]!.includes(KEY), 'asking does not reveal the key');
  await serverProves('http://127.0.0.1:7790', PORT, KEY, real);
  assert.notEqual(asked[0], asked[1], 'a fresh nonce each time');

  const impostors = [
    server(() => json(200, { name: 'masthead', proof: 'f'.repeat(64) })),
    server((n) => json(200, { name: 'masthead', proof: proofOf('d'.repeat(64), PORT, n) })),
    server((n) => json(200, { name: 'masthead', proof: proofOf(KEY, PORT + 1, n) })), // relayed from a Masthead on another port
    server(() => json(404, null)), // a Masthead older than /api/proof
    server(() => json(200, 'not json object')),
    server(() => ({ status: 200, json: async () => { throw new Error('bad json'); } })),
    async () => { throw new Error('ECONNREFUSED'); },
  ];
  for (const f of impostors) assert.equal(await serverProves('http://127.0.0.1:7790', PORT, KEY, f), false);
});

test('install: the service PATH drops empty, relative and repeated entries', { skip: !POSIX && 'needs bash' }, () => {
  const script = join(import.meta.dirname, '..', 'scripts', 'path.sh');
  const clean = (p: string) => execFileSync('bash', ['-c', '. "$1"; clean_path "$2"', 'bash', script, p], { encoding: 'utf8' });
  assert.equal(clean('/usr/bin:.:bin::/usr/bin:/home/a b/bin:node_modules/.bin:/x/*:/usr/bin/'), '/usr/bin:/home/a b/bin:/x/*:/usr/bin/');
  assert.equal(clean(''), '');
  assert.equal(clean('.:relative'), '');
});

test('launcher: each platform has its own opener, and the right one is used', async () => {
  assert.deepEqual(openersFor('linux'), ['xdg-open', 'gio']);
  assert.deepEqual(openersFor('darwin'), ['open']);
  assert.deepEqual(openersFor('win32'), ['explorer.exe']);
  const dir = join(mkdtempSync(join(tmpdir(), 'masthead-open-')), 'open');
  const mac = fakeOpener({ has: ['open'] });
  assert.equal(await openSignedIn({ platform: 'darwin', node: 'node', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: mac.opener, tty: false }), true);
  assert.equal(mac.calls[0]!.cmd, 'open');
  assert.equal(mac.calls[0]!.args.length, 1);
  // explorer.exe exits with 1 even when it worked: that still counts as opened.
  const win = fakeOpener({ has: ['explorer.exe'], code: 1 });
  assert.equal(await openSignedIn({ platform: 'win32', node: 'node.exe', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: win.opener, tty: false }), true);
  assert.equal(win.calls.at(-1)!.cmd, 'node.exe');
  const winFail = fakeOpener({ has: ['explorer.exe'], code: null });
  assert.equal(await openSignedIn({ platform: 'win32', node: 'node.exe', base: 'http://127.0.0.1:7790', secret: KEY, dir, opener: winFail.opener, tty: false }), false);
});

test('launcher: sign-in files go to the per-user temporary folder on macOS, the data folder on Windows', () => {
  assert.equal(signInDir({ TMPDIR: '/var/folders/x/T/' }, '/d/masthead', 'darwin'), '/var/folders/x/T/masthead');
  assert.equal(signInDir({}, '/Users/a/Library/Application Support/Masthead', 'darwin'), '/Users/a/Library/Application Support/Masthead/open');
  assert.equal(signInDir({ XDG_RUNTIME_DIR: '/run/user/1' }, 'C:\\Users\\a\\AppData\\Local\\Masthead', 'win32'), 'C:\\Users\\a\\AppData\\Local\\Masthead\\open');
});

test('launcher: commands are found on PATH without a shell, with PATHEXT on Windows', () => {
  const files = new Set(['/usr/bin/xdg-open', 'C:\\Windows\\explorer.exe', 'C:\\tools\\gio.CMD']);
  const exists = (p: string) => files.has(p);
  assert.equal(onPath('xdg-open', { PATH: '/bin:/usr/bin' }, 'linux', exists), true);
  assert.equal(onPath('gio', { PATH: '/bin:/usr/bin:relative' }, 'linux', exists), false);
  assert.equal(onPath('explorer.exe', { Path: 'C:\\Windows' }, 'win32', exists), true, 'Path is case-insensitive on Windows');
  assert.equal(onPath('gio', { PATH: 'C:\\tools', PATHEXT: '.EXE;.CMD' }, 'win32', exists), true);
});

test('launcher: the delayed removal is plain Node and really removes the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'masthead-rm-'));
  const file = join(dir, 'sign-in-x.html');
  writeFileSync(file, 'x');
  execFileSync(process.execPath, removeLaterArgs(file, 10));
  assert.equal(existsSync(file), false);
  execFileSync(process.execPath, removeLaterArgs(file, 10)); // a file already gone is no error
});

test('launcher: the no-browser hint keeps a non-default port and says masthead.cmd on Windows', () => {
  assert.equal(noBrowserCommand('http://127.0.0.1:7717', 'linux'), 'masthead --no-browser');
  assert.equal(noBrowserCommand('http://127.0.0.1:7727', 'win32'), 'masthead.cmd --port 7727 --no-browser');
});
