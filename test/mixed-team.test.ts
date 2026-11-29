// Mixed teams (0.3.0): one team whose levels run on different agent programs. Two scripted fakes stand
// in for Claude Code and Codex (the second with Codex's differences), through the real App, registry,
// conversation and runtime. Also loads data written by Masthead 0.2.1 (test/fixtures/v0.2.1, made by
// 0.2.1's own code on its fake backend). Temporary folders only.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { App, loadUsage, type Client } from '../server/app/app.ts';
import { FakeBackend } from '../server/backends/fake/index.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import type { BackendInfo, ToolDef } from '../server/backends/types.ts';
import { defaultSettings, loadSettings, sanitizeSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import type { AgentInfo, CompactRun, Item, ServerMsg, Settings, TeamProfile, TierSpec } from '../shared/protocol.ts';
import { copyV021Fixture } from './workdir.ts';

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
  const folder = join(s.scratchRoot, s.convIds()[0]!.slice(0, 8));
  const leadDir = join(folder, 'a000000');
  const helperDir = join(folder, 'a000001');
  const leadSpec = s.f.claude.sessions[0]!.spec;
  const helperSpec = s.f.codex.sessions[0]!.spec;
  assert.equal(leadSpec.env.TMPDIR, leadDir, 'Claude Code: the scratch folder is the process\'s TMPDIR');
  assert.equal(helperSpec.env.TMPDIR, undefined, 'Codex shares one process: no per-agent environment');
  assert.deepEqual(helperSpec.dirs, [helperDir, join(folder, 'shared')], 'but the folder is allowed for the Codex helper too');
  assert.ok(leadSpec.instructions.includes(`Your temporary folder is ${leadDir} ($TMPDIR)`));
  assert.ok(helperSpec.instructions.includes(`Your temporary folder is ${helperDir}.`), 'Codex is told of a folder, not $TMPDIR');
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

test('mixed team: Codex signed out later: the person is told what to do; agents only that it is not available', async () => {
  const full = 'Codex is not signed in. Run `codex login`.';
  const brief = 'Codex is not available on this computer.';
  const mix: TeamProfile = { id: 'mix', label: 'mix', builtIn: false, tiers: [tier('mix', 0, 'claude-code', 'fake-large'), tier('mix', 1, 'codex', 'fake-small', { max: 1 })] };
  const s = await setup({ profiles: [mix, team('rev', ['codex', 'fake-small'], ['claude-code', 'fake-large'])] });
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'rev', text: 'Reply with exactly the word HI' });
  await s.until('the Codex lead answers', () => s.agents().some((a) => a.parentId === null && a.status === 'idle'));
  const revId = s.convIds()[0]!;
  // A Claude Code lead's first Codex helper holds the level's one slot at an approval card; a second waits.
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'mix', text: 'Reply with exactly the word HI' });
  await s.until('the Claude Code lead answers', () => s.agents().filter((a) => a.parentId === null && a.status === 'idle').length === 2);
  const mixId = s.convIds()[1]!;
  type Live = { lead: unknown; spawn(p: unknown, t: string, task: string, e?: string): string; message(f: unknown, to: string, text: string): string };
  const live = (s.app as unknown as { conversations: Map<string, Live> }).conversations.get(mixId)!;
  live.spawn(live.lead, 'first', '[[edit]]');
  await s.until('the approval card', () => s.got.some((m) => m.t === 'permission_request'));
  live.spawn(live.lead, 'second', 'Reply with exactly the word fruit');
  await s.until('the second helper waits for the slot', () => s.agents().some((a) => a.name === 'charlie' && a.status === 'queued'));
  (s.f.codex as unknown as { detected: Partial<BackendInfo> }).detected = { available: false, signedIn: false, error: full };
  await s.registry.detectAll();
  const card = s.got.find((m) => m.t === 'permission_request') as Extract<ServerMsg, { t: 'permission_request' }>;
  s.app.handle(s.client, { t: 'permission', requestId: card.request.id, decision: 'deny' });
  await s.until('the second helper fails to start', () => s.agents().find((a) => a.name === 'charlie')?.status === 'failed');
  const second = s.agents().find((a) => a.name === 'charlie')!;
  const lead = s.agents().find((a) => a.convId === mixId && a.parentId === null)!;
  // The person: the program's own reason with its step, in the helper's chat and its error.
  assert.equal(second.error, full);
  assert.ok(s.items(second.id).some((i) => i.kind === 'notice' && i.level === 'error' && i.text === full));
  // Agents: only that it cannot be used here, in the report and when waking a helper.
  await s.until('the report reaches the lead', () => s.items(lead.id).some((i) => i.kind === 'inbound' && i.via === 'report' && i.text.includes(brief)));
  assert.ok(!s.items(lead.id).some((i) => i.kind === 'inbound' && /codex login/.test(i.text)));
  assert.equal(live.message(live.lead, 'bravo', 'Again'), `Error: "bravo" cannot be woken: ${brief} Do this work yourself or ask another agent.`);
  // A chat whose own main assistant runs on Codex, after a restart: the person gets the full reason.
  const settings = s.app.settings();
  s.app.shutdown();
  const app = new App({ store: new Store(join(s.dir, 'c')), settingsFile: join(s.dir, 's.json'), settings, registry: s.registry, scratchRoot: null, usageFile: null });
  const got: ServerMsg[] = [];
  app.connect({ send: (m) => void got.push(structuredClone(m)) });
  app.handle({ send: (m) => void got.push(structuredClone(m)) }, { t: 'send', convId: revId, text: 'Reply with exactly the word AGAIN' });
  const end = Date.now() + 3000;
  const notices = () => got.flatMap((m) => (m.t === 'item' && m.item.kind === 'notice' && m.item.level === 'error' ? [m.item.text] : []));
  while (!notices().length && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(notices(), [full]);
  app.shutdown();
});

/** A mix chat whose Codex helper has finished `task`; then Codex signs out and the person messages the helper. */
async function helperAfterSignOut(t: TestContext, task: string) {
  const full = 'Codex is not signed in. Run `codex login`.';
  const s = await setup();
  t.after(() => s.app.shutdown());
  s.app.handle(s.client, { t: 'send', convId: null, profile: 'mix', text: 'Reply with exactly the word HI' });
  await s.until('the lead answers', () =>
    s.agents().some((a) => a.parentId === null && a.status === 'idle' && s.items(a.id).some((i) => i.kind === 'text')),
  );
  const convId = s.convIds()[0]!;
  // Call the lead's tool directly so only the helper interprets the fake's [[memory]] instruction.
  const tools = s.f.claude.sessions.at(-1)!.spec.tools;
  await toolOf(tools, 'spawn_agent')!.run({ title: 'leaf', task });
  await s.until('the helper finishes', () => s.agents().some((a) => a.parentId !== null && a.status === 'done') && s.agents().find((a) => a.parentId === null)?.status === 'idle');
  const helper = s.agents().find((a) => a.parentId !== null)!;
  (s.f.codex as unknown as { detected: Partial<BackendInfo> }).detected = { available: false, signedIn: false, error: full };
  await s.registry.detectAll();
  s.app.handle(s.client, { t: 'send', convId, agentId: helper.id, text: 'Reply with exactly the word AGAIN' });
  await s.until('its start fails', () => s.items(helper.id).some((i) => i.kind === 'notice' && i.level === 'error'));
  // The lead's own read_archive tool, as the lead's program would call it.
  const readArchive = (input: Record<string, unknown>) => toolOf(s.f.claude.sessions.at(-1)!.spec.tools, 'read_archive')!.run(input);
  return { s, full, brief: 'Codex is not available on this computer.', convId, helper, readArchive };
}

test('mixed team: read_archive of a helper whose start failed gives agents the short reason; the person\'s notice keeps the step', async (t) => {
  const { s, full, brief, helper, readArchive } = await helperAfterSignOut(t, 'Reply with exactly the word fruit');
  assert.ok(s.items(helper.id).some((i) => i.kind === 'notice' && i.text === full), 'the person\'s notice is unchanged');
  const text = await readArchive({ name: helper.name });
  assert.ok(text.includes(`(${brief})`), text);
  assert.doesNotMatch(text, /codex login/);
  assert.match(await readArchive({ name: helper.name, search: 'Run' }), /No lines/);
});

test('mixed team: a helper\'s compaction that cannot start: the read_archive index says the short reason, the Team panel\'s history the full one', async (t) => {
  const { s, full, brief, convId, helper, readArchive } = await helperAfterSignOut(t, '[[memory 250k]] Reply with exactly the word fruit');
  const history = () => (s.got.filter((m) => m.t === 'compact').at(-1) as { history?: CompactRun[] } | undefined)?.history ?? [];
  await s.until('the failed compaction is in the history', () => history().some((r) => r.failed.length > 0));
  assert.deepEqual(history().at(-1)!.failed, [{ name: helper.name, why: full, brief }], 'the page gets the full reason (and ignores brief)');
  const index = await readArchive({});
  assert.ok(index.includes(`not compacted: ${helper.name} (${brief})`), index);
  assert.doesNotMatch(index, /codex login/);
  const settings = s.app.settings();
  s.app.shutdown();
  const store = new Store(join(s.dir, 'c'));
  const saved = store.loadAll().find((conversation) => conversation.meta.id === convId);
  assert.deepEqual(saved?.meta.compactHistory?.at(-1)?.failed, [{ name: helper.name, why: full, brief }]);
  const app = new App({ store, settings, settingsFile: join(s.dir, 's.json'), registry: s.registry });
  t.after(() => app.shutdown());
  const before = s.f.claude.sessions.length;
  app.connect(s.client);
  app.handle(s.client, { t: 'send', convId, text: 'Reply with exactly the word RELOADED' });
  await s.until('the lead reopens', () => s.f.claude.sessions.length > before);
  const restoredArchive = toolOf(s.f.claude.sessions.at(-1)!.spec.tools, 'read_archive')!;
  const restoredIndex = await restoredArchive.run({});
  assert.ok(restoredIndex.includes(`not compacted: ${helper.name} (${brief})`), restoredIndex);
  assert.doesNotMatch(restoredIndex, /codex login/);
  const restoredChat = await restoredArchive.run({ name: helper.name });
  assert.ok(restoredChat.includes(brief), restoredChat);
  assert.doesNotMatch(restoredChat, /codex login/);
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
  // After a restart (storedProgram): a lead whose level moved under 0.3.0 stays where it was; once the level
  // is moved back with a new model, it stays too and takes that model.
  const restart = (settings: Settings) => {
    const got: ServerMsg[] = [];
    const client: Client = { send: (m) => void got.push(structuredClone(m)) };
    const app = new App({ store: new Store(join(s.dir, 'c')), settingsFile: join(s.dir, 's.json'), settings, registry: s.registry, scratchRoot: null, usageFile: null });
    app.connect(client);
    app.handle(client, { t: 'open', convId });
    const lead0 = (got.find((m) => m.t === 'conversation') as Extract<ServerMsg, { t: 'conversation' }>).agents.find((a) => a.parentId === null)!;
    return { app, client, backend: lead0.backend };
  };
  const settings = s.app.settings();
  s.app.shutdown();
  const first = restart(settings);
  assert.equal(first.backend, 'claude-code');
  await Promise.resolve(); // restore()'s deferred step runs before the shutdown, as it always does in use
  first.app.shutdown();
  const back = { ...settings, profiles: settings.profiles.map((p) => (p.id === 'mix' ? { ...p, tiers: [tier('mix', 0, 'claude-code', 'fake-small'), p.tiers[1]!] } : p)) };
  const second = restart(back);
  assert.equal(second.backend, 'claude-code');
  await Promise.resolve();
  const claudeNow = s.f.claude.sessions.length;
  second.app.handle(second.client, { t: 'send', convId, text: 'Reply with exactly the word BACK' });
  await s.until('the lead starts on Claude Code', () => s.f.claude.sessions.length > claudeNow);
  assert.deepEqual([s.f.claude.sessions.at(-1)!.spec.model, typeof s.f.claude.sessions.at(-1)!.spec.resume], ['fake-small', 'string']);
  second.app.shutdown();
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
  const cwd = copyV021Fixture(dir);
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
  assert.ok(f.codex.sessions.every((x) => x.spec.cwd === cwd));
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
  copyV021Fixture(dir);
  const ids = JSON.parse(readFileSync(join(dir, 'ids.json'), 'utf8')) as Record<'claude' | 'mixed', string>;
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
  // A second chat whose team 0.2.x also switched, then deleted: only the chat's copy of the team says so.
  const mixedFile = join(dir, 'conversations', ids.mixed, 'conversation.json');
  const mixed = JSON.parse(readFileSync(mixedFile, 'utf8')) as { meta: { team: TierSpec[] }; agents: Array<{ info: AgentInfo; sessionId: string | null }> };
  for (const a of mixed.agents) a.info.backend = a.info.parentId === null ? 'claude-code' : 'codex';
  const mixedLead = mixed.agents.find((a) => a.info.parentId === null)!;
  mixedLead.info.model = 'gpt-6-luna';
  Object.assign(mixed.meta.team[0]!, { backend: 'codex', model: 'gpt-6-luna' });
  writeFileSync(mixedFile, JSON.stringify(mixed));
  raw.profiles = raw.profiles.filter((p) => p.id !== 'hand-mixed');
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
  got.length = 0;
  app.handle(client, { t: 'open', convId: ids.mixed });
  const mixedConv = got.find((m) => m.t === 'conversation') as Extract<ServerMsg, { t: 'conversation' }>;
  assert.deepEqual(mixedConv.agents.map((a) => [a.parentId === null ? 'lead' : 'helper', a.backend]), [['lead', 'codex'], ['helper', 'codex']], 'the deleted team\'s lead follows its copy of the level');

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
  app.handle(client, { t: 'send', convId: ids.mixed, text: 'Reply with exactly the word MIXED' });
  await until('the deleted team\'s lead starts fresh on Codex', () => f.codex.sessions.length === 4);
  assert.deepEqual(f.codex.sessions.slice(2).map((x) => [x.spec.model, x.spec.resume ?? null]), [['gpt-6-luna', mixedLead.sessionId], ['gpt-6-luna', null]]);
  assert.ok(f.claude.sessions.every((x) => x.spec.model === 'claude-opus-5-5'), 'Claude Code is never started with a Codex model');
  app.shutdown();
  const saved = JSON.parse(readFileSync(convFile, 'utf8')) as { agents: Array<{ info: AgentInfo }> };
  assert.deepEqual(saved.agents.map((a) => [a.info.parentId === null ? 'lead' : 'helper', a.info.backend]), [['lead', 'codex'], ['helper', 'claude-code']]);
  const savedMixed = JSON.parse(readFileSync(mixedFile, 'utf8')) as { agents: Array<{ info: AgentInfo }> };
  assert.deepEqual(savedMixed.agents.map((a) => a.info.backend), ['codex', 'codex']);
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
