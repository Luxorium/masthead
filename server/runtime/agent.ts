import { scratchEnv, type AgentScratch } from '../service/scratch.js';
import { markLegacyUsage, UsageMeter, type Meter } from './meter.js';
import { randomUUID } from 'node:crypto';
import { exitReason } from '../backends/exitreason.js';
import type { query } from '@anthropic-ai/claude-agent-sdk';
import {
  capEffort,
  displayName,
  findTier,
  type AgentInfo,
  type AgentStatus,
  type Draft,
  type Effort,
  type ImageAttachment,
  type Item,
  type NewItem,
  type RateLimitNotice,
  type Settings,
  type TierSpec,
} from '../../shared/protocol.js';
import { ClaudeBackend } from '../backends/claude/session.js';
import type { Backend, Content, PermissionAnswer, PermissionAsk, Session, SessionEvents, ToolDef, TurnResult, UsageUpdate, ProcessScope, ScopeOutcome } from '../backends/types.js';
import { toolLine } from '../../shared/toolline.js';
import { effortHeader, systemAppend } from '../core/prompts.js';
import { SlotCancelled, type Scheduler } from '../core/scheduler.js';

export type { Content } from '../backends/types.js';

/** What an agent needs from the conversation that owns it. */
export interface AgentHost {
  readonly cwd: string;
  /** Whether `text` starts with a command this agent's program runs; nothing is put in front of such a message. */
  isCommand?(agent: Agent, text: string): boolean;
  readonly scheduler: Scheduler;
  settings(): Settings;
  claudePath(): string | null;
  parentName(agent: Agent): string | null;
  /** The team tools for this agent, bound to it. */
  tools(agent: Agent): ToolDef[];
  agentChanged(agent: Agent): void;
  itemChanged(agent: Agent, item: Item): void;
  draftChanged(agent: Agent, draft: Draft | null): void;
  rateLimit(notice: RateLimitNotice): void;
  askPermission(agent: Agent, ask: PermissionAsk): Promise<PermissionAnswer>;
  /** A turn finished and no further input is queued for the agent. */
  turnEnded(agent: Agent, outcome: TurnOutcome): void;
  /**
   * The backend process went away without being asked to. `outOfMemory`: the out-of-memory killer ended it.
   * `brief`: what reports and archives say instead of `message` (which may carry the person's steps).
   */
  processLost(agent: Agent, message: string, usageLimit?: UsageLimit, outOfMemory?: boolean, brief?: string): void;
  /**
   * The agent's background commands have all ended, its last turn is over and the backend did not
   * start a new turn within a short grace time. A host that kept the agent waiting for that work
   * should now end it as usual.
   */
  backgroundIdle?(agent: Agent): void;
  /** One of the agent's background commands ended (the set shrank): a `wait_for_news` ends early. */
  backgroundEnded?(agent: Agent): void;
  /**
   * A notice from a helper's backend (Codex was started again under it): the person also sees it in the
   * main chat, with the helper's name.
   */
  helperNotice?(agent: Agent, text: string): void;
  /** Stores an image from a tool result; optional until the blob store is wired. */
  storeImage?(agent: Agent, data: string, mediaType: string): { ref: unknown } | { error: string };
  /** The conversation's scratch folder (its TMPDIR); undefined when there is none. */
  scratchDir?(agent: Agent): AgentScratch | string | undefined;
  /** Linux service: the group the agent's next process runs in (service/scopes.ts); undefined elsewhere. */
  processScope?(agent: Agent): ProcessScope | undefined;
  /** The agent ended: what its programs left running goes too. */
  processesEnded?(agent: Agent): void;
  /** The backend to run this agent on. Undefined: the agent fails with a neutral not-found error (tests use `query`). */
  backend?(agent: Agent): Backend | undefined;
  beforeLaunch?(agent: Agent, signal: AbortSignal): { cwd: string; answer?: Promise<boolean> };
  /** Why this agent's program cannot be used now: the person's sentence (with what to do) and a short one for agents. */
  backendProblem?(agent: Agent): { person: string; agents: string } | undefined;
  /** Starts a Claude Code session in the default backend. Only tests set this. */
  query?: typeof query;
  /** The memory window to launch this agent's program with (SessionSpec.memoryWindow); undefined: its own. */
  memoryWindow?(agent: Agent): number | undefined;
}

/** The usage limit stopped the agent. `resetsAt` is when it lifts, in ms since the epoch, if known. */
export interface UsageLimit {
  resetsAt?: number;
  /** Background commands were running and were stopped with the process. */
  backgroundStopped?: true;
}

export interface TurnOutcome {
  /** What the agent said since it last took up work: the final text of every turn in that run, oldest first. */
  text: string;
  error?: string;
  interrupted: boolean;
  /**
   * Set when the turn failed because the usage limit was reached. The messages it never answered are
   * kept by the agent and sent again, first, with the next deliver().
   */
  usageLimit?: UsageLimit;
}

interface CompactResult {
  ok: boolean;
  error?: string;
  /** What agents reading the tidy history see in place of a person-facing error. */
  brief?: string;
}

/** A message the runtime sent or will send: its id comes back in a turn's consumed ids. */
interface Msg {
  id: string;
  content: Content;
}

const TOOL_RESULT_LIMIT = 12_000;
const DRAFT_INTERVAL_MS = 70;
/** A run's outcome keeps at most this many turn texts and this many characters, newest first. */
const RUN_TEXT_TURNS = 8;
const RUN_TEXT_CHARS = 60_000;
/** A turn text at least this long is a full answer: the run's outcome starts at the last one (see runText). */
const FULL_ANSWER_CHARS = 400;
/**
 * How long to wait, after the last background command ends, for the turn the backend starts by
 * itself to tell the agent about it. In a real run (Claude Code 2.1.331) system/init followed the
 * empty background_tasks_changed within 0.1 s.
 */
export const BACKGROUND_GRACE_MS = 3_000;
/** The backends' names for a shell call that can be moved to the background (Claude Code's Bash and PowerShell). */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

export function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… (${text.length - limit} more characters not shown)`;
}

/** One line describing a tool call, for the team list. */
export function describeTool(name: string, input: unknown): string {
  const line = toolLine(name, input, true);
  const text = line.target ? `${line.verb} ${line.target}` : line.verb;
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}

/**
 * One member of the team: the runtime around one backend session (backends/types.ts), and the app's
 * view of it. Backend-neutral: everything specific to Claude Code is in backends/claude/.
 *
 * The session is long-lived and fed messages while the agent works. Each message carries an id; a
 * turn's result names the ids it consumed, and the agent counts as finished with its turn only once
 * nothing it was sent is still unanswered. A finished or stopped agent has no session; sending to it
 * opens a new one that resumes the same backend session.
 */
export class Agent {
  sessionId: string | null;
  /** Whether it still owes its parent a report when it next finishes. */
  owesReport: boolean;
  /** What it said in its most recent run of turns (see `runTexts`). */
  lastText = '';

  private session: Session | null = null;
  private starting = false;
  private folderReview: AbortController | null = null;
  /** Messages accepted before a session exists. */
  private backlog: Msg[] = [];
  /** Ids of messages sent to the session that no finished turn has consumed yet. */
  private unanswered = new Set<string>();
  /** The first message of a brand-new session; kept until the session exists. */
  private seed: Content | null;
  private closing = false;
  /** Settles when the current process has fully exited; a resume waits for it. */
  private exited: Promise<void> | null = null;
  /** The running totals its program last reported, so a resumed session's are counted once (meter.ts). */
  private meter: UsageMeter;
  private openTools = new Map<string, Item & { kind: 'tool' }>();
  private draft: Draft | null = null;
  private draftTimer: NodeJS.Timeout | null = null;
  /**
   * Final texts of the turns that ended while more input was still unanswered. A message that lands
   * as a turn ends makes Claude Code run one more turn; its text (often only "Noted") must not
   * replace the work of the turn before it. So the outcome of a run is every turn's final text since
   * the agent last took up work, oldest first, and this list empties when the run's outcome is sent.
   */
  private runTexts: string[] = [];
  /** Per entry of runTexts: whether that turn answered a message it was sent (see runText). */
  private runAnswers: boolean[] = [];
  /**
   * Bumped by end() and dispose(). A start that was waiting for a slot or for the old process to exit
   * checks it, so an agent stopped meanwhile is never launched (`closing` cannot tell: it stays true
   * for a finished agent that is legitimately being resumed).
   */
  private generation = 0;
  /** Everything put into the current process's input, so it can be sent again to a fresh session. */
  private sent: Msg[] = [];
  /** The session the current process was asked to resume, if any. */
  private resumedFrom: string | null = null;
  /** Whether a fresh session was already tried after a missing one; there is never a second try. */
  private freshRetried = false;
  /**
   * Background commands (and other non-ambient tasks) the current process reports as running, from
   * its latest system/background_tasks_changed. That message carries the full set each time; the
   * set is per process, so it empties whenever a process starts or ends.
   */
  private background = new Set<string>();
  private idleTimer: NodeJS.Timeout | null = null;
  /** Runs while a turn has ended with messages unanswered and the turn for them has not started (see stallCheck). */
  private stallTimer: NodeJS.Timeout | null = null;
  /**
   * How long a turn may end with messages still unanswered before the backend starts the turn for them.
   * Past it they count as answered and the run ends, so an agent can never show working for ever.
   * A property so tests can shorten it.
   */
  static unansweredGraceMs = 60_000;
  /** A shell call older than this is moved to the background when the person writes (Session.yieldTool). A property so tests can shorten it. */
  static yieldShellAfterMs = 10_000;
  static compactionTimeoutMs = 5 * 60_000;
  /** Between the first sign of a turn (init, stream, assistant) and its result. */
  private inTurn = false;
  /** The autoEffort setting the current process's tools were built with. */
  private launchedAutoEffort: boolean | null = null;
  /** The effort the agent was last told (launch prompt or a message header); null when it is not told any. */
  private toldEffort: Effort | null = null;
  /** The permission mode the running session has (launched with, or changed to since). */
  private permissionMode: string | null = null;
  /** Settings changed in a way the running process cannot take; relaunch it before its next turn. */
  private stale = false;
  /** The latest rate-limit notice of each window this process reported. */
  private limits = new Map<string, RateLimitNotice>();
  /**
   * Messages a usage-limit turn or loss never answered, kept as content so they do not count as
   * busy, and sent again (under new ids) before the next message. end() and dispose() drop them.
   */
  private held: Content[] = [];
  /** This process hit the usage limit; its later results only repeat that and are not reported. */
  private limited = false;
  /** The usage limit this process last reported. */
  private lastLimit: UsageLimit | null = null;
  /** Whether older turn texts of the current run were dropped (see addRunText). */
  private runTextsCut = false;
  /** When the model's current step began (a turn started, or a tool returned): wall clock, for `wait_for_news`. */
  private stepAt = 0;
  /** Gave its slot back while only waiting (see park()); asks for it again before it works. */
  private parkedNow = false;
  /** A request for the slot back, while one is under way. */
  private reclaiming: Promise<boolean> | null = null;

  constructor(
    readonly info: AgentInfo,
    private host: AgentHost,
    opts: { sessionId?: string | null; owesReport?: boolean; seed?: Content | null; meter?: Meter | null } = {},
  ) {
    this.sessionId = opts.sessionId ?? null;
    this.owesReport = opts.owesReport ?? false;
    this.seed = opts.seed ?? null;
    // meter: undefined for a new agent; null for one saved before 0.3.0 (its figures were summed per process).
    this.meter = new UsageMeter(opts.meter === undefined ? {} : opts.meter, this.sessionId);
    if (opts.meter === null) markLegacyUsage(info.usage, info.backend);
  }

  /** The program's running totals to store with the agent (meter.ts); undefined while it holds a pre-0.3.0 figure. */
  get meterStored(): Meter | undefined {
    return this.meter.stored;
  }

  get id(): string {
    return this.info.id;
  }
  get name(): string {
    return this.info.name;
  }
  get tier() {
    return this.info.tier;
  }
  /** The agent nobody started (with team profiles its tier id is not always 'lead'). */
  get isLead(): boolean {
    return this.info.parentId === null;
  }
  get status(): AgentStatus {
    return this.info.status;
  }
  get live(): boolean {
    return this.info.status === 'queued' || this.info.status === 'running' || this.info.status === 'waiting';
  }
  get hasProcess(): boolean {
    return this.session !== null;
  }
  /** The task of an agent whose session has not started yet. */
  get pendingSeed(): string | null {
    return !this.sessionId && typeof this.seed === 'string' ? this.seed : null;
  }
  /** True while Claude Code runs commands it put in the background for this agent. */
  get hasBackgroundWork(): boolean {
    return this.background.size > 0;
  }
  /** When the model's current step began (wall clock): anything delivered later has not been read yet. */
  get stepSince(): number {
    return this.stepAt;
  }
  /** Waiting without holding its slot (see park()). */
  get parked(): boolean {
    return this.parkedNow;
  }
  /** True while something it was sent has not been answered by a finished turn. */
  get busy(): boolean {
    return this.unanswered.size > 0 || this.starting;
  }

  setStatus(status: AgentStatus, error?: string): void {
    const changed = this.info.status !== status || this.info.error !== error;
    if (this.info.status !== status || (status !== 'running' && this.info.activity !== undefined)) this.info.activitySince = Date.now();
    this.info.status = status;
    this.info.error = error;
    if (status !== 'running') this.info.activity = undefined;
    if (status === 'done' || status === 'failed' || status === 'stopped') this.info.endedAt = Date.now();
    else this.info.endedAt = undefined;
    if (changed) this.host.agentChanged(this);
  }

  addItem(item: NewItem): Item {
    const full = { id: item.id ?? randomUUID(), ts: Date.now(), ...item } as Item;
    if (full.kind === 'text' || full.kind === 'thinking' || full.kind === 'tool') this.info.lastOutputAt = full.ts;
    this.host.itemChanged(this, full);
    return full;
  }

  /** Starts a new agent on its task. */
  start(): void {
    this.ensureProcess();
  }

  /** Sends a message into the session, starting or resuming it if needed. */
  deliver(content: Content): void | Promise<void> {
    if (this.compactRun) {
      // Compacting: the message waits until it has finished (compact() sends it then). A finished agent
      // given work meanwhile shows it is about to work, not done.
      this.backlog.push(this.userMessage(content));
      if (!this.live) this.setStatus('queued');
      return;
    }
    if (this.parkedNow) {
      // It gave its slot back while waiting: the message waits until it has one again, then goes the usual way.
      this.backlog.push(this.userMessage(content));
      void this.reclaimPlace().then((ok) => {
        if (ok) this.flushBacklog();
      });
      return;
    }
    this.limited = false;
    const between = this.unanswered.size === 0 && !this.inTurn && !this.hasBackgroundWork;
    // Held messages go first. They exist only when the process that got them is gone (see `held`).
    // Once after a restart: whether the programs it had left running were kept or stopped (on the first message).
    const contents = [...this.held.splice(0), content];
    const line = this.restartLine;
    this.restartLine = null;
    if (line) contents[0] = typeof contents[0] === 'string' ? `${line}\n\n${contents[0]}` : [{ type: 'text', text: line }, ...contents[0]!];
    const msgs = contents.map((c) => this.userMessage(c));
    if (this.stale && this.session && !this.closing && between) {
      // Between turns: let the old process exit and resume the same session with the new settings.
      // ensureProcess keeps the slot (the scheduler sees the same agent) and waits for the exit.
      this.stale = false;
      this.closing = true;
      this.session.close('graceful');
      this.backlog.push(...msgs);
      this.ensureProcess();
      return;
    }
    if (this.session && !this.closing) {
      // Every message goes the same way, so none can sit in the backlog of a live process. A backend that
      // cannot take a message during a turn gets it when the turn ends (still unanswered meanwhile).
      let delivery: void | Promise<void> = undefined;
      for (const m of msgs) {
        this.sent.push(m);
        if (this.inTurn && !this.midTurnDelivery) this.afterTurn.push(m);
        else delivery = this.session.send(m.id, m.content);
      }
      if (this.info.status !== 'running') this.setStatus('running');
      return delivery;
    } else {
      this.backlog.push(...msgs);
      this.ensureProcess();
    }
  }

  /** Forgets the messages kept from a usage-limit stop, as when the person stops the agent. */
  dropHeld(): void {
    this.held = [];
  }

  static imageContent(text: string, images: ImageAttachment[] | undefined): Content {
    if (!images?.length) return text;
    return [...images.map((img) => ({ type: 'image' as const, mediaType: img.mediaType, data: img.data })), { type: 'text' as const, text }];
  }

  private userMessage(content: Content): Msg {
    // The program recognizes a command only as the message's first word.
    const first = typeof content === 'string' ? content : content.find((p) => p.type === 'text')?.text ?? '';
    const command = this.host.isCommand?.(this, first);
    // After a compaction, once: who it is and what it owes (the summary may have dropped it).
    if (this.compactNote && !command) {
      const note = this.compactNote;
      this.compactNote = null;
      content = typeof content === 'string' ? `${note}\n\n${content}` : [{ type: 'text', text: `${note}\n\n` }, ...content];
    }
    // Say the effort only when it changed since the agent was last told (e.g. reset to low after work).
    if (!command && this.toldEffort !== null && this.toldEffort !== this.info.effort) {
      this.toldEffort = this.info.effort;
      const head = effortHeader(this.info.effort);
      content = typeof content === 'string' ? head + content : [{ type: 'text', text: head }, ...content];
    }
    const id = randomUUID();
    this.unanswered.add(id);
    return { id, content };
  }

  private ensureProcess(): void {
    if (this.starting || (this.session && !this.closing)) return;
    this.starting = true;
    const generation = this.generation;
    let granted = false;
    const owner = this.info.parentId ?? this.info.convId;
    const slot = this.host.scheduler.acquire(this.tier, this.id, owner).then(() => {
      granted = true;
    });
    // Only show "queued" when the slot is not free right away.
    queueMicrotask(() => {
      if (!granted && this.starting && generation === this.generation && !this.compactRun) this.setStatus('queued');
    });
    slot
      .then(() => {
        // Its last process is still finishing (a clean end lets a running turn complete): it is not done
        // any more, it waits for that process to exit before resuming the session.
        if (this.exited && !this.live && generation === this.generation && this.starting && !this.compactRun) this.setStatus('queued');
        return this.exited ?? undefined;
      })
      .then(
      () => {
        if (generation !== this.generation) {
          // Ended while waiting: the slot was granted (often in the same pass that freed it) after
          // end() had nothing left to cancel. Give it back unless a newer start now holds it.
          if (!this.starting && !this.session) this.host.scheduler.release(this.tier, this.id);
          return;
        }
        try {
          this.launch();
        } catch (e) {
          this.starting = false;
          this.session = null;
          this.unanswered.clear();
          this.backlog = [];
          this.host.scheduler.release(this.tier, this.id);
          this.host.processLost(this, (e as Error)?.message || String(e));
        }
      },
      (e) => {
        if (generation !== this.generation) return;
        this.starting = false;
        if (!(e instanceof SlotCancelled)) this.host.processLost(this, String(e));
      },
      );
  }

  private backendFor(): Backend | null {
    const chosen = this.host.backend?.(this);
    if (chosen) return chosen;
    // Tests drive Claude Code's adapter with a stand-in for the SDK's query().
    if (this.host.query) return new ClaudeBackend({ path: this.host.claudePath(), query: this.host.query });
    return null;
  }

  /** The tier's entry when the settings mark it unusable (an invalid program name) and the agent runs on it. */
  private markedUnusable(): TierSpec | undefined {
    const marked = findTier(this.host.settings(), this.tier);
    return marked?.unusable && (!this.info.backend || this.info.backend === marked.backend) ? marked : undefined;
  }

  /** Not found, or missing or signed out: the program's own reason when the host knows it (agents get it without the steps). */
  private noBackend(): { person: string; agents: string } {
    const none = 'No agent backend is available: the program this tier runs on was not found on this machine.';
    return this.host.backendProblem?.(this) ?? { person: none, agents: none };
  }

  /**
   * The lead follows its tier's model while the tier stays on the lead's program. A lead whose tier was
   * moved to another program keeps its program and model: its session belongs to that program.
   */
  private followsTierModel(settings: Settings): boolean {
    if (!this.isLead) return false;
    const t = findTier(settings, this.tier);
    return !t || !this.info.backend || t.backend === this.info.backend;
  }

  private launch(): void {
    // A tier the settings mark unusable (e.g. an invalid program name) starts nothing.
    const marked = this.markedUnusable();
    if (marked) {
      this.starting = false;
      this.unanswered.clear();
      this.backlog = [];
      this.host.scheduler.release(this.tier, this.id);
      const reason = `This team's ${marked.label || 'helper'} level can't be used: ${marked.unusable}`;
      this.host.processLost(this, `${reason} Edit the team in settings.`, undefined, false, reason);
      return;
    }
    const backend = this.backendFor();
    if (!backend) {
      this.starting = false;
      this.unanswered.clear();
      this.backlog = [];
      this.host.scheduler.release(this.tier, this.id);
      const why = this.noBackend();
      this.host.processLost(this, why.person, undefined, false, why.agents);
      return;
    }
    const review = this.folderReview ??= new AbortController();
    const check = this.host.beforeLaunch?.(this, review.signal);
    const cwd = check?.cwd ?? this.host.cwd;
    const refusal = 'The agent was not started: the person has not allowed this folder’s settings. Do this work yourself or tell the person.';
    if (check?.answer) {
      // This agent has not started. Let other agents take their slots while a person reviews it.
      this.host.scheduler.release(this.tier, this.id);
      const generation = this.generation;
      if (!this.compactRun) this.setStatus('queued');
      void check.answer.then((trust) => {
        if (generation !== this.generation || review.signal.aborted) return;
        this.starting = false;
        if (trust) this.ensureProcess();
        else {
          this.unanswered.clear();
          this.backlog = [];
          this.host.processLost(this, refusal);
        }
      }, () => {
        if (generation !== this.generation || review.signal.aborted) return;
        this.starting = false;
        this.unanswered.clear();
        this.backlog = [];
        this.host.processLost(this, refusal);
      });
      return;
    }
    const settings = this.host.settings();
    // The lead follows the model in the settings; other agents keep the one they were started with.
    const tier = this.tierSettings(settings);
    if (this.followsTierModel(settings)) this.info.model = tier.model;
    const ceiling = tier.effort;
    this.info.effort = settings.autoEffort ? capEffort(this.info.effort, ceiling) : ceiling;
    // The prompt states this effort (only with automatic effort and more than one level).
    this.toldEffort = settings.autoEffort && backend.caps.efforts.length > 1 ? this.info.effort : null;
    const first = !this.sessionId && this.seed !== null ? [this.userMessage(this.seed)] : [];
    // A session opened only to compact sends nothing yet: what waits goes out after the compaction.
    this.sent = this.compactRun ? [] : [...first, ...this.backlog];
    if (!this.compactRun) this.backlog = [];

    // Lean agents load only Masthead's own tools, not the person's connectors. Never the lead.
    const lean = !this.isLead && tier.lean;
    this.resumedFrom = this.sessionId;
    this.launchedAutoEffort = settings.autoEffort;
    this.permissionMode = settings.permissionMode;
    this.limits.clear();
    this.limited = false;
    this.lastLimit = null;
    this.stale = false;
    this.inTurn = false;
    this.clearBackground();
    this.closing = false;
    this.unparkLocal();

    const scratch = this.host.scratchDir?.(this);
    const tmpDir = typeof scratch === 'string' ? scratch : scratch?.tmp;
    const sharing = typeof scratch === 'object' ? scratch : undefined;
    // A backend with a process per session (Claude Code) runs it in a group of its own where there is one.
    const scope = backend.caps.sessionEnv ? this.host.processScope?.(this) : undefined;
    const memoryWindow = this.host.memoryWindow?.(this);
    this.launchedWindow = memoryWindow;
    let session: Session;
    try {
      session = backend.open(
        {
          ...(this.sessionId ? { resume: this.sessionId } : {}),
          model: this.info.model,
          effort: this.info.effort,
          cwd,
          beforeOpen: () => {
            const fresh = this.host.beforeLaunch?.(this, review.signal);
            if (!fresh) return;
            if (fresh.cwd !== cwd || review.signal.aborted) throw new Error(refusal);
            return fresh.answer?.then((trust) => {
              if (!trust || review.signal.aborted) throw new Error(refusal);
            });
          },
          env: tmpDir && backend.caps.sessionEnv ? scratchEnv(tmpDir) : {},
          ...(tmpDir ? { dirs: [tmpDir, ...(sharing ? [sharing.shared, ...(sharing.legacy ? [sharing.legacy] : [])] : [])] } : {}),
          instructions: systemAppend({ tier: this.tier, name: this.name, parentName: this.host.parentName(this), settings, effort: this.info.effort, tmpDir, sharedDir: sharing?.shared, legacyDir: sharing?.legacy, tmpIsEnv: backend.caps.sessionEnv, caps: { efforts: backend.caps.efforts, background: backend.caps.background, midTurnDelivery: backend.caps.midTurnDelivery } }),
          tools: this.toolsForSession(),
          canAskPerson: this.isLead,
          permissionMode: settings.permissionMode,
          lean,
          ...(scope ? { scope } : {}),
          ...(memoryWindow ? { memoryWindow } : {}),
        },
        this.events(),
      );
    } catch (e) {
      this.starting = false;
      this.unanswered.clear();
      this.host.scheduler.release(this.tier, this.id);
      this.host.processLost(this, (e as Error).message);
      return;
    }
    this.session = session;
    this.backendId = backend.id;
    this.midTurnDelivery = backend.caps.midTurnDelivery;
    this.afterTurn = [];
    for (const m of this.sent) session.send(m.id, m.content);
    this.starting = false;
    if (!this.compactRun) this.setStatus('running');
    const exited = session.ended.then(() => {
      // A session we closed ends here; one that died has already been cleaned up in `exited`.
      if (this.session === session) this.sessionGone();
    });
    this.exited = exited.finally(() => {
      if (this.exited === exited) this.exited = null;
    });
  }

  /** The neutral events of this agent's sessions. */
  private events(): SessionEvents {
    return {
      sessionStarted: (id) => this.onSessionStarted(id),
      turnStarted: () => this.turnStarted(),
      text: (final, isError) => this.addItem(isError ? { kind: 'notice', level: 'error', text: final } : { kind: 'text', text: final }),
      thinking: (text) => this.addItem({ kind: 'thinking', text }),
      draft: (d) => this.onDraft(d),
      toolStarted: (t) => {
        // Backends name Masthead's team tools differently (Claude: mcp__masthead__x; Codex: x); the page
        // and describeTool know the first form, so a bare team tool name is shown in it.
        const name = this.teamTools.has(t.name) ? `mcp__masthead__${t.name}` : t.name;
        const item = this.addItem({ id: `tool-${t.id}`, kind: 'tool', name, input: t.input, done: false }) as Item & { kind: 'tool' };
        this.openTools.set(t.id, item);
        this.setActivity(describeTool(name, t.input));
      },
      toolFinished: (t) => {
        this.stepAt = Date.now(); // the model's next step starts with this result
        const item = this.openTools.get(t.id);
        if (!item) return;
        this.openTools.delete(t.id);
        let result = t.result;
        const refs: unknown[] = [];
        if (t.images?.length && this.host.storeImage) {
          for (const img of t.images) {
            const r = this.host.storeImage(this, img.data, img.mediaType);
            if ('ref' in r) refs.push(r.ref);
            else result = result.replace('[image]', `[image] (not stored: ${r.error})`);
          }
        }
        this.host.itemChanged(this, { ...item, result: clip(result, TOOL_RESULT_LIMIT), isError: t.isError, done: true, ...(refs.length ? { images: refs } : {}) } as Item);
        // The tool is finished; do not go on showing it as what the agent is doing.
        if (this.openTools.size === 0) this.setActivity(undefined);
      },
      turnEnded: (r) => this.handleResult(r),
      rateLimit: (n) => {
        // Said with the program it came from: in a mixed team two programs report their own limits.
        this.host.rateLimit(this.backendId ? { ...n, backend: this.backendId } : n);
        this.limits.set(n.type ?? '', n);
      },
      background: (ids) => this.backgroundChanged(ids),
      usage: (u) => this.onUsage(u),
      exited: (r) => this.onExited(r),
      askPermission: (ask) => this.host.askPermission(this, ask),
      compacted: () => this.addItem({ kind: 'notice', level: 'info', text: 'Earlier context was summarized to free up space.' }),
      activity: (text) => this.setActivity(text),
      notice: (text) => {
        this.addItem({ kind: 'notice', level: 'info', text });
        if (!this.isLead) this.host.helperNotice?.(this, text);
      },
      turnCounted: () => {
        this.info.usage.turns += 1;
        this.host.agentChanged(this);
      },
    };
  }

  /** Whether the current backend takes messages during a turn (BackendCaps.midTurnDelivery). */
  private midTurnDelivery = true;
  /** The id of the backend the current or last session ran on (for its usage notices). */
  private backendId: string | null = null;
  /** Messages kept back until the running turn ends, for a backend without mid-turn delivery. */
  private afterTurn: Msg[] = [];
  /** Names of the team tools given to the current session. */
  private teamTools = new Set<string>();
  private toolsForSession(): ToolDef[] {
    const tools = this.host.tools(this);
    this.teamTools = new Set(tools.map((t) => t.name));
    return tools;
  }

  private onSessionStarted(id: string): void {
    this.freshRetried = false;
    this.meter.sessionStarted(id);
    if (this.sessionId !== id) {
      this.sessionId = id;
      this.seed = null;
      this.host.agentChanged(this);
    }
  }

  /** The agent's tier in the settings' profiles, or the 0.1.x `tiers` view when profiles do not list it. */
  private tierSettings(settings: Settings): { model: string; effort: Effort; lean: boolean } {
    const t = findTier(settings, this.tier);
    if (t) return t;
    const old = settings.tiers[this.tier as keyof Settings['tiers']];
    // A tier no profile lists any more (its profile was deleted): keep what the agent has.
    if (!old) return { model: this.info.model, effort: this.info.effort, lean: false };
    const lean = (settings.leanSubagents && (this.tier === 'sonnet' || this.tier === 'haiku')) || (settings.leanOpus && this.tier === 'opus');
    return { model: old.model, effort: old.effort, lean };
  }

  private onDraft(d: { kind: 'text' | 'thinking'; append: string } | null): void {
    // Sent with the agent's next change, not on its own: drafts stream many times a second.
    if (d?.append) this.info.lastOutputAt = Date.now();
    if (d === null) this.setDraft(null, true);
    else if (d.append === '') {
      // A new text or thinking block.
      this.setActivity(undefined);
      this.setDraft({ kind: d.kind, text: '' }, true);
    } else if (this.draft && this.draft.kind === d.kind) this.setDraft({ kind: d.kind, text: this.draft.text + d.append }, false);
    else this.setDraft({ kind: d.kind, text: d.append }, true);
  }

  private onUsage(u: UsageUpdate): void {
    if (typeof u.output === 'number') this.info.usage.output += u.output;
    if (typeof u.outputTotal === 'number') this.meter.apply(this.info.usage, 'output', u.outputTotal);
    if (typeof u.context === 'number') this.info.usage.context = u.context;
    if (typeof u.costUsd === 'number') this.meter.apply(this.info.usage, 'cost', u.costUsd);
    this.host.agentChanged(this);
  }

  /** Clean-up when the current session has ended, whichever way. */
  private sessionGone(): void {
    // A turn cut off by the end of its process still counts; its cost (sent only at the turn's end) is lost.
    if (this.inTurn) {
      this.info.usage.turns += 1;
      this.info.usage.costPartial = true;
      this.host.agentChanged(this);
    }
    this.session = null;
    this.afterTurn = [];
    if (this.reclaiming) {
      this.generation++;
      this.host.scheduler.cancel(this.tier, this.id);
    }
    this.unparkLocal();
    this.setDraft(null, true);
    this.closeOpenTools();
    this.inTurn = false;
    this.clearBackground();
  }

  /** The session ended without being asked to. */
  private onExited(r: { failure?: string; sessionMissing?: boolean; apiError?: string; outOfMemory?: ScopeOutcome }): void {
    const hadBackground = this.hasBackgroundWork;
    this.sessionGone();
    if (this.closing) return; // we asked it to end
    if (r.sessionMissing && this.resumedFrom && !this.freshRetried) {
      this.startFresh();
      return;
    }
    const failure = r.failure ?? null;
    const usageLimit = this.usageLimitFor(failure ?? '', r.apiError);
    if (usageLimit && hadBackground) usageLimit.backgroundStopped = true;
    if (usageLimit && !this.limited) this.holdUnanswered();
    this.limited = false;
    this.unanswered.clear();
    this.clearRunTexts();
    // Out of memory: said plainly; nothing restarts it (memory is probably still short), a message resumes it.
    if (r.outOfMemory) {
      this.host.processLost(this, `Stopped because it ${exitReason({ outcome: r.outOfMemory }).text}. A message resumes it.`, undefined, true);
      return;
    }
    this.host.processLost(this, failure ?? 'The agent process ended unexpectedly.', usageLimit);
  }

  /** Starts a new session in place of a missing one and sends it what the old one never answered. Tried once. */
  private startFresh(): void {
    this.freshRetried = true;
    const pending = this.sent.filter((m) => this.unanswered.has(m.id));
    this.sessionId = null;
    this.seed = null;
    this.host.agentChanged(this);
    this.addItem({ kind: 'notice', level: 'info', text: 'The earlier session could not be found, so its context is lost. This agent starts fresh.' });
    const note = this.userMessage('(Masthead: your earlier session could not be found, so its context is lost and you are starting fresh. Ask for anything you need to know again.)');
    this.backlog = [note, ...pending, ...this.backlog];
    try {
      this.launch();
    } catch (e) {
      this.session = null;
      this.unanswered.clear();
      this.clearRunTexts();
      this.host.processLost(this, (e as Error)?.message || String(e));
    }
  }

  private handleResult(r: TurnResult): void {
    if (r.empty) return; // a backend notice answered no message and did no model work
    // Messages kept back during the turn (a backend without mid-turn delivery) go out now; they are still
    // unanswered, so the run goes on into the turn they start.
    const later = this.afterTurn.splice(0);
    if (this.session && !this.closing) for (const m of later) this.session.send(m.id, m.content);
    this.inTurn = false;
    this.info.usage.turns += 1;
    this.closeOpenTools();
    this.setDraft(null, true);

    const error = r.error;
    const wasInterrupted = r.interrupted;
    const usageLimit = error && !wasInterrupted ? this.usageLimitFor(error, r.apiError) : undefined;
    if (this.limited) {
      // A result that was already on its way when the process was closed at the limit. Its messages
      // are held already; report it the same way (the conversation treats repeats as one pause).
      this.unanswered.clear();
      this.host.agentChanged(this);
      this.host.turnEnded(this, { text: this.runText(), error, interrupted: false, usageLimit: usageLimit ?? this.lastLimit ?? {} });
      return;
    }
    // A turn of a process being closed (the agent was ended, and a clean end lets a running turn
    // finish): it is no part of any run. What it consumed was sent before the end, and its text must not
    // join the report of the run that resumes the session afterwards.
    if (this.closing) return;
    // The backend names the ids a turn consumed: [] for a turn it started by itself; null when it
    // cannot tell (an older Claude Code), and then everything counts as answered so the agent can
    // never stay busy for ever. A process that dies clears everything anyway.
    if (r.consumed) for (const id of r.consumed) this.unanswered.delete(id);
    else this.unanswered.clear();
    // A turn the backend started by itself ([]: a finished background command) answers no message: its
    // text never replaces the report before it. An older Claude Code that cannot tell (null) counts as answering.
    this.addRunText(r.text, r.consumed === null || r.consumed.length > 0);
    const text = this.runText();
    this.lastText = text || this.lastText;
    this.host.agentChanged(this);

    if (usageLimit) {
      // Report at once even if more input is queued, and close the process: then nothing stays queued
      // inside it and no turn can start by itself during the pause. Messages no turn consumed are
      // held and sent again on the next deliver(), which resumes the session. The message this turn
      // consumed is not re-sent: it is already in the session, with the error.
      // All of this happens before turnEnded: anything the host delivers from inside it must go to
      // the backlog and a new process, never into this one, which is being closed.
      this.holdUnanswered();
      this.unanswered.clear();
      this.limited = true;
      if (this.hasBackgroundWork) usageLimit.backgroundStopped = true;
      this.lastLimit = usageLimit;
      if (this.session && !this.closing) {
        this.closing = true;
        this.session.close('now');
      }
      this.host.turnEnded(this, { text, error, interrupted: false, usageLimit });
      return;
    }
    if (this.unanswered.size > 0) {
      // Another turn follows for input that arrived meanwhile.
      if (error) this.addItem({ kind: 'notice', level: 'error', text: error });
      this.stallCheck();
      return;
    }
    // With background work still running the run is not over: Claude Code starts a turn by itself
    // when it ends, and that turn's outcome carries this turn's text too.
    if (!this.hasBackgroundWork) this.clearRunTexts();
    // Read the real context size while the process is still up (the host may end it right after).
    void this.refreshContext();
    this.host.turnEnded(this, { text, error, interrupted: wasInterrupted });
  }

  /**
   * Whether an error means the usage limit was reached. Conservative: the process must have had a
   * rate_limit_event with status 'rejected' as its latest, and the error must be marked as a rate
   * limit (the assistant message's `error` is 'rate_limit') or say so. A network or tool error has
   * no rejected event behind it, so it never counts.
   */
  private usageLimitFor(error: string, apiError: string | undefined): UsageLimit | undefined {
    const hit = [...this.limits.values()].find((n) => n.status === 'rejected');
    if (!hit) return undefined;
    // resetsAt arrives in seconds (seen: 1796144400).
    if (apiError === 'rate_limit' || /rate[ _]limit|usage limit|limit reached|hit your limit/i.test(error)) {
      return { resetsAt: typeof hit.resetsAt === 'number' ? hit.resetsAt * 1000 : undefined };
    }
    return undefined;
  }

  /** Moves the messages this process was sent and no turn consumed into `held`. */
  private holdUnanswered(): void {
    for (const m of this.sent) if (this.unanswered.has(m.id)) this.held.push(m.content);
  }

  /** Adds a turn's final text to the run, keeping at most RUN_TEXT_TURNS texts and RUN_TEXT_CHARS characters. */
  private addRunText(text: string, answers = true): void {
    if (!text.trim() || this.runTexts[this.runTexts.length - 1] === text) return;
    this.runTexts.push(text);
    this.runAnswers.push(answers);
    let total = this.runTexts.reduce((n, t) => n + t.length, 0);
    while (this.runTexts.length > 1 && (this.runTexts.length > RUN_TEXT_TURNS || total > RUN_TEXT_CHARS)) {
      total -= this.runTexts.shift()!.length;
      this.runAnswers.shift();
      this.runTextsCut = true;
    }
  }

  /**
   * The run's outcome: its turn texts from the last full answer on. A full answer is FULL_ANSWER_CHARS
   * or more from a turn that answered a message it was sent: a later one replaces an earlier one (an
   * agent asked again rewrites its report). Short texts after it ("Noted"), and any text of a turn the
   * backend started by itself (a finished background command), are kept with it, never replace it.
   */
  private runText(): string {
    let from = 0;
    for (let i = this.runTexts.length - 1; i >= 0; i--) {
      if (this.runAnswers[i] && this.runTexts[i]!.length >= FULL_ANSWER_CHARS) {
        from = i;
        break;
      }
    }
    const text = this.runTexts.slice(from).join('\n\n');
    return this.runTextsCut && from === 0 && text ? `(earlier text not shown)\n\n${text}` : text;
  }

  private clearRunTexts(): void {
    this.runTexts = [];
    this.runAnswers = [];
    this.runTextsCut = false;
  }

  private turnStarted(): void {
    // A process being closed may still finish a turn; it says nothing about the agent's state.
    if (this.closing) return;
    // The backend also starts turns by itself, for instance when a background command finishes.
    // Not while the conversation has paused the agent at the usage limit: that state is its own.
    if ((this.info.status === 'idle' || this.info.status === 'waiting') && this.info.pausedUntil === undefined) this.setStatus('running');
    if (!this.inTurn) {
      this.stepAt = Date.now();
      // A turn the backend started by itself while parked (Masthead cannot hold it back): take a slot again.
      if (this.parkedNow && !this.reclaiming) void this.reclaimPlace({ quiet: true });
    }
    this.inTurn = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.clearStall();
  }

  private backgroundChanged(ids: string[]): void {
    const had = this.background.size > 0;
    const ended = [...this.background].some((id) => !ids.includes(id));
    this.background = new Set(ids);
    if (ended) this.host.backgroundEnded?.(this);
    const has = this.background.size > 0;
    if (had !== has) this.host.agentChanged(this);
    if (had && !has) this.checkIdleSoon();
  }

  private clearBackground(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.clearStall();
    this.background.clear();
  }

  private clearStall(): void {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }

  /**
   * A turn ended with messages still unanswered: the backend should start the turn for them at once.
   * If none starts within unansweredGraceMs (a backend that lost them), they count as answered and the
   * run ends as usual.
   */
  private stallCheck(): void {
    this.clearStall();
    const session = this.session;
    if (!session || this.closing) return;
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      if (this.session !== session || this.closing || this.inTurn || this.unanswered.size === 0) return;
      this.unanswered.clear();
      this.addItem({ kind: 'notice', level: 'info', text: 'A message to this agent got no turn of its own; Masthead counts it as answered.' });
      const text = this.runText();
      if (!this.hasBackgroundWork) this.clearRunTexts();
      this.host.turnEnded(this, { text, interrupted: false });
    }, Agent.unansweredGraceMs);
    this.stallTimer.unref?.();
  }

  /**
   * After background work ends, Claude Code normally starts a turn by itself to report it, and that
   * turn's result ends the run. If no turn starts within the grace time, tell the host, so an agent
   * kept waiting for the work never waits for ever.
   */
  private checkIdleSoon(): void {
    if (this.idleTimer || this.hasBackgroundWork || !this.session || this.closing) return;
    const session = this.session;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.session !== session || this.closing || this.inTurn || this.busy || this.hasBackgroundWork) return;
      this.host.backgroundIdle?.(this);
    }, BACKGROUND_GRACE_MS);
    this.idleTimer.unref?.();
  }

  private setActivity(activity: string | undefined): void {
    if (this.info.activity === activity) return;
    this.info.activity = activity;
    this.info.activitySince = Date.now();
    this.host.agentChanged(this);
  }

  private setDraft(draft: Draft | null, now: boolean): void {
    if (draft === null && this.draft === null && !this.draftTimer) return;
    this.draft = draft;
    if (now) {
      if (this.draftTimer) clearTimeout(this.draftTimer);
      this.draftTimer = null;
      this.host.draftChanged(this, this.draft);
    } else if (!this.draftTimer) {
      this.draftTimer = setTimeout(() => {
        this.draftTimer = null;
        this.host.draftChanged(this, this.draft);
      }, DRAFT_INTERVAL_MS);
    }
  }

  currentDraft(): Draft | null {
    return this.draft;
  }

  private closeOpenTools(): void {
    for (const item of this.openTools.values()) this.host.itemChanged(this, { ...item, done: true });
    this.openTools.clear();
  }

  /** Stops the current turn but keeps the session, as the Stop button does for the lead. */
  async interrupt(): Promise<void> {
    if (!this.session || this.info.status !== 'running') return;
    await this.session.interrupt();
  }

  /**
   * Ends the agent's process and gives its slot back. `done` lets the session close cleanly;
   * `stopped` and `failed` end it at once.
   */
  end(status: 'done' | 'failed' | 'stopped', error?: string): void {
    this.host.scheduler.cancel(this.tier, this.id);
    this.generation++;
    this.folderReview?.abort();
    this.folderReview = null;
    this.unparkLocal();
    this.starting = false;
    this.closing = true;
    this.backlog = [];
    this.unanswered.clear();
    this.clearRunTexts();
    this.dropHeld();
    this.limited = false;
    // A clean end lets Claude Code finish on its own; with background commands still running it might
    // wait for them, so then the process is closed at once.
    const kill = status !== 'done' || this.hasBackgroundWork;
    this.clearBackground();
    this.session?.close(kill ? 'now' : 'graceful');
    this.host.processesEnded?.(this);
    this.host.scheduler.release(this.tier, this.id);
    this.setStatus(status, error);
  }

  /** Resolve a restored agent's scope status when it is messaged, not when the chat was loaded. */
  private restartLineValue: string | (() => string | null) | null = null;
  get restartLine(): string | null {
    return typeof this.restartLineValue === 'function' ? this.restartLineValue() : this.restartLineValue;
  }
  set restartLine(line: string | null) {
    this.restartLineValue = line;
  }
  deferRestartLine(line: () => string | null): void {
    this.restartLineValue = line;
  }

  /** Ends the process, if there is one, without changing what the agent's status says. */
  dispose(): void {
    this.host.scheduler.cancel(this.tier, this.id);
    this.generation++;
    this.folderReview?.abort();
    this.folderReview = null;
    this.unparkLocal();
    this.starting = false;
    this.closing = true;
    this.backlog = [];
    this.unanswered.clear();
    this.clearRunTexts();
    this.dropHeld();
    this.limited = false;
    this.clearBackground();
    this.session?.close('now');
    this.host.scheduler.release(this.tier, this.id);
  }

  /**
   * Gives the slot back while the agent only waits (between turns for its helpers or an answer, or inside
   * `wait_for_news`), keeping its process. The conversation decides when; the scheduler may refuse (its tier's
   * parked cap). Every later delivery, and the end of a `wait_for_news`, asks for the slot back first.
   */
  park(): boolean {
    if (this.isLead || !this.session || this.closing || this.starting || this.parkedNow || this.compactRun) return false;
    if (!this.host.scheduler.park(this.tier, this.id)) return false;
    this.parkedNow = true;
    this.info.parked = true;
    this.host.agentChanged(this);
    return true;
  }

  /**
   * Resolves true once the agent holds its slot again (at once if it was not parked), false if it was
   * ended or its tier switched off meanwhile. Shows `queued` while it waits, unless `quiet`.
   */
  reclaimPlace(opts: { quiet?: boolean } = {}): Promise<boolean> {
    if (!this.parkedNow) return Promise.resolve(true);
    if (this.reclaiming) return this.reclaiming;
    const generation = this.generation;
    let granted = false;
    let shown: AgentStatus | null = null;
    const owner = this.info.parentId ?? this.info.convId;
    const run = this.host.scheduler.acquire(this.tier, this.id, owner).then(
      () => {
        granted = true;
        if (this.reclaiming === run) this.reclaiming = null;
        if (generation !== this.generation) {
          // Ended while it waited: give back what was granted unless something newer holds it.
          if (!this.starting && !this.session) this.host.scheduler.release(this.tier, this.id);
          return false;
        }
        this.unparkLocal();
        if (shown !== null && this.info.status === 'queued') this.setStatus(shown === 'waiting' ? 'waiting' : 'running');
        return true;
      },
      (e) => {
        if (this.reclaiming === run) this.reclaiming = null;
        if (generation === this.generation && !(e instanceof SlotCancelled)) this.host.processLost(this, String(e));
        return false;
      },
    );
    this.reclaiming = run;
    if (!opts.quiet) {
      queueMicrotask(() => {
        if (!granted && this.reclaiming === run && generation === this.generation && this.live) {
          shown = this.info.status;
          this.setStatus('queued');
        }
      });
    }
    return run;
  }

  /** Not parked any more (it has its slot again, or it has no process or slot to speak of). */
  private unparkLocal(): void {
    if (!this.parkedNow && this.info.parked === undefined) return;
    this.parkedNow = false;
    this.info.parked = undefined;
    this.host.agentChanged(this);
  }

  /** Sends what waited for the slot, the usual way (as after a compaction). */
  private flushBacklog(): void {
    if (this.backlog.length === 0 || this.parkedNow) return;
    const waiting = this.backlog.splice(0);
    for (const m of waiting) this.unanswered.delete(m.id);
    for (const m of waiting) this.deliver(m.content);
  }

  /**
   * The person wrote to this agent while it may be deep in a shell call, which keeps any message from the
   * model until it returns. A shell call running for Agent.yieldShellAfterMs or more is moved to the
   * background (Session.yieldTool, Claude Code's Ctrl+B): it keeps running and the model reads the message
   * at its next step. A backend without it, or one that refuses, changes nothing: the message waits as before.
   */
  personWrote(): void {
    const session = this.session;
    if (!session?.yieldTool || !this.inTurn || this.closing) return;
    const now = Date.now();
    for (const [id, item] of this.openTools) {
      if (!SHELL_TOOLS.has(item.name) || now - item.ts < Agent.yieldShellAfterMs) continue;
      Promise.resolve()
        .then(() => session.yieldTool!(id))
        .then(
          (moved) => {
            if (moved && this.session === session) this.addItem({ kind: 'notice', level: 'info', text: `Moved the running command to the background so ${displayName(this.name)} could read your message.` });
          },
          () => {},
        );
    }
  }

  /** Changes how hard the agent thinks from its next request on. */
  setEffort(level: Effort): void {
    if (this.info.effort === level) return;
    this.info.effort = level;
    this.host.agentChanged(this);
    const session = this.session;
    if (session) {
      Promise.resolve()
        .then(() => session.setEffort(level))
        .catch(() => {
          // It did not reach the session: relaunch it (same session) before the next turn.
          if (this.session === session) this.stale = true;
        });
    }
  }

  /**
   * Applies changed settings to a running process. Effort takes effect from the next request; the
   * lead's model changes through setModel. A change to automatic effort changes the agent's tools,
   * which are built at launch, so the process is relaunched (same session) before its next turn.
   * An agent without a process needs nothing: launch() reads the settings.
   */
  applySettings(settings: Settings): void {
    if (!this.session || this.closing) return;
    const tier = this.tierSettings(settings);
    const ceiling = tier.effort;
    const effort = settings.autoEffort ? capEffort(this.info.effort, ceiling) : ceiling;
    if (effort !== this.info.effort) this.setEffort(effort);
    if (this.followsTierModel(settings) && tier.model !== this.info.model) {
      const session = this.session;
      this.info.model = tier.model;
      this.host.agentChanged(this);
      if (!session.setModel) this.stale = true;
      else {
        Promise.resolve()
          .then(() => session.setModel!(this.info.model))
          .catch(() => {
            if (this.session === session) this.stale = true;
          });
      }
    }
    if (this.launchedAutoEffort !== null && settings.autoEffort !== this.launchedAutoEffort) this.stale = true;
    // The program's memory window is set at launch only.
    if (this.host.memoryWindow && this.host.memoryWindow(this) !== this.launchedWindow) this.stale = true;
    if (this.permissionMode !== null && settings.permissionMode !== this.permissionMode) {
      const session = this.session;
      const mode = settings.permissionMode;
      this.permissionMode = mode;
      if (!session.setPermissionMode) this.stale = true;
      else {
        // Called at once, so a message delivered right after goes out under the new mode.
        const relaunch = () => {
          if (this.session === session) this.stale = true;
        };
        try {
          Promise.resolve(session.setPermissionMode(mode)).catch(relaunch);
        } catch {
          relaunch();
        }
      }
    }
  }

  /** Set while compact() runs; messages delivered meanwhile wait in the backlog. */
  private compactRun: Promise<CompactResult> | null = null;
  /** The memory window the current process was launched with (AgentHost.memoryWindow). */
  private launchedWindow: number | undefined;
  /** Said once, before the next message, after a compaction that succeeded (compact's `note`). */
  private compactNote: string | null = null;

  /** True while compact() runs. */
  get compacting(): boolean {
    return this.compactRun !== null;
  }

  /**
   * Compacts the agent's memory between pieces of work (the team's "compact" step). It is not a turn:
   * no turnEnded, no turn counted here (a backend that runs it as a turn of its own, as Codex does,
   * counts it with turnCounted), the run text and the report debt untouched, and the status the
   * conversation shows is not changed. An agent without a process has its session resumed quietly
   * (holding a slot meanwhile) and closed again afterwards. Messages delivered meanwhile go out after,
   * led by `note` if the compaction succeeded (who the agent is and what it owes).
   */
  compact(opts: { note?: string } = {}): Promise<CompactResult> {
    if (this.compactRun) return this.compactRun;
    if (this.inTurn || this.unanswered.size > 0 || this.starting) return Promise.resolve({ ok: false, error: 'It is working; it can be compacted once it is idle.' });
    if (!this.sessionId) return Promise.resolve({ ok: true }); // nothing in its memory yet
    const run = this.runCompaction().then((r) => {
      if (r.ok && opts.note) this.compactNote = opts.note;
      return r;
    }).finally(() => {
      this.compactRun = null;
      this.afterCompaction();
    });
    this.compactRun = run;
    return run;
  }

  private async runCompaction(): Promise<CompactResult> {
    // Compacting is work: a parked agent takes its slot back first (quietly: the status stays as it is).
    if (this.parkedNow && !(await this.reclaimPlace({ quiet: true }))) return { ok: false, error: 'It was stopped while waiting for a free place.' };
    const hadProcess = !!this.session && !this.closing;
    if (!hadProcess) {
      // Fail at once when no session can be started, instead of reporting a lost process later.
      const marked = this.markedUnusable();
      if (marked) return { ok: false, error: `This team's ${marked.label || 'helper'} level can't be used: ${marked.unusable}` };
      if (!this.backendFor()) {
        const why = this.noBackend();
        return { ok: false, error: why.person, brief: why.agents };
      }
      this.ensureProcess();
      const end = Date.now() + 60_000;
      while (this.starting && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
      if (this.starting) {
        // No slot came free: give up the request, so it cannot launch later outside the compaction.
        this.host.scheduler.cancel(this.tier, this.id);
        this.generation++;
        this.folderReview?.abort();
        this.folderReview = null;
        this.starting = false;
        return { ok: false, error: 'No free place to run it came up within a minute; try again later.' };
      }
    }
    const session = this.session;
    if (!session || this.closing) return { ok: false, error: 'Its session could not be opened.' };
    if (!session.compact) {
      if (!hadProcess) this.closeQuietly();
      return { ok: false, error: 'This agent program cannot compact its memory.' };
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const compact = async () => {
        await session.compact!();
        await this.refreshContext();
      };
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          if (this.session === session && !this.closing) this.closeQuietly('now');
          reject(new Error('Compaction took more than five minutes.'));
        }, Agent.compactionTimeoutMs);
        timer.unref();
      });
      await Promise.race([compact(), timeout]);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error)?.message || String(e) };
    } finally {
      clearTimeout(timer);
      // Opened only for this, and nobody sent it anything meanwhile: close it again.
      if (!hadProcess && this.backlog.length === 0 && this.session === session && !this.closing) this.closeQuietly();
    }
  }

  /** Sends what waited during a compaction. */
  private afterCompaction(): void {
    if (this.backlog.length === 0) return;
    const waiting = this.backlog.splice(0);
    for (const m of waiting) this.unanswered.delete(m.id);
    for (const m of waiting) this.deliver(m.content);
  }

  /** Ends a process opened only to compact, without touching the agent's status or what it holds. */
  private closeQuietly(how: 'graceful' | 'now' = 'graceful'): void {
    if (!this.session) return;
    this.closing = true;
    this.session.close(how);
    this.host.scheduler.release(this.tier, this.id);
  }

  /** Reads the real size of the context window from Claude Code, when a process is up. */
  async refreshContext(): Promise<void> {
    const session = this.session;
    if (!session?.contextUsage) return;
    try {
      const u = await session.contextUsage();
      if (this.session !== session) return;
      this.info.usage.context = u.used;
      this.info.usage.contextMax = u.max;
      this.host.agentChanged(this);
    } catch {
      // not available; the estimate from the stream stays
    }
  }
}
