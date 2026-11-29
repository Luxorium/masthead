// Work folders of the live and browser tests: removed when everything passed, kept (with its path
// printed) when something failed, so a failure can still be looked at.
import { cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StoredConversation } from '../server/storage/store.ts';

export function finishWorkFolder(dir: string, failed: boolean, log: (...a: unknown[]) => void = console.log): void {
  if (failed) {
    log('work folder kept for a look:', dir);
    return;
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    log(`could not remove the work folder ${dir}: ${(e as Error).message}`);
  }
}

/** Copies the legacy fixture and gives its saved chats an existing working folder for the startup check. */
export function copyV021Fixture(dir: string): string {
  cpSync(join(import.meta.dirname, 'fixtures', 'v0.2.1'), dir, { recursive: true });
  const work = join(dir, 'work');
  mkdirSync(work);
  const cwd = realpathSync(work);
  const conversations = join(dir, 'conversations');
  for (const id of readdirSync(conversations)) {
    const file = join(conversations, id, 'conversation.json');
    const stored = JSON.parse(readFileSync(file, 'utf8')) as StoredConversation;
    stored.meta.cwd = cwd;
    writeFileSync(file, JSON.stringify(stored));
  }
  return cwd;
}
