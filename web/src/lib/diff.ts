// Readable changes for tool calls that change files: which file, the lines removed and added, and
// counts. Pure (no DOM), so the tool line and the approval card draw the same thing, and tests can feed
// it odd input. Anything it does not recognise returns null and the page keeps its plain view.
// Nothing is shortened silently: a cut line says so (`cut`), lines past MAX_LINES are counted
// (`hidden`), and the page offers the raw text ("Show details") whenever either happens.
//
// Input shapes, read from the installed programs (never guessed):
// - Claude Code (sdk-tools.d.ts): Edit {file_path, old_string, new_string, replace_all?},
//   Write {file_path, content}, NotebookEdit {notebook_path, cell_id?, new_source, cell_type?, edit_mode?}.
//   The installed SDK has no MultiEdit.
// - Codex app-server (protocol/v2/FileUpdateChange.ts), as the backend passes it on (tool apply_patch,
//   input {changes}): each change is {path, kind: {type: add|delete|update, move_path?}, diff}. Seen from
//   codex-cli 0.172: add and delete carry the whole file's text; update carries unified-diff hunks
//   ("@@ -1,3 +1,3 @@", no ---/+++ header), followed by "\n\nMoved to: <path>" when the file moves.

import { hasHidden } from './visible.ts';

/**
 * One drawn line. `cut` is [characters left out before the text, characters left out after it] when the
 * line was too long; `ws` marks one of a −/+ pair that differs only in spaces or tabs.
 * `ending` marks a CRLF or missing line break.
 */
export type DiffText = { kind: 'add' | 'del' | 'same'; text: string; cut?: [number, number]; ws?: true; ending?: 'crlf' | 'none' };
/** A drawn line, or a gap: a jump between parts of a file; `at` is the line it resumes at. */
export type DiffLine = DiffText | { kind: 'gap'; at: number | null };

/** What an edit changes when none of its lines do. */
export type OnlyChange = 'endings' | 'addsBreak' | 'removesBreak' | 'nothing';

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
  /** Some kept line is drawn shortened (it carries `cut`). */
  cut: boolean;
  /** The path or any line, in full (also past a cut), holds a hidden character (visible.ts). */
  strange: boolean;
  /** Some −/+ pair differs only in spaces or tabs (those lines carry `ws`). */
  spaces: boolean;
  /** An edit none of whose lines change: what changes instead. */
  only?: OnlyChange;
  /** Edit with replace_all: every match of the old text is replaced. */
  everyMatch?: boolean;
  cell?: { id?: string; mode: 'replace' | 'insert' | 'delete' };
}

/** At most this many lines are kept per file (a huge write stays drawable). */
export const MAX_LINES = 2000;
/** A longer line is drawn shortened to this many characters, marked as cut. */
export const MAX_LINE_CHARS = 1000;
/** Characters kept before the first difference of a long −/+ pair, when that difference is far in. */
const LEAD = 200;
/** Above this many table cells (old lines × new lines) the diff is "all removed, then all added". */
const MAX_CELLS = 1_000_000;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const same = (text: string): DiffText => ({ kind: 'same', text });
const add = (text: string): DiffText => ({ kind: 'add', text });
const del = (text: string): DiffText => ({ kind: 'del', text });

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
export function lineDiff(a: string[], b: string[]): DiffText[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffText[] = [];
  for (let i = 0; i < start; i++) out.push(same(a[i]!));
  middle(a.slice(start, endA), b.slice(start, endB), out);
  for (let i = endA; i < a.length; i++) out.push(same(a[i]!));
  return out;
}

function middle(a: string[], b: string[], out: DiffText[]): void {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) {
    for (const l of a) out.push(del(l));
    for (const l of b) out.push(add(l));
    return;
  }
  // Each distinct line becomes a number first, so the table compares numbers, not long strings.
  const ids = new Map<string, number>();
  const id = (l: string) => {
    let v = ids.get(l);
    if (v === undefined) ids.set(l, (v = ids.size));
    return v;
  };
  const A = Int32Array.from(a, id);
  const B = Int32Array.from(b, id);
  // L[i][j]: the longest common subsequence of a[i..] and b[j..].
  const w = m + 1;
  const L = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1]! + 1 : Math.max(L[(i + 1) * w + j]!, L[i * w + j + 1]!);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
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
 * Unified-diff hunks as lines. Headers before the first hunk (---, +++, diff, index) are skipped.
 * A first hunk that starts at the top gets no gap line. The EOF marker belongs to the preceding line.
 */
export function parseUnified(text: string): DiffLine[] {
  const out: DiffLine[] = [];
  const rows = text.split('\n');
  if (rows.at(-1) === '') rows.pop();
  let inHunk = false;
  for (const raw of rows) {
    const crlf = raw.endsWith('\r');
    const line = crlf ? raw.slice(0, -1) : raw;
    if (line.startsWith('@@')) {
      inHunk = true;
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      out.push({ kind: 'gap', at: h ? Number(h[1]) : null });
      continue;
    }
    if (!inHunk && /^(---|\+\+\+|diff |index )/.test(line)) continue;
    const c = line[0];
    if (c === '\\') {
      const previous = out.at(-1);
      if (line === '\\ No newline at end of file' && previous && previous.kind !== 'gap') {
        // A CR before the patch's own line break is literal text on a line without a terminator.
        if (previous.ending === 'crlf') previous.text += '\r';
        previous.ending = 'none';
      }
      continue;
    }
    const row = c === '+' ? add(line.slice(1)) : c === '-' ? del(line.slice(1)) : same(c === ' ' ? line.slice(1) : line);
    if (crlf) row.ending = 'crlf';
    out.push(row);
  }
  const first = out[0];
  if (first?.kind === 'gap' && first.at !== null && first.at <= 1) out.shift();
  return out;
}

/** An index moved back off the middle of a surrogate pair, so a cut never splits a character. */
function whole16(s: string, i: number): number {
  if (i <= 0 || i >= s.length) return Math.max(0, Math.min(i, s.length));
  const lo = s.charCodeAt(i);
  const hi = s.charCodeAt(i - 1);
  return lo >= 0xdc00 && lo <= 0xdfff && hi >= 0xd800 && hi <= 0xdbff ? i - 1 : i;
}

/** A line shortened to MAX_LINE_CHARS from `from`, with what was left out on each side. */
function clip(l: DiffText, from = 0): DiffText {
  const t = l.text;
  if (t.length <= MAX_LINE_CHARS) return l;
  const a = whole16(t, Math.min(from, t.length));
  const b = whole16(t, Math.min(t.length, a + MAX_LINE_CHARS));
  return { ...l, text: t.slice(a, b), cut: [a, t.length - b] };
}

/** Where two lines first differ (the shorter one's length when one starts the other). */
function firstDiff(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

const noSpaces = (t: string) => t.replace(/[ \t]+/g, '');

/**
 * Lines ready to draw: each −/+ pair (a run of removed lines followed by a run of added ones, paired in
 * order) that differs only in spaces or tabs is marked `ws`, and a long pair is cut around its first
 * difference, the same way on both sides, so the change itself is on show. Other long lines are cut at
 * the end. Only the first `max` lines are looked at.
 */
function prepare(lines: DiffLine[], max: number): DiffLine[] {
  const out = lines.slice(0, max);
  const from = new Array<number>(out.length).fill(0);
  for (let i = 0; i < out.length; ) {
    if (out[i]!.kind !== 'del') {
      i++;
      continue;
    }
    let d = i;
    while (d < out.length && out[d]!.kind === 'del') d++;
    let e = d;
    while (e < out.length && out[e]!.kind === 'add') e++;
    for (let k = 0; k < Math.min(d - i, e - d); k++) {
      const x = out[i + k] as DiffText;
      const y = out[d + k] as DiffText;
      if (x.text !== y.text && noSpaces(x.text) === noSpaces(y.text)) {
        out[i + k] = { ...x, ws: true };
        out[d + k] = { ...y, ws: true };
      }
      if (x.text.length > MAX_LINE_CHARS || y.text.length > MAX_LINE_CHARS) {
        const at = firstDiff(x.text, y.text);
        from[i + k] = from[d + k] = at < MAX_LINE_CHARS - LEAD / 2 ? 0 : at - LEAD;
      }
    }
    i = e;
  }
  return out.map((l, i) => (l.kind === 'gap' ? l : clip(l, from[i])));
}

function finish(path: string, action: FileAction, lines: DiffLine[], binary: boolean, extra: Partial<FileDiff> = {}): FileDiff {
  const named = hasHidden(path) || hasHidden(extra.movedTo);
  if (binary) return { path, action, lines: [], added: 0, removed: 0, hidden: 0, binary: true, cut: false, strange: named, spaces: false, ...extra };
  let added = 0;
  let removed = 0;
  let strange = named;
  let hidden = 0;
  lines.forEach((l, i) => {
    if (l.kind === 'gap') return;
    if (l.kind === 'add') added++;
    else if (l.kind === 'del') removed++;
    if (!strange && hasHidden(l.text)) strange = true;
    if (i >= MAX_LINES) hidden++;
  });
  const kept = prepare(lines, MAX_LINES);
  const cut = kept.some((l) => l.kind !== 'gap' && !!l.cut);
  const spaces = kept.some((l) => l.kind !== 'gap' && !!l.ws);
  return { path, action, lines: kept, added, removed, hidden, binary: false, cut, strange, spaces, ...extra };
}

/** What changes when an edit's old and new text have the same lines. */
export function onlyChange(before: string, after: string): OnlyChange {
  if (before === after) return 'nothing';
  const a = before.replace(/\r\n/g, '\n');
  const b = after.replace(/\r\n/g, '\n');
  if (b === `${a}\n`) return 'addsBreak';
  if (a === `${b}\n`) return 'removesBreak';
  return 'endings';
}

/** Compare the original line terminators when an edit affects content and line endings. */
function editLines(before: string, after: string, left: string[], right: string[]): DiffText[] {
  const missingBreak = before !== '' && after !== '' && before.endsWith('\n') !== after.endsWith('\n');
  if (!missingBreak && !before.includes('\r\n') && !after.includes('\r\n')) return lineDiff(left, right);

  const withEndings = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return lineDiff(withEndings(before), withEndings(after)).map((line) => {
    if (line.text.endsWith('\r\n')) return { ...line, text: line.text.slice(0, -2), ending: 'crlf' };
    if (line.text.endsWith('\n')) return { ...line, text: line.text.slice(0, -1) };
    return missingBreak ? { ...line, ending: 'none' } : line;
  });
}

/** A whole text as added (or removed) lines. */
function whole(path: string, action: FileAction, text: string, as: 'add' | 'del', extra: Partial<FileDiff> = {}): FileDiff {
  if (looksBinary(text)) return finish(path, action, [], true, extra);
  return finish(path, action, splitLines(text).map(as === 'add' ? add : del), false, extra);
}

/**
 * One Codex change: {path, kind, diff}. Null when it cannot be read: no path, a kind other than add,
 * delete or update, or an update whose text is not unified-diff hunks.
 */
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
  if (type !== 'update') return null;
  const text = moveTo ? diff.replace(/\n*Moved to: [^\n]*\n?$/, '') : diff;
  const extra: Partial<FileDiff> = moveTo ? { movedTo: moveTo } : {};
  if (looksBinary(text)) return finish(path, moveTo ? 'move' : 'edit', [], true, extra);
  if (/^@@/m.test(text)) return finish(path, moveTo ? 'move' : 'edit', parseUnified(text), false, extra);
  if (text.trim()) return null;
  return finish(path, moveTo ? 'move' : 'edit', [], false, moveTo ? extra : { only: 'nothing' });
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
      const extra: Partial<FileDiff> = i.replace_all === true ? { everyMatch: true } : {};
      if (looksBinary(before ?? '') || looksBinary(after ?? '')) return [finish(path, 'edit', [], true, extra)];
      const left = splitLines(before ?? '');
      const right = splitLines(after ?? '');
      if (left.length === right.length && left.every((line, index) => line === right[index])) {
        extra.only = onlyChange(before ?? '', after ?? '');
        return [finish(path, 'edit', left.map(same), false, extra)];
      }
      return [finish(path, 'edit', editLines(before ?? '', after ?? '', left, right), false, extra)];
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
      // One change it cannot read and the whole call keeps its plain view: no change is left out unseen.
      const out = i.changes.map(codexChange);
      return out.length && out.every((f) => f !== null) ? (out as FileDiff[]) : null;
    }
  }
  return null;
}

/**
 * For the closed tool line: line counts for edits, a number of lines for whole files; `everyMatch` for an
 * edit applied to every match, `notCounted` for files left out of a total because they are not text.
 */
export type ChangeStat = ({ kind: 'counts'; added: number; removed: number } | { kind: 'lines'; n: number }) & { everyMatch?: true; notCounted?: number };

export function changeStat(files: FileDiff[]): ChangeStat | null {
  if (files.length === 0) return null;
  if (files.length > 1) {
    const live = files.filter((f) => !f.binary);
    const notCounted = files.length - live.length;
    return { kind: 'counts', added: live.reduce((n, f) => n + f.added, 0), removed: live.reduce((n, f) => n + f.removed, 0), ...(notCounted ? { notCounted } : {}) };
  }
  const f = files[0]!;
  if (f.binary || f.cell?.mode === 'delete') return null;
  if (f.action === 'edit' || f.action === 'move') {
    if (!f.added && !f.removed) return null; // a move alone, or only line endings: the opened line says what
    return { kind: 'counts', added: f.added, removed: f.removed, ...(f.everyMatch ? { everyMatch: true as const } : {}) };
  }
  return { kind: 'lines', n: f.action === 'delete' ? f.removed : f.added };
}

const seen = new WeakMap<object, { tool: string; files: FileDiff[] | null }>();

/**
 * fileChanges, worked out once per input object: a transcript draws many closed tool lines, and the page
 * keeps an item's input until the item itself is replaced.
 */
export function fileChangesOnce(tool: string, input: unknown): FileDiff[] | null {
  if (!input || typeof input !== 'object') return fileChanges(tool, input);
  const hit = seen.get(input);
  if (hit && hit.tool === tool) return hit.files;
  const files = fileChanges(tool, input);
  seen.set(input, { tool, files });
  return files;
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
