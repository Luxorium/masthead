// How much the conversations' scratch folders (server/service/scratch.ts) hold, for `masthead doctor`.
// Reads only. Symbolic links are never followed, and the walk is bounded so a huge folder cannot stall doctor.
import { lstatSync, opendirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { scratchOwner } from './scratch.js';

/** How far `scratchUsage` looks by default: at most this many entries, for at most this long. */
export const USAGE_MAX_ENTRIES = 200_000;
export const USAGE_MAX_MS = 3000;

export interface ScratchUsage {
  /** The folder measured. */
  root: string;
  /** Bytes of every regular file under root, chat folders and loose files alike. */
  total: number;
  /** One per folder directly in root (a conversation), largest first. */
  chats: Array<{ id: string; bytes: number }>;
  /** A limit was reached: the figures are "at least". */
  partial: boolean;
}

/**
 * Adds up the size (lstat) of the regular files under `root`, per chat folder. Links count 0 and are not
 * entered, a chat folder that is itself a link included; folders that cannot be read are skipped. Stops after
 * `maxEntries` entries or `maxMs` milliseconds, with `partial` set. Null when root does not exist, is not a
 * folder or cannot be read (root itself may be a link, so the scratch folder can be moved to another disk).
 */
export function scratchUsage(root: string, opts: { maxEntries?: number; maxMs?: number; now?: () => number; short?: boolean } = {}): ScratchUsage | null {
  const maxEntries = opts.maxEntries ?? USAGE_MAX_ENTRIES;
  const maxMs = opts.maxMs ?? USAGE_MAX_MS;
  const now = opts.now ?? Date.now;
  try {
    if (!statSync(root).isDirectory()) return null;
  } catch {
    return null;
  }
  const start = now();
  let seen = 0;
  let partial = false;
  // Whether one more entry may be looked at; once a limit is reached, nothing more is.
  const more = (): boolean => {
    if (!partial && (seen >= maxEntries || now() - start >= maxMs)) partial = true;
    if (partial) return false;
    seen++;
    return true;
  };
  /** The entries of a folder, read one at a time (a folder with millions of names is not read whole); null when it cannot be read. */
  const each = (dir: string, visit: (path: string, name: string) => void): boolean => {
    let d;
    try {
      d = opendirSync(dir);
    } catch {
      return false;
    }
    try {
      for (let e = d.readSync(); e !== null && more(); e = d.readSync()) visit(join(dir, e.name), e.name);
    } catch {
      // unreadable part way: what was counted stays
    } finally {
      d.closeSync();
    }
    return true;
  };
  const sizeOf = (path: string): { file: number } | { dir: true } | null => {
    try {
      const s = lstatSync(path);
      if (s.isFile()) return { file: s.size };
      if (s.isDirectory()) return { dir: true };
    } catch {
      // gone meanwhile
    }
    return null; // a link, socket, pipe or device: 0, not entered
  };

  let total = 0;
  const chats: Array<{ id: string; bytes: number; path: string }> = [];
  const readable = each(root, (path, name) => {
    const s = sizeOf(path);
    if (s && 'file' in s && !opts.short) total += s.file;
    else if (s && 'dir' in s) {
      const id = opts.short ? scratchOwner(path) : name;
      if (id) chats.push({ id, bytes: 0, path });
    }
  });
  if (!readable) return null;
  for (const chat of chats) {
    // Iterative, so a deep folder cannot overflow the stack.
    const stack = [chat.path];
    while (stack.length && !partial) {
      each(stack.pop()!, (path) => {
        const s = sizeOf(path);
        if (s && 'file' in s) chat.bytes += s.file;
        else if (s) stack.push(path);
      });
    }
    total += chat.bytes;
  }
  return {
    root,
    total,
    chats: chats.map(({ id, bytes }) => ({ id, bytes })).sort((a, b) => b.bytes - a.bytes || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    partial,
  };
}

/** The new and old paths can both hold files for the same chat. Keep one desktop-wide scan budget. */
export function scratchUsageForRoots(root: string, legacy: string): ScratchUsage | null {
  const limits = { maxEntries: USAGE_MAX_ENTRIES / 2, maxMs: USAGE_MAX_MS / 2 };
  const current = scratchUsage(root, { ...limits, short: true });
  const old = scratchUsage(legacy, limits);
  if (!current || !old) return current ?? old;
  const chats = new Map<string, number>();
  for (const c of [...current.chats, ...old.chats]) chats.set(c.id, (chats.get(c.id) ?? 0) + c.bytes);
  return {
    root: `${root} and ${legacy}`,
    total: current.total + old.total,
    chats: [...chats].map(([id, bytes]) => ({ id, bytes })).sort((a, b) => b.bytes - a.bytes || a.id.localeCompare(b.id)),
    partial: current.partial || old.partial,
  };
}
