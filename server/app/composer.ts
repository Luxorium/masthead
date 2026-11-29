/**
 * The server side of the message box's menus: the agent program's commands for the `/` menu (asked of
 * the backend, kept a minute per program and folder) and the `@` file search (./files.ts), plus the
 * check that refuses a message starting with a command the team rules do not pass (core/commands.ts).
 */
import { existsSync } from 'node:fs';
import { COMMAND_LIST_MS, COMMAND_RETRY_MS, type AgentCommand } from '../../shared/composer.js';
import type { Backend, BackendCommand } from '../backends/types.js';
import { COMMAND_LIST_UNAVAILABLE, commandRefusal, leadingSlashName, menuCommands, prefixOf, startsWithCommand } from '../core/commands.js';

/** Never hold a send indefinitely if a backend does not answer discovery. */
const ASK_MS = 10_000;

interface Entry {
  at: number;
  ttl: number;
  list: Promise<BackendCommand[] | null>;
  /** Set once the ask has finished. */
  value?: BackendCommand[] | null;
}

export class ComposerCommands {
  private lists = new Map<string, Entry>();
  /** Only built-ins may be used as a fallback across folders. */
  private latest = new Map<string, BackendCommand[]>();

  constructor(private now: () => number = Date.now, private askMs = ASK_MS) {}

  /** The program's list for `cwd`: a recent one, or a new ask. null when it cannot tell. */
  list(backend: Backend, cwd: string): Promise<BackendCommand[] | null> {
    if (!backend.commands || !prefixOf(backend.id)) return Promise.resolve(null);
    const key = `${backend.id}\0${cwd}`;
    const t = this.now();
    const hit = this.fresh(backend.id, cwd);
    if (hit) return hit.list;
    const entry: Entry = { at: t, ttl: COMMAND_LIST_MS, list: Promise.resolve(null) };
    const ask = backend.commands.bind(backend);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The command list did not arrive in time.')), this.askMs);
      timer.unref?.();
    });
    entry.list = Promise.race([Promise.resolve().then(() => ask(cwd)), deadline]).finally(() => clearTimeout(timer)).then(
      (list) => {
        entry.at = this.now();
        entry.value = list;
        this.latest.set(backend.id, list.filter((command) => command.builtin));
        return list;
      },
      (e: Error) => {
        console.error(`Masthead could not list ${backend.label}'s commands: ${e?.message ?? e}`);
        entry.at = this.now();
        entry.ttl = COMMAND_RETRY_MS;
        entry.value = null;
        return null;
      },
    );
    this.lists.set(key, entry);
    for (const [k, v] of this.lists) if (t - v.at >= Math.max(v.ttl, COMMAND_LIST_MS)) this.lists.delete(k);
    return entry.list;
  }

  /** What the menu offers for an agent on `backend` in `cwd` (Masthead's own commands are the page's). */
  async menu(backend: Backend | undefined, cwd: string): Promise<AgentCommand[] | null> {
    if (!backend?.commands || !prefixOf(backend.id)) return [];
    const list = await this.list(backend, cwd);
    return list ? menuCommands(backend.id, list) : null;
  }

  /** A command-like message waits for discovery in its own folder. Plain messages can go straight through. */
  prepare(backend: Backend | undefined, cwd: string, text: string): Promise<BackendCommand[] | null> | undefined {
    if (!backend?.commands) return;
    const prefix = prefixOf(backend.id);
    if (!prefix || (prefix === '/' ? !leadingSlashName(text) : !/(^|\s)\$[A-Za-z0-9_]/.test(text))) return;
    if (this.fresh(backend.id, cwd)?.value === undefined) return this.list(backend, cwd);
  }

  /** Why `text` may not go to an agent, after discovery has had a chance to finish. */
  refusal(backend: Backend | undefined, cwd: string, text: string): string | null {
    if (!backend) return null;
    const why = this.check(backend.id, cwd, text);
    return why === COMMAND_LIST_UNAVAILABLE && this.isRootPath(backend.id, text) ? null : why;
  }

  /** A root path can look like a slash command. During an outage send it as literal chat text. */
  literalPath(backend: Backend | undefined, cwd: string, text: string): boolean {
    return !!backend && this.isRootPath(backend.id, text) && this.check(backend.id, cwd, text) === COMMAND_LIST_UNAVAILABLE;
  }

  private isRootPath(id: string, text: string): boolean {
    const name = prefixOf(id) === '/' ? leadingSlashName(text) : null;
    return !!name && existsSync('/' + name);
  }

  private check(backendId: string, cwd: string, text: string): string | null {
    return commandRefusal(backendId, text, this.known(backendId, cwd), this.fresh(backendId, cwd)?.value === null);
  }

  /** Whether `text` starts with a command the program on `backendId` runs in `cwd`, from what is known now. */
  isCommand(backendId: string, cwd: string, text: string): boolean {
    return startsWithCommand(backendId, text, this.known(backendId, cwd));
  }

  private fresh(backendId: string, cwd: string): Entry | undefined {
    const entry = this.lists.get(`${backendId}\0${cwd}`);
    return entry && this.now() - entry.at < entry.ttl ? entry : undefined;
  }

  /** This folder's list, else the program's built-ins from the latest successful discovery. */
  private known(backendId: string, cwd: string): BackendCommand[] | null {
    return this.fresh(backendId, cwd)?.value ?? this.latest.get(backendId) ?? null;
  }
}
