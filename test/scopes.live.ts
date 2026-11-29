// Live: agents' processes in their own systemd scopes (docs/plans/0.3.0/agent-scopes.md), against the real
// systemd user manager and the real Claude Code on this machine (Haiku at low effort for every tier, small
// real usage). Not part of `npm test`. Run: node --import tsx test/scopes.live.ts [A] [B] [C] (default all)
//
// The server under test runs from this checkout as its own transient user service (`mhtest-scopes-*`),
// with its own data and config folders in a temp folder and its own port; it never touches the installed
// Masthead or `masthead.service`. Agents run tiny helper scripts written to the work folder: `daemon.sh N`
// starts `sleep N` with `setsid -f`, so it leaves the agent's process group (proctree.ts cannot reach it).
//  A. Default: the agent program and its detached child sit in the agent's scope, not the service; Stop on a
//     helper, Stop all (the lead's strays) and deleting a chat leave nothing; restarting the service stops all.
//  B. keepAgentProcesses: a restart keeps the lead's detached child in its scope; Stop all then stops it.
//  C. Out of memory: a helper over its 1 GB limit is stopped alone; Masthead, the lead and its scope carry on,
//     and the lead (and the page) are told plainly.
// Skips itself (exit 0) off Linux, without a systemd user manager, cgroup v2, a working systemd-run or
// Claude Code, and while the installed service has an unread last-stop marker (a unit's start would read it).
// Every unit, scope and process it makes is removed at the end, also on failure.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import type { AgentInfo, Item, Settings } from '../shared/protocol.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { findClaude } from '../server/backends/claude/env.ts';
import { instanceId, instancePattern } from '../server/service/scopes.ts';
import { finishWorkFolder } from './workdir.ts';

const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000 });

function skip(why: string): never {
  console.log(`SKIP scopes.live: ${why}`);
  process.exit(0);
}
if (process.platform !== 'linux') skip('not Linux');
if (sh('systemctl', ['--user', 'show-environment']).status !== 0) skip('no systemd user manager');
if (!existsSync('/sys/fs/cgroup/cgroup.controllers')) skip('not cgroup v2');
if (sh('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'true']).status !== 0) skip('systemd-run --user --scope does not work here');
const claude = findClaude();
if (!claude.path) skip('Claude Code was not found');
// The test service is a unit, so at start Masthead reads (and removes) $XDG_RUNTIME_DIR/masthead-last-stop: never
// run while the installed service has a marker waiting to be read.
if (process.env.XDG_RUNTIME_DIR && existsSync(join(process.env.XDG_RUNTIME_DIR, 'masthead-last-stop'))) skip('the installed service has an unread last-stop marker');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'masthead-scopes-live-')));
const repo = resolve(import.meta.dirname, '..');
const HAIKU = 'claude-haiku-5-5';
const PORT = 7821;
const UNIT = `mhtest-scopes-${process.pid}.service`;
const BASE = 40000 + Math.floor(Math.random() * 20000) * 2; // sleep durations no other process uses
let failed = false;
const results: string[] = [];
const check = (name: string, ok: boolean, seen = '') => {
  const line = `${ok ? 'PASS' : 'FAIL'} ${name}${seen ? ` (${seen})` : ''}`;
  log(line);
  results.push(line);
  if (!ok) failed = true;
};

function cheapSettings(cwd: string, extra: Partial<Settings>): Settings {
  const s = defaultSettings();
  for (const p of s.profiles) for (const t of p.tiers) Object.assign(t, { model: HAIKU, effort: 'low' });
  for (const t of Object.values(s.tiers)) Object.assign(t, { model: HAIKU, effort: 'low' });
  return { ...s, defaultCwd: cwd, permissionMode: 'bypassPermissions', autoEffort: false, keepAwake: false, ...extra };
}

// ---- the system as it is ----

/** Pids of `sleep <n>` processes (by comm and argv, not by a pattern that matches shells mentioning it). */
function sleepers(n: number): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      if (readFileSync(`/proc/${d}/comm`, 'utf8').trim() !== 'sleep') continue;
      const argv = readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0');
      if (argv[1] === String(n)) out.push(Number(d));
    } catch {
      // gone
    }
  }
  return out;
}
function cgroupOf(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().replace(/^0::/, '');
  } catch {
    return '';
  }
}
const unitOf = (pid: number) => cgroupOf(pid).split('/').pop() ?? '';
function scopes(dataDir: string): Array<{ unit: string; active: string }> {
  const r = sh('systemctl', ['--user', 'list-units', '--type=scope', '--all', '--output=json', instancePattern(instanceId(dataDir))]);
  try {
    return (JSON.parse(r.stdout) as Array<{ unit: string; active: string }>).map((x) => ({ unit: x.unit, active: x.active }));
  } catch {
    return [];
  }
}
function procsOf(unit: string): number[] {
  if (!unit) return [];
  const cg = sh('systemctl', ['--user', 'show', '-p', 'ControlGroup', '--value', unit]).stdout.trim();
  try {
    return readFileSync(`/sys/fs/cgroup${cg}/cgroup.procs`, 'utf8').split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
}
const comm = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
  } catch {
    return '';
  }
};
const prop = (unit: string, p: string) => !unit ? '' : sh('systemctl', ['--user', 'show', '-p', p, '--value', unit]).stdout.trim();

async function until(what: string, ok: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return true;
    await sleep(500);
  }
  log(`timed out waiting for: ${what}`);
  return false;
}

// ---- the server under test ----

interface Box {
  dir: string;
  data: string;
  work: string;
}
function makeBox(name: string, extra: Partial<Settings>): Box {
  const dir = join(root, name);
  const box = { dir, data: join(dir, 'data'), work: join(dir, 'work') };
  for (const d of ['data', 'config', 'work']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'config', 'settings.json'), JSON.stringify(cheapSettings(box.work, extra)));
  writeFileSync(join(box.work, 'daemon.sh'), 'setsid -f sleep "$1" >/dev/null 2>&1 </dev/null\necho "started sleep $1"\n');
  // A long foreground wait (Claude Code refuses a plain long `sleep` command).
  writeFileSync(join(box.work, 'wait.sh'), 'sleep "$1"\n');
  // Fills memory it touches, 64 MB at a time, up to 3 GB: past a 1 GB limit the kernel ends it.
  writeFileSync(join(box.work, 'hog.js'), 'const a = []; const t = setInterval(() => { a.push(Buffer.alloc(64 * 1024 * 1024, 1)); if (a.length >= 48) { clearInterval(t); console.log("allocated 3 GB"); } }, 50);\n');
  return box;
}

async function health(): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(1000) });
    return ((await r.json()) as { name?: string }).name === 'masthead';
  } catch {
    return false;
  }
}

function startUnit(box: Box): void {
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    MASTHEAD_DATA_DIR: box.data,
    MASTHEAD_CONFIG_DIR: join(box.dir, 'config'),
    MASTHEAD_TAILSCALE: 'off',
    MASTHEAD_CLAUDE: claude.path!,
  };
  const args = ['--user', `--unit=${UNIT}`, '--collect', '--quiet', `--working-directory=${repo}`, '-p', 'Restart=no', ...Object.entries(env).flatMap(([k, v]) => ['-E', `${k}=${v}`]), '--', process.execPath, '--disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED', '--import', 'tsx', join(repo, 'server', 'main.ts'), 'serve', '--port', String(PORT)];
  const r = sh('systemd-run', args);
  if (r.status !== 0) throw new Error(`systemd-run failed: ${r.stderr}`);
}
function serviceLog(): string {
  return sh('journalctl', ['--user', '-u', UNIT, '-o', 'cat', '--no-pager']).stdout;
}

class Page {
  ws!: WebSocket;
  convId = '';
  agents = new Map<string, AgentInfo>();
  items = new Map<string, Item[]>();
  constructor(private box: Box) {}
  async open(): Promise<void> {
    const key = readFileSync(join(this.box.data, 'secret'), 'utf8').trim();
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, ['masthead', `key.${key}`], { headers: { origin: `http://127.0.0.1:${PORT}` } });
    this.ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'created') this.convId = m.convId;
      else if (m.t === 'agent') {
        const before = this.agents.get(m.agent.id);
        this.agents.set(m.agent.id, m.agent);
        if (!before || before.status !== m.agent.status) log(`[${m.agent.name}] ${m.agent.status}${m.agent.error ? ` (${m.agent.error})` : ''}`);
      } else if (m.t === 'item') {
        const list = this.items.get(m.agentId) ?? [];
        const i = list.findIndex((x) => x.id === m.item.id);
        if (i >= 0) list[i] = m.item;
        else list.push(m.item);
        this.items.set(m.agentId, list);
        const it = m.item as Item;
        const name = this.agents.get(m.agentId)?.name ?? '?';
        if (it.kind === 'text') log(`[${name}] says: ${it.text.replace(/\s+/g, ' ').slice(0, 160)}`);
        else if (it.kind === 'notice') log(`[${name}] notice: ${it.text.slice(0, 240)}`);
        else if (it.kind === 'tool' && !it.done) log(`[${name}] tool ${it.name.replace('mcp__masthead__', 'mh:')} ${JSON.stringify(it.input).slice(0, 140)}`);
      }
    });
    await new Promise<void>((res, rej) => {
      this.ws.once('open', () => res());
      this.ws.once('error', rej);
    });
  }
  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg));
  }
  say(text: string, convId: string | null = this.convId || null): void {
    this.send({ t: 'send', convId, cwd: this.box.work, text });
  }
  lead = () => [...this.agents.values()].find((a) => a.parentId === null && (!this.convId || a.convId === this.convId));
  helpers = () => [...this.agents.values()].filter((a) => a.parentId !== null && a.convId === this.convId);
  texts = (agentId: string | undefined, kind: Item['kind']) => (this.items.get(agentId ?? '') ?? []).filter((i) => i.kind === kind).map((i) => (i as { text: string }).text);
  close(): void {
    this.ws?.terminate();
  }
}

async function boot(box: Box): Promise<Page> {
  if (await health()) throw new Error(`something already answers on port ${PORT}`);
  startUnit(box);
  if (!(await until('the test service answers', health, 40_000))) throw new Error(`the test service did not start:\n${serviceLog().slice(-2000)}`);
  const page = new Page(box);
  await page.open();
  return page;
}
async function stopUnit(): Promise<void> {
  sh('systemctl', ['--user', 'stop', UNIT]);
  await until('the test service is gone', async () => !(await health()), 15_000);
}

/** The lead runs `sh daemon.sh <n>`; resolves with the sleeper's pid once it runs. */
async function leadStarts(page: Page, n: number, newChat = false): Promise<number | null> {
  page.say(`Run this shell command exactly, in the foreground: sh daemon.sh ${n}\nThen reply with just the word OK.`, newChat ? null : page.convId || null);
  const ok = await until(`sleep ${n} runs`, () => sleepers(n).length > 0, 120_000);
  return ok ? sleepers(n)[0]! : null;
}

// ---- A ----
async function scenarioA(): Promise<void> {
  log('=== A. default: everything in the agent\'s scope; Stop, Stop all, delete and restart leave nothing');
  const box = makeBox('a', {});
  let page = await boot(box);
  try {
    check('A: the service log says agents get their own scopes', /each agent runs in its own systemd scope/.test(serviceLog()));
    const p1 = await leadStarts(page, BASE + 1);
    check('A: the lead started a detached sleep', p1 !== null);
    const leadUnit = p1 ? unitOf(p1) : '';
    const serviceCg = cgroupOf(Number(prop(UNIT, 'MainPID')));
    check('A: the detached child is in an agent scope of this instance, not the service', leadUnit.startsWith(`masthead-${instanceId(box.data)}-`) && leadUnit.endsWith('.scope') && !cgroupOf(p1 ?? 0).startsWith(serviceCg), `${leadUnit}; service ${serviceCg.split('/').pop()}`);
    const inScope = procsOf(leadUnit).map(comm);
    check('A: the agent program itself runs in that scope', inScope.some((c) => c === 'claude' || c === 'node'), inScope.join(','));
    check('A: the scope is bound to the service', prop(leadUnit, 'BindsTo') === UNIT && prop(leadUnit, 'OOMPolicy') === 'stop', `BindsTo=${prop(leadUnit, 'BindsTo')}`);
    await until('the lead answers', () => page.texts(page.lead()?.id, 'text').some((t) => /OK/.test(t)), 60_000);

    // A helper with a detached child and a long foreground command; Stop on it.
    page.say(`Start exactly one helper with spawn_agent. Its task, word for word: "Run the shell command \`sh daemon.sh ${BASE + 3}\` in the foreground, then run \`sh wait.sh ${BASE + 5}\` in the foreground (it is a long wait on purpose, do not stop it), then report DONE." Then wait for its report.`);
    const p3ok = await until(`the helper's sleep ${BASE + 5} runs`, () => sleepers(BASE + 3).length > 0 && sleepers(BASE + 5).length > 0, 180_000);
    const p3 = sleepers(BASE + 3)[0];
    const helperUnit = p3 ? unitOf(p3) : '';
    check('A: the helper\'s detached child is in its own scope, not the lead\'s', p3ok && helperUnit !== leadUnit && helperUnit.startsWith(`masthead-${instanceId(box.data)}-`), helperUnit);
    check('A: the helper\'s foreground command is in the same scope', sleepers(BASE + 5).every((p) => unitOf(p) === helperUnit));
    const helper = page.helpers()[0];
    page.send({ t: 'stop_agent', convId: page.convId, agentId: helper?.id });
    const gone3 = await until('the helper\'s programs are gone', () => sleepers(BASE + 3).length === 0 && sleepers(BASE + 5).length === 0, 15_000);
    check('A: Stop on the helper ends its detached child and its command', gone3);
    check('A: the helper\'s scope is gone', await until('helper scope gone', () => !scopes(box.data).some((s) => s.unit === helperUnit), 10_000));

    // Stop all: the lead keeps its program, but what it left running on its own goes.
    page.send({ t: 'stop_all', convId: page.convId });
    const gone1 = await until('the lead\'s detached sleep is gone', () => sleepers(BASE + 1).length === 0, 15_000);
    check('A: Stop all ends what the lead left running', gone1);
    check('A: the lead\'s program itself still runs in its scope', procsOf(leadUnit).length > 0, procsOf(leadUnit).map(comm).join(','));

    // Restart: everything of this instance stops (BindsTo= and Masthead's own stop).
    const p4 = await leadStarts(page, BASE + 7);
    check('A: the lead started another detached sleep', p4 !== null);
    const unit4 = p4 ? unitOf(p4) : '';
    page.close();
    sh('systemctl', ['--user', 'restart', UNIT]);
    await until('the test service answers again', health, 40_000);
    const gone4 = await until('the sleep is gone after the restart', () => sleepers(BASE + 7).length === 0, 15_000);
    check('A: restarting the service stops what agents left running', gone4);
    const after = () => scopes(box.data).map((x) => x.unit);
    check('A: the scopes from before the restart are gone (new ones belong to the new run)', await until('old scopes gone', () => !after().includes(leadUnit) && !after().includes(unit4), 10_000), after().join(', '));

    // Deleting a chat: a new chat whose lead leaves a sleep running, then delete it.
    page = new Page(box);
    await page.open();
    const p5 = await leadStarts(page, BASE + 9, true);
    check('A: a second chat\'s lead started a detached sleep', p5 !== null);
    await until('the second chat is known', () => !!page.convId, 10_000);
    const chatPart = `-${page.convId.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}-`;
    check('A: the second chat has its own scope', scopes(box.data).some((x) => x.unit.includes(chatPart)), scopes(box.data).map((x) => x.unit).join(', '));
    page.send({ t: 'delete', convId: page.convId });
    check('A: deleting the chat ends it', await until('deleted chat sleep gone', () => sleepers(BASE + 9).length === 0, 15_000));
    check('A: deleting the chat leaves no scope of it', await until('no scopes of the chat after delete', () => !scopes(box.data).some((x) => x.unit.includes(chatPart)), 10_000), scopes(box.data).map((x) => x.unit).join(', '));
  } finally {
    page.close();
    await stopUnit();
  }
  check('A: stopping the service leaves no scope', scopes(box.data).length === 0);
}

// ---- B ----
async function scenarioB(): Promise<void> {
  log('=== B. keepAgentProcesses: a restart keeps what the lead left running; Stop all stops it');
  const box = makeBox('b', { keepAgentProcesses: true });
  let page = await boot(box);
  try {
    const p = await leadStarts(page, BASE + 11);
    check('B: the lead started a detached sleep', p !== null);
    const unit = p ? unitOf(p) : '';
    check('B: its scope is not bound to the service', prop(unit, 'BindsTo') === '', `BindsTo=${prop(unit, 'BindsTo')}`);
    await until('the lead answers', () => page.texts(page.lead()?.id, 'text').some((t) => /OK/.test(t)), 60_000);
    const convId = page.convId;
    page.close();
    sh('systemctl', ['--user', 'restart', UNIT]);
    await until('the test service answers again', health, 40_000);
    await sleep(2000);
    check('B: the detached sleep survived the restart', sleepers(BASE + 11).length === 1 && sleepers(BASE + 11)[0] === p, String(sleepers(BASE + 11)));
    check('B: it is still in its old scope', !!p && unitOf(p) === unit && scopes(box.data).some((s) => s.unit === unit && s.active === 'active'));
    check('B: the agent program of the old run did not survive', procsOf(unit).every((x) => x === p), procsOf(unit).map(comm).join(','));
    check('B: the service log says it was kept', /1 agent scope\(s\) from before this start kept/.test(serviceLog()));
    page = new Page(box);
    await page.open();
    page.convId = convId;
    page.say('Reply with just the word AGAIN.');
    await until('the resumed lead answers', () => [...page.items.values()].flat().some((i) => i.kind === 'text' && /AGAIN/.test(i.text)), 120_000);
    check('B: the kept sleep still runs while the lead works again', sleepers(BASE + 11).length === 1);
    page.send({ t: 'stop_all', convId });
    check('B: Stop all stops the kept programs', await until('kept sleep gone', () => sleepers(BASE + 11).length === 0, 15_000));
    check('B: and their scope', await until('kept scope gone', () => !scopes(box.data).some((s) => s.unit === unit), 10_000));
  } finally {
    page.close();
    await stopUnit();
  }
  // Kept scopes outlive the service by design: clean up as uninstall would.
  sh('systemctl', ['--user', 'stop', instancePattern(instanceId(box.data))]);
  check('B: nothing of the instance is left after the stop and clean-up', await until('no scopes B', () => scopes(box.data).length === 0, 10_000));
}

// ---- C ----
async function scenarioC(): Promise<void> {
  log('=== C. out of memory: a helper over its 1 GB limit is stopped alone, and Masthead says so');
  const box = makeBox('c', { agentMemoryLimitMb: 1024 });
  const page = await boot(box);
  try {
    const p = await leadStarts(page, BASE + 13);
    const leadUnit = p ? unitOf(p) : '';
    check('C: the lead\'s scope has the limit without swap', prop(leadUnit, 'MemoryMax') === String(1024 ** 3) && prop(leadUnit, 'MemorySwapMax') === '0', `MemoryMax=${prop(leadUnit, 'MemoryMax')} MemorySwapMax=${prop(leadUnit, 'MemorySwapMax')}`);
    await until('the lead answers', () => page.texts(page.lead()?.id, 'text').some((t) => /OK/.test(t)), 60_000);
    page.say('Start exactly one helper with spawn_agent. Its task, word for word: "Run the shell command `node hog.js` in the foreground and report what it printed." Then wait for its report and tell me what it said.');
    const reported = await until('the helper fails out of memory', () => page.helpers().some((h) => h.status === 'failed'), 240_000);
    const h = page.helpers()[0];
    check('C: the helper ended as failed', reported && h?.status === 'failed', h?.status);
    check('C: its error says it ran out of memory over its limit', /ran out of memory: its programs passed the limit of 1 GB per agent/.test(h?.error ?? ''), h?.error);
    check('C: Masthead is still up', await health());
    check('C: the lead\'s scope and detached sleep carry on', !!p && sleepers(BASE + 13).length === 1 && scopes(box.data).some((s) => s.unit === leadUnit && s.active === 'active'));
    const notices = page.texts(page.lead()?.id, 'notice');
    check('C: the page shows in the main chat which helper was stopped and why', notices.some((t) => new RegExp(`^${h?.name}: Stopped because it ran out of memory`).test(t)), notices.join(' | ').slice(0, 300));
    const inbound = (page.items.get(page.lead()?.id ?? '') ?? []).filter((i) => i.kind === 'inbound') as Array<Item & { text: string }>;
    check('C: the lead got the failed report naming the reason', inbound.some((i) => /ran out of memory/.test(i.text)), inbound.map((i) => i.text).join(' | ').slice(0, 300));
    const oomLine = serviceLog().split('\n').find((l) => /oom/i.test(l)) ?? '';
    log('C: kernel/systemd saw:', sh('journalctl', ['--user', '--since', `@${Math.floor(t0 / 1000)}`, '-o', 'cat', '--no-pager', '-g', 'OOM killer|oom-kill']).stdout.trim().split('\n').slice(-3).join(' | '), oomLine);
    await until('the lead answers about it', () => page.texts(page.lead()?.id, 'text').length >= 2, 90_000);
    log('C: the lead said:', page.texts(page.lead()?.id, 'text').slice(-1)[0]?.replace(/\s+/g, ' ').slice(0, 240));
    check('C: no failed scope lingers', !scopes(box.data).some((s) => s.active === 'failed'), JSON.stringify(scopes(box.data)));
  } finally {
    page.close();
    await stopUnit();
  }
  check('C: stopping the service leaves no scope', await until('no scopes C', () => scopes(box.data).length === 0, 10_000));
}

// ---- run ----
const wanted = process.argv.slice(2).filter((a) => /^[ABC]$/.test(a));
const run = wanted.length ? wanted : ['A', 'B', 'C'];
try {
  for (const s of run) {
    try {
      if (s === 'A') await scenarioA();
      if (s === 'B') await scenarioB();
      if (s === 'C') await scenarioC();
    } catch (e) {
      check(`${s}: ran to the end`, false, (e as Error).message);
    }
  }
} finally {
  // Whatever happened: no unit, scope or sleeper of this run is left.
  sh('systemctl', ['--user', 'stop', UNIT]);
  for (const d of ['a', 'b', 'c']) {
    const pat = instancePattern(instanceId(join(root, d, 'data')));
    sh('systemctl', ['--user', 'stop', pat]);
    sh('systemctl', ['--user', 'reset-failed', pat]);
  }
  sh('systemctl', ['--user', 'reset-failed', UNIT]);
  for (let i = 1; i <= 13; i += 2) for (const p of sleepers(BASE + i)) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      // gone
    }
  }
  const left = execFileSync('systemctl', ['--user', 'list-units', '--all', '--no-legend', '--plain', 'masthead*', 'mhtest*'], { encoding: 'utf8' }).trim();
  log('units left matching masthead* or mhtest*:', left.split('\n').map((l) => l.split(/\s+/)[0]).join(', ') || 'none');
  check('cleanup: only the installed masthead.service is left', left.split('\n').filter(Boolean).every((l) => l.startsWith('masthead.service ')));
}
console.log('\n' + results.join('\n'));
console.log(failed ? '\nscopes.live: FAILED' : '\nscopes.live: all passed');
finishWorkFolder(root, failed, log);
process.exit(failed ? 1 : 0);
