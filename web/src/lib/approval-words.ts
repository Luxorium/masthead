// Words for the approval card's "don't ask again" lines (ApprovalActions.svelte) and the folder check.
import type { StandingCover } from '../../../shared/protocol.ts';
import { T } from './text.ts';

/**
 * Program-supplied text with hidden and direction-changing characters shown as visible marks such as
 * ⟨U+202E⟩, so a command or path reads as what it is. Line breaks and tabs stay.
 * (To be joined with the shared function of the same name in visible.ts when it lands.)
 */
export function showHidden(s: string): string {
  return s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => (c === '\n' || c === '\t' ? c : `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`));
}

/** The words before what a rule covers, and the program's own text for it (empty for `edits`). */
export function coverWords(c: StandingCover): { lead: string; text: string } {
  const text = c.kind === 'tool' ? c.text.replace(/^mcp__/, '').replace(/__/g, ' · ') : c.text;
  return { lead: T.standing[c.kind], text: c.kind === 'edits' ? '' : showHidden(text) };
}
