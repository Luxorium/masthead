// Words for the approval card's "don't ask again" lines (ApprovalActions.svelte) and the folder check.
import type { StandingCover } from '../../../shared/protocol.ts';
import { T } from './text.ts';

import { showHidden } from './visible.ts';

/** The words before what a rule covers, and the program's own text for it (empty for `edits`). */
export function coverWords(c: StandingCover): { lead: string; text: string } {
  const text = c.kind === 'tool' ? c.text.replace(/^mcp__/, '').replace(/__/g, ' · ') : c.text;
  return { lead: T.standing[c.kind], text: c.kind === 'edits' ? '' : showHidden(text) };
}
