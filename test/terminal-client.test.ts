import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { App, type Client } from '../server/app/app.ts';
import { FakeBackend } from '../server/backends/fake/index.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import { runTerminal, type TerminalConnection } from '../server/terminal/client.ts';
import { TerminalEditor } from '../server/terminal/editor.ts';
import type { ClientMsgV2, ServerMsgV2 } from '../shared/protocol-v2.ts';

async function until(check: () => boolean, message: string): Promise<void> {
  const end = Date.now() + 3500;
  while (!check() && Date.now() < end) await delay(8);
  assert.ok(check(), message);
}

test('editor completes slash commands, moves by grapheme, and stages multiline paste until Enter', () => {
  const editor = new TerminalEditor();
  for (const char of '/res') editor.key(char, { name: char });
  assert.deepEqual(editor.complete(['/resume', '/review']), []);
  assert.equal(editor.take(true), '/resume ');
  editor.key(undefined, { name: 'up' });
  assert.equal(editor.take(false), '/resume ');

  const emoji = '👩‍💻';
  editor.key('a', { name: 'a' });
  editor.key(emoji, {});
  editor.key(undefined, { name: 'backspace' });
  assert.equal(editor.take(false), 'a');

  editor.key(undefined, { name: 'paste-start' });
  editor.key('/allow 2', {});
  assert.equal(editor.key('\r', { name: 'return' }), undefined);
  assert.equal(editor.key('\n', { name: 'enter' }), undefined);
  editor.key('still pasted', {});
  editor.key(undefined, { name: 'paste-end' });
  assert.equal(editor.key('\r', { name: 'return' }), 'submit');
  assert.equal(editor.take(false), '/allow 2\nstill pasted');
});

test('plain terminal exercises real App and Hub protocol, folder review, questions and stale approval IDs', { timeout: 12000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'masthead-terminal-'));
  const work = join(dir, 'work');
  const config = join(work, '.claude');
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'isolated-fixture-command' }] }] },
  }));
  const settings = defaultSettings();
  const fake = new FakeBackend({ id: 'claude-code', stepMs: 1 });
  const app = new App({
    store: new Store(join(dir, 'data')), settingsFile: join(dir, 'settings.json'), settings,
    registry: new BackendRegistry({ env: { MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1' }, extra: [fake] }),
    scratchRoot: null, usageFile: null,
  });
  const clientInput = new PassThrough();
  const clientOutput = new PassThrough();
  let displayed = '';
  clientOutput.on('data', bytes => { displayed += String(bytes); });
  let onEvent: ((message: ServerMsgV2) => void) | undefined;
  let closes = 0;
  const wire: ClientMsgV2[] = [];
  const client: Client = { send(message) {
    queueMicrotask(() => onEvent?.(structuredClone(message) as ServerMsgV2));
  } };
  app.connect(client);
  const connection: TerminalConnection = {
    send(message) { wire.push(message); app.handle(client, structuredClone(message)); },
    subscribe(listener) { onEvent = listener; return () => { onEvent = undefined; }; },
    close() { closes++; app.disconnect(client); },
  };
  const finished = runTerminal(connection, { input: clientInput, output: clientOutput, cwd: work, term: 'dumb' });
  t.after(async () => {
    clientInput.end();
    await finished;
    app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const enter = (line: string) => clientInput.write(line + '\n');
  const saw = async (literal: string) => {
    try {
      await until(() => displayed.includes(literal), 'expected terminal text: ' + literal);
    } catch {
      assert.fail('Expected terminal text: ' + literal + '\n' + displayed.slice(-1800));
    }
  };

  await saw('masthead> ');
  assert.equal(wire[0]?.t, 'hello');
  enter('Pick a colour [[ask]]');
  await saw('[1] Folder review');
  assert.equal(fake.sessions.length, 0);
  assert.match(displayed, /isolated-fixture-command/);
  enter('/trust 1');
  await saw('[2] Question from alpha');
  await saw('alpha> ');
  enter('/answer 2');
  await saw('answer> ');
  enter('1');
  await saw('Fake reply: Which colour? → Teal');
  enter('/details 1');
  await saw('Tool mcp__masthead__ask_person (done)');
  await saw('"questions"');

  enter('Run the shell command `printf isolated-test`');
  await saw('[3] Permission from alpha');
  enter('/allow 2');
  await saw('Use a currently open request number');
  assert.equal(wire.filter(message => message.t === 'permission').length, 1, 'the stale number did not decide the new request');
  enter('/deny 3');
  await saw('Request [3] closed.');

  enter('Visible \u001b]52;danger\u0007');
  await saw('Visible \\x1B]52;danger\\x07');
  enter('/quit');
  assert.equal(await finished, 0);
  assert.equal(closes, 1);
  assert.equal(onEvent, undefined);
  assert.doesNotMatch(displayed, /[\u001b\u0007]/);
  assert.ok(app.metas().length > 0, 'detach retained the conversation');
});

test('Linux-style TTY pages help without color, completes a command, and restores raw mode on exit', { timeout: 6000 }, async t => {
  const prior = process.env.NO_COLOR;
  process.env.NO_COLOR = '1';
  t.after(() => {
    if (prior === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = prior;
  });
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true, isRaw: false,
    setRawMode(value: boolean) { raw.push(value); return this; },
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 32, rows: 9 });
  let printed = '';
  output.on('data', bytes => { printed += String(bytes); });
  let sink: ((message: ServerMsgV2) => void) | undefined;
  const connection: TerminalConnection = {
    send(msg) {
      if (msg.t === 'hello') sink?.({ t: 'state', protocol: 2, epoch: 'test', state: { pending: [], conversations: [] } });
    },
    subscribe(listener) { sink = listener; return () => { sink = undefined; }; },
    close() {},
  };
  const finished = runTerminal(connection, { input, output, term: 'linux', cwd: '/work' });
  t.after(() => { input.end(); return finished; });
  await until(() => printed.includes('masthead> '), 'initial terminal prompt');
  input.write('/he\t');
  await until(() => printed.includes('/help '), 'Tab completed /help');
  input.write('\r');
  await until(() => printed.includes('page> '), 'help uses the tiny screen pager');
  input.write('\r');
  await until(() => printed.includes('Requests:'), 'Enter showed the next page');
  assert.doesNotMatch(printed, /\u001b\[[0-9;]*m/, 'NO_COLOR omitted SGR styling');
  input.write('/quit\r');
  assert.equal(await finished, 0);
  assert.deepEqual(raw, [true, false]);
  assert.match(printed, /Detached from Masthead/);
});
