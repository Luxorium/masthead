// Readable changes for tool calls that change files: which file, the lines removed and added, and
// counts. Pure (no DOM), so the tool line and the approval card draw the same thing, and tests can feed
// it odd input. Anything it does not recognise returns null and the page keeps its plain view.
//
// Input shapes, read from the installed programs (never guessed):
// - Claude Code (sdk-tools.d.ts): Edit {file_path, old_string, new_string, replace_all?},
//   Write {file_path, content}, NotebookEdit {notebook_path, cell_id?, new_source, cell_type?, edit_mode?}.
//   The installed SDK has no MultiEdit.
// - Codex app-server (protocol/v2/FileUpdateChange.ts), as the backend passes it on (tool apply_patch,
//   input {changes}): each change is {path, kind: {type: add|delete|update, move_path?}, diff}. Seen from
//   codex-cli 0.172: add and delete carry the whole file's text; update carries unified-diff hunks
//   ("@@ -1,3 +1,3 @@", no ---/+++ header), followed by "\n\nMoved to: <path>" when the file moves.

/** One drawn line. A gap marks a jump between parts of a file; `at` is the line it resumes at. */
export type DiffLine = { kind: 'add' | 'del' | 'same'; text: string } | { kind: 'gap'; at: number | null };

/** What happened to a file: edited in place, written whole, created, deleted, moved, or a notebook cell. */
export type FileAction = 'edit' | 'write' | 'create' | 'delete' | 'move' | 'cell';

export interface FileDiff {
  path: string;
  action: FileAction;
  movedTo?: string;
  lines: DiffLine[];
  /** Counted over every line, also those past MAX_LINES. */
  added: number;
  removed: number;
  /** Lines past MAX_LINES: counted, not kept. */
  hidden: number;
  /** Text that looks binary: counts are 0 and no lines are kept. */
  binary: boolean;
  /** Edit with replace_all: every match of the old text is replaced. */
  everyMatch?: boolean;
  cell?: { id?: string; mode: 'replace' | 'insert' | 'delete' };
}

/** At most this many lines are kept per file (a huge write stays drawable). */
export const MAX_LINES = 2000;
/** A longer line is cut, with an ellipsis. */
export const MAX_LINE_CHARS = 1000;
/** Above this many table cells (old lines × new lines) the diff is "all removed, then all added". */
const MAX_CELLS = 1_000_000;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const same = (text: string): DiffLine => ({ kind: 'same', text });
const add = (text: string): DiffLine => ({ kind: 'add', text });
const del = (text: string): DiffLine => ({ kind: 'del', text });

/** Lines of a text: \n or \r\n, and a final newline does not make an extra empty line. */
export function splitLines(s: string): string[] {
  if (!s) return [];
  const lines = s.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** A NUL, or more than one in ten characters being control or replacement characters, in the first 8 KB. */
export function looksBinary(s: string): boolean {
  const head = s.slice(0, 8192);
  if (!head) return false;
  if (head.includes('\u0000')) return true;
  let odd = 0;
  for (let i = 0; i < head.length; i++) {
    const c = head.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 12 && c !== 13) || c === 0xfffd) odd++;
  }
  return odd / head.length > 0.1;
}

/**
 * Line diff of two texts' lines: the common start and end are kept as they are, the middle is a longest
 * common subsequence (removed lines before added ones), or when too big "all removed, then all added".
 */
export function lineDiff(a: string[], b: string[]): DiffLine[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push(same(a[i]!));
  middle(a.slice(start, endA), b.slice(start, endB), out);
  for (let i = endA; i < a.length; i++) out.push(same(a[i]!));
  return out;
}

function middle(a: string[], b: string[], out: DiffLine[]): void {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) {
    for (const l of a) out.push(del(l));
    for (const l of b) out.push(add(l));
    return;
  }
  // L[i][j]: the longest common subsequence of a[i..] and b[j..].
  const w = m + 1;
  const L = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) L[i * w + j] = a[i] === b[j] ? L[(i + 1) * w + j + 1]! + 1 : Math.max(L[(i + 1) * w + j]!, L[i * w + j + 1]!);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push(same(a[i]!));
      i++;
      j++;
    } else if (L[(i + 1) * w + j]! >= L[i * w + j + 1]!) out.push(del(a[i++]!));
    else out.push(add(b[j++]!));
  }
  while (i < n) out.push(del(a[i++]!));
  while (j < m) out.push(add(b[j++]!));
}

/**
 * Unified-diff hunks as lines. Headers before the first hunk (---, +++, diff, index) are skipped, and so
 * is "\ No newline at end of file". A first hunk that starts at the top gets no gap line.
 */
export function parseUnified(text: string): DiffLine[] {
  const out: DiffLine[] = [];
  let inHunk = false;
  for (const line of splitLines(text)) {
    if (line.startsWith('@@')) {
      inHunk = true;
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      out.push({ kind: 'gap', at: h ? Number(h[1]) : null });
      continue;
    }
    if (!inHunk && /^(---|\+\+\+|diff |index )/.test(line)) continue;
    const c = line[0];
    if (c === '+') out.push(add(line.slice(1)));
    else if (c === '-') out.push(del(line.slice(1)));
    else if (c === ' ') out.push(same(line.slice(1)));
    else if (c === '\\') continue;
    else out.push(same(line));
  }
  const first = out[0];
  if (first?.kind === 'gap' && first.at !== null && first.at <= 1) out.shift();
  return out;
}

function clip(text: string): string {
  return text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}…` : text;
}

function finish(path: string, action: FileAction, lines: DiffLine[], binary: boolean, extra: Partial<FileDiff> = {}): FileDiff {
  if (binary) return { path, action, lines: [], added: 0, removed: 0, hidden: 0, binary: true, ...extra };
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === 'add') added++;
    else if (l.kind === 'del') removed++;
  }
  const kept = lines.slice(0, MAX_LINES).map((l) => (l.kind === 'gap' ? l : { kind: l.kind, text: clip(l.text) }));
  return { path, action, lines: kept, added, removed, hidden: Math.max(0, lines.length - MAX_LINES), binary: false, ...extra };
}

/** A whole text as added (or removed) lines. */
function whole(path: string, action: FileAction, text: string, as: 'add' | 'del', extra: Partial<FileDiff> = {}): FileDiff {
  if (looksBinary(text)) return finish(path, action, [], true, extra);
  return finish(path, action, splitLines(text).map(as === 'add' ? add : del), false, extra);
}

/** One Codex change: {path, kind, diff}. Null when it has no path. */
function codexChange(c: unknown): FileDiff | null {
  const ch = obj(c);
  const path = str(ch?.path);
  if (!ch || path === undefined) return null;
  const kind = obj(ch.kind);
  const type = typeof ch.kind === 'string' ? ch.kind : str(kind?.type);
  const moveTo = str(kind?.move_path) || undefined;
  const diff = str(ch.diff) ?? '';
  if (type === 'add') return whole(path, 'create', diff, 'add');
  if (type === 'delete') return whole(path, 'delete', diff, 'del');
  const text = moveTo ? diff.replace(/\n*Moved to: [^\n]*\n?$/, '') : diff;
  const lines = /^@@/m.test(text) ? parseUnified(text) : splitLines(text).map(same);
  return finish(path, moveTo ? 'move' : 'edit', lines, looksBinary(text), moveTo ? { movedTo: moveTo } : {});
}

/** The files a tool call changes, drawn as diffs; null when the tool or its input is not one we know. */
export function fileChanges(tool: string, input: unknown): FileDiff[] | null {
  const i = obj(input);
  if (!i) return null;
  switch (tool) {
    case 'Edit': {
      const path = str(i.file_path);
      const before = str(i.old_string);
      const after = str(i.new_string);
      if (path === undefined || (before === undefined && after === undefined)) return null;
      const extra = i.replace_all === true ? { everyMatch: true } : {};
      if (looksBinary(before ?? '') || looksBinary(after ?? '')) return [finish(path, 'edit', [], true, extra)];
      return [finish(path, 'edit', lineDiff(splitLines(before ?? ''), splitLines(after ?? '')), false, extra)];
    }
    case 'Write': {
      const path = str(i.file_path);
      const content = str(i.content);
      if (path === undefined || content === undefined) return null;
      return [whole(path, 'write', content, 'add')];
    }
    case 'NotebookEdit': {
      const path = str(i.notebook_path);
      const mode: 'replace' | 'insert' | 'delete' = i.edit_mode === 'insert' || i.edit_mode === 'delete' ? i.edit_mode : 'replace';
      const source = str(i.new_source);
      if (path === undefined || (mode !== 'delete' && source === undefined)) return null;
      const cell = { cell: { ...(str(i.cell_id) ? { id: str(i.cell_id) } : {}), mode } };
      return [mode === 'delete' ? finish(path, 'cell', [], false, cell) : whole(path, 'cell', source ?? '', 'add', cell)];
    }
    case 'apply_patch': {
      if (!Array.isArray(i.changes)) return null;
      const out = i.changes.map(codexChange).filter((f): f is FileDiff => f !== null);
      return out.length ? out : null;
    }
  }
  return null;
}

/** For the closed tool line: line counts for edits, a number of lines for whole files. */
export type ChangeStat = { kind: 'counts'; added: number; removed: number } | { kind: 'lines'; n: number } | null;

export function changeStat(files: FileDiff[]): ChangeStat {
  if (files.length === 0) return null;
  if (files.length > 1) {
    const live = files.filter((f) => !f.binary);
    return { kind: 'counts', added: live.reduce((n, f) => n + f.added, 0), removed: live.reduce((n, f) => n + f.removed, 0) };
  }
  const f = files[0]!;
  if (f.binary || f.cell?.mode === 'delete') return null;
  if (f.action === 'edit' || f.action === 'move') return { kind: 'counts', added: f.added, removed: f.removed };
  return { kind: 'lines', n: f.action === 'delete' ? f.removed : f.added };
}

/** A shell command as a person reads it: the command, its folder when given, and what it is for. */
export interface ShellCommand {
  command: string;
  cwd?: string;
  description?: string;
}

/** Claude Code's Bash {command, description?} and Codex's shell {command, cwd}; null for anything else. */
export function shellCommand(tool: string, input: unknown): ShellCommand | null {
  if (tool !== 'Bash' && tool !== 'shell') return null;
  const i = obj(input);
  const command = str(i?.command);
  if (!i || command === undefined) return null;
  const cwd = str(i.cwd);
  const description = str(i.description);
  return { command, ...(cwd ? { cwd } : {}), ...(description ? { description } : {}) };
}
