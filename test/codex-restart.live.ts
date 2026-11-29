// Live: the shared Codex app-server ends without Masthead asking (this test sends SIGTERM to its OWN child
// app-server, found through /proc, so Linux only) while one agent is working and other agents are idle.
// Checks: the server is started again, the working agent gets one notice and carries on, idle agents get
// nothing and reopen their thread when next used, and none of the server's own output reaches a chat.
// Then a second end (SIGKILL, as a crash) while a lead works with two messages steered into its turn: the
// one Codex had taken in is not sent again after the reopen, the one it had not kept is sent exactly once.
// Not part of `npm test` (real, small Codex usage). Run:
//   MASTHEAD_CODEX=/usr/bin/codex node --import tsx test/codex-restart.live.ts
// Every tier uses MASTHEAD_CODEX_MODEL (default gpt-6-luna) at low effort with bypassPermissions (no cards),
// in a temp folder; every Codex thread it creates is deleted afterwards (`codex delete --force <id>`).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../server/app/app.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import { spawnAppServer as realSpawn, type AppServerProcess } from '../server/backends/codex/cli.ts';
import type { SessionEvents, SessionSpec } from '../server/backends/types.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import { finishWorkFolder } from './workdir.ts';

const model = process.env.MASTHEAD_CODEX_MODEL ?? 'gpt-6-luna';
const CODEX = process.env.MASTHEAD_CODEX || '/usr/bin/codex';
const dir = mkdtempSync(join(tmpdir(), 'masthead-codex-restart-'));
const dataDir = mkdtempSync(join(tmpdir(), 'masthead-codex-restart-data-'));
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
const created = new Set<string>();
let failed = false;
const check = (name: string, ok: boolean) => {
  log(ok ? `PASS ${name}` : `FAIL ${name}`);
  if (!ok) failed = true;
};

// Masthead's own log: only its first line is printed here (the app-server's last output that follows it
// is kept out of this output too).
const serverLog: string[] = [];

/** Every JSON-RPC request Masthead sent an app-server, with its answer: to see what a reopen was told and sent. */
const rpc: Array<{ pid: number | undefined; at: number; id: unknown; method: string; params: any; result?: any }> = [];
function tap(proc: AppServerProcess): AppServerProcess {
  const write = proc.stdin.write.bind(proc.stdin) as (chunk: unknown, ...rest: unknown[]) => boolean;
  (proc.stdin as { write: unknown }).write = (chunk: unknown, ...rest: unknown[]) => {
    for (const line of String(chunk).split('\n')) {
      try {
        const m = JSON.parse(line);
        if (typeof m.method === 'string' && m.id !== undefined) rpc.push({ pid: proc.pid, at: Date.now(), id: m.id, method: m.method, params: m.params });
      } catch {
        // not one whole message
      }
    }
    return write(chunk, ...rest);
  };
  let buf = '';
  proc.stdout.on('data', (d: Buffer | string) => {
    buf += String(d);
    let n: number;
    while ((n = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, n);
      buf = buf.slice(n + 1);
      try {
        const m = JSON.parse(line);
        if (m.method === undefined && m.id !== undefined) {
          const req = rpc.find((r) => r.pid === proc.pid && r.id === m.id && r.result === undefined);
          if (req) req.result = m.result ?? { error: m.error };
        }
      } catch {
        // not protocol output
      }
    }
  });
  return proc;
}
const registry = new BackendRegistry({
  claude: { path: null, version: null },
  codex: {
    path: CODEX,
    dataDir,
    spawnAppServer: (path, args, env) => tap(realSpawn(path, args, env)),
    log: (line) => {
      serverLog.push(line);
      log('[masthead log]', line.split('\n')[0]!.replace(/ Its last output:.*$/, ''), line.includes('Its last output:') ? `(+ ${line.length - line.indexOf('Its last output:')} chars of the server's output)` : '');
    },
  },
});
let app: App | null = null;
const msgs: Array<Record<string, any>> = [];
const client = { send: (m: unknown) => void msgs.push(structuredClone(m) as never) };

async function until(what: string, ok: () => boolean, ms = 180_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    const err = msgs.find((m) => m.t === 'error');
    if (err) throw new Error(`${what}: ${err.message}`);
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const convOf = (from: number) => msgs.slice(from).find((m) => m.t === 'created')?.convId as string | undefined;
const agentsOf = (conv: string) => {
  const m = new Map<string, any>();
  for (const x of msgs) if (x.t === 'agent' && x.agent.convId === conv) m.set(x.agent.id, x.agent);
  return [...m.values()];
};
const leadOf = (conv: string) => agentsOf(conv).find((a) => a.parentId == null);
const helpersOf = (conv: string) => agentsOf(conv).filter((a) => a.parentId != null);
/** The latest version of every item (an item is sent again when it changes), with its agent and the index of its first message. */
const itemsOf = (conv: string, agentId?: string) => {
  const m = new Map<string, { item: any; agentId: string; firstIdx: number }>();
  msgs.forEach((x, i) => {
    if (x.t === 'item' && x.convId === conv && (!agentId || x.agentId === agentId)) m.set(x.item.id, { item: x.item, agentId: x.agentId, firstIdx: m.get(x.item.id)?.firstIdx ?? i });
  });
  return [...m.values()];
};

/** This process's own child `codex app-server` processes, from /proc (Linux). */
function ownAppServers(): Array<{ pid: number; ppid: number; pgrp: number; cmd: string[] }> {
  const out: Array<{ pid: number; ppid: number; pgrp: number; cmd: string[] }> = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const cmd = readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').filter(Boolean);
      if (!cmd.includes('app-server')) continue;
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      const [, ppid, pgrp] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(ppid) !== process.pid) continue;
      out.push({ pid: Number(d), ppid: Number(ppid), pgrp: Number(pgrp), cmd });
    } catch {
      // gone meanwhile
    }
  }
  return out;
}

/** Processes still in a process group (the old app-server's), for the report only: never killed here. */
function groupMembers(pgrp: number): string[] {
  const out: string[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      const comm = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(f[2]) === pgrp) out.push(`${d}(${comm}, ppid ${f[1]})`);
    } catch {
      // gone meanwhile
    }
  }
  return out;
}

/**
 * Kills this process's own app-server, and nothing else (checked twice: a child of this process, running
 * CODEX app-server). `paused`: it is first paused (SIGSTOP) and this runs, so what it writes stays unread.
 */
function killOwnAppServer(signal: 'SIGTERM' | 'SIGKILL', paused?: () => void): { target: { pid: number }; killAt: number } {
  const own = ownAppServers();
  log('own app-server(s) before the kill:', own.map((p) => `pid ${p.pid} ppid ${p.ppid} cmd ${p.cmd.slice(0, 2).join(' ')}`).join('; ') || 'none', `- this process is pid ${process.pid}`);
  if (own.length !== 1) throw new Error(`expected exactly one own app-server, found ${own.length}; refusing to kill`);
  const target = own[0]!;
  // Read again just before the kill: still ours, still the app-server.
  const again = ownAppServers().find((p) => p.pid === target.pid);
  if (!again || again.ppid !== process.pid || again.cmd[0] !== CODEX || again.cmd[1] !== 'app-server') throw new Error(`pid ${target.pid} is not this process's ${CODEX} app-server; refusing to kill`);
  killedPgrp = again.pgrp;
  if (paused) {
    process.kill(target.pid, 'SIGSTOP');
    log(`paused own app-server pid ${target.pid} (SIGSTOP)`);
    paused();
  }
  const killAt = Date.now();
  process.kill(target.pid, signal);
  log(`KILL sent ${signal} to own app-server pid ${target.pid} (parent ${again.ppid} = this process) at +${((killAt - t0) / 1000).toFixed(1)}s`);
  return { target, killAt };
}

const LEAK = ['codex app-server exited', 'ERROR', '\u001b[', 'WARN'];
const STOPPED = /Codex stopped unexpectedly/;

let killedPgrp: number | null = null;
try {
  const status = await registry.detectAll();
  const codex = status.find((s) => s.id === 'codex')!;
  log('codex:', codex.available ? `${codex.version}${codex.warning ? ` (${codex.warning})` : ''}` : codex.error);
  check('codex is usable', codex.available);
  if (!codex.available) throw new Error('no Codex');

  // Remember every thread, to delete it afterwards.
  const backend = registry.get('codex')!;
  const open = backend.open.bind(backend);
  backend.open = (spec: SessionSpec, ev: SessionEvents) =>
    open(spec, new Proxy(ev, { get: (t, k) => (k === 'sessionStarted' ? (id: string) => (created.add(id), t.sessionStarted(id)) : (t as any)[k]) }));

  const settings = { ...defaultSettings(), defaultCwd: dir, permissionMode: 'bypassPermissions' as const };
  app = new App({ store: new Store(join(dir, 'c')), settings, settingsFile: join(dir, 's.json'), registry });
  app.backendsDetected();
  const s = app.settings();
  app.handle({ send: () => {} }, {
    t: 'settings',
    settings: { autoEffort: false, profiles: s.profiles.map((p) => (p.id === 'codex' ? { ...p, tiers: p.tiers.map((t) => ({ ...t, model, effort: 'low' as const })) } : p)) },
  } as never);
  log('codex team:', app.settings().profiles.find((p) => p.id === 'codex')?.tiers.map((t) => `${t.id}=${t.model}/${t.effort}`).join(' '));
  app.connect(client);
  const dirA = join(dir, 'a');
  const dirB = join(dir, 'b');
  mkdirSync(dirA);
  mkdirSync(dirB);

  // Conversation B: one short exchange, then idle.
  const fromB = msgs.length;
  app.handle(client, { t: 'send', convId: null, cwd: dirB, profile: 'codex', text: 'Reply with exactly the word OLIVE' } as never);
  await until('conversation B is created', () => !!convOf(fromB));
  const convB = convOf(fromB)!;
  const leadSaysB = () => itemsOf(convB, leadOf(convB)?.id).filter((x) => x.item.kind === 'text');
  await until("B's first answer", () => leadOf(convB)?.status === 'idle' && leadSaysB().length > 0);
  check('B answered OLIVE', leadSaysB().some((x) => /OLIVE/i.test(x.item.text)));

  // Conversation A: the lead starts a helper that runs a slow command.
  const fromA = msgs.length;
  app.handle(client, {
    t: 'send',
    convId: null,
    cwd: dirA,
    profile: 'codex',
    text: 'This is a wiring test; follow it literally. Use spawn_agent once with the title "sleeper" and the task: Run the shell command `sleep 25; echo LIME-DONE` and report exactly what it printed. Then end your turn. When its report arrives, tell me exactly the word it reported.',
  } as never);
  await until('conversation A is created', () => !!convOf(fromA));
  const convA = convOf(fromA)!;
  const sleeping = () => {
    const h = helpersOf(convA)[0];
    if (!h) return null;
    return itemsOf(convA, h.id).find((x) => x.item.kind === 'tool' && !x.item.done && JSON.stringify(x.item.input ?? '').includes('sleep 25')) ?? null;
  };
  await until("the helper's sleep command is running", () => !!sleeping());
  // Its turn over, the lead waits for the report ('waiting': not working, holds no turn).
  await until("A's lead has ended its turn and waits for the report", () => ['waiting', 'idle'].includes(leadOf(convA)?.status), 20_000);
  if (!sleeping()) throw new Error('the sleep command ended before the kill');
  const helper = helpersOf(convA)[0]!;
  const leadA = leadOf(convA)!;
  log(`A: lead ${leadA.name} (${leadA.tier}) is ${leadA.status}; helper ${helper.name} (${helper.tier}) is ${helper.status}, running its sleep command`);

  const { target, killAt } = killOwnAppServer('SIGTERM');

  // A new app-server, a child of this process.
  await until('a new app-server', () => ownAppServers().some((p) => p.pid !== target.pid), 60_000);
  const fresh = ownAppServers().filter((p) => p.pid !== target.pid);
  log(`new app-server pid ${fresh.map((p) => p.pid).join(',')} after ${((Date.now() - killAt) / 1000).toFixed(1)}s`);
  check('a new app-server was started (a child of this process)', fresh.length === 1 && fresh[0]!.ppid === process.pid);

  // The helper carries on.
  const outputAfter = () => itemsOf(convA, helper.id).find((x) => x.item.ts > killAt && ['text', 'tool', 'thinking'].includes(x.item.kind));
  await until("the helper's next output", () => !!outputAfter(), 120_000);
  log(`helper's next output (${outputAfter()!.item.kind}) ${((outputAfter()!.item.ts - killAt) / 1000).toFixed(1)}s after the kill`);

  const reportsA = () => itemsOf(convA, leadA.id).filter((x) => x.item.kind === 'inbound' && x.item.via === 'report');
  const leadSaysA = () => itemsOf(convA, leadA.id).filter((x) => x.item.kind === 'text');
  await until('the report reaches the lead and it passes LIME-DONE on', () => reportsA().length > 0 && leadSaysA().some((x) => /LIME-DONE/i.test(x.item.text)) && leadOf(convA)?.status === 'idle', 360_000);
  log(`report and answer ${((Date.now() - killAt) / 1000).toFixed(1)}s after the kill`);

  const helperNotices = itemsOf(convA, helper.id).filter((x) => x.item.kind === 'notice');
  for (const n of helperNotices) log(`helper notice (${n.item.level}):`, n.item.text);
  check("the helper's transcript has exactly one 'Codex stopped unexpectedly' notice", helperNotices.filter((x) => STOPPED.test(x.item.text)).length === 1);
  check("the helper's report reached the lead with LIME-DONE", reportsA().some((x) => /LIME-DONE/i.test(x.item.text)));
  check('the lead said LIME-DONE', leadSaysA().some((x) => /LIME-DONE/i.test(x.item.text)));
  // The lead was only waiting: it is not told it was cut off, but the main chat names the helper that was.
  const leadNotices = itemsOf(convA, leadA.id).filter((x) => x.item.kind === 'notice' && STOPPED.test(x.item.text)).map((x) => x.item.text as string);
  for (const t of leadNotices) log('A lead notice:', t);
  check("A's main chat names the cut-off helper once (the waiting lead itself was not cut off)", leadNotices.length === 1 && leadNotices[0]!.startsWith(`${helper.name} (`));
  const bNotices = itemsOf(convB).filter((x) => x.item.kind === 'notice' && x.item.ts > killAt);
  for (const n of bNotices) log(`B notice after the kill (${n.item.level}):`, n.item.text);
  check("B's lead (idle at the kill) got no notice", bNotices.length === 0);

  // Then B is used again: its thread is reopened on demand and still remembers.
  const fromB2 = msgs.length;
  app.handle(client, { t: 'send', convId: convB, text: 'What word did you reply with before? Answer with the word only.' } as never);
  const answerB = () => itemsOf(convB, leadOf(convB)?.id).filter((x) => x.item.kind === 'text' && x.firstIdx >= fromB2);
  await until("B's second answer", () => answerB().length > 0 && leadOf(convB)?.status === 'idle');
  check('B still remembers OLIVE after the restart', answerB().some((x) => /OLIVE/i.test(x.item.text)));
  const bNotices2 = itemsOf(convB).filter((x) => x.item.kind === 'notice' && x.item.ts > killAt);
  check('B still has no notice after reopening', bNotices2.length === 0);

  // Phase 2: messages steered into a working lead's turn, then a crash (SIGKILL).
  const dirC = join(dir, 'chat-c');
  mkdirSync(dirC);
  const fromC = msgs.length;
  app.handle(client, {
    t: 'send',
    convId: null,
    cwd: dirC,
    profile: 'codex',
    text: 'This is a wiring test; follow it literally. Run the shell command `sleep 5; echo FIRST`. When it has finished, run the shell command `sleep 30; echo SECOND`. Then reply with what both printed and every word I ask you to add.',
  } as never);
  await until('conversation C is created', () => !!convOf(fromC));
  const convC = convOf(fromC)!;
  const leadC = () => leadOf(convC);
  const runningC = (cmd: string) => itemsOf(convC, leadC()?.id).some((x) => x.item.kind === 'tool' && !x.item.done && JSON.stringify(x.item.input ?? '').includes(cmd));
  await until("C's lead runs sleep 5", () => runningC('sleep 5'), 120_000);
  app.handle(client, { t: 'send', convId: convC, text: 'Also add the word KIWI to your reply.' } as never);
  await until("C's lead runs sleep 30 (so it has taken KIWI in)", () => runningC('sleep 30'), 120_000);
  // MELON is steered in while the app-server is paused, then it is killed: the request stays in the pipe,
  // so Codex never reads it (a message it loses). KIWI, taken in before the second command, it keeps.
  // (Steered in the same tick as a plain SIGKILL, Codex still read and kept it.)
  const kill2 = killOwnAppServer('SIGKILL', () => app!.handle(client, { t: 'send', convId: convC, text: 'Also add the word MELON to your reply.' } as never));
  const melonWentOut = rpc.some((r) => r.at <= kill2.killAt && r.method === 'turn/steer' && /MELON/.test(JSON.stringify(r.params)));
  log('C: the MELON steer was written to the app-server before the kill:', melonWentOut);
  const resumeC = () => rpc.find((r) => r.at > kill2.killAt && r.method === 'thread/resume' && r.params?.initialTurnsPage && r.result);
  const carryC = () => rpc.find((r) => r.at > kill2.killAt && r.method === 'turn/start' && r.params?.threadId === resumeC()?.params?.threadId);
  await until("C's turn is carried on", () => !!carryC(), 120_000);
  const pageParams = resumeC()!.params.initialTurnsPage;
  // The user messages in Codex's own record of the cut-off turn, as the reopen read them.
  const users = ((resumeC()!.result.initialTurnsPage?.data ?? []) as any[]).flatMap((t) => t.items ?? []).filter((i: any) => i.type === 'userMessage').map((i: any) => `${i.clientId ?? '-'}:${JSON.stringify(i.content)}`);
  const carried = JSON.stringify(carryC()!.params.input);
  const count = (text: string, word: string) => text.split(word).length - 1;
  log('C: the reopen asked for', JSON.stringify(pageParams), '- user messages in Codex\'s record:', users.map((u) => u.slice(0, 80)).join(' | '));
  log('C: the carried-on turn was sent:', carried.slice(0, 700));
  check('Codex had kept the first steered message (KIWI) in the cut-off turn', users.some((u) => /KIWI/.test(u)));
  check('Codex had not kept the second steered message (MELON)', !users.some((u) => /MELON/.test(u)));
  check('the kept steered message is not sent again after the reopen', !/KIWI/.test(carried));
  check('the lost steered message is sent again exactly once (after its "sent again" note when it had gone out)', count(carried, 'Also add the word MELON') === 1 && (!melonWentOut || carried.indexOf('sent again') < carried.indexOf('MELON')));
  await until("C's lead finishes", () => leadC()?.status === 'idle', 240_000);
  const replyC = itemsOf(convC, leadC()?.id).filter((x) => x.item.kind === 'text').map((x) => x.item.text as string).at(-1) ?? '';
  log("C's final reply:", replyC.slice(0, 300));
  const cNotices = itemsOf(convC).filter((x) => x.item.kind === 'notice' && STOPPED.test(x.item.text));
  check("C's chat got exactly one 'Codex stopped unexpectedly' notice", cNotices.length === 1);

  // None of the server's own output in any transcript.
  const leaks: string[] = [];
  for (const conv of [convA, convB, convC])
    for (const x of itemsOf(conv)) {
      const texts = [x.item.text, x.item.result].filter((t): t is string => typeof t === 'string');
      for (const w of LEAK) if (texts.some((t) => t.includes(w))) leaks.push(`${conv === convA ? 'A' : conv === convB ? 'B' : 'C'} ${x.item.kind} item contains ${JSON.stringify(w)}`);
    }
  for (const l of leaks) log('leak:', l);
  check("no transcript holds the app-server's log text", leaks.length === 0);
  for (const conv of [convA, convB, convC]) log(`${conv === convA ? 'A' : conv === convB ? 'B' : 'C'} agents:`, agentsOf(conv).map((a) => `${a.name}:${a.tier}:${a.status}`).join(' '));
  check('Masthead logged the end', serverLog.some((l) => /ended unexpectedly/.test(l)));
} catch (e) {
  log('FAILED:', (e as Error).message);
  failed = true;
} finally {
  app?.shutdown();
  await registry.dispose();
  await new Promise((r) => setTimeout(r, 1000));
  if (killedPgrp !== null) log(`processes left in the killed server's process group ${killedPgrp}:`, groupMembers(killedPgrp).join(' ') || 'none');
  log('own app-servers left after dispose:', ownAppServers().map((p) => p.pid).join(',') || 'none');
  for (const id of created) {
    try {
      execFileSync(CODEX, ['delete', '--force', id], { stdio: 'ignore', timeout: 30_000 });
      log('deleted thread', id);
    } catch (e) {
      log('could not delete thread', id, (e as Error).message);
    }
  }
  log(`deleted ${created.size} test thread(s); ${failed ? 'WITH FAILURES' : 'all passed'}`);
  rmSync(dataDir, { recursive: true, force: true });
  finishWorkFolder(dir, failed, log);
  process.exit(failed ? 1 : 0);
}
