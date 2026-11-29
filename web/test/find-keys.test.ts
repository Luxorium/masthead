// Which key press is which shortcut (web/src/lib/find/keys.ts): never while typing, never with
// modifiers, never inside widgets with keys of their own, and Esc only ever closes or leaves.
import { afterEach, describe, expect, it } from 'vitest';
import { isTyping, shortcutFor, type KeyPress } from '../src/lib/find/keys.ts';

const on = { singleKeys: true, messageEmpty: true };
let host: HTMLElement;
function el(html: string, selector?: string): HTMLElement {
  host = document.createElement('div');
  host.innerHTML = html;
  document.body.appendChild(host);
  return (selector ? host.querySelector(selector) : host.firstElementChild) as HTMLElement;
}
afterEach(() => host?.remove());
const press = (key: string, target: EventTarget | null, more: Partial<KeyPress> = {}): KeyPress => ({ key, target, ...more });

describe('keyboard shortcuts', () => {
  it('maps the single keys when focus is on the page or a button', () => {
    const btn = el('<button>x</button>');
    expect(shortcutFor(press('?', document.body, { shiftKey: true }), on)).toBe('help');
    expect(shortcutFor(press('/', btn), on)).toBe('search');
    expect(shortcutFor(press('j', btn), on)).toBe('next');
    expect(shortcutFor(press('k', btn), on)).toBe('prev');
    expect(shortcutFor(press('m', btn), on)).toBe('message');
    expect(shortcutFor(press('x', btn), on)).toBeNull();
  });

  it('never fires while typing in any field', () => {
    for (const html of ['<input type="text">', '<input type="search">', '<input type="checkbox">', '<textarea></textarea>', '<select><option>a</option></select>', '<div contenteditable="true">x</div>', '<div role="textbox" tabindex="0">x</div>']) {
      const t = el(html);
      expect(isTyping(t), html).toBe(true);
      for (const k of ['?', '/', 'j', 'k', 'm']) expect(shortcutFor(press(k, t), on), `${k} in ${html}`).toBeNull();
      host.remove();
    }
  });

  it('never fires with Ctrl, Alt or Cmd held, or on a held-down key', () => {
    const b = el('<button>x</button>');
    for (const mod of ['ctrlKey', 'altKey', 'metaKey'] as const) {
      for (const k of ['?', '/', 'j', 'k', 'm', 'Escape']) expect(shortcutFor(press(k, b, { [mod]: true }), on)).toBeNull();
    }
    expect(shortcutFor(press('j', b, { repeat: true }), on)).toBeNull();
    expect(shortcutFor(press('J', b, { shiftKey: true }), on)).toBeNull();
  });

  it('stays out of widgets with keys of their own, question cards included (their number keys)', () => {
    for (const role of ['menu', 'listbox', 'tree', 'alertdialog', 'dialog', 'radiogroup']) {
      const inner = el(`<div role="${role}"><button>x</button></div>`, 'button');
      for (const k of ['?', '/', 'j', 'k', 'm']) expect(shortcutFor(press(k, inner), on), `${k} in ${role}`).toBeNull();
      host.remove();
    }
    // Number keys are never a shortcut here.
    const b = el('<button>x</button>');
    for (const n of '123456789') expect(shortcutFor(press(n, b), on)).toBeNull();
  });

  it('ignores a key an input method is composing, or one already used', () => {
    const b = el('<button>x</button>');
    expect(shortcutFor(press('j', b, { isComposing: true }), on)).toBeNull();
    expect(shortcutFor(press('j', b, { keyCode: 229 }), on)).toBeNull();
    expect(shortcutFor(press('Escape', b, { defaultPrevented: true }), on)).toBeNull();
  });

  it('single keys can be turned off; ↑ and Esc still work', () => {
    const off = { singleKeys: false, messageEmpty: true };
    const b = el('<button>x</button>');
    for (const k of ['?', '/', 'j', 'k', 'm']) expect(shortcutFor(press(k, b), off)).toBeNull();
    expect(shortcutFor(press('Escape', b), off)).toBe('escape');
    const box = el('<textarea id="message"></textarea>');
    expect(shortcutFor(press('ArrowUp', box), off)).toBe('recall');
  });

  it('↑ recalls only in the empty message box', () => {
    const box = el('<textarea id="message"></textarea>');
    expect(shortcutFor(press('ArrowUp', box), on)).toBe('recall');
    expect(shortcutFor(press('ArrowUp', box), { ...on, messageEmpty: false })).toBeNull();
    expect(shortcutFor(press('ArrowUp', box, { shiftKey: true }), on)).toBeNull();
    expect(shortcutFor(press('ArrowUp', box, { altKey: true }), on)).toBeNull();
    const other = el('<textarea id="other"></textarea>');
    expect(shortcutFor(press('ArrowUp', other), on)).toBeNull();
    expect(shortcutFor(press('ArrowUp', document.body), on)).toBeNull();
  });

  it('works by the key position on a keyboard that does not type Latin letters', () => {
    const b = el('<button>x</button>');
    expect(shortcutFor(press('о', b, { code: 'KeyJ' }), on)).toBe('next');
    expect(shortcutFor(press('л', b, { code: 'KeyK' }), on)).toBe('prev');
    expect(shortcutFor(press('ь', b, { code: 'KeyM' }), on)).toBe('message');
    // A Latin layout where that position types another letter (j on a Dvorak C key) follows the letter.
    expect(shortcutFor(press('c', b, { code: 'KeyJ' }), on)).toBeNull();
  });
});
