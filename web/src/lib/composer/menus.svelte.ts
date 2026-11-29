// The state behind the message box's menus: which one is open, its rows, the highlighted row, and the
// requests for the agent program's commands and for files (shared/composer.ts). One per message box;
// the parent remounts the box for each chat and agent, so nothing here outlives its target.
import { COMMAND_LIST_MS, COMMAND_RETRY_MS, type AgentCommand, type CommandsReply, type FilesReply } from '../../../../shared/composer.ts';
import { store } from '../store.svelte.ts';
import { T } from '../text.ts';
import { showHidden } from '../visible.ts';
import { filterCommands, splitPath, triggerAt, type Trigger } from './suggest.ts';

export interface MenuItem {
  key: string;
  /** What choosing it puts in the box. */
  insert: string;
  label: string;
  detail: string;
  hint?: string;
}

/** Who the box writes to, and Masthead's own commands for them. */
export interface MenuTarget {
  convId: string | null;
  agentId?: string;
  cwd?: string;
  profile?: string;
  own: AgentCommand[];
}

/** Typing pauses this long before files are searched. */
const FILE_DELAY_MS = 90;
/** A list asked for and not answered by then (a dropped connection) is asked again. */
const ASK_AGAIN_MS = 6_000;

export class ComposerMenus {
  trigger = $state<Trigger | null>(null);
  active = $state(0);
  navigated = false;
  /** The agent program's commands; null until they arrive. */
  program = $state<AgentCommand[] | null>(null);
  private commandFailed = $state(false);
  files = $state<{ key: string; query: string; files: string[]; more: boolean; error?: string } | null>(null);
  /** Esc closed the menu for the word starting here; it opens again for another word. */
  private dismissed = $state<{ kind: Trigger['kind']; start: number } | null>(null);
  private commandsAsked: { key: string; retryAt: number; ref: string } | null = null;
  private fileAsked: { key: string; ref: string; at: number } | null = null;
  private fileKey: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stops: Array<() => void> = [];

  constructor(private target: () => MenuTarget) {
    this.stops.push(store.listen('commands', (m) => this.gotCommands(m as unknown as CommandsReply)));
    this.stops.push(store.listen('files', (m) => this.gotFiles(m as unknown as FilesReply)));
  }

  destroy(): void {
    for (const stop of this.stops) stop();
    this.cancelFiles();
  }

  private keyForFiles(query: string): string {
    const { convId, cwd } = this.target();
    return JSON.stringify([convId, convId ? null : cwd, query]);
  }

  private keyForCommands({ convId, agentId, cwd, profile }: MenuTarget): string {
    return JSON.stringify([convId, agentId, cwd, profile]);
  }

  private cancelFiles(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.fileAsked = null;
    this.fileKey = null;
  }

  items = $derived.by((): MenuItem[] => {
    const t = this.trigger;
    if (!t) return [];
    if (t.kind === 'command') {
      const all = [...this.target().own, ...(this.program ?? [])];
      return filterCommands(all, t.query).map((c) => ({ key: c.insert, insert: c.insert, label: c.insert, detail: c.description, ...(c.hint ? { hint: c.hint } : {}) }));
    }
    const files = this.files?.key === this.keyForFiles(t.query) ? this.files.files : [];
    return files.map((path) => {
      const { name, dir } = splitPath(path);
      // Names come from disk: hidden and direction-changing characters are shown, never acted on.
      return { key: path, insert: `@${path}`, label: showHidden(name), detail: showHidden(dir) };
    });
  });

  open = $derived(
    !!this.trigger &&
      !(this.dismissed && this.dismissed.kind === this.trigger.kind && this.dismissed.start === this.trigger.start) &&
      (this.items.length > 0 || this.trigger.kind === 'file' || this.program === null),
  );

  /** One line under the rows: still looking, nothing found, or more than shown. */
  status = $derived.by((): string => {
    const t = this.trigger;
    if (!t) return '';
    if (t.kind === 'command') {
      if (this.commandFailed) return T.menus.commandsUnavailable;
      return this.program === null ? T.menus.lookingCommands : '';
    }
    if (!this.files || this.files.key !== this.keyForFiles(t.query)) return T.menus.looking;
    if (this.files.error) return T.menus.fileError(showHidden(this.files.error));
    if (this.files.files.length === 0) return T.menus.noFiles;
    return this.files.more ? T.menus.more : '';
  });

  /** After the text or the caret changed. */
  update(text: string, caret: number): void {
    const t = triggerAt(text, caret);
    if (this.dismissed && (!t || t.kind !== this.dismissed.kind || t.start !== this.dismissed.start)) this.dismissed = null;
    if (t?.kind !== this.trigger?.kind || t?.query !== this.trigger?.query) {
      this.active = 0;
      this.navigated = false;
    }
    this.trigger = t;
    if (!t || this.dismissed) { this.cancelFiles(); return; }
    if (t.kind === 'command') { this.cancelFiles(); this.askCommands(); }
    else this.askFiles(t.query);
  }

  close(): void {
    this.trigger = null;
    this.cancelFiles();
  }

  dismiss(): void {
    if (this.trigger) this.dismissed = { kind: this.trigger.kind, start: this.trigger.start };
    this.cancelFiles();
  }

  move(by: number): void {
    this.navigated = true;
    const n = this.items.length;
    if (n) this.active = (this.active + by + n) % n;
  }

  private askCommands(): void {
    const target = this.target();
    const { convId, agentId, cwd, profile } = target;
    const key = this.keyForCommands(target);
    const asked = this.commandsAsked;
    if (asked?.key === key && Date.now() < asked.retryAt) return;
    if (asked && asked.key !== key) this.program = null;
    if (!store.connected) return;
    const ref = crypto.randomUUID();
    this.commandFailed = false;
    this.commandsAsked = { key, retryAt: Date.now() + ASK_AGAIN_MS, ref };
    store.request({ t: 'commands', convId, ...(agentId ? { agentId } : {}), ...(convId ? {} : { cwd, ...(profile ? { profile } : {}) }), ref });
  }

  private gotCommands(m: CommandsReply): void {
    const asked = this.commandsAsked;
    if (!asked || m.ref !== asked.ref || asked.key !== this.keyForCommands(this.target())) return;
    this.commandFailed = m.unavailable === true;
    this.program = this.commandFailed ? null : Array.isArray(m.commands) ? m.commands : [];
    asked.retryAt = Date.now() + (this.commandFailed ? COMMAND_RETRY_MS : COMMAND_LIST_MS);
    if (this.active >= this.items.length) this.active = 0;
  }

  private askFiles(query: string): void {
    const { convId, cwd } = this.target();
    const key = this.keyForFiles(query);
    if (key !== this.fileKey) {
      this.cancelFiles();
      this.fileKey = key;
      this.active = 0;
    }
    if (this.files?.key === key || this.timer) return;
    if (this.fileAsked?.key === key && Date.now() - this.fileAsked.at < ASK_AGAIN_MS) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!store.connected || this.fileKey !== key || this.keyForFiles(query) !== key) return;
      const ref = crypto.randomUUID();
      this.fileAsked = { key, ref, at: Date.now() };
      store.request({ t: 'files', convId, ...(convId ? {} : { cwd }), query, ref });
    }, FILE_DELAY_MS);
  }

  private gotFiles(m: FilesReply): void {
    const t = this.trigger;
    const asked = this.fileAsked;
    if (!t || t.kind !== 'file' || !asked || !m.ref || m.ref !== asked.ref || m.query !== t.query || asked.key !== this.keyForFiles(t.query)) return;
    this.fileAsked = null;
    this.files = { key: asked.key, query: m.query, files: Array.isArray(m.files) ? m.files : [], more: !!m.more, ...(m.error ? { error: m.error } : {}) };
    if (this.active >= this.files.files.length) this.active = 0;
  }
}
