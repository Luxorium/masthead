/**
 * Team rules for the agent program's own commands typed in the message box (`/name` for Claude Code,
 * `$name` for a Codex skill). Every start, message and effort change goes through Masthead's team, so a
 * message that starts with a command changing the model, effort or speed, permissions, sign-in, the
 * session itself, starting agents, scheduling, or that needs the program's own screen or changes this
 * computer's setup is not sent: the person gets one line saying why. The person's own skills and
 * commands pass, and so do the few built-in ones in ALLOW, each tried under the Agent SDK.
 *
 * The program's list (Backend.commands) says which names are built in; when it is not known yet, the
 * built-in names below (Claude Code 2.1.332, Codex 0.172) still refuse what must not pass.
 */
import type { AgentCommand } from '../../shared/composer.js';
import type { BackendCommand } from '../backends/types.js';

type Why = 'model' | 'permissions' | 'account' | 'session' | 'agents' | 'schedule' | 'screen' | 'machine' | 'compact' | 'unvetted';

const REASONS: Record<Why, string> = {
  model: 'Masthead sets each agent’s model, effort and speed. Change them in Settings.',
  permissions: 'Masthead decides what agents may do. Change it in Settings.',
  account: 'Sign-in, plans and billing stay in the agent program itself.',
  session: 'Masthead looks after each agent’s session itself.',
  agents: 'Only Masthead starts agents, through its team.',
  schedule: 'Masthead does not let agents schedule work for later.',
  screen: 'It needs the agent program’s own screen.',
  machine: 'It changes this computer’s setup. Run it in the agent program itself.',
  compact: 'To tidy the team, send /compact on its own to the main assistant.',
  unvetted: 'Masthead passes on your own commands and skills, and only a few of the program’s own.',
};

/**
 * Built-in commands Masthead passes on, by backend. Claude Code (2.1.332, Haiku): /init writes its
 * instructions file through the usual approvals; /code-review (alias /review) reviews the changes as a
 * normal turn; /context and /usage (aliases /cost, /stats) only report, at no cost.
 */
export const ALLOW: Record<string, readonly string[]> = {
  'claude-code': ['init', 'code-review', 'review', 'context', 'usage', 'cost', 'stats'],
};

/** Words after /code-review that are refused: `ultra` starts a paid cloud review; Masthead has no `max`. */
const REVIEW_ARGS = /(^|\s)(ultra|max)(\s|$)/i;

export const COMMAND_LIST_UNAVAILABLE = 'Masthead could not check this command or skill. Try again when the command list is available.';

/** Built-in names that must never pass, with why; used whether or not the program's list is known. */
export const REFUSE: Record<string, Readonly<Record<string, Why>>> = {
  'claude-code': {
    model: 'model', effort: 'model', fast: 'model', advisor: 'model',
    permissions: 'permissions', 'allowed-tools': 'permissions', 'auto-mode-setup': 'permissions', 'fewer-permission-prompts': 'permissions',
    sandbox: 'permissions', 'add-dir': 'permissions', 'update-config': 'permissions', config: 'permissions', settings: 'permissions', hooks: 'permissions', plan: 'permissions',
    login: 'account', logout: 'account', 'usage-credits': 'account', 'extra-usage': 'account', upgrade: 'account', 'privacy-settings': 'account',
    design: 'account', 'design-consent': 'account', 'design-revoke': 'account', 'design-sync': 'account', ultrareview: 'account', passes: 'account',
    feedback: 'account', bug: 'account', 'install-slack-app': 'account',
    clear: 'session', reset: 'session', new: 'session', resume: 'session', continue: 'session', branch: 'session', fork: 'session', rewind: 'session',
    checkpoint: 'session', rename: 'session', name: 'session', color: 'session', autocompact: 'session', export: 'session', exit: 'session',
    quit: 'session', goal: 'session', focus: 'session', 'output-style': 'session', debug: 'session', 'reload-plugins': 'session', 'reload-skills': 'session',
    btw: 'session', recap: 'session', compact: 'compact',
    agents: 'agents', 'list-agents': 'agents', peers: 'agents', batch: 'agents', 'deep-research': 'agents', 'workflow-authoring': 'agents',
    '__remote-workflow': 'agents', 'workflow-launch-exec': 'agents', tasks: 'agents', bashes: 'agents', 'send-to-project': 'agents', teleport: 'agents',
    'remote-control': 'agents', rc: 'agents', 'remote-env': 'agents',
    loop: 'schedule', proactive: 'schedule', schedule: 'schedule', routines: 'schedule',
    theme: 'screen', vim: 'screen', statusline: 'screen', keybindings: 'screen', help: 'screen', status: 'screen', memory: 'screen', skills: 'screen',
    'release-notes': 'screen', stickers: 'screen', mobile: 'screen', 'skill-doctor': 'screen', insights: 'screen',
    doctor: 'machine', checkup: 'machine', ide: 'machine', heapdump: 'machine', import: 'machine', 'terminal-setup': 'machine', mcp: 'machine',
    plugin: 'machine', plugins: 'machine', 'install-github-app': 'machine', 'plugin-authoring': 'machine', 'run-skill-generator': 'machine',
    dataviz: 'unvetted', verify: 'unvetted', simplify: 'unvetted', 'claude-api': 'unvetted', run: 'unvetted', 'security-review': 'unvetted',
    'team-onboarding': 'unvetted', 'claude-approvals': 'unvetted',
  },
  codex: {
    'create-statusline': 'screen', 'skill-installer': 'machine', 'skill-creator': 'machine', imagegen: 'unvetted', 'openai-docs': 'unvetted', 'review-agent': 'agents',
  },
};

/** How a backend's messages run commands. Backends not named here run none (their text is only text). */
export function prefixOf(backendId: string): '/' | '$' | null {
  if (backendId === 'codex') return '$';
  if (backendId === 'claude-code' || backendId === 'fake') return '/';
  return null;
}

const NAME = String.raw`([A-Za-z0-9_][\w:.\-]*)(?=\s|$)`;

/** The `/name` a message starts with, or null (a path such as /home/me/x is not one). */
export function leadingSlashName(text: string): string | null {
  return new RegExp(`^/${NAME}`).exec(text.trimStart())?.[1] ?? null;
}

/**
 * Whether a message starts with a command the agent's program runs (`list`: its list for the folder,
 * or null when not known yet; then only the built-in names Masthead passes count). Claude Code runs a
 * command only when it is the very first thing in the message, so Masthead adds nothing in front of
 * such a message (a note it would have added waits for the next one). Any other text that starts
 * with `/`, such as `/tmp looks full`, is ordinary text and is treated as such (Claude Code 2.1.332
 * passes it to the model as it is).
 */
export function startsWithCommand(backendId: string, text: string, list: readonly BackendCommand[] | null): boolean {
  if (prefixOf(backendId) !== '/') return false;
  const name = leadingSlashName(text);
  if (!name) return false;
  return list ? !!resolveCommand(name, list) : (ALLOW[backendId] ?? []).includes(name.toLowerCase());
}

/** The row a typed name runs: a built-in row of that name wins, then any row of that name, then an alias (sdk.d.ts, SlashCommand.builtin). */
export function resolveCommand(name: string, list: readonly BackendCommand[]): BackendCommand | undefined {
  const n = name.toLowerCase();
  return (
    list.find((c) => c.builtin && c.name.toLowerCase() === n) ??
    list.find((c) => c.name.toLowerCase() === n) ??
    list.find((c) => c.aliases?.some((a) => a.toLowerCase() === n))
  );
}

function allowedBuiltin(backendId: string, row: BackendCommand): boolean {
  const allow = ALLOW[backendId] ?? [];
  return allow.includes(row.name.toLowerCase());
}

function refusal(prefix: string, name: string, why: Why): string {
  return `${prefix}${name} isn’t available in Masthead. ${REASONS[why]}`;
}

function knownRefusal(backendId: string, name: string): Why | undefined {
  const rules = REFUSE[backendId];
  return rules && Object.hasOwn(rules, name) ? rules[name] : undefined;
}

/** Why one named command may not be sent, or null. */
function verdict(backendId: string, prefix: '/' | '$', name: string, rest: string, list: readonly BackendCommand[] | null, unavailable: boolean): string | null {
  const n = name.toLowerCase();
  const fixed = knownRefusal(backendId, n);
  const row = list ? resolveCommand(name, list) : undefined;
  if (row && !row.builtin) return null; // the person's own: it runs instead of any built-in of this name
  if (row ? allowedBuiltin(backendId, row) : (ALLOW[backendId] ?? []).includes(n)) {
    const base = (row?.name ?? n).toLowerCase();
    if ((base === 'code-review' || base === 'review') && REVIEW_ARGS.test(rest)) return `${prefix}${name} ultra and max aren’t available in Masthead. Leave the level out, or use low, medium, high or xhigh.`;
    return null;
  }
  // /compact is Masthead's own word for tidying the team, whichever program runs the agent.
  if (row) return refusal(prefix, name, row.name.toLowerCase() === 'compact' ? 'compact' : (knownRefusal(backendId, row.name.toLowerCase()) ?? fixed ?? 'unvetted'));
  if (fixed) return refusal(prefix, name, fixed);
  return unavailable ? COMMAND_LIST_UNAVAILABLE : null;
}

/**
 * Why a message may not be sent to an agent on `backendId`, or null when it may. `list` is the
 * program's command list for the agent's folder, or null when it is not known.
 */
export function commandRefusal(backendId: string, text: string, list: readonly BackendCommand[] | null, unavailable = false): string | null {
  const prefix = prefixOf(backendId);
  if (!prefix) return null;
  const t = text.trimStart();
  if (prefix === '/') {
    const m = new RegExp(`^/${NAME}`).exec(t);
    return m ? verdict(backendId, '/', m[1]!, t.slice(m[0].length), list, unavailable) : null;
  }
  // Codex runs a skill named anywhere in the text as $name.
  for (const m of t.matchAll(new RegExp(String.raw`(?:^|(?<=\s))\$${NAME}`, 'g'))) {
    const why = verdict(backendId, '$', m[1]!, '', list, unavailable);
    if (why) return why;
  }
  return null;
}

/** The commands the menu offers for an agent on `backendId`: those commandRefusal lets through, the person's own first. */
export function menuCommands(backendId: string, list: readonly BackendCommand[]): AgentCommand[] {
  const prefix = prefixOf(backendId);
  if (!prefix) return [];
  const own: AgentCommand[] = [];
  const builtIn: AgentCommand[] = [];
  const seen = new Set<string>();
  for (const c of list) {
    const key = c.name.toLowerCase();
    if (seen.has(key) || c.name.startsWith('__')) continue;
    seen.add(key);
    // What a typed name runs decides, so a person's command hidden by a refused built-in of the same name is left out.
    const runs = resolveCommand(c.name, list) ?? c;
    if (runs.builtin ? !allowedBuiltin(backendId, runs) : false) continue;
    const item: AgentCommand = { name: runs.name, insert: `${prefix}${runs.name}`, description: oneLine(runs.description), ...(runs.hint ? { hint: oneLine(runs.hint) } : {}) };
    (runs.builtin ? builtIn : own).push(item);
  }
  const byName = (a: AgentCommand, b: AgentCommand) => a.name.localeCompare(b.name);
  return [...own.sort(byName), ...builtIn.sort(byName)];
}

function oneLine(s: string): string {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}
