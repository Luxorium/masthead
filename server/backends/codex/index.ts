/**
 * The Codex backend: the person's own signed-in Codex CLI, driven through `codex app-server`
 * (JSON-RPC over stdio; protocol types vendored in ./protocol, generated from codex-cli 0.172.0).
 *
 * One app-server process per CodexBackend (that is, per Masthead server), shared by every agent of every
 * conversation; each agent is one thread on it. One process serves many active threads at once (tested),
 * the model catalogue that switches Codex's own sub-agents off is per process, and the process count stays
 * at one however large the team. If it ends without Masthead asking, nothing of its output reaches any chat:
 * agents that were working get one short notice, the process is started again (with a back-off, giving up
 * after repeated ends) and their threads are reopened and carried on once; idle agents' threads are reopened
 * when next needed (see serverEnded). Its environment is the backend's own, or a session's when it brings
 * one (threads cannot have their own; the runtime gives Codex sessions none).
 *
 * What Codex lacks next to Claude Code, as caps say:
 * - effort changes apply from the agent's next turn (`turn/start` carries the effort), not mid-turn;
 * - background commands are not tracked: Codex runs them as ordinary commands (`nohup … &`) and never
 *   wakes the agent when they end, so `background()` is never reported and nothing waits for them. The
 *   agent is told nothing extra; if it needs the result it must look again itself;
 * - no cost in dollars: the ChatGPT plan reports usage percent through rate limits.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EFFORTS, VERSION, type Effort, type Question, type RateLimitNotice } from '../../../shared/protocol.js';
import type { Backend, BackendCaps, BackendCommand, BackendInfo, Content, ImagePart, ModelInfo, PermissionAnswer, PermissionAsk, Session, SessionEvents, SessionSpec } from '../types.js';
import {
  catalogArgs,
  CodexCliError,
  findCodex,
  MIN_VERSION,
  nativeToolsFor,
  parseLogin,
  parseVersion,
  prepareCatalog,
  runCli as realRunCli,
  spawnAppServer as realSpawn,
  TESTED,
  versionAtLeast,
  type AppServerProcess,
  type CatalogModel,
  type RunCli,
  type SpawnAppServer,
} from './cli.js';
import { RpcError, RpcPeer } from './rpc.js';
import { commandStanding, fileStanding } from './standing.js';
import type { InitializeParams } from './protocol/InitializeParams.js';
import type { ModelListResponse } from './protocol/v2/ModelListResponse.js';
import type { ThreadStartParams } from './protocol/v2/ThreadStartParams.js';
import type { ThreadResumeParams } from './protocol/v2/ThreadResumeParams.js';
import type { ThreadResumeResponse } from './protocol/v2/ThreadResumeResponse.js';
import type { TurnsPage } from './protocol/v2/TurnsPage.js';
import type { ThreadStartResponse } from './protocol/v2/ThreadStartResponse.js';
import type { TurnStartParams } from './protocol/v2/TurnStartParams.js';
import type { SandboxPolicy } from './protocol/v2/SandboxPolicy.js';
import type { TurnStartResponse } from './protocol/v2/TurnStartResponse.js';
import type { TurnSteerParams } from './protocol/v2/TurnSteerParams.js';
import type { UserInput } from './protocol/v2/UserInput.js';
import type { ThreadItem } from './protocol/v2/ThreadItem.js';
import type { Turn } from './protocol/v2/Turn.js';
import type { RateLimitSnapshot } from './protocol/v2/RateLimitSnapshot.js';
import type { DynamicToolCallResponse } from './protocol/v2/DynamicToolCallResponse.js';
import type { CommandExecutionRequestApprovalResponse } from './protocol/v2/CommandExecutionRequestApprovalResponse.js';
import type { FileChangeRequestApprovalResponse } from './protocol/v2/FileChangeRequestApprovalResponse.js';
import type { PermissionsRequestApprovalResponse } from './protocol/v2/PermissionsRequestApprovalResponse.js';
import type { ToolRequestUserInputResponse } from './protocol/v2/ToolRequestUserInputResponse.js';
import type { SkillsListParams } from './protocol/v2/SkillsListParams.js';
import type { SkillsListResponse } from './protocol/v2/SkillsListResponse.js';
import { fromSkills } from './skills.js';

export { MIN_VERSION } from './cli.js';

export const CODEX_CAPS: BackendCaps = {
  efforts: [...EFFORTS],
  liveEffort: false,
  liveModel: true,
  resume: true,
  images: true,
  interrupt: true,
  background: false,
  permissions: 'callback',
  approvalsAlways: true,
  questions: true,
  consumedIds: true,
  midTurnDelivery: true,
  contextUsage: true,
  lean: true,
  compact: true,
  // One app-server serves every session: an agent's env (its scratch TMPDIR) cannot be its own.
  sessionEnv: false,
  // A decline carries no reason: the person's note goes to the agent as their message.
  declineReason: false,
};

/** Codex levels Masthead never sends: `max` (no max in Masthead) and `ultra` ("automatic task delegation"). */
const NEVER = new Set(['max', 'ultra']);
const TOOL_RESULT_LIMIT = 12_000;

export interface CodexOptions {
  /** The codex executable; found on PATH when left out. */
  path?: string;
  env?: Record<string, string | undefined>;
  /** Where the rebuilt model catalogue is written. Default: a private folder under the system temp dir. */
  dataDir?: string;
  /** Tests replace how commands and the app-server are run. */
  runCli?: RunCli;
  spawnAppServer?: SpawnAppServer;
  /**
   * Why the app-server ended when Masthead did not stop it, if something can tell (for instance the result
   * of the scope it ran in). The one place that reason comes in; without it every end is 'unknown'.
   */
  endReason?: (exit: ServerExit) => EndReason | Promise<EndReason>;
  /** Masthead's own log (the service journal). The server's last output goes here and never into a chat. Default: console.error. */
  log?: (line: string) => void;
  /** Tests shorten the waits before the app-server is started again (default RESTART_DELAYS_MS). */
  restartDelaysMs?: number[];
}

/** Why a process ended: out of memory, stopped by Masthead, stopped from outside Masthead, or not known. */
export type EndReason = 'oom' | 'stopped' | 'killed' | 'unknown';

/** What is known about an app-server that ended. `detail` is the end of its error output: never shown in a chat. */
export interface ServerExit {
  proc: AppServerProcess;
  code: number | null;
  signal: string | null;
  detail: string;
}

/** Words for a notice: "Codex stopped unexpectedly (…)". */
const ENDED_BECAUSE: Record<EndReason, string> = {
  oom: 'the computer ran out of memory',
  stopped: 'Masthead stopped it',
  killed: 'something outside Masthead stopped it',
  unknown: '',
};

/**
 * After an unexpected end the app-server is started again after the first delay, after a second end within
 * RESTART_WINDOW_MS after the second delay, and a further end (or failed start) within the window gives up:
 * the agents waiting for it are told to send a message to try again. So a server that dies at start cannot loop.
 */
const RESTART_DELAYS_MS = [1_000, 5_000];
const RESTART_WINDOW_MS = 120_000;
/** Lines of the server's last output kept in Masthead's log when it ends. */
const LOG_TAIL_CHARS = 1_500;
/** What a chat says when a Codex command failed; its own output goes to Masthead's log (see CodexCliError). */
const NOT_STARTED = "Codex could not be started. Masthead's log has the details.";

/** thread/inject_items (codex 0.172, from the schema it generates; not in the vendored types): raw Responses API items appended to the thread's model-visible history, with no turn. */
interface ThreadInjectItemsParams {
  threadId: string;
  items: unknown[];
}

interface Server {
  peer: RpcPeer;
  kill(): void;
  catalog: CatalogModel[];
  catalogFile: string;
  /** Models already checked with debug prompt-input: model -> native agent tools found ([] = clean). */
  checked: Map<string, Promise<string[]>>;
  /** The person's own config sandbox per cwd (for inherit), learned once per process with an ephemeral probe thread. */
  ownSandbox: Map<string, Promise<SandboxPolicy | null>>;
  /** This app-server refused an unlisted acceptForSession: use only listed standing choices. */
  sessionRuleRefused?: boolean;
}

export class CodexBackend implements Backend {
  readonly id = 'codex';
  readonly label = 'Codex';
  readonly caps: BackendCaps = { ...CODEX_CAPS, efforts: [...CODEX_CAPS.efforts] };
  /** Set by detect() for a version outside the tested range: usable, but say so. */
  warning: string | undefined;
  private server: Promise<Server> | null = null;
  private current: Server | null = null;
  private sessions = new Map<string, CodexSession>(); // threadId -> session
  private all = new Set<CodexSession>();
  private run: RunCli;
  private spawnServer: SpawnAppServer;
  private env: Record<string, string | undefined>;
  private dataDir: string;
  private disposed = false;
  /** The environment the last app-server was started with, for starting it again. */
  private lastEnv: Record<string, string | undefined> | null = null;
  /** Sessions waiting for the app-server to be started again (they were working or starting when it ended). */
  private waiting = new Set<CodexSession>();
  /** Times of unexpected ends and failed restarts within RESTART_WINDOW_MS. */
  private failures: number[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  private restartRunning = false;
  /** Why the app-server last ended (for the give-up text): settles within reasonWaitMs of that end. */
  private lastWhy: Promise<EndReason> = Promise.resolve('unknown');
  /**
   * How long words about an end wait for its reason (CodexOptions.endReason can take a while). The restart
   * never waits for it; a notice does, up to this long after the end, then says no reason.
   */
  static reasonWaitMs = 2_500;

  constructor(private opts: CodexOptions = {}) {
    this.run = opts.runCli ?? realRunCli;
    this.spawnServer = opts.spawnAppServer ?? realSpawn;
    this.env = opts.env ?? process.env;
    this.dataDir = opts.dataDir ?? join(tmpdir(), `masthead-codex-${process.getuid?.() ?? 'user'}`);
  }

  private path(): string | null {
    return this.opts.path ?? findCodex(this.env);
  }

  /** Masthead's own log (the service journal), never a chat. */
  log(line: string): void {
    (this.opts.log ?? ((l: string) => console.error(l)))(line);
  }

  /**
   * Words for a chat or the page about a failure. A Codex command's own output (CodexCliError) goes to the
   * log, without terminal codes and bounded, and the chat gets Masthead's words; other errors are Masthead's
   * own messages or Codex's short protocol errors.
   */
  plain(e: unknown): string {
    if (!(e instanceof CodexCliError)) return (e as Error)?.message ?? String(e);
    const detail = stripAnsi(e.detail).trim().slice(-LOG_TAIL_CHARS);
    this.log(`Masthead: ${e.message}${detail ? ` Its output:\n${detail}` : ''}`);
    return NOT_STARTED;
  }

  async detect(): Promise<BackendInfo> {
    const base = { id: this.id, label: this.label, minVersion: MIN_VERSION };
    const path = this.path();
    if (!path) return { ...base, available: false, path: null, version: null, signedIn: null, error: 'Codex was not found. Install it and sign in with `codex login`, then restart Masthead.' };
    const v = await this.run(path, ['--version'], this.env);
    const version = parseVersion(v.stdout);
    if (v.code !== 0 || !version) return { ...base, available: false, path, version: null, signedIn: null, error: `Could not run ${path} --version.` };
    if (!versionAtLeast(version, MIN_VERSION)) return { ...base, available: false, path, version, signedIn: null, error: `Codex ${version} is too old; Masthead needs ${MIN_VERSION} or later.` };
    this.warning = TESTED.test(version) ? undefined : `Codex ${version} has not been tested with Masthead (tested: 0.172.x).`;
    const signedIn = parseLogin(await this.run(path, ['login', 'status'], this.env));
    if (signedIn === false) return { ...base, available: false, path, version, signedIn, error: 'Codex is not signed in. Run `codex login`.' };
    try {
      const prepared = await prepareCatalog(this.run, path, this.env, this.dataDir);
      const model = prepared.models.find((m) => m.visibility !== 'hide' && m.visibility !== 'hidden') ?? prepared.models[0]!;
      const found = await nativeToolsFor(this.run, path, this.env, prepared.file, model.slug);
      if (found.length > 0) return { ...base, available: false, path, version, signedIn, error: `Codex's own sub-agent tools could not be switched off (${found.join(', ')}), so a Codex team could break the team rules.` };
    } catch (e) {
      return { ...base, available: false, path, version, signedIn, error: this.plain(e) };
    }
    return { ...base, available: true, path, version, signedIn, ...(this.warning ? { warning: this.warning } : {}) };
  }

  async models(): Promise<ModelInfo[]> {
    const server = await this.ensureServer(this.env);
    const out: ModelInfo[] = [];
    let cursor: string | null = null;
    do {
      const r: ModelListResponse = await server.peer.request('model/list', { includeHidden: false, cursor });
      for (const m of r.data) {
        if (m.hidden) continue;
        const efforts = EFFORTS.filter((e) => m.supportedReasoningEfforts.some((o) => o.reasoningEffort === e) && !NEVER.has(e));
        const nativeEffort: Partial<Record<Effort, string>> = {};
        for (const e of efforts) nativeEffort[e] = e;
        const cat = server.catalog.find((c) => c.slug === m.model || c.slug === m.id);
        out.push({ id: m.id, label: m.displayName || m.id, efforts, nativeEffort, ...(cat?.context_window ? { contextWindow: cat.context_window } : {}), ...(m.description ? { description: m.description } : {}), ...(typeof cat?.priority === 'number' ? { order: cat.priority } : {}), ...(m.isDefault ? { default: true } : {}) });
      }
      cursor = r.nextCursor ?? null;
    } while (cursor);
    return out;
  }

  /** Its skills for a folder, run by `$name` (./skills.ts). Starts the shared app-server if it is not running. */
  async commands(cwd: string): Promise<BackendCommand[]> {
    const server = await this.ensureServer(this.env);
    const r: SkillsListResponse = await server.peer.request('skills/list', { cwds: [cwd], forceReload: true } satisfies SkillsListParams);
    return fromSkills(r, cwd);
  }

  /** Read paths and parsed project layers only. This RPC opens no thread and records no trust. */
  async projectConfig(cwd: string): Promise<Map<string, Record<string, unknown>>> {
    const server = await this.ensureServer(this.env);
    type Layer = { name?: { type?: string; dotCodexFolder?: string }; config?: Record<string, unknown> };
    const response = (await server.peer.request('config/read', { cwd, includeLayers: true })) as { layers?: Layer[] };
    if (!Array.isArray(response?.layers)) throw new Error('Codex did not return its project configuration layers.');
    return new Map(response.layers.flatMap((layer) => {
      const dir = layer?.name?.dotCodexFolder;
      if (layer?.name?.type !== 'project' || typeof dir !== 'string' || !layer.config || typeof layer.config !== 'object' || Array.isArray(layer.config)) return [];
      return [[dir, layer.config] as const];
    }));
  }

  open(spec: SessionSpec, events: SessionEvents): Session {
    const s = new CodexSession(this, spec, events);
    this.all.add(s);
    void s.boot();
    return s;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.waiting.clear();
    for (const s of this.all) s.silence();
    this.all.clear();
    this.sessions.clear();
    const server = this.server;
    this.server = null;
    if (server) (await server.catch(() => null))?.kill();
  }

  // ---- used by sessions ----

  /**
   * Starts the shared app-server (with a freshly rebuilt catalogue) if it is not running. A session without
   * an environment of its own (the runtime gives Codex sessions none: `{}`) starts it with the backend's,
   * so a server started again by an agent after an end runs like the first one.
   */
  ensureServer(env: Record<string, string | undefined>): Promise<Server> {
    if (this.disposed) return Promise.reject(new Error('The Codex backend was shut down.'));
    if (!this.server) {
      const p = this.startServer(Object.keys(env).length > 0 ? env : this.env);
      this.server = p;
      p.catch(() => {
        if (this.server === p) this.server = null;
      });
    }
    return this.server;
  }

  private async startServer(env: Record<string, string | undefined>): Promise<Server> {
    const path = this.path();
    if (!path) throw new Error('Codex was not found on this machine.');
    const prepared = await prepareCatalog(this.run, path, env, this.dataDir);
    this.lastEnv = env;
    const proc = this.spawnServer(path, ['app-server', ...catalogArgs(prepared.file)], env);
    const peer = new RpcPeer(proc.stdin, proc.stdout);
    let alive = true;
    let ours = false; // Masthead stopped it (dispose)
    let started = false;
    const server: Server = {
      peer,
      kill: () => {
        ours = true;
        proc.kill();
      },
      catalog: prepared.models,
      catalogFile: prepared.file,
      checked: new Map(),
      ownSandbox: new Map(),
    };
    this.current = server;
    proc.onExit((detail, exit) => {
      alive = false;
      if (this.current === server) {
        this.current = null;
        this.server = null;
      }
      // Sessions see the end before any request of theirs fails with it.
      if (!ours && !this.disposed) this.serverEnded({ proc, code: exit?.code ?? null, signal: exit?.signal ?? null, detail }, started);
      peer.close('Codex app-server ended.');
    });
    // Output still on its way from a server that ended (or was replaced) reaches nobody: a thread reopened
    // on the new server has the same id.
    peer.onNotification = (method, params) => {
      if (this.current === server) this.notification(method, params);
    };
    peer.onRequest = (method, params, id) => (this.current === server ? this.request(method, params, id) : Promise.reject(new RpcError(-32000, 'This Codex app-server is no longer used.')));
    const init: InitializeParams = {
      clientInfo: { name: 'masthead', title: 'Masthead', version: VERSION },
      capabilities: { experimentalApi: true, requestAttestation: false },
    };
    try {
      await peer.request('initialize', init);
    } catch (e) {
      if (!alive) throw new Error('Codex stopped while it was starting.');
      throw e;
    }
    peer.notify('initialized');
    if (!alive) throw new Error('Codex stopped while it was starting.');
    started = true;
    return server;
  }

  /**
   * The app-server ended without Masthead asking. Its output is written to Masthead's log only: it can
   * hold any chat's text, so it never goes into a chat. Each session decides what it needs: one that was
   * working or starting waits for a new server, which is started at once (with a back-off); an idle one
   * only reopens its thread when it is next used, and its chat is told nothing.
   */
  private serverEnded(exit: ServerExit, started: boolean): void {
    // One reason per end, asked for now; the restart does not wait for it, the words about this end do.
    const why = this.whyEnded(exit);
    this.lastWhy = why;
    let working = 0;
    if (started) {
      this.sessions.clear();
      for (const s of this.all) {
        const need = s.serverGone(why);
        if (need) this.waiting.add(s);
        if (need === 'working') working++;
      }
    }
    void why.then((reason) => {
      const how = exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`;
      const tail = stripAnsi(exit.detail).trim().slice(-LOG_TAIL_CHARS);
      this.log(`Masthead: the Codex app-server${exit.proc.pid ? ` (pid ${exit.proc.pid})` : ''} ended ${started ? 'unexpectedly' : 'while starting'} (${how}, reason: ${reason}); ${working} agent(s) were working.${tail ? ` Its last output:\n${tail}` : ''}`);
    });
    if (started && this.waiting.size > 0) this.scheduleRestart();
  }

  /**
   * The reason for an end, from CodexOptions.endReason: 'unknown' when it cannot tell, fails, or has not
   * answered within reasonWaitMs of the end.
   */
  private whyEnded(exit: ServerExit): Promise<EndReason> {
    const asked = (async () => {
      try {
        const r = await this.opts.endReason?.(exit);
        return r && Object.hasOwn(ENDED_BECAUSE, r) ? r : 'unknown';
      } catch {
        return 'unknown';
      }
    })();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<EndReason>((resolve) => {
      timer = setTimeout(() => resolve('unknown'), CodexBackend.reasonWaitMs);
      timer.unref?.();
    });
    return Promise.race([asked, late]).finally(() => clearTimeout(timer));
  }

  private scheduleRestart(): void {
    if (this.restartTimer || this.restartRunning || this.disposed) return;
    const now = Date.now();
    this.failures = this.failures.filter((t) => now - t < RESTART_WINDOW_MS);
    this.failures.push(now);
    const delays = this.opts.restartDelaysMs ?? RESTART_DELAYS_MS;
    if (this.failures.length > delays.length) return this.giveUp();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.restart();
    }, delays[this.failures.length - 1]);
  }

  private async restart(): Promise<void> {
    if (this.disposed || this.waiting.size === 0) return;
    this.restartRunning = true;
    try {
      await this.ensureServer(this.lastEnv ?? this.env);
    } catch (e) {
      const msg = e instanceof CodexCliError ? `${e.message} Its output:\n${stripAnsi(e.detail).trim().slice(-LOG_TAIL_CHARS)}` : (e as Error).message;
      this.log(`Masthead: the Codex app-server could not be started again: ${msg}`);
      this.restartRunning = false;
      return this.scheduleRestart();
    }
    this.restartRunning = false;
    const ready = [...this.waiting];
    this.waiting.clear();
    for (const s of ready) s.reopen();
  }

  private giveUp(): void {
    this.failures = [];
    const gone = [...this.waiting];
    this.waiting.clear();
    void this.lastWhy.then((reason) => {
      const why = ENDED_BECAUSE[reason];
      const text = `Codex stopped unexpectedly${why ? ` (${why})` : ''} and kept stopping when Masthead started it again, so Masthead stopped trying. Send a message to try again.`;
      for (const s of gone) s.giveUp(text);
    });
  }

  /** While the app-server is being started again, a session that needs it waits for that instead of failing. */
  joinRestart(s: CodexSession): boolean {
    if (!this.restartTimer && !this.restartRunning) return false;
    this.waiting.add(s);
    return true;
  }

  /** debug prompt-input once per model and catalogue: no Codex team runs with native agent tools. */
  checkModel(server: Server, model: string): Promise<string[]> {
    let p = server.checked.get(model);
    if (!p) {
      const path = this.path();
      p = path ? nativeToolsFor(this.run, path, this.env, server.catalogFile, model) : Promise.reject(new Error('Codex was not found.'));
      server.checked.set(model, p);
      p.catch(() => server.checked.delete(model));
    }
    return p;
  }

  bind(threadId: string, s: CodexSession): void {
    this.sessions.set(threadId, s);
  }
  unbind(s: CodexSession): void {
    this.all.delete(s);
    this.waiting.delete(s);
    for (const [k, v] of this.sessions) if (v === s) this.sessions.delete(k);
  }

  private notification(method: string, params: any): void {
    if (method === 'account/rateLimits/updated') {
      for (const s of this.all) s.rateLimits(params?.rateLimits);
      return;
    }
    const threadId: string | undefined = params?.threadId ?? params?.thread?.id;
    if (!threadId) return;
    const s = this.sessions.get(threadId);
    if (s) s.notification(method, params);
    else for (const x of this.all) x.foreignThread(threadId, method, params);
  }

  private async request(method: string, params: any, id: number | string): Promise<unknown> {
    const s = params?.threadId ? this.sessions.get(params.threadId) : undefined;
    if (!s) {
      if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null };
      throw new RpcError(-32601, `no Masthead session for ${method}`);
    }
    return s.serverRequest(method, params, id);
  }
}

interface Pending {
  id: string | null; // null: a note from the adapter itself, not a runtime message
  input: UserInput[];
}

/** Input given to the running turn in one request (turn/start or turn/steer), with the client id Codex records it under. */
interface Sent {
  clientId: string | null;
  msgs: Pending[];
}

/**
 * Said to an agent whose turn the app-server's end cut off, in the words of the restart handling
 * (core/conversation.ts afterRestart), when its new turn starts.
 */
const CARRY_ON = '[You were cut off mid-turn because Codex stopped; Masthead started it again. Check where you were, and whether a command you started finished, before you carry on.]';
/** Said instead when Codex's record shows the cut-off turn had finished: only its result was lost. */
const FINISHED = '[Codex stopped just after your last turn finished, so its result did not reach Masthead; Masthead started it again. Give that result again, without redoing the work.]';
/** Put before a message Codex did not keep when it stopped (it may still have acted on it). */
const SENT_AGAIN = '[Codex stopped before you answered the message below, so it is sent again. You may have started on it already: check before repeating work.]';

/** One agent: one Codex thread. */
export class CodexSession implements Session {
  threadId: string | null = null;
  private effort: Effort;
  private model: string;
  private closed = false;
  private quiet = false;
  private ready = false;
  /** Waiting for a thread: the first messages. */
  private early: Pending[] = [];
  /** For the next turn. */
  private queue: Pending[] = [];
  private turnId: string | null = null;
  private starting = false;
  /** Messages sent while turn/start was on its way: steered once the turn id is known. */
  private forCurrent: Pending[] = [];
  private consumed: string[] = [];
  private finalText = '';
  private lastText = '';
  private interruptPending = false;
  /** Stop was asked for the current turn: if the app-server ends before it takes, the turn still ends as stopped. */
  private stopAsked = false;
  private drafting: string | null = null; // item id of the draft being shown
  private fileChanges = new Map<string, unknown>();
  /** Commands answered with an acceptForSession Codex did not list, until their item ends (see itemCompleted). */
  private unlistedSession = new Set<string>();
  private asks = new Map<string, AbortController>();
  private usage: { used: number; max: number } | null = null;
  private policed = false;
  private childTurns = new Map<string, string>(); // native sub-agent thread -> its turn
  private tempFiles: string[] = [];
  private endedResolve!: () => void;
  readonly ended: Promise<void> = new Promise((r) => (this.endedResolve = r));
  /** The app-server the thread is open on; requests go there and nowhere else. */
  private on: Server | null = null;
  /** Bumped when that app-server ends: answers still on their way from it are stale. */
  private epoch = 0;
  /** The thread is being opened (first start, or again after the app-server ended). */
  private opening: Promise<void> | null = null;
  /** The app-server ended while this agent was idle: the thread is reopened when it is next needed. */
  private detached = false;
  /**
   * The app-server ended mid-turn: the turn (its id, what it had been given and had consumed), the messages
   * meant for it since (`steer`), and that end's reason. Carried on after the reopen, unless it was stopped.
   */
  private cut: { turnId: string | null; sent: Sent[]; consumed: string[]; steer: Pending[]; why: Promise<EndReason>; stopped: boolean } | null = null;
  /**
   * Messages a stopped turn consumed that Codex does not have (it ended first): written into the thread's
   * history once it is open again, as a message added before Stop is in a healthy turn's; if that fails,
   * they go before the next turn's input.
   */
  private owed: Pending[] = [];
  /** The current turn already carries on a cut-off one: if the app-server ends again, it is not carried on twice. */
  private carriedOn = false;
  /** What the current turn was given, request by request, to see after a reopen what Codex kept. */
  private sent: Sent[] = [];
  /** Tools reported started and not yet finished. */
  private openTools = new Set<string>();
  /** Waiting for the thread to be open (compact() right after open()). */
  private waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  /** Turn ids whose compaction was already reported (a contextCompaction item, or the older thread/compacted). */
  private compactedTurns = new Set<string>();


  constructor(
    private backend: CodexBackend,
    private spec: SessionSpec,
    private ev: SessionEvents,
  ) {
    this.effort = spec.effort;
    this.model = spec.model;
  }

  // ---- start ----

  boot(): void {
    this.open();
  }

  /** Opens the thread on the current app-server, unless that is under way: new, resumed, or again after the server ended. */
  private open(): void {
    if (this.opening || this.closed) return;
    this.detached = false;
    const p = this.openThread(this.epoch).finally(() => {
      if (this.opening === p) this.opening = null;
    });
    this.opening = p;
  }

  private async openThread(epoch: number): Promise<void> {
    const stale = () => this.closed || epoch !== this.epoch;
    let server: Server;
    try {
      server = await this.backend.ensureServer(this.spec.env);
      const found = await this.backend.checkModel(server, this.model);
      if (found.length > 0) throw new Error(`Codex's own sub-agent tools are still offered to ${this.model} (${found.join(', ')}); a Codex team cannot run.`);
    } catch (e) {
      if (stale()) return;
      // The app-server is being started again after an end: wait for that like the others.
      if (this.backend.joinRestart(this)) return void (this.opening = null);
      return this.fail(this.backend.plain(e));
    }
    if (stale()) return;
    // A thread this session already had (the app-server ended since) is reopened like a resumed one.
    const reopen = this.threadId !== null;
    const resumeId = this.threadId ?? this.spec.resume;
    const common = { model: this.model, cwd: this.spec.cwd, developerInstructions: this.spec.instructions, config: (await this.config(server)) as ThreadStartParams['config'], ...this.permissions() };
    if (stale()) return;
    /** Client ids of the messages Codex kept in the thread's latest turns; null when it cannot tell. */
    let kept: Set<string> | null = null;
    /** Codex's record shows the cut-off turn completed (only its result was lost). */
    let finished = false;
    let threadId: string;
    try {
      const check = this.spec.beforeOpen?.();
      if (check) await check;
      if (stale()) return;
      let thread: ThreadStartResponse['thread'];
      if (resumeId) {
        // After a cut-off turn, the latest turn tells which of the messages sent to it Codex kept (seen on
        // codex 0.172: the cut-off turn comes back "interrupted" with every user message it had recorded,
        // steered ones too, but only in the "full" view: "summary", the default, shows the first one only).
        const page = this.cut ? { initialTurnsPage: { limit: 1, sortDirection: 'desc' as const, itemsView: 'full' as const } } : {};
        const params: ThreadResumeParams = { threadId: resumeId, ...common, excludeTurns: true, ...page };
        const r = (await server.peer.request('thread/resume', params)) as ThreadResumeResponse;
        thread = r.thread;
        if (stale()) return this.leave(server, thread.id);
        if (this.cut) {
          kept = keptClientIds(r.initialTurnsPage);
          finished = turnCompleted(r.initialTurnsPage, this.cut.turnId);
        }
        // A thread keeps the sandbox it last had (a turn's override included), and resume cannot change
        // it (codex 0.172). So the sandbox this mode gives a new thread is learned and, where it differs,
        // sent with every turn: a chat never runs wider than its mode says, also after a reopen.
        const reported: SandboxPolicy | null = r.sandbox ?? null;
        const wanted = await this.wantedSandbox(server, common);
        if (stale()) return this.leave(server, thread.id);
        if (!wanted) {
          if (reported?.type === 'dangerFullAccess' || !reported) {
            this.leave(server, thread.id);
            return this.fail('This chat\'s Codex thread may still have full access, and Masthead cannot tell which sandbox the permission mode "inherit" should give it, so it was not resumed. Pick another permission mode in Settings, or start a new chat.');
          }
          this.threadSandbox = reported;
        } else {
          this.threadSandbox = wanted;
          if (!sameSandbox(wanted, reported)) this.sandboxOverridden = true;
        }
      } else {
        const params: ThreadStartParams = {
          ...common,
          dynamicTools: this.spec.tools.map((t) => ({ type: 'function' as const, name: t.name, description: t.description, inputSchema: t.input as any })),
        };
        const r = (await server.peer.request('thread/start', params)) as ThreadStartResponse;
        thread = r.thread;
        if (stale()) return this.leave(server, thread.id);
        this.threadSandbox = r.sandbox ?? null;
      }
      threadId = thread.id;
      this.threadId = threadId;
      this.on = server;
      this.backend.bind(threadId, this);
    } catch (e) {
      if (stale()) return;
      const msg = (e as Error).message;
      return this.fail(msg, !reopen && this.spec.resume !== undefined && /no rollout found|not found|no such thread|unknown thread/i.test(msg));
    }
    // Before anything can be sent on the thread (it is not ready yet, so messages wait): the carry-on waits
    // for that end's reason (asked for at the end, so mostly known by now), and a stopped turn's messages
    // go into the thread's history.
    const reason = this.cut && !this.cut.stopped ? await this.cut.why : 'unknown';
    if (stale()) return this.leave(server, threadId);
    if (this.cut?.stopped) {
      const cut = this.cut;
      this.cut = null;
      // What Codex lost of the turn (runtime messages only, not Masthead's own notes), then what came for it since.
      this.owed.push(...lostOf(cut.sent, kept).flatMap((x) => x.msgs.filter((m) => m.id)), ...cut.steer);
    }
    if (this.owed.length > 0) await this.recordOwed();
    if (stale()) return this.leave(server, threadId);
    this.ready = true;
    if (!reopen) this.ev.sessionStarted(threadId);
    for (const w of this.waiters.splice(0)) w.resolve();
    if (this.cut) return this.carryOn(kept, finished, reason);
    const first = this.early.splice(0);
    if (first.length > 0) this.startTurn(first);
  }

  /**
   * Writes what a stopped turn owes into the thread's history with no turn (thread/inject_items; seen on
   * codex 0.172: the model sees it in later turns, also after the app-server is started again). What cannot
   * be written (an image, an older Codex, the server ending meanwhile) goes before the next turn's input.
   */
  private async recordOwed(): Promise<void> {
    const owed = this.owed.splice(0);
    const items = owed.map((m) => rawUserMessage(m.input));
    if (items.some((i) => i === null)) return void this.owed.unshift(...owed);
    try {
      await this.request('thread/inject_items', { threadId: this.threadId!, items } satisfies ThreadInjectItemsParams);
    } catch {
      this.owed.unshift(...owed);
    }
  }

  /** A thread opened by an attempt that is no longer wanted (closed, or its server ended): let it go. */
  private leave(server: Server, threadId: string): void {
    if (this.closed) void server.peer.request('thread/unsubscribe', { threadId }).catch(() => {});
  }

  /** Resolves once the thread is open (opening it again if the app-server ended while the agent was idle). */
  private untilOpen(): Promise<void> {
    if (this.ready) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error('The session is not open.'));
    if (this.detached) this.open();
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  /**
   * Per-thread config. Codex's own extras Masthead has no screen for are off for every agent (goals,
   * generated images, its multi-agent feature as a second lock behind the catalogue). A lean agent also
   * skips the person's MCP servers and ChatGPT apps.
   */
  private async config(server: Server): Promise<Record<string, unknown>> {
    const c: Record<string, unknown> = { 'features.goals': false, 'features.image_generation': false, 'features.multi_agent': false, 'features.multi_agent_v2': false };
    if (!this.spec.lean) return c;
    c['features.apps'] = false;
    try {
      const r: any = await server.peer.request('config/read', { cwd: this.spec.cwd });
      const servers = r?.config?.mcp_servers;
      if (servers && typeof servers === 'object') for (const name of Object.keys(servers)) c[`mcp_servers.${name}.enabled`] = false;
    } catch {
      // Without the list the person's servers stay on; the agent still works.
    }
    return c;
  }

  /**
   * Approvals always reach Masthead (approvalsReviewer "user"), except with bypass, where nothing asks.
   * inherit keeps the person's own policy and sandbox.
   */
  private permissions(mode = this.spec.permissionMode): Partial<ThreadStartParams> {
    switch (mode) {
      case 'bypassPermissions':
        return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
      case 'default':
        return { approvalPolicy: 'untrusted', sandbox: 'workspace-write', approvalsReviewer: 'user' };
      case 'acceptEdits':
      case 'auto':
        return { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'user' };
      default:
        return { approvalsReviewer: 'user' };
    }
  }

  /**
   * A compaction asked for with compact(). Codex 0.172 runs it as a turn of its own (turn/started, a
   * contextCompaction item, turn/completed; seen live, without a thread/compacted notification), so that
   * turn is recognised by being the first to start after the request and reported only as `compacted`.
   */
  private compacting: { turnId: string | null; resolve: () => void; reject: (e: Error) => void } | null = null;

  private endCompaction(error?: string): void {
    const c = this.compacting;
    if (!c) return;
    this.compacting = null;
    this.ev.activity?.(undefined);
    // Codex ran it as a turn of its own (its rollout counts it): so does Masthead, failed or not.
    if (c.turnId) this.ev.turnCounted?.();
    if (error) c.reject(new Error(error));
    else {
      this.ev.compacted?.();
      c.resolve();
    }
  }

  /**
   * Compacts the thread. A session opened only for this (a finished helper, by the team's tidying) has no
   * thread yet when open() returns, nor one whose app-server ended while it was idle: it waits for the
   * thread to be open first.
   */
  async compact(): Promise<void> {
    if (this.closed) throw new Error('The session is not open.');
    if (!this.ready) await this.untilOpen();
    if (this.closed || !this.threadId) throw new Error('The session is not open.');
    if (this.turnId || this.starting || this.compacting || this.cut) throw new Error('The session is busy.');
    return new Promise<void>((resolve, reject) => {
      this.compacting = { turnId: null, resolve, reject };
      this.request('thread/compact/start', { threadId: this.threadId }).catch((e: Error) => this.endCompaction(e.message || 'Compaction could not start.'));
    });
  }

  private fail(failure: string, sessionMissing = false): void {
    this.endCompaction(failure);
    for (const w of this.waiters.splice(0)) w.reject(new Error(failure));
    if (this.closed || this.quiet) return;
    this.closed = true;
    this.backend.unbind(this);
    this.ev.exited(sessionMissing ? { failure, sessionMissing: true } : { failure });
    this.endedResolve();
  }

  // ---- Session ----

  send(id: string, content: Content): void | Promise<void> {
    if (this.closed) return;
    const m: Pending = { id, input: this.toInput(content) };
    if (!this.ready) {
      // Before the thread is open, also while it is opened again after the app-server ended: a message
      // for a cut-off turn joins it (it would have been steered in), else it waits for the next turn.
      if (this.cut && !this.cut.stopped) this.cut.steer.push(m);
      else this.early.push(m);
      if (this.detached) this.open();
    } else if (this.compacting) this.queue.push(m); // sent when the compaction ends
    else if (this.turnId) {
      // The turn id can arrive before the start reply. Send earlier queued messages first.
      for (const queued of this.forCurrent.splice(0)) void this.steer(queued);
      return this.steer(m);
    } else if (this.starting) this.forCurrent.push(m);
    else this.startTurn([m]);
  }

  async interrupt(): Promise<void> {
    if (this.closed) return;
    // Stopped while waiting to carry on after the app-server ended: the cut-off turn ends here.
    if (this.cut) return this.stopCut();
    if (this.turnId) {
      this.stopAsked = true;
      await this.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }).catch(() => {});
    } else if (this.starting) {
      this.stopAsked = true;
      this.interruptPending = true;
    }
  }

  /**
   * Stop for a turn the app-server's end cut off (asked for before the end or after it): Stop wins. The turn
   * ends as interrupted, with no notice and no carry-on, and consumed what it would have in a healthy turn
   * stopped then: what it was given and the messages sent to it since. The session still waits for the
   * app-server: once the thread is open again, what Codex does not have of those goes into its history
   * (openThread), and messages for a next turn start it, as after a healthy Stop.
   */
  private stopCut(): void {
    const cut = this.cut;
    if (!cut || cut.stopped || this.closed || this.quiet) return;
    cut.stopped = true;
    this.ev.activity?.(undefined);
    const consumed = [...new Set([...cut.consumed, ...cut.steer.flatMap((m) => (m.id ? [m.id] : []))])];
    this.ev.turnEnded({ consumed, text: this.finalText || this.lastText, interrupted: true });
  }

  setEffort(effort: Effort): void {
    this.effort = effort; // sent with the next turn/start
  }

  setModel(model: string): void {
    this.model = model; // sent with the next turn/start
  }

  /**
   * Sent with the next turn/start (it overrides the thread's policy from then on): the approval policy
   * changes; the sandbox stays the session's own (what the thread started with, or after a resume what
   * its mode wants), except that bypass opens it fully. inherit relaunches, and so does leaving bypass
   * when there is no narrower sandbox of the session's own to go back to (unknown, or full access).
   */
  setPermissionMode(mode: string): void {
    if (mode === 'inherit') throw new Error('needs a relaunch');
    const p = this.permissions(mode);
    // Back from full access needs the thread's own sandbox: unknown, or full access itself, means relaunch.
    if (p.sandbox !== 'danger-full-access' && (this.threadSandbox?.type === 'dangerFullAccess' || (this.sandboxOverridden && !this.threadSandbox))) throw new Error('needs a relaunch');
    this.spec = { ...this.spec, permissionMode: mode };
    this.approvals = { approvalPolicy: p.approvalPolicy, approvalsReviewer: p.approvalsReviewer ?? null };
  }

  /**
   * The sandbox a brand-new thread gets in this mode. Bypass: full access; default/acceptEdits/auto: the
   * workspace-write one their sandbox param gives (seen on codex 0.172: no roots, network off). inherit:
   * the person's own config, from an ephemeral probe thread (no turn, no usage, in no thread list; it
   * stays loaded in the app-server until it ends, so it is done once per process and cwd). null: unknown.
   */
  private wantedSandbox(server: Server, common: Partial<ThreadStartParams>): Promise<SandboxPolicy | null> {
    const sandbox = this.permissions().sandbox;
    if (sandbox === 'danger-full-access') return Promise.resolve({ type: 'dangerFullAccess' });
    if (sandbox === 'workspace-write') return Promise.resolve({ type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false });
    const cwd = this.spec.cwd;
    let own = server.ownSandbox.get(cwd);
    if (!own) {
      own = (async () => {
        try {
          const check = this.spec.beforeOpen?.();
          if (check) await check;
          const probe = (await server.peer.request('thread/start', { cwd, config: common.config, ephemeral: true } satisfies ThreadStartParams)) as ThreadStartResponse;
          void server.peer.request('thread/unsubscribe', { threadId: probe.thread.id }).catch(() => {});
          return probe.sandbox ?? null;
        } catch {
          return null; // an older Codex without ephemeral threads
        }
      })();
      server.ownSandbox.set(cwd, own);
    }
    return own;
  }

  /** The thread's sandbox: as reported at start, or after a resume the one its mode wants. For turn/start overrides. */
  private threadSandbox: SandboxPolicy | null = null;
  /** An approval policy changed since launch (setPermissionMode). */
  private approvals: Pick<TurnStartParams, 'approvalPolicy' | 'approvalsReviewer'> | null = null;

  /**
   * What turn/start overrides: a changed approval policy, and the sandbox when it must differ from the
   * thread's: fully open under bypass, or a workspace-write sandbox that also lets the agent write in
   * its folders outside cwd (SessionSpec.dirs, its scratch folder). Nothing when nothing changed.
   * A read-only thread (the person's own setting) is never widened, so it cannot write in its scratch
   * folder, though its prompt (built before the sandbox is known) still names it.
   */
  private turnOverrides(): Partial<TurnStartParams> {
    // sandboxOverridden: a sandbox has been (or must be) sent; it sticks, so it is sent on every turn.
    const out: Partial<TurnStartParams> = { ...(this.approvals ?? {}) };
    const sb = this.threadSandbox;
    if (this.approvals && this.spec.permissionMode === 'bypassPermissions') {
      out.sandboxPolicy = { type: 'dangerFullAccess' };
      this.sandboxOverridden = true;
    } else if (sb?.type === 'workspaceWrite') {
      const extra = (this.spec.dirs ?? []).filter((d) => !sb.writableRoots.includes(d));
      if (extra.length || this.sandboxOverridden) out.sandboxPolicy = { ...sb, writableRoots: [...sb.writableRoots, ...extra] };
    } else if (sb && this.sandboxOverridden) {
      // An override sticks on the thread: put back (or keep putting) the sandbox it should have.
      out.sandboxPolicy = sb;
    }
    return out;
  }

  /** A sandbox override has been sent (full access under bypass): every later turn sends the sandbox again. */
  private sandboxOverridden = false;

  close(how: 'graceful' | 'now'): void {
    if (this.closed) return;
    const turn = this.turnId;
    this.endCompaction('The session was closed.');
    for (const w of this.waiters.splice(0)) w.reject(new Error('The session was closed.'));
    this.closed = true;
    this.quiet = true;
    for (const a of this.asks.values()) a.abort();
    this.asks.clear();
    // Not open on a running app-server (it ended, or the thread is still being opened): nothing to tell it.
    const threadId = this.ready ? this.threadId : null;
    this.backend.unbind(this);
    if (threadId) {
      const stop = how === 'now' && turn ? this.request('turn/interrupt', { threadId, turnId: turn }).catch(() => {}) : Promise.resolve();
      void stop.then(() => this.request('thread/unsubscribe', { threadId }).catch(() => {})).finally(() => this.endedResolve());
    } else this.endedResolve();
    this.cleanTemp();
  }

  async contextUsage(): Promise<{ used: number; max: number }> {
    return this.usage ?? { used: 0, max: 0 };
  }

  // ---- from the backend ----

  /** The backend is shutting down: no more events. */
  silence(): void {
    this.endCompaction('Codex was shut down.');
    for (const w of this.waiters.splice(0)) w.reject(new Error('Codex was shut down.'));
    this.quiet = true;
    this.closed = true;
    this.cleanTemp();
    this.endedResolve();
  }

  /**
   * The app-server ended under this session without Masthead asking. Open approvals are dropped (their
   * cards go; Codex asks again if the agent tries again) and tools still running are closed. Returns what
   * the session needs: 'working' (a turn was running: it is carried on once the thread is reopened),
   * 'starting' (its thread was being opened, or it has messages waiting), or null: it was idle, its chat is
   * told nothing and its thread is reopened when it is next used.
   */
  serverGone(why: Promise<EndReason>): 'working' | 'starting' | null {
    if (this.closed || this.quiet) return null;
    this.epoch++;
    this.ready = false;
    this.on = null;
    this.opening = null;
    for (const a of this.asks.values()) a.abort();
    this.asks.clear();
    this.draftEnd();
    this.endCompaction('Codex stopped during the compaction.');
    if (this.turnId || this.starting) {
      this.closeTools();
      const stop = this.stopAsked;
      if (this.carriedOn && !stop) {
        // It ended again during the turn that carried the first one on: not carried on twice.
        this.fail('Codex stopped again while this agent was working, so Masthead did not ask it to carry on a second time. Send it a message to carry on.');
        return null;
      }
      // Messages waiting to be steered in belong to the turn; those for the next turn wait for it, in order.
      this.cut = { turnId: this.turnId, sent: this.sent, consumed: this.consumed, steer: [...this.forCurrent], why, stopped: false };
      this.early = [...this.queue, ...this.early];
      this.sent = [];
      this.consumed = [];
      this.forCurrent = [];
      this.queue = [];
      this.turnId = null;
      this.starting = false;
      this.interruptPending = false;
      this.stopAsked = false;
      if (stop) {
        // Stop was asked for before the end and had not taken yet: it still wins (after this pass over
        // every session, so nothing the runtime does then reaches an app-server that has ended).
        queueMicrotask(() => this.stopCut());
        return 'starting';
      }
      this.ev.activity?.('Codex stopped; starting it again');
      return 'working';
    }
    // It ended again before the cut-off turn was carried on (or a stopped one was written into its thread).
    if (this.cut) return this.cut.stopped ? 'starting' : 'working';
    // Messages that waited for a compaction go out once the thread is open again.
    this.early = [...this.queue, ...this.early];
    this.queue = [];
    if (!this.threadId || this.early.length > 0 || this.waiters.length > 0 || this.owed.length > 0) return 'starting';
    this.detached = true;
    return null;
  }

  /** The app-server runs again: open the thread on it (and carry on a cut-off turn). */
  reopen(): void {
    if (this.closed) return;
    this.open();
  }

  /** The app-server could not be started again: a session that waited for it ends with this. */
  giveUp(failure: string): void {
    if (this.closed) return;
    // Nobody waits on it (a stopped turn, or messages already counted): its thread is reopened when next needed.
    if (!(this.cut && !this.cut.stopped) && this.early.length === 0 && this.waiters.length === 0) {
      this.detached = true;
      return;
    }
    this.cut = null;
    this.ev.activity?.(undefined);
    this.fail(failure);
  }

  /**
   * The new turn for a turn the app-server's end cut off. The agent is told it was cut off when anything of
   * that turn reached Codex; whatever Codex did not keep (by its client id; everything when it cannot tell)
   * is sent again with a note that it may have been acted on already. Messages that came meanwhile follow.
   * The new turn reports the cut-off turn's consumed ids too, so to the runtime it is one turn.
   */
  private carryOn(kept: Set<string> | null, finished: boolean, reason: EndReason): void {
    const cut = this.cut!;
    this.cut = null;
    this.ev.activity?.(undefined);
    const why = ENDED_BECAUSE[reason];
    this.ev.notice?.(`Codex stopped unexpectedly${why ? ` (${why})` : ''} while this agent was working. It is running again, and the agent was asked to carry on.`);
    const lost = lostOf(cut.sent, kept);
    const reached = cut.sent.some((x) => !lost.includes(x));
    const msgs: Pending[] = [];
    if (reached) msgs.push({ id: null, input: [textInput(finished ? FINISHED : CARRY_ON)] });
    for (const x of lost) msgs.push({ id: null, input: [textInput(SENT_AGAIN)] }, ...x.msgs);
    msgs.push(...cut.steer, ...this.early.splice(0));
    // Nothing had been given to the turn and nothing waits (it cannot normally happen): the turn just ends.
    if (msgs.length === 0) return void this.ev.turnEnded({ consumed: cut.consumed, text: this.finalText || this.lastText, interrupted: true });
    this.carriedOn = true;
    this.startTurn(msgs, cut.consumed);
  }

  /** Tools still shown as running when the app-server ended: they will not finish. */
  private closeTools(): void {
    for (const id of this.openTools) this.ev.toolFinished({ id, result: 'Codex stopped before this finished.', isError: true });
    this.openTools.clear();
  }

  rateLimits(snap: RateLimitSnapshot | undefined): void {
    if (this.quiet || !snap) return;
    for (const [which, w] of [['primary', snap.primary], ['secondary', snap.secondary]] as const) {
      if (!w) continue;
      const reached = snap.rateLimitReachedType != null || w.usedPercent >= 100;
      const status: RateLimitNotice['status'] = reached && w.usedPercent >= 100 ? 'rejected' : reached || w.usedPercent >= 80 ? 'allowed_warning' : 'allowed';
      const span = w.windowDurationMins ? `${w.windowDurationMins}m` : which;
      this.ev.rateLimit({ status, type: `${snap.limitId ?? 'codex'}:${span}`, utilization: w.usedPercent / 100, ...(w.resetsAt != null ? { resetsAt: w.resetsAt } : {}) });
    }
  }

  /** A notification for a thread that is not ours: maybe a native sub-agent this agent started. */
  foreignThread(threadId: string, method: string, params: any): void {
    if (!this.childTurns.has(threadId)) return;
    if (method === 'turn/started' && params?.turn?.id) {
      this.childTurns.set(threadId, params.turn.id);
      void this.request('turn/interrupt', { threadId, turnId: params.turn.id }).catch(() => {});
    }
  }

  notification(method: string, p: any): void {
    if (this.quiet) return;
    if (this.compacting) {
      // Everything of the compaction's own turn stays inside the adapter, except usage.
      if (method === 'turn/started' && !this.compacting.turnId && !this.turnId && !this.starting) return void (this.compacting.turnId = p.turn?.id ?? null);
      const turnOf = p.turnId ?? (method.startsWith('turn/') ? p.turn?.id : undefined);
      if (this.compacting.turnId && turnOf === this.compacting.turnId) {
        if (method === 'turn/completed') {
          const t = p.turn as Turn;
          this.endCompaction(t.status === 'completed' ? undefined : t.error?.message || `Compaction ${t.status}.`);
          return this.next();
        }
        if (method === 'item/started' && p.item?.type === 'contextCompaction') this.ev.activity?.('Compacting its context');
        if (method !== 'thread/tokenUsage/updated') return;
      }
      if (method === 'thread/compacted') return; // reported once, by endCompaction
    }
    switch (method) {
      case 'turn/started':
        if (this.starting || p.turn?.id === this.turnId || !this.turnId) {
          if (!this.turnId) this.turnId = p.turn.id;
          this.ev.turnStarted();
        }
        return;
      case 'turn/completed':
        return this.turnCompleted(p.turn as Turn);
      case 'item/started':
        return this.itemStarted(p.item as ThreadItem);
      case 'item/completed':
        return this.itemCompleted(p.item as ThreadItem);
      case 'item/agentMessage/delta':
        return this.delta('text', p.itemId, p.delta);
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        return this.delta('thinking', p.itemId, p.delta);
      case 'thread/tokenUsage/updated': {
        const u = p.tokenUsage;
        const used = u?.last?.totalTokens ?? 0;
        const max = u?.modelContextWindow ?? this.usage?.max ?? 0;
        this.usage = { used, max };
        // The thread's running total, which a resumed thread goes on from (seen live, codex-cli 0.172.0):
        // the runtime counts its growth once (runtime/meter.ts).
        const total = u?.total?.outputTokens;
        this.ev.usage({ context: used, ...(typeof total === 'number' ? { outputTotal: total } : {}) });
        return;
      }
      case 'thread/compacted':
        // Older Codex; 0.172 reports a compaction as a contextCompaction item instead (see itemCompleted).
        return this.compactedIn(p.turnId);
      case 'serverRequest/resolved': {
        const key = String(p.requestId);
        this.asks.get(key)?.abort();
        this.asks.delete(key);
        return;
      }
      default:
        return;
    }
  }

  async serverRequest(method: string, p: any, rpcId: number | string = randomUUID()): Promise<unknown> {
    p = { ...p, __requestId: rpcId };
    switch (method) {
      case 'item/tool/call':
        return this.toolCall(p);
      case 'item/commandExecution/requestApproval': {
        const st = commandStanding(p, !this.on?.sessionRuleRefused);
        const a = await this.ask(p, { kind: 'command', toolName: 'shell', input: { command: p.command, cwd: p.cwd }, description: p.reason ?? undefined, canAlways: st.options.length > 0, standing: st.options });
        const chosen = a.decision === 'always' ? st.decisions[a.standing ?? 'thread'] : undefined;
        // Codex says nothing when it refuses an answer it did not list: the command just fails unstarted.
        if (chosen === 'acceptForSession' && st.unlisted && typeof p.itemId === 'string') this.unlistedSession.add(p.itemId);
        const decision: CommandExecutionRequestApprovalResponse['decision'] = a.decision === 'deny' ? 'decline' : chosen ?? 'accept';
        return { decision } satisfies CommandExecutionRequestApprovalResponse;
      }
      case 'item/fileChange/requestApproval': {
        const changes = this.fileChanges.get(p.itemId) ?? null;
        const standing = fileStanding(changes, p.grantRoot);
        const a = await this.ask(p, { kind: 'file', toolName: 'apply_patch', input: { changes, grantRoot: p.grantRoot ?? null }, description: p.reason ?? undefined, canAlways: standing.length > 0, standing });
        return { decision: a.decision === 'deny' ? 'decline' : a.decision === 'always' && standing.length ? 'acceptForSession' : 'accept' } satisfies FileChangeRequestApprovalResponse;
      }
      case 'item/permissions/requestApproval': {
        // Allow once only: what a session-wide grant would cover could not be said plainly.
        const a = await this.ask(p, { kind: 'tool', toolName: 'permissions', input: p.permissions, description: p.reason ?? undefined, canAlways: false });
        const granted = a.decision === 'deny' ? {} : { ...(p.permissions?.network ? { network: p.permissions.network } : {}), ...(p.permissions?.fileSystem ? { fileSystem: p.permissions.fileSystem } : {}) };
        return { permissions: granted, scope: 'turn' } satisfies PermissionsRequestApprovalResponse;
      }
      case 'item/tool/requestUserInput': {
        const qs: Array<{ id: string; header: string; question: string; options: Array<{ label: string; description?: string }> | null }> = p.questions ?? [];
        if (!this.spec.canAskPerson) return { answers: {} } satisfies ToolRequestUserInputResponse;
        const questions: Question[] = qs.map((q) => ({ question: q.question, header: q.header, options: (q.options ?? []).map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })), multiSelect: false }));
        const a = await this.ask(p, { kind: 'question', toolName: 'request_user_input', input: { questions: qs }, canAlways: false, questions });
        const answers: ToolRequestUserInputResponse['answers'] = {};
        if (a.decision !== 'deny') for (const q of qs) {
          const ans = a.answers?.[q.question];
          if (ans !== undefined) answers[q.id] = { answers: [ans] };
        }
        return { answers } satisfies ToolRequestUserInputResponse;
      }
      case 'mcpServer/elicitation/request':
        return { action: 'decline', content: null, _meta: null };
      default:
        throw new RpcError(-32601, `Masthead does not handle ${method}`);
    }
  }

  /** Codex compacted the thread by itself, within a turn: shown like Claude Code's own compactions, once per turn. */
  private compactedIn(turnId: string | undefined): void {
    if (turnId) {
      if (this.compactedTurns.has(turnId)) return;
      this.compactedTurns.add(turnId);
    }
    this.ev.activity?.(undefined);
    this.ev.compacted?.();
  }

  // ---- turns ----

  /** `carried`: the consumed ids of a turn the app-server's end cut off, which this turn carries on. */
  private startTurn(msgs: Pending[], carried?: string[]): void {
    if (this.closed || !this.threadId) return;
    // What a stopped turn owes the thread and could not be written into it goes first (already consumed).
    const owed = this.owed.splice(0);
    const input = [...owed, ...msgs];
    this.starting = true;
    this.stopAsked = false;
    this.consumed = [...new Set([...(carried ?? []), ...msgs.flatMap((m) => (m.id ? [m.id] : []))])];
    if (!carried) {
      this.finalText = '';
      this.lastText = '';
      this.carriedOn = false;
    }
    this.policed = false;
    // Use a fresh id when sending consumed messages again. It identifies this request in the rollout if
    // the server ends before a Stop takes effect, without reusing an id from the earlier request.
    const messageId = input.find((m) => m.id)?.id ?? null;
    const clientId = messageId && (carried || owed.length > 0) ? randomUUID() : messageId;
    this.sent = [{ clientId, msgs: input }];
    const epoch = this.epoch;
    const params: TurnStartParams = {
      threadId: this.threadId,
      input: input.flatMap((m) => m.input),
      model: this.model,
      effort: this.effort,
      ...this.turnOverrides(),
      ...(clientId ? { clientUserMessageId: clientId } : {}),
    };
    this.request<TurnStartResponse>('turn/start', params).then(
      (r) => {
        if (this.closed || epoch !== this.epoch) return;
        this.turnId = r.turn.id;
        this.starting = false;
        if (this.interruptPending) {
          this.interruptPending = false;
          void this.interrupt();
        }
        for (const m of this.forCurrent.splice(0)) void this.steer(m);
      },
      (e: Error) => {
        if (epoch !== this.epoch) return; // the app-server ended: serverGone() took the turn over
        this.starting = false;
        if (this.closed) return;
        const ids = this.consumed;
        this.consumed = [];
        this.ev.turnEnded({ consumed: ids, text: '', error: e.message, interrupted: false });
        this.next();
      },
    );
  }

  private async steer(m: Pending): Promise<void> {
    const turnId = this.turnId;
    if (!turnId || !this.threadId) return void this.queue.push(m);
    const params: TurnSteerParams = { threadId: this.threadId, expectedTurnId: turnId, input: m.input, ...(m.id ? { clientUserMessageId: m.id } : {}) };
    if (m.id) this.consumed.push(m.id); // counted now, so a turn that ends meanwhile cannot drop it
    const sent: Sent = { clientId: m.id, msgs: [m] };
    this.sent.push(sent);
    const epoch = this.epoch;
    try {
      await this.request('turn/steer', params);
    } catch {
      // The app-server ended: the message is part of the cut-off turn, and sent again if Codex did not keep it.
      if (epoch !== this.epoch) return;
      // The turn ended first, or it cannot be steered: the message opens the next turn instead.
      this.sent = this.sent.filter((x) => x !== sent);
      if (m.id) this.consumed = this.consumed.filter((x) => x !== m.id);
      if (this.turnId === turnId || this.turnId === null) {
        if (this.turnId === null && !this.starting) this.startTurn([m]);
        else this.queue.push(m);
      } else this.queue.push(m);
    }
  }

  private turnCompleted(turn: Turn): void {
    if (this.turnId && turn.id !== this.turnId) return;
    this.draftEnd();
    const consumed = this.consumed;
    this.consumed = [];
    this.sent = [];
    this.carriedOn = false;
    this.stopAsked = false;
    this.turnId = null;
    this.starting = false;
    const text = this.finalText || this.lastText;
    if (turn.status === 'interrupted') this.ev.turnEnded({ consumed, text, interrupted: true });
    else if (turn.status === 'failed') {
      const info = turn.error?.codexErrorInfo as unknown;
      const key = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : undefined;
      const apiError = key === 'usageLimitExceeded' || key === 'rateLimitExceeded' ? 'rate_limit' : key;
      this.ev.turnEnded({ consumed, text, error: turn.error?.message || 'The turn failed.', ...(apiError ? { apiError } : {}), interrupted: false });
    } else this.ev.turnEnded({ consumed, text, interrupted: false });
    this.next();
  }

  private next(): void {
    if (this.closed || this.queue.length === 0) return;
    this.startTurn(this.queue.splice(0));
  }

  // ---- items ----

  private delta(kind: 'text' | 'thinking', itemId: string, append: string): void {
    if (typeof append !== 'string' || !append) return;
    if (this.drafting !== itemId) {
      if (this.drafting) this.ev.draft(null);
      this.drafting = itemId;
      this.ev.draft({ kind, append: '' });
    }
    this.ev.draft({ kind, append });
  }

  private draftEnd(): void {
    if (this.drafting) {
      this.drafting = null;
      this.ev.draft(null);
    }
  }

  private toolStarted(t: { id: string; name: string; input: unknown }): void {
    this.openTools.add(t.id);
    this.ev.toolStarted(t);
  }

  private toolFinished(t: { id: string; result: string; isError: boolean; images?: ImagePart[] }): void {
    this.openTools.delete(t.id);
    this.ev.toolFinished(t);
  }

  private itemStarted(item: ThreadItem): void {
    const it = item as any;
    switch (it.type) {
      case 'contextCompaction':
        return this.ev.activity?.('Compacting its context');
      case 'commandExecution':
        return this.toolStarted({ id: it.id, name: 'shell', input: { command: it.command, cwd: it.cwd } });
      case 'fileChange':
        this.fileChanges.set(it.id, it.changes);
        return this.toolStarted({ id: it.id, name: 'apply_patch', input: { changes: it.changes } });
      case 'mcpToolCall':
        return this.toolStarted({ id: it.id, name: `mcp__${it.server}__${it.tool}`, input: it.arguments });
      case 'dynamicToolCall':
        return this.toolStarted({ id: it.id, name: it.namespace ? `${it.namespace}.${it.tool}` : it.tool, input: it.arguments });
      case 'webSearch':
        return this.toolStarted({ id: it.id, name: 'web_search', input: { query: it.query } });
      case 'imageView':
        return this.toolStarted({ id: it.id, name: 'view_image', input: { path: it.path } });
      case 'collabAgentToolCall':
      case 'subAgentActivity':
        return this.police(it);
      default:
        return;
    }
  }

  private itemCompleted(item: ThreadItem): void {
    const it = item as any;
    switch (it.type) {
      case 'agentMessage': {
        if (this.drafting === it.id) this.draftEnd();
        const text = typeof it.text === 'string' ? it.text : '';
        if (!text.trim()) return;
        this.lastText = text;
        if (it.phase === 'final_answer') this.finalText = text;
        this.ev.text(text);
        return;
      }
      case 'reasoning': {
        if (this.drafting === it.id) this.draftEnd();
        const text = [...(it.summary ?? []), ...(it.summary?.length ? [] : (it.content ?? []))].join('\n').trim();
        if (text) this.ev.thinking(text);
        return;
      }
      case 'commandExecution':
        if (this.unlistedSession.delete(it.id) && it.status === 'failed' && it.processId == null && it.exitCode == null) {
          // Codex refused "don't ask again" (it sends nothing but this): never offered again until it restarts.
          if (this.on) this.on.sessionRuleRefused = true;
          this.ev.notice?.('Codex did not accept “don’t ask again” for that command, so it did not run. Until Codex restarts, Masthead asks about each command.');
        }
        return this.toolFinished({ id: it.id, result: clip(it.aggregatedOutput ?? (it.status === 'declined' ? 'Declined.' : '')), isError: it.status !== 'completed' || (it.exitCode ?? 0) !== 0 });
      case 'fileChange': {
        this.fileChanges.delete(it.id);
        const lines = (it.changes ?? []).map((c: { path: string; kind: unknown }) => `${typeof c.kind === 'string' ? c.kind : (c.kind as { type?: string })?.type ?? 'update'} ${c.path}`);
        return this.toolFinished({ id: it.id, result: lines.join('\n') || String(it.status), isError: it.status !== 'completed' });
      }
      case 'mcpToolCall': {
        const parts = mcpContent(it.result?.content);
        return this.toolFinished({ id: it.id, result: clip(it.error?.message ?? parts.text), isError: !!it.error || it.status === 'failed', ...(parts.images.length ? { images: parts.images } : {}) });
      }
      case 'dynamicToolCall': {
        const parts = dynamicContent(it.contentItems);
        return this.toolFinished({ id: it.id, result: clip(parts.text), isError: it.success === false, ...(parts.images.length ? { images: parts.images } : {}) });
      }
      case 'webSearch':
      case 'imageView':
        return this.toolFinished({ id: it.id, result: '', isError: false });
      case 'contextCompaction':
        return this.compactedIn(this.turnId ?? undefined);
      default:
        return;
    }
  }

  /**
   * The fallback behind the catalogue switch: should Codex ever start one of its own sub-agents, stop it
   * and the turn, and tell the agent to use Masthead's spawn_agent. (Codex sends no approval request for
   * these, so they cannot be declined.)
   */
  private police(it: any): void {
    if (it.type === 'subAgentActivity' && it.kind !== 'started') return;
    if (it.agentThreadId) this.childTurns.set(it.agentThreadId, '');
    for (const t of it.receiverThreadIds ?? []) this.childTurns.set(t, '');
    if (this.policed) return;
    this.policed = true;
    this.ev.activity?.("Stopped one of Codex's own sub-agents");
    this.queue.push({ id: null, input: [textInput("(Masthead: Codex's own sub-agent tools are not available in this team. Use spawn_agent and send_message instead.)")] });
    void this.interrupt();
  }

  private async toolCall(p: { tool: string; namespace: string | null; arguments: unknown }): Promise<DynamicToolCallResponse> {
    const tool = this.spec.tools.find((t) => t.name === p.tool);
    if (!tool) return { contentItems: [{ type: 'inputText', text: `Error: no tool named ${p.tool}` }], success: false };
    try {
      const text = await tool.run(p.arguments ?? {});
      return { contentItems: [{ type: 'inputText', text }], success: !text.startsWith('Error:') };
    } catch (e) {
      return { contentItems: [{ type: 'inputText', text: `Error: ${(e as Error).message}` }], success: false };
    }
  }

  private ask(p: { turnId?: string }, a: Omit<PermissionAsk, 'signal'>): Promise<PermissionAnswer> {
    // An approval can arrive before the turn/start reply. Its turn id is enough to steer a deny note.
    if (this.starting && !this.turnId && p.turnId) this.turnId = p.turnId;
    const ctl = new AbortController();
    const key = String((p as { __requestId?: unknown }).__requestId ?? randomUUID());
    this.asks.set(key, ctl);
    return this.ev.askPermission({ ...a, signal: ctl.signal }).finally(() => this.asks.delete(key));
  }

  // ---- helpers ----

  /** A request on the app-server the thread is open on; never starts one (a thread must be reopened first). */
  private request<T = any>(method: string, params: unknown): Promise<T> {
    const on = this.on;
    return on ? on.peer.request<T>(method, params) : Promise.reject(new Error('Codex is not running for this agent.'));
  }

  private toInput(content: Content): UserInput[] {
    if (typeof content === 'string') return [textInput(content)];
    const out: UserInput[] = [];
    for (const part of content) {
      if (part.type === 'text') out.push(textInput(part.text));
      else {
        const ext = part.mediaType.split('/')[1] ?? 'png';
        const dir = join(tmpdir(), `masthead-codex-${process.getuid?.() ?? 'user'}`, 'images');
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = join(dir, `${randomUUID()}.${ext}`);
        writeFileSync(file, Buffer.from(part.data, 'base64'), { mode: 0o600 });
        this.tempFiles.push(file);
        out.push({ type: 'localImage', path: file });
      }
    }
    return out;
  }

  private cleanTemp(): void {
    // Images stay until the session closes: Codex reads them when the turn runs.
    for (const f of this.tempFiles.splice(0)) void import('node:fs').then((fs) => fs.rm(f, { force: true }, () => {}));
  }
}

/** What of a cut-off turn's input Codex did not keep (by client id; everything with one when it cannot tell). */
function lostOf(sent: Sent[], kept: Set<string> | null): Sent[] {
  return sent.filter((x) => x.clientId !== null && (kept === null || !kept.has(x.clientId)));
}

/** Codex's record of turn `turnId` (in a page of the latest turns) says it completed. */
function turnCompleted(page: TurnsPage | null | undefined, turnId: string | null): boolean {
  return !!turnId && Array.isArray(page?.data) && page.data.some((t) => t.id === turnId && t.status === 'completed');
}

/** A user message as a raw Responses API item for thread/inject_items; null when it holds an image. */
function rawUserMessage(input: UserInput[]): unknown | null {
  const content: Array<{ type: 'input_text'; text: string }> = [];
  for (const i of input) {
    if (i.type !== 'text') return null;
    content.push({ type: 'input_text', text: i.text });
  }
  return { type: 'message', role: 'user', content };
}

/** Client ids of the user messages in a page of a thread's latest turns; null when there is no page (cannot tell). */
function keptClientIds(page: TurnsPage | null | undefined): Set<string> | null {
  if (!page || !Array.isArray(page.data)) return null;
  const ids = new Set<string>();
  for (const turn of page.data) for (const item of turn.items ?? []) if (item.type === 'userMessage' && item.clientId) ids.add(item.clientId);
  return ids;
}

/** Terminal colour, cursor and title codes (ended by BEL or ESC \\), for Masthead's log. */
export function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
    .replace(/\x1b[\]PX^_][\s\S]*?(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[ -\/]*[0-~]/g, '')
    .replace(/\x1b/g, '');
}

function textInput(text: string): UserInput {
  return { type: 'text', text, text_elements: [] };
}

function clip(text: string): string {
  return text.length <= TOOL_RESULT_LIMIT ? text : `${text.slice(0, TOOL_RESULT_LIMIT)}\n… (${text.length - TOOL_RESULT_LIMIT} more characters not shown)`;
}

function dataUrlImage(url: string): ImagePart | null {
  const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/.exec(url);
  return m ? { type: 'image', mediaType: m[1] as ImagePart['mediaType'], data: m[2]! } : null;
}

function dynamicContent(items: unknown): { text: string; images: ImagePart[] } {
  const texts: string[] = [];
  const images: ImagePart[] = [];
  for (const c of Array.isArray(items) ? items : []) {
    if (c?.type === 'inputText') texts.push(String(c.text ?? ''));
    else if (c?.type === 'inputImage') {
      const img = dataUrlImage(String(c.imageUrl ?? ''));
      if (img) images.push(img);
      texts.push('[image]');
    }
  }
  return { text: texts.join('\n'), images };
}

function mcpContent(items: unknown): { text: string; images: ImagePart[] } {
  const texts: string[] = [];
  const images: ImagePart[] = [];
  for (const c of Array.isArray(items) ? items : []) {
    if (c?.type === 'text') texts.push(String(c.text ?? ''));
    else if (c?.type === 'image' && typeof c.data === 'string' && /^image\/(png|jpeg|gif|webp)$/.test(c.mimeType)) {
      images.push({ type: 'image', mediaType: c.mimeType, data: c.data });
      texts.push('[image]');
    } else texts.push(`[${String(c?.type)}]`);
  }
  return { text: texts.join('\n'), images };
}

/** Whether two sandbox policies are the same (writable roots in any order). */
export function sameSandbox(a: SandboxPolicy | null, b: SandboxPolicy | null): boolean {
  if (!a || !b) return a === b;
  const norm = (p: SandboxPolicy) => JSON.stringify(p.type === 'workspaceWrite' ? { ...p, writableRoots: [...p.writableRoots].sort() } : p, Object.keys(p).sort());
  return a.type === b.type && norm(a) === norm(b);
}
