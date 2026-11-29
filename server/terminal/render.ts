import type { AgentInfo, ConversationMeta, Draft, Item } from '../../shared/protocol.js';
import type { TerminalPending } from './session.js';
import { toolLine } from '../../shared/toolline.js';
export type { TerminalPending } from './session.js';
import { graphemeWidth, sanitizeTerminalText, terminalGraphemes, terminalTextWidth, truncateTerminalText } from './text.js';

export interface TerminalRenderInput {
  width: number;
  heading?: boolean;
  mode: 'chat' | 'history' | 'team' | 'pending';
  conversations?: readonly ConversationMeta[];
  conversation?: ConversationMeta | null;
  agents?: readonly AgentInfo[];
  selectedAgentId?: string | null;
  items?: readonly Item[];
  draft?: Draft | null;
  more?: boolean;
  pending?: readonly TerminalPending[];
  pendingNumbers?: readonly number[];
  status?: string | null;
  error?: string | null;
  queue?: string | null;
}

function columns(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 80;
}

/** Wrap after sanitizing. Every returned row is free of control characters, including tabs. */
function wrap(text: string, width: number, content = false, exact = false): string[] {
  const limit = columns(width);
  const safe = sanitizeTerminalText(text, { content });
  const rows: string[] = [];
  let row = '';
  let used = 0;
  const add = (g: string): void => {
    const size = graphemeWidth(g, used);
    // A double-width grapheme cannot fit in a one-column terminal; show its code points instead.
    if (size > limit) {
      for (const c of Array.from(g)) for (const part of `\\u{${c.codePointAt(0)!.toString(16)}}`) add(part);
      return;
    }
    if (used + size > limit && row) {
      // Preserve every character, but prefer a boundary after whitespace for prose.
      const space = exact ? -1 : row.lastIndexOf(' ');
      if (space > 0 && space < row.length - 1) {
        rows.push(row.slice(0, space + 1));
        row = row.slice(space + 1);
        used = terminalTextWidth(row);
      } else {
        rows.push(row); row = ''; used = 0;
      }
      if (used + size > limit && row) { rows.push(row); row = ''; used = 0; }
    }
    row += g;
    used += size;
  };
  const parts = /^[\t\n\x20-\x7e]*$/.test(safe) ? safe : terminalGraphemes(safe);
  for (const g of parts) {
    if (g === '\n') { rows.push(row); row = ''; used = 0; }
    else if (g === '\t') { const count = 4 - (used % 4); for (let i = 0; i < count; i++) add(' '); }
    else add(g);
  }
  rows.push(row);
  return rows;
}

/** Wrap safe text by terminal cells, preferring word boundaries for prose. */
export function wrapTerminalRow(text: string, width: number, content = false): string[] {
  return wrap(text, width, content);
}

function data(value: unknown): string {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2) ?? String(value); }
  catch { return String(value); }
}

function line(rows: string[], width: number, label: string, value?: string, content = false, exact = false): void {
  const safeLabel = sanitizeTerminalText(label);
  const safeValue = value === undefined ? undefined : sanitizeTerminalText(value, { content });
  for (const row of wrap(safeValue === undefined ? safeLabel : `${safeLabel}: ${safeValue}`, width, true, exact)) rows.push(row);
}

/** A finalized item, independent of any terminal or output stream. */
export function renderTranscriptItem(item: Item, width: number, options: { toolDetails?: boolean } = {}): string[] {
  const rows: string[] = [];
  switch (item.kind) {
    case 'user':
      line(rows, width, 'You', item.text, true);
      if (item.images) line(rows, width, 'Images', String(typeof item.images === 'number' ? item.images : item.images.length));
      break;
    case 'text': line(rows, width, 'Reply', item.text, true); break;
    case 'thinking': line(rows, width, 'Thinking', item.text, true); break;
    case 'inbound': line(rows, width, `${item.via} from ${sanitizeTerminalText(item.from)}${item.status ? ` (${sanitizeTerminalText(item.status)})` : ''}`, item.text, true); break;
    case 'notice': line(rows, width, `Notice (${sanitizeTerminalText(item.level)})`, item.text, true); break;
    case 'tool': {
      if (!options.toolDetails) {
        const summary = toolLine(item.name, item.input, !item.done);
        const status = item.done ? item.isError ? 'error' : 'done' : 'running';
        const text = sanitizeTerminalText(`Tool (${status}): ${summary.verb}${summary.target ? ` ${summary.target}` : ''}`);
        rows.push(truncateTerminalText(text, columns(width)));
        break;
      }
      line(rows, width, `Tool ${sanitizeTerminalText(item.name)} (${item.done ? item.isError ? 'error' : 'done' : 'running'})`);
      if (item.input !== undefined) line(rows, width, 'Input', data(item.input), true);
      if (item.result !== undefined) line(rows, width, 'Result', item.result, true);
      if (item.images?.length) line(rows, width, 'Images', String(item.images.length));
      break;
    }
  }
  return rows;
}

/** An in-progress draft; the caller owns replacement and redraw. */
export function renderDraft(draft: Draft, width: number): string[] {
  return wrap(`${draft.kind === 'thinking' ? 'Thinking' : 'Reply'} (streaming): ${draft.text}`, width, true);
}

function pendingLine(rows: string[], width: number, label: string, value?: string, content = false): void {
  line(rows, width, label, value, content, true);
}

/** Display all details without truncation. Provided numbers must correspond to the requests by index. */
export function renderPending(pending: readonly TerminalPending[], width: number, numbers?: readonly number[]): string[] {
  const rows: string[] = [];
  const line = pendingLine;
  if (!pending.length) return wrap('No pending requests.', width);
  pending.forEach((entry, index) => {
    const n = numbers?.[index] ?? index + 1;
    if (index) rows.push('');
    if (entry.kind === 'folder') {
      const check = entry.check;
      line(rows, width, `[${n}] Folder review`);
      line(rows, width, 'Folder', check.cwd);
      line(rows, width, 'Programs', check.programs.join(', '));
      if (check.codexTrust) line(rows, width, 'Codex may save folder trust in its settings');
      if (check.blocked) line(rows, width, 'Blocked: settings could not be read reliably; fix them and retry');
      for (const e of check.entries) {
        line(rows, width, `${sanitizeTerminalText(e.program)} ${sanitizeTerminalText(e.kind)}${e.change ? ` (${sanitizeTerminalText(e.change)})` : ''}`, e.path);
        if (e.detail) line(rows, width, 'Detail', e.detail, true);
      }
      line(rows, width, 'Actions', check.blocked ? `/cancel ${n}` : `/trust ${n} or /cancel ${n}`);
      return;
    }
    const request = entry.request;
    line(rows, width, `[${n}] ${entry.kind === 'question' ? 'Question' : 'Permission'} from ${sanitizeTerminalText(request.agentName)}`);
    if (request.title) line(rows, width, 'Title', request.title);
    if (request.description) line(rows, width, 'Description', request.description, true);
    line(rows, width, 'Tool', request.toolName);
    if (entry.kind === 'permission') {
      line(rows, width, 'Input', data(request.input), true);
      line(rows, width, 'Actions', `/allow ${n} or /deny ${n}`);
    } else {
      if (!request.questions?.length && request.input !== undefined) line(rows, width, 'Input', data(request.input), true);
      for (const [qi, q] of (request.questions ?? []).entries()) {
        line(rows, width, `Question ${qi + 1}${q.header ? ` (${sanitizeTerminalText(q.header)})` : ''}`, q.question, true);
        line(rows, width, q.multiSelect ? 'Select multiple choices or enter a custom answer' : 'Select a choice or enter a custom answer');
        q.options.forEach((option, oi) => {
          line(rows, width, `  ${oi + 1}`, option.label);
          if (option.description) line(rows, width, '  Description', option.description, true);
        });
      }
      line(rows, width, 'Actions', `/answer ${n}`);
    }
  });
  return rows;
}

/** Pure, neutral rows. This function never reads or writes terminal state. */
export function renderTerminalScreen(input: TerminalRenderInput): string[] {
  const { width } = input;
  const rows: string[] = [];
  if (input.heading !== false) line(rows, width, 'Masthead');
  if (input.status) line(rows, width, 'Status', input.status);
  if (input.error) line(rows, width, 'Error', input.error);
  if (input.queue) line(rows, width, 'Queue', input.queue);
  if (input.mode === 'history') {
    line(rows, width, 'Chat history');
    if (!input.conversations?.length) line(rows, width, 'No chats');
    input.conversations?.forEach((c, i) => {
      line(rows, width, `[${i + 1}] ${sanitizeTerminalText(c.title)}${c.busy ? ' (working)' : ''}`);
      line(rows, width, 'Folder', c.cwd, false, true);
    });
    if (input.conversations?.length) line(rows, width, 'Open a chat', '/resume N');
  } else if (input.mode === 'team') {
    line(rows, width, 'Team');
    if (!input.agents?.length) line(rows, width, 'No agents');
    input.agents?.forEach((a, i) => {
      line(rows, width, `[${i + 1}] ${sanitizeTerminalText(a.name)}${a.id === input.selectedAgentId ? ' (selected)' : ''}: ${sanitizeTerminalText(a.status)}`);
      if (a.title) line(rows, width, 'Task', a.title);
      if (a.activity) line(rows, width, 'Activity', a.activity);
      if (a.waitingFor) line(rows, width, 'Waiting for', a.waitingFor);
      if (a.waitUntil && Number.isFinite(a.waitUntil) && Math.abs(a.waitUntil) <= 8.64e15) line(rows, width, 'Waiting until', new Date(a.waitUntil).toISOString());
      if (a.parked) line(rows, width, 'Waiting without a working place');
      if (a.pausedUntil && Number.isFinite(a.pausedUntil) && Math.abs(a.pausedUntil) <= 8.64e15) line(rows, width, 'Paused until', new Date(a.pausedUntil).toISOString());
      if (a.error) line(rows, width, 'Error', a.error);
    });
    if (input.agents?.length) line(rows, width, 'Open an agent', '/agent NAME or /agent N');
  } else if (input.mode === 'pending') {
    for (const row of renderPending(input.pending ?? [], width, input.pendingNumbers)) rows.push(row);
  } else {
    if (input.conversation) {
      line(rows, width, 'Chat', input.conversation.title);
      line(rows, width, 'Folder', input.conversation.cwd, false, true);
    }
    const agent = input.agents?.find((a) => a.id === input.selectedAgentId);
    if (agent) {
      line(rows, width, 'Agent', `${agent.name} (${agent.status})`);
      if (agent.activity) line(rows, width, 'Activity', agent.activity);
      if (agent.waitingFor) line(rows, width, 'Waiting for', agent.waitingFor);
    }
    if (input.agents?.some((a) => a.status === 'running' || a.status === 'queued' || a.status === 'waiting')) line(rows, width, 'Stop', '/stop');
    if (input.more) line(rows, width, 'Earlier messages', '/older');
    for (const item of input.items ?? []) for (const row of renderTranscriptItem(item, width)) rows.push(row);
    if (input.draft) for (const row of renderDraft(input.draft, width)) rows.push(row);
    if (input.pending?.length) line(rows, width, 'Pending', `${input.pending.length} (use /pending)`);
  }
  return rows;
}
