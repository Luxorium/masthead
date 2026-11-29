/**
 * The server side of the message box's menus: the agent program's commands for the `/` menu (asked of
 * the backend, kept a minute per program and folder) and the `@` file search (./files.ts), plus the
 * check that refuses a message starting with a command the team rules do not pass (core/commands.ts).
 */
import type { AgentCommand } from '../../shared/composer.js';
import type { Backend, BackendCommand } from '../backends/types.js';
import { commandRefusal, leadingSlashName, menuCommands, prefixOf, startsWithCommand } from '../core/commands.js';

/** A program's list is asked again after this long. */
const LIST_MS = 60_000;
/** After a failed ask, wait this long before asking again. */
const RETRY_MS = 10_000;

interface Entry {
  at: number;
  ttl: number;
  list: Promise<BackendCommand[] | null>;
  /** Set once the ask has finished. */
  value?: BackendCommand[] | null;
}

export class ComposerCommands {
  private lists = new Map<string, Entry>();
  /** The latest list each program gave, for any folder: which names are built in does not depend on the folder. */
  private latest = new Map<string, BackendCommand[]>();

  constructor(private now: () => number = Date.now) {}

  /** The program's list for `cwd`: a recent one, or a new ask. null when it cannot tell. */
  list(backend: Backend, cwd: string): Promise<BackendCommand[] | null> {
    if (!backend.commands || !prefixOf(backend.id)) return Promise.resolve(null);
    const key = `${backend.id}\0${cwd}`;
    const t = this.now();
    const hit = this.lists.get(key);
    if (hit && t - hit.at < hit.ttl) return hit.list;
    const entry: Entry = { at: t, ttl: LIST_MS, list: Promise.resolve(null) };
    entry.list = backend.commands(cwd).then(
      (list) => {
        entry.value = list;
        this.latest.set(backend.id, list);
        return list;
      },
      (e: Error) => {
        console.error(`Masthead could not list ${backend.label}'s commands: ${e?.message ?? e}`);
        entry.ttl = RETRY_MS;
        entry.value = null;
        return null;
      },
    );
    this.lists.set(key, entry);
    for (const [k, v] of this.lists) if (t - v.at >= Math.max(v.ttl, LIST_MS)) this.lists.delete(k);
    return entry.list;
  }

  /** What the menu offers for an agent on `backend` in `cwd` (Masthead's own commands are the page's). */
  async menu(backend: Backend | undefined, cwd: string): Promise<AgentCommand[]> {
    if (!backend) return [];
    const list = await this.list(backend, cwd);
    return list ? menuCommands(backend.id, list) : [];
  }

  /**
   * Why `text` may not go to an agent on `backend` in `cwd`, or null. Decides at once from what is
   * known (this folder's list, else the program's latest, else the built-in names in core/commands.ts)
   * and asks for this folder's list for next time.
   */
  refusal(backend: Backend | undefined, cwd: string, text: string): string | null {
    if (!backend) return null;
    const prefix = prefixOf(backend.id);
    // Only a message that can name a command is checked (and makes the program's list be asked for).
    if (!prefix || (prefix === '/' ? !leadingSlashName(text) : !/(^|\s)\$[A-Za-z0-9_]/.test(text))) return null;
    if (this.lists.get(`${backend.id}\0${cwd}`)?.value === undefined) void this.list(backend, cwd);
    return commandRefusal(backend.id, text, this.known(backend.id, cwd));
  }

  /** Whether `text` starts with a command the program on `backendId` runs in `cwd`, from what is known now. */
  isCommand(backendId: string, cwd: string, text: string): boolean {
    return startsWithCommand(backendId, text, this.known(backendId, cwd));
  }

  /** This folder's list, else the program's latest (its built-in names are the same in every folder). */
  private known(backendId: string, cwd: string): BackendCommand[] | null {
    return this.lists.get(`${backendId}\0${cwd}`)?.value ?? this.latest.get(backendId) ?? null;
  }
}
