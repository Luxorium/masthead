// Mixed teams (0.3.0): one team whose levels run on different agent programs. Two scripted fakes stand
// in for Claude Code and Codex (the second with Codex's differences), through the real App, registry,
// conversation and runtime. Also loads data written by Masthead 0.2.1 (test/fixtures/v0.2.1, made by
// 0.2.1's own code on its fake backend). Temporary folders only.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { App, loadUsage, type Client } from '../server/app/app.ts';
import { FakeBackend } from '../server/backends/fake/index.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import type { ToolDef } from '../server/backends/types.ts';
import { defaultSettings, loadSettings, sanitizeSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import type { AgentInfo, Item, ServerMsg, Settings, TeamProfile, TierSpec } from '../shared/protocol.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'v0.2.1');

type Fakes = { claude: FakeBackend; codex: FakeBackend };

/** A "claude-code" fake and a "codex" fake with Codex's differences (and fewer effort levels, to tell them apart). */
function fakes(codexReady = true): Fakes {
  return {
    claude: new FakeBackend({ id: 'claude-code', label: 'Claude Code', stepMs: 1 }),
    codex: new FakeBackend({
      id: 'codex',
      label: 'Codex',
      stepMs: 1,
      caps: { sessionEnv: false, background: false, liveEffort: false, efforts: ['low', 'medium', 'high'] },
      ...(codexReady ? {} : { detected: { available: false, signedIn: false, error: 'Codex is not signed in. Run `codex login`.' } }),
    }),
  };
}

const tier = (profile: string, i: number, backend: string, model: string, extra: Partial<TierSpec> = {}): TierSpec => ({
  id: `${profile}:${i}`,
  label: `${backend} ${model}`,
  backend,
  model,
  effort: 'high',
  max: 2,
  lean: false,
  colour: 'blue',
  ...extra,
});

function team(id: string, ...tiers: Array<[string, string]>): TeamProfile {
  return { id, label: id, builtIn: false, tiers: tiers.map(([b, m], i) => tier(id, i, b, m)) };
}

async function setup(opts: { codexReady?: boolean; profiles?: TeamProfile[]; settings?: Partial<Settings> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mh-mixed-'));
  const f = fakes(opts.codexReady ?? true);
  const registry = new BackendRegistry({ claude: { path: '/fake/claude', version: '1.0.0' }, codex: false, extra: [f.claude, f.codex] });
  await registry.detectAll();
  const base = defaultSettings();
  const profiles = opts.profiles ?? [team('mix', ['claude-code', 'fake-large'], ['codex', 'fake-small']), team('rev', ['codex', 'fake-small'], ['claude-code', 'fake-large'])];
  const settings: Settings = { ...base, defaultCwd: dir, profiles: [...base.profiles, ...profiles], ...opts.settings };
  const scratchRoot = join(dir, 'scratch');
  const app = new App({ store: new Store(join(dir, 'c')), settingsFile: join(dir, 's.json'), settings, registry, scratchRoot, usageFile: null });
  const got: ServerMsg[] = [];
  const client: Client = { send: (m) => void got.push(structuredClone(m)) };
  app.connect(client);
  const agents = () => {
    const m = new Map<string, AgentInfo>();
    for (const x of got) if (x.t === 'agent') m.set(x.agent.id, x.agent);
    return [...m.values()];
  };
  /** An agent's items as last sent (a tool item is sent again with its result). */
  const items = (agentId: string) => {
    const m = new Map<string, Item>();
    for (const x of got) if (x.t === 'item' && x.agentId === agentId) m.set(x.item.id, x.item);
    return [...m.values()];
  };
  const until = async (what: string, cond: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}; agents: ${JSON.stringify(agents().map((a) => [a.name, a.tier, a.status, a.error]))}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const convIds = () => [...new Set(got.filter((x) => x.t === 'created').map((x) => (x as { convId: string }).convId))];
  return { dir, f, registry, app, client, got, agents, items, until, scratchRoot, convIds };
}

const spawnText = (title: string, task = 'Reply with exactly the word fruit') => `Call the tool spawn_agent with input ${JSON.stringify({ title, task })}`;
const toolOf = (tools: ToolDef[], name: string) => tools.find((t) => t.name === name);
const effortEnum = (t: ToolDef | undefined, key = 'effort') => ((t?.input as { properties?: Record<string, { enum?: string[] }> })?.properties?.[key]?.enum ?? null);

test('mixed team: a Claude Code lead starts a Codex helper; each runs on its own program, and the report comes back', async () => {
  const s = await setup();
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'mix', text: spawnText('leaf') });
  await s.until('the helper finishes and the lead answers its report', () => {
    const helper = s.agents().find((a) => a.parentId !== null);
    const lead = s.agents().find((a) => a.parentId === null);
    return helper?.status === 'done' && lead?.status === 'idle' && s.items(lead.id).some((i) => i.kind === 'inbound' && i.via === 'report');
  });
  const lead = s.agents().find((a) => a.parentId === null)!;
  const helper = s.agents().find((a) => a.parentId !== null)!;
  assert.equal(lead.backend, 'claude-code');
  assert.equal(helper.backend, 'codex', 'the helper runs on its level\'s program');
  assert.equal(helper.model, 'fake-small');
  assert.equal(s.f.claude.sessions.length >= 1 && s.f.claude.sessions.every((x) => x.spec.model === 'fake-large'), true, 'only the lead ran on Claude Code');
  assert.equal(s.f.codex.sessions.length, 1, 'the helper ran on Codex');
  const folder = join(s.scratchRoot, s.convIds()[0]!);
  const leadSpec = s.f.claude.sessions[0]!.spec;
  const helperSpec = s.f.codex.sessions[0]!.spec;
  assert.equal(leadSpec.env.TMPDIR, folder, 'Claude Code: the scratch folder is the process\'s TMPDIR');
  assert.equal(helperSpec.env.TMPDIR, undefined, 'Codex shares one process: no per-agent environment');
  assert.deepEqual(helperSpec.dirs, [folder], 'but the folder is allowed for the Codex helper too');
  assert.ok(leadSpec.instructions.includes(`Your temporary folder is ${folder} ($TMPDIR)`));
  assert.ok(helperSpec.instructions.includes(`Your temporary folder is ${folder}, private`), 'Codex is told of a folder, not $TMPDIR');
  assert.ok(helperSpec.instructions.includes('A command you leave running in the background will not wake you'), 'the Codex helper gets its own program\'s lines');
  assert.ok(!leadSpec.instructions.includes('will not wake you'), 'the Claude lead does not');
  assert.equal(leadSpec.canAskPerson, true);
  assert.equal(helperSpec.canAskPerson, false);
  // Effort levels follow the program of the agent each tool acts on.
  assert.deepEqual(effortEnum(toolOf(leadSpec.tools, 'spawn_agent')), ['low', 'medium', 'high'], 'spawn_agent offers the Codex level\'s levels');
  assert.deepEqual(effortEnum(toolOf(leadSpec.tools, 'set_effort'), 'level'), ['low', 'medium', 'high', 'xhigh'], 'set_effort offers the lead\'s own');
  assert.deepEqual(effortEnum(toolOf(leadSpec.tools, 'set_agent_effort'), 'level'), ['low', 'medium', 'high']);
  assert.deepEqual(effortEnum(toolOf(helperSpec.tools, 'set_effort'), 'level'), ['low', 'medium', 'high']);
  // list_agents names each agent's program in a mixed team.
  const list = await toolOf(leadSpec.tools, 'list_agents')!.run({});
  assert.match(list, /- alpha \(you\): .* on Claude Code,/);
  assert.match(list, /- bravo: .* on Codex,/);
  s.app.shutdown();
});

test('mixed team: a Codex lead starts a Claude Code helper', async () => {
  const s = await setup();
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'rev', text: spawnText('leaf') });
  await s.until('the helper finishes', () => s.agents().some((a) => a.parentId !== null && a.status === 'done') && s.agents().find((a) => a.parentId === null)?.status === 'idle');
  const lead = s.agents().find((a) => a.parentId === null)!;
  const helper = s.agents().find((a) => a.parentId !== null)!;
  assert.deepEqual([lead.backend, helper.backend], ['codex', 'claude-code']);
  assert.equal(s.f.codex.sessions[0]!.spec.env.TMPDIR, undefined);
  assert.ok(s.f.claude.sessions[0]!.spec.env.TMPDIR, 'the Claude Code helper gets its TMPDIR');
  assert.deepEqual(effortEnum(toolOf(s.f.codex.sessions[0]!.spec.tools, 'spawn_agent')), ['low', 'medium', 'high', 'xhigh'], 'a Codex lead may start a Claude helper at any Claude level');
  assert.ok(s.items(lead.id).some((i) => i.kind === 'inbound' && i.via === 'report' && /fruit/.test(i.text)), 'the Claude helper\'s report reached the Codex lead');
  s.app.shutdown();
});

test('mixed team: a level on a program that is not ready cannot start, says why, and the rest of the team works', async () => {
  const s = await setup({ codexReady: false });
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'mix', text: spawnText('leaf') });
  await s.until('the lead answers', () => {
    const lead = s.agents().find((a) => a.parentId === null);
    return !!lead && lead.status === 'idle' && s.items(lead.id).some((i) => i.kind === 'text');
  });
  const lead = s.agents().find((a) => a.parentId === null)!;
  const tool = s.items(lead.id).find((i): i is Extract<Item, { kind: 'tool' }> => i.kind === 'tool' && i.name.endsWith('spawn_agent'));
  // Agents get their own short reason: no install or sign-in steps for them to act on.
  assert.equal(tool?.result, 'Error: codex fake-small agents cannot start: Codex is not available on this computer. Do this work yourself or ask another agent, and tell the person if it matters.');
  assert.equal(s.agents().length, 1, 'no helper was created');
  assert.equal(s.f.codex.sessions.length, 0);
  // The team can still start (its main assistant's program is ready); the Codex-led one cannot.
  const err = (() => {
    s.got.length = 0;
    s.app.handle(s.client, { t: 'send', convId: null, profile: 'rev', text: 'Reply with exactly the word HI' });
    return s.got.find((m) => m.t === 'error');
  })();
  assert.match((err as { message?: string } | undefined)?.message ?? '', /Codex is not signed in/);
  s.app.shutdown();
});

test('mixed team: agents keep their program when a level moves; new chats use the new one', async () => {
  const s = await setup();
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'mix', text: spawnText('leaf') });
  await s.until('the first round ends', () => s.agents().some((a) => a.parentId !== null && a.status === 'done') && s.agents().find((a) => a.parentId === null)?.status === 'idle');
  const convId = s.convIds()[0]!;
  const lead = s.agents().find((a) => a.parentId === null)!;
  const helper = s.agents().find((a) => a.parentId !== null)!;
  // spawn() checks the level against the child level's program itself: the tool's list may be stale.
  const live = (s.app as unknown as { conversations: Map<string, { lead: unknown; spawn(p: unknown, t: string, task: string, e: string): string }> }).conversations.get(convId)!;
  assert.equal(live.spawn(live.lead, 'x', 'a task', 'xhigh'), 'Error: codex fake-small agents run on a program without xhigh effort. Leave effort out or pick another.');
  // Swap the programs of both levels.
  const moved = s.app.settings().profiles.map((p) => (p.id === 'mix' ? { ...p, tiers: [tier('mix', 0, 'codex', 'fake-small'), tier('mix', 1, 'claude-code', 'fake-large', { effort: 'xhigh' })] } : p));
  s.app.handle(s.client, { t: 'settings', settings: { profiles: moved } });
  const claudeBefore = s.f.claude.sessions.length;
  const codexBefore = s.f.codex.sessions.length;
  // The helper, woken, resumes its own Codex session with its own model.
  s.app.handle(s.client, { t: 'send', convId, agentId: helper.id, text: 'What word did you reply with before?' });
  await s.until('the helper answers', () => s.f.codex.sessions.length > codexBefore && s.agents().find((a) => a.id === helper.id)?.status === 'done');
  const resumed = s.f.codex.sessions.at(-1)!;
  assert.equal(resumed.spec.model, 'fake-small');
  assert.equal(typeof resumed.spec.resume, 'string', 'it resumed its session');
  assert.ok(s.items(helper.id).some((i) => i.kind === 'text' && /fruit/.test(i.text)), 'and remembered');
  // The lead keeps Claude Code and its model: its memory is a Claude Code session.
  s.app.handle(s.client, { t: 'send', convId, text: 'Reply with exactly the word HI' });
  await s.until('the lead answers', () => s.items(lead.id).some((i) => i.kind === 'text' && i.text === 'HI'));
  assert.equal(s.f.codex.sessions.length, codexBefore + 1, 'the lead did not move to Codex');
  assert.ok(s.f.claude.sessions.length >= claudeBefore);
  const leadNow = s.agents().find((a) => a.id === lead.id)!;
  assert.deepEqual([leadNow.backend, leadNow.model], ['claude-code', 'fake-large']);
  // Its level now allows xhigh (Claude Code), but the helper runs on Codex, which has no xhigh. (The
  // running session keeps the tools it was launched with; the next launch gets these.)
  const conv = (s.app as unknown as { conversations: Map<string, { lead: unknown; tools(a: unknown): ToolDef[] }> }).conversations.get(convId)!;
  const tools = conv.tools(conv.lead);
  assert.deepEqual(effortEnum(toolOf(tools, 'set_agent_effort'), 'level'), ['low', 'medium', 'high', 'xhigh']);
  assert.equal(await toolOf(tools, 'set_agent_effort')!.run({ name: 'bravo', level: 'xhigh' }), 'Error: "bravo" runs on a program without xhigh effort.');
  // A new chat on the team starts on its new program.
  const codexNow = s.f.codex.sessions.length;
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'mix', text: 'Reply with exactly the word NEW' });
  await s.until('the new lead answers', () => s.f.codex.sessions.length > codexNow);
  assert.equal(s.agents().filter((a) => a.parentId === null && a.convId !== convId).at(-1)?.backend, 'codex');
  s.app.shutdown();
});

test('mixed team: usage notices say which program sent them, and both programs\' windows are kept', async () => {
  const s = await setup();
  s.app.rateLimit({ status: 'allowed', type: 'five_hour', utilization: 0.3, backend: 'claude-code' });
  s.app.rateLimit({ status: 'allowed', type: 'five_hour', utilization: 0.6, backend: 'codex' });
  s.got.length = 0;
  s.app.handle(s.client, { t: 'hello' });
  const state = s.got.find((m) => m.t === 'state') as Extract<ServerMsg, { t: 'state' }>;
  assert.deepEqual(state.state.usage.map((n) => [n.backend, n.utilization]).sort(), [['claude-code', 0.3], ['codex', 0.6]]);
  // A helper's own limit notice is sent with its program.
  s.got.length = 0;
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'rev', text: 'Hold on [[limit 1s]]' });
  await s.until('a usage notice', () => s.got.some((m) => m.t === 'rate_limit'));
  const notice = (s.got.find((m) => m.t === 'rate_limit') as Extract<ServerMsg, { t: 'rate_limit' }>).notice;
  assert.equal(notice.backend, 'codex');
  s.app.shutdown();
});

test('0.2.1 data: chats, settings and usage written by 0.2.1 load, and each agent gets the program it ran on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-v021-'));
  cpSync(FIXTURES, dir, { recursive: true });
  const ids = JSON.parse(readFileSync(join(dir, 'ids.json'), 'utf8')) as Record<'claude' | 'codex' | 'deleted' | 'mixed', string>;
  const settings = loadSettings(join(dir, 'settings.json'));
  // The hand-made mixed team 0.2.1 could hold but not edit is kept as it was.
  assert.deepEqual(settings.profiles.find((p) => p.id === 'hand-mixed')?.tiers.map((t) => t.backend), ['claude-code', 'codex']);
  assert.deepEqual(settings.profiles.map((p) => p.id), ['claude', 'codex', 'hand-mixed']);
  const usage = loadUsage(join(dir, 'usage.json'));
  assert.deepEqual(usage.map((n) => [n.type, n.backend]), [['five_hour', 'claude-code'], ['codex:300m', 'codex'], ['codex:10080m', 'codex']]);
  const f = fakes();
  const registry = new BackendRegistry({ claude: { path: '/fake/claude', version: '1.0.0' }, codex: false, extra: [f.claude, f.codex] });
  await registry.detectAll();
  const store = new Store(join(dir, 'conversations'));
  const app = new App({ store, settingsFile: join(dir, 'settings.json'), settings, registry, scratchRoot: null, usageFile: join(dir, 'usage.json') });
  const got: ServerMsg[] = [];
  const client: Client = { send: (m) => void got.push(structuredClone(m)) };
  app.connect(client);
  const backendsOf = (convId: string) => {
    got.length = 0;
    app.handle(client, { t: 'open', convId });
    const conv = got.find((m) => m.t === 'conversation') as Extract<ServerMsg, { t: 'conversation' }> | undefined;
    return (conv?.agents ?? []).map((a) => `${a.parentId === null ? 'lead' : 'helper'}:${a.backend}`).sort();
  };
  assert.deepEqual(backendsOf(ids.claude), ['helper:claude-code', 'lead:claude-code']);
  assert.deepEqual(backendsOf(ids.codex), ['helper:codex', 'lead:codex']);
  assert.deepEqual(backendsOf(ids.deleted), ['helper:codex', 'lead:codex'], 'a deleted Codex team\'s chat stays on Codex (0.2.x moved it to Claude Code)');
  assert.deepEqual(backendsOf(ids.mixed), ['helper:codex', 'lead:claude-code']);
  got.length = 0;
  app.handle(client, { t: 'hello' });
  const state = got.find((m) => m.t === 'state') as Extract<ServerMsg, { t: 'state' }>;
  assert.equal(state.state.usage.length, 3, 'the usage notices of both programs are there at once');
  // The chat of the deleted team still runs, on Codex (a new fake has none of 0.2.1's sessions, so it
  // tries to resume, finds nothing and starts afresh: two sessions, both on Codex).
  app.handle(client, { t: 'send', convId: ids.deleted, text: 'Reply with exactly the word AGAIN' });
  const end = Date.now() + 3000;
  while (!f.codex.sessions.some((x) => x.spec.resume === undefined) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  assert.ok(f.codex.sessions.length >= 1 && f.codex.sessions.every((x) => x.spec.model === 'gpt-6-luna'));
  assert.equal(f.claude.sessions.length, 0);
  app.shutdown();
  // Saved in the same format (2), now with each agent's program; 0.2.x ignores the field.
  const saved = JSON.parse(readFileSync(join(dir, 'conversations', ids.deleted, 'conversation.json'), 'utf8')) as { format: number; agents: Array<{ info: AgentInfo }> };
  assert.equal(saved.format, 2);
  assert.deepEqual(saved.agents.map((a) => a.info.backend), ['codex', 'codex']);
  assert.ok(existsSync(join(dir, 'conversations', ids.claude, 'conversation.json')));
});

test('back from 0.2.x: a lead 0.2.x moved to another program follows its level again; its helper keeps its own', async () => {
  // A chat started on 0.3.0 with Claude Code (each agent's `backend` saved), then under 0.2.x its team was
  // switched to Codex and the chat used: 0.2.x keeps `backend` but gave the lead the level's Codex model.
  const dir = mkdtempSync(join(tmpdir(), 'mh-back-'));
  cpSync(FIXTURES, dir, { recursive: true });
  const ids = JSON.parse(readFileSync(join(dir, 'ids.json'), 'utf8')) as Record<'claude', string>;
  const convFile = join(dir, 'conversations', ids.claude, 'conversation.json');
  const stored = JSON.parse(readFileSync(convFile, 'utf8')) as { agents: Array<{ info: AgentInfo; sessionId: string | null }> };
  for (const a of stored.agents) a.info.backend = 'claude-code';
  const lead = stored.agents.find((a) => a.info.parentId === null)!;
  const helper = stored.agents.find((a) => a.info.parentId !== null)!;
  lead.info.model = 'gpt-6-luna';
  writeFileSync(convFile, JSON.stringify(stored));
  // As 0.2.x saves it: the team and its copy in the older `tiers` shape.
  const raw = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as { profiles: TeamProfile[]; tiers: Record<string, { model: string }> };
  for (const t of raw.profiles.find((p) => p.id === 'claude')!.tiers) Object.assign(t, { backend: 'codex', model: 'gpt-6-luna' });
  for (const t of Object.values(raw.tiers)) t.model = 'gpt-6-luna';
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(raw));
  const settings = loadSettings(join(dir, 'settings.json'));
  assert.deepEqual(settings.profiles.find((p) => p.id === 'claude')?.tiers.map((t) => t.backend), ['codex', 'codex', 'codex', 'codex']);

  const f = fakes();
  const registry = new BackendRegistry({ claude: { path: '/fake/claude', version: '1.0.0' }, codex: false, extra: [f.claude, f.codex] });
  await registry.detectAll();
  const app = new App({ store: new Store(join(dir, 'conversations')), settingsFile: join(dir, 'settings.json'), settings, registry, scratchRoot: null, usageFile: null });
  const got: ServerMsg[] = [];
  const client: Client = { send: (m) => void got.push(structuredClone(m)) };
  app.connect(client);
  app.handle(client, { t: 'open', convId: ids.claude });
  const conv = got.find((m) => m.t === 'conversation') as Extract<ServerMsg, { t: 'conversation' }>;
  const info = (id: string) => conv.agents.find((a) => a.id === id)!;
  assert.equal(info(lead.info.id).backend, 'codex', 'the lead runs where 0.2.x ran it');
  assert.equal(info(helper.info.id).backend, 'claude-code', 'a helper keeps its program: 0.2.x never changed its model');

  const until = async (what: string, cond: () => boolean) => {
    const end = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  app.handle(client, { t: 'send', convId: ids.claude, text: 'Reply with exactly the word AGAIN' });
  // Its saved session is Claude Code's: Codex does not have it, so the lead starts fresh once, on Codex.
  await until('the lead starts fresh on Codex', () => f.codex.sessions.some((x) => x.spec.resume === undefined));
  assert.deepEqual(f.codex.sessions.map((x) => [x.spec.model, x.spec.resume ?? null]), [['gpt-6-luna', lead.sessionId], ['gpt-6-luna', null]]);
  app.handle(client, { t: 'send', convId: ids.claude, agentId: helper.info.id, text: 'Reply with exactly the word HELPER' });
  await until('the helper is woken on Claude Code', () => f.claude.sessions.length > 0);
  assert.ok(f.claude.sessions.every((x) => x.spec.model === 'claude-opus-5-5'), 'Claude Code is never started with a Codex model');
  app.shutdown();
  const saved = JSON.parse(readFileSync(convFile, 'utf8')) as { agents: Array<{ info: AgentInfo }> };
  assert.deepEqual(saved.agents.map((a) => [a.info.parentId === null ? 'lead' : 'helper', a.info.backend]), [['lead', 'codex'], ['helper', 'claude-code']]);
});

test('0.2.1 page: its hello and a team saved in its shape are accepted; what it reads is unchanged', async () => {
  const s = await setup({ profiles: [] });
  const got: ServerMsg[] = [];
  const page: Client = { send: (m) => void got.push(structuredClone(m)) };
  s.app.connect(page);
  // What 0.2.1's page sends (web/src/lib/store.svelte.ts there): hello, then a settings patch of its profiles.
  s.app.handle(page, { t: 'hello', protocol: 2, caps: ['drafts-delta', 'items-paging', 'blobs', 'resync'] });
  // connect() sent the version 1 state; the hello's answer is the last one.
  const state = got.filter((m) => m.t === 'state').at(-1) as { state: Record<string, unknown> } | undefined;
  assert.ok(state && Array.isArray(state.state.backends), 'a version 2 page gets the programs');
  for (const k of ['version', 'settings', 'conversations', 'claude', 'home', 'pending', 'usage']) assert.ok(k in state.state, `state still has ${k}`);
  const fromFile = loadSettings(join(FIXTURES, 'settings.json'));
  const profiles = [...s.app.settings().profiles, { ...fromFile.profiles.find((p) => p.id === 'codex')!, id: 'mine', label: 'Mine', builtIn: false }];
  got.length = 0;
  s.app.handle(page, { t: 'settings', settings: { profiles } });
  assert.equal(got.some((m) => m.t === 'error'), false);
  assert.deepEqual(s.app.settings().profiles.find((p) => p.id === 'mine')?.tiers.map((t) => [t.id, t.backend, t.model]), [['mine:0', 'codex', 'gpt-6.2-astra'], ['mine:1', 'codex', 'gpt-6-luna']]);
  s.app.shutdown();
});

test('registry: the fake can be given ids; with the scripted fake selected a second fake program can be switched on, or shown as not ready', async () => {
  const env = { MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1' };
  const one = new BackendRegistry({ env });
  assert.equal(one.get('codex'), one.fake, 'without a fake of its own, the fake stands in for every program');
  assert.equal(one.get('fake-2'), one.fake);
  const two = new BackendRegistry({ env: { ...env, MASTHEAD_FAKE_SECOND: '1' } });
  await two.detectAll();
  assert.equal(two.get('fake-2')?.id, 'fake-2');
  assert.equal(two.get('fake-2')?.caps.sessionEnv, false, 'it has Codex\'s differences');
  assert.equal(two.get('claude-code'), two.fake);
  assert.deepEqual(two.status().map((b) => [b.id, b.available, b.models.map((m) => m.id)]), [['fake', true, ['fake-large', 'fake-small']], ['fake-2', true, ['fake-2-mini']]]);
  assert.equal(two.label('fake-2'), 'Second fake program');
  const missing = new BackendRegistry({ env: { ...env, MASTHEAD_FAKE_SECOND: 'missing' } });
  await missing.detectAll();
  assert.equal(missing.get('fake-2'), undefined);
  assert.match(missing.unavailableReason('fake-2'), /not signed in/);
  assert.throws(() => new BackendRegistry({ env: { MASTHEAD_BACKEND: 'fake', MASTHEAD_FAKE_SECOND: '1' } }), /for tests only/);
});

test('new install: the connected-services notice, for people updating, is answered when the settings are first made', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-new-'));
  const file = join(dir, 'settings.json');
  assert.equal(loadSettings(file).leanNoticeDone, true);
  assert.equal(defaultSettings().leanNoticeDone, undefined, 'an existing file is read over defaults without it');
  const f = fakes();
  const registry = new BackendRegistry({ claude: { path: '/fake/claude', version: '1.0.0' }, codex: false, extra: [f.claude, f.codex] });
  const app = new App({ store: new Store(join(dir, 'c')), settingsFile: file, registry, scratchRoot: null, usageFile: null });
  const got: ServerMsg[] = [];
  const client: Client = { send: (m) => void got.push(structuredClone(m)) };
  app.connect(client);
  app.handle(client, { t: 'settings', settings: { collapseReports: true } });
  app.shutdown();
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Settings;
  assert.deepEqual([saved.collapseReports, saved.leanNoticeDone], [true, true], 'saved with the first change, so it stays answered');
});

test('0.2.1 settings: the second-level notice is not answered yet, and nobody\'s saved switch is changed by loading', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-v021-lean-'));
  // As written by 0.2.1 for someone who came from 0.2.0: the Opus level still leaves out connected services.
  const raw = JSON.parse(readFileSync(join(FIXTURES, 'settings.json'), 'utf8')) as Settings;
  raw.profiles.find((p) => p.id === 'claude')!.tiers[1]!.lean = true;
  raw.leanOpus = true;
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(raw));
  const s = loadSettings(join(dir, 'settings.json'));
  assert.equal(s.leanNoticeDone, undefined);
  assert.equal(s.profiles.find((p) => p.id === 'claude')!.tiers[1]!.lean, true, 'kept until the person decides');
  assert.equal(loadSettings(join(FIXTURES, 'settings.json')).leanNoticeDone, undefined);
  const answered = sanitizeSettings({ leanNoticeDone: true }, s);
  assert.equal(answered.leanNoticeDone, true);
  assert.equal(answered.profiles.find((p) => p.id === 'claude')!.tiers[1]!.lean, true, '"Keep as it is" changes nothing else');
  assert.equal(sanitizeSettings({ leanNoticeDone: false }, answered).leanNoticeDone, true, 'once answered, it stays answered');
  assert.equal(sanitizeSettings({ leanNoticeDone: 'yes' }, s).leanNoticeDone, undefined);
});
