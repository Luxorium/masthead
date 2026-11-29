// The message box's two menus: the agent program's commands (`/`) and files in the chat's folder (`@`).
// Additive page messages (protocol 2, no version change): a page asks, the server answers that page
// only, so a page that never asks never sees them. Nothing in here may import Node or DOM APIs.

/** A command or skill the agent you are writing to can run, as the menu shows it. */
export interface AgentCommand {
  /** Shown in the menu, without its leading character. */
  name: string;
  /** What choosing it puts in the box (a space follows): `/name` for Claude Code, `$name` for a Codex skill. */
  insert: string;
  /** One line from the agent program. */
  description: string;
  /** What to type after it, e.g. `<file>`. */
  hint?: string;
}

/** Page -> server: what can the agent at `agentId` (default: the lead) run? A new chat sends `cwd` and `profile` instead of `convId`. */
export interface CommandsRequest {
  t: 'commands';
  convId: string | null;
  agentId?: string;
  cwd?: string;
  profile?: string;
  ref?: string;
}

/** Server -> the page that asked. `commands` are already filtered by the team rules. */
export interface CommandsReply {
  t: 'commands';
  convId: string | null;
  agentId: string | null;
  commands: AgentCommand[];
  /** Discovery failed and can be retried. An empty successful list has no flag. */
  unavailable?: true;
  ref?: string;
}

/** Time before asking for a fresh list, or retrying a failed one. */
export const COMMAND_LIST_MS = 60_000;
export const COMMAND_RETRY_MS = 10_000;

/** Page -> server: files in the chat's folder whose path fuzzily matches `query`. A new chat sends `cwd`. */
export interface FilesRequest {
  t: 'files';
  convId: string | null;
  cwd?: string;
  query: string;
  ref?: string;
}

/** Server -> the page that asked: paths relative to the chat's folder, `/`-separated, best first. */
export interface FilesReply {
  t: 'files';
  convId: string | null;
  query: string;
  files: string[];
  /** More matched (or the folder was too large to list whole) than were sent. */
  more?: boolean;
  /** Why nothing could be listed. */
  error?: string;
  ref?: string;
}

/** At most this many files in one reply. */
export const MAX_FILE_RESULTS = 50;
/** A query longer than this matches nothing. */
export const MAX_FILE_QUERY = 200;
