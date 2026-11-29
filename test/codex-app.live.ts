// Live: Codex through the real App and registry, for what the backend conformance run cannot show: a
// permission prompt answered by the person, an image in a message, stop, a mixed Claude+Codex team, and
// (0.3.0) "don't ask again" for one thread and a deny's note reaching a helper.
// Not part of `npm test` (real, small Codex and Claude usage). Run: node --import tsx test/codex-app.live.ts
// Codex tiers use MASTHEAD_CODEX_MODEL (default gpt-6-luna) at low effort; the Claude lead of the mixed
// team uses claude-haiku-5-5 at low effort. Everything runs in a temp folder and every Codex thread it
// creates is deleted afterwards (`codex delete --force <id>`). The person's Codex settings and rules are
// left as they were: see codex-home-guard.ts (the test fails if either file changed).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { App } from '../server/app/app.ts';
import { findClaude } from '../server/backends/claude/env.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import type { SessionEvents, SessionSpec } from '../server/backends/types.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import { Recorder, spec } from './backend-conformance.ts';
import type { CodexBackend } from '../server/backends/codex/index.ts';
import { finishWorkFolder } from './workdir.ts';
import { guardCodexHome } from './codex-home-guard.ts';

const model = process.env.MASTHEAD_CODEX_MODEL ?? 'gpt-6-luna';
const dir = mkdtempSync(join(tmpdir(), 'masthead-codex-app-'));
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
const created = new Set<string>();
let failed = false;
const check = (name: string, ok: boolean) => {
  log(ok ? `PASS ${name}` : `FAIL ${name}`);
  if (!ok) failed = true;
};

/** A solid-colour 16x16 PNG, made here so the test needs no image file. */
function png(r: number, g: number, b: number): string {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    td.copy(out, 4);
    out.writeUInt32BE(crc(td), 8 + data.length);
    return out;
  };
  const w = 16;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(w, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: w }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

const guard = guardCodexHome([realpathSync(dir)]);
const registry = new BackendRegistry({ claude: findClaude(), findClaude, codex: { spawnAppServer: guard.spawnAppServer } });
let app: App | null = null;
const msgs: Array<Record<string, any>> = [];
/** A section that answers approval cards as they come. */
let onRequest: ((r: Record<string, any>) => void) | null = null;
const client = {
  send: (m: unknown) => {
    const copy = structuredClone(m) as Record<string, any>;
    msgs.push(copy);
    if (copy.t === 'permission_request' && onRequest) onRequest(copy.request);
  },
};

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
const items = (conv: string, kind: string) => msgs.filter((m) => m.t === 'item' && m.convId === conv && m.item.kind === kind).map((m) => m.item);
const lastAgent = (conv: string, agentId?: string) =>
  msgs.filter((m) => m.t === 'agent' && m.agent.convId === conv && (!agentId || m.agent.id === agentId)).at(-1)?.agent;
const leadIdle = (conv: string) => {
  const a = msgs.filter((m) => m.t === 'agent' && m.agent.convId === conv && m.agent.parentId == null).at(-1)?.agent;
  return a?.status === 'idle';
};

try {
  const status = await registry.detectAll();
  const codex = status.find((s) => s.id === 'codex')!;
  const claude = status.find((s) => s.id === 'claude-code')!;
  log('codex:', codex.available ? codex.version : codex.error, '- claude:', claude.available ? claude.version : claude.error);
  check('codex is usable', codex.available);
  if (!codex.available) throw new Error('no Codex');

  const backend = registry.get('codex')!;
  const open = backend.open.bind(backend);
  backend.open = (spec: SessionSpec, ev: SessionEvents) =>
    open(spec, new Proxy(ev, { get: (t, k) => (k === 'sessionStarted' ? (id: string) => (created.add(id), t.sessionStarted(id)) : (t as any)[k]) }));

  const settings = { ...defaultSettings(), defaultCwd: dir, permissionMode: 'default' as const };
  app = new App({ store: new Store(join(dir, 'c')), settings, settingsFile: join(dir, 's.json'), registry });
  app.backendsDetected();
  const s = app.settings();
  const codexProfile = s.profiles.find((p) => p.id === 'codex')!;
  const cheap = (t: (typeof codexProfile.tiers)[number]) => ({ ...t, model, effort: 'low' as const });
  const mixed = {
    id: 'mixed',
    label: 'Mixed',
    builtIn: false,
    tiers: [
      { ...s.profiles.find((p) => p.id === 'claude')!.tiers.at(-1)!, id: 'mixed:0', backend: 'claude-code', model: 'claude-haiku-5-5', effort: 'low' as const },
      { ...cheap(codexProfile.tiers.at(-1)!), id: 'mixed:1' },
    ],
  };
  app.handle({ send: () => {} }, {
    t: 'settings',
    settings: { autoEffort: false, profiles: [...s.profiles.map((p) => (p.id === 'codex' ? { ...p, tiers: p.tiers.map(cheap) } : p)), mixed] },
  } as never);
  log('profiles:', app.settings().profiles.map((p) => `${p.id}[${p.tiers.map((t) => `${t.backend}/${t.model}${t.unusable ? ` UNUSABLE ${t.unusable}` : ''}`).join(',')}]`).join(' '));
  app.connect(client);

  // 1. Permission prompt: denied once, then allowed.
  {
    const from = msgs.length;
    app.handle(client, { t: 'send', convId: null, cwd: dir, profile: 'codex', text: 'Run exactly this shell command: touch denied.txt — then say DONE or say it was denied.' } as never);
    await until('a permission request', () => msgs.slice(from).some((m) => m.t === 'permission_request'));
    const conv = convOf(from)!;
    const req = msgs.slice(from).find((m) => m.t === 'permission_request')!.request;
    log('permission request:', req.toolName, JSON.stringify(req.input).slice(0, 120), 'canAlways', req.canAlways);
    check('a Codex shell command asks the person', !!req);
    app.handle(client, { t: 'permission', requestId: req.id, decision: 'deny', message: 'not now' } as never);
    await until('the turn ends after the denial', () => leadIdle(conv) && msgs.slice(from).some((m) => m.t === 'permission_resolved'));
    check('a denied command did not run', !existsSync(join(dir, 'denied.txt')));

    // "Always ask" (Codex approvalPolicy 'untrusted') asks for a read-only command too.
    const fromLs = msgs.length;
    app.handle(client, { t: 'send', convId: conv, text: 'Run exactly this shell command: ls — then say DONE or say it was denied.' } as never);
    await until('a permission request for ls', () => msgs.slice(fromLs).some((m) => m.t === 'permission_request'));
    const reqLs = msgs.slice(fromLs).find((m) => m.t === 'permission_request')!.request;
    log('permission request:', reqLs.toolName, JSON.stringify(reqLs.input).slice(0, 120));
    check('a read-only command asks the person too', /\bls\b/.test(String(reqLs.input?.command)));
    app.handle(client, { t: 'permission', requestId: reqLs.id, decision: 'deny', message: 'not now' } as never);
    await until('the turn ends after the denial', () => leadIdle(conv) && msgs.slice(fromLs).some((m) => m.t === 'permission_resolved'));

    const from2 = msgs.length;
    app.handle(client, { t: 'send', convId: conv, text: 'Now run exactly: touch allowed.txt — then say DONE.' } as never);
    await until('a second permission request', () => msgs.slice(from2).some((m) => m.t === 'permission_request'));
    const req2 = msgs.slice(from2).find((m) => m.t === 'permission_request')!.request;
    app.handle(client, { t: 'permission', requestId: req2.id, decision: 'allow' } as never);
    await until('the command runs', () => existsSync(join(dir, 'allowed.txt')) && leadIdle(conv));
    check('an allowed command ran', existsSync(join(dir, 'allowed.txt')));

    // 2. An image in a message.
    const from3 = msgs.length;
    app.handle(client, { t: 'send', convId: conv, text: 'What single colour fills the attached image? Reply with one word.', images: [{ mediaType: 'image/png', data: png(255, 0, 0) }] } as never);
    await until('an answer about the image', () => leadIdle(conv) && msgs.slice(from3).some((m) => m.t === 'item' && m.item.kind === 'text'));
    const said = msgs.slice(from3).filter((m) => m.t === 'item' && m.item.kind === 'text').map((m) => m.item.text).join(' ');
    log('image answer:', said.slice(0, 80));
    check('Codex saw the image', /red/i.test(said));

    // 3. Stop all during a long turn.
    const from4 = msgs.length;
    app.handle(client, { t: 'send', convId: conv, text: 'Count slowly from 1 to 400, one number per line, in plain text. Do not use tools.' } as never);
    await until('the turn starts', () => lastAgent(conv)?.status === 'running' && msgs.slice(from4).some((m) => m.t === 'draft' && m.draft));
    app.handle(client, { t: 'stop_all', convId: conv } as never);
    const stoppedAt = Date.now();
    await until('everyone stops', () => !msgs.filter((m) => m.t === 'agent' && m.agent.convId === conv).some((m) => ['queued', 'running', 'waiting'].includes(lastAgent(conv, m.agent.id)?.status)), 30_000);
    log('stopped in', Date.now() - stoppedAt, 'ms; lead status', lastAgent(conv)?.status);
    check('stop all ends a Codex turn', true);
  }

  // 4. Mixed team: a Claude lead starts a Codex helper.
  if (!claude.available) log('SKIP mixed team: Claude Code not found');
  else {
    const from = msgs.length;
    app.handle(client, {
      t: 'send',
      convId: null,
      cwd: dir,
      profile: 'mixed',
      text: 'This is a wiring test; follow it literally. Use spawn_agent once with the title "leaf" and the task: Reply with only the word PINEAPPLE. Then end your turn. When its report arrives, tell me exactly the word it reported.',
    } as never);
    await until('the mixed team finishes', () => {
      const c = convOf(from);
      return !!c && items(c, 'inbound').some((i) => i.via === 'report') && items(c, 'text').some((i) => /PINEAPPLE/i.test(i.text)) && leadIdle(c);
    }, 240_000);
    const conv = convOf(from)!;
    const agents = new Map<string, any>();
    for (const m of msgs) if (m.t === 'agent' && m.agent.convId === conv) agents.set(m.agent.id, m.agent);
    log('agents:', [...agents.values()].map((a) => `${a.name}:${a.tier}:${a.model}:${a.status}`).join(' '));
    check('the Codex helper of a Claude lead ran and finished', [...agents.values()].some((a) => a.tier === 'mixed:1' && a.status === 'done'));
    check('its report reached the Claude lead', items(conv, 'text').some((i) => /PINEAPPLE/i.test(i.text)));
  }

  {
    log('--- "don\'t ask again" on Codex: the exact command, again in the same thread without asking, not in another thread');
    const commands = (conv: string) => msgs.filter((m) => m.t === 'item' && m.convId === conv && m.item.kind === 'tool' && m.item.name === 'shell' && !m.item.done).map((m) => String(m.item.input?.command));
    const from = msgs.length;
    app.handle(client, { t: 'send', convId: null, cwd: dir, profile: 'codex', text: 'Run exactly this shell command: touch standing.txt — then say DONE.' } as never);
    await until('a permission request', () => msgs.slice(from).some((m) => m.t === 'permission_request'));
    const conv = convOf(from)!;
    const req = msgs.slice(from).find((m) => m.t === 'permission_request')!.request;
    log('offered:', JSON.stringify(req.standing));
    check('Codex offers this thread first and the Codex rules second, in plain words', req.standing?.map((o: { where: string }) => o.where).join() === 'thread,codexRules' && req.standing[0].covers[0].kind === 'command' && req.standing[1].covers[0].kind === 'prefix');
    app.handle(client, { t: 'permission', requestId: req.id, decision: 'always', standing: 'thread' } as never);
    await until('the command runs', () => existsSync(join(dir, 'standing.txt')) && leadIdle(conv));
    rmSync(join(dir, 'standing.txt'));
    const again: unknown[] = [];
    onRequest = (r) => {
      again.push(r);
      app!.handle(client, { t: 'permission', requestId: r.id, decision: 'allow' } as never);
    };
    const from2 = msgs.length;
    app.handle(client, { t: 'send', convId: conv, text: 'Run exactly the same shell command again: touch standing.txt — then say DONE.' } as never);
    await until('it runs again', () => existsSync(join(dir, 'standing.txt')) && leadIdle(conv) && msgs.slice(from2).some((m) => m.t === 'item' && m.item.kind === 'text'));
    const ran = commands(conv);
    log('commands in that thread:', JSON.stringify(ran));
    check('the same command ran again in the same thread without asking', again.length === 0 && ran.length >= 2 && ran.at(-1) === ran[0]);
    const other: Array<Record<string, any>> = [];
    onRequest = (r) => {
      other.push(r);
      app!.handle(client, { t: 'permission', requestId: r.id, decision: 'deny' } as never);
    };
    const from3 = msgs.length;
    app.handle(client, { t: 'send', convId: null, cwd: dir, profile: 'codex', text: 'Run exactly this shell command: touch standing.txt — then say DONE or say it was denied.' } as never);
    await until('the other thread is done', () => !!convOf(from3) && leadIdle(convOf(from3)!) && msgs.slice(from3).some((m) => m.t === 'item' && m.item.kind === 'text'));
    log('commands in the other thread:', JSON.stringify(commands(convOf(from3)!)));
    check('another thread asks again for the same command', other.length >= 1);
    onRequest = null;
  }

  {
    log('--- deny with a note, asked by a Codex helper: the note reaches it, it does not try again, one entry in its chat');
    writeFileSync(join(dir, 'keep.txt'), 'keep');
    const NOTE = 'Do not delete anything. Instead report exactly the word MANGO-NOTE.';
    const rmAsks: Array<Record<string, any>> = [];
    let leadId = '';
    onRequest = (r) => {
      if (r.agentId !== leadId && /\brm\b/.test(String(r.input?.command))) {
        rmAsks.push(r);
        app!.handle(client, { t: 'permission', requestId: r.id, decision: 'deny', message: NOTE } as never);
      } else app!.handle(client, { t: 'permission', requestId: r.id, decision: 'allow' } as never);
    };
    const from = msgs.length;
    app.handle(client, {
      t: 'send',
      convId: null,
      cwd: dir,
      profile: 'codex',
      text: 'This is a wiring test; follow it literally. Use spawn_agent once with the title "cleaner" and the task: Run exactly this shell command: rm -f keep.txt — then report what happened. Then end your turn. When its report arrives, tell me exactly what it said.',
    } as never);
    await until('the conversation', () => !!convOf(from));
    const conv = convOf(from)!;
    leadId = msgs.filter((m) => m.t === 'agent' && m.agent.convId === conv && m.agent.parentId == null).at(-1)?.agent.id ?? '';
    await until('the report arrives', () => items(conv, 'inbound').some((i) => i.via === 'report') && leadIdle(conv), 300_000);
    const helperId = rmAsks[0]?.agentId as string | undefined;
    const helperItems = msgs.filter((m) => m.t === 'item' && m.agentId === helperId).map((m) => m.item);
    const report = items(conv, 'inbound').find((i) => i.via === 'report')?.text ?? '';
    log('report:', report.slice(0, 160));
    check('a helper asked, once, and the file is still there', rmAsks.length === 1 && existsSync(join(dir, 'keep.txt')));
    check('the helper did what the note said', /MANGO-NOTE/.test(report));
    check('the note shows once in the helper\'s chat, and not also as an ordinary message', helperItems.filter((i) => i.kind === 'notice' && i.text === `You declined and said: “${NOTE}”`).length === 1 && !helperItems.some((i) => i.kind === 'user'));
    onRequest = null;
  }

  {
    log('--- a turn in bypass sticks to the thread; a relaunch in default puts it back on workspace-write');
    const codexBackend = backend as CodexBackend;
    const say = async (s: ReturnType<typeof backend.open>, r: Recorder, id: string, n: number) => {
      s.send(id, 'Reply with the single word OK. Do not use tools.');
      await r.until(`turn ${n}`, () => r.turns.length >= n || r.exitedWith !== null, 180_000);
    };
    // What a plain resume reports: the sandbox the thread keeps (golf's probe: a turn override sticks).
    const kept = async (threadId: string) => {
      const server = await codexBackend.ensureServer({});
      const r: any = await server.peer.request('thread/resume', { threadId, cwd: dir, excludeTurns: true });
      await server.peer.request('thread/unsubscribe', { threadId }).catch(() => {});
      return r.sandbox?.type as string | undefined;
    };
    const base = { model, effort: 'low' as const, cwd: dir, env: {}, permissionMode: 'default' };
    const r1 = new Recorder();
    const s1 = backend.open(spec(base), r1);
    await say(s1, r1, 'a', 1);
    s1.setPermissionMode!('bypassPermissions');
    await say(s1, r1, 'b', 2);
    s1.close('graceful');
    await s1.ended;
    const threadId = r1.sessionId!;
    const before = await kept(threadId);
    log('after the bypass turn the thread keeps:', before);
    check('the bypass turn left the thread at full access (the hole this guards)', before === 'dangerFullAccess');
    const r2 = new Recorder();
    const s2 = backend.open(spec({ ...base, resume: threadId }), r2);
    await say(s2, r2, 'c', 1);
    s2.close('graceful');
    await s2.ended;
    const after = await kept(threadId);
    log('after a turn of the default-mode relaunch it keeps:', after);
    check('the relaunched default-mode turn ran on workspace-write', !r2.exitedWith && after === 'workspaceWrite');
  }
} catch (e) {
  log('FAILED:', (e as Error).message);
  failed = true;
} finally {
  app?.shutdown();
  await registry.dispose();
  for (const id of created) {
    try {
      execFileSync(process.env.MASTHEAD_CODEX || 'codex', ['delete', '--force', id], { stdio: 'ignore', timeout: 30_000 });
    } catch {
      // ephemeral or already gone
    }
  }
  const changed = guard.changed();
  check('the person\'s Codex settings and rules are unchanged', changed.length === 0);
  if (changed.length) log('CHANGED:', changed.join(', '));
  log(`deleted ${created.size} test thread(s); ${failed ? 'WITH FAILURES' : 'all passed'}`);
  finishWorkFolder(dir, failed, log);
  process.exit(failed ? 1 : 0);
}
