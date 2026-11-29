// Approval answers (docs/plans/0.3.0/approvals-and-folder-check.md): what "don't ask again" covers for
// Claude Code, who may give which answer, and a deny's note, on a Claude Code-like and a Codex-like fake
// (the second's decline carries no reason), with a helper asking. Temporary folders only.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { App, type Client } from '../server/app/app.ts';
import { claudeStanding, describeRule } from '../server/backends/claude/standing.ts';
import { FakeBackend } from '../server/backends/fake/index.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import { answerFor, declineMessage, DECLINED, noteMessage, readNote, REFUSED_CHOICE, REFUSED_STANDING } from '../server/core/approvals.ts';
import { defaultSettings, loadSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import { MAX_DENY_NOTE, type AgentInfo, type ClientMsg, type Item, type PermissionRequest, type ServerMsg, type Settings, type TeamProfile, type TierSpec } from '../shared/protocol.ts';

// ---- Claude Code's suggestions, in plain words ----

test('claude standing: each kind of rule Claude Code suggests is described, or not offered', () => {
  assert.deepEqual(describeRule({ toolName: 'Bash', ruleContent: 'touch a.txt' }), { kind: 'command', text: 'touch a.txt' });
  assert.deepEqual(describeRule({ toolName: 'Bash', ruleContent: 'npm run test:*' }), { kind: 'prefix', text: 'npm run test' });
  assert.equal(describeRule({ toolName: 'Bash', ruleContent: 'git * --force' }), null, 'a pattern Masthead would have to read itself');
  assert.equal(describeRule({ toolName: 'Bash', ruleContent: 'a*:*' }), null);
  assert.equal(describeRule({ toolName: 'Bash' }), null, 'every command is not a "don\'t ask again for this"');
  assert.deepEqual(describeRule({ toolName: 'WebFetch', ruleContent: 'domain:example.com' }), { kind: 'site', text: 'example.com' });
  assert.equal(describeRule({ toolName: 'WebFetch', ruleContent: 'https://example.com/x' }), null);
  assert.deepEqual(describeRule({ toolName: 'Read', ruleContent: '//home/me/notes/**' }), { kind: 'read', text: '/home/me/notes' });
  assert.deepEqual(describeRule({ toolName: 'Edit', ruleContent: '//srv/site/**' }), { kind: 'edit', text: '/srv/site' });
  assert.equal(describeRule({ toolName: 'Read', ruleContent: 'src/**' }), null, 'a relative pattern');
  assert.equal(describeRule({ toolName: 'Read', ruleContent: '//a/*/b/**' }), null);
  assert.deepEqual(describeRule({ toolName: 'mcp__shots__grab' }), { kind: 'tool', text: 'mcp__shots__grab' });
  assert.equal(describeRule({ toolName: 'mcp__shots__grab', ruleContent: 'x' }), null);
});

test('claude standing: only allow rules for this session, with no mode change or added folders', () => {
  // Claude Code 2.1.332's suggestion for `touch a.txt` (facts run, see the plan).
  const touch: PermissionUpdate[] = [
    { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch a.txt' }], behavior: 'allow', destination: 'localSettings' },
    { type: 'addDirectories', directories: ['/w'], destination: 'session' },
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
  ];
  assert.deepEqual(claudeStanding(touch), {
    option: { id: 'session', where: 'session', covers: [{ kind: 'command', text: 'touch a.txt' }] },
    updates: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch a.txt' }], behavior: 'allow', destination: 'session' }],
  });
  // Write and Edit suggest accept-edits, which would apply beyond the current file.
  assert.equal(claudeStanding([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]), null);
  // Never a wider mode, nor deny/ask rules, nor removals.
  assert.equal(claudeStanding([{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }]), null);
  assert.equal(claudeStanding([{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], behavior: 'deny', destination: 'session' }]), null);
  assert.equal(claudeStanding([{ type: 'removeRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], behavior: 'allow', destination: 'session' }]), null);
  assert.equal(claudeStanding([{ type: 'addDirectories', directories: ['/x'], destination: 'session' }]), null);
  // A rule it cannot describe is dropped, the rest kept; nothing describable at all is no offer.
  const mixed = claudeStanding([{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'a * b' }, { toolName: 'WebFetch', ruleContent: 'domain:x.org' }], behavior: 'allow', destination: 'projectSettings' }]);
  assert.deepEqual(mixed?.option.covers, [{ kind: 'site', text: 'x.org' }]);
  assert.equal(mixed?.updates[0]!.destination, 'session');
  assert.equal(claudeStanding([{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }]), null);
  assert.equal(claudeStanding(undefined), null);
  assert.equal(claudeStanding([]), null);
});

// ---- the answer ----

const req = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: 'r', convId: 'c', agentId: 'a', agentName: 'bravo', kind: 'permission', toolName: 'Bash', input: { command: 'ls' }, canAlways: true, ts: 0,
  standing: [{ id: 'thread', where: 'thread', covers: [{ kind: 'command', text: 'ls' }] }, { id: 'rules', where: 'codexRules', covers: [{ kind: 'prefix', text: 'ls' }] }],
  ...over,
});
const msg = (over: Partial<Extract<ClientMsg, { t: 'permission' }>>): Extract<ClientMsg, { t: 'permission' }> => ({ t: 'permission', requestId: 'r', decision: 'allow', ...over });

test('approvals: the note is trimmed and capped, and framed for the agent; no note is the old deny', () => {
  assert.equal(readNote('  use the test folder  '), 'use the test folder');
  assert.equal(readNote(5), '');
  assert.equal(readNote('x'.repeat(MAX_DENY_NOTE + 40)).length, MAX_DENY_NOTE);
  assert.equal([...readNote('😀'.repeat(MAX_DENY_NOTE + 1))].length, MAX_DENY_NOTE, 'counted in characters, never cutting one in half');
  assert.equal(declineMessage(''), DECLINED);
  assert.equal(declineMessage('try ls -a'), 'The person declined this. Instead, they said: try ls -a');
  assert.match(noteMessage('try ls -a'), /^\[The person declined your last request and said what to do instead:\]\n\ntry ls -a$/);
  assert.deepEqual(answerFor(req(), msg({ decision: 'deny', message: '   ' }), undefined), { decision: 'deny', message: DECLINED });
  assert.deepEqual(answerFor(req(), msg({ decision: 'deny' }), 'approve'), { decision: 'deny', message: DECLINED });
});

test('approvals: who may give which answer', () => {
  // Allow once and deny with a note: this computer, a full device and an approve device.
  for (const role of [undefined, 'full', 'approve'] as const) {
    assert.deepEqual(answerFor(req(), msg({}), role), { decision: 'allow' });
    assert.deepEqual(answerFor(req(), msg({ decision: 'deny', message: 'no' }), role), { decision: 'deny', message: declineMessage('no'), note: 'no' });
  }
  // Standing rules need a device allowed to do everything, also a 0.2.x page's bare "always".
  assert.deepEqual(answerFor(req(), msg({ decision: 'always', standing: 'rules' }), 'approve'), { refused: REFUSED_STANDING });
  assert.deepEqual(answerFor(req(), msg({ decision: 'always' }), 'approve'), { refused: REFUSED_STANDING });
  assert.deepEqual(answerFor(req(), msg({ decision: 'always' }), undefined), { decision: 'always', standing: 'thread' }, 'a bare "always" gets the narrowest');
  assert.deepEqual(answerFor(req(), msg({ decision: 'always', standing: 'rules' }), 'full'), { decision: 'always', standing: 'rules' });
  const persistentOnly = req({ standing: req().standing?.slice(1) });
  assert.deepEqual(answerFor(persistentOnly, msg({ decision: 'always' }), 'full'), { decision: 'allow' }, 'a legacy page cannot save a permanent rule');
  assert.deepEqual(answerFor(persistentOnly, msg({ decision: 'always', standing: 'rules' }), 'full'), { decision: 'always', standing: 'rules' });
  assert.deepEqual(answerFor(req(), msg({ decision: 'always', standing: 'everything' }), undefined), { refused: REFUSED_CHOICE });
  // Nothing offered: "always" is an allow once (as before). A server-side request with canAlways but no list (an older backend): passed on.
  assert.deepEqual(answerFor(req({ canAlways: false, standing: undefined }), msg({ decision: 'always' }), 'approve'), { decision: 'allow' });
  assert.deepEqual(answerFor(req({ standing: undefined }), msg({ decision: 'always' }), undefined), { decision: 'always' });
  // Questions: answers kept as strings; skipping is a deny without a note.
  const q = req({ kind: 'question', canAlways: false, standing: undefined });
  assert.deepEqual(answerFor(q, msg({ answers: { a: 'x', b: 5 as never } }), 'approve'), { decision: 'allow', answers: { a: 'x' } });
  assert.deepEqual(answerFor(q, msg({ decision: 'deny', message: 'ignored' }), undefined), { decision: 'deny', message: DECLINED });
});

// ---- through the app, on two fakes ----

const tier = (i: number, backend: string, model: string): TierSpec => ({ id: `mix:${i}`, label: `${backend} ${model}`, backend, model, effort: 'high', max: 2, lean: false, colour: 'blue' });
const mix: TeamProfile = { id: 'mix', label: 'mix', builtIn: false, tiers: [tier(0, 'claude-code', 'fake-large'), tier(1, 'codex', 'fake-small')] };

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mh-approvals-'));
  const claude = new FakeBackend({ id: 'claude-code', label: 'Claude Code', stepMs: 1 });
  const codex = new FakeBackend({ id: 'codex', label: 'Codex', stepMs: 1, caps: { sessionEnv: false, background: false, liveEffort: false, declineReason: false, efforts: ['low', 'medium', 'high'] } });
  const registry = new BackendRegistry({ claude: { path: '/fake/claude', version: '1.0.0' }, codex: false, extra: [claude, codex] });
  await registry.detectAll();
  const base = defaultSettings();
  const settings: Settings = { ...base, defaultCwd: dir, permissionMode: 'default', profiles: [...base.profiles, mix] };
  const app = new App({ store: new Store(join(dir, 'c')), settingsFile: join(dir, 's.json'), settings, registry, scratchRoot: null, usageFile: null });
  const got: ServerMsg[] = [];
  const local: Client = { send: (m) => void got.push(structuredClone(m)) };
  app.connect(local);
  const device = (role: 'approve' | 'full') => {
    const out: Array<Record<string, any>> = [];
    const c: Client = { send: (m) => void out.push(structuredClone(m) as never), role };
    app.connect(c);
    app.handle(c, { t: 'hello', protocol: 2 });
    return { c, out };
  };
  const items = (agentId: string) => {
    const m = new Map<string, Item>();
    for (const x of got) if (x.t === 'item' && x.agentId === agentId) m.set(x.item.id, x.item);
    return [...m.values()];
  };
  const agents = () => {
    const m = new Map<string, AgentInfo>();
    for (const x of got) if (x.t === 'agent') m.set(x.agent.id, x.agent);
    return [...m.values()];
  };
  const pending = () => [...(app as unknown as { pending: Map<string, { request: PermissionRequest }> }).pending.values()].map((p) => p.request);
  const until = async (what: string, cond: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  return { dir, app, got, local, device, items, agents, pending, until, claude, codex };
}

test('approvals (app): "don\'t ask again" reaches the program and is honoured; an approve device is refused it and the card stays', async () => {
  const s = await setup();
  s.app.handle(s.local, { t: 'send', convId: null, profile: 'mix', text: 'Run the shell command `ls`' });
  await s.until('card', () => s.pending().length === 1);
  const card = s.pending()[0]!;
  assert.deepEqual(card.standing, [{ id: 'session', where: 'session', covers: [{ kind: 'command', text: 'ls' }] }]);
  const approver = s.device('approve');
  for (const incomplete of [{}, { decision: null }, { decision: 'alow' }]) {
    s.app.handle(approver.c, { t: 'permission', requestId: card.id, ...incomplete });
    assert.equal(approver.out.at(-1)?.code, 'refused');
    assert.equal(s.pending()[0]?.id, card.id, 'invalid decisions leave the approval unanswered');
  }
  s.app.handle(approver.c, { t: 'permission', requestId: card.id, decision: 'always' });
  assert.equal(approver.out.at(-1)?.code, 'refused');
  assert.equal(s.pending().length, 1, 'still open');
  const full = s.device('full');
  s.app.handle(full.c, { t: 'permission', requestId: card.id, decision: 'always', standing: 'session' });
  const lead = s.agents().find((a) => a.tier === 'mix:0')!;
  await s.until('ran', () => s.items(lead.id).some((i) => i.kind === 'text' && /always allowed/.test(i.text)));
  s.app.handle(s.local, { t: 'send', convId: card.convId, text: 'Run the shell command `ls`' });
  await s.until('ran again', () => s.items(lead.id).some((i) => i.kind === 'text' && /not asked again/.test(i.text)));
  assert.equal(s.pending().length, 0);
  s.app.shutdown();
});

test('approvals (app): a deny note is shown once in the chat; Claude Code gets it as the reason, a Codex helper as the person\'s message, with no second entry', async () => {
  const s = await setup();
  // The lead (Claude Code-like) asks.
  s.app.handle(s.local, { t: 'send', convId: null, profile: 'mix', text: 'Run the shell command `rm -rf build`' });
  await s.until('lead card', () => s.pending().length === 1);
  const approver = s.device('approve');
  s.app.handle(approver.c, { t: 'permission', requestId: s.pending()[0]!.id, decision: 'deny', message: '  Delete only build/tmp.  ' });
  const lead = s.agents().find((a) => a.tier === 'mix:0')!;
  await s.until('lead denied', () => s.items(lead.id).some((i) => i.kind === 'text' && i.text === 'Permission denied.'));
  const leadItems = s.items(lead.id);
  assert.deepEqual(leadItems.filter((i) => i.kind === 'notice').map((i) => (i as { text: string }).text), ['You declined and said: “Delete only build/tmp.”']);
  const tool = leadItems.find((i) => i.kind === 'tool') as { result?: string };
  assert.equal(tool.result, 'The person declined this. Instead, they said: Delete only build/tmp.');
  assert.equal(s.claude.sessions[0]!.received.length, 1, 'no extra message to a program that has the reason');
  // A helper on the Codex-like program asks.
  const conv = s.got.find((m) => m.t === 'created') as { convId: string };
  s.app.handle(s.local, { t: 'send', convId: conv.convId, text: `Call the tool spawn_agent with input ${JSON.stringify({ title: 'Cleaner', task: 'Run the shell command `rm -rf dist`' })}` });
  await s.until('helper card', () => s.pending().some((p) => p.agentId !== lead.id));
  const card = s.pending().find((p) => p.agentId !== lead.id)!;
  const helper = s.codex.sessions[0]!;
  const send = helper.send.bind(helper);
  let acknowledge: () => void = () => {};
  const steering = new Promise<void>((resolve) => { acknowledge = resolve; });
  helper.send = async (id, content) => {
    send(id, content);
    await steering;
  };
  s.app.handle(s.local, { t: 'permission', requestId: card.id, decision: 'deny', message: 'Leave dist alone; clean build instead.' });
  await s.until('note delivered', () => helper.received.some((m) => typeof m.content === 'string' && m.content.includes('Leave dist alone')));
  assert.equal(s.items(card.agentId).some((i) => i.kind === 'tool' && i.done), false, 'decline waits for the steer result');
  acknowledge();
  await s.until('decline handled', () => s.items(card.agentId).some((i) => i.kind === 'tool' && i.done));
  assert.equal(helper.received.find((m) => typeof m.content === 'string' && m.content.includes('Leave dist alone'))!.content, noteMessage('Leave dist alone; clean build instead.'));
  await s.until('helper notice', () => s.items(card.agentId).some((i) => i.kind === 'notice'));
  const helperItems = s.items(card.agentId);
  assert.deepEqual(helperItems.filter((i) => i.kind === 'notice').map((i) => (i as { text: string }).text), ['You declined and said: “Leave dist alone; clean build instead.”']);
  assert.equal(helperItems.filter((i) => i.kind === 'user').length, 0, 'not also an ordinary message in the chat');
  assert.equal((helperItems.find((i) => i.kind === 'tool') as { result?: string }).result, 'Denied.', 'Codex itself never sees a reason');
  s.app.shutdown();
});

test('approvals (app): a 0.2.1 page still allows, denies and uses its "Allow for this session" (the narrowest rule); unknown fields are extra', async () => {
  const s = await setup();
  const got: ServerMsg[] = [];
  const page: Client = { send: (m) => void got.push(structuredClone(m)) };
  s.app.connect(page);
  // What 0.2.1's page sends (web/src/lib/store.svelte.ts there): hello, then { t, requestId, decision, answers }.
  s.app.handle(page, { t: 'hello', protocol: 2, caps: ['drafts-delta', 'items-paging', 'blobs', 'resync'] });
  const run = async (command: string, decision: 'allow' | 'deny' | 'always') => {
    const before = s.pending().length;
    if (!s.got.some((m) => m.t === 'created')) s.app.handle(s.local, { t: 'send', convId: null, profile: 'mix', text: `Run the shell command \`${command}\`` });
    else s.app.handle(s.local, { t: 'send', convId: (s.got.find((m) => m.t === 'created') as { convId: string }).convId, text: `Run the shell command \`${command}\`` });
    await s.until('card', () => s.pending().length === before + 1);
    const card = s.pending().at(-1)!;
    // The request 0.2.1 reads: every field it knew is there, unchanged.
    for (const k of ['id', 'convId', 'agentId', 'agentName', 'kind', 'toolName', 'input', 'canAlways', 'ts']) assert.ok(k in card, k);
    s.app.handle(page, { t: 'permission', requestId: card.id, decision, answers: undefined } as never);
    await s.until('answered', () => !s.pending().some((p) => p.id === card.id));
  };
  const lead = () => s.agents().find((a) => a.tier === 'mix:0')!;
  await run('ls', 'allow');
  await s.until('allowed', () => s.items(lead().id).some((i) => i.kind === 'text' && i.text === 'Ran ls.'));
  await run('rm x', 'deny');
  await s.until('denied', () => s.items(lead().id).some((i) => i.kind === 'text' && i.text === 'Permission denied.'));
  assert.equal(s.items(lead().id).filter((i) => i.kind === 'notice').length, 0, 'a deny without a note shows nothing new');
  await run('pwd', 'always');
  await s.until('always', () => s.items(lead().id).some((i) => i.kind === 'text' && i.text === 'Ran pwd (always allowed).'));
  assert.equal(got.some((m) => m.t === 'error'), false);
  s.app.shutdown();
});

test('approvals (0.2.1 data): a chat written by 0.2.1 offers "don\'t ask again" in plain words and takes a deny note; it is saved in the same format', async () => {
  const fixtures = join(import.meta.dirname, 'fixtures', 'v0.2.1');
  const dir = mkdtempSync(join(tmpdir(), 'mh-approvals-v021-'));
  cpSync(fixtures, dir, { recursive: true });
  const ids = JSON.parse(readFileSync(join(dir, 'ids.json'), 'utf8')) as Record<'claude', string>;
  const claude = new FakeBackend({ id: 'claude-code', label: 'Claude Code', stepMs: 1 });
  const codex = new FakeBackend({ id: 'codex', label: 'Codex', stepMs: 1, caps: { declineReason: false } });
  const registry = new BackendRegistry({ claude: { path: '/fake/claude', version: '1.0.0' }, codex: false, extra: [claude, codex] });
  await registry.detectAll();
  const settings = { ...loadSettings(join(dir, 'settings.json')), permissionMode: 'default' as const };
  const app = new App({ store: new Store(join(dir, 'conversations')), settingsFile: join(dir, 'settings.json'), settings, registry, scratchRoot: null, usageFile: null });
  const got: ServerMsg[] = [];
  const client: Client = { send: (m) => void got.push(structuredClone(m)) };
  app.connect(client);
  const pending = () => [...(app as unknown as { pending: Map<string, { request: PermissionRequest }> }).pending.values()].map((p) => p.request);
  const until = async (what: string, cond: () => boolean) => {
    const end = Date.now() + 4000;
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  app.handle(client, { t: 'send', convId: ids.claude, text: 'Run the shell command `make clean`' });
  await until('card', () => pending().length === 1);
  assert.deepEqual(pending()[0]!.standing?.[0]?.covers, [{ kind: 'command', text: 'make clean' }]);
  const leadId = pending()[0]!.agentId;
  app.handle(client, { t: 'permission', requestId: pending()[0]!.id, decision: 'deny', message: 'Run make test instead.' });
  await until('denied', () => app.readItems(ids.claude, leadId).some((i) => i.kind === 'notice' && i.text === 'You declined and said: “Run make test instead.”'));
  app.shutdown();
  const saved = JSON.parse(readFileSync(join(dir, 'conversations', ids.claude, 'conversation.json'), 'utf8')) as { format: number };
  assert.equal(saved.format, 2);
});
