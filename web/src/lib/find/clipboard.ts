// Copying text, with a fallback for browsers that refuse the clipboard API (a page over plain http on
// another device, a permission said no, an older phone browser). Returns whether the text was copied,
// so the caller can say "Copied" or that it could not copy. Tested in web/test/find-components.test.ts.

/** The old way: select the text in a hidden box and ask the browser to copy the selection. */
function copyBySelection(text: string, doc: Document): boolean {
  if (!doc.body || typeof doc.execCommand !== 'function') return false;
  const was = doc.activeElement as HTMLElement | null;
  const box = doc.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.setAttribute('aria-hidden', 'true');
  // On screen but invisible (some phones will not select off-screen text); 16 px so a phone does not zoom.
  box.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;';
  doc.body.appendChild(box);
  let ok = false;
  try {
    box.focus({ preventScroll: true });
    box.select();
    box.setSelectionRange(0, text.length);
    ok = doc.execCommand('copy');
  } catch {
    ok = false;
  }
  box.remove();
  was?.focus?.({ preventScroll: true });
  return ok;
}

export async function copyText(text: string, doc: Document = document, clip: Clipboard | undefined = globalThis.navigator?.clipboard): Promise<boolean> {
  if (clip && typeof clip.writeText === 'function') {
    try {
      await clip.writeText(text);
      return true;
    } catch {
      // Refused (no permission, not a secure page): try the old way below.
    }
  }
  return copyBySelection(text, doc);
}
