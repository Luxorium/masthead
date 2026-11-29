// Protocol version 2 between the page and the server: the messages that are new or changed from
// version 1 (shared/protocol.ts). Kept in its own file while shared/protocol.ts is being reworked by
// another change; the two merge into one file before 0.2.0. Nothing in here may import Node or DOM APIs.
// Agreed with the page side (charlie, web.md section 2; core.md section 7).
import type { AgentInfo, ClientMsg, CompactRun, CompactState, ConversationMeta, Draft, Effort, Item, PermissionRequest, ServerMsg } from './protocol.js';

export const PROTOCOL_VERSION = 2;

/** What a version 2 page can handle. */
export type Capability = 'drafts-delta' | 'items-paging' | 'blobs' | 'resync' | 'folder-check';

export type ErrorCode = 'protocol' | 'refused' | 'not_found' | 'too_large' | 'invalid';

/** Live `item` events clip tool input and output past this many characters; `item_full` fetches the rest. */
export const CLIP_CHARS = 16 * 1024;
/** Events kept per conversation for resync. */
export const RING_SIZE = 500;

/** A model a backend offers (copy of server/backends/types.ts ModelInfo; checked in server/app/app.ts). */
export interface BackendModelV2 {
  id: string;
  label: string;
  efforts: Effort[];
  nativeEffort: Partial<Record<Effort, string>>;
  contextWindow?: number;
  default?: boolean;
  description?: string;
  order?: number;
}

/** An agent program on this computer (copy of server/backends/registry.ts BackendStatus). */
export interface BackendStatusV2 {
  id: string;
  label: string;
  available: boolean;
  path: string | null;
  version: string | null;
  signedIn: boolean | null;
  minVersion?: string;
  error?: string;
  warning?: string;
  models: BackendModelV2[];
}

/** One level's working places across every chat (0.3.0, the Team panel's queue). */
export interface SlotTierV2 {
  tier: string;
  /** How many may work at once; -1 when the level is unlimited (the lead's). */
  limit: number;
  /** Holding a place now. */
  working: number;
  /** Waiting for a place (never started, or asking for theirs back). */
  queued: number;
  /** Waiting without a place (they ask for one back before they work again). */
  parked: number;
}

/** An agent waiting for a place, in the order the scheduler will hand them out within its level. */
export interface QueuedAgentV2 {
  convId: string;
  agentId: string;
  tier: string;
  /** When it started waiting for a place (ms since 1970). */
  since: number;
  /** It had a place before and gave it back while waiting (it goes ahead of agents that never started). */
  resume?: boolean;
}

/** For badges on every conversation: who is asking, without the request itself. */
export interface ApprovalSummary {
  id: string;
  convId: string;
  agentName: string;
  kind: PermissionRequest['kind'];
}

// ---- page -> server (in addition to version 1's) ----
export type ClientMsgV2 =
  | { t: 'hello'; protocol: number; caps?: Capability[] }
  /** Start receiving one conversation's events. `since`: the last `seq` the page has, to replay from. */
  | { t: 'subscribe'; convId: string; since?: number; epoch?: string }
  | { t: 'unsubscribe'; convId: string }
  /** A gap in a draft's `dseq`: send its whole text once. */
  | { t: 'draft_sync'; convId: string; agentId: string }
  /** The whole of an item that arrived clipped. */
  | { t: 'item_full'; convId: string; agentId: string; itemId: string }
  /** Paged transcript: newest page first; `before` is the `cursor` of the previous page. */
  | { t: 'items'; convId: string; agentId: string; before?: number | null; limit?: number }
  /** Version 1's `send`, plus the team profile for a new conversation (default: the settings' default). */
  | (Extract<ClientMsg, { t: 'send' }> & { profile?: string })
  | { t: 'check_backends' }
  | { t: 'remote_settings'; enabled?: boolean; port?: number; allowOtherTailnets?: boolean; allowTagged?: boolean }
  | { t: 'device_decision'; requestId: string; decision: 'allow' | 'deny'; role?: 'full' | 'approve' | 'read' }
  | { t: 'device_revoke'; nodeId: string }
  | { t: 'device_role'; nodeId: string; role: 'full' | 'approve' | 'read' }
  | { t: 'remote_audit' }
  | { t: 'forget_me' }
  /** Team compaction (core: Conversation.startCompact and friends). */
  | { t: 'compact_answer'; convId: string; id: string; keep: string[]; accept: boolean }
  | { t: 'compact_cancel'; convId: string }
  | { t: 'archive_items'; convId: string; agentId: string; before?: number | null; limit?: number }
  | { t: 'restore_agent'; convId: string; agentId: string }
  /** This conversation's automatic tidying on or off (meta.autoCompact). Local and full devices only. */
  | { t: 'auto_compact'; convId: string; on: boolean }
  /** Allow more on the message guard's card (meta.messageGuard): clears its trips, doubles the limit that tripped. Approve and full devices. */
  | { t: 'allow_messages'; convId: string }
  /** 0.3.0: search the text of saved chats (server/app/search.ts); answered with `search_results`. Any role that reads. */
  | { t: 'search'; query: string; ref?: string }
  | ClientMsg;

/** A per-conversation event as sent to a subscriber: version 1's event plus its sequence number. */
export type Sequenced<T> = T & { seq: number };

// ---- server -> page (in addition to, or replacing, version 1's) ----
export type ServerMsgV2 =
  /** Version 1's `state` with `protocol: 2`; `pending` holds summaries, not full requests. */
  /** `epoch` changes on every server start; send it back with `subscribe` so an old `seq` is never replayed. */
  | { t: 'state'; protocol: 2; epoch: string; state: Record<string, unknown> & { pending: ApprovalSummary[]; blobToken?: string; backends?: BackendStatusV2[]; problems?: Array<{ what: 'settings' | 'devices'; message: string }> } }
  /** Snapshot on subscribe (or when `since` is too old to replay). */
  /** `lastItemIds`: each agent's newest stored item, so a reconnecting page fetches only newer ones. */
  | { t: 'conversation'; conv: ConversationMeta; agents: AgentInfo[]; pending: PermissionRequest[]; drafts: Record<string, Draft & { dseq: number }>; lastItemIds: Record<string, string>; seq: number }
  | Sequenced<{ t: 'agent'; agent: AgentInfo }>
  /** `truncated`: tool `input`/`result` were clipped; ask with `item_full`. */
  | Sequenced<{ t: 'item'; convId: string; agentId: string; item: Item; truncated?: boolean }>
  /** A draft grew by `append`, or (with `text`) is replaced whole. `dseq` counts within one draft. */
  | Sequenced<{ t: 'draft'; convId: string; agentId: string; dseq: number; kind: Draft['kind']; append?: string; text?: string }>
  /** The draft ended (its text arrives as an item). */
  /** `itemId`: the item that replaces the draft (absent when the turn was cut off). */
  | Sequenced<{ t: 'draft_end'; convId: string; agentId: string; itemId?: string }>
  | Sequenced<{ t: 'permission_request'; request: PermissionRequest }>
  /** Every page, for badges. */
  | { t: 'approval'; summary: ApprovalSummary }
  /** Resync could not replay: the page reloads this conversation (a snapshot follows). */
  | { t: 'resync'; convId: string }
  | { t: 'item_full'; convId: string; agentId: string; item: Item }
  | { t: 'items'; convId: string; agentId: string; items: Item[]; draft: Draft | null; cursor?: number | null; more?: boolean }
  | { t: 'error'; code: ErrorCode; message: string; ref?: string }
  /** The team-compaction state of a conversation, on every change (null: none under way). */
  | { t: 'compact'; convId: string; compact: CompactState | null; history?: CompactRun[] }
  /** The conversation's archived agents, after a compaction or restore. */
  | { t: 'archived'; convId: string; agents: AgentInfo[] }
  | { t: 'archive_items'; convId: string; agentId: string; items: Item[]; cursor?: number | null; more?: boolean }
  /** The agent programs found on this computer (version 2 tabs; after `check_backends`). */
  | { t: 'backends'; backends: BackendStatusV2[] }
  /** Working places and the queue across every chat, to every tab, when they change (0.3.0). Levels with nobody working or queued may be left out. */
  | { t: 'slots'; tiers: SlotTierV2[]; queue: QueuedAgentV2[] }
  /** Remote access state, to local tabs only (shape: server/remote/access.ts RemoteState). */
  | { t: 'remote'; remote: Record<string, unknown> }
  /** 0.3.0: the answer to `search`, to the asking tab only; at most one hit per chat. An older page never asks. */
  | { t: 'search_results'; ref?: string; hits: Array<{ convId: string; agentId: string; itemId: string; snippet: string }>; partial: boolean }
  | { t: 'remote_audit'; entries: Array<{ ts: number; event: string; nodeId?: string; nodeName?: string; user?: string; address?: string; detail?: string }> }
  | ServerMsg;
