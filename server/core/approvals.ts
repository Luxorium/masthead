// The person's answer to an approval card (docs/plans/0.3.0/approvals-and-folder-check.md): who may give
// which answer, the note sent with a deny, and the words the agent gets for it.
import { MAX_DENY_NOTE, type ClientMsg, type PermissionRequest } from '../../shared/protocol.js';
import type { PermissionAnswer } from '../backends/types.js';
import type { Role } from '../remote/registry.js';

/** What the agent is told for a deny without a note (as before 0.3.0). */
export const DECLINED = 'The person declined this.';

/** The note as kept: trimmed and at most MAX_DENY_NOTE characters; '' for none. */
export function readNote(raw: unknown): string {
  return typeof raw === 'string' ? [...raw.trim()].slice(0, MAX_DENY_NOTE).join('').trim() : '';
}

/** The deny's message to the model, for a program that passes it on (Claude Code). */
export function declineMessage(note: string): string {
  return note ? `${DECLINED} Instead, they said: ${note}` : DECLINED;
}

/** The note as the person's message, for a program whose decline carries no reason (Codex). */
export function noteMessage(note: string): string {
  return `[The person declined your last request and said what to do instead:]\n\n${note}`;
}

/** In the asking agent's chat, for the person. */
export function noteNotice(note: string): string {
  return `You declined and said: “${note}”`;
}

export const REFUSED_STANDING = 'This device may allow once or deny, but not choose “don’t ask again”.';
export const REFUSED_CHOICE = 'That “don’t ask again” choice is not offered for this request.';

/**
 * The answer a page's `permission` message gives, or why it is refused. `role` is the remote device's
 * (undefined: this computer's own browser). A device that may only approve allows once or denies,
 * with or without a note (as it may type its own answer to a question); a standing rule needs a device
 * allowed to do everything. A bare 'always' (a 0.2.x page) gets the first temporary rule, if any.
 */
export function answerFor(request: PermissionRequest, msg: Extract<ClientMsg, { t: 'permission' }>, role: Role | undefined): PermissionAnswer | { refused: string } {
  if (msg.decision !== 'allow' && msg.decision !== 'deny' && msg.decision !== 'always') {
    return { refused: 'Choose Allow or Deny to answer this request.' };
  }
  if (msg.decision === 'deny') {
    if (request.kind === 'question') return { decision: 'deny', message: DECLINED };
    const note = readNote(msg.message);
    return { decision: 'deny', message: declineMessage(note), ...(note ? { note } : {}) };
  }
  if (request.kind === 'question') {
    if (msg.answers !== undefined && (!msg.answers || typeof msg.answers !== 'object' || Array.isArray(msg.answers))) {
      return { refused: 'The question answers must be given by question.' };
    }
    const answers = Object.fromEntries(Object.entries(msg.answers ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    return { decision: 'allow', answers };
  }
  if (msg.decision !== 'always' || !request.canAlways) return { decision: 'allow' };
  if (role && role !== 'full') return { refused: REFUSED_STANDING };
  const options = request.standing ?? [];
  if (!options.length) return { decision: 'always' };
  if (msg.standing === undefined) {
    const temporary = options.find((o) => o.where !== 'codexRules');
    return temporary ? { decision: 'always', standing: temporary.id } : { decision: 'allow' };
  }
  return options.some((o) => o.id === msg.standing) ? { decision: 'always', standing: String(msg.standing) } : { refused: REFUSED_CHOICE };
}
