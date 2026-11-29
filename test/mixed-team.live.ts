// Live: a mixed team both ways, through the real App, registry and the signed-in Claude Code and Codex:
// a Claude Code lead with a Codex helper, then a Codex lead with a Claude Code helper. Not part of
// `npm test` (real, small usage of both). Run: node --import tsx test/mixed-team.live.ts
// The cheapest models at low effort: claude-haiku-5-5 for Claude Code, MASTHEAD_CODEX_MODEL (default
// gpt-6-luna) for Codex. Everything runs in a temp folder; every Codex thread it makes is deleted
// afterwards (`codex delete --force <id>`).
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../server/app/app.ts';
import { findClaude } from '../server/backends/claude/env.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import type { SessionEvents, SessionSpec } from '../server/backends/types.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import type { TeamProfile, TierSpec } from '../shared/protocol.ts';
import { finishWorkFolder } from './workdir.ts';

const codexModel = process.env.MASTHEAD_CODEX_MODEL ?? 'gpt-6-luna';
const claudeModel = 'claude-haiku-5-5';
const dir = mkdtempSync(join(tmpdir(), 'masthead-mixed-team-'));
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
const created = new Set<string>();
let failed = false;
const check = (name: string, ok: boolean) => {
  log(ok ? `PASS ${name}` : `FAIL ${name}`);
  if (!ok) failed = true;
};

const registry = new BackendRegistry({ claude: findClaude(), findClaude, codex: {} });
let app: App | null = null;
const msgs: Array<Record<string, any>> = [];
const client = {
  send: (m: unknown) => {
    const x = structuredClone(m) as Record<string, any>;
    msgs.push(x);
    if (x.t === 'agent') log(`[${x.agent.name}] ${x.agent.backend}/${x.agent.model} ${x.agent.status}${x.agent.error ? ` error=${x.agent.error}` : ''}`);
    else if (x.t === 'item' && x.item.kind === 'text') log(`[${x.agentId.slice(0, 6)}] says: ${String(x.item.text).replace(/\s+/g, ' ').slice(0, 160)}`);
    else if (x.t === 'permission_request') {
      log(`PERMISSION ${x.request.agentName} ${x.request.toolName} -> allow`);
      app?.handle(client, { t: 'permission', requestId: x.request.id, decision: 'allow' } as never);
    }
  },
};

async function until(what: string, ok: () => boolean, ms = 240_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    const err = msgs.find((m) => m.t === 'error');
    if (err) throw new Error(`${what}: ${err.message}`);
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const items = (conv: string, kind: string) => msgs.filter((m) => m.t === 'item' && m.convId === conv && m.item.kind === kind).map((m) => m.item);
const agentsOf = (conv: string) => {
  const out = new Map<string, any>();
  for (const m of msgs) if (m.t === 'agent' && m.agent.convId === conv) out.set(m.agent.id, m.agent);
  return [...out.values()];
};

const tier = (profile: string, i: number, backend: string, model: string): TierSpec => ({ id: `${profile}:${i}`, label: model, backend, model, effort: 'low', max: 1, lean: true, colour: i ? 'blue' : 'amber' });
const team = (id: string, lead: [string, string], helper: [string, string]): TeamProfile => ({ id, label: id, builtIn: false, tiers: [tier(id, 0, ...lead), tier(id, 1, ...helper)] });

/** One round: the lead starts one helper on the other program, which replies a word; the lead passes it on. */
async function round(profile: string, word: string, leadBackend: string, helperBackend: string): Promise<void> {
  const from = msgs.length;
  app!.handle(client, {
    t: 'send',
    convId: null,
    cwd: dir,
    profile,
    text: `This is a wiring test; follow it literally. Use spawn_agent once with the title "leaf" and the task: Reply with only the word ${word}. Then end your turn. When its report arrives, tell me exactly the word it reported.`,
  } as never);
  let conv = '';
  await until(`${profile}: the helper reports and the lead passes it on`, () => {
    conv = msgs.slice(from).find((m) => m.t === 'created')?.convId ?? '';
    const lead = agentsOf(conv).find((a) => a.parentId === null);
    return !!conv && items(conv, 'inbound').some((i) => i.via === 'report') && items(conv, 'text').some((i) => new RegExp(word, 'i').test(i.text)) && lead?.status === 'idle';
  });
  const all = agentsOf(conv);
  const lead = all.find((a) => a.parentId === null);
  const helper = all.find((a) => a.parentId !== null);
  log('agents:', all.map((a) => `${a.name}:${a.backend}:${a.model}:${a.status}`).join(' '));
  check(`${profile}: the lead ran on ${leadBackend}`, lead?.backend === leadBackend);
  check(`${profile}: the helper ran on ${helperBackend} and finished`, helper?.backend === helperBackend && helper?.status === 'done');
  check(`${profile}: its report reached the lead, who passed it on`, items(conv, 'text').some((i) => new RegExp(word, 'i').test(i.text)));
}

try {
  const status = await registry.detectAll();
  const codex = status.find((s) => s.id === 'codex')!;
  const claude = status.find((s) => s.id === 'claude-code')!;
  log('codex:', codex.available ? codex.version : codex.error, '- claude:', claude.available ? claude.version : claude.error);
  check('codex is usable', codex.available);
  check('claude code is usable', claude.available);
  if (!codex.available || !claude.available) throw new Error('both programs are needed');

  const backend = registry.get('codex')!;
  const open = backend.open.bind(backend);
  backend.open = (spec: SessionSpec, ev: SessionEvents) =>
    open(spec, new Proxy(ev, { get: (t, k) => (k === 'sessionStarted' ? (id: string) => (created.add(id), t.sessionStarted(id)) : (t as any)[k]) }));

  const base = defaultSettings();
  const settings = {
    ...base,
    defaultCwd: dir,
    permissionMode: 'default' as const,
    autoEffort: false,
    profiles: [...base.profiles, team('claude-lead', ['claude-code', claudeModel], ['codex', codexModel]), team('codex-lead', ['codex', codexModel], ['claude-code', claudeModel])],
  };
  app = new App({ store: new Store(join(dir, 'c')), settings, settingsFile: join(dir, 's.json'), registry, usageFile: null });
  app.connect(client);

  await round('claude-lead', 'PINEAPPLE', 'claude-code', 'codex');
  await round('codex-lead', 'MANGO', 'codex', 'claude-code');
  const notices = msgs.filter((m) => m.t === 'rate_limit').map((m) => m.notice);
  log('usage notices:', notices.map((n) => `${n.backend}:${n.type}`).join(' ') || 'none');
  check('every usage notice names its program', notices.every((n) => typeof n.backend === 'string'));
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
  log(`deleted ${created.size} test thread(s); ${failed ? 'WITH FAILURES' : 'all passed'}`);
  finishWorkFolder(dir, failed, log);
  process.exit(failed ? 1 : 0);
}
