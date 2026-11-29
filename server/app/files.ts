/**
 * The `@` file search of the message box: names of files in one folder (the chat's), matched fuzzily
 * against what the person typed. Read-only and bounded: it lists names, never reads a file's contents,
 * never returns a path outside the folder (the query is only matched against the listing, never opened;
 * a symbolic link is offered only when it resolves inside the folder; linked folders are not entered),
 * and stops at MAX_LIST names or LIST_MS. In a git repository git lists the files, so `.gitignore` is
 * honoured; elsewhere a walk skips dependency, build and version-control folders.
 */
import { execFile } from 'node:child_process';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { MAX_FILE_QUERY, MAX_FILE_RESULTS } from '../../shared/composer.js';

/** At most this many names are listed from one folder. */
export const MAX_LIST = 50_000;
/** Listing a folder stops after about this long. */
export const LIST_MS = 2_000;
/** A folder's listing is reused for this long, so each key press does not list it again. */
const CACHE_MS = 15_000;
/** Folders the walk never enters (git repositories list through git instead). */
export const SKIP = new Set([
  'node_modules', '.git', '.hg', '.svn', '.jj', 'bower_components', '.venv', 'venv', '__pycache__', '.mypy_cache', '.pytest_cache',
  '.tox', '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache', '.cache', '.gradle', '.idea', 'target', 'dist', 'build', 'coverage',
]);
const MAX_DEPTH = 16;

export interface Listing {
  /** `/`-separated paths relative to the folder. */
  files: string[];
  /** The folder had more than could be listed. */
  partial: boolean;
}

export interface FileSearchResult {
  files: string[];
  more: boolean;
}

/** git ls-files in `root`, or null when it is not a git work tree or git is missing. Config that runs programs is switched off. */
function gitList(root: string, deadline: number): Promise<Listing | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.quotePath=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      { cwd: root, timeout: Math.max(200, deadline - Date.now()), maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout) => {
        if (err) return resolve(null);
        const all = stdout.split('\0').filter(Boolean);
        // A file deleted but still in the index is listed by --cached; it is dropped only if it is picked (checked later).
        const unique = [...new Set(all)];
        resolve({ files: unique.slice(0, MAX_LIST), partial: unique.length > MAX_LIST });
      },
    );
  });
}

/** A breadth-first walk that does not follow linked folders and skips SKIP. */
async function walk(root: string, deadline: number): Promise<Listing> {
  const files: string[] = [];
  let partial = false;
  const queue: Array<{ dir: string; rel: string; depth: number }> = [{ dir: root, rel: '', depth: 0 }];
  while (queue.length > 0) {
    if (Date.now() > deadline || files.length >= MAX_LIST) {
      partial = true;
      break;
    }
    const { dir, rel, depth } = queue.shift()!;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP.has(e.name)) continue;
        if (depth + 1 < MAX_DEPTH) queue.push({ dir: join(dir, e.name), rel: path, depth: depth + 1 });
        else partial = true;
      } else if (e.isFile() || e.isSymbolicLink()) {
        files.push(path);
        if (files.length >= MAX_LIST) {
          partial = true;
          break;
        }
      }
    }
  }
  return { files, partial };
}

const cache = new Map<string, { at: number; listing: Promise<Listing> }>();

/** Lists `root` (a real path), reusing a recent listing. */
export function listFolder(root: string, now = Date.now()): Promise<Listing> {
  const hit = cache.get(root);
  if (hit && now - hit.at < CACHE_MS) return hit.listing;
  const deadline = now + LIST_MS;
  const listing = gitList(root, deadline).then((g) => g ?? walk(root, deadline));
  cache.set(root, { at: now, listing });
  listing.catch(() => cache.delete(root));
  // Keep the cache small: only recent folders.
  for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
  return listing;
}

/** Forgets cached listings (tests). */
export function clearFileCache(): void {
  cache.clear();
}

/**
 * How well `query` matches `path`: every query character in order (case-insensitive), with more for
 * matches in the file name, at the start of a word and in runs. null when it does not match.
 */
export function fuzzyScore(query: string, path: string): number | null {
  if (!query) return 0;
  const p = path.toLowerCase();
  const q = query.toLowerCase();
  const nameStart = p.lastIndexOf('/') + 1;
  // A query that is a plain piece of the path scores highest, more so in the file name.
  const at = p.lastIndexOf(q);
  if (at >= 0) return 1000 + (at >= nameStart ? 500 : 0) + (at === nameStart ? 200 : 0) - p.length;
  let score = 0;
  let pi = 0;
  let run = 0;
  for (const ch of q) {
    const found = p.indexOf(ch, pi);
    if (found < 0) return null;
    const boundary = found === 0 || '/._- '.includes(p[found - 1]!);
    run = found === pi ? run + 1 : 0;
    score += 10 + run * 5 + (boundary ? 15 : 0) + (found >= nameStart ? 10 : 0);
    pi = found + 1;
  }
  return score - p.length;
}

/** Whether `rel` (inside `root`) is a file or a link to a file inside `root`; never reads the file. */
async function inside(root: string, rel: string): Promise<boolean> {
  const full = join(root, ...rel.split('/'));
  try {
    // A cached or Git-indexed entry may now have a directory link in its path. Check the
    // parent too, even if the final component itself looks like a regular file.
    const parent = dirname(full);
    if (relative(parent, await realpath(parent))) return false;
    const real = await realpath(full);
    const r = relative(root, real);
    if (!r || r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r)) return false;
    return (await lstat(real)).isFile();
  } catch {
    return false;
  }
}

/**
 * Files in `root` matching `query`, best first, at most `limit`. `root` must be the chat's folder; a
 * query that names a parent folder or an absolute path matches nothing.
 */
export async function searchFiles(root: string, query: string, limit = MAX_FILE_RESULTS): Promise<FileSearchResult> {
  const q = query.replace(/\\/g, '/');
  if (q.length > MAX_FILE_QUERY || q.startsWith('/') || /^[a-z]:/i.test(q) || q.split('/').includes('..') || q.includes('\0')) return { files: [], more: false };
  const real = await realpath(root);
  const listing = await listFolder(real);
  const scored: Array<{ path: string; score: number }> = [];
  for (const path of listing.files) {
    const score = q ? fuzzyScore(q, path) : -path.split('/').length * 1000 - path.length;
    if (score !== null) scored.push({ path, score });
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const files: string[] = [];
  // Check only what is offered: a file still exists, and a link points inside the folder.
  let checked = 0;
  for (const s of scored) {
    if (files.length >= limit || checked >= limit * 4) break;
    checked++;
    if (s.path.split('/').includes('..') || isAbsolute(s.path)) continue;
    if (await inside(real, s.path)) files.push(s.path);
  }
  return { files, more: listing.partial || scored.length > checked };
}
