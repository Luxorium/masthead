// Masthead's own log file (server/service/logfile.ts), in a fresh temporary folder.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOG_MAX_BYTES, LogFile, teeConsole } from '../server/service/logfile.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'masthead-log-'));
const AT = new Date('2026-11-28T12:00:00.000Z');
const fixed = () => AT;
const stamp = (l: string) => `2026-11-28T12:00:00.000Z ${l}\n`;

test('log file: each line gets a timestamp; the folder is made when missing', () => {
  const dir = temp();
  try {
    const path = join(dir, 'data', 'masthead.log');
    const log = new LogFile(path, LOG_MAX_BYTES, fixed);
    assert.equal(existsSync(path), false, 'nothing until the first line');
    log.write('Masthead: listening');
    log.write('two\nlines');
    assert.equal(readFileSync(path, 'utf8'), stamp('Masthead: listening') + stamp('two') + stamp('lines'));
    assert.equal(LOG_MAX_BYTES, 1024 * 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('log file: past the cap it moves to .1, replacing the one before', () => {
  const dir = temp();
  try {
    const path = join(dir, 'masthead.log');
    const line = stamp('x'.repeat(10)); // 36 bytes
    const log = new LogFile(path, 100, fixed);
    log.write('x'.repeat(10));
    log.write('x'.repeat(10));
    assert.equal(readFileSync(path, 'utf8'), line + line);
    assert.equal(existsSync(`${path}.1`), false);
    log.write('a'.repeat(10)); // 108 bytes would pass 100
    assert.equal(readFileSync(`${path}.1`, 'utf8'), line + line);
    assert.equal(readFileSync(path, 'utf8'), stamp('a'.repeat(10)));
    log.write('b'.repeat(10));
    log.write('c'.repeat(10));
    assert.equal(readFileSync(`${path}.1`, 'utf8'), stamp('a'.repeat(10)) + stamp('b'.repeat(10)), 'the old .1 is replaced');
    assert.equal(readFileSync(path, 'utf8'), stamp('c'.repeat(10)));
    // A single line larger than the cap is still written, into an empty file.
    const big = new LogFile(join(dir, 'big.log'), 10, fixed);
    big.write('longer than ten bytes');
    assert.equal(readFileSync(join(dir, 'big.log'), 'utf8'), stamp('longer than ten bytes'));
    assert.equal(existsSync(join(dir, 'big.log.1')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('log file: the size of a file from an earlier start counts', () => {
  const dir = temp();
  try {
    const path = join(dir, 'masthead.log');
    writeFileSync(path, 'y'.repeat(90));
    new LogFile(path, 100, fixed).write('next start');
    assert.equal(readFileSync(`${path}.1`, 'utf8'), 'y'.repeat(90));
    assert.equal(readFileSync(path, 'utf8'), stamp('next start'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('log file: only its owner can read it', { skip: process.platform === 'win32' && 'POSIX modes' }, () => {
  const dir = temp();
  try {
    const path = join(dir, 'data', 'masthead.log');
    const log = new LogFile(path, 60, fixed);
    log.write('one');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'data')).mode & 0o777, 0o700);
    log.write('two two two two two two');
    log.write('three three three three three');
    assert.ok(existsSync(`${path}.1`), 'rotated');
    assert.equal(statSync(path).mode & 0o777, 0o600, 'the new file too');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('log file: teeConsole copies every console line into the file, and still prints it', () => {
  const dir = temp();
  try {
    const path = join(dir, 'masthead.log');
    const printed: Array<[string, unknown[]]> = [];
    const c = {
      log: (...a: unknown[]) => void printed.push(['log', a]),
      info: (...a: unknown[]) => void printed.push(['info', a]),
      warn: (...a: unknown[]) => void printed.push(['warn', a]),
      error: (...a: unknown[]) => void printed.push(['error', a]),
    };
    teeConsole(new LogFile(path, LOG_MAX_BYTES, fixed), c);
    c.log('port %d', 7803);
    c.info('object', { a: 1 });
    c.warn('warned');
    c.error(new Error('boom').message, 42);
    assert.deepEqual(printed, [
      ['log', ['port %d', 7803]],
      ['info', ['object', { a: 1 }]],
      ['warn', ['warned']],
      ['error', ['boom', 42]],
    ]);
    assert.equal(readFileSync(path, 'utf8'), stamp('port 7803') + stamp('object { a: 1 }') + stamp('warned') + stamp('boom 42'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('log file: a path that cannot be written costs only the log', () => {
  const dir = temp();
  try {
    const file = join(dir, 'a-file');
    writeFileSync(file, 'x');
    const under = new LogFile(join(file, 'sub', 'masthead.log'), LOG_MAX_BYTES, fixed);
    assert.doesNotThrow(() => under.write('lost'));
    assert.doesNotThrow(() => under.write('lost again'));
    const isDir = new LogFile(dir, LOG_MAX_BYTES, fixed);
    assert.doesNotThrow(() => isDir.write('lost'));
    assert.equal(readFileSync(file, 'utf8'), 'x');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
