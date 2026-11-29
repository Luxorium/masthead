// Types shared by the server and the browser. Nothing in here may import Node or DOM APIs.

export const VERSION = '0.3.0-beta.1';

/** The four levels of the team. `lead` is the agent the person talks to. */
export type Tier = 'lead' | 'opus' | 'sonnet' | 'haiku';
export const TIERS: readonly Tier[] = ['lead', 'opus', 'sonnet', 'haiku'];

/**
 * A tier as data (0.2.0 team profiles). Ids are unique across all profiles: the built-in Claude profile
 * keeps `lead`/`opus`/`sonnet`/`haiku` (so 0.1.x conversations load unchanged); other profiles use
 * `<profileId>:<index>`. `Tier` above stays the Claude union as a compatibility shape for the page
 * until it reads profiles (web W7); then `Tier` becomes `TierId`.
 */
export type TierId = string;

/** Colour slots for tiers; the page owns the actual light and dark values. */
export const PALETTE = ['amber', 'violet', 'blue', 'teal', 'rose', 'green', 'slate', 'orange'] as const;
export type PaletteColour = (typeof PALETTE)[number];

export interface TierSpec {
  id: TierId;
  /** Shown to people and agents; made from the model id when not set. */
  label: string;
  backend: string;
  model: string;
  /** With automatic effort, the ceiling; without, the fixed level. */
  effort: Effort;
  /** Agents of this tier running at once, app-wide. Ignored for the first tier (the lead). */
  max: number;
  /** Skip the person's own MCP servers. */
  lean: boolean;
  colour: PaletteColour;
  /** Why agents of this tier cannot start (e.g. an agent program name that is not valid); kept as found. */
  unusable?: string;
}

export interface TeamProfile {
  id: string;
  label: string;
  /** One line for people on where it comes from or what it is for (at most 200 characters). */
  description?: string;
  builtIn: boolean;
  /** Index 0 is the lead; tier i starts tier i+1; the last starts nothing. 1 to MAX_TIERS tiers. */
  tiers: TierSpec[];
}

export const MAX_TIERS = 5;
export const CLAUDE_PROFILE = 'claude';

/** The profile a tier belongs to. */
export function profileOfTier(s: Pick<Settings, 'profiles'>, tier: TierId): TeamProfile | undefined {
  return s.profiles.find((p) => p.tiers.some((t) => t.id === tier));
}

export function findTier(s: Pick<Settings, 'profiles'>, tier: TierId): TierSpec | undefined {
  for (const p of s.profiles) for (const t of p.tiers) if (t.id === tier) return t;
  return undefined;
}

/** The tier an agent of `tier` may start, or null (the last tier, or an unknown one). */
export function childTierOf(s: Pick<Settings, 'profiles'>, tier: TierId): TierId | null {
  const p = profileOfTier(s, tier);
  if (!p) return null;
  const i = p.tiers.findIndex((t) => t.id === tier);
  return p.tiers[i + 1]?.id ?? null;
}

/** Whether `tier` is the first tier (the lead) of its profile. */
export function isLeadTier(s: Pick<Settings, 'profiles'>, tier: TierId): boolean {
  return profileOfTier(s, tier)?.tiers[0]?.id === tier;
}

/** A readable name for a model id: "claude-opus-5-5" becomes "Opus 5.5". Unknown ids are shown as they are. */
export function modelLabel(model: string): string {
  const m = /^claude-(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?![\d])/.exec(model);
  if (!m) return model;
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
  return `${family} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

/**
 * Agents are named in the order they start, from the radio spelling alphabet. The lead is always
 * the first. The familiar English spellings are used so the names are easy to type.
 */
export const AGENT_NAMES: readonly string[] = [
  'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima', 'mike',
  'november', 'oscar', 'papa', 'quebec', 'romeo', 'sierra', 'tango', 'uniform', 'victor', 'whiskey', 'xray', 'yankee', 'zulu',
];

function roman(n: number): string {
  const parts: Array<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let out = '';
  for (const [value, letters] of parts) while (n >= value) (out += letters), (n -= value);
  return out;
}

/**
 * The name of the nth agent in a conversation (0 is the lead): alpha … zulu, then a second round with
 * a Roman numeral, alpha-ii … zulu-ii, then alpha-iii … People see these as "Alpha II".
 */
export function agentName(n: number): string {
  const round = Math.floor(n / AGENT_NAMES.length);
  const base = AGENT_NAMES[n % AGENT_NAMES.length]!;
  return round === 0 ? base : `${base}-${roman(round + 1)}`;
}

/** How a name is shown to people: "bravo" is written "Bravo", "alpha-ii" is written "Alpha II". */
export function displayName(name: string): string {
  const m = /^([a-z]+)-([ivxlcdm]+)$/.exec(name);
  const word = m ? m[1]! : name;
  const shown = word.charAt(0).toUpperCase() + word.slice(1);
  return m ? `${shown} ${m[2]!.toUpperCase()}` : shown;
}

/** Masthead deliberately offers no `max` level. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh';
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh'];

export function effortRank(e: Effort): number {
  return EFFORTS.indexOf(e);
}

/** The lower of two effort levels. */
export function capEffort(wanted: Effort, ceiling: Effort): Effort {
  return effortRank(wanted) <= effortRank(ceiling) ? wanted : ceiling;
}

export interface TierSettings {
  /** Model id passed to Claude Code. */
  model: string;
  /**
   * With automatic effort on, the highest level an agent of this tier may reach (it starts at low).
   * With it off, the level every agent of this tier runs at.
   */
  effort: Effort;
  /** How many agents of this tier may be running at once, across the whole app. Ignored for `lead`. */
  max: number;
}

/** `inherit` leaves the choice to the person's own Claude Code settings. */
export type PermissionChoice = 'inherit' | 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions';
export const PERMISSION_CHOICES: readonly PermissionChoice[] = [
  'inherit',
  'default',
  'acceptEdits',
  'auto',
  'bypassPermissions',
];

export interface Settings {
  /** Settings format: 2 since 0.2.0 (team profiles). Files without it are 0.1.x and are migrated. */
  version: 2;
  /** Team profiles; the built-in `claude` profile is always present. The source of truth for tiers. */
  profiles: TeamProfile[];
  /** The profile a new conversation uses unless the person picks another. */
  defaultProfile: string;
  /**
   * Compatibility view of the `claude` profile for the page until web W7 (and for patches the page
   * sends): kept equal to it by the server. Changing it changes the profile.
   */
  tiers: Record<Tier, TierSettings>;
  permissionMode: PermissionChoice;
  /**
   * Agents start at low effort and raise it only when the work needs it: the lead by itself, the
   * others with the approval of the agent that started them.
   */
  autoEffort: boolean;
  /** Compatibility view (claude profile): Sonnet and Haiku agents skip the person's external MCP servers. */
  leanSubagents: boolean;
  /** Compatibility view (claude profile): Opus agents skip the person's external MCP servers too. */
  leanOpus: boolean;
  /** Reports from agents are shown folded shut in a transcript until the person opens them. */
  collapseReports: boolean;
  /** Keep the computer from sleeping while any agent works. Applies at once. */
  keepAwake: boolean;
  /**
   * Tidy the team automatically: past about 15 finished helpers (or the lead's memory past about 70 %),
   * or when the person types /compact, the lead decides who stays, the rest are archived and everyone
   * who stays compacts its memory; the person is told afterwards. Off: the person confirms on a card.
   */
  autoCompact: boolean;
  /**
   * An agent's memory counts as full at this many tokens (or at 70 % of its window, whichever comes
   * first): the lead's sets off tidying, a helper's makes it compact between two pieces of work.
   * Optional (0.3.0); filled in on load with DEFAULT_COMPACT_TOKENS (server/core/tidy.ts).
   */
  compactTokens?: number;
  /** The longest a sub-agent may stay live on one piece of work, in minutes. 0 means no limit. */
  maxRunMinutes: number;
  /**
   * Linux, Masthead as a systemd user service: programs an agent left running (a browser, a server)
   * are kept when Masthead restarts, until that agent ends. Off: a restart stops them, as before.
   */
  keepAgentProcesses: boolean;
  /** Linux service: the most memory one agent's programs may use, in MB, without swap; 0 means no limit. */
  agentMemoryLimitMb: number;
  /** Folder a new conversation starts in. */
  defaultCwd: string;
  /**
   * 0.3.0, optional (filled on load). Most messages between agents in one chat in a minute; past it
   * messages are held back until the minute rolls on (server/core/guard.ts). 0 is off, at most 10,000.
   */
  messageRateLimit?: number;
  /** 0.3.0, optional. Most messages between the same two agents in 10 minutes before the pair is stopped as a loop. 0 is off, at most 10,000. */
  messageLoopLimit?: number;
  /** 0.3.0, optional. The longest a helper may wait on its own background command before Masthead ends it, in minutes. 0 is no limit, at most 1440. */
  backgroundWaitMinutes?: number;
  /** 0.3.0, optional. A helper waiting with nothing to do gives its working place to another until it needs it again. On by default. */
  parkWhileWaiting?: boolean;
  /**
   * The person answered the one-time notice about teams whose second level leaves out connected
   * services (the default before 0.2.1, kept in saved teams). Missing: not answered yet (0.3.0).
   */
  leanNoticeDone?: boolean;
}

export const MAX_PER_TIER = 12;

export type AgentStatus =
  | 'queued' // waiting for a free slot in its tier
  | 'running' // a turn is in progress
  | 'waiting' // its turn ended and it is waiting for agents it started
  | 'idle' // lead only: nothing in progress
  | 'done'
  | 'failed'
  | 'stopped';

export interface AgentUsage {
  /** Tokens in the agent's context window at its latest request. */
  context: number;
  contextMax: number;
  /** Output tokens produced so far. */
  output: number;
  costUsd: number;
  /**
   * costUsd is short: a session ended mid-turn (stopped, crashed, run-time limit), and the backend
   * reports cost only when a turn finishes, so that turn's cost was never received. Absent = complete.
   */
  costPartial?: boolean;
  /**
   * costUsd was summed by Masthead before 0.3.0, which counted a resumed session's cost again for each
   * process it started, so it may be too high. Masthead did not store enough history to recover it.
   */
  costOld?: boolean;
  /** Older Codex output figures may also include usage counted on earlier resumes. */
  outputUncertain?: boolean;
  turns: number;
}

export interface AgentInfo {
  id: string;
  convId: string;
  name: string;
  tier: Tier;
  parentId: string | null;
  /** A few words on its job, given by whoever started it. Empty for the lead. */
  title: string;
  /** The task it was given (first part). */
  task: string;
  status: AgentStatus;
  model: string;
  /**
   * The agent program it runs on (a backend id such as `claude-code` or `codex`), fixed when it is
   * created, as `model` is. Missing in data from before 0.3.0: filled in when the conversation loads.
   */
  backend?: string;
  effort: Effort;
  createdAt: number;
  endedAt?: number;
  usage: AgentUsage;
  /** One line on what it is doing right now, e.g. the tool it is running. */
  activity?: string;
  error?: string;
  /** The agent it asked a question of and is waiting to hear from, by name. */
  waitingFor?: string;
  /** Paused at a usage limit until about this time (ms since 1970); it carries on by itself then. */
  pausedUntil?: number;
  /** When its current state began (ms since 1970): set when status, activity, waitingFor or pausedUntil changes. */
  activitySince?: number;
  /** When it last produced output (an item, or streamed text), ms since 1970. */
  lastOutputAt?: number;
  /**
   * Archived by a team compaction (ms since 1970): a finished helper that left the team. It cannot be
   * woken; its chat stays readable (read_archive, the Archived helpers row); the person may restore it.
   */
  archived?: number;
  /** Inside `wait_for_news` until about this time (ms since 1970): it reads as waiting, not working (0.3.0). */
  waitUntil?: number;
  /** Waiting without holding one of its level's working places (it asks for one back before it works; 0.3.0). */
  parked?: boolean;
}

interface ItemBase {
  id: string;
  ts: number;
}

/** One entry in an agent's transcript as the app shows it. */
export type Item =
  | (ItemBase & {
      kind: 'user';
      text: string;
      /** 0.1.x: a count; 0.2.0: the stored images. */
      images?: number | BlobRef[];
      /** 0.3.0: the person answered the lead's ask_person card; `text` says the same in words. */
      answers?: QuestionAnswer[];
    })
  | (ItemBase & { kind: 'text'; text: string })
  | (ItemBase & { kind: 'thinking'; text: string })
  | (ItemBase & {
      kind: 'tool';
      name: string;
      input: unknown;
      result?: string;
      isError?: boolean;
      done: boolean;
      images?: BlobRef[];
    })
  | (ItemBase & {
      kind: 'inbound';
      /** task: what it was started with. report: an agent it started finished. message: a note from another agent. */
      via: 'task' | 'report' | 'message';
      from: string;
      text: string;
      status?: AgentStatus;
    })
  /** brief (0.3.0): what agents read instead of `text` (read_archive), when `text` carries the person's steps. */
  | (ItemBase & { kind: 'notice'; level: 'info' | 'error'; text: string; brief?: string });

/** An item before the transcript gives it an id and a time. */
export type NewItem = Item extends infer T ? (T extends Item ? Omit<T, 'id' | 'ts'> & { id?: string } : never) : never;

export interface Draft {
  kind: 'text' | 'thinking';
  text: string;
}

export interface ConversationMeta {
  id: string;
  title: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  leadId: string;
  /** The team profile it runs on (0.2.0); missing in 0.1.x files, which means `claude`. */
  profileId?: string;
  /**
   * A copy of that profile's tiers, taken when the conversation starts and refreshed while the profile
   * exists, so the conversation keeps working if the profile is deleted or shrinks.
   */
  team?: TierSpec[];
  /** The lead has suggested compacting the team once; it does not suggest it again (autoCompact off). */
  compactSuggested?: boolean;
  /** The person's message (item id) the lead was sent again after a restart cut it off; never sent twice. */
  restartResent?: string;
  /** The lead was cut off mid-turn by a stop or crash; the next start asks it to carry on, once. */
  leadCut?: boolean;
  /** The person switched automatic tidying off for this conversation (autoCompact still applies elsewhere). */
  autoCompact?: false;
  /** When automatic tidying last fired: helpers finished so far (it waits for 10 more), and whether memory must drop first. */
  compactMark?: { finished: number; memoryArmed: boolean };
  /** A team compaction in progress or just ended (saved, so a restart carries on). */
  compact?: CompactState;
  /** The message guard's trips and this chat's allowances (0.3.0, server/core/guard.ts); absent while there are none. */
  messageGuard?: MessageGuardState;
  /** The last tidying runs, oldest first (at most COMPACT_HISTORY_MAX): team tidies and helpers' own compactions. 0.3.0. */
  compactHistory?: CompactRun[];
  /** True while any agent in it is working. Filled in when the list is sent; not stored. */
  busy?: boolean;
}

/** One trip of the message guard, shown to the person until they press Allow more. */
export interface GuardTrip {
  /** When it tripped and when a message was last held back (ms since 1970). */
  at: number;
  last: number;
  /** Messages held back since it tripped (the one that tripped it included). */
  held: number;
  /** The limit it went past (the setting times this chat's factor). */
  limit: number;
}

/**
 * What the message guard keeps with a conversation (server/core/guard.ts). Small and bounded; the
 * rolling counts behind it live in memory only, so a restart starts them afresh.
 */
export interface MessageGuardState {
  /** Agents in the chat sent more than `limit` messages in a minute; messages over it are held back. */
  rate?: GuardTrip;
  /** Pairs of agents (names) that sent each other more than `limit` in 10 minutes: stopped until Allow more. At most 10, oldest first. */
  loops?: Array<GuardTrip & { a: string; b: string }>;
  /** Looping pairs past those 10: counts for the card and keys so they also stay stopped after a restart. */
  more?: { pairs: number; held: number; stopped?: string[] };
  /** Allow more doubled the limit for this chat: 2, 4 … 64; absent is 1. */
  rateFactor?: number;
  loopFactor?: number;
}

/** One helper the compaction keeps: named by the lead with why, or `forced` (still working, or above a kept one). */
export interface CompactKeep {
  name: string;
  why: string;
  forced?: boolean;
}

/**
 * A team compaction (see docs/plans/0.2.0/compact.md): `asked` (waiting for the lead's proposal) →
 * `proposed` (the person's card) → `archiving` → `compacting` (each kept agent compacts its memory)
 * → `done`, or `cancelled`.
 */
export interface CompactState {
  id: string;
  phase: 'asked' | 'proposed' | 'archiving' | 'compacting' | 'done' | 'cancelled';
  /** Started by Masthead (automatic tidying) or by the person's /compact; no card when automatic tidying is on. */
  auto: boolean;
  /** Why it started, for the lead and the summary ("the team has 16 finished helpers"). */
  reason?: string;
  keep: CompactKeep[];
  /** Names of the helpers to archive (proposed) or archived (later phases). */
  archive: string[];
  note: string;
  /** Names of agents still to compact their memory. */
  pending: string[];
  /** Agents whose compaction completed, preserved across restarts. */
  compacted?: string[];
  /** Agents whose compaction failed or was skipped, with why. */
  failed: CompactFailure[];
  startedAt: number;
  /** What set it off (0.3.0; missing in older files). */
  trigger?: CompactTrigger;
}

/**
 * What set a tidying run off: the person's /compact, the lead's turn end, a report reaching the lead, a
 * helper finishing, the slow timer while agents work, or a helper's own memory passing compactTokens.
 */
export type CompactTrigger = 'person' | 'turn-end' | 'report' | 'finished' | 'timer' | 'helper-memory';

/** One finished tidying run, kept in ConversationMeta.compactHistory. Name lists are capped. */
export interface CompactRun {
  /** When it started (ms since 1970) and how long it took. */
  at: number;
  ms: number;
  trigger: CompactTrigger;
  /** Why it started ("the lead's memory is at 230k tokens"); missing for the person's /compact. */
  reason?: string;
  outcome: 'done' | 'cancelled';
  /** Helpers archived, and agents whose memory was compacted. */
  archived: string[];
  compacted: string[];
  /** Agents that could not be compacted, with why. */
  failed: CompactFailure[];
}

/** An agent not compacted: `why` for the person (the Team panel); `brief` (0.3.0), when set, for agents (read_archive). */
export interface CompactFailure {
  name: string;
  why: string;
  brief?: string;
}

export interface QuestionOption {
  label: string;
  description?: string;
}
export interface Question {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

/** One answer to a question the lead asked with ask_person, as stored on the person's message. */
export interface QuestionAnswer {
  question: string;
  answer: string;
}

/** Masthead's own question tool (server/core/tools.ts), as Claude Code (MCP) and Codex (dynamic tool) name it. */
export const ASK_TOOL = 'ask_person';
export function isAskTool(name: string): boolean {
  return name === ASK_TOOL || name === `mcp__masthead__${ASK_TOOL}`;
}

/** A question the lead asked with ask_person that is still open (saved with the conversation). */
export interface OpenAsk {
  id: string;
  agentId: string;
  questions: Question[];
  ts: number;
}

export interface PermissionRequest {
  id: string;
  convId: string;
  agentId: string;
  agentName: string;
  kind: 'permission' | 'question';
  toolName: string;
  title?: string;
  description?: string;
  input: unknown;
  /** True when the program offered a rule that would stop it asking again (see `standing`). */
  canAlways: boolean;
  questions?: Question[];
  ts: number;
  /**
   * Since 0.3.0, optional: the "don't ask again" rules Masthead can describe in plain words, narrowest
   * first. A page sends the chosen `id` back as `permission.standing`; a bare 'always' can only select
   * a temporary rule.
   * Absent (an older server, or nothing describable): a page falls back to `canAlways`.
   */
  standing?: StandingOption[];
}

/**
 * One "don't ask again" rule an approval may leave behind, taken from the program's own suggestion.
 * `where` says where it is kept and for how long:
 * - `session`: this agent's Claude Code session, until it stops or restarts;
 * - `thread`: this agent's Codex thread, until Codex or Masthead restarts;
 * - `codexRules`: the person's Codex rules file, for every Codex session on the computer.
 */
export interface StandingOption {
  id: string;
  where: 'session' | 'thread' | 'codexRules';
  covers: StandingCover[];
}

/**
 * What a rule covers, one line each, in the program's own terms (`text` is a command, command start,
 * tool name, web host, folder or file).
 */
export interface StandingCover {
  kind: 'command' | 'prefix' | 'tool' | 'site' | 'read' | 'edit' | 'file';
  text: string;
}

/** The longest note the person may send with a deny. */
export const MAX_DENY_NOTE = 500;

/** An image stored on the server (per conversation, content-addressed). */
export interface BlobRef {
  blob: string;
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  w: number;
  h: number;
  bytes: number;
}

export interface ImageAttachment {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  /** Base64 without the data: prefix. */
  data: string;
}

export interface RateLimitNotice {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  type?: string;
  /** The agent program that reported it (a backend id); missing in notices from before 0.3.0. */
  backend?: string;
  utilization?: number;
  resetsAt?: number;
}

/** A Codex usage window id: `<limit>:<minutes>m`, or `<limit>:<name>` when Codex gave no length. */
export const CODEX_WINDOW = /^([^:]+):(?:(\d+)m|[a-z]+)$/;

/**
 * The program a usage notice came from: its `backend`, else (a notice from before 0.3.0) told apart by
 * its window id. The one rule for the server (`loadUsage`), the usage meter and the banner.
 */
export function noticeProgram(n: Pick<RateLimitNotice, 'backend' | 'type'>): string {
  return typeof n.backend === 'string' && n.backend ? n.backend : CODEX_WINDOW.test(n.type ?? '') ? 'codex' : 'claude-code';
}

/** A change to the settings: only the fields that changed. The server merges it over the current ones. */
export type SettingsPatch = Partial<Omit<Settings, 'tiers' | 'version'>> & { tiers?: Partial<Record<Tier, Partial<TierSettings>>> };

export type FolderCheckProgram = 'claude-code' | 'codex';

/** A change to review before a program loads a folder's own startup settings. */
export interface FolderCheckEntry {
  program: FolderCheckProgram;
  path: string;
  kind: 'hooks' | 'mcp' | 'permissions' | 'config' | 'rules' | 'unreadable';
  detail?: string;
  change?: 'new' | 'changed';
}

export interface FolderCheckRequest {
  id: string;
  cwd: string;
  entries: FolderCheckEntry[];
  programs: FolderCheckProgram[];
  convId?: string;
  /** This start passes a sandbox choice to Codex, which may save folder trust in Codex's settings. */
  codexTrust?: true;
  /** A stable copy of the settings could not be read. Fix the source and try again. */
  blocked?: true;
}

export interface AppState {
  version: string;
  settings: Settings;
  conversations: ConversationMeta[];
  claude: { path: string | null; version: string | null; error?: string };
  home: string;
  /** Every approval request and question still open, in any conversation. */
  pending: PermissionRequest[];
  /** Startup checks with held work, for local and full devices. */
  folderChecks?: FolderCheckRequest[];
  /** The latest usage notice per program and limit window (`usageKey`) still in force. */
  usage: RateLimitNotice[];
  /** Per socket: images load from `/blob/<convId>/<hash>?t=<blobToken>`. */
  blobToken?: string;
  /**
   * True when each agent's programs run in a group of their own (Linux, Masthead as a systemd user
   * service): the settings `keepAgentProcesses` and `agentMemoryLimitMb` then apply. Absent elsewhere.
   */
  agentGroups?: boolean;
}

// ---- browser -> server ----
export type ClientMsg =
  | { t: 'hello' }
  | { t: 'open'; convId: string }
  | { t: 'items'; convId: string; agentId: string; /** Paging: without `limit` the whole transcript comes back. */ before?: number | null; limit?: number }
  | {
      t: 'send';
      /** null starts a new conversation. */
      convId: string | null;
      cwd?: string;
      text: string;
      images?: ImageAttachment[];
      /** Send to this agent instead of the lead. */
      agentId?: string;
      /** Echoed back in `created`, or in `error` if the message is refused, so the browser can match its request. */
      ref?: string;
      /** Images already uploaded with POST /blob?conv=. */
      blobs?: BlobRef[];
      /** For a new conversation: the team profile to use (default: settings.defaultProfile). */
      profile?: string;
    }
  | { t: 'folder_check_answer'; id: string; decision: 'trust' | 'cancel' }
  | { t: 'interrupt'; convId: string }
  | { t: 'stop_agent'; convId: string; agentId: string }
  | { t: 'stop_all'; convId: string }
  | {
      t: 'permission';
      requestId: string;
      decision: 'allow' | 'always' | 'deny';
      /** For questions: question text -> chosen answer. */
      answers?: Record<string, string>;
      /** With 'deny': the person's note, what the agent should do instead (at most MAX_DENY_NOTE characters). */
      message?: string;
      /** Since 0.3.0, optional, with 'always': the `id` of the chosen `PermissionRequest.standing` rule. */
      standing?: string;
    }
  | { t: 'settings'; settings: SettingsPatch }
  /** Put a built-in team profile back to its defaults (claude; codex from the installed CLI). */
  | { t: 'reset_profile'; id: string }
  /**
   * Delete a team profile. Refused with code `refused` and `inUse: { id, chats }` while conversations
   * use it, unless `force` (they then keep running on their copy of its tiers).
   */
  | { t: 'delete_profile'; id: string; force?: boolean }
  | { t: 'rename'; convId: string; title: string }
  | { t: 'delete'; convId: string }
  | { t: 'dirs'; path: string };

// ---- server -> browser ----
export type ServerMsg =
  | { t: 'state'; state: AppState }
  | { t: 'conversations'; conversations: ConversationMeta[] }
  | { t: 'conversation'; conv: ConversationMeta; agents: AgentInfo[]; pending: PermissionRequest[] }
  | { t: 'created'; convId: string; ref?: string }
  | { t: 'deleted'; convId: string }
  | { t: 'items'; convId: string; agentId: string; items: Item[]; draft: Draft | null; cursor?: number | null; more?: boolean }
  | { t: 'agent'; agent: AgentInfo }
  | { t: 'item'; convId: string; agentId: string; item: Item }
  | { t: 'draft'; convId: string; agentId: string; draft: Draft | null }
  | { t: 'permission_request'; request: PermissionRequest }
  | { t: 'permission_resolved'; requestId: string }
  | { t: 'folder_check'; check: FolderCheckRequest; ref?: string }
  | { t: 'folder_check_resolved'; id: string; trusted: boolean }
  | { t: 'settings'; settings: Settings }
  | { t: 'rate_limit'; notice: RateLimitNotice }
  | { t: 'dirs'; path: string; parent: string | null; entries: string[]; error?: string }
  | { t: 'error'; message: string; code?: 'too_large' | 'invalid' | 'not_found' | 'refused' | 'protocol'; /** The `ref` of the refused `send`, if it had one. */ ref?: string; /** A refused delete_profile: how many conversations use the profile. */ inUse?: { id: string; chats: number } };
