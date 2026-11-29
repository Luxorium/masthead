// On-disk scratch, shared by chat with a separate temporary folder for each agent.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { posix, win32 } from 'node:path';

export const SCRATCH_MAX_AGE_DAYS = 7;

const CHAT_MARKER = '.chat';
const CHAT_SLOT = /^[A-Za-z0-9_-]{8}$/;
const SLOT_ATTEMPTS = 16;
const AGENT_SLOT_WIDTH = 6;

type Platform = NodeJS.Platform;
type Env = Record<string, string | undefined>;
const paths = (platform: Platform) => platform === 'win32' ? win32 : posix;

/** Current short root plus the 0.2.x root, whose paths may still be in chats. */
export function scratchRoots(platform: Platform, env: Env, home: string, dataDir: string): { root: string; legacy: string } {
  const p = paths(platform);
  if (env.MASTHEAD_DATA_DIR) return { root: p.join(dataDir, 's'), legacy: p.join(dataDir, 'scratch') };
  if (platform === 'darwin') return { root: p.join(home, 'Library', 'Caches', 'mh'), legacy: p.join(home, 'Library', 'Caches', 'Masthead', 'scratch') };
  if (platform === 'win32') {
    const cache = p.join(env.LOCALAPPDATA || p.join(home, 'AppData', 'Local'), 'Masthead', 'Cache');
    return { root: p.join(cache, 's'), legacy: p.join(cache, 'scratch') };
  }
  const cache = env.XDG_CACHE_HOME || p.join(home, '.cache');
  return { root: p.join(cache, 'mh'), legacy: p.join(cache, 'masthead', 'scratch') };
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
function safeId(id: string): string {
  if (!SAFE_ID.test(id)) throw new Error(`not a conversation id: ${JSON.stringify(id)}`);
  return id;
}

export function scratchDir(root: string, conversationId: string, platform: Platform = process.platform): string {
  return paths(platform).join(root, safeId(conversationId));
}

/** The old layout used the full id and gave everyone the same folder. */
export function ensureScratch(root: string, conversationId: string, platform: Platform = process.platform): string {
  const dir = scratchDir(root, conversationId, platform);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function statEntry(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function isDir(path: string): boolean {
  return statEntry(path)?.isDirectory() === true;
}

/** The on-disk chat marker makes short names collision-safe and lets the startup sweep map them back. */
export function scratchOwner(folder: string, platform: Platform = process.platform): string | undefined {
  if (!isDir(folder)) return;
  try {
    const file = paths(platform).join(folder, CHAT_MARKER);
    const stat = statEntry(file);
    if (!stat?.isFile() || stat.size > 128) return;
    const id = readFileSync(file, 'utf8');
    if (SAFE_ID.test(id)) return id;
  } catch {
    // The directory might have been removed by a concurrent startup sweep.
  }
}

function agentSlot(index: number): string {
  if (!Number.isSafeInteger(index) || index < 0 || index >= 36 ** AGENT_SLOT_WIDTH) throw new Error('Invalid agent index');
  return `a${index.toString(36).padStart(AGENT_SLOT_WIDTH, '0')}`;
}

/** Chromium adds 46 bytes to TMPDIR for a Unix socket (107 total on Linux, 103 on macOS). */
export function scratchPathLimit(root: string, platform: Platform): { bytes: number; max: number } | undefined {
  if (platform !== 'linux' && platform !== 'darwin') return;
  const example = paths(platform).join(root, '00000000', agentSlot(0));
  return { bytes: Buffer.byteLength(example), max: platform === 'linux' ? 61 : 57 };
}

function chatSlot(id: string, attempt: number): string {
  const prefix = id.slice(0, 8);
  if (attempt === 0 && CHAT_SLOT.test(prefix)) return prefix;
  return createHash('sha256').update(`${id}:${attempt}`).digest('hex').slice(0, 8);
}

function chatFolder(root: string, id: string, platform: Platform, create: boolean): string | undefined {
  safeId(id);
  const p = paths(platform);
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!isDir(root)) return;
  let vacant: string | undefined;
  for (let i = 0; i < SLOT_ATTEMPTS; i++) {
    const dir = p.join(root, chatSlot(id, i));
    const stat = statEntry(dir);
    if (!stat) vacant ??= dir;
    else if (stat.isDirectory() && scratchOwner(dir, platform) === id) return dir;
  }
  if (!create) return;
  if (!vacant) throw new Error('No available short scratch folder for this chat');
  mkdirSync(vacant, { mode: 0o700 });
  writeFileSync(p.join(vacant, CHAT_MARKER), id, { flag: 'wx', mode: 0o600 });
  return vacant;
}

export interface AgentScratch {
  tmp: string;
  shared: string;
  legacy?: string;
}

export function ensureAgentScratch(root: string, legacyRoot: string | null, id: string, index: number, platform: Platform = process.platform): AgentScratch {
  const p = paths(platform);
  const chat = chatFolder(root, id, platform, true);
  if (!chat) throw new Error('Scratch root is not a directory');
  const tmp = p.join(chat, agentSlot(index));
  const shared = p.join(chat, 'shared');
  for (const dir of [tmp, shared]) {
    if (!statEntry(dir)) mkdirSync(dir, { mode: 0o700 });
    if (!isDir(dir)) throw new Error(`Scratch folder is not a directory: ${dir}`);
  }
  const legacy = legacyRoot && isDir(legacyRoot) ? scratchDir(legacyRoot, id, platform) : null;
  return { tmp, shared, ...(legacy && isDir(legacy) ? { legacy } : {}) };
}

export function removeAgentScratch(root: string, id: string, index: number, platform: Platform = process.platform): void {
  const chat = chatFolder(root, id, platform, false);
  if (chat) rmSync(paths(platform).join(chat, agentSlot(index)), { recursive: true, force: true, maxRetries: 3 });
}

export function removeShortScratch(root: string, id: string, platform: Platform = process.platform): void {
  const chat = chatFolder(root, id, platform, false);
  if (chat) rmSync(chat, { recursive: true, force: true, maxRetries: 3 });
}

/** The variables an agent's process gets so its temporary files go to `dir`. */
export function scratchEnv(dir: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env: Record<string, string> = { TMPDIR: dir, CLAUDE_CODE_TMPDIR: dir };
  if (platform === 'win32') Object.assign(env, { TMP: dir, TEMP: dir });
  return env;
}

/** Removes a conversation's scratch folder; nothing happens when there is none. */
export function removeScratch(root: string, conversationId: string, platform: NodeJS.Platform = process.platform): void {
  if (!isDir(root)) return;
  rmSync(scratchDir(root, conversationId, platform), { recursive: true, force: true, maxRetries: 3 });
}

/** How far `newestChange` looks: at most this many entries, this many levels down. */
export const WALK_MAX_ENTRIES = 2000;
export const WALK_MAX_DEPTH = 4;

/**
 * The newest modification time in a folder: the folder itself and what lies in it, walked breadth-first up
 * to WALK_MAX_ENTRIES entries and WALK_MAX_DEPTH levels (symbolic links are not followed), so a huge
 * browser profile cannot stall start-up. A folder whose limit was reached, or that is itself a link, counts
 * as changed `now`: it is kept rather than judged on part of its contents or on what it points to.
 */
export function newestChange(dir: string, now: number, platform: NodeJS.Platform = process.platform): number {
  const p = platform === 'win32' ? win32 : posix;
  // A scratch folder that is itself a link (not one Masthead made) is never judged by what it points to: kept.
  const top = lstatSync(dir);
  if (top.isSymbolicLink()) return now;
  let newest = top.mtimeMs;
  let seen = 0;
  let level: string[] = [dir];
  for (let depth = 0; depth < WALK_MAX_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const d of level) {
      let names: string[];
      try {
        names = readdirSync(d);
      } catch {
        continue;
      }
      for (const n of names) {
        if (++seen > WALK_MAX_ENTRIES) return now;
        try {
          const st = lstatSync(p.join(d, n));
          if (st.mtimeMs > newest) newest = st.mtimeMs;
          if (st.isDirectory()) next.push(p.join(d, n));
        } catch {
          // gone meanwhile
        }
      }
    }
    level = next;
  }
  if (level.length) return now; // deeper than the walk looks: keep it
  return newest;
}

/**
 * At start: removes scratch folders whose conversation is gone (`exists` says no), and those of a
 * conversation neither active (`activeAt`, its last activity) nor changed inside (`newestChange`) for
 * `maxAgeDays`. `busy` ones are always kept. Returns the ids removed. Errors on one folder do not stop the others.
 */
export function sweepScratch(
  root: string,
  opts: { short?: boolean; exists(id: string): boolean; busy?(id: string): boolean; activeAt?(id: string): number | undefined; maxAgeDays?: number; now?: number },
  platform: NodeJS.Platform = process.platform,
): string[] {
  const maxAge = (opts.maxAgeDays ?? SCRATCH_MAX_AGE_DAYS) * 86_400_000;
  const now = opts.now ?? Date.now();
  let names: string[];
  try {
    if (!isDir(root)) return [];
    names = readdirSync(root);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (!SAFE_ID.test(name)) continue;
    try {
      const dir = scratchDir(root, name, platform);
      const id = opts.short ? (CHAT_SLOT.test(name) ? scratchOwner(dir, platform) : undefined) : name;
      // The short root can contain unrelated folders; only manage a directory Masthead marked.
      if (!id) continue;
      if (opts.busy?.(id)) continue;
      const exists = opts.exists(id);
      if (exists) {
        const active = opts.activeAt?.(id);
        if (active !== undefined && now - active <= maxAge) continue;
        if (now - newestChange(dir, now, platform) <= maxAge) continue;
      }
      removeScratch(root, name, platform);
      removed.push(id);
    } catch {
      // leave it for the next start
    }
  }
  return removed;
}
