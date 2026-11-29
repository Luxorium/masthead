/**
 * The seam between Masthead's runtime and an agent backend (Claude Code, Codex, the fake for tests).
 * Agreed in docs/plans/0.2.0/core.md §2.4 and backends.md §3. A backend knows nothing about teams:
 * it opens sessions, takes messages and reports what happened as neutral events. It never builds
 * protocol Items or page text, and it decides nothing about when an agent's work is over.
 */
import type { Effort, ImageAttachment, Question, RateLimitNotice, StandingOption } from '../../shared/protocol.js';

export type BackendId = 'claude-code' | 'codex' | 'fake' | (string & {});

/** What detection found. Never holds credentials. */
export interface BackendInfo {
  id: BackendId;
  label: string;
  available: boolean;
  path: string | null;
  version: string | null;
  /** null when it could not be told. */
  signedIn: boolean | null;
  minVersion?: string;
  /** Shown on the page when the backend cannot be used (missing, too old, signed out). */
  error?: string;
  /** Usable, but worth saying (e.g. a version Masthead has not been tested with). */
  warning?: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  /** Masthead levels this model supports. */
  efforts: Effort[];
  /** How each Masthead level maps to the backend's own setting. */
  nativeEffort: Partial<Record<Effort, string>>;
  contextWindow?: number;
  default?: boolean;
  /** The backend's own one-line description, as it shows it. */
  description?: string;
  /** The backend's picker order (lower first). Says nothing about capability. */
  order?: number;
}

export interface BackendCaps {
  /** Levels with any effect; [] = no effort control. */
  efforts: Effort[];
  /** An effort change reaches a running session. */
  liveEffort: boolean;
  /** Session.setModel exists. */
  liveModel: boolean;
  resume: boolean;
  images: boolean;
  interrupt: boolean;
  /** Reports background commands. */
  background: boolean;
  permissions: 'callback' | 'mode-only' | 'none';
  /** "Always allow" rules can be offered. */
  approvalsAlways: boolean;
  /** The agent can ask the person a question. */
  questions: boolean;
  /** false: turn results do not name the messages they consumed (the runtime's fallback rule). */
  consumedIds: boolean;
  /** false: a message sent during a turn waits in the backend for the next turn (the runtime sends at once either way). */
  midTurnDelivery: boolean;
  contextUsage: boolean;
  /** Can skip the person's own MCP servers. */
  lean: boolean;
  /**
   * false: a deny's `message` never reaches the model (Codex's decline has no reason), so the core sends
   * the person's note as their message instead. Absent means true.
   */
  declineReason?: boolean;
  /** Can compact a session's memory on request (Session.compact). */
  compact: boolean;
  /** SessionSpec.env reaches only this session's process (false: a process shared by sessions, e.g. Codex's app-server). */
  sessionEnv: boolean;
}

/** A JSON Schema object describing a tool's input. */
export type JSONSchema = Record<string, unknown>;

/**
 * How long one team tool call may block (`wait_for_news` holds up to 900 s). Backends that bound tool
 * calls get at least this, so a limit the person set for their own tools cannot cut a wait short.
 */
export const TEAM_TOOL_TIMEOUT_MS = 20 * 60_000;

/** One team tool, bound to the agent whose session it is given to: run() closes over that agent. */
export interface ToolDef {
  name: string;
  description: string;
  input: JSONSchema;
  run(input: unknown): Promise<string>;
}

export interface SessionSpec {
  resume?: string;
  model: string;
  effort: Effort;
  cwd: string;
  /** Recheck before an asynchronous backend opens or reopens a thread in cwd. */
  beforeOpen?: () => Promise<void> | undefined;
  /** Masthead's system text for this agent. */
  instructions: string;
  tools: ToolDef[];
  /** false for every non-lead. */
  canAskPerson: boolean;
  permissionMode: string;
  lean: boolean;
  /** Folders outside cwd the agent may use without asking (its scratch folder). */
  dirs?: string[];
  /** Extra environment variables. The adapter builds the process environment (no credentials added or removed). */
  env: Record<string, string | undefined>;
  /**
   * The memory window the program should work with, in tokens: it compacts by itself (mid-turn) near
   * its end. Set for the lead while automatic tidying is on (server/core/tidy.ts programWindow). A
   * backend without such a setting ignores it; the program keeps its own window.
   */
  memoryWindow?: number;
  /** Linux service only: the group the agent program and everything it starts run in (service/scopes.ts). */
  scope?: ProcessScope;
}

/** Why a scope's processes ended, as far as the system can tell (see exitreason.ts). */
export interface ScopeOutcome {
  /** The kernel's out-of-memory killer acted in the group (the whole computer, or the agent's limit). */
  outOfMemory: boolean;
  /** The group's memory limit in bytes when it had one. */
  limitBytes: number | null;
}

/**
 * The group an agent program runs in, outside Masthead's own (a transient systemd scope). The process
 * tree stop (proctree.ts) is unchanged; this adds a stop that reaches everything in the group.
 */
export interface ProcessScope {
  /** The command to start instead of `command`: it runs `command` inside the group. */
  wrap(command: string, args: readonly string[]): { command: string; args: string[] };
  /** The group could not be made (or not in time): the program was started the old way. Logged once. */
  failed(why: string): void;
  /** Masthead is stopping the program: end everything in the group too. */
  stop(): void;
  /** The program ended. What else it left running is kept until the agent ends (AgentScopes). */
  exited(): void;
  /** After an unexpected end: whether the out-of-memory killer acted in the group. */
  outcome(): Promise<ScopeOutcome>;
}

export interface TextPart {
  type: 'text';
  text: string;
}
export interface ImagePart {
  type: 'image';
  mediaType: ImageAttachment['mediaType'];
  /** Base64 without the data: prefix. */
  data: string;
}
/** Images only if caps.images. */
export type Content = string | Array<TextPart | ImagePart>;

export interface Session {
  /** Queues a message. When returned, the promise settles after a live steer is accepted or queued for the next turn. */
  send(id: string, content: Content): void | Promise<void>;
  interrupt(): Promise<void>;
  /** May return a promise; a rejection means the change did not reach the session. */
  setEffort(effort: Effort): void | Promise<void>;
  setModel?(model: string): void | Promise<void>;
  /**
   * A new permission mode (SessionSpec.permissionMode) for a running session, from now on or from the
   * next turn. A rejection means it did not take: the runtime relaunches the session before its next turn.
   */
  setPermissionMode?(mode: string): void | Promise<void>;
  /** graceful: end the input and let the backend finish; now: end the process at once. */
  close(how: 'graceful' | 'now'): void;
  contextUsage?(): Promise<{ used: number; max: number }>;
  /**
   * Moves one running foreground tool call (by its toolStarted id) to the background: it keeps running,
   * the call returns at once and the turn goes on. Resolves false (or rejects) when it cannot.
   */
  yieldTool?(toolId: string): Promise<boolean>;
  /**
   * Compacts the session's memory (only if caps.compact). Called between turns with nothing pending;
   * resolves when it has finished, rejects on failure. It is not a turn: no turnStarted/turnEnded/text.
   */
  compact?(): Promise<void>;
  /** Settles once the backend process behind this session has fully stopped (after close or exit). */
  readonly ended: Promise<void>;
}

/**
 * `context` is the current size (absolute); `output` is tokens added since the last update. `outputTotal`
 * (instead of `output`) and `costUsd` are the session's running totals as the program counts them, which a
 * resumed session goes on from: the runtime adds only their growth (runtime/meter.ts).
 */
export interface UsageUpdate {
  context?: number;
  output?: number;
  outputTotal?: number;
  costUsd?: number;
}

export interface TurnResult {
  /** Ids of our messages this turn consumed; null when the backend cannot tell. [] = none (a self-started turn). */
  consumed: string[] | null;
  /** The turn's final text. */
  text: string;
  error?: string;
  /** How the backend classed an API error, e.g. 'rate_limit'. The runtime decides what a usage limit is. */
  apiError?: 'rate_limit' | (string & {});
  interrupted: boolean;
  /** The program made no model request for it (Claude Code's num_turns 0, e.g. a resume reporting a background command that a stop ended): not counted as a turn. */
  empty?: boolean;
}

/** Neutral events: an adapter reports what happened; it never builds protocol Items or UI text. */
export interface SessionEvents {
  sessionStarted(id: string): void;
  /** A turn began (Claude: system/init or the first stream event). */
  turnStarted(): void;
  /** A final text block. `isError` when the backend marks it as an error message. */
  text(final: string, isError?: boolean): void;
  thinking(text: string): void;
  /** append '' starts a new block of that kind; null ends the draft. */
  draft(d: { kind: 'text' | 'thinking'; append: string } | null): void;
  toolStarted(t: { id: string; name: string; input: unknown }): void;
  toolFinished(t: { id: string; result: string; isError: boolean; images?: ImagePart[] }): void;
  turnEnded(r: TurnResult): void;
  /** resetsAt in seconds since the epoch, as the backends report it. */
  rateLimit(n: RateLimitNotice): void;
  /** The full set of running background tasks (replace semantics). */
  background(activeIds: string[]): void;
  usage(u: UsageUpdate): void;
  /**
   * The process ended without being asked to, or a start failed. Never sent after Session.close().
   * `apiError` as in TurnResult, when the turn that was running had one.
   */
  exited(r: { failure?: string; sessionMissing?: boolean; apiError?: string; outOfMemory?: ScopeOutcome }): void;
  askPermission(ask: PermissionAsk): Promise<PermissionAnswer>;
  /** Optional: earlier context was summarized. */
  compacted?(): void;
  /** Optional: a backend-specific state worth showing, e.g. compacting. */
  activity?(text: string | undefined): void;
  /**
   * Optional: something the person should read in the agent's transcript, as an info notice (Codex: its
   * shared server stopped and was started again). Masthead's own short words, never a CLI's output.
   */
  notice?(text: string): void;
  /** Optional: the backend ran a turn of its own that no turnEnded reports (Codex: a compaction asked for). */
  turnCounted?(): void;
}

export interface PermissionAsk {
  kind: 'command' | 'file' | 'tool' | 'question';
  toolName: string;
  input: unknown;
  title?: string;
  description?: string;
  canAlways: boolean;
  /** The "don't ask again" rules the backend can describe in plain words, narrowest first. */
  standing?: StandingOption[];
  questions?: Question[];
  signal: AbortSignal;
}

export interface PermissionAnswer {
  decision: 'allow' | 'always' | 'deny';
  /** With 'always': the chosen PermissionAsk.standing id (always one of them). */
  standing?: string;
  answers?: Record<string, string>;
  /** With 'deny': what the model is told (the person's note in Masthead's words, see core/approvals.ts). */
  message?: string;
  /** With 'deny': the person's own note, if they wrote one. */
  note?: string;
}

/**
 * A command or skill the agent program runs when a message starts with it. The team rules
 * (server/core/commands.ts) decide which ones Masthead passes on.
 */
export interface BackendCommand {
  /** Without its leading character. */
  name: string;
  description: string;
  /** What to type after it, e.g. `<file>`. */
  hint?: string;
  /** Other names that run it. */
  aliases?: string[];
  /** The program's own (built in or bundled), not one the person added. */
  builtin: boolean;
  /** How a message runs it: `/name` or `$name`. */
  prefix: '/' | '$';
}

export interface Backend {
  readonly id: BackendId;
  readonly label: string;
  readonly caps: BackendCaps;
  detect(): Promise<BackendInfo>;
  models(): Promise<ModelInfo[]>;
  /** Must not throw for an ordinary failure: report events.exited({ failure }) instead. */
  open(spec: SessionSpec, events: SessionEvents): Session;
  /**
   * Optional: what a message starting with `/name` or `$name` runs in a session in `cwd`. Sends no
   * message, saves nothing and runs no hooks. Rejects when it cannot tell.
   */
  commands?(cwd: string): Promise<BackendCommand[]>;
  /** Project-only startup layers, including layers the program has not trusted yet. */
  projectConfig?(cwd: string): Promise<Map<string, Record<string, unknown>>>;
  /** Optional: stop shared processes (e.g. one app-server per backend) when the app shuts down. */
  dispose?(): Promise<void>;
}
