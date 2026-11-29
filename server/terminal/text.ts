/**
 * Terminal-safe text helpers for rendering untrusted text in a fixed-width view.
 * Sanitized control characters are shown as visible `\\xNN` / `\\uNNNN` text.
 */

export interface SanitizeTerminalTextOptions {
  /** Preserve TAB and LF as layout in body content. Other controls are always escaped. */
  content?: boolean;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const zeroWidthCharacter = /[\p{Mark}\p{Default_Ignorable_Code_Point}]/u;
const TAB_WIDTH = 8;

/** Escape terminal controls and bidi formatting marks. Only body content may keep TAB/LF. */
export function sanitizeTerminalText(text: string, options: SanitizeTerminalTextOptions = {}): string {
  const content = options.content === true;
  let safe = '';
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (content && (cp === 0x09 || cp === 0x0a)) {
      safe += char;
    } else if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) {
      safe += `\\x${cp.toString(16).toUpperCase().padStart(2, '0')}`;
    } else if (isBidiControl(cp)) {
      safe += `\\u${cp.toString(16).toUpperCase().padStart(4, '0')}`;
    } else if (cp === 0x2028 || cp === 0x2029) {
      // Unicode line/paragraph separators must not create layout outside content LF.
      safe += `\\u${cp.toString(16).toUpperCase()}`;
    } else {
      safe += char;
    }
  }
  return safe;
}

/** Split text into Unicode grapheme clusters (user-perceived characters). */
export function terminalGraphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

/** Return the widest rendered line in terminal cells after making controls visible. */
export function terminalTextWidth(text: string): number {
  const safe = sanitizeTerminalText(text, { content: true });
  let widest = 0;
  for (const line of safe.split('\n')) widest = Math.max(widest, lineWidth(line));
  return widest;
}

/** Truncate each line to a cell limit, keeping grapheme clusters intact. */
export function truncateTerminalText(text: string, maxColumns: number, ellipsis = '…'): string {
  const limit = Number.isFinite(maxColumns) ? Math.max(0, Math.floor(maxColumns)) : 0;
  const safe = sanitizeTerminalText(text, { content: true });
  const marker = sanitizeTerminalText(ellipsis);
  return safe.split('\n').map((line) => truncateLine(line, limit, marker)).join('\n');
}

function isBidiControl(cp: number): boolean {
  return cp === 0x061c || cp === 0x200e || cp === 0x200f ||
    (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x206f);
}

function lineWidth(line: string): number {
  let column = 0;
  for (const grapheme of terminalGraphemes(line)) column += graphemeWidth(grapheme, column);
  return column;
}

/** Cell width for one already sanitized grapheme at the given column. */
export function graphemeWidth(grapheme: string, column: number): number {
  if (grapheme === '\t') return TAB_WIDTH - (column % TAB_WIDTH);
  let width = 0;
  let emoji = false;
  for (const char of grapheme) {
    const cp = char.codePointAt(0)!;
    if (cp === 0xfe0f || cp === 0x20e3 || isEmoji(cp)) emoji = true;
    if (isWide(cp)) width = 2;
    else if (!isZeroWidth(char, cp)) width = Math.max(width, 1);
  }
  return emoji ? 2 : width;
}

function truncateLine(line: string, limit: number, marker: string): string {
  if (lineWidth(line) <= limit) return line;
  if (limit === 0) return '';

  const markerFits = lineWidth(marker) <= limit;
  const suffix = markerFits ? marker : fitGraphemes(marker, limit);
  const prefixLimit = Math.max(0, limit - lineWidth(suffix));
  let prefix = '';
  let column = 0;
  for (const grapheme of terminalGraphemes(line)) {
    const nextWidth = graphemeWidth(grapheme, column);
    if (column + nextWidth > prefixLimit) break;
    prefix += grapheme;
    column += nextWidth;
  }
  return prefix + suffix;
}

function fitGraphemes(text: string, limit: number): string {
  let fitted = '';
  let column = 0;
  for (const grapheme of terminalGraphemes(text)) {
    const width = graphemeWidth(grapheme, column);
    if (column + width > limit) break;
    fitted += grapheme;
    column += width;
  }
  return fitted;
}

function isZeroWidth(char: string, cp: number): boolean {
  return zeroWidthCharacter.test(char) || (cp >= 0x1f3fb && cp <= 0x1f3ff);
}

function isEmoji(cp: number): boolean {
  return (cp >= 0x1f000 && cp <= 0x1faff) || (cp >= 0x2600 && cp <= 0x27ff) ||
    (cp >= 0x2300 && cp <= 0x23ff) || (cp >= 0x1f1e6 && cp <= 0x1f1ff);
}

function isWide(cp: number): boolean {
  return cp >= 0x1100 && (
    cp <= 0x115f || cp === 0x2329 || cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) || (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f000 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)
  );
}
