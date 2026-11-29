// What the conversations' scratch folders hold (server/service/scratch-size.ts), for `masthead doctor`.
// Files go to a fresh temporary folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { scratchUsage } from '../server/service/scratch-size.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'masthead-scratch-size-'));
const file = (path: string, bytes: number) => writeFileSync(path, Buffer.alloc(bytes));

/** Makes a link; false when Windows refuses it (symbolic links need a privilege or developer mode there). */
function link(t: TestContext, target: string, path: string): boolean {
  try {
    symlinkSync(target, path, 'dir');
    return true;
  } catch (e) {
    if (process.platform !== 'win32') throw e;
    t.skip('symbolic links need privileges on Windows');
    return false;
  }
}

test('scratch size: files are summed per chat, largest first; loose files count toward the total only', () => {
  const root = temp();
  try {
    mkdirSync(join(root, 'small'));
    file(join(root, 'small', 'a'), 100);
    mkdirSync(join(root, 'big', 'deep', 'er'), { recursive: true });
    file(join(root, 'big', 'a'), 1000);
    file(join(root, 'big', 'deep', 'b'), 2000);
    file(join(root, 'big', 'deep', 'er', 'c'), 3000);
    mkdirSync(join(root, 'empty'));
    file(join(root, 'loose'), 7);
    assert.deepEqual(scratchUsage(root), {
      root,
      total: 6107,
      chats: [
        { id: 'big', bytes: 6000 },
        { id: 'small', bytes: 100 },
        { id: 'empty', bytes: 0 },
      ],
      partial: false,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scratch size: a deep folder is walked without running out of stack', () => {
  const root = temp();
  try {
    let dir = join(root, 'deep');
    mkdirSync(dir);
    for (let i = 0; i < 200; i++) {
      dir = join(dir, 'd');
      mkdirSync(dir);
    }
    file(join(dir, 'bottom'), 42);
    assert.equal(scratchUsage(root)!.total, 42);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scratch size: a link inside a chat is neither followed nor counted', (t) => {
  const base = temp();
  try {
    const elsewhere = join(base, 'elsewhere');
    mkdirSync(elsewhere);
    file(join(elsewhere, 'huge'), 5000);
    const root = join(base, 'scratch');
    mkdirSync(join(root, 'chat'), { recursive: true });
    file(join(root, 'chat', 'own'), 10);
    if (!link(t, elsewhere, join(root, 'chat', 'link'))) return;
    // A link back up to the chat itself must not loop either.
    link(t, join(root, 'chat'), join(root, 'chat', 'loop'));
    assert.deepEqual(scratchUsage(root), { root, total: 10, chats: [{ id: 'chat', bytes: 10 }], partial: false });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('scratch size: a chat folder that is itself a link is not entered', (t) => {
  const base = temp();
  try {
    const elsewhere = join(base, 'elsewhere');
    mkdirSync(elsewhere);
    file(join(elsewhere, 'huge'), 5000);
    const root = join(base, 'scratch');
    mkdirSync(join(root, 'real'), { recursive: true });
    file(join(root, 'real', 'f'), 3);
    if (!link(t, elsewhere, join(root, 'linked'))) return;
    assert.deepEqual(scratchUsage(root), { root, total: 3, chats: [{ id: 'real', bytes: 3 }], partial: false });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('scratch size: the entry and time limits stop the walk and say the figures are partial', () => {
  const root = temp();
  try {
    mkdirSync(join(root, 'chat'));
    for (let i = 0; i < 10; i++) file(join(root, 'chat', `f${i}`), 1);
    // Root holds 1 entry, the chat 10: everything fits in 11.
    assert.deepEqual(scratchUsage(root, { maxEntries: 11 }), { root, total: 10, chats: [{ id: 'chat', bytes: 10 }], partial: false });
    const cut = scratchUsage(root, { maxEntries: 5 })!;
    assert.equal(cut.partial, true);
    assert.equal(cut.total, 4, 'the chat folder and 4 of its files');
    assert.deepEqual(cut.chats, [{ id: 'chat', bytes: 4 }]);
    // A clock that moves 1 ms per look: out of time after 6 entries.
    let ms = 0;
    const slow = scratchUsage(root, { maxMs: 6, now: () => ms++ })!;
    assert.equal(slow.partial, true);
    assert.ok(slow.total < 10, String(slow.total));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scratch size: a missing root, or one that is a file, gives null', () => {
  const base = temp();
  try {
    assert.equal(scratchUsage(join(base, 'missing')), null);
    file(join(base, 'plain'), 1);
    assert.equal(scratchUsage(join(base, 'plain')), null);
    assert.deepEqual(scratchUsage(base, {}), { root: base, total: 1, chats: [], partial: false });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
