// "Don't ask again" for Codex (docs/plans/0.3.0/approvals-and-folder-check.md). For a command Codex
// 0.172 offers only "accept", a permanent rule for the person's rules file (an execpolicy amendment) and
// "cancel". Masthead offers first the narrower `acceptForSession`, which Codex takes although it does not
// list it (proven in test/codex-app.live.ts): that exact command, in this thread, until Codex restarts.
// The permanent rule is the second choice, never preselected.
import type { StandingOption } from '../../../shared/protocol.js';
import type { CommandExecutionApprovalDecision } from './protocol/v2/CommandExecutionApprovalDecision.js';
import type { CommandExecutionRequestApprovalParams } from './protocol/v2/CommandExecutionRequestApprovalParams.js';

export interface CommandStanding {
  options: StandingOption[];
  /** Option id -> the decision Codex is sent for it. */
  decisions: Record<string, CommandExecutionApprovalDecision>;
  /** The `thread` option is sent although Codex did not list it (watched for a refusal; see index.ts). */
  unlisted: boolean;
}

/** An argument list as one line, quoted where a word would otherwise be unclear. */
export function argvText(argv: readonly string[]): string {
  return argv.map((a) => (a !== '' && /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}

type Params = Pick<CommandExecutionRequestApprovalParams, 'command' | 'availableDecisions' | 'proposedExecpolicyAmendment'> & { kind?: string | null };

/**
 * The standing options for a command approval. None when Codex offers no standing decision at all (a
 * network approval, say), for anything but an ordinary command, or when the command is unknown.
 * `allowSession`: false once Codex has refused an unlisted acceptForSession (until it restarts).
 */
export function commandStanding(p: Params, allowSession = true): CommandStanding {
  const none: CommandStanding = { options: [], decisions: {}, unlisted: false };
  if (p.kind && p.kind !== 'command') return none;
  const command = typeof p.command === 'string' ? p.command : '';
  const listed = Array.isArray(p.availableDecisions) ? p.availableDecisions : null;
  const offersSession = listed?.includes('acceptForSession') ?? false;
  const amendment = listed?.find((d): d is Extract<CommandExecutionApprovalDecision, { acceptWithExecpolicyAmendment: unknown }> => !!d && typeof d === 'object' && 'acceptWithExecpolicyAmendment' in d);
  const argv = amendment?.acceptWithExecpolicyAmendment?.execpolicy_amendment ?? (listed ? undefined : p.proposedExecpolicyAmendment);
  const offersRule = Array.isArray(argv) && argv.length > 0 && argv.every((a) => typeof a === 'string');
  const out: CommandStanding = { options: [], decisions: {}, unlisted: false };
  if (command.trim() && (offersSession || (offersRule && allowSession))) {
    out.options.push({ id: 'thread', where: 'thread', covers: [{ kind: 'command', text: command }] });
    out.decisions.thread = 'acceptForSession';
    out.unlisted = !offersSession;
  }
  if (offersRule) {
    out.options.push({ id: 'rules', where: 'codexRules', covers: [{ kind: 'prefix', text: argvText(argv) }] });
    out.decisions.rules = amendment ?? { acceptWithExecpolicyAmendment: { execpolicy_amendment: argv } };
  }
  return out.options.length ? out : none;
}

/**
 * The standing option for a file change: later changes to the same files in this thread (what Codex's
 * acceptForSession covers). None when the files are unknown, or when the change may also write anywhere
 * in a folder (`grantRoot`), which could not be said as plainly.
 */
export function fileStanding(changes: unknown, grantRoot: unknown): StandingOption[] {
  if (grantRoot || !Array.isArray(changes) || !changes.length) return [];
  const paths = [...new Set(changes.map((c) => (c as { path?: unknown } | null)?.path))];
  if (!paths.every((x): x is string => typeof x === 'string' && x.length > 0)) return [];
  return [{ id: 'thread', where: 'thread', covers: paths.map((text) => ({ kind: 'file' as const, text })) }];
}
