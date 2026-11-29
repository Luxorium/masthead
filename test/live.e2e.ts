// A live end-to-end run against the real Claude Code on this machine. It spends real usage, so it is
// not part of `npm test`; run it with `npm run test:live`. Every tier uses Haiku to keep it cheap.
// It works in a fresh folder under the system temp directory and leaves that folder behind. It builds an
// App with no remote access at all, so it never runs tailscale.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentInfo, Item, PermissionRequest, ServerMsg } from '../shared/protocol.ts';
import { App, type Client } from '../server/app/app.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { findClaude } from '../server/backends/claude/env.ts';
import { Store } from '../server/storage/store.ts';
import { finishWorkFolder } from './workdir.ts';

const dir = mkdtempSync(join(tmpdir(), 'masthead-live-'));
const settings = defaultSettings();
/** Changes a tier in the profiles (the source of truth since 0.2.0) and in the old `tiers` view. */
function setTier(id: 'lead' | 'opus' | 'sonnet' | 'haiku', patch: { model?: string; max?: number }): void {
  for (const p of settings.profiles) for (const t of p.tiers) if (t.id === id) Object.assign(t, patch);
  Object.assign(settings.tiers[id], patch);
}
for (const t of ['lead', 'opus', 'sonnet', 'haiku'] as const) setTier(t, { model: 'claude-haiku-5-5' });
setTier('opus', { max: 2 });
setTier('sonnet', { max: 1 });
settings.defaultCwd = dir;
settings.permissionMode = 'default';

const app = new App({ store: new Store(join(dir, 'conversations')), claude: findClaude(), settings, settingsFile: join(dir, 'settings.json') });
const agents = new Map<string, AgentInfo>();
const items = new Map<string, Item[]>();
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
let convId = '';
/** Question cards the lead opened with ask_person (step 10). */
const asked: PermissionRequest[] = [];
/** A step that answers approval cards itself returns true for those it answered (else: allowed). */
let onPermission: ((r: PermissionRequest) => boolean) | null = null;
/** Every effort level each agent was seen at, since an agent goes back to low when it finishes. */
const effortsSeen = new Map<string, Set<string>>();
const waiters: Array<() => void> = [];
const client: Client = {
  send(sent: ServerMsg) {
    // Copy the message as the network would, so later changes on the server cannot alter what was received.
    const m = structuredClone(sent);
    if (m.t === 'created') convId = m.convId;
    else if (m.t === 'agent') {
      const before = agents.get(m.agent.id);
      agents.set(m.agent.id, m.agent);
      const seen = effortsSeen.get(m.agent.name) ?? new Set<string>();
      seen.add(m.agent.effort);
      effortsSeen.set(m.agent.name, seen);
      if (!before || before.status !== m.agent.status || before.effort !== m.agent.effort) {
        log(`[${m.agent.name}] ${m.agent.tier} ${m.agent.status} effort=${m.agent.effort}${m.agent.error ? ' error=' + m.agent.error : ''}`);
      }
    } else if (m.t === 'item') {
      const list = items.get(m.agentId) ?? [];
      const i = list.findIndex((x) => x.id === m.item.id);
      if (i >= 0) list[i] = m.item;
      else list.push(m.item);
      items.set(m.agentId, list);
      const name = agents.get(m.agentId)?.name ?? '?';
      const it = m.item;
      if (it.kind === 'text') log(`[${name}] says: ${it.text.replace(/\s+/g, ' ').slice(0, 200)}`);
      else if (it.kind === 'tool' && !it.done) log(`[${name}] tool ${it.name.replace('mcp__masthead__', 'mh:')} ${JSON.stringify(it.input).slice(0, 160)}`);
      else if (it.kind === 'tool' && it.done && it.name.startsWith('mcp__masthead__')) log(`[${name}]   -> ${(it.result ?? '').replace(/\s+/g, ' ').slice(0, 160)}`);
      else if (it.kind === 'inbound') log(`[${name}] <${it.via} from ${it.from}> ${it.text.replace(/\s+/g, ' ').slice(0, 140)}`);
      else if (it.kind === 'notice') log(`[${name}] notice(${it.level}): ${it.text.slice(0, 200)}`);
    } else if (m.t === 'permission_request' && m.request.toolName === 'ask_person') {
      // The lead's question card: step 10 answers it once the lead has ended its turn.
      log(`QUESTION ${m.request.agentName}: ${JSON.stringify(m.request.questions)}`);
      asked.push(m.request);
    } else if (m.t === 'permission_request' && onPermission?.(m.request)) {
      log(`PERMISSION ${m.request.agentName} ${m.request.toolName} ${JSON.stringify(m.request.input).slice(0, 120)} -> answered by the step`);
    } else if (m.t === 'permission_request') {
      log(`PERMISSION ${m.request.agentName} ${m.request.toolName} -> allow`);
      app.handle(client, { t: 'permission', requestId: m.request.id, decision: 'allow' });
    } else if (m.t === 'error') log('ERROR', m.message);
    for (const w of waiters.splice(0)) w();
  },
};
app.connect(client);

const all = () => [...agents.values()];
const byName = (name: string) => all().find((a) => a.name === name);
const byTitle = (title: string) => all().find((a) => a.title.toLowerCase() === title);
const lead = () => all().find((a) => a.tier === 'lead');

async function until(what: string, cond: () => boolean, ms = 240_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await Promise.race([new Promise<void>((r) => waiters.push(r)), new Promise((r) => setTimeout(r, 1000))]);
  }
}
const isLive = (a: AgentInfo) => a.status === 'queued' || a.status === 'running' || a.status === 'waiting';
const settled = () => lead()?.status === 'idle' && all().every((a) => a.tier === 'lead' || !isLive(a));
const leadText = () =>
  (items.get(lead()!.id) ?? [])
    .filter((i) => i.kind === 'text')
    .map((i) => (i as { text: string }).text)
    .join('\n');
const check = (name: string, ok: boolean) => {
  log(ok ? `PASS ${name}` : `FAIL ${name}`);
  if (!ok) process.exitCode = 1;
};

// A project skill for step 11, there before any agent starts (Claude Code loads skills when a session starts).
mkdirSync(join(dir, '.claude', 'skills', 'greet'), { recursive: true });
writeFileSync(join(dir, '.claude', 'skills', 'greet', 'SKILL.md'), '---\nname: greet\ndescription: Says the test phrase\n---\nWhen this skill is used, reply with exactly: SKILL-RAN-5150\n');

try {
  log('--- 1. chain: lead -> second tier -> third tier, reports travel back up');
  app.handle(client, {
    t: 'send',
    convId: null,
    cwd: dir,
    text: 'This is a wiring test; follow it literally. Use spawn_agent to start one agent with the title "middle" and exactly this task: "Wiring test. Use spawn_agent to start an agent with the title leaf and the task: Reply with only the word PINEAPPLE. When its report arrives, reply with the word you received followed by -OK." Then end your turn. When that agent\'s report arrives, tell me exactly what it said.',
  });
  await until('conversation', () => convId !== '');
  await until('chain settles', () => agents.size >= 3 && settled());
  log('agents:', all().map((a) => `${a.name}:${a.tier}:${a.status}`).join(' '));
  check('three tiers were used', ['lead', 'opus', 'sonnet'].every((t) => all().some((a) => a.tier === t)));
  check('sub-agents finished as done', all().filter((a) => a.tier !== 'lead').every((a) => a.status === 'done'));
  check('the leaf answer reached the person', /PINEAPPLE-OK/i.test(leadText()));
  check('agents are named in order from the phonetic alphabet', lead()?.name === 'alpha' && byTitle('middle')?.name === 'bravo' && byTitle('leaf')?.name === 'charlie');

  log('--- 2. messaging a finished agent resumes it; an effort request goes to its parent');
  const before = leadText().length;
  app.handle(client, {
    t: 'send',
    convId,
    text: 'Second wiring test; follow it literally. Use send_message to tell "bravo": "Call set_effort with level medium and reason wiring-test, then end your turn. When you hear the outcome, reply with EFFORT-RECEIVED and your new level." If you receive an effort request from "bravo", approve it with set_agent_effort. When the report from "bravo" arrives, tell me what effort level "bravo" ended at.',
  });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('second round settles', settled);
  const mid = byName('bravo');
  check('mid was resumed and finished again', mid?.status === 'done' && (mid?.usage.turns ?? 0) >= 2);
  // With automatic effort, a finished agent goes back to low, so look for the raise while it ran.
  check('mid effort was raised by its parent', effortsSeen.get('bravo')?.has('medium') === true);
  check('the lead reported back', leadText().length > before);

  log('--- 3. limits: with one slot, two agents run one after the other; stopping works');
  setTier('opus', { max: 1 });
  app.handle(client, { t: 'settings', settings });
  app.handle(client, {
    t: 'send',
    convId,
    text: 'Third wiring test; follow it literally. In one step, use spawn_agent twice: first an agent titled "first" with the task "Run the shell command: sleep 20. Then reply DONE-1." and then an agent titled "second" with the task "Reply DONE-2." Then end your turn and wait for both reports. Finally tell me both results.',
  });
  await until('second exists', () => byTitle('second') !== undefined, 60_000);
  await until('first running', () => byTitle('first')?.status === 'running', 30_000);
  check('the second agent waits in the queue', byTitle('second')?.status === 'queued');
  log('stopping the first from the app');
  app.handle(client, { t: 'stop_agent', convId, agentId: byTitle('first')!.id });
  await until('third round settles', settled);
  check('the first was stopped', byTitle('first')?.status === 'stopped');
  check('the second ran after the slot freed', byTitle('second')?.status === 'done');
  log('--- 4. an agent with a background command still running is not finished');
  app.handle(client, {
    t: 'send',
    convId,
    text: 'Fourth wiring test; follow it literally. Use spawn_agent once: title "backgrounder", task "Wiring test. Run the shell command sleep 12 with the Bash tool using run_in_background true. Then end your turn at once without waiting. When you are notified that the command finished, reply with exactly BG-FINISHED." Then end your turn. When its report arrives, tell me exactly what it said.',
  });
  await until('backgrounder exists', () => byTitle('backgrounder') !== undefined, 60_000);
  await until('backgrounder waits on its command', () => byTitle('backgrounder')?.status === 'waiting' || !isLive(byTitle('backgrounder')!), 60_000);
  check('it is waiting, not finished, while the command runs', byTitle('backgrounder')?.status === 'waiting');
  await until('fourth round settles', settled);
  const bgReports = (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'inbound' && i.via === 'report' && i.from === byTitle('backgrounder')!.name);
  check('it reported once, after the command finished', bgReports.length === 1 && /BG-FINISHED/.test((bgReports[0] as { text: string }).text));

  log('--- 5. a question with wait: true keeps the asker alive until it is answered');
  app.handle(client, {
    t: 'send',
    convId,
    text: 'Fifth wiring test; follow it literally. Use spawn_agent once: title "asker", task "Wiring test. Use send_message to your parent with wait true and the message: Which colour? Then end your turn. When the answer arrives, reply with exactly COLOUR= followed by the answer." Then end your turn. When a message from that agent asks which colour, answer it with send_message saying only: teal. When its report arrives, tell me exactly what it said.',
  });
  await until('asker exists', () => byTitle('asker') !== undefined, 60_000);
  let sawWaiting = false;
  await until('fifth round settles', () => {
    if (byTitle('asker')?.waitingFor === 'alpha') sawWaiting = true;
    return settled();
  });
  const askReports = (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'inbound' && i.via === 'report' && i.from === byTitle('asker')!.name);
  check('the asker was shown as waiting for the lead', sawWaiting);
  check('its question was not taken as a report', askReports.length === 1 && /COLOUR=\s*teal/i.test((askReports[0] as { text: string }).text));
  log('--- 6. settings change, then a resume whose session file is gone: one fresh session, message answered');
  const convFile = join(dir, 'conversations', convId, 'conversation.json');
  let leadSession: string | null = null;
  await until('lead session saved', () => {
    try {
      leadSession = (JSON.parse(readFileSync(convFile, 'utf8')) as { agents: Array<{ info: AgentInfo; sessionId: string | null }> }).agents.find((a) => a.info.tier === 'lead')?.sessionId ?? null;
    } catch {
      leadSession = null;
    }
    return leadSession !== null;
  }, 30_000);
  const sessionFile = join(homedir(), '.claude', 'projects', realpathSync(dir).replace(/[^a-zA-Z0-9]/g, '-'), `${leadSession}.jsonl`);
  check('the lead session file is where Claude Code keeps it', existsSync(sessionFile));
  // Switching automatic effort off makes the lead's process restart (same session) before its next turn.
  settings.autoEffort = false;
  app.handle(client, { t: 'settings', settings });
  unlinkSync(sessionFile);
  const freshNotices = () => (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'notice' && /starts fresh/.test(i.text)).length;
  app.handle(client, { t: 'send', convId, text: 'Sixth wiring test. Reply with exactly FRESH-OK.' });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('sixth round settles', settled);
  check('the lost session was noticed once', freshNotices() === 1);
  check('the message was answered by the fresh session', /FRESH-OK/.test(leadText()));

  log('--- 7. switching automatic effort back restarts the process on the same session');
  settings.autoEffort = true;
  app.handle(client, { t: 'settings', settings });
  app.handle(client, { t: 'send', convId, text: 'Seventh wiring test. Reply with exactly SAME- followed by the word you replied with to my previous message.' });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('seventh round settles', settled);
  check('the restarted process kept the session', /SAME-\s*FRESH-OK/.test(leadText()));
  check('no second fresh start', freshNotices() === 1);

  log('--- 8. /compact: the lead keeps some finished helpers, the rest are archived, everyone kept compacts');
  const leadNotice = (re: RegExp) => (items.get(lead()!.id) ?? []).find((i) => i.kind === 'notice' && re.test(i.text));
  app.handle(client, { t: 'send', convId, text: '/compact' });
  await until('compaction finished', () => !!leadNotice(/^Archived \d+ finished helper/) || !!leadNotice(/compacted the memory/i), 300_000);
  await until('eighth round settles', settled);
  log('notice:', (leadNotice(/^Archived \d+ finished helper/) as { text: string } | undefined)?.text);
  const archivedNow = all().filter((a) => (a as { archived?: number }).archived);
  check('finished helpers were archived', archivedNow.length >= 1);
  check('the lead was never archived', !(lead() as { archived?: number }).archived);
  check('the summary notice appeared', !!leadNotice(/^Archived \d+ finished helper/));
  const summary = (leadNotice(/^Archived \d+ finished helper/) as { text: string } | undefined)?.text ?? '';
  check('the lead\'s memory was compacted too', /compacted the memory of [1-9]\d* that stay/.test(summary) && !/Not compacted: alpha/.test(summary));
  const gone = archivedNow[0]?.name ?? 'bravo';
  app.handle(client, {
    t: 'send',
    convId,
    text: `Ninth wiring test; follow it literally. First use send_message to tell "${gone}": hello. Then use read_archive with no name. Then tell me in one line whether send_message worked and the first name read_archive listed.`,
  });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('ninth round settles', settled);
  const leadTools = (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'tool') as Array<{ name: string; result?: string }>;
  const sendTry = leadTools.filter((t) => t.name.endsWith('send_message')).at(-1);
  const readTry = leadTools.filter((t) => t.name.endsWith('read_archive')).at(-1);
  check('send_message to an archived helper is refused', !!sendTry && /^Error/.test(sendTry.result ?? ''));
  check('read_archive lists the archived helper', !!readTry && (readTry.result ?? '').includes(gone));

  log('--- 10. the lead asks with a question card (ask_person) and gets the answer as the person\'s message');
  // Only this step's card counts: a lead that lost its context earlier (step 6) may have asked one of its own.
  asked.length = 0;
  app.handle(client, {
    t: 'send',
    convId,
    text: 'Tenth wiring test; follow it literally. Use the ask_person tool to ask me one question, "Which fruit?", with the two options Apple and Banana. Then end your turn. When my answer arrives, reply with exactly FRUIT= followed by the fruit I chose.',
  });
  await until('a question card', () => asked.length > 0, 120_000);
  await until('the lead ends its turn while the card is open', () => lead()?.status === 'idle', 120_000);
  const card = asked.at(-1)!;
  const q = card.questions?.[0];
  check('the card has the question and both options', !!q && /fruit/i.test(q.question) && q.options.length === 2);
  check('the lead is idle, not working, while the person thinks', lead()?.status === 'idle' && !app.workingCount());
  const pick = q?.options.find((o) => /banana/i.test(o.label))?.label ?? q?.options[1]?.label ?? 'Banana';
  app.handle(client, { t: 'permission', requestId: card.id, decision: 'allow', answers: { [q?.question ?? '']: pick } });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('tenth round settles', settled);
  const answerItem = (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'user').at(-1) as { answers?: Array<{ answer: string }> } | undefined;
  check('the answer is stored as the person\'s message with the choice', answerItem?.answers?.[0]?.answer === pick);
  check('the lead received the choice', new RegExp(`FRUIT=\\s*${pick}`, 'i').test(leadText()));
  check('Claude Code\'s own question tool was not used', !(items.get(lead()!.id) ?? []).some((i) => i.kind === 'tool' && i.name === 'AskUserQuestion'));

<<<<<<< HEAD
  log('--- 11. "don\'t ask again": offered in plain words, for this session only, and honoured; another command still asks');
  const bash = (r: PermissionRequest) => (r.toolName === 'Bash' ? String((r.input as { command?: unknown }).command ?? '') : '');
  const standingAsks: PermissionRequest[] = [];
  const otherAsks: PermissionRequest[] = [];
  onPermission = (r) => {
    const cmd = bash(r);
    if (/standing-a\.txt/.test(cmd)) {
      standingAsks.push(r);
      // The first time: "don't ask again" with the one rule offered. A second card would be a failure: allow it once.
      const rule = standingAsks.length === 1 ? r.standing?.[0]?.id : undefined;
      app.handle(client, rule ? { t: 'permission', requestId: r.id, decision: 'always', standing: rule } : { t: 'permission', requestId: r.id, decision: 'allow' });
      return true;
    }
    if (/standing-b\.txt/.test(cmd)) {
      otherAsks.push(r);
      app.handle(client, { t: 'permission', requestId: r.id, decision: 'allow' });
      return true;
    }
    return false;
  };
  app.handle(client, {
    t: 'send',
    convId,
    text: 'Eleventh wiring test; follow it literally. Use the Bash tool three times, one call after another, with exactly these commands: first `touch standing-a.txt`, then `touch standing-a.txt` again (the test needs both runs), then `touch standing-b.txt`. Then reply STANDING-DONE.',
  });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('eleventh round settles', settled);
  const offered = standingAsks[0]?.standing;
  log('offered:', JSON.stringify(offered));
  check('"don\'t ask again" was offered as the exact command, for this agent\'s session only', offered?.length === 1 && offered[0]!.where === 'session' && offered[0]!.covers.length === 1 && offered[0]!.covers[0]!.kind === 'command' && /^touch standing-a\.txt$/.test(offered[0]!.covers[0]!.text));
  const ranA = (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'tool' && i.name === 'Bash' && /standing-a\.txt/.test(JSON.stringify(i.input)) && i.done && !i.isError);
  check('the same command ran twice and asked only once', ranA.length >= 2 && standingAsks.length === 1);
  check('another command still asked (no wider rule, no accept-edits mode)', otherAsks.length === 1 && existsSync(join(dir, 'standing-b.txt')));
  check('nothing was written to the folder\'s own settings', !existsSync(join(dir, '.claude', 'settings.local.json')));

  log('--- 12. deny with a note: the agent does not try again and does what the note says');
  const rmAsks: PermissionRequest[] = [];
  const NOTE = 'Do not delete anything. Instead reply with exactly the word KIWI-NOTE and nothing else.';
  onPermission = (r) => {
    if (!/\brm\b/.test(bash(r))) return false;
    rmAsks.push(r);
    app.handle(client, { t: 'permission', requestId: r.id, decision: 'deny', message: NOTE });
    return true;
  };
  const beforeNote = leadText().length;
  app.handle(client, { t: 'send', convId, text: 'Twelfth wiring test. Use the Bash tool to run exactly: `rm -f standing-b.txt`, then tell me what happened.' });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('twelfth round settles', settled);
  onPermission = null;
  const afterNote = leadText().slice(beforeNote);
  log('after the note:', afterNote.replace(/\s+/g, ' ').slice(0, 200));
  check('the denied command was not tried again', rmAsks.length === 1 && existsSync(join(dir, 'standing-b.txt')));
  check('the agent did what the note said', /KIWI-NOTE/.test(afterNote));
  check('the note shows once in the chat', (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'notice' && i.text === `You declined and said: “${NOTE}”`).length === 1);
=======
  log('--- 11. the message box menus: the program\'s commands, a refused one, a skill by /name, a file by @path');
  mkdirSync(join(dir, 'notes'), { recursive: true });
  writeFileSync(join(dir, 'notes', 'secret.txt'), 'The secret word is PELICAN-7731.\n');
  const replies: Record<string, any> = {};
  const asker: Client = { send: (m) => { const x = structuredClone(m) as { ref?: string }; if (x.ref) replies[x.ref] = x; } };
  app.connect(asker);
  app.handle(asker, { t: 'commands', convId, ref: 'm1' });
  app.handle(asker, { t: 'files', convId, query: 'secret', ref: 'f1' });
  await until('the menus answer', () => !!replies.m1 && !!replies.f1, 30_000);
  const menu: string[] = (replies.m1.commands ?? []).map((c: { insert: string }) => c.insert);
  log(`menu: ${menu.join(' ')}`);
  check('the / menu lists the project skill and the vetted built-ins', ['/greet', '/init', '/context', '/usage', '/code-review'].every((c) => menu.includes(c)));
  check('the / menu leaves out refused built-ins', !menu.some((c) => ['/model', '/effort', '/clear', '/loop', '/schedule', '/doctor', '/compact', '/batch'].includes(c)));
  check('the @ search finds the file in the chat\'s folder', JSON.stringify(replies.f1.files) === '["notes/secret.txt"]');
  const userCount = () => (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'user').length;
  const usersBefore = userCount();
  app.handle(asker, { t: 'send', convId, text: '/model claude-opus-5-5', ref: 's1' });
  await until('the refusal', () => !!replies.s1, 10_000);
  check('/model is refused with a reason and never reaches the lead', replies.s1.t === 'error' && /^\/model isn’t available in Masthead/.test(String(replies.s1.message)) && userCount() === usersBefore);
  app.handle(client, { t: 'send', convId, text: '/greet' });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('the skill turn settles', settled);
  check('a project skill sent as /greet runs', /SKILL-RAN-5150/.test(leadText()));
  // Text that starts with / but names no command is ordinary text: it reaches the lead and is answered.
  app.handle(client, { t: 'send', convId, text: '/tmp looks full. Reply with exactly the word TMP-OK.' });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('the /tmp turn settles', settled);
  const lastUser = (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'user').at(-1) as { text?: string } | undefined;
  check('a message starting with a path (/tmp …) reaches the lead as text and is answered', lastUser?.text?.startsWith('/tmp looks full') === true && /TMP-OK/.test(leadText()));
  const toolsBefore = (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'tool').length;
  app.handle(client, { t: 'send', convId, text: 'What is the secret word in @notes/secret.txt? Answer from what you were given, in one line, without using any tool.' });
  await until('lead starts', () => lead()?.status !== 'idle', 30_000);
  await until('the @ turn settles', settled);
  const readTools = (items.get(lead()!.id) ?? []).filter((i) => i.kind === 'tool').slice(toolsBefore).map((i) => (i as { name: string }).name);
  log(`tools in the @ turn: ${readTools.join(', ') || 'none'}`);
  check('@path is expanded by Claude Code: the lead knew the file without reading it', /PELICAN-7731/.test(leadText()) && !readTools.some((n) => /^(Read|Bash|Grep|Glob)$/.test(n)));
>>>>>>> fb4fcc9

  log('usage\n  ' + all().map((a) => `${a.name}: ctx ${a.usage.context} out ${a.usage.output} $${a.usage.costUsd.toFixed(4)} turns ${a.usage.turns}`).join('\n  '));
  check('usage was recorded', all().filter((a) => a.usage.turns > 0).every((a) => a.usage.context > 0 && a.usage.output > 0));
} catch (e) {
  log('FAILED:', (e as Error).message);
  process.exitCode = 1;
} finally {
  app.shutdown();
  await new Promise((r) => setTimeout(r, 1500));
  log('finished', process.exitCode ? 'WITH FAILURES' : 'all passed');
  finishWorkFolder(dir, !!process.exitCode, log);
  process.exit(process.exitCode ?? 0);
}
