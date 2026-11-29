import type { Key } from 'node:readline';
import { sanitizeTerminalText, terminalTextWidth, truncateTerminalText } from './text.js';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const LIMIT = 400_000;
const HISTORY_LIMIT = 100;

/** A one-row editor. Keeping the cursor on one row lets a live reply update above it. */
export class TerminalEditor {
  private line = '';
  private cursor = 0;
  private pasting = false;
  private history: string[] = [];
  private index = 0;
  private saved = '';

  get empty(): boolean { return !this.line; }

  clear(): void {
    this.set('');
    this.index = this.history.length;
    this.saved = '';
  }

  take(remember: boolean): string {
    const line = this.line;
    if (remember && line.trim() && this.history.at(-1) !== line) {
      this.history.push(line);
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }
    this.clear();
    return line;
  }

  key(text: string | undefined, key: Key): 'submit' | 'cancel' | 'exit' | 'edit' | undefined {
    if (key.name === 'paste-start' || key.name === 'paste-end') {
      this.pasting = key.name === 'paste-start';
      return;
    }
    if (this.pasting) {
      if (key.name === 'return' || key.name === 'enter') return this.insert('\n');
      if (key.name === 'tab') return this.insert('\t');
      if (text && !key.ctrl && !key.meta) return this.insert(text);
      return;
    }
    const name = key.name;
    if (name === 'return' || name === 'enter') return 'submit';
    if (key.ctrl && name === 'c') return 'cancel';
    if (key.ctrl && name === 'd' && this.empty) return 'exit';
    if (name === 'left' || name === 'backspace') {
      const previous = graphemes.segment(this.line).containing(this.cursor - 1)?.index ?? 0;
      if (name === 'backspace') this.line = this.line.slice(0, previous) + this.line.slice(this.cursor);
      this.cursor = previous;
    } else if (name === 'right' || name === 'delete' || key.ctrl && name === 'd') {
      const segment = graphemes.segment(this.line).containing(this.cursor);
      const next = segment ? segment.index + segment.segment.length : this.line.length;
      if (name !== 'right') this.line = this.line.slice(0, this.cursor) + this.line.slice(next);
      else this.cursor = next;
    } else if (name === 'home' || key.ctrl && name === 'a') {
      this.cursor = 0;
    } else if (name === 'end' || key.ctrl && name === 'e') {
      this.cursor = this.line.length;
    } else if (key.ctrl && name === 'u') {
      this.line = this.line.slice(this.cursor);
      this.cursor = 0;
    } else if (name === 'up' || name === 'down') {
      this.recall(name === 'up' ? -1 : 1);
    } else if (text && !key.ctrl && !key.meta && !/^[\p{Cc}\p{Cs}]/u.test(text)) {
      return this.insert(text);
    } else {
      return;
    }
    return 'edit';
  }

  display(prompt: string, columns: number): { text: string; cursor: number } {
    // Keep one column free so writing a full row never enters a terminal's wrap state.
    const width = Math.max(0, columns - 1);
    const label = truncateTerminalText(prompt, Math.max(0, width - 3), '');
    const labelWidth = terminalTextWidth(label);
    const available = width - labelWidth;
    const parts = graphemes.segment(this.line);
    let start = this.cursor;
    let before = '';
    let remaining = available;
    while (start > 0 && remaining > 1) {
      const part = parts.containing(start - 1);
      if (!part) break;
      const safe = sanitizeTerminalText(part.segment);
      const size = terminalTextWidth(safe);
      if (size > remaining - 1) break;
      before = safe + before;
      remaining -= size;
      start = part.index;
    }
    const left = start && remaining > 0 ? '…' : '';
    const cursor = labelWidth + terminalTextWidth(left + before);
    // Slice a bounded preview; the buffer itself keeps all of the user's unsent text.
    const after = truncateTerminalText(sanitizeTerminalText(this.line.slice(this.cursor, this.cursor + available * 8)), width - cursor, '');
    return { text: label + left + before + after, cursor };
  }

  private insert(text: string): 'edit' | undefined {
    if (this.line.length + text.length > LIMIT) return;
    this.line = this.line.slice(0, this.cursor) + text + this.line.slice(this.cursor);
    this.cursor += text.length;
    return 'edit';
  }

  private set(line: string): void {
    this.line = line;
    this.cursor = line.length;
  }

  private recall(delta: number): void {
    if (this.index === this.history.length) this.saved = this.line;
    this.index = Math.max(0, Math.min(this.history.length, this.index + delta));
    this.set(this.history[this.index] ?? this.saved);
  }
}
