import { randomUUID } from 'node:crypto';
import type { Backend, PermissionAnswer, PermissionAsk, ProcessScope, ToolDef } from '../backends/types.js';
import {
  CLAUDE_PROFILE,
  EFFORTS,
  childTierOf,
  findTier,
  modelLabel,
  agentName,
  capEffort,
  effortRank,
  type AgentInfo,
  type BlobRef,
  type CompactFailure,
  type CompactKeep,
  type CompactState,
  type CompactTrigger,
  type ConversationMeta,
  type Draft,
  type Effort,
  type ImageAttachment,
  type Item,
  type OpenAsk,
  type QuestionAnswer,
  type RateLimitNotice,
  type Settings,
  type Tier,
  type TierSpec,
} from '../../shared/protocol.js';
import { Agent, clip, type AgentHost, type TurnOutcome } from '../runtime/agent.js';
import { costFact, storedMeter } from '../runtime/meter.js';
import { backgroundOnly, initial, live, statusOf, step, type AgentState, type Effect, type Event, type StopBy } from './machine.js';
import { messageEnvelope, reportEnvelope } from './prompts.js';
import type { Scheduler } from './scheduler.js';
import type { AgentScratch } from '../service/scratch.js';
import type { StoredConversation } from '../storage/store.js';
import { teamToolDefs, type TeamActions } from './tools.js';
import { MESSAGE_LOOP_LIMIT, MESSAGE_RATE_LIMIT, rememberTeam } from '../settings/settings.js';
import { MessageGuard } from './guard.js';
import { WAIT_MAX_SECONDS, Waits, waitText, type Wake } from './wait.js';
import { ASK_CLOSED, ASK_CLOSED_NOTICE, ASK_SHOWN, ASK_STILL_OPEN, answerMessage, readOpenAsk, readQuestions } from './ask.js';
import { noteMessage, noteNotice } from './approvals.js';
import { HELPER_RETRY_MS, Limiter, TIDY_CHECK_MS, TIDY_HELPERS, TIDY_PARALLEL, compactTokens, historyLines, memoryFull, programWindow, withRun } from './tidy.js';

/** What a conversation needs from the app around it. */
export interface ConversationHost {
  readonly scheduler: Scheduler;
  settings(): Settings;
  claudePath(): string | null;
  agentChanged(conv: Conversation, agent: Agent): void;
  itemChanged(conv: Conversation, agent: Agent, item: Item): void;
  draftChanged(conv: Conversation, agent: Agent, draft: Draft | null): void;
  metaChanged(conv: Conversation): void;
  rateLimit(notice: RateLimitNotice): void;
  askPermission(conv: Conversation, agent: Agent, ask: PermissionAsk): Promise<PermissionAnswer>;
  cancelPermissions(agentId: string): void;
  /**
   * The backend `backendId` (an agent's own program, or its tier's) if it can be used now. Without
   * `backendId` the host looks the tier's program up itself (test hosts ignore both).
   */
  backend?(tier: string, backendId?: string): Backend | undefined;
  /** Checks the launching program's startup settings and returns an answer only when review is needed. */
  beforeLaunch?(conv: Conversation, backend: string, signal: AbortSignal): { cwd: string; answer?: Promise<boolean> };
  /** Why program `backendId` cannot be used now, as a sentence; undefined when it can (or nobody knows). */
  backendProblem?(backendId: string): string | undefined;
  /** A program's name for agents ("Codex"); the id when unknown. */
  backendLabel?(backendId: string): string;
  /** Whether `text` starts with a command program `backendId` runs in `cwd` (core/commands.ts startsWithCommand); false when not known. */
  isCommand?(backendId: string, cwd: string, text: string): boolean;
  /** Stores an image from a tool result as a blob of this conversation. */
  storeImage?(convId: string, data: string, mediaType: string): { ref: unknown } | { error: string };
  scratchDir?(convId: string, agentIndex: number): AgentScratch | undefined;
  agentArchived?(convId: string, agentIndex: number): void;
  /** Agents' process groups (Linux service, service/scopes.ts): the next run's group, an agent ended, Stop all, after a restart. */
  processScope?(convId: string, agentId: string, name: string): ProcessScope | undefined;
  agentProcessesEnded?(convId: string, agentId: string): void;
  conversationStopped?(convId: string): void;
  restartLine?(convId: string, agentId: string, cutOff: boolean): string | null;
  /** Tests replace the clock; the app uses the real one. */
  clock?: Clock;
  /** An agent's transcript from storage (for read_archive). */
  readItems?(convId: string, agentId: string): Item[];
  /** The last `n` items of an agent's transcript, oldest first (cheaper than readItems for a long one). */
  lastItems?(convId: string, agentId: string, n: number): Item[];
  /** The team compaction's state changed (meta.compact): tell the page. */
  compactChanged?(conv: Conversation): void;
  /** Why Masthead was last restarted, when it is known (e.g. the computer ran out of memory); said once per chat it affected. */
  restartReason?(): string | null | undefined;
  /** Saves the conversation at once (not after the usual short delay): once-only marks must survive a crash loop. */
  saveNow?(conv: Conversation): void;
  /** The lead asked the person with ask_person (also called for a question restored at start): show its card. */
  askOpened?(conv: Conversation, ask: OpenAsk): void;
  /** That question closed without the card being answered (replaced, or the person wrote instead): remove its card. */
  askClosed?(conv: Conversation, id: string): void;
}

// When tidying runs (thresholds, triggers, what each may do): server/core/tidy.ts.
/** What the person is told when tidying ends (no "memory freed" figure: the backend reports it only after the next turn). */
export function compactSummary(c: CompactState, stayed: number): string {
  const n = c.archive.length;
  const compacted = c.compacted?.length ?? stayed - c.failed.length;
  const parts = [
    n
      ? `Archived ${n} finished helper${n === 1 ? '' : 's'} and compacted the memory of ${compacted} that stay${compacted === 1 ? 's' : ''}.`
      : `Compacted the memory of ${compacted} agent${compacted === 1 ? '' : 's'}.`,
  ];
  const named = c.keep.filter((k) => !k.forced);
  if (named.length) parts.push(`Kept: ${named.map((k) => `${k.name} because ${k.why}`).join('; ')}.`);
  const forced = c.keep.filter((k) => k.forced);
  if (forced.length) parts.push(`Also kept: ${forced.map((k) => `${k.name} (${k.why})`).join(', ')}.`);
  if (c.failed.length) parts.push(`Not compacted: ${c.failed.map((f) => `${f.name} (${f.why})`).join(', ')}.`);
  if (n) parts.push('Archived helpers can be read or restored from the team panel.');
  return parts.join(' ');
}

/** read_archive returns at most this many characters of a chat per page. */
const ARCHIVE_PAGE_CHARS = 12_000;

/** Time and a repeating timer, so tests can run the pause and run-time rules without sleeping. */
export interface Clock {
  /** Wall-clock time (ms since 1970): deadlines such as a usage limit's reset time. */
  now(): number;
  /**
   * Time the machine was awake, for durations (run-time limit, background cap, "running for 3m"):
   * a suspend or sleep must not count. Defaults to `now`.
   */
  active?(): number;
  /** Calls `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
  /** Calls `fn` once after `ms` unless the returned function is called first (for `wait_for_news`); setTimeout if left out. */
  after?(ms: number, fn: () => void): () => void;
}

/**
 * An awake-time clock: it advances with the wall clock but by at most ACTIVE_STEP_MS per reading, and
 * an unref'd timer reads it every 15 s, so a sleep shows up as one capped gap. (performance.now() is
 * not used: whether it pauses during suspend differs between systems.)
 */
const ACTIVE_STEP_MS = 60_000;
let activeBase = Date.now();
let activeLastWall = activeBase;
/** Conversations to tell when the clock sees the computer was asleep. */
const sleepWatchers = new Set<(from: number, to: number) => void>();
function activeNow(): number {
  const wall = Date.now();
  const gap = wall - activeLastWall;
  activeBase += Math.min(Math.max(0, gap), ACTIVE_STEP_MS);
  // A gap the 15 s reader cannot explain: the computer was asleep (above the step, so jitter never counts).
  if (gap > ACTIVE_STEP_MS) for (const w of sleepWatchers) w(activeLastWall, wall);
  activeLastWall = wall;
  return activeBase;
}
let activeTimer: NodeJS.Timeout | null = null;

const REAL_CLOCK: Clock = {
  now: () => Date.now(),
  active() {
    if (!activeTimer) {
      activeTimer = setInterval(activeNow, 15_000);
      activeTimer.unref?.();
    }
    return activeNow();
  },
  every(ms, fn) {
    const h = setInterval(fn, ms);
    h.unref?.();
    return () => clearInterval(h);
  },
};

/** How often paused agents and the run-time limit are checked. */
const TICK_MS = 30_000;
/**
 * After this long waiting on its own background commands alone, a helper's parent is told once (a
 * message, so it can act: message the helper, or stop it). The helper is ended only when the person set
 * `backgroundWaitMinutes` (0, the default, never ends it).
 */
export const BACKGROUND_TELL_MS = 10 * 60_000;

/** The person's limit on waiting for background work alone, in ms; 0 = none (settings.backgroundWaitMinutes). */
function backgroundCapMs(s: Settings): number {
  const m = (s as { backgroundWaitMinutes?: unknown }).backgroundWaitMinutes;
  return typeof m === 'number' && Number.isFinite(m) && m > 0 ? Math.trunc(m) * 60_000 : 0;
}

/** From Agent: when the limit resets, and whether closing the process at the limit ended background commands. */
type UsageLimit = { resetsAt?: number; backgroundStopped?: boolean };

function clockTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The error of an agent cut off by a shutdown or restart; `restartNote()` finds such agents by it. */
const CLOSED_WHILE_WORKING = 'Masthead was closed while this agent was working.';
/** What that error becomes once the lead has been told, so it is told only once. */
const CLOSED_LEAD_TOLD = 'Masthead was closed while this agent was working. The lead was told.';
/** A helper cut off by a restart (told or not): it did not finish, whatever its status says. */
function cutOffByRestart(a: Agent): boolean {
  return a.status === 'stopped' && (a.info.error === CLOSED_WHILE_WORKING || a.info.error === CLOSED_LEAD_TOLD);
}
/**
 * After a restart within this time of the conversation's last activity, the lead gets a turn of its own
 * to deal with what the restart cut off. Older conversations (an upgrade over chats untouched for days)
 * are not woken: their lead is told with the person's next message.
 */
const RESUME_WINDOW_MS = 6 * 60 * 60_000;
/** The note on a person's message sent while the agent is still answering the one before. */
export const SENT_WHILE_ANSWERING = '[Sent while you were still answering the previous message. If your answer already covers it, do not repeat yourself.]';

/** Effects that would tell a parent about a child stopped as part of stopping the parent itself. */
const QUIET: ReadonlySet<Effect['type']> = new Set(['report', 'childEndedQuietly', 'stopChildren']);
/** At shutdown nothing is told or shown: the state is saved as it ends. */
const SHUTDOWN: ReadonlySet<Effect['type']> = new Set(['report', 'childEndedQuietly', 'stopChildren', 'notice']);

const MAX_AGENTS = 200;
/** 0.2.x refused messages between agents past this; the count is still kept (saved), never enforced (see guard.ts). */
const MAX_AGENT_MESSAGES = 1_000_000;
const TASK_PREVIEW = 400;

/**
 * The program for an agent saved before 0.3.0 stored one: its tier's in the settings (what 0.2.x looked
 * up at each launch), else in the conversation's copy of its team (a deleted team's chat stays on its
 * program, where 0.2.x fell back to Claude Code), else Claude Code.
 */
export function programOfTier(s: Settings, team: readonly TierSpec[] | undefined, tier: string): string {
  return findTier(s, tier)?.backend ?? team?.find((t) => t.id === tier)?.backend ?? 'claude-code';
}

/**
 * A stored program that cannot be right after a return from 0.2.x, which keeps `backend` (it copies
 * `info` whole) but runs a lead on its tier's program with its tier's model. A lead whose model is its
 * tier's while its program is not the tier's ran there under 0.2.x (in 0.3.0 a lead whose tier moved keeps
 * its old program's model), so it moves to the tier's program. The tier is the settings', else the one in
 * the conversation's copy of its team (0.2.x kept that copy in step until the team was deleted). Its saved
 * session is kept: one 0.2.x made there resumes; one from the old program is not found, and the agent
 * starts fresh once. Helpers keep their model in 0.2.x too, so their stored program still matches it.
 */
export function storedProgram(s: Settings, team: readonly TierSpec[] | undefined, info: AgentInfo): string | undefined {
  const t = info.parentId === null ? (findTier(s, info.tier) ?? team?.find((x) => x.id === info.tier)) : undefined;
  return t && t.backend !== info.backend && t.model === info.model ? t.backend : info.backend;
}

function slug(name: string): string {
  const s = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || 'agent';
}

/** "45s", "12m", "3h05m". */
function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

function titleFrom(text: string): string {
  const line = text.trim().split('\n').find((l) => l.trim()) ?? 'New conversation';
  const clean = line.replace(/\s+/g, ' ').trim();
  return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
}

/**
 * One conversation: the lead the person talks to and every agent started under it.
 *
 * The conversation owns the rules of the team. Agents can only start the tier directly below them,
 * reports travel up to whoever started an agent, messages can go to anyone, and effort changes go
 * through the agent above.
 */
export class Conversation implements AgentHost, TeamActions {
  readonly agents = new Map<string, Agent>();
  private agentMessages = 0;
  /**
   * Each agent's life-cycle state (server/core/machine.ts): phase, what it waits for (children, an
   * answer, background work, a usage-limit pause, approvals), its report debt, run clock and whether
   * the person stopped it. Every change goes through `apply()`, which runs `step()` and carries out its
   * effects. The stop marks are saved with the conversation, like the message counter.
   */
  private states = new Map<string, AgentState>();
  /** Messages from agents to a paused agent, delivered in order when the pause ends. */
  private held = new Map<string, string[]>();
  /** Cancels the shared 30 s timer; null while nothing needs watching. */
  private stopTimer: (() => void) | null = null;

  private readonly sleepWatcher = (from: number, to: number) => this.wokeFromSleep(from, to);

  /** Loops and floods of messages between agents (server/core/guard.ts); its trips are saved in meta. */
  private readonly guard = new MessageGuard({
    limits: () => {
      const s = this.host.settings();
      return { rate: s.messageRateLimit ?? MESSAGE_RATE_LIMIT, loop: s.messageLoopLimit ?? MESSAGE_LOOP_LIMIT };
    },
    now: () => this.now(),
    load: () => this.meta.messageGuard,
    save: (g) => {
      this.meta.messageGuard = g;
      this.host.metaChanged(this);
    },
  });

  /** A message between agents may go (and is counted), or the refusal the sender reads; a new trip tells the person. */
  private guardMessage(from: Agent, to: Agent): string | null {
    const g = this.guard.check(from.name, to.name);
    if (g.ok) return null;
    if (g.tripped && g.notice) this.lead.addItem({ kind: 'notice', level: 'error', text: g.notice });
    return g.text;
  }

  private constructor(
    readonly meta: ConversationMeta,
    private host: ConversationHost,
  ) {
    if (!host.clock) {
      sleepWatchers.add(this.sleepWatcher);
      REAL_CLOCK.active?.(); // starts the 15 s reader that notices a sleep
    }
  }

  /**
   * The clock saw that the computer was asleep from `from` to `to` (wall clock). If this conversation was
   * working, its lead's transcript says so; the time asleep never counts as running time either way.
   */
  wokeFromSleep(from: number, to: number): void {
    if (!this.busy()) return;
    this.lead.addItem({ kind: 'notice', level: 'info', text: `This computer was asleep from ${clockTime(from)} to ${clockTime(to)}; work carried on afterwards.` });
  }

  /** A new conversation on team profile `profileId` (default: the settings' default profile). */
  static create(host: ConversationHost, cwd: string, profileId?: string): Conversation {
    const id = randomUUID();
    const leadId = randomUUID();
    const now = Date.now();
    const s = host.settings();
    const profile = s.profiles.find((p) => p.id === profileId) ?? s.profiles.find((p) => p.id === s.defaultProfile) ?? s.profiles.find((p) => p.id === CLAUDE_PROFILE)!;
    const leadTier = profile.tiers[0]!;
    const conv = new Conversation({ id, title: 'New conversation', cwd, createdAt: now, updatedAt: now, leadId, profileId: profile.id, team: structuredClone(profile.tiers) }, host);
    rememberTeam(profile.tiers);
    conv.addAgent(
      // `as Tier`: AgentInfo.tier keeps the Claude union for the page until web W7; profile tier ids are strings.
      new Agent(conv.newInfo({ id: leadId, name: agentName(0), tier: leadTier.id as Tier, parentId: null, title: '', task: '', status: 'idle', effort: s.autoEffort ? 'low' : leadTier.effort }), conv),
    );
    return conv;
  }

  /** Rebuilds a conversation saved by an earlier run. Nothing is running afterwards. */
  static restore(host: ConversationHost, stored: StoredConversation): Conversation {
    const conv = new Conversation(stored.meta, host);
    if (!Array.isArray(conv.meta.compactHistory)) delete conv.meta.compactHistory;
    for (const a of stored.agents) {
      const info = { ...a.info, title: a.info.title ?? '', activity: undefined, waitingFor: undefined, pausedUntil: undefined, waitUntil: undefined, parked: undefined };
      // Before 0.3.0 an agent's program was not stored: it ran on what its tier named at each launch.
      if (typeof info.backend !== 'string' || !info.backend) info.backend = programOfTier(host.settings(), stored.meta.team, info.tier);
      else info.backend = storedProgram(host.settings(), stored.meta.team, info);
      // A lead saved mid-turn: the server died under it (a clean stop records it in meta.leadCut instead).
      if (info.parentId === null && (info.status === 'running' || info.status === 'queued')) conv.meta.leadCut = true;
      if (info.status === 'queued' || info.status === 'running' || info.status === 'waiting') {
        // The app was closed while this agent was working.
        info.status = info.parentId === null ? 'idle' : 'stopped';
        if (info.parentId !== null) info.error = CLOSED_WHILE_WORKING;
      }
      // Nobody is waiting for a report after a restart; a parent that messages the agent asks for one again.
      const agent = new Agent(info, conv, { sessionId: a.sessionId, owesReport: false, seed: a.sessionId ? null : (a.seed ?? null), meter: storedMeter(a.meter) });
      // What the restart did to the programs it had left running, told with its next message: a helper the
      // restart cut off (the lead's restart turn gets it in afterRestart), or anyone whose programs were kept.
      if (info.archived === undefined && host.restartLine) {
        const cutOff = info.parentId !== null && info.error === CLOSED_WHILE_WORKING;
        const initial = host.restartLine(stored.meta.id, info.id, cutOff);
        // A previously kept scope may be stopped before the next message. Preserve that fact as a
        // stopped notice, while looking up whether it is still running at delivery time.
        if (initial) agent.deferRestartLine(() => host.restartLine?.(stored.meta.id, info.id, true) ?? null);
      }
      conv.agents.set(info.id, agent);
    }
    const stopped = Array.isArray(stored.stoppedByPerson) ? stored.stoppedByPerson : [];
    for (const id of stopped) {
      const a = typeof id === 'string' ? conv.agents.get(id) : undefined;
      if (a) conv.st(a).stoppedByPerson = true;
    }
    const sent = stored.agentMessages;
    if (typeof sent === 'number' && Number.isFinite(sent)) conv.agentMessages = Math.min(MAX_AGENT_MESSAGES, Math.max(0, Math.trunc(sent)));
    conv.restoreAsk(stored);
    const lost = conv.adoptTeam();
    // Deferred: the app only keeps items of a conversation it has registered, which happens after this returns.
    queueMicrotask(() => {
      if (lost) conv.lead.addItem({ kind: 'notice', level: 'info', text: lost });
      conv.afterRestart();
      conv.resumeCompact();
    });
    return conv;
  }

  /**
   * What a restart left undone. Helpers it cut off, and a message from the person the lead never got
   * to answer, are given to the lead in one turn of its own, so nothing waits for the person to type.
   * Each is told once (marked in the saved state). For a conversation idle for longer than
   * RESUME_WINDOW_MS the lead is not woken: the page says what happened, and the lead hears of the
   * helpers with the person's next message.
   */
  private afterRestart(): void {
    if (!this.agents.has(this.meta.leadId)) return; // a damaged file without its lead: nothing to tell
    const note = this.restartNote();
    const unanswered = this.unansweredPersonMessage();
    // The lead itself was mid-turn (its unanswered message, if any, is sent again below instead).
    const leadCut = this.meta.leadCut === true && !unanswered;
    const recent = this.now() - this.meta.updatedAt <= RESUME_WINDOW_MS;
    // Why the server restarted (out of memory), when known: every chat active in the window says so once
    // (once per server start, since restore runs once), also when the restart cut nothing off.
    const why = this.host.restartReason?.();
    if (why && (recent || note || unanswered || leadCut)) this.lead.addItem({ kind: 'notice', level: 'info', text: why });
    if (!note && !unanswered && !leadCut) {
      if (this.meta.leadCut) this.clearLeadCut();
      return;
    }
    if (!recent) {
      if (note) this.lead.addItem({ kind: 'notice', level: 'info', text: `${note.page} The lead is told with your next message.` });
      if (unanswered) this.lead.addItem({ kind: 'notice', level: 'info', text: 'Masthead was restarted before the lead answered your last message. Send it again if you still need an answer.' });
      if (unanswered) this.markResent(unanswered.id);
      if (leadCut) this.lead.addItem({ kind: 'notice', level: 'info', text: 'Masthead was restarted while the lead was working. Send a message to have it carry on.' });
      this.clearLeadCut();
      this.host.saveNow?.(this);
      return;
    }
    const parts: string[] = [];
    if (leadCut) {
      this.lead.addItem({ kind: 'notice', level: 'info', text: 'Masthead was restarted while the lead was working; it was asked to carry on.' });
      parts.push('[You were cut off mid-turn by a restart; check where you were and carry on.]');
    }
    this.clearLeadCut();
    if (note) {
      this.lead.addItem({ kind: 'notice', level: 'info', text: `${note.page} The lead was asked to resume what is still needed.` });
      parts.push(`[${note.lead}]`);
      this.markTold(note.agents);
    }
    if (unanswered) {
      this.lead.addItem({ kind: 'notice', level: 'info', text: 'Masthead was restarted before the lead answered your last message, so it was sent to the lead again.' });
      this.markResent(unanswered.id);
      const pictures = Array.isArray(unanswered.images) && unanswered.images.length ? ' It had pictures, which are not sent again; ask the person for them if you need them.' : '';
      parts.push(`[Masthead was restarted before you answered the person's message below, so it is sent again. You may have started on it already: check before repeating work.${pictures}]\n\n${unanswered.text}`);
    }
    // The restart turn also says what became of the programs the lead had left running.
    if (!this.lead.restartLine && this.host.restartLine) this.lead.deferRestartLine(() => this.host.restartLine?.(this.meta.id, this.lead.id, true) ?? null);
    this.deliverTo(this.lead, parts.join('\n\n'), 'masthead');
    this.touch();
    // The marks are on disk before anything else can happen: a crash loop must not send it all again.
    this.host.saveNow?.(this);
  }

  private clearLeadCut(): void {
    if (this.meta.leadCut === undefined) return;
    this.meta.leadCut = undefined;
    this.host.metaChanged(this);
  }

  /** The lead was told about these cut-off helpers: not again. */
  private markTold(agents: Agent[]): void {
    for (const a of agents) {
      a.info.error = CLOSED_LEAD_TOLD;
      this.agentChanged(a);
    }
  }

  private markResent(itemId: string): void {
    this.meta.restartResent = itemId;
    this.host.metaChanged(this);
  }

  /**
   * The person's last message to the lead, when nothing of the lead's own (text, thinking, a tool call)
   * came after it and it was not sent again after an earlier restart: the server died before the lead
   * got to it.
   */
  private unansweredPersonMessage(): (Item & { kind: 'user' }) | null {
    const items = this.host.lastItems?.(this.meta.id, this.lead.id, 50) ?? this.host.readItems?.(this.meta.id, this.lead.id) ?? [];
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (it.kind === 'text' || it.kind === 'thinking' || it.kind === 'tool') return null;
      if (it.kind === 'user') {
        // A /compact command is not a message for the lead to answer.
        if (this.meta.restartResent === it.id || !it.text.trim() || it.text.startsWith('/compact')) return null;
        return it;
      }
    }
    return null;
  }

  /**
   * Makes sure the conversation has its team's tiers: a fresh copy while the profile exists; its stored
   * copy once the profile is gone; and for older 0.2.0 data with neither, the built-in Claude team's
   * tiers under this conversation's tier ids. Returns a notice for that last case.
   */
  private adoptTeam(): string | undefined {
    const s = this.host.settings();
    const pid = this.meta.profileId ?? CLAUDE_PROFILE;
    const profile = s.profiles.find((p) => p.id === pid);
    let notice: string | undefined;
    if (profile) this.meta.team = structuredClone(profile.tiers);
    else if (!this.meta.team?.length) {
      const claude = s.profiles.find((p) => p.id === CLAUDE_PROFILE)!;
      this.meta.team = claude.tiers.map((t, i) => ({ ...structuredClone(t), id: `${pid}:${i}` }));
      notice = `The team "${pid}" no longer exists, so this chat now runs on the built-in Claude team.`;
    }
    rememberTeam(this.meta.team ?? []);
    return notice;
  }

  /**
   * Agents cut off by a shutdown or restart that the lead has not been told about. Derived from the
   * stored error text, so it survives being saved and further restarts until the lead is told.
   */
  private restartNote(): { lead: string; page: string; agents: Agent[] } | null {
    const agents = [...this.agents.values()].filter((a) => a.status === 'stopped' && a.info.error === CLOSED_WHILE_WORKING && a.info.archived === undefined);
    if (agents.length === 0) return null;
    const names = agents
      .map((a) => {
        const facts = [a.info.title, this.parent(a) ? `started by ${this.parent(a)!.name}` : ''].filter(Boolean).join(', ');
        return `${a.name}${facts ? ` (${facts})` : ''}`;
      })
      .join('; ');
    const one = agents.length === 1;
    return {
      lead: `Masthead was restarted, which stopped ${one ? 'this helper' : 'these helpers'} before ${one ? 'it' : 'they'} finished: ${names}. ${one ? 'Its' : 'Their'} work so far is kept in ${one ? 'its' : 'their'} session. Resume ${one ? 'it' : 'each one you still need'} with send_message (it carries on where it stopped), or tell its parent; ${one ? 'it is' : 'they are'} not finished work.`,
      page: `Masthead was restarted while ${one ? 'a helper was' : 'helpers were'} working, so ${one ? 'it was' : 'they were'} stopped: ${names}.`,
      agents,
    };
  }

  toStored(): StoredConversation {
    return {
      meta: { ...this.meta, busy: undefined },
      agents: [...this.agents.values()].map((a) => ({ info: a.info, sessionId: a.sessionId, owesReport: a.owesReport, ...(a.pendingSeed ? { seed: a.pendingSeed } : {}), ...(a.meterStored ? { meter: a.meterStored } : {}) })),
      stoppedByPerson: [...this.states].filter(([id, st]) => st.stoppedByPerson && this.agents.has(id)).map(([id]) => id),
      agentMessages: this.agentMessages,
      ...this.storedAsk(),
    };
  }

  get lead(): Agent {
    return this.agents.get(this.meta.leadId)!;
  }

  /** True while any agent in the conversation is working. */
  busy(): boolean {
    for (const a of this.agents.values()) if (a.live) return true;
    return false;
  }

  infos(): AgentInfo[] {
    return [...this.agents.values()].map((a) => a.info);
  }

  private newInfo(p: { id: string; name: string; tier: Tier; parentId: string | null; title: string; task: string; status: AgentInfo['status']; effort: Effort }): AgentInfo {
    return {
      ...p,
      convId: this.meta.id,
      model: this.spec(p.tier).model,
      backend: this.spec(p.tier).backend,
      createdAt: Date.now(),
      usage: { context: 0, contextMax: 1_000_000, output: 0, costUsd: 0, turns: 0 },
    };
  }

  private addAgent(agent: Agent): void {
    this.agents.set(agent.id, agent);
    this.agentChanged(agent);
  }

  private touch(): void {
    this.meta.updatedAt = Date.now();
    this.host.metaChanged(this);
  }

  private children(agent: Agent): Agent[] {
    return [...this.agents.values()].filter((a) => a.info.parentId === agent.id);
  }

  private liveChildren(agent: Agent): Agent[] {
    return this.children(agent).filter((a) => a.live);
  }

  private parent(agent: Agent): Agent | null {
    return agent.info.parentId ? (this.agents.get(agent.info.parentId) ?? null) : null;
  }

  /** The lead is the agent nobody started (with profiles its tier id is not always `lead`). */
  private isLead(agent: Agent): boolean {
    return agent.info.parentId === null;
  }

  /**
   * A tier's settings from its profile. A tier whose profile was deleted reads as switched off, keeping
   * its name, so its agents still show and can be stopped but no new ones start.
   */
  private spec(tier: string): TierSpec {
    return (
      findTier(this.host.settings(), tier) ??
      this.meta.team?.find((t) => t.id === tier) ?? { id: tier, label: tier, backend: 'claude-code', model: '', effort: 'low', max: 0, lean: true, colour: 'slate' }
    );
  }

  /** The tier after `tier`: from its profile, or from the conversation's copy once the profile is gone. */
  private nextTier(tier: string): Tier | null {
    const live = childTierOf(this.host.settings(), tier);
    if (live || findTier(this.host.settings(), tier)) return live as Tier | null;
    const team = this.meta.team ?? [];
    const i = team.findIndex((t) => t.id === tier);
    return i >= 0 ? ((team[i + 1]?.id ?? null) as Tier | null) : null;
  }

  private isAncestor(ancestor: Agent, agent: Agent): boolean {
    for (let p = this.parent(agent); p; p = this.parent(p)) if (p === ancestor) return true;
    return false;
  }

  private find(name: string, relativeTo?: Agent): Agent | null {
    const key = name.trim().toLowerCase();
    if (relativeTo && key === 'parent') return this.parent(relativeTo);
    if (key === 'lead') return this.lead;
    for (const a of this.agents.values()) if (a.name === key) return a;
    const s = slug(name);
    for (const a of this.agents.values()) if (a.name === s) return a;
    return null;
  }

  // ---- the person ----

  /** A message typed by the person, to the lead or straight to another agent. */
  userSend(text: string, images: ImageAttachment[] | undefined, agentId?: string, refs?: BlobRef[], answers?: QuestionAnswer[], literalPath = false): void {
    const target = (agentId && this.agents.get(agentId)) || this.lead;
    if (this.meta.title === 'New conversation' && target === this.lead && text.trim()) this.meta.title = titleFrom(text);
    if (target === this.lead) this.personWroteToLead();
    target.addItem({ kind: 'user', text, ...(refs?.length ? { images: refs } : images?.length ? { images: images.length } : {}), ...(answers?.length ? { answers } : {}) });
    if (this.archivedAgent(target)) {
      target.addItem({ kind: 'notice', level: 'error', text: `"${target.name}" is archived. Restore it from the archived helpers to message it.` });
      return;
    }
    if (this.tierOff(target)) {
      target.addItem({ kind: 'notice', level: 'error', text: `${this.label(target.tier)} agents are switched off in the settings. Turn them on to wake "${target.name}".` });
      return;
    }
    this.tidyStopped = false;
    // The person clears a stop mark; answering a waiting agent directly ends its wait.
    this.apply(target, { type: 'Woken', by: 'person', parentCanReceive: false });
    if (this.st(target).holds.answer) this.apply(target, { type: 'AnswerArrived' }, { busy: true });
    // Sent while the agent is still answering the person's previous message: two quick messages must not
    // get two answers that say the same thing.
    // Only when what it is answering came from the person: a busy turn for a helper's report is not a
    // previous message of theirs.
    // A message that starts with a command of the agent's program must reach it as it is: notes wait for the next one.
    const command = this.isCommand(target, text);
    let content = literalPath ? `The person's message begins with a file path:\n\n${text}` : text;
    if (!command && target.busy && target.hasProcess && this.personPending.has(target.id)) content = `${SENT_WHILE_ANSWERING}\n\n${content}`;
    this.personPending.add(target.id);
    if (target === this.lead && !command) {
      const hint = this.compactHint();
      if (hint) content = `[${hint}]\n\n${content}`;
    }
    const note = target === this.lead && !command ? this.restartNote() : null;
    if (note) {
      // Helpers cut off by a restart long ago, when the lead was not woken for them (see afterRestart).
      content = `[${note.lead}]\n\n${content}`;
      this.markTold(note.agents);
    }
    // The person may know the limit is gone: their message goes through at once, unlike agents' messages,
    // after what agents sent it meanwhile, in order.
    if (this.st(target).holds.pause) {
      const held = this.held.get(target.id) ?? [];
      this.held.delete(target.id);
      for (const m of held) target.deliver(m);
    }
    if (!this.isLead(target) && !target.live) this.helperMemoryCheck(target, 'wake');
    this.apply(target, { type: 'Input', from: 'person' });
    // Delivery can start a new step immediately. Record the wake first so that step can consume it.
    this.waits.wake(target.id, { kind: 'person' });
    target.deliver(Agent.imageContent(content, images));
    target.personWrote();
    this.touch();
  }

  /** Stops the lead's current turn. Agents it started keep working. */
  async interruptLead(): Promise<void> {
    if (this.meta.compact?.phase === 'asked') this.cancelCompact();
    const interrupted = this.lead.interrupt();
    this.endWait(this.lead);
    await interrupted;
  }

  /** Stops one agent and everything under it. Only the person calls this. */
  stopAgent(agentId: string, why: string): void {
    const agent = this.agents.get(agentId);
    if (!agent) return;
    if (this.isLead(agent)) {
      this.tidyStopped = true;
      this.cancelCompact();
      for (const c of this.children(agent)) this.stopTree(c, why, 'person');
      void agent.interrupt();
      this.endWait(agent);
      // The lead keeps its session; its pause ends, and if it was only waiting on those agents it goes idle.
      this.apply(agent, { type: 'Stop', by: 'person', why });
      // Programs agents left running on their own (and any kept from before a restart) go too.
      this.host.conversationStopped?.(this.meta.id);
      return;
    }
    for (const c of this.children(agent)) this.stopTree(c, why, 'person');
    this.host.cancelPermissions(agent.id);
    const fx = this.apply(agent, { type: 'Stop', by: 'person', why });
    const parent = this.parent(agent);
    // A finished agent sends nothing, but a parent waiting only on it still has to move on.
    if (parent && !fx.some((f) => f.type === 'report' || f.type === 'childEndedQuietly')) this.settle(parent);
  }

  stopAll(): void {
    this.stopAgent(this.lead.id, 'Stopped by the person.');
    this.settle(this.lead);
  }

  /** A sub-agent that is not running and whose tier is off: it could only queue for ever. */
  private tierOff(agent: Agent): boolean {
    return !this.isLead(agent) && !agent.live && this.spec(agent.tier).max <= 0;
  }

  /**
   * Stops `agent` and everything under it as part of stopping an agent above (children first). Nobody
   * below the stopped agent reports or settles a parent: those parents are being stopped too.
   */
  private stopTree(agent: Agent, why: string, by: StopBy): void {
    for (const c of this.children(agent)) this.stopTree(c, why, by);
    if (!agent.live) return;
    this.host.cancelPermissions(agent.id);
    this.apply(agent, { type: 'Stop', by: by === 'person' ? 'person' : 'agent', why }, { drop: QUIET });
  }

  /** Ends every process when the app shuts down. */
  shutdown(): void {
    this.closed = true;
    sleepWatchers.delete(this.sleepWatcher);
    for (const a of this.agents.values()) this.endWait(a);
    this.stopTimer?.();
    this.stopTimer = null;
    for (const a of this.agents.values()) {
      // Through the machine, so it and the runtime agree the agent ended (quietly: the app is closing).
      if (!this.isLead(a) && a.live) this.apply(a, { type: 'Stop', by: 'restart', why: CLOSED_WHILE_WORKING }, { drop: SHUTDOWN });
      else a.dispose();
    }
    const lead = this.lead;
    if (lead.status === 'running' || lead.status === 'queued') {
      // The lead is cut off mid-turn: the next start gives it a turn to carry on (afterRestart).
      this.meta.leadCut = true;
      this.host.metaChanged(this);
    }
    if (lead.status !== 'idle') lead.setStatus('idle');
  }

  // ---- AgentHost ----

  get cwd(): string {
    return this.meta.cwd;
  }
  get scheduler(): Scheduler {
    return this.host.scheduler;
  }
  settings(): Settings {
    return this.host.settings();
  }
  /** Whether `text` starts with a command `agent`'s program runs (a path such as /tmp is not one). */
  isCommand(agent: Agent, text: string): boolean {
    return this.host.isCommand?.(this.backendId(agent), this.meta.cwd, text) ?? false;
  }
  /** The program an agent runs on: its own (fixed when it was created), else its tier's. */
  backendId(agent: Agent): string {
    return agent.info.backend || this.spec(agent.tier).backend;
  }
  beforeLaunch(agent: Agent, signal: AbortSignal): { cwd: string; answer?: Promise<boolean> } {
    return this.host.beforeLaunch?.(this, this.backendId(agent), signal) ?? { cwd: this.cwd };
  }
  backend(agent: Agent): Backend | undefined {
    return this.host.backend?.(agent.tier, this.backendId(agent));
  }
  /** Why the agent's program cannot be used now, for the person (with what to do) and for agents; undefined when it can. */
  backendProblem(agent: Agent): { person: string; agents: string } | undefined {
    const id = this.backendId(agent);
    const person = this.host.backendProblem?.(id);
    return person ? { person, agents: this.programMissing(id) ?? person } : undefined;
  }
  /** Said to agents, so without the person's install or sign-in steps; undefined when the program can be used. */
  private programMissing(backendId: string): string | undefined {
    return this.host.backendProblem?.(backendId) ? `${this.host.backendLabel?.(backendId) ?? backendId} is not available on this computer.` : undefined;
  }
  /** What the agent's backend supports, for the tools (effort levels); all four when no backend is known. */
  caps(agent: Agent): { efforts: Effort[]; background?: boolean } {
    return this.backend(agent)?.caps ?? { efforts: [...EFFORTS] };
  }
  /** What the program of `tier` supports (a new agent of it runs there); all four when not known. */
  tierCaps(tier: Tier): { efforts: Effort[] } {
    return this.host.backend?.(tier, this.spec(tier).backend)?.caps ?? { efforts: [...EFFORTS] };
  }
  /** Agents of this tier run without the person's connected services (for spawn_agent's description). */
  lean(tier: Tier): boolean {
    return this.spec(tier).lean === true;
  }
  storeImage(_agent: Agent, data: string, mediaType: string): { ref: unknown } | { error: string } {
    return this.host.storeImage ? this.host.storeImage(this.meta.id, data, mediaType) : { error: 'images are not stored here' };
  }
  claudePath(): string | null {
    return this.host.claudePath();
  }
  /** Agents are stored and restored in creation order, including archived helpers. */
  private agentIndex(agent: Agent): number {
    return [...this.agents.keys()].indexOf(agent.id);
  }

  scratchDir(agent: Agent): AgentScratch | undefined {
    return this.host.scratchDir?.(this.meta.id, this.agentIndex(agent));
  }
  processScope(agent: Agent): ProcessScope | undefined {
    return this.host.processScope?.(this.meta.id, agent.id, agent.name);
  }
  processesEnded(agent: Agent): void {
    this.host.agentProcessesEnded?.(this.meta.id, agent.id);
  }
  /** The lead's program works with a window whose 70 % is the compactTokens setting, while tidying is automatic (tidy.ts). */
  memoryWindow(agent: Agent): number | undefined {
    return this.isLead(agent) && this.backendId(agent) === 'claude-code' && this.autoCompactOn() ? programWindow(compactTokens(this.host.settings())) : undefined;
  }
  parentName(agent: Agent): string | null {
    return this.parent(agent)?.name ?? null;
  }
  tools(agent: Agent): ToolDef[] {
    return teamToolDefs(agent, this);
  }
  agentChanged(agent: Agent): void {
    // The runtime changes the status itself when it starts a process or a turn; the machine follows.
    const st = this.states.get(agent.id);
    if (st && statusOf(st) !== agent.status) this.apply(agent, { type: 'Status', status: agent.status });
    if (!agent.live) this.held.delete(agent.id);
    this.host.agentChanged(this, agent);
  }

  itemChanged(agent: Agent, item: Item): void {
    this.host.itemChanged(this, agent, item);
  }
  draftChanged(agent: Agent, draft: Draft | null): void {
    this.host.draftChanged(this, agent, draft);
  }
  rateLimit(notice: RateLimitNotice): void {
    this.host.rateLimit(notice);
  }
  askPermission(agent: Agent, ask: PermissionAsk): Promise<PermissionAnswer> {
    // Time spent waiting for the person's approval does not count toward the run-time limit.
    this.apply(agent, { type: 'ApprovalOpened' });
    const done = () => void this.apply(agent, { type: 'ApprovalClosed' });
    // The note goes out before the backend sees the answer: a Codex steer must come before its decline.
    const p = this.host.askPermission(this, agent, ask).then(async (a) => {
      if (a.decision === 'deny' && a.note) await this.declinedWithNote(agent, a.note);
      return a;
    });
    p.then(done, done);
    return p;
  }

  /**
   * The person denied with a note: shown in the agent's chat, once. A program whose decline carries no
   * reason (Codex) gets the note as the person's message, into the running turn when it can take it,
   * else as the next message (the backend's send decides); a program that passes the reason on has it
   * in the deny's message already (core/approvals.ts).
   */
  private declinedWithNote(agent: Agent, note: string): void | Promise<void> {
    agent.addItem({ kind: 'notice', level: 'info', text: noteNotice(note) });
    if (this.backend(agent)?.caps.declineReason !== false) return;
    this.personPending.add(agent.id);
    this.apply(agent, { type: 'Input', from: 'person' });
    return agent.deliver(noteMessage(note));
  }

  turnEnded(agent: Agent, outcome: TurnOutcome): void {
    this.endWait(agent); // a wait never outlives its turn
    this.touch();
    // Turn ends come only once nothing it was sent is unanswered: the person's messages are answered too.
    this.personPending.delete(agent.id);
    const usageLimit = (outcome as { usageLimit?: UsageLimit }).usageLimit;
    const fx = this.apply(agent, { type: 'TurnEnded', text: outcome.text, error: outcome.error, interrupted: outcome.interrupted, usageLimit });
    const st = this.st(agent);
    if (st.holds.pause) {
      if (this.isLead(agent) && this.meta.compact?.phase === 'asked') this.cancelCompact();
      return;
    }
    if (this.isLead(agent)) void agent.refreshContext();
    this.tellReportWaits(agent, st);
    // Its turn is over: agents waiting for its answer are reminded, or told there is none.
    if (st.phase !== 'ended' && !fx.some((f) => f.type === 'end')) this.checkWaitsOn(agent, outcome.interrupted);
    if (this.isLead(agent)) {
      this.leadTurnEndedForCompact(outcome.interrupted || !!outcome.error);
    } else if (st.phase === 'waiting') {
      // Once the backend has closed the turn (checked again then: a message may have come meanwhile).
      setImmediate(() => !this.closed && this.helperMemoryCheck(agent, 'waiting'));
    }
  }

  /** Helpers whose parent was told their report waits on a background command, this run. */
  private toldWaiting = new Set<string>();
  /** Helpers whose parent was sent the one message that their background command is still running, this run. */
  private toldBackgroundLong = new Set<string>();
  /** Agents with a message from the person that no finished turn has answered yet (see userSend). */
  private personPending = new Set<string>();

  /**
   * A helper that finished its turn but still has background commands running owes its report until
   * they end (or the limit the person set). Its parent sees that once, in its transcript (no turn).
   */
  private tellReportWaits(agent: Agent, st: AgentState): void {
    if (this.isLead(agent) || !st.owesReport || !backgroundOnly(st) || this.toldWaiting.has(agent.id)) return;
    const parent = this.parent(agent);
    if (!parent) return;
    this.toldWaiting.add(agent.id);
    const cap = backgroundCapMs(this.host.settings());
    parent.addItem({ kind: 'notice', level: 'info', text: `"${agent.name}" has finished its turn but is waiting on a background command; its report comes when that ends${cap ? ` (at most ${cap / 60_000} minutes)` : ''}.` });
  }

  /**
   * A helper has waited BACKGROUND_TELL_MS on its own background commands alone: its parent is told once,
   * as a message it reads, what it can do. Never again for the same piece of work (each message costs the
   * parent a turn); list_agents and the Team panel show how long it has been.
   */
  private tellBackgroundLong(agent: Agent): void {
    const st = this.states.get(agent.id);
    const since = st?.holds.backgroundSince;
    if (!st || since === undefined || !st.owesReport || this.toldBackgroundLong.has(agent.id)) return;
    if (this.active() - since < BACKGROUND_TELL_MS) return;
    const parent = this.parent(agent);
    if (!parent || !(this.isLead(parent) || parent.live)) return;
    this.toldBackgroundLong.add(agent.id);
    const minutes = Math.round((this.active() - since) / 60_000);
    const cap = backgroundCapMs(this.host.settings());
    const ends = cap ? ` Masthead ends it after ${cap / 60_000} minutes of this.` : '';
    parent.addItem({ kind: 'notice', level: 'info', text: `Told ${parent.name}: "${agent.name}" has waited ${minutes} minutes on a background command.` });
    this.deliverTo(
      parent,
      `"${agent.name}" ended its turn ${minutes} minutes ago, but a background command it started is still running; its report comes when the command ends.${ends} To have it report sooner, message it; if the command is no longer needed, stop it with stop_agent.`,
      'masthead',
    );
  }

  /** A helper's backend said something the person should see in the main chat too: named, in the lead's transcript. */
  helperNotice(agent: Agent, text: string): void {
    this.lead.addItem({ kind: 'notice', level: 'info', text: `${agent.name}${agent.info.title ? ` (${agent.info.title})` : ''}: ${text}` });
  }

  processLost(agent: Agent, message: string, usageLimit?: UsageLimit, outOfMemory?: boolean, brief?: string): void {
    this.endWait(agent);
    // A helper out of memory: the person sees it in the main chat too, not only in the helper's row.
    if (outOfMemory && !this.isLead(agent)) this.lead.addItem({ kind: 'notice', level: 'error', text: `${agent.name}: ${message}` });
    this.personPending.delete(agent.id);
    this.host.cancelPermissions(agent.id);
    if (this.isLead(agent) && this.meta.compact?.phase === 'asked') this.cancelCompact();
    // At a usage limit the agent pauses instead of failing; it resumes (and takes a slot again) later.
    this.apply(agent, { type: 'ProcessLost', error: message, usageLimit, ...(brief ? { brief } : {}) });
  }

  /** One of the agent's background commands ended: its `wait_for_news`, if any, ends early. */
  backgroundEnded(agent: Agent): void {
    this.waits.wake(agent.id, { kind: 'background' });
  }

  stepStarted(agent: Agent): void {
    this.waits.stepStarted(agent.id);
  }

  /** Background commands ended and no new turn followed: move the agent on if nothing else holds it. */
  backgroundIdle(agent: Agent): void {
    this.apply(agent, { type: 'BackgroundIdle' });
  }

  /** Settings changed: running agents take what they can at once (effort ceiling, model of the lead, …). */
  settingsChanged(): void {
    const s = this.host.settings();
    // The team copy follows the profile while it exists, and stays as it was once the profile is gone.
    const before = JSON.stringify(this.meta.team);
    this.adoptTeam();
    if (JSON.stringify(this.meta.team) !== before) this.host.metaChanged(this);
    for (const a of this.agents.values()) (a as { applySettings?: (s: Settings) => void }).applySettings?.(s);
    // A run-time limit set now applies to agents already running, from the next tick.
    this.ensureTimer();
  }

  // ---- the state machine ----

  /** The agent's state, made from what the agent shows when the conversation first sees it. */
  private st(agent: Agent): AgentState {
    let s = this.states.get(agent.id);
    if (!s) {
      s = initial(this.isLead(agent));
      s.owesReport = agent.owesReport;
      if (agent.info.archived !== undefined) s.archived = true;
      const status = agent.status;
      if (status === 'done' || status === 'failed' || status === 'stopped') {
        s.phase = 'ended';
        s.end = { kind: status, ...(agent.info.error !== undefined ? { error: agent.info.error } : {}) };
      } else s.phase = status;
      if (live(s)) {
        s.liveSince = this.active();
        if (s.phase === 'running') s.run.since = s.liveSince;
      }
      this.states.set(agent.id, s);
    }
    return s;
  }

  /**
   * Runs one event through the agent's machine and carries out its effects. Facts the conversation
   * and the runtime own (live children, background work, the report debt) are read fresh first.
   */
  private apply(agent: Agent, ev: Event, opts: { busy?: boolean; inTurn?: boolean; drop?: ReadonlySet<Effect['type']> } = {}): Effect[] {
    // Woken or sent more work: a new piece of work, whose report may wait on a background command again.
    if (ev.type === 'Woken' || ev.type === 'Input') {
      this.toldWaiting.delete(agent.id);
      this.toldBackgroundLong.delete(agent.id);
    }
    const prev = this.st(agent);
    prev.holds.children = this.liveChildren(agent).length;
    prev.holds.background = this.hasBackgroundWork(agent) ? 1 : 0;
    prev.owesReport = agent.owesReport;
    const { state, effects } = step(prev, ev, {
      now: this.active(),
      wall: this.now(),
      busy: opts.busy ?? agent.busy,
      ...(opts.inTurn !== undefined ? { inTurn: opts.inTurn } : {}),
      autoEffort: this.host.settings().autoEffort,
      lastText: agent.lastText,
    });
    this.states.set(agent.id, state);
    agent.owesReport = state.owesReport;
    this.show(agent, state, ev.type !== 'Status');
    for (const f of effects) if (!opts.drop?.has(f.type)) this.exec(agent, f, state);
    if (!this.stopTimer) this.ensureTimer();
    this.maybePark(agent);
    return effects;
  }

  /** What the page sees: the machine's waiting/idle status, the agent it waits for, the pause. */
  private show(agent: Agent, st: AgentState, push: boolean): void {
    const waitingFor = st.holds.answer ? this.agents.get(st.holds.answer.from)?.name : undefined;
    const pausedUntil = st.holds.pause?.until;
    const changed = agent.info.waitingFor !== waitingFor || agent.info.pausedUntil !== pausedUntil;
    if (changed) agent.info.activitySince = Date.now();
    agent.info.waitingFor = waitingFor;
    agent.info.pausedUntil = pausedUntil;
    // queued/running are the runtime's to show (it starts the process); ended comes with the `end` effect.
    // A status the runtime just reported is not overwritten (a paused agent the person woke shows running).
    if (push && (st.phase === 'waiting' || st.phase === 'idle') && agent.status !== st.phase) agent.setStatus(st.phase);
    else if (changed) this.host.agentChanged(this, agent);
  }

  private exec(agent: Agent, f: Effect, st: AgentState): void {
    switch (f.type) {
      case 'send': // delivery is done by the caller, which has the content (deliverTo)
      case 'pauseRuntime': // held messages are kept here (`held`) until the pause ends
        return;
      case 'notice':
        agent.addItem({ kind: 'notice', level: f.level ?? 'info', text: f.text, ...(f.brief ? { brief: f.brief } : {}) });
        return;
      case 'end':
        this.waits.forget(agent.id);
        this.clearWaitUntil(agent);
        this.toldWaiting.delete(agent.id);
        this.toldBackgroundLong.delete(agent.id);
        agent.end(f.kind, f.error);
        // Nobody can wait for its answer any more.
        this.releaseWaitsOn(agent);
        if (!this.isLead(agent)) this.tidySoon('finished');
        return;
      case 'setEffortLow':
        agent.setEffort('low');
        return;
      case 'releaseSlot':
        this.scheduler.release(agent.tier, agent.id);
        return;
      case 'dropHeld':
        this.held.delete(agent.id);
        (agent as { dropHeld?: () => void }).dropHeld?.();
        return;
      case 'resumeRuntime': {
        const held = this.held.get(agent.id) ?? [];
        this.held.delete(agent.id);
        for (const m of held) agent.deliver(m);
        if (f.note) agent.deliver(f.note);
        return;
      }
      case 'stopChildren':
        for (const c of this.liveChildren(agent)) this.stopTree(c, f.why ?? `"${agent.name}" ended before this agent finished.`, 'agent');
        return;
      case 'report': {
        const parent = this.parent(agent);
        if (parent) this.report(parent, agent, f.status, f.text);
        return;
      }
      case 'childEndedQuietly': {
        const parent = this.parent(agent);
        if (parent) this.settle(parent);
        return;
      }
      case 'remind': // batched per recipient by checkWaitsOn
        return;
      case 'noAnswer': {
        const r = this.agents.get(f.from);
        const name = r?.name ?? f.from;
        agent.addItem({ kind: 'notice', level: 'info', text: `No answer from "${name}".` });
        this.deliverTo(agent, `No answer from "${name}"; carry on with your best judgment or report what you have.`, 'masthead');
        return;
      }
      case 'save':
        this.host.metaChanged(this);
        return;
      default:
        void st;
    }
  }

  /** Delivers a message from an agent or from Masthead; held while the recipient is paused at a usage limit. A `wait_for_news` it is in ends. */
  private deliverTo(agent: Agent, content: string, from: 'agent' | 'masthead', wake: Wake = { kind: 'note' }): void {
    if (agent === this.lead) content = this.withAskNote(content);
    this.apply(agent, { type: 'Input', from });
    this.waits.wake(agent.id, wake);
    if (this.st(agent).holds.pause) {
      const list = this.held.get(agent.id) ?? [];
      list.push(content);
      this.held.set(agent.id, list);
    } else agent.deliver(content);
  }

  /** A sub-agent under `agent` ended without a report: if `agent` was only waiting on it, move it on. */
  private settle(agent: Agent): void {
    this.apply(agent, { type: 'ChildEnded', reported: false });
  }

  private report(parent: Agent, child: Agent, status: string, text: string): void {
    const canReceive = this.isLead(parent) || parent.live;
    if (!canReceive) return;
    parent.addItem({ kind: 'inbound', via: 'report', from: child.name, text: text.trim() || '(no report text)', status: child.status });
    this.deliverTo(parent, reportEnvelope(child.name, child.tier, status, text), 'agent', { kind: 'report', from: child.name });
    if (this.isLead(parent)) this.tidySoon('report');
  }

  private hasBackgroundWork(agent: Agent): boolean {
    return (agent as { hasBackgroundWork?: boolean }).hasBackgroundWork === true;
  }

  // ---- clocks and the shared timer ----

  private now(): number {
    return (this.host.clock ?? REAL_CLOCK).now();
  }

  /** Awake time, for durations (see Clock.active). */
  private active(): number {
    const c = this.host.clock ?? REAL_CLOCK;
    return c.active ? c.active() : c.now();
  }

  private needsTimer(): boolean {
    const runLimit = this.host.settings().maxRunMinutes > 0;
    // While anything works, the tidying thresholds are checked every TIDY_CHECK_MS (tidy.ts).
    const tidy = this.autoCompactOn();
    for (const a of this.agents.values()) {
      const st = this.states.get(a.id);
      if (st?.holds.pause || st?.holds.backgroundSince !== undefined) return true;
      if (runLimit && a.live && !this.isLead(a)) return true;
      if (tidy && (a.live || (this.isLead(a) && a.busy))) return true;
    }
    return false;
  }

  private ensureTimer(): void {
    if (!this.stopTimer && this.needsTimer()) this.stopTimer = (this.host.clock ?? REAL_CLOCK).every(TICK_MS, () => this.tick());
  }

  /** Every 30 s: resume agents whose usage limit has reset, the background cap and notice, and the run-time limit. */
  tick(): void {
    const settings = this.host.settings();
    const maxRunMs = settings.maxRunMinutes * 60_000;
    const capMs = backgroundCapMs(settings);
    for (const a of [...this.agents.values()]) {
      if (!this.states.has(a.id)) continue;
      // Already in a turn (the person woke it): the pause just ends; a note would cost an extra turn.
      this.apply(a, { type: 'Tick', maxRunMs, backgroundCapMs: capMs }, { inTurn: a.status === 'running' && a.busy });
      this.tellBackgroundLong(a);
    }
    if (this.now() - this.lastTidyTick >= TIDY_CHECK_MS) {
      this.lastTidyTick = this.now();
      this.tidyCheck('timer');
    }
    if (!this.needsTimer()) {
      this.stopTimer?.();
      this.stopTimer = null;
    }
  }

  // ---- waiting for an answer ----

  /**
   * `r`'s turn ended. Agents waiting for its answer get one reminder sent to it. After that, a non-lead
   * recipient's askers are told there is no answer, so nobody waits for ever; the lead's keep waiting,
   * since the lead may be asking the person, who can also answer them directly. If the person
   * interrupted the turn, the askers are told at once.
   */
  private checkWaitsOn(r: Agent, interrupted: boolean): void {
    const remind: Agent[] = [];
    for (const waiter of this.waitersOn(r)) {
      const fx = this.apply(waiter, { type: 'RecipientTurnEnded', recipientIsLead: this.isLead(r), interrupted });
      if (fx.some((f) => f.type === 'remind')) remind.push(waiter);
    }
    if (remind.length === 0) return;
    const names = remind.map((a) => `"${a.name}"`).join(', ');
    r.addItem({ kind: 'notice', level: 'info', text: `Reminded: ${names} still waiting for an answer.` });
    const are = remind.length > 1 ? 'are' : 'is';
    this.deliverTo(
      r,
      this.isLead(r)
        ? `${names} ${are} still waiting for your answer. Answer with send_message, or ask the person; it keeps waiting.`
        : `${names} ${are} still waiting for your answer. Reply with send_message, even if only to say you cannot help.`,
      'masthead',
    );
  }

  /** `r` ended: nobody can wait for its answer any more. */
  private releaseWaitsOn(r: Agent): void {
    for (const waiter of this.waitersOn(r)) this.apply(waiter, { type: 'RecipientEnded' });
  }

  private waitersOn(r: Agent): Agent[] {
    return [...this.agents.values()].filter((a) => this.states.get(a.id)?.holds.answer?.from === r.id);
  }

  // ---- the wait tool and parking (docs/plans/0.3.0/waiting-and-limits.md) ----

  private readonly waits = new Waits((ms, fn) => this.after(ms, fn));

  private after(ms: number, fn: () => void): () => void {
    const c = this.host.clock;
    if (c?.after) return c.after(ms, fn);
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
  }

  /** The longest `wait_for_news` for this agent's backend (every backend Masthead knows holds WAIT_MAX_SECONDS). */
  waitMax(_agent: Agent): number {
    return WAIT_MAX_SECONDS;
  }

  /**
   * The wait tool (`wait_for_news`): up to `seconds`, ending early when something reaches the agent (wake). Counted like an
   * approval card (the run clock stops); a helper with no background work parks meanwhile, and takes its
   * slot back before the call returns, so it never works without one.
   */
  async wait(agent: Agent, seconds: number): Promise<string> {
    const secs = Math.max(1, Math.min(this.waitMax(agent), Math.trunc(Number.isFinite(seconds) ? seconds : 1)));
    if (agent.info.waitUntil !== undefined) return 'Error: you are already waiting.';
    if (!agent.live) return 'The wait was cancelled.';
    const early = this.waits.wakeInStep(agent.id);
    if (early) return waitText(early, 0, true);
    this.apply(agent, { type: 'WaitStarted' });
    agent.info.waitUntil = this.now() + secs * 1000;
    agent.info.activitySince = Date.now();
    this.host.agentChanged(this, agent);
    if (this.parkingOn() && !this.isLead(agent) && !this.hasBackgroundWork(agent) && this.st(agent).holds.approvals === 0) agent.park();
    const end = await this.waits.start(agent.id, secs * 1000);
    // Inside a blocking call is a safe place to wait for a slot: the model is not in the middle of anything.
    const placed = end === 'cancelled' ? false : await agent.reclaimPlace();
    this.endWait(agent);
    return placed ? waitText(end, secs) : waitText('cancelled', secs);
  }

  /** The agent's wait is over, whichever way: the machine and the page stop showing it. */
  private endWait(agent: Agent): void {
    const pending = this.waits.cancel(agent.id);
    if (agent.info.waitUntil === undefined && !pending) return;
    if ((this.states.get(agent.id)?.holds.waits ?? 0) > 0) this.apply(agent, { type: 'WaitEnded' });
    this.clearWaitUntil(agent);
  }

  private clearWaitUntil(agent: Agent): void {
    if (agent.info.waitUntil === undefined) return;
    agent.info.waitUntil = undefined;
    agent.info.activitySince = Date.now();
    this.host.agentChanged(this, agent);
  }

  /** Waiting helpers give their slot back (setting parkWhileWaiting, on unless false). */
  private parkingOn(): boolean {
    return this.host.settings().parkWhileWaiting !== false;
  }

  /**
   * A helper that is only waiting between turns, on its helpers or an answer, with nothing it could start by
   * itself (no background work, no pause, nothing unanswered), gives its slot back (Agent.park).
   */
  private maybePark(agent: Agent): void {
    if (!this.parkingOn() || this.isLead(agent) || agent.parked || !agent.hasProcess || agent.busy) return;
    const st = this.states.get(agent.id);
    if (!st || st.phase !== 'waiting' || st.archived) return;
    const h = st.holds;
    if (h.pause || h.background > 0 || this.hasBackgroundWork(agent) || h.approvals > 0) return;
    if (h.children === 0 && !h.answer) return;
    agent.park();
  }

  /** For list_agents: working places of the tier the viewer starts, across all chats. */
  private placesLine(viewer: Agent): string | null {
    const child = this.nextTier(viewer.tier);
    const cap = child ? this.spec(child).max : 0;
    if (!child || cap <= 0) return null;
    const s = this.scheduler;
    const queued = s.queued(child);
    const parked = s.parked(child);
    return `Places for ${this.label(child)} agents: ${s.running(child)} of ${cap} working${queued ? `, ${queued} queued` : ''}${parked ? `, ${parked} waiting without one` : ''} (all chats).`;
  }

  // ---- archived helpers and team compaction (docs/plans/0.2.0/compact.md) ----

  private archivedAgent(agent: Agent): boolean {
    return this.st(agent).archived === true;
  }

  /** Finished helpers that are not archived: what a compaction may archive. */
  private archivable(): Agent[] {
    return [...this.agents.values()].filter((a) => !this.isLead(a) && !a.live && !this.archivedAgent(a));
  }

  private setCompact(c: CompactState | undefined): void {
    this.meta.compact = c;
    this.host.metaChanged(this);
    this.host.compactChanged?.(this);
  }

  private compactRunning(): boolean {
    const c = this.meta.compact;
    return !!c && c.phase !== 'done' && c.phase !== 'cancelled';
  }

  /**
   * One line for the lead's next message from the person, once per conversation, when the team is big
   * or the lead's memory is getting full. Nothing happens unless the person types /compact.
   */
  private compactHint(): string | undefined {
    if (this.autoCompactOn() || this.meta.compactSuggested || this.compactRunning()) return undefined;
    const finished = this.archivable().length;
    const memory = this.memory(this.lead);
    if (finished < TIDY_HELPERS && !memory.full) return undefined;
    this.meta.compactSuggested = true;
    this.host.metaChanged(this);
    const why = finished >= TIDY_HELPERS ? `the team has ${finished} finished helpers` : `your memory is ${memory.words}`;
    return `Masthead: ${why}. You may suggest once, in your reply, that the person type /compact to tidy the team.`;
  }

  /** Automatic tidying is on for this conversation (the setting, unless the person switched it off here). */
  private autoCompactOn(): boolean {
    return this.host.settings().autoCompact !== false && this.meta.autoCompact !== false;
  }

  /** The person switches automatic tidying on or off for this conversation only. */
  setAutoCompact(on: boolean): void {
    this.meta.autoCompact = on ? undefined : false;
    this.host.metaChanged(this);
    // The lead's program window follows (it is relaunched between turns to take it).
    (this.lead as { applySettings?: (s: Settings) => void }).applySettings?.(this.host.settings());
  }

  /** The person pressed "Allow more" on the message guard's card: the tripped limits double for this chat. */
  allowMoreMessages(): void {
    this.guard.allowMore();
  }

  /** Helpers finished so far, archived ones included (the cool-down counts these). */
  private finishedTotal(): number {
    return [...this.agents.values()].filter((a) => !this.isLead(a) && !a.live).length;
  }

  /**
   * The lead's turn ended. A request it left unanswered is dropped (nothing archived); otherwise, with
   * automatic tidying on, past a threshold and outside the cool-down, tidying starts. Never while the
   * person has a question or approval open for the lead, and never twice for one crossing.
   */
  private leadTurnEndedForCompact(interrupted: boolean): void {
    const c = this.meta.compact;
    if (c?.phase === 'compacting') {
      void this.runCompact(); // the lead's turn is over: now it can compact (it is last in line)
      return;
    }
    // The runtime signals a turn end only once the messages we sent, including the request, are settled.
    if (c?.phase === 'asked') {
      this.setCompact({ ...c, phase: 'cancelled' });
      this.recordRun(c, 'cancelled');
      this.lead.addItem({ kind: 'notice', level: 'info', text: 'The lead did not choose who to keep, so the team was not tidied.' });
      return;
    }
    if (!interrupted) this.tidyCheck('turn-end');
  }

  /**
   * Whether to start tidying now, from any trigger (tidy.ts): past a threshold and outside the cool-down,
   * with automatic tidying on, no tidy running, and nothing of the person's open for the lead. The
   * helper count may start it mid-turn; a full memory only while the lead is between turns.
   */
  private tidyCheck(trigger: CompactTrigger): void {
    const lead = this.lead;
    // Not while the person has an approval, a question card (ask_person) or a pause open for the lead.
    if (!lead || this.tidyStopped || !this.autoCompactOn() || this.compactRunning() || this.st(lead).holds.approvals > 0 || this.openAsk || this.st(lead).holds.pause) return;
    const finishedNow = this.finishedTotal();
    const archivable = this.archivable().length;
    const memory = this.memory(lead);
    const mark = this.meta.compactMark ?? { finished: 0, memoryArmed: true };
    // Memory re-arms once it has dropped below the mark again (after a compaction); that check starts nothing.
    if (!mark.memoryArmed && !memory.full) {
      this.meta.compactMark = { ...mark, memoryArmed: true };
      this.host.metaChanged(this);
      return;
    }
    const helpers = archivable >= TIDY_HELPERS && finishedNow >= mark.finished + TIDY_HELPERS;
    // During a turn the lead's own program compacts it (Agent memoryWindow); Masthead's /compact waits.
    const full = mark.memoryArmed && memory.full && !this.inTurn(lead);
    if (!helpers && !full) return;
    this.meta.compactMark = { finished: finishedNow, memoryArmed: !full && mark.memoryArmed };
    this.startCompact('', { auto: true, trigger, reason: helpers ? `the team has ${archivable} finished helpers` : `the lead's memory is ${memory.words}` });
  }

  /** Checks the thresholds once, soon: several events in a row (a report and a helper ending) make one check. */
  private tidySoon(trigger: CompactTrigger): void {
    if (this.tidyQueued || this.tidyStopped || !this.autoCompactOn()) return;
    this.tidyQueued = trigger;
    setImmediate(() => {
      const t = this.tidyQueued;
      this.tidyQueued = null;
      if (t && !this.closed) this.tidyCheck(t);
    });
  }
  private tidyQueued: CompactTrigger | null = null;
  /** Stop all must not start work based on the helpers it just stopped. Reset on the person's next message. */
  private tidyStopped = false;
  /** Set by shutdown(): no check runs afterwards. */
  private closed = false;
  /** When the slow timer last checked the thresholds (wall clock). */
  private lastTidyTick = 0;

  /** An agent is in a turn (or about to start one): its memory cannot be compacted by Masthead now. */
  private inTurn(a: Agent): boolean {
    return a.status === 'running' || a.status === 'queued' || a.busy;
  }

  /** Whether an agent's memory counts as full (tidy.ts memoryFull with the compactTokens setting). */
  private memory(a: Agent): { full: boolean; words: string } {
    return memoryFull(a.info.usage, compactTokens(this.host.settings()));
  }

  /**
   * Starts tidying the team: the person typed /compact (optionally with words for the lead), or Masthead
   * started it (`auto`). The lead is asked to call compact_team; with nothing to archive, everyone just
   * compacts its memory.
   */
  startCompact(words: string, opts: { auto?: boolean; reason?: string; trigger?: CompactTrigger } = {}): void {
    const lead = this.lead;
    if (!opts.auto) lead.addItem({ kind: 'user', text: `/compact${words ? ` ${words}` : ''}` });
    if (this.compactRunning()) {
      if (!opts.auto) lead.addItem({ kind: 'notice', level: 'info', text: 'Tidying the team is already under way.' });
      return;
    }
    if (!opts.auto) this.meta.compactMark = { finished: this.finishedTotal(), memoryArmed: false };
    const base: CompactState = {
      id: randomUUID(),
      phase: 'asked',
      auto: this.autoCompactOn(),
      ...(opts.reason ? { reason: opts.reason } : {}),
      trigger: opts.trigger ?? (opts.auto ? 'turn-end' : 'person'),
      keep: [],
      archive: [],
      note: words,
      pending: [],
      compacted: [],
      failed: [],
      startedAt: this.now(),
    };
    if (this.archivable().length === 0) {
      // Nothing to archive: everyone just compacts its memory.
      this.setCompact({ ...base, phase: 'compacting', pending: this.compactOrder() });
      void this.runCompact();
      return;
    }
    this.setCompact(base);
    this.apply(lead, { type: 'Woken', by: 'person', parentCanReceive: false });
    this.apply(lead, { type: 'Input', from: opts.auto ? 'masthead' : 'person' });
    const why = opts.reason ? ` because ${opts.reason}` : words ? `: ${words}` : '';
    const how = base.auto
      ? 'The rest are archived and everyone who stays compacts its memory; the person is told afterwards.'
      : 'The person confirms on a card.';
    lead.deliver(
      `${opts.auto ? 'Masthead is tidying the team' : 'The person asked to tidy the team'}${why}. Call compact_team with the finished helpers to keep and why (helpers still working are kept anyway). ${how} Archived helpers' chats stay readable with read_archive.`,
    );
    this.touch();
  }

  /**
   * compact_team (the lead only, once asked): who to keep and why. With automatic tidying the rest are
   * archived at once; otherwise the person confirms on a card.
   */
  compactTeam(caller: Agent, keep: Array<{ name: string; why: string }>, note: string): string {
    if (!this.isLead(caller)) return 'Error: only the lead tidies the team.';
    const c = this.meta.compact;
    if (!c || c.phase !== 'asked') return 'Error: nobody asked to tidy the team now.';
    const kept = new Map<string, CompactKeep>();
    for (const k of keep) {
      const a = this.find(k.name, caller);
      if (!a || this.isLead(a) || this.archivedAgent(a)) return `Error: there is no helper named "${k.name}" in the team.`;
      kept.set(a.id, { name: a.name, why: k.why.trim().slice(0, 200) || 'kept by the lead' });
    }
    // Helpers still working cannot be archived; nor can anyone above a helper that stays.
    for (const a of this.agents.values()) {
      if (this.isLead(a) || this.archivedAgent(a) || !a.live) continue;
      if (!kept.has(a.id)) kept.set(a.id, { name: a.name, why: 'still working', forced: true });
    }
    // Nor helpers a restart cut off: their work is unfinished, not done.
    for (const a of this.archivable()) {
      if (cutOffByRestart(a) && !kept.has(a.id)) kept.set(a.id, { name: a.name, why: 'stopped by a restart before it finished', forced: true });
    }
    for (const id of [...kept.keys()]) {
      for (let p = this.parent(this.agents.get(id)!); p && !this.isLead(p); p = this.parent(p)) {
        if (!kept.has(p.id)) kept.set(p.id, { name: p.name, why: `started ${kept.get(id)!.name}, which stays`, forced: true });
      }
    }
    const archive = this.archivable().filter((a) => !kept.has(a.id)).map((a) => a.name);
    const next: CompactState = { ...c, keep: [...kept.values()], archive, note: note.trim().slice(0, 500) || c.note };
    const cut = [...kept.values()].filter((k) => k.forced && k.why === 'stopped by a restart before it finished').map((k) => k.name);
    const cutNote = cut.length ? ` Also kept, because a restart stopped them before they finished: ${cut.join(', ')}; resume or stop them.` : '';
    if (c.auto) {
      this.setCompact({ ...next, phase: 'archiving' });
      this.archiveAndCompact();
      return `Archiving ${archive.length} and keeping ${kept.size}; then everyone who stays compacts its memory, you last. The person is told.${cutNote}`;
    }
    this.setCompact({ ...next, phase: 'proposed' });
    return `The person sees a card: keep ${kept.size}, archive ${archive.length}. You will hear the outcome.${cutNote}`;
  }

  /** The person's answer to the card: which helpers to keep (forced ones always stay), and whether to go ahead. */
  answerCompact(id: string, keepNames: string[], accept: boolean): void {
    const c = this.meta.compact;
    if (!c || c.id !== id || c.phase !== 'proposed') return;
    if (!accept) {
      this.setCompact({ ...c, phase: 'cancelled' });
      this.recordRun(c, 'cancelled');
      this.lead.addItem({ kind: 'notice', level: 'info', text: 'The person declined the team compaction.' });
      return;
    }
    const want = new Set(keepNames.map((n) => n.toLowerCase()));
    const keep = c.keep.filter((k) => k.forced || want.has(k.name));
    for (const name of c.archive) if (want.has(name)) keep.push({ name, why: 'kept by the person' });
    const keepSet = new Set(keep.map((k) => k.name));
    const archive = this.archivable().filter((a) => !keepSet.has(a.name)).map((a) => a.name);
    this.setCompact({ ...c, phase: 'archiving', keep, archive });
    this.archiveAndCompact();
  }

  /** Archives the chosen helpers (idempotent, so a restart may run it again), then starts compacting. */
  private archiveAndCompact(): void {
    const c = this.meta.compact!;
    const now = this.now();
    const archived: string[] = [];
    for (const name of c.archive) {
      const a = this.find(name);
      if (!a || a.live || this.isLead(a)) continue;
      this.apply(a, { type: 'Archive' });
      if (this.archivedAgent(a) && a.info.archived === undefined) {
        a.info.archived = now;
        this.host.agentChanged(this, a);
        this.host.agentProcessesEnded?.(this.meta.id, a.id);
        this.host.agentArchived?.(this.meta.id, this.agentIndex(a));
      }
      if (this.archivedAgent(a)) archived.push(name);
    }
    this.setCompact({ ...c, phase: 'compacting', archive: archived, pending: this.compactOrder() });
    void this.runCompact();
  }

  /** Everyone who stays, helpers first and the lead last. */
  private compactOrder(): string[] {
    const helpers = [...this.agents.values()].filter((a) => !this.isLead(a) && !this.archivedAgent(a) && (a.sessionId !== null || a.live));
    return [...helpers.map((a) => a.name), this.lead.name];
  }

  private compactingId: string | null = null;

  /**
   * Compacts each pending agent's memory: helpers up to COMPACT_PARALLEL at once, then the lead (last,
   * once its turn is over). A helper that is working is skipped. `pending` loses each name as it finishes.
   */
  private async runCompact(): Promise<void> {
    const initial = this.meta.compact;
    if (initial?.phase !== 'compacting' || this.compactingId === initial.id) return;
    this.compactingId = initial.id;
    try {
      const active = () => (this.meta.compact?.phase === 'compacting' && this.meta.compact.id === initial.id && !this.closed ? this.meta.compact : null);
      const leadName = this.lead.name;
      // Older saved flows did not track completed names. Retain the recoverable progress on resume.
      const compacted = initial.compacted?.slice() ?? this.compactOrder().filter((name) =>
        !initial.pending.includes(name) && !initial.failed.some((f) => f.name === name));
      const inFlight = new Set<string>();
      const finish = (name: string, failed: CompactFailure | undefined) => {
        const now = active();
        if (!now) return; // cancelled meanwhile
        if (!failed) compacted.push(name);
        this.setCompact({ ...now, pending: now.pending.filter((n) => n !== name), compacted: [...compacted], failed: failed ? [...now.failed, failed] : now.failed });
      };
      const worker = async () => {
        for (;;) {
          const name = active()?.pending.find((n) => n !== leadName && !inFlight.has(n));
          if (name === undefined) return;
          inFlight.add(name);
          finish(name, await this.compactOne(name, () => active() !== null));
        }
      };
      await Promise.all(Array.from({ length: TIDY_PARALLEL }, worker));
      const c = active();
      if (!c) return;
      if (c.pending.includes(leadName)) {
        // The lead is usually inside the turn that called compact_team: it compacts when that turn ends.
        const a = this.lead;
        if (a.status === 'running' || a.status === 'queued' || a.busy) return;
        finish(leadName, await this.compactOne(leadName, () => active() !== null));
      }
      const end = active();
      if (!end) return;
      this.setCompact({ ...end, phase: 'done' });
      this.lead.addItem({ kind: 'notice', level: 'info', text: compactSummary(end, this.compactOrder().length) });
      this.recordRun(end, 'done');
    } finally {
      if (this.compactingId === initial.id) this.compactingId = null;
    }
  }

  /** One agent's compaction: undefined when done (or nothing to do), else why not. */
  private async compactOne(name: string, active: () => boolean): Promise<CompactFailure | undefined> {
    const a = this.find(name);
    if (!a || this.archivedAgent(a)) return { name, why: 'no longer available' };
    if (a.status === 'running' || a.status === 'queued' || (a.busy && !this.isLead(a))) return { name, why: 'still working' };
    return this.compactAgent(a, active);
  }

  /** Compactions running or waiting in this conversation: TIDY_PARALLEL at once, team tidies and helpers' own together. */
  private readonly compactions = new Limiter(TIDY_PARALLEL);

  /** Runs one agent's compaction in turn with the others; a helper hears afterwards who it is and what it owes. */
  private async compactAgent(a: Agent, active = () => true): Promise<CompactFailure | undefined> {
    if (typeof a.compact !== 'function') return { name: a.name, why: 'this agent program cannot compact its memory' };
    const note = this.isLead(a) ? undefined : this.compactNote(a);
    try {
      const result = await this.compactions.run(() => active() ? a.compact(note ? { note } : undefined) : Promise.resolve({ ok: false, error: 'compaction cancelled', brief: undefined }));
      if (result.ok) return undefined;
      return { name: a.name, why: result.error ?? 'compaction failed', ...(result.brief ? { brief: result.brief } : {}) };
    } catch (e) {
      return { name: a.name, why: String((e as Error)?.message ?? e) };
    } finally {
      this.maybePark(a);
    }
  }

  /** Put before a compacted helper's next message, once: the summary may have dropped who it works for. */
  private compactNote(a: Agent): string {
    const parent = this.parent(a);
    const task = a.info.task.replace(/\s+/g, ' ').trim();
    const waits = this.liveChildren(a).map((c) => c.name);
    const said = task.length > 300 ? `${task.slice(0, 299)}…` : task || '(see above)';
    return `[Masthead compacted your memory. You are ${a.name}${parent ? `, started by ${parent.name}` : ''}. Your task: ${said}${/[.!?…]$/.test(said) ? '' : '.'}${a.owesReport && parent ? ` Your final message is your report to ${parent.name}.` : ''}${waits.length ? ` Still working for you: ${waits.join(', ')}.` : ''}]`;
  }

  /** Adds a finished or cancelled tidy to the history kept with the chat, and tells the page. */
  private recordRun(c: CompactState, outcome: 'done' | 'cancelled'): void {
    const compacted = c.compacted ?? [];
    const archived = c.phase === 'asked' || c.phase === 'proposed' ? [] : c.archive;
    this.addRun({ at: c.startedAt, ms: Math.max(0, this.now() - c.startedAt), trigger: c.trigger ?? (c.auto ? 'turn-end' : 'person'), ...(c.reason ? { reason: c.reason } : {}), outcome, archived, compacted, failed: c.failed });
  }

  private addRun(run: Parameters<typeof withRun>[1]): void {
    this.meta.compactHistory = withRun(this.meta.compactHistory, run);
    this.host.metaChanged(this);
    this.host.compactChanged?.(this);
  }

  // ---- a helper's own memory (tidy.ts) ----

  /** Helpers whose own compaction failed lately, and when: not tried again for HELPER_RETRY_MS. */
  private helperFailed = new Map<string, number>();

  /**
   * A helper whose memory is full compacts at a safe point: `waiting` when its turn ended and it waits
   * with its process up; `wake` just before the next piece of work is delivered to a finished one (the
   * message waits in its backlog until the compaction ends). Only with a free place among
   * TIDY_PARALLEL: a helper never queues for this.
   */
  private helperMemoryCheck(a: Agent, at: 'waiting' | 'wake'): void {
    if (this.isLead(a) || !this.autoCompactOn() || this.archivedAgent(a) || !a.sessionId) return;
    const compacting = (a as { compacting?: boolean }).compacting;
    if (compacting || this.hasBackgroundWork(a) || this.compactions.running >= TIDY_PARALLEL) return;
    if (at === 'waiting' && (this.st(a).phase !== 'waiting' || a.busy || !a.hasProcess)) return;
    if (at === 'wake' && (a.busy || a.hasProcess)) return;
    if (this.now() - (this.helperFailed.get(a.id) ?? -Infinity) < HELPER_RETRY_MS) return;
    // A tidy compacts this one anyway (it is in its list): no second compaction.
    if (this.meta.compact?.phase === 'compacting' && this.meta.compact.pending.includes(a.name)) return;
    const memory = this.memory(a);
    if (!memory.full) return;
    const started = this.now();
    const reason = `${a.name}'s memory is ${memory.words}`;
    void this.compactAgent(a).then((failure) => {
      if (failure) this.helperFailed.set(a.id, this.now());
      else this.helperFailed.delete(a.id);
      if (this.closed) return;
      this.addRun({ at: started, ms: Math.max(0, this.now() - started), trigger: 'helper-memory', reason, outcome: 'done', archived: [], compacted: failure ? [] : [a.name], failed: failure ? [failure] : [] });
    });
  }

  /** The person cancels the compaction (until its compacting step ends). Archived helpers stay archived. */
  cancelCompact(): void {
    const c = this.meta.compact;
    if (!c || !this.compactRunning()) return;
    this.setCompact({ ...c, phase: 'cancelled' });
    this.recordRun(c, 'cancelled');
    this.lead.addItem({ kind: 'notice', level: 'info', text: 'Team compaction cancelled.' });
  }

  /** The person restores an archived helper to the team. */
  restoreAgent(agentId: string): void {
    const a = this.agents.get(agentId);
    if (!a || !this.archivedAgent(a)) return;
    this.apply(a, { type: 'Unarchive' });
    a.info.archived = undefined;
    this.host.agentChanged(this, a);
    this.host.metaChanged(this);
  }

  /** After a restart: carry on with a compaction that was under way. */
  private resumeCompact(): void {
    const c = this.meta.compact;
    if (!c) return;
    if (c.phase === 'asked') {
      // The lead's request was cut off with its process; the person can type /compact again.
      this.setCompact({ ...c, phase: 'cancelled' });
      this.recordRun(c, 'cancelled');
      this.lead.addItem({ kind: 'notice', level: 'info', text: 'Masthead restarted before the lead proposed a compaction. Type /compact again to start over.' });
    } else if (c.phase === 'archiving') this.archiveAndCompact();
    else if (c.phase === 'compacting') void this.runCompact();
  }

  /**
   * read_archive: without a name, an index of the archived helpers; with a name, that helper's chat as
   * plain text, a page at a time, optionally only the lines matching `search` (with one line of context).
   */
  readArchive(_viewer: Agent, name?: string, page = 1, search?: string): string {
    const archived = [...this.agents.values()].filter((a) => this.archivedAgent(a));
    if (!name) {
      const runs = historyLines(this.meta.compactHistory?.slice(-5), (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' '));
      const tidies = runs.length ? `\n\nLast tidying runs (UTC):\n${runs.join('\n')}` : '';
      if (!archived.length) return `No archived helpers.${tidies}`;
      return archived
        .map((a) => {
          const job = a.info.title || a.info.task.replace(/\s+/g, ' ').slice(0, 120);
          const when = a.info.archived ? new Date(a.info.archived).toISOString().slice(0, 16).replace('T', ' ') : '?';
          const report = this.lastWords(a);
          return `- ${a.name}: ${this.label(a.tier)}${job ? `, ${job}` : ''}, archived ${when}${report ? `\n  Report: ${report}` : ''}`;
        })
        .join('\n') + tidies;
    }
    // Any finished helper's chat, archived or not; never the lead's, nor a helper still working.
    const a = this.find(name);
    const finished = (x: Agent) => x.status === 'done' || x.status === 'stopped' || x.status === 'failed';
    if (!a || this.isLead(a) || !(this.archivedAgent(a) || finished(a))) {
      return `Error: there is no finished or archived helper named "${name}". Call read_archive without a name for the archived ones, or list_agents.`;
    }
    let lines = this.chatLines(a);
    if (search?.trim()) {
      const w = search.trim().toLowerCase();
      const keep = new Set<number>();
      lines.forEach((l, i) => {
        if (l.toLowerCase().includes(w)) for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < lines.length) keep.add(j);
      });
      lines = [...keep].sort((x, y) => x - y).map((i) => lines[i]!);
      if (!lines.length) return `No lines in ${a.name}'s chat mention "${search.trim()}".`;
    }
    const text = lines.join('\n');
    const pages = Math.max(1, Math.ceil(text.length / ARCHIVE_PAGE_CHARS));
    const n = Math.min(Math.max(1, Math.trunc(page)), pages);
    const body = text.slice((n - 1) * ARCHIVE_PAGE_CHARS, n * ARCHIVE_PAGE_CHARS);
    return `${a.name}'s chat, page ${n} of ${pages}${search?.trim() ? ` (lines with "${search.trim()}")` : ''}:\n${body}${n < pages ? `\n[More: read_archive with page ${n + 1}.]` : ''}`;
  }

  /** The first lines of an agent's final message, for the archive index. */
  private lastWords(a: Agent): string {
    const items = this.host.readItems?.(this.meta.id, a.id) ?? [];
    const last = [...items].reverse().find((i) => i.kind === 'text') as { text?: string } | undefined;
    const text = (last?.text ?? a.lastText ?? '').trim();
    return text.split('\n').filter((l) => l.trim()).slice(0, 2).join(' ').slice(0, 300);
  }

  private chatLines(a: Agent): string[] {
    const out: string[] = [];
    for (const i of this.host.readItems?.(this.meta.id, a.id) ?? []) {
      if (i.kind === 'user') out.push(`Person: ${i.text}`);
      else if (i.kind === 'text') out.push(`${a.name}: ${i.text}`);
      else if (i.kind === 'inbound') out.push(`[${i.via} from ${i.from}] ${i.text}`);
      else if (i.kind === 'tool') out.push(`[tool ${i.name}] ${JSON.stringify(i.input).slice(0, 200)}${i.result ? ` -> ${i.result.slice(0, 300)}` : ''}`);
      else if (i.kind === 'notice') out.push(`(${i.brief ?? i.text})`);
    }
    return out.flatMap((l) => l.split('\n'));
  }

  // ---- TeamActions: what the agents' tools do ----

  // ---- the lead's questions to the person (ask_person; server/core/ask.ts) ----

  /** The open ask_person question, if any: one per conversation, saved with it. */
  private openAsk: OpenAsk | null = null;
  /** The person closed the lead's question without answering; the next delivery to the lead says so once. */
  private askDismissed = false;

  /** The open question, for the app to show its card (also after a restart). */
  openQuestion(): OpenAsk | null {
    return this.openAsk;
  }

  /** ask_person: opens the question (replacing an open one) and returns at once. */
  ask(agent: Agent, raw: unknown): string {
    if (!this.isLead(agent)) return 'Error: only the lead can ask the person.';
    const questions = readQuestions(raw);
    if (typeof questions === 'string') return questions;
    if (this.openAsk) this.host.askClosed?.(this, this.openAsk.id);
    this.openAsk = { id: randomUUID(), agentId: agent.id, questions, ts: this.now() };
    this.askDismissed = false;
    this.host.askOpened?.(this, this.openAsk);
    this.host.metaChanged(this);
    return ASK_SHOWN;
  }

  /** The person answered the card (answers keyed by question text): it goes to the lead as their message. */
  answerAsk(id: string, given: Record<string, unknown>): void {
    const ask = this.openAsk;
    if (!ask || ask.id !== id) return;
    this.openAsk = null;
    const { text, answers } = answerMessage(ask.questions, given);
    this.userSend(text, undefined, undefined, undefined, answers);
  }

  /** The person closed the card without answering: no turn starts; the lead hears of it with its next message. */
  dismissAsk(id: string): void {
    if (!this.openAsk || this.openAsk.id !== id) return;
    this.openAsk = null;
    this.askDismissed = true;
    this.lead.addItem({ kind: 'notice', level: 'info', text: ASK_CLOSED_NOTICE });
    this.host.metaChanged(this);
  }

  /** Anything the person sends the lead answers its question in their own words: the card goes. */
  private personWroteToLead(): void {
    if (this.openAsk) {
      this.host.askClosed?.(this, this.openAsk.id);
      this.openAsk = null;
    }
    this.askDismissed = false;
  }

  /** What an agent or Masthead sends the lead, with a line on its question when there is one to give. */
  private withAskNote(content: string): string {
    if (this.openAsk) return `${ASK_STILL_OPEN}\n\n${content}`;
    if (!this.askDismissed) return content;
    this.askDismissed = false;
    this.host.metaChanged(this);
    return `${ASK_CLOSED}\n\n${content}`;
  }

  private storedAsk(): Pick<StoredConversation, 'ask' | 'askDismissed'> {
    return { ...(this.openAsk ? { ask: this.openAsk } : {}), ...(this.askDismissed ? { askDismissed: true } : {}) };
  }

  private restoreAsk(stored: StoredConversation): void {
    this.openAsk = readOpenAsk(stored.ask, this.meta.leadId);
    this.askDismissed = !this.openAsk && stored.askDismissed === true;
  }

  autoEffort(): boolean {
    return this.host.settings().autoEffort;
  }

  childTier(tier: Tier): Tier | null {
    return this.nextTier(tier);
  }

  /** The name of the model a tier is set to, as agents and people read it. */
  label(tier: Tier): string {
    return this.spec(tier).label || modelLabel(this.spec(tier).model);
  }

  spawn(parent: Agent, rawTitle: string, task: string, effort: Effort | undefined): string {
    const tier = this.nextTier(parent.tier);
    if (!tier) return `Error: ${this.label(parent.tier)} agents cannot start other agents.`;
    const s = this.host.settings();
    const cap = this.spec(tier).max;
    if (cap <= 0) return `Error: ${this.label(tier)} agents are switched off in the settings. Do this work yourself.`;
    // A level on a program that is missing or signed out cannot start; the rest of the team works.
    const problem = this.programMissing(this.spec(tier).backend);
    if (problem) return `Error: ${this.label(tier)} agents cannot start: ${problem} Do this work yourself or ask another agent, and tell the person if it matters.`;
    // The tool lists the levels the tier's program had when the caller launched; the tier may have moved since.
    if (effort && !this.tierCaps(tier).efforts.includes(effort)) return `Error: ${this.label(tier)} agents run on a program without ${effort} effort. Leave effort out or pick another.`;
    if (this.agents.size >= MAX_AGENTS) return `Error: this conversation already has ${MAX_AGENTS} agents. Reuse one with send_message.`;
    if (!task.trim()) return 'Error: the task is empty.';

    // Names are handed out in order, so the person can call any agent by a name they can say.
    let index = this.agents.size;
    let name = agentName(index);
    while (this.find(name)) name = agentName(++index);
    const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 60);

    const ceiling = this.spec(tier).effort;
    const startEffort = s.autoEffort ? capEffort(effort ?? 'low', ceiling) : ceiling;
    const info = this.newInfo({ id: randomUUID(), name, tier, parentId: parent.id, title, task: clip(task.trim(), TASK_PREVIEW), status: 'queued', effort: startEffort });
    const agent = new Agent(info, this, { owesReport: true, seed: task });
    this.states.set(agent.id, initial(false));
    const willQueue = this.scheduler.running(tier) >= cap || this.scheduler.queued(tier) > 0;
    this.addAgent(agent);
    agent.addItem({ kind: 'inbound', via: 'task', from: parent.name, text: task });
    agent.start();
    this.touch();
    return `Started ${this.label(tier)} agent "${name}"${title ? ` (${title})` : ''} at ${startEffort} effort${willQueue ? ` (queued: ${cap} may run at once)` : ''}. Its report will arrive as a message when it finishes.`;
  }

  message(from: Agent, to: string, text: string, wait = false): string {
    const target = this.find(to, from);
    if (!target) return `Error: there is no agent named "${to}". Use list_agents to see the names.`;
    if (target === from) return 'Error: that is you.';
    if (this.archivedAgent(target)) return `Error: "${target.name}" is archived and cannot be woken. Read its chat with read_archive.`;
    if (!target.live && this.st(target).stoppedByPerson) return `Error: the person stopped "${target.name}"; only they can wake it.`;
    if (this.tierOff(target)) return `Error: ${this.label(target.tier)} agents are switched off in the settings, so "${target.name}" cannot be woken.`;
    const problem = !target.live ? this.backendProblem(target)?.agents : undefined;
    if (problem) return `Error: "${target.name}" cannot be woken: ${problem} Do this work yourself or ask another agent.`;
    const refused = this.guardMessage(from, target);
    if (refused) return refused;
    if (this.agentMessages < MAX_AGENT_MESSAGES) this.agentMessages++;
    const wasLive = target.live;
    const statusBefore = target.status;
    const parent = this.parent(target);
    // A woken sub-agent owes its parent a fresh report, whoever woke it, if the parent can still receive
    // one (as in report()). An agent that is already live keeps the debt it has, so nothing is reported twice.
    const reportsTo = !wasLive && parent && (this.isLead(parent) || parent.live) ? parent : null;
    if (!wasLive && !this.isLead(target)) this.apply(target, { type: 'Woken', by: 'agent', parentCanReceive: reportsTo !== null });
    // Any message from the agent someone waits on is its answer (it is read in the turn this message starts).
    if (this.st(target).holds.answer?.from === from.id) this.apply(target, { type: 'AnswerArrived' }, { busy: true });
    // Only a sub-agent may wait, and only for its parent or the lead, who are bound to see the question.
    const waits = wait && !this.isLead(from) && (target === this.parent(from) || target === this.lead);
    if (waits) this.apply(from, { type: 'Asked', from: target.id });
    target.addItem({ kind: 'inbound', via: 'message', from: from.name, text });
    if (waits && target === this.lead) {
      target.addItem({ kind: 'notice', level: 'info', text: `"${from.name}" is waiting for an answer to this. You can also answer it yourself by messaging ${from.name} directly.` });
    }
    // A finished helper whose memory is full compacts first; the message waits until it has.
    if (!wasLive && !this.isLead(target)) this.helperMemoryCheck(target, 'wake');
    // A message from the parent is answered by the report; anyone else needs send_message.
    this.deliverTo(target, messageEnvelope(from.name, from.tier, text, waits ? 'wait' : parent !== from ? 'reply' : undefined), 'agent', { kind: 'message', from: from.name });
    this.touch();
    const state = this.isLead(target) ? 'the lead' : wasLive ? statusBefore : `was ${statusBefore}, now resuming`;
    const where = reportsTo && reportsTo !== from ? ` Its report goes to "${reportsTo.name}"; it answers you only with send_message.` : '';
    const waitNote = waits
      ? ' End your turn when you have nothing else to do; you resume when the answer arrives.'
      : wait
        ? ' (Not waiting: you can wait only for your parent or the lead.)'
        : '';
    return `Delivered to "${target.name}" (${state}).${where}${waitNote}`;
  }

  list(viewer: Agent): string {
    const now = this.now();
    const awake = this.active();
    const archived = [...this.agents.values()].filter((a) => this.archivedAgent(a)).length;
    // A team on more than one program names each agent's (nothing extra for one program).
    const mixed = new Set([...this.agents.values()].map((a) => this.backendId(a))).size > 1;
    const lines = [...this.agents.values()].filter((a) => !this.archivedAgent(a)).map((a) => {
      const by = this.parent(a)?.name;
      const you = a === viewer ? ' (you)' : '';
      const job = a.info.title || a.info.task.replace(/\s+/g, ' ').slice(0, 120);
      const task = job ? ` — ${job}` : '';
      const st = this.st(a);
      const w = a.live ? st.holds.answer : undefined;
      let state: string = a.status;
      if (w) state = w.from === viewer.id ? 'waiting for your answer' : `waiting for an answer from ${this.agents.get(w.from)?.name ?? '?'}`;
      if (st.holds.pause) state = `paused until ${clockTime(st.holds.pause.until)} (usage limit)`;
      const bg = st.holds.backgroundSince;
      if (bg !== undefined) state = `waiting on a background command for ${duration(awake - bg)}`;
      if (a.info.waitUntil !== undefined) state = `waiting (wait_for_news) until ${clockTime(a.info.waitUntil)}`;
      if (a.info.parked) state += ', not holding a working place';
      if (cutOffByRestart(a)) state = 'stopped by a restart before it finished';
      if (a.status === 'running' && a.info.activity) state += `: ${a.info.activity}`;
      const facts = [state];
      const since = st.liveSince;
      if (a.live && since !== undefined) facts.push(`for ${duration(awake - since)}`);
      else if (a.info.endedAt) facts.push(`ended ${duration(now - a.info.endedAt)} ago`);
      if (a.info.usage.context > 0) facts.push(`${Math.round(a.info.usage.context / 1000)}k ctx`);
      if (a.info.usage.costUsd > 0) facts.push(costFact(a.info.usage));
      facts.push(`${a.info.effort} effort`);
      if (by) facts.push(`started by ${by}`);
      const on = mixed ? ` on ${this.host.backendLabel?.(this.backendId(a)) ?? this.backendId(a)}` : '';
      return `- ${a.name}${you}: ${this.label(a.tier)}${on}, ${facts.join(', ')}${task}`;
    });
    if (archived) lines.push(`${archived} archived helper${archived > 1 ? 's' : ''}: read ${archived > 1 ? 'their chats' : 'its chat'} with read_archive.`);
    const places = this.placesLine(viewer);
    return (places ? [places, ...lines] : lines).join('\n');
  }

  stop(caller: Agent, name: string): string {
    const target = this.find(name, caller);
    if (!target) return `Error: there is no agent named "${name}".`;
    if (this.archivedAgent(target)) return `"${target.name}" is archived (not running).`;
    if (!this.isAncestor(caller, target)) return `Error: you can only stop agents started by you or below you.`;
    if (!target.live) return `"${target.name}" is not running (${target.status}).`;
    // The caller asked for this, so it does not need a report about it (row 24); its parent may move on.
    for (const c of this.children(target)) this.stopTree(c, `Stopped by "${caller.name}".`, 'agent');
    this.host.cancelPermissions(target.id);
    this.apply(target, { type: 'Stop', by: 'agent', why: `Stopped by "${caller.name}".` });
    return `Stopped "${target.name}" and everything under it.`;
  }

  setOwnEffort(agent: Agent, level: Effort, reason: string): string {
    const s = this.host.settings();
    if (!s.autoEffort) return 'Error: automatic effort is switched off in the settings.';
    const ceiling = this.spec(agent.tier).effort;
    const current = agent.info.effort;
    if (level === current) return `You are already at ${current} effort.`;
    if (effortRank(level) > effortRank(ceiling)) return `Error: ${this.label(agent.tier)} agents may go up to ${ceiling} effort; you are at ${current}. The person sets that limit.`;
    const lowering = effortRank(level) < effortRank(current);
    const parent = this.parent(agent);
    if (lowering || !parent) {
      agent.setEffort(level);
      agent.addItem({ kind: 'notice', level: 'info', text: `Effort ${lowering ? 'lowered' : 'raised'} to ${level}: ${reason}` });
      return `Effort ${lowering ? 'lowered' : 'raised'} from ${current} to ${level}, from your next step on.`;
    }
    if (!(this.isLead(parent) || parent.live)) {
      return `Error: "${parent.name}" is no longer running, so nobody can approve this. Stay at ${current}.`;
    }
    const refused = this.guardMessage(agent, parent);
    if (refused) return refused;
    const text = `Effort request: "${agent.name}" asks to go from ${current} to ${level} effort.\nReason: ${reason}\nApprove with set_agent_effort (name "${agent.name}", level "${level}"), choose another level, or decline with send_message.`;
    if (this.agentMessages < MAX_AGENT_MESSAGES) this.agentMessages++;
    this.host.metaChanged(this); // the counter is saved
    parent.addItem({ kind: 'inbound', via: 'message', from: agent.name, text });
    this.deliverTo(parent, messageEnvelope(agent.name, agent.tier, text), 'agent', { kind: 'message', from: agent.name });
    agent.addItem({ kind: 'notice', level: 'info', text: `Asked "${parent.name}" for ${level} effort: ${reason}` });
    return `Asked "${parent.name}" to raise you from ${current} to ${level}. Keep working at ${current}; if approved, the change applies by itself.`;
  }

  setAgentEffort(caller: Agent, name: string, level: Effort): string {
    const s = this.host.settings();
    if (!s.autoEffort) return 'Error: automatic effort is switched off in the settings.';
    const target = this.find(name, caller);
    if (!target || this.archivedAgent(target)) return `Error: there is no agent named "${name}" in the team.`;
    if (!this.isAncestor(caller, target)) return 'Error: you can only set the effort of agents started by you or below you.';
    const ceiling = this.spec(target.tier).effort;
    if (effortRank(level) > effortRank(ceiling)) return `Error: ${this.label(target.tier)} agents may go up to ${ceiling} effort. The person sets that limit.`;
    // In a mixed team the target may run on a program with other levels than the caller's.
    if (!this.caps(target).efforts.includes(level)) return `Error: "${target.name}" runs on a program without ${level} effort.`;
    const before = target.info.effort;
    if (before === level) return `"${target.name}" is already at ${level} effort.`;
    target.setEffort(level);
    // Not sent as a message: that would force an extra turn, whose reply could replace the agent's report.
    target.addItem({ kind: 'notice', level: 'info', text: `Effort set to ${level} by "${caller.name}" (was ${before}).` });
    return `"${target.name}" ${effortRank(level) > effortRank(before) ? 'raised' : 'lowered'} from ${before} to ${level} effort.`;
  }
}
