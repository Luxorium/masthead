import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Backend, PermissionAnswer, PermissionAsk, ProcessScope } from '../backends/types.js';
import { makeSpawnAppServer } from '../backends/codex/cli.js';
import { realTreeDeps } from '../backends/proctree.js';
import { AgentScopes, agentKey, createAgentScopes } from '../service/scopes.js';
import { fakeBackendSelected } from '../backends/fake/index.js';
import { BackendRegistry } from '../backends/registry.js';
import {
  VERSION,
  type AppState,
  type ClientMsg,
  type Draft,
  type FolderCheckProgram,
  type ImageAttachment,
  type Item,
  type PermissionRequest,
  type RateLimitNotice,
  type ServerMsg,
  type Settings,
} from '../../shared/protocol.js';
import type { Agent } from '../runtime/agent.js';
import { DATA_DIR, HOME, SETTINGS_FILE } from '../paths.js';
import { ensureAgentScratch, removeAgentScratch, removeScratch, removeShortScratch, scratchRoots, sweepScratch, type AgentScratch } from '../service/scratch.js';
import { findClaude, type ClaudeInfo } from '../backends/claude/env.js';
import { chatsUsing, deleteProfile, freshProfileIds, loadSettings, resetProfile, sanitizeSettings, settingsProblem, saveSettings, tierLimit, withBuiltInProfiles, type ServerSettings } from '../settings/settings.js';
import { ASK_TOOL, CLAUDE_PROFILE, findTier, noticeProgram, type OpenAsk } from '../../shared/protocol.js';
import { Conversation, type ConversationHost } from '../core/conversation.js';
import { Scheduler } from '../core/scheduler.js';
import { answerFor } from '../core/approvals.js';
import type { BlobRef } from '../storage/blobs.js';
import { Store } from '../storage/store.js';
import { writeFileAtomic } from '../storage/atomic.js';
import type { RemoteAccess } from '../remote/access.js';
import { ClientError, Hub, type Client } from './clients.js';
import { ComposerCommands } from './composer.js';
import { searchFiles } from './files.js';
import type { CommandsReply, FilesReply } from '../../shared/composer.js';
import { searchChats, type SearchSource } from './search.js';
import { canReviewFolder } from '../remote/authorise.js';
import { FolderChecks, folderProgram, grandfatherFolders } from './folder-checks.js';
import type { BackendStatusV2, QueuedAgentV2, SlotTierV2 } from '../../shared/protocol-v2.js';

/** A browser tab connected to the server. */
export type { Client } from './clients.js';

/** One usage window of one program: two programs may both have, say, a five-hour window. */
export function usageKey(n: RateLimitNotice): string {
  return `${n.backend ?? ''}|${n.type ?? ''}`;
}

/**
 * The usage notices saved by an earlier run (`{ version: 1, notices }`), without those whose window has
 * already reset (their figures no longer hold). A missing or unreadable file is no notices. A notice
 * saved before 0.3.0 does not say its program: Codex's window ids are `<limit>:<span>`, Claude Code's
 * are plain names.
 */
export function loadUsage(file: string, now = Date.now()): RateLimitNotice[] {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; notices?: unknown };
    if (raw.version !== 1 || !Array.isArray(raw.notices)) return [];
    return raw.notices
      .filter(
        (n): n is RateLimitNotice =>
          !!n && typeof n === 'object' && ['allowed', 'allowed_warning', 'rejected'].includes((n as RateLimitNotice).status) && typeof (n as RateLimitNotice).resetsAt === 'number' && (n as RateLimitNotice).resetsAt! * 1000 > now,
      )
      .map((n) => ({ ...n, backend: noticeProgram(n) }));
  } catch {
    return [];
  }
}

/** Scratch folders are swept this long after start, so the sweep never delays it. */
const SWEEP_DELAY_MS = 10_000;

interface PendingPermission {
  request: PermissionRequest;
  /** The backend's kind of ask, for the permission mode's auto-allow (autoAllowPending). */
  askKind: PermissionAsk['kind'];
  resolve(answer: PermissionAnswer): void;
  /** The lead's ask_person question: saved with its conversation, so a stop or shutdown leaves it open. */
  ask?: true;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGES = 8;
/** The same limits as the page's composer (web/src/lib/Composer.svelte), in decoded bytes. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 30 * 1024 * 1024;
const MAX_TEXT = 400_000;
const SAVE_DELAY_MS = 400;
/** The page's queue (`slots`) is sent at most this often. */
const SLOTS_MS = 250;

/**
 * The whole application behind the web page: settings, conversations, the slot scheduler and the
 * open approval requests. Browser tabs are views onto this state; closing a tab stops nothing.
 */
export class App implements ConversationHost {
  readonly scheduler: Scheduler;
  private currentSettings: ServerSettings;
  private folderSends = new Map<Client, AbortController>();
  private folderChecks = new FolderChecks({
    accepted: () => this.currentSettings.folderChecks ?? {},
    save: (folderChecks) => {
      if (settingsProblem(this.settingsFile)) throw new ClientError('refused', 'Masthead cannot save this folder decision while its settings file is read-only.');
      const next = { ...this.currentSettings, folderChecks };
      try {
        saveSettings(next, this.settingsFile);
      } catch {
        throw new ClientError('refused', 'Masthead could not save this folder decision. The agents were not started.');
      }
      this.currentSettings = next;
    },
    mode: () => this.currentSettings.permissionMode,
    projectConfig: (cwd) => this.registry.get('codex')?.projectConfig?.(cwd),
    show: (check, owner) => this.sendFolderReview({ t: 'folder_check', check }, owner),
    close: (check, trusted, owner) => this.sendFolderReview({ t: 'folder_check_resolved', id: check.id, trusted }, owner),
  });
  private settingsFile: string;
  private claude: ClaudeInfo;
  private store: Store;
  private conversations = new Map<string, Conversation>();
  // At most one search runs app-wide. Each client retains only its newest waiting request.
  private searchPending = new Map<Client, { query: string; ref?: string; version: number }>();
  private searchVersions = new WeakMap<Client, number>();
  private searching = false;
  private pending = new Map<string, PendingPermission>();
  private dirty = new Map<string, NodeJS.Timeout>();
  private busy = new Map<string, boolean>();
  /** The latest usage-limit notice of each kind, so a tab that connects later sees it too. */
  private usage = new Map<string, RateLimitNotice>();
  private readonly usageFile: string | null;
  /** Disk writes that are failing; each is logged once until it works again. */
  private failing = new Set<string>();
  /** The agent backends (Claude Code, Codex; only the fake when the environment selects it). */
  readonly registry: BackendRegistry;
  /** The agent programs' commands for the message box's `/` menu, and the check on sent ones. */
  readonly commands = new ComposerCommands();
  /** Keep writes to one chat in order while a command's program is being checked. */
  private pendingSends = new Map<string | Client, Promise<void>>();
  private shuttingDown = false;

  /**
   * `settingsFile` is where changes to the settings are written. Tests pass their own file so they
   * never touch the person's real settings.
   */
  constructor(opts: { store?: Store; claude?: ClaudeInfo; settings?: Settings; settingsFile?: string; registry?: BackendRegistry; remote?: RemoteAccess; awake?: { set(working: boolean): void; stop(): void }; restartReason?: string | null; scratchRoot?: string | null; legacyScratchRoot?: string | null; usageFile?: string | null; scopes?: AgentScopes | null } = {}) {
    this.lastRestart = opts.restartReason ?? null;
    // The latest usage notice of each kind, kept across restarts so a new tab has them at once.
    this.usageFile = opts.usageFile !== undefined ? opts.usageFile : opts.store ? null : join(DATA_DIR, 'usage.json');
    if (this.usageFile) for (const n of loadUsage(this.usageFile)) this.usage.set(usageKey(n), n);
    // Agents' temporary folders: the real one for a real start; tests pass their own, or none.
    const roots = scratchRoots(process.platform, process.env, HOME, DATA_DIR);
    this.scratch = opts.scratchRoot !== undefined ? opts.scratchRoot : opts.store ? null : roots.root;
    this.legacyScratch = opts.legacyScratchRoot !== undefined ? opts.legacyScratchRoot : opts.scratchRoot !== undefined || opts.store ? null : roots.legacy;
    this.remote = opts.remote ?? null;
    this.awake = opts.awake ?? null;
    // Local tabs see remote access change as it happens (requests, devices, the switch).
    this.remote?.onChange(() => this.hub.publishLocal({ t: 'remote', remote: this.remote!.state() }));
    this.settingsFile = opts.settingsFile ?? SETTINGS_FILE;
    this.currentSettings = opts.settings ?? loadSettings(this.settingsFile);
    // The scripted fake backend is for the browser test and CI only: the registry needs both
    // variables for it, and the page can never choose it.
    const fakeOnly = fakeBackendSelected(process.env);
    this.claude = fakeOnly ? { path: null, version: 'fake backend (tests only)' } : (opts.claude ?? (opts.registry ? { path: null, version: null } : findClaude()));
    // Agents' programs in groups of their own: only for a real start as a Linux user service (scopes.ts); tests pass their own.
    const settings = () => this.currentSettings;
    this.scopes = opts.scopes !== undefined ? opts.scopes : opts.store ? null : createAgentScopes({ platform: process.platform, env: process.env, dataDir: DATA_DIR, settings });
    // Codex's one app-server in its own scope when there are scopes (why it ended comes from the registry's default).
    const codex = this.scopes ? { codex: { spawnAppServer: makeSpawnAppServer(realTreeDeps, () => this.scopes?.forShared('codex')) } } : {};
    this.registry = opts.registry ?? new BackendRegistry({ claude: this.claude, ...(opts.claude ? {} : { findClaude }), ...codex });
    // Detect every backend in the background; a usable Codex adds its generated team profile. Only
    // for a real start (no Claude Code or registry handed in): tests decide themselves when to detect.
    if (!opts.claude && !opts.registry) void this.registry.detectAll().then(() => this.backendsDetected(), () => {});
    this.store = opts.store ?? new Store();
    // Limits come from whichever profile the tier belongs to.
    this.scheduler = new Scheduler((tier) => tierLimit(this.currentSettings, tier));
    this.scheduler.onChange(() => this.slotsChanged());
    const saved = this.store.loadAll();
    // Programs left from before this start: kept for agents that still exist (keepAgentProcesses), else stopped.
    if (this.scopes) {
      const keepable = new Set(saved.flatMap((c) => c.agents.filter((a) => a.info.archived === undefined).map((a) => agentKey(c.meta.id, a.info.id))));
      this.safely('agent scopes', () => void this.scopes!.settleLeftovers((key) => keepable.has(key)));
    }
    for (const stored of saved) {
      const conv = Conversation.restore(this, stored);
      this.conversations.set(conv.meta.id, conv);
      // A question the lead asked before the restart is still waiting: its card comes back.
      const ask = conv.openQuestion();
      if (ask) this.askOpened(conv, ask);
      // Images no transcript refers to any more (a conversation saved by an older run, a failed send).
      this.safely('images', () => void this.store.collectBlobs(conv.meta.id));
    }
    if (this.currentSettings.folderChecks === undefined && !settingsProblem(this.settingsFile)) {
      const targets = [...this.conversations.values()].flatMap((conv) => {
        const programs = new Set([
          ...conv.infos().map((agent) => agent.backend),
          ...conv.meta.team?.map((tier) => tier.backend) ?? [],
        ]);
        return [...programs].filter((id): id is FolderCheckProgram => !!id && !!folderProgram(id)).map((program) => ({ cwd: conv.cwd, program }));
      });
      const folderChecks = grandfatherFolders(targets);
      // Persist the upgrade baseline before a restored chat's queued resume can start.
      if (saved.length) {
        this.safely('settings', () => {
          const next = { ...this.currentSettings, folderChecks };
          saveSettings(next, this.settingsFile);
          this.currentSettings = next;
        });
      } else {
        this.currentSettings = { ...this.currentSettings, folderChecks };
      }
    }
    // Old scratch folders go shortly after start, off the start-up path; a failure is only logged.
    if (this.scratch) {
      const t = setTimeout(() => this.sweepScratch(), SWEEP_DELAY_MS);
      t.unref?.();
    }
  }

  /** The root of the conversations' scratch folders, or null for none. */
  private readonly scratch: string | null;
  private readonly legacyScratch: string | null;

  /** Agents' process groups (Linux, as a systemd user service), or null: agents run as before. */
  private readonly scopes: AgentScopes | null;

  processScope(convId: string, agentId: string, name: string): ProcessScope | undefined {
    return this.scopes?.forAgent(convId, agentId, name);
  }
  agentProcessesEnded(convId: string, agentId: string): void {
    this.scopes?.agentEnded(convId, agentId);
  }
  conversationStopped(convId: string): void {
    this.scopes?.conversationStopped(convId);
  }
  restartLine(convId: string, agentId: string, cutOff: boolean): string | null {
    return this.scopes?.restartLine(convId, agentId, cutOff) ?? null;
  }

  /**
   * Removes scratch folders of deleted conversations, and of those that were neither active nor
   * changed inside for a week (never a busy one).
   */
  sweepScratch(now?: number): string[] {
    const removed = new Set<string>();
    const opts = { exists: (id: string) => this.conversations.has(id), busy: (id: string) => this.conversations.get(id)?.busy() ?? false, activeAt: (id: string) => this.conversations.get(id)?.meta.updatedAt, now };
    for (const [root, short] of [[this.scratch, true], [this.legacyScratch, false]] as const) {
      if (!root) continue;
      this.safely('scratch folders', () => {
        for (const id of sweepScratch(root, { ...opts, short })) removed.add(id);
      });
    }
    return [...removed];
  }

  scratchDir(convId: string, agentIndex: number): AgentScratch | undefined {
    if (!this.scratch) return undefined;
    try {
      return ensureAgentScratch(this.scratch, this.legacyScratch, convId, agentIndex);
    } catch (e) {
      console.error(`Masthead could not make a scratch folder: ${(e as Error).message}`);
      return undefined;
    }
  }

  agentArchived(convId: string, agentIndex: number): void {
    if (this.scratch) this.safely('agent scratch folder', () => removeAgentScratch(this.scratch!, convId, agentIndex));
  }

  // ---- ConversationHost ----

  /** Backend `backendId` (an agent's own program), else the one tier `tier` names, if it can be used now. */
  backend(tier: string, backendId?: string): Backend | undefined {
    return this.registry.get(backendId ?? findTier(this.currentSettings, tier)?.backend ?? 'claude-code');
  }

  /** Whether `text` starts with a command program `backendId` runs in `cwd` (ConversationHost; app/composer.ts). */
  isCommand(backendId: string, cwd: string, text: string): boolean {
    // The backend that runs it (the registry may stand one in for another, e.g. the test program).
    const backend = this.registry.get(backendId);
    return !!backend && this.commands.isCommand(backend.id, cwd, text);
  }

  /** Why program `backendId` cannot be used now (missing, too old, signed out); undefined when it can. */
  backendProblem(backendId: string): string | undefined {
    return this.registry.get(backendId) ? undefined : this.registry.unavailableReason(backendId);
  }

  backendLabel(backendId: string): string {
    return this.registry.label(backendId);
  }

  /** After detection: add generated team profiles (the Codex team when Codex is usable). */
  backendsDetected(): void {
    // A Claude Code installed (or signed in) since start-up counts from now on.
    const claude = this.registry.claudeInfo();
    if (claude && !this.registry.fake) this.claude = claude;
    const next = withBuiltInProfiles(this.currentSettings, this.registry.generatedProfiles());
    if (next !== this.currentSettings) this.updateSettings(next);
  }

  settings(): Settings {
    const { folderChecks: _, ...publicSettings } = this.currentSettings;
    return publicSettings;
  }

  beforeLaunch(conv: Conversation, backend: string, signal: AbortSignal): { cwd: string; answer?: Promise<boolean> } {
    const program = folderProgram(backend);
    return program ? this.folderChecks.check(conv.cwd, program, { convId: conv.meta.id, signal }) : { cwd: conv.cwd };
  }

  private sendFolderReview(msg: ServerMsg, owner?: Client): void {
    if (owner) owner.send(msg);
    else for (const client of this.hub.clients()) if (this.canReviewFolder(client)) client.send(msg);
  }

  private canReviewFolder(client: Client): boolean {
    return canReviewFolder(client.role) && this.hub.supports(client, 'folder-check');
  }

  claudePath(): string | null {
    return this.claude.path;
  }

  agentChanged(conv: Conversation, agent: Agent): void {
    this.broadcast({ t: 'agent', agent: agent.info });
    this.scheduleSave(conv);
    const busy = conv.busy();
    if (this.busy.get(conv.meta.id) !== busy) {
      this.busy.set(conv.meta.id, busy);
      this.keepAwake();
      this.broadcast({ t: 'conversations', conversations: this.metas() });
    }
  }

  /** The newest `n` items of an agent's stored transcript. */
  lastItems(convId: string, agentId: string, n: number): Item[] {
    return this.store.readItems(convId, agentId, { limit: n }).items;
  }

  /** Stored transcript of an agent (the read_archive tool). */
  readItems(convId: string, agentId: string): Item[] {
    return this.store.loadItems(convId, agentId);
  }

  /** Why the server was last restarted, when it is known (see service/laststop.ts); restored chats say so. */
  private lastRestart: string | null;
  restartReason(): string | null {
    return this.lastRestart;
  }

  /** The team-compaction flow changed: every tab hears the state, and which agents are archived. */
  compactChanged(conv: Conversation): void {
    if (this.conversations.get(conv.meta.id) !== conv) return;
    this.broadcast({ t: 'compact', convId: conv.meta.id, compact: conv.meta.compact ?? null, history: conv.meta.compactHistory ?? [] } as unknown as ServerMsg);
    this.broadcast({ t: 'archived', convId: conv.meta.id, agents: conv.infos().filter((a) => a.archived !== undefined) } as unknown as ServerMsg);
  }

  itemChanged(conv: Conversation, agent: Agent, item: Item): void {
    // A deleted conversation's processes may still be winding down; nothing of theirs is kept.
    if (this.conversations.get(conv.meta.id) !== conv) return;
    this.safely('transcript', () => this.store.appendItem(conv.meta.id, agent.id, item));
    this.broadcast({ t: 'item', convId: conv.meta.id, agentId: agent.id, item });
  }

  draftChanged(conv: Conversation, agent: Agent, draft: Draft | null): void {
    this.broadcast({ t: 'draft', convId: conv.meta.id, agentId: agent.id, draft });
  }

  metaChanged(conv: Conversation): void {
    this.scheduleSave(conv);
    this.broadcast({ t: 'conversations', conversations: this.metas() });
  }

  rateLimit(notice: RateLimitNotice): void {
    this.usage.set(usageKey(notice), notice);
    const file = this.usageFile;
    if (file) this.safely('usage notices', () => writeFileAtomic(file, JSON.stringify({ version: 1, notices: [...this.usage.values()] })));
    this.broadcast({ t: 'rate_limit', notice });
  }

  askPermission(conv: Conversation, agent: Agent, ask: PermissionAsk): Promise<PermissionAnswer> {
    const isQuestion = ask.kind === 'question';
    const request: PermissionRequest = {
      id: randomUUID(),
      convId: conv.meta.id,
      agentId: agent.id,
      agentName: agent.name,
      kind: isQuestion ? 'question' : 'permission',
      toolName: ask.toolName,
      title: ask.title,
      description: ask.description,
      input: ask.input,
      canAlways: !isQuestion && ask.canAlways,
      questions: isQuestion ? ask.questions : undefined,
      ts: Date.now(),
      ...(!isQuestion && ask.standing?.length ? { standing: ask.standing } : {}),
    };
    return new Promise<PermissionAnswer>((resolvePermission) => {
      const settle = (answer: PermissionAnswer) => {
        if (!this.pending.delete(request.id)) return;
        ask.signal.removeEventListener('abort', onAbort);
        this.broadcast({ t: 'permission_resolved', requestId: request.id });
        resolvePermission(answer);
      };
      const onAbort = () => settle({ decision: 'deny', message: 'The request was cancelled.' });
      this.pending.set(request.id, { request, askKind: ask.kind, resolve: settle });
      ask.signal.addEventListener('abort', onAbort, { once: true });
      this.broadcast({ t: 'permission_request', request });
    });
  }

  cancelPermissions(agentId: string): void {
    for (const p of [...this.pending.values()]) {
      if (p.request.agentId === agentId && !p.ask) p.resolve({ decision: 'deny', message: 'The agent was stopped.' });
    }
  }

  /**
   * The lead's ask_person question as a question card. It holds no backend promise: the answer goes to
   * the conversation, which sends it to the lead as the person's message; Skip ('deny') closes it.
   */
  askOpened(conv: Conversation, ask: OpenAsk): void {
    const lead = conv.agents.get(ask.agentId);
    const request: PermissionRequest = {
      id: ask.id,
      convId: conv.meta.id,
      agentId: ask.agentId,
      agentName: lead?.name ?? 'alpha',
      kind: 'question',
      toolName: ASK_TOOL,
      input: { questions: ask.questions },
      canAlways: false,
      questions: ask.questions,
      ts: ask.ts,
    };
    const resolve = (answer: PermissionAnswer) => {
      if (!this.pending.delete(request.id)) return;
      this.broadcast({ t: 'permission_resolved', requestId: request.id });
      if (answer.decision === 'deny') conv.dismissAsk(request.id);
      else conv.answerAsk(request.id, answer.answers ?? {});
    };
    this.pending.set(request.id, { request, askKind: 'question', resolve, ask: true });
    this.broadcast({ t: 'permission_request', request });
  }

  askClosed(_conv: Conversation, id: string): void {
    if (this.pending.delete(id)) this.broadcast({ t: 'permission_resolved', requestId: id });
  }

  // ---- persistence ----

  /** Runs a disk write. A failure (a full disk, say) is logged once and never stops the server. */
  private safely(what: string, write: () => void): void {
    try {
      write();
      this.failing.delete(what);
    } catch (e) {
      if (this.failing.has(what)) return;
      this.failing.add(what);
      console.error(`Masthead could not save the ${what}: ${(e as Error).message}`);
    }
  }

  /** How many conversations have agents working. */
  /** Agent programs open now, and how many of them wait without a working place (parked), for the doctor. */
  agentPrograms(): { open: number; parked: number } {
    let open = 0;
    let parked = 0;
    for (const c of this.conversations.values()) {
      for (const a of c.agents.values()) {
        if (a.hasProcess) open++;
        if (a.parked) parked++;
      }
    }
    return { open, parked };
  }

  workingCount(): number {
    let n = 0;
    for (const c of this.conversations.values()) if (c.busy()) n++;
    return n;
  }

  private scheduleSave(conv: Conversation): void {
    const id = conv.meta.id;
    if (this.dirty.has(id)) return;
    this.dirty.set(
      id,
      setTimeout(() => {
        this.dirty.delete(id);
        if (this.conversations.has(id)) this.safely('conversation', () => this.store.saveConversation(conv.toStored()));
      }, SAVE_DELAY_MS),
    );
  }

  /** Saves a conversation now instead of after SAVE_DELAY_MS (a once-only mark must survive a crash loop). */
  saveNow(conv: Conversation): void {
    const id = conv.meta.id;
    const timer = this.dirty.get(id);
    if (timer) clearTimeout(timer);
    this.dirty.delete(id);
    if (this.conversations.has(id)) this.safely('conversation', () => this.store.saveConversation(conv.toStored()));
  }

  private flush(): void {
    for (const [id, timer] of this.dirty) {
      clearTimeout(timer);
      const conv = this.conversations.get(id);
      if (conv) this.safely('conversation', () => this.store.saveConversation(conv.toStored()));
    }
    this.dirty.clear();
  }

  /** Stops every agent and writes everything to disk. */
  /** Keeps the computer from sleeping while any agent works (setting `keepAwake`, on unless false). */
  private awake: { set(working: boolean): void; stop(): void } | null;
  private keepAwake(): void {
    this.awake?.set((this.currentSettings as { keepAwake?: boolean }).keepAwake !== false && this.workingCount() > 0);
  }

  shutdown(): void {
    this.shuttingDown = true;
    for (const wait of this.folderSends.values()) wait.abort();
    this.awake?.stop();
    this.scheduler.onChange(null);
    if (this.slotsTimer) clearTimeout(this.slotsTimer);
    this.slotsTimer = null;
    // First, so stopping each agent below does not stop the programs keepAgentProcesses keeps.
    this.scopes?.shutdown();
    // The lead's questions stay open: they are saved with their conversations and shown again at start.
    for (const p of [...this.pending.values()]) if (!p.ask) p.resolve({ decision: 'deny', message: 'Masthead is shutting down.' });
    for (const conv of this.conversations.values()) conv.shutdown();
    this.flush();
    void this.registry.dispose();
  }

  // ---- browser tabs ----

  private metas() {
    return [...this.conversations.values()].map((c) => {
      // The snapshot and compact messages carry the history for the open conversation.
      const { compactHistory: _history, ...meta } = c.meta;
      return { ...meta, busy: c.busy() };
    }).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** The image store, for the transport's /blob routes. */
  get blobs() {
    return this.store.blobs;
  }

  hasConversation(convId: string): boolean {
    return this.conversations.has(convId);
  }

  /** Stores an image for a conversation (tool results, first-message attachments). Never throws. */
  storeImage(convId: string, data: string, mediaType: string): { ref: BlobRef } | { error: string } {
    try {
      return { ref: this.store.blobs.put(convId, Buffer.from(data, 'base64'), mediaType) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  /** Plain-language notes about saved files this run leaves alone. */
  private problems(): Array<{ what: 'settings' | 'devices'; message: string }> {
    const out: Array<{ what: 'settings' | 'devices'; message: string }> = [];
    const s = settingsProblem(this.settingsFile);
    if (s) out.push({ what: 'settings', message: s });
    if (this.remote?.registry.newerFile) out.push({ what: 'devices', message: 'The list of allowed devices was saved by a newer version of Masthead. Remote access stays off here so that list is not changed.' });
    return out;
  }

  /** Remote access over Tailscale, when this server offers it. */
  private remote: RemoteAccess | null;

  private state(client?: Client): AppState {
    // Remote access is managed from the local browser only; a remote device never sees the list.
    const remote = this.remote && client && !client.role ? { remote: this.remote.state() } : {};
    // Version 2 pages read `backends`; version 1 pages ignore it.
    // The type check keeps the page's copy (BackendStatusV2) in step with the registry's.
    const backends = client && this.hub.isV2(client) ? { backends: this.registry.status() satisfies BackendStatusV2[] } : {};
    // Files this Masthead will not write over (written by a newer version, or unreadable), said plainly.
    const problems = client && this.hub.isV2(client) ? this.problems() : [];
    return { ...remote, ...backends, ...(problems.length ? { problems } : {}), ...(client?.blobToken ? { blobToken: client.blobToken } : {}), version: VERSION, settings: this.settings(), ...(client && this.canReviewFolder(client) ? { folderChecks: this.folderChecks.visible(client) } : {}), conversations: this.metas(), claude: this.claude, home: HOME, pending: [...this.pending.values()].map((p) => p.request), usage: [...this.usage.values()], ...(this.scopes ? { agentGroups: true } : {}) };
  }

  /** Every tab, in the protocol version it speaks; see clients.ts. */
  private hub: Hub = new Hub({
    snapshot: (convId) => {
      const conv = this.conversations.get(convId);
      if (!conv) return null;
      const lastItemIds: Record<string, string> = {};
      for (const a of conv.infos()) {
        const last = this.store.readItems(convId, a.id, { limit: 1 }).items[0];
        if (last) lastItemIds[a.id] = last.id;
      }
      return { conv: conv.meta, agents: conv.infos(), pending: [...this.pending.values()].filter((p) => p.request.convId === convId).map((p) => p.request), lastItemIds };
    },
    fullItem: (convId, agentId, itemId) => {
      if (!this.conversations.get(convId)?.agents.has(agentId)) return null;
      return this.store.loadItems(convId, agentId).find((i) => i.id === itemId) ?? null;
    },
    state: (client) => this.state(client),
    greeted: (client) => client.send(this.slotsMessage()),
  });

  /** Working places and the queue changed: every version 2 tab hears of it, at most every SLOTS_MS. */
  private slotsTimer: NodeJS.Timeout | null = null;
  private lastSlots = '';
  private slotsChanged(): void {
    if (this.slotsTimer) return;
    this.slotsTimer = setTimeout(() => {
      this.slotsTimer = null;
      const msg = this.slotsMessage();
      const snapshot = JSON.stringify(msg);
      if (snapshot === this.lastSlots) return;
      this.lastSlots = snapshot;
      this.hub.publishV2(msg);
    }, SLOTS_MS);
    this.slotsTimer.unref?.();
  }

  /** The scheduler's places across every chat, with each queued agent's chat (protocol-v2 `slots`). */
  private slotsMessage(): { t: 'slots'; tiers: SlotTierV2[]; queue: QueuedAgentV2[] } {
    const snap = this.scheduler.snapshot();
    const convOf = new Map<string, string>();
    for (const c of this.conversations.values()) for (const id of c.agents.keys()) convOf.set(id, c.meta.id);
    const queue: QueuedAgentV2[] = [];
    for (const w of snap.queue) {
      const convId = convOf.get(w.id);
      if (convId) queue.push({ convId, agentId: w.id, tier: w.tier, since: w.since, ...(w.resume ? { resume: true } : {}) });
    }
    return { t: 'slots', tiers: snap.tiers, queue };
  }

  private broadcast(msg: ServerMsg): void {
    this.hub.publish(msg);
  }

  connect(client: Client): void {
    this.hub.add(client);
    // A version 2 page says hello and gets its own `state`; this one is what a 0.1.x page expects.
    // A remote device gets nothing until its version 2 hello.
    if (this.hub.greets(client)) client.send({ t: 'state', state: this.state(client) });
  }

  disconnect(client: Client): void {
    this.searchPending.delete(client);
    this.searchVersions.set(client, (this.searchVersions.get(client) ?? 0) + 1);
    const wait = this.folderSends.get(client);
    this.hub.remove(client);
    wait?.abort();
  }

  /** Handles one message from a browser tab. Anything malformed is answered with an error, never thrown. */
  handle(client: Client, raw: unknown): void {
    const fail = (error: unknown) => {
      const ref = (raw as { ref?: unknown } | null)?.ref;
      this.hub.error(client, error, typeof ref === 'string' ? ref.slice(0, 80) : undefined);
    };
    try {
      const msg = raw as Record<string, unknown> | null;
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') throw new Error('Malformed message.');
      // The one gate for what a tab may send (a remote device's role).
      this.hub.admit(client, msg as { t: string; convId?: unknown });
      if (this.hub.intercept(client, msg)) return;
      // A remote device is answered only through protocol 2 (the gate already refused anything else
      // before its hello; a plain v1 hello afterwards gets the v2 state, never the v1 one).
      if (msg.t === 'hello' && client.role && !this.hub.isV2(client)) throw new ClientError('protocol', 'Say hello with protocol 2.');
      if (msg.t === 'hello' && this.hub.isV2(client)) {
        client.send(this.hub.stateV2(client));
        return;
      }
      if (this.remoteMessage(client, msg)) return;
      if (this.composerMessage(client, msg)) return;
      if (msg.t !== 'send') {
        void this.dispatch(client, raw as ClientMsg)?.catch(fail);
        return;
      }
      const key = typeof msg.convId === 'string' ? msg.convId : client;
      const send = () => {
        if (this.shuttingDown) return;
        this.hub.admit(client, msg as { t: string; convId?: unknown });
        return this.dispatch(client, raw as ClientMsg);
      };
      const previous = this.pendingSends.get(key);
      const result = previous ? previous.then(send) : this.dispatch(client, raw as ClientMsg);
      if (result) {
        const pending = result.catch(fail).finally(() => {
          if (this.pendingSends.get(key) === pending) this.pendingSends.delete(key);
        });
        this.pendingSends.set(key, pending);
      }
    } catch (e) {
      fail(e);
    }
  }

  /**
   * The message box's menus (shared/composer.ts): the agent program's commands and the `@` file search,
   * each answered to the asking tab only. The role gate already let only devices that may send through.
   */
  private composerMessage(client: Client, msg: Record<string, unknown>): boolean {
    if (msg.t !== 'commands' && msg.t !== 'files') return false;
    const ref = typeof msg.ref === 'string' ? msg.ref.slice(0, 80) : undefined;
    const convId = typeof msg.convId === 'string' ? msg.convId : null;
    const conv = convId ? this.conv(convId) : null;
    const folder = () => conv?.meta.cwd ?? this.checkDir(typeof msg.cwd === 'string' && msg.cwd ? msg.cwd : this.currentSettings.defaultCwd);
    if (msg.t === 'files') {
      const query = typeof msg.query === 'string' ? msg.query : '';
      const answer = (r: { files: string[]; more?: boolean; error?: string }) => client.send({ t: 'files', convId, query, ...r, ref } satisfies FilesReply);
      void Promise.resolve()
        .then(() => searchFiles(folder(), query))
        .then((r) => answer({ files: r.files, ...(r.more ? { more: true } : {}) }), (e: Error) => answer({ files: [], error: e?.message ?? String(e) }));
      return true;
    }
    let backend: Backend | undefined;
    let agentId: string | null = null;
    if (conv) {
      // The program of the agent the message goes to (in a mixed team it may differ from the lead's).
      const agent = typeof msg.agentId === 'string' ? conv.agents.get(msg.agentId) : conv.lead;
      if (!agent) throw new ClientError('not_found', 'That agent no longer exists.');
      agentId = agent.id;
      backend = conv.backend(agent);
    } else {
      const profiles = this.currentSettings.profiles;
      const p = profiles.find((x) => x.id === msg.profile) ?? profiles.find((x) => x.id === this.currentSettings.defaultProfile) ?? profiles[0];
      backend = this.registry.get(p?.tiers[0]?.backend ?? 'claude-code');
    }
    const cwd = this.commandFolder(backend, folder());
    const result = cwd ? this.commands.menu(backend, cwd) : Promise.resolve(null);
    void result.then((commands) => client.send({ t: 'commands', convId, agentId, commands: commands ?? [], ...(commands === null ? { unavailable: true } : {}), ref } satisfies CommandsReply));
    return true;
  }

  /** Folder command discovery can start a program before the first user turn. */
  private commandFolder(backend: Backend | undefined, cwd: string): string | undefined {
    const program = backend && folderProgram(backend.id);
    return program ? this.folderChecks.reviewedFolder(cwd, program) : cwd;
  }

  /** Wait for discovery when needed; refuse a gated command with one line before sending anything. */
  private checkCommand(backend: Backend | undefined, cwd: string, text: string): Promise<unknown> | undefined {
    if (/^\/compact(?:\s|$)/.test(text.trimStart())) {
      throw new ClientError('refused', 'To tidy the team, send /compact to the main assistant in an existing chat, without pictures.');
    }
    const checked = this.commandFolder(backend, cwd);
    const pending = checked ? this.commands.prepare(backend, checked, text) : undefined;
    if (pending) return pending;
    const why = this.commands.refusal(backend, checked ?? cwd, text);
    if (why) throw new ClientError('refused', why);
  }

  /** Remote access management, from the local browser only (the gate refuses it from devices). */
  private remoteMessage(client: Client, msg: Record<string, unknown>): boolean {
    switch (msg.t) {
      case 'remote_settings': {
        const remote = this.requireRemote();
        const m = msg as { enabled?: unknown; port?: unknown; allowOtherTailnets?: unknown; allowTagged?: unknown };
        remote.configure(m);
        if (typeof m.enabled === 'boolean') {
          void remote.setEnabled(m.enabled).then((r) => {
            if (!r.ok) this.hub.error(client, new ClientError('refused', [r.problem ?? 'Remote access could not be changed.', r.command ? `Run: ${r.command}` : ''].filter(Boolean).join(' ')));
          });
        }
        return true;
      }
      case 'device_decision': {
        const m = msg as { requestId?: unknown; decision?: unknown; role?: unknown };
        if (m.decision !== 'allow' && m.decision !== 'deny') throw new Error('Allow or deny.');
        // Without a role the most limited one: the page always sends one.
        this.requireRemote().decide(String(m.requestId ?? ''), m.decision, m.role ?? 'read');
        return true;
      }
      case 'device_revoke':
        this.requireRemote().revoke(String(msg.nodeId ?? ''));
        return true;
      case 'device_role': {
        const m = msg as { nodeId?: unknown; role?: unknown };
        this.requireRemote().setRole(String(m.nodeId ?? ''), m.role);
        return true;
      }
      case 'delete_profile': {
        const id = String(msg.id ?? '');
        if (!this.currentSettings.profiles.some((p) => p.id === id)) throw new ClientError('not_found', 'There is no such team.');
        const chats = chatsUsing(id, [...this.conversations.values()].map((c) => c.meta.profileId));
        if (chats > 0 && msg.force !== true) {
          // The page asks the person first; it sends the same request again with force.
          client.send({ t: 'error', code: 'refused', message: chats === 1 ? '1 chat uses this team.' : `${chats} chats use this team.`, inUse: { id, chats } } as ServerMsg);
          return true;
        }
        const next = deleteProfile(this.currentSettings, id);
        if (next === this.currentSettings) throw new ClientError('refused', 'This team cannot be deleted.');
        this.updateSettings(next);
        return true;
      }
      case 'reset_profile': {
        // A built-in team back to how Masthead ships it (Claude's, or one generated for a backend).
        const id = String(msg.id ?? '');
        if (!this.currentSettings.profiles.some((p) => p.id === id && p.builtIn)) throw new ClientError('not_found', 'Only a built-in team can be reset.');
        this.updateSettings(resetProfile(this.currentSettings, id, this.registry.generatedProfiles()));
        return true;
      }
      case 'compact_answer': {
        const keep = Array.isArray(msg.keep) ? msg.keep.filter((k): k is string => typeof k === 'string').slice(0, 200) : [];
        this.conv(msg.convId).answerCompact(String(msg.id ?? ''), keep, msg.accept === true);
        return true;
      }
      case 'auto_compact':
        // Tidy this conversation's team automatically, or not (the setting's default is on).
        if (typeof msg.on !== 'boolean') throw new ClientError('invalid', 'Say on or off.');
        this.conv(msg.convId).setAutoCompact(msg.on);
        return true;
      case 'allow_messages':
        // Allow more on the message guard's card (approve and full devices; the gate refuses read-only ones).
        this.conv(msg.convId).allowMoreMessages();
        return true;
      case 'compact_cancel':
        this.conv(msg.convId).cancelCompact();
        return true;
      case 'restore_agent':
        this.conv(msg.convId).restoreAgent(String(msg.agentId ?? ''));
        return true;
      case 'archive_items': {
        // Like `items`, for archived agents only.
        const conv = this.conv(msg.convId);
        const agent = conv.agents.get(String(msg.agentId ?? ''));
        if (!agent || agent.info.archived === undefined) throw new ClientError('not_found', 'That agent is not archived here.');
        const limit = typeof msg.limit === 'number' ? Math.max(1, Math.min(500, Math.trunc(msg.limit))) : null;
        if (limit !== null) {
          const before = typeof msg.before === 'number' && msg.before >= 0 ? msg.before : null;
          const page = this.store.readItems(conv.meta.id, agent.id, { before, limit });
          client.send({ t: 'archive_items', convId: conv.meta.id, agentId: agent.id, items: page.items, cursor: page.cursor, more: page.more } as unknown as ServerMsg);
        } else {
          client.send({ t: 'archive_items', convId: conv.meta.id, agentId: agent.id, items: this.store.loadItems(conv.meta.id, agent.id) } as unknown as ServerMsg);
        }
        return true;
      }
      case 'search': {
        const version = (this.searchVersions.get(client) ?? 0) + 1;
        this.searchVersions.set(client, version);
        this.searchPending.set(client, { query: typeof msg.query === 'string' ? msg.query : '', ...(typeof msg.ref === 'string' ? { ref: msg.ref.slice(0, 80) } : {}), version });
        void this.runSearches();
        return true;
      }
      case 'check_backends':
        // Any approved device may ask (read devices may not: it runs programs to check versions).
        void this.registry.detectAll().then(() => {
          this.backendsDetected();
          this.broadcast({ t: 'backends', backends: this.registry.status() } as unknown as ServerMsg);
        });
        return true;
      case 'forget_me':
        // From a device, for itself only (the gate refuses it from the local browser).
        if (!client.deviceId) throw new ClientError('refused', 'Only a paired device can forget itself.');
        this.requireRemote().forget(client.deviceId);
        return true;
      case 'remote_audit':
        client.send({ t: 'remote_audit', entries: this.requireRemote().audit() } as unknown as ServerMsg);
        return true;
      default:
        return false;
    }
  }

  /** Saved chats for searchChats: newest first, each chat's main agent first, then its helpers. */
  private async runSearches(): Promise<void> {
    if (this.searching) return;
    this.searching = true;
    try {
      while (this.searchPending.size) {
        const [client, job] = this.searchPending.entries().next().value!;
        this.searchPending.delete(client);
        const cancelled = () => this.searchVersions.get(client) !== job.version;
        let result;
        try { result = await searchChats(this.searchSource(), job.query, { cancelled }); }
        catch { result = { hits: [], partial: true }; }
        if (!cancelled()) {
          try { client.send({ t: 'search_results', ...(job.ref === undefined ? {} : { ref: job.ref }), ...result }); }
          catch { /* The socket may have closed. */ }
        }
      }
    } finally { this.searching = false; }
  }

  private searchSource(): SearchSource {
    return {
      chats: () =>
        [...this.conversations.values()]
          .sort((a, b) => b.meta.updatedAt - a.meta.updatedAt)
          .map((c) => ({
            id: c.meta.id,
            agents: [...c.agents.values()]
              .map((a) => a.info)
              .sort((x, y) => (x.id === c.meta.leadId ? -1 : y.id === c.meta.leadId ? 1 : x.createdAt - y.createdAt))
              .map((i) => i.id),
          })),
      items: (convId, agentId, limit, deadline) => this.store.searchItems(convId, agentId, limit, deadline),
    };
  }

  private requireRemote(): RemoteAccess {
    if (!this.remote) throw new ClientError('not_found', 'Remote access is not available here.');
    return this.remote;
  }

  private conv(id: unknown): Conversation {
    const conv = typeof id === 'string' ? this.conversations.get(id) : undefined;
    if (!conv) throw new ClientError('not_found', 'That conversation no longer exists.');
    return conv;
  }

  private deferSend(client: Client, msg: Extract<ClientMsg, { t: 'send' }>, cwd: string, backend: string): boolean {
    const program = folderProgram(backend);
    if (!program) return false;
    if (this.folderSends.has(client)) throw new ClientError('refused', 'Answer the open folder check before sending another message.');
    const wait = new AbortController();
    const check = this.folderChecks.check(cwd, program, {
      convId: msg.convId ?? undefined,
      owner: msg.convId ? undefined : client,
      signal: wait.signal,
      canReview: this.canReviewFolder(client),
      client,
      ref: typeof msg.ref === 'string' ? msg.ref.slice(0, 80) : undefined,
    });
    if (!check.answer) return false;
    this.folderSends.set(client, wait);
    void check.answer.then((trust) => {
      this.folderSends.delete(client);
      if (wait.signal.aborted) return;
      if (trust) this.handle(client, msg);
      else this.hub.error(client, new ClientError('refused', 'The agents were not started.'), typeof msg.ref === 'string' ? msg.ref.slice(0, 80) : undefined);
    }, (error: unknown) => {
      this.folderSends.delete(client);
      if (!wait.signal.aborted) this.hub.error(client, error, typeof msg.ref === 'string' ? msg.ref.slice(0, 80) : undefined);
    });
    return true;
  }

  private dispatch(client: Client, msg: ClientMsg): void | Promise<void> {
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') throw new Error('Malformed message.');
    switch (msg.t) {
      case 'hello':
        client.send({ t: 'state', state: this.state() });
        return;
      case 'open': {
        const conv = this.conv(msg.convId);
        client.send({
          t: 'conversation',
          conv: conv.meta,
          agents: conv.infos(),
          pending: [...this.pending.values()].filter((p) => p.request.convId === conv.meta.id).map((p) => p.request),
        });
        return;
      }
      case 'items': {
        const conv = this.conv(msg.convId);
        const agent = conv.agents.get(String(msg.agentId));
        if (!agent) throw new ClientError('not_found', 'That agent no longer exists.');
        const paging = msg as { before?: unknown; limit?: unknown };
        if (typeof paging.limit === 'number') {
          // Newest page first; `cursor` asks for the next older page.
          const limit = Math.max(1, Math.min(500, Math.trunc(paging.limit)));
          const before = typeof paging.before === 'number' && paging.before >= 0 ? paging.before : null;
          const page = this.store.readItems(conv.meta.id, agent.id, { before, limit });
          client.send({ t: 'items', convId: conv.meta.id, agentId: agent.id, items: page.items, draft: agent.currentDraft(), cursor: page.cursor, more: page.more } as ServerMsg);
        } else {
          client.send({ t: 'items', convId: conv.meta.id, agentId: agent.id, items: this.store.loadItems(conv.meta.id, agent.id), draft: agent.currentDraft() });
        }
        return;
      }
      case 'send': {
        if (this.shuttingDown) return;
        const text = typeof msg.text === 'string' ? msg.text : '';
        let images = this.checkImages(msg.images);
        const sentRefs = (msg as { blobs?: unknown }).blobs;
        if (!text.trim() && images.length === 0 && !(Array.isArray(sentRefs) && sentRefs.length)) throw new Error('The message is empty.');
        if (text.length > MAX_TEXT) throw new ClientError('too_large', 'The message is too long.');
        const resumeSend = () => {
          if (this.shuttingDown) return;
          this.hub.admit(client, msg);
          return this.dispatch(client, msg);
        };
        const compact = /^\/compact(?:\s+([\s\S]*))?$/.exec(text.trim());
        let conv: Conversation;
        let firstRefs: BlobRef[] | undefined;
        if (msg.convId === null || msg.convId === undefined) {
          const cwd = this.checkDir(typeof msg.cwd === 'string' && msg.cwd ? msg.cwd : this.currentSettings.defaultCwd);
          // v2 pages may choose a team profile; anything unknown falls back to the default one.
          const wanted = (msg as { profile?: unknown }).profile;
          const profiles = this.currentSettings.profiles;
          const profile = typeof wanted === 'string' && profiles.some((p) => p.id === wanted) ? wanted : this.currentSettings.defaultProfile;
          if (typeof wanted === 'string' && profile !== wanted) throw new ClientError('not_found', `There is no team profile "${wanted.slice(0, 40)}".`);
          // The lead's backend must be usable before a conversation starts on it.
          const leadBackend = (profiles.find((p) => p.id === profile) ?? profiles[0])?.tiers[0]?.backend ?? 'claude-code';
          const backend = this.registry.get(leadBackend);
          if (!backend) throw new Error(leadBackend === 'claude-code' ? (this.claude.error ?? 'Claude Code was not found.') : this.registry.unavailableReason(leadBackend));
          if (this.deferSend(client, { ...msg, cwd, profile }, cwd, leadBackend)) return;
          const pending = this.checkCommand(backend, cwd, text);
          if (pending) return pending.then(resumeSend);
          conv = Conversation.create(this, cwd, profile);
          this.conversations.set(conv.meta.id, conv);
          if (cwd !== this.currentSettings.defaultCwd) this.updateSettings({ ...this.currentSettings, defaultCwd: cwd });
          client.send({ t: 'created', convId: conv.meta.id, ref: msg.ref });
          // The first message has no conversation to upload into beforehand: its images become files now.
          const refs: BlobRef[] = [];
          for (const img of images) {
            const stored = this.storeImage(conv.meta.id, img.data, img.mediaType);
            if ('ref' in stored) refs.push(stored.ref);
          }
          firstRefs = refs;
        } else {
          conv = this.conv(msg.convId);
          // `/compact` on its own to the lead is Masthead's own (below); anything else that names a command is checked first.
          const target = (typeof msg.agentId === 'string' ? conv.agents.get(msg.agentId) : undefined) ?? conv.lead;
          if (!target.hasProcess && this.deferSend(client, msg, conv.cwd, conv.backendId(target))) return;
          const pictures = images.length > 0 || (Array.isArray(sentRefs) && sentRefs.length > 0);
          if (!(target === conv.lead && !pictures && compact)) {
            const pending = this.checkCommand(conv.backend(target), conv.meta.cwd, text);
            if (pending) return pending.then(resumeSend);
          }
          // Pictures uploaded beforehand (POST /blob), plus any still sent inline: all become files of
          // this conversation, go on the person's item, and reach the agent as image content.
          const uploaded = this.checkRefs(conv.meta.id, sentRefs, images.length);
          // One 30 MB cap for the whole message: uploaded and inline pictures together.
          const inlineBytes = images.reduce((n, img) => n + Math.floor((img.data.length * 3) / 4), 0);
          if (uploaded.reduce((n, r) => n + r.bytes, 0) + inlineBytes > MAX_TOTAL_IMAGE_BYTES) throw new ClientError('too_large', 'The images together are larger than 30 MB.');
          const inlineRefs: BlobRef[] = [];
          for (const img of images) {
            const stored = this.storeImage(conv.meta.id, img.data, img.mediaType);
            if ('ref' in stored) inlineRefs.push(stored.ref);
          }
          images = [...images, ...this.imagesOf(conv.meta.id, uploaded)];
          firstRefs = [...inlineRefs, ...uploaded];
        }
        // The stored refs go on the person's item; `images` (base64) is what the agent receives.
        // `/compact` (optionally with words) to the main assistant is not chat: it starts tidying the team.
        const target = (typeof msg.agentId === 'string' ? conv.agents.get(msg.agentId) : undefined) ?? conv.lead;
        if (target === conv.lead && compact && images.length === 0 && msg.convId) {
          conv.startCompact((compact[1] ?? '').trim());
          return;
        }
        const literalPath = this.commands.literalPath(conv.backend(target), conv.meta.cwd, text);
        conv.userSend(text, images, target.id, firstRefs?.length ? firstRefs : undefined, undefined, literalPath);
        return;
      }
      case 'interrupt':
        void this.conv(msg.convId).interruptLead();
        return;
      case 'stop_agent':
        this.conv(msg.convId).stopAgent(String(msg.agentId), 'Stopped by the person.');
        return;
      case 'stop_all':
        this.conv(msg.convId).stopAll();
        this.folderChecks.cancelConversation(msg.convId);
        return;
      case 'folder_check_answer':
        if (!this.canReviewFolder(client)) throw new ClientError('refused', 'This device may not answer folder checks.');
        if (typeof msg.id !== 'string' || (msg.decision !== 'trust' && msg.decision !== 'cancel')) throw new ClientError('invalid', 'That is not a folder check answer.');
        return this.folderChecks.answer(msg.id, msg.decision === 'trust', client);
      case 'permission':
        this.answerPermission(msg, client);
        return;
      case 'settings':
        // A partial update changes only the fields it names.
      {
        // A new team never takes the id of a deleted team that chats still run on (see freshProfileIds).
        const patch = msg.settings as Record<string, unknown> | null;
        const held = new Set([...this.conversations.values()].map((c) => c.meta.profileId ?? CLAUDE_PROFILE));
        const raw = patch && typeof patch === 'object' && Array.isArray(patch.profiles) ? { ...patch, profiles: freshProfileIds(patch.profiles, this.currentSettings, held) } : patch;
        this.updateSettings(sanitizeSettings(raw, this.currentSettings));
        return;
      }
      case 'rename': {
        const conv = this.conv(msg.convId);
        const title = String(msg.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (title) {
          conv.meta.title = title;
          this.metaChanged(conv);
        }
        return;
      }
      case 'delete': {
        const conv = this.conv(msg.convId);
        conv.stopAll();
        conv.shutdown();
        this.folderChecks.cancelConversation(conv.meta.id);
        for (const p of [...this.pending.values()]) if (p.ask && p.request.convId === conv.meta.id) this.askClosed(conv, p.request.id);
        const timer = this.dirty.get(conv.meta.id);
        if (timer) clearTimeout(timer);
        this.dirty.delete(conv.meta.id);
        this.conversations.delete(conv.meta.id);
        this.busy.delete(conv.meta.id);
        this.keepAwake();
        this.store.deleteConversation(conv.meta.id);
        this.scopes?.conversationDeleted(conv.meta.id);
        if (this.scratch) this.safely('scratch folder', () => removeShortScratch(this.scratch!, conv.meta.id));
        if (this.legacyScratch) this.safely('legacy scratch folder', () => removeScratch(this.legacyScratch!, conv.meta.id));
        this.broadcast({ t: 'deleted', convId: conv.meta.id });
        this.broadcast({ t: 'conversations', conversations: this.metas() });
        return;
      }
      case 'dirs':
        client.send(this.listDirs(String(msg.path ?? '')));
        return;
      default:
        throw new Error('Unknown request.');
    }
  }

  private updateSettings(next: Settings): void {
    const modeChanged = next.permissionMode !== this.currentSettings.permissionMode;
    this.currentSettings = { ...next, folderChecks: this.currentSettings.folderChecks };
    this.safely('settings', () => saveSettings(this.currentSettings, this.settingsFile));
    this.keepAwake();
    this.scopes?.settingsChanged();
    this.scheduler.limitsChanged();
    // Running agents take up what can change without restarting them.
    for (const conv of this.conversations.values()) conv.settingsChanged();
    if (modeChanged) this.autoAllowPending(next.permissionMode);
    this.broadcast({ t: 'settings', settings: this.settings() });
  }

  /** Open approvals the new mode would not have asked for are allowed (bypass: all but questions; acceptEdits: file edits). */
  private autoAllowPending(mode: Settings['permissionMode']): void {
    for (const p of [...this.pending.values()]) {
      if (p.askKind === 'question') continue;
      if (mode === 'bypassPermissions' || (mode === 'acceptEdits' && p.askKind === 'file')) p.resolve({ decision: 'allow' });
    }
  }

  private answerPermission(msg: Extract<ClientMsg, { t: 'permission' }>, client: Client): void {
    const p = this.pending.get(String(msg.requestId));
    if (!p) return; // already answered, perhaps from another tab
    const answer = answerFor(p.request, msg, client.role);
    if ('refused' in answer) throw new ClientError('refused', answer.refused);
    p.resolve(answer);
  }

  /**
   * Refs from POST /blob: each must name a picture stored in THIS conversation. Count and size are
   * checked together with any inline images, against the same caps.
   */
  private checkRefs(convId: string, raw: unknown, inline: number): BlobRef[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new ClientError('invalid', 'Bad image list.');
    if (raw.length + inline > MAX_IMAGES) throw new ClientError('too_large', `At most ${MAX_IMAGES} images per message.`);
    let total = 0;
    return raw.map((r) => {
      const hash = (r as { blob?: unknown } | null)?.blob;
      const found = typeof hash === 'string' ? this.store.blobs.find(convId, hash) : null;
      if (!found) throw new ClientError('not_found', 'That picture is not part of this conversation; attach it again.');
      const bytes = statSync(found.file).size;
      total += bytes;
      if (total > MAX_TOTAL_IMAGE_BYTES) throw new ClientError('too_large', 'The images together are larger than 30 MB.');
      const ref = r as BlobRef;
      return { blob: hash as string, mediaType: found.mediaType, w: Number(ref.w) || 0, h: Number(ref.h) || 0, bytes };
    });
  }

  /** The stored pictures as image content for the agent. */
  private imagesOf(convId: string, refs: BlobRef[]): ImageAttachment[] {
    return refs.map((r) => {
      const found = this.store.blobs.find(convId, r.blob)!;
      return { mediaType: found.mediaType, data: readFileSync(found.file).toString('base64') };
    });
  }

  private checkImages(images: unknown): ImageAttachment[] {
    if (!Array.isArray(images)) return [];
    if (images.length > MAX_IMAGES) throw new ClientError('too_large', `At most ${MAX_IMAGES} images per message.`);
    let total = 0;
    return images.map((img) => {
      const i = img as ImageAttachment;
      if (!i || !IMAGE_TYPES.has(i.mediaType) || typeof i.data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(i.data)) throw new Error('Unsupported image.');
      // Decoded size from the base64 length: 3 bytes per 4 characters, less the padding.
      const bytes = Math.floor((i.data.length * 3) / 4) - (i.data.endsWith('==') ? 2 : i.data.endsWith('=') ? 1 : 0);
      if (bytes > MAX_IMAGE_BYTES) throw new ClientError('too_large', 'An image is larger than 5 MB.');
      total += bytes;
      if (total > MAX_TOTAL_IMAGE_BYTES) throw new ClientError('too_large', 'The images together are larger than 30 MB.');
      return { mediaType: i.mediaType, data: i.data };
    });
  }

  private checkDir(path: string): string {
    const full = resolve(expandHome(path, HOME));
    let ok = false;
    try {
      ok = statSync(full).isDirectory();
    } catch {
      ok = false;
    }
    if (!ok) throw new Error(`${full} is not a folder.`);
    return full;
  }

  /** Folders inside `path`, for the folder picker. Hidden folders are left out. */
  private listDirs(path: string): ServerMsg {
    if (process.platform === 'win32' && path === DRIVES) return { t: 'dirs', path: DRIVES, parent: null, entries: windowsDrives(existsSync) };
    const full = resolve(expandHome(path || HOME, HOME));
    // Above a Windows drive root comes the list of drives, so another drive can be reached.
    const parent = dirname(full) === full ? (process.platform === 'win32' ? DRIVES : null) : dirname(full);
    try {
      const entries = readdirSync(full, { withFileTypes: true })
        .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || (e.isSymbolicLink() && this.isDir(join(full, e.name)))))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
      return { t: 'dirs', path: full, parent, entries };
    } catch (e) {
      return { t: 'dirs', path: full, parent, entries: [], error: (e as Error).message };
    }
  }

  private isDir(path: string): boolean {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  }
}

/** The folder picker's name for "the list of drives" on Windows (not a path any folder can have). */
export const DRIVES = 'drives:';

/** Expands a leading `~` to the home folder; on Windows `~\\` works as well as `~/`. */
export function expandHome(path: string, home: string, platform: NodeJS.Platform = process.platform): string {
  return path.replace(platform === 'win32' ? /^~(?=$|[\\/])/ : /^~(?=$|\/)/, home);
}

/** The drive roots that exist on Windows, e.g. ['C:\\', 'D:\\']. */
export function windowsDrives(exists: (p: string) => boolean): string[] {
  const out: string[] = [];
  for (let c = 65; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    if (exists(root)) out.push(root);
  }
  return out;
}
