// Which keyboard shortcut a key press is, as a pure function (tested in web/test/find-keys.test.ts).
// Rules: nothing fires while the person types in a field (except ↑ in an empty message box), nothing
// fires with Ctrl, Alt or Cmd held (those belong to the browser and screen readers), nothing fires inside
// a widget with keys of its own (menus, lists, the team tree, question cards with their number keys), and
// no key stops, deletes or approves anything. Esc only closes or leaves things.

export type Shortcut = 'help' | 'search' | 'next' | 'prev' | 'message' | 'recall' | 'escape';

/** The parts of a KeyboardEvent this looks at (so tests can pass plain objects). */
export interface KeyPress {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
  target: EventTarget | null;
}

export interface KeyContext {
  /** The single-key shortcuts (? / j k m) are on; the person may turn them off. */
  singleKeys: boolean;
  /** The message box is empty (for ↑). */
  messageEmpty: boolean;
}

/** Widgets with keys of their own: shortcuts stay out of them. */
const OWN_KEYS = '[role="menu"],[role="menubar"],[role="listbox"],[role="tree"],[role="grid"],[role="tablist"],[role="radiogroup"],[role="slider"],[role="alertdialog"],[role="dialog"],dialog';

/** Whether the press lands where the person is typing: a field, a list box, editable text. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as (HTMLElement & { isContentEditable?: boolean }) | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
  return !!el.closest?.('[contenteditable=""],[contenteditable="true"],[role="textbox"],[role="searchbox"],[role="combobox"],[role="spinbutton"]');
}

function inOwnKeys(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!(el && typeof el.closest === 'function' && el.closest(OWN_KEYS));
}

/** Letter shortcuts by the key's place too, so they work on keyboards that do not type Latin letters. */
const LETTERS: Record<string, Shortcut> = { j: 'next', k: 'prev', m: 'message' };
const CODES: Record<string, Shortcut> = { KeyJ: 'next', KeyK: 'prev', KeyM: 'message' };

export function shortcutFor(e: KeyPress, ctx: KeyContext): Shortcut | null {
  // An input method composing a character, or a press another handler already used.
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return null;
  const mods = !!(e.ctrlKey || e.altKey || e.metaKey);
  if (e.key === 'Escape') return mods ? null : 'escape';
  if (e.key === 'ArrowUp' && !mods && !e.shiftKey) {
    const el = e.target as HTMLElement | null;
    return el?.id === 'message' && ctx.messageEmpty ? 'recall' : null;
  }
  if (mods || e.repeat || !ctx.singleKeys) return null;
  if (isTyping(e.target) || inOwnKeys(e.target)) return null;
  // Punctuation may need Shift on some keyboards ("?" always does, "/" on many): Shift is allowed there.
  if (e.key === '?') return 'help';
  if (e.key === '/') return 'search';
  if (e.shiftKey) return null;
  if (LETTERS[e.key]) return LETTERS[e.key]!;
  // A non-Latin keyboard: the letter typed is another script's, the key is still J, K or M.
  if (e.key.length === 1 && /\p{L}/u.test(e.key) && !/[a-z]/i.test(e.key) && e.code && CODES[e.code]) return CODES[e.code]!;
  return null;
}
