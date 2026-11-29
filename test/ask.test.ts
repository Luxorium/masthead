// The lead's questions to the person (ask_person, docs/plans/0.3.0/answer-choices.md): the tool, the
// card, answering, closing, the notes the lead gets, a restart, the roles, and loading 0.2.1 data.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { App, type Client } from '../server/app/app.ts';
import { BackendRegistry } from '../server/backends/registry.ts';
import { ClaudeBackend, DISALLOWED } from '../server/backends/claude/session.ts';
import { FakeBackend } from '../server/backends/fake/index.ts';
import { zodShape } from '../server/backends/claude/mcp.ts';
import { ASK_CLOSED, ASK_SHOWN, ASK_STILL_OPEN, answerMessage, askToolDef, readOpenAsk, readQuestions } from '../server/core/ask.ts';
import type { Conversation } from '../server/core/conversation.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import { isAskTool, type Item, type PermissionRequest, type TeamProfile, type TierSpec } from '../shared/protocol.ts';
import { copyV021Fixture } from './workdir.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await sleep(5);
  }
}

function setup(dir = mkdtempSync(join(tmpdir(), 'mh-ask-'))) {
  const store = new Store(join(dir, 'conversations'));
  const registry = new BackendRegistry({ env: { MASTHEAD_BACKEND: 'fake', MASTHEAD_ALLOW_FAKE: '1', MASTHEAD_FAKE_STEP_MS: '1' } });
  const app = new App({ store, settingsFile: join(dir, 's.json'), settings: defaultSettings(), registry, scratchRoot: null, usageFile: null });
  const got: Array<Record<string, any>> = [];
  const local: Client = { send: (m) => void got.push(JSON.parse(JSON.stringify(m))) };
  app.connect(local);
  const convs = (app as unknown as { conversations: Map<string, Conversation> }).conversations;
  const pending = () => [...(app as unknown as { pending: Map<string, { request: PermissionRequest }> }).pending.values()].map((p) => p.request);
  const items = (convId: string, agentId: string): Item[] => app.readItems(convId, agentId);
  /** Starts a conversation with `text` and waits for the lead to finish its turn. */
  async function start(text: string): Promise<Conversation> {
    const ref = `r${got.length}`;
    app.handle(local, { t: 'send', convId: null, cwd: dir, text, ref });
    await until('created', () => got.some((m) => m.t === 'created' && m.ref === ref));
    const conv = convs.get(got.find((m) => m.t === 'created' && m.ref === ref)!.convId)!;
    await until('lead answered', () => !conv.busy() && items(conv.meta.id, conv.lead.id).some((i) => i.kind === 'text'));
    return conv;
  }
  async function say(conv: Conversation, text: string): Promise<void> {
    const before = items(conv.meta.id, conv.lead.id).length;
    app.handle(local, { t: 'send', convId: conv.meta.id, text });
    await until('lead answered', () => !conv.busy() && items(conv.meta.id, conv.lead.id).length > before + 1);
  }
  const lastText = (conv: Conversation) => items(conv.meta.id, conv.lead.id).filter((i) => i.kind === 'text').at(-1) as { text: string } | undefined;
  return { app, store, got, local, convs, pending, items, start, say, lastText, dir };
}

test('ask: the tool is the lead\'s only, Claude Code\'s own question tool is off for everyone, and the schema reaches zod', async () => {
  const { app, start } = setup();
  const conv = await start('Reply with exactly the word HI');
  assert.ok(conv.tools(conv.lead).some((t) => t.name === 'ask_person'));
  conv.spawn(conv.lead, 'Helper', 'Reply with exactly the word OK', undefined);
  const helper = [...conv.agents.values()].find((a) => a !== conv.lead)!;
  assert.ok(!conv.tools(helper).some((t) => t.name === 'ask_person'), 'helpers ask the lead instead');
  assert.equal(conv.ask(helper, [{ question: 'Q?', options: [{ label: 'a' }, { label: 'b' }] }]), 'Error: only the lead can ask the person.');
  assert.ok(DISALLOWED.includes('AskUserQuestion'));
  // Claude Code gets the questions' real shape, not "any".
  const shape = z.object(zodShape(askToolDef(() => '').input));
  assert.ok(shape.safeParse({ questions: [{ question: 'Q?', options: [{ label: 'a' }, { label: 'b', description: 'd' }], multiSelect: true }] }).success);
  assert.ok(!shape.safeParse({ questions: [{ question: 'Q?', options: [{ label: 'a' }] }] }).success, 'two options at least');
  assert.ok(!shape.safeParse({ questions: 'Q?' }).success);
  assert.ok(isAskTool('ask_person') && isAskTool('mcp__masthead__ask_person') && !isAskTool('AskUserQuestion'));
  app.shutdown();
});

test('ask: what the model sends is checked, and the answer reads as one line per question', () => {
  assert.match(readQuestions([]) as string, /one to four/);
  assert.match(readQuestions([{ question: 'Q?', options: [{ label: 'a' }] }]) as string, /2 to 6 options/);
  assert.match(readQuestions([{ question: 'Q?', options: [{ label: 'a' }, { label: 'a' }] }]) as string, /same label/);
  assert.match(readQuestions([1, 2, 3, 4, 5]) as string, /at most 4/);
  assert.match(readQuestions([{ question: 'Q?', options: [{ label: 'a' }, { label: 'b' }] }, { question: 'Q?', options: [{ label: 'a' }, { label: 'b' }] }]) as string, /same text/);
  assert.deepEqual(readQuestions([{ question: ' Q? ', options: [{ label: 'a', description: '' }, { label: 'b', description: 'B', extra: 1 }], multiSelect: 'yes' }]), [
    { question: 'Q?', options: [{ label: 'a' }, { label: 'b', description: 'B' }] },
  ]);
  const asked = readQuestions([
    { question: 'Which colour?', options: [{ label: 'Teal' }, { label: 'Red' }] },
    { question: 'Which sizes?', options: [{ label: 'S' }, { label: 'M' }], multiSelect: true },
  ]) as never;
  assert.deepEqual(answerMessage(asked, { 'Which colour?': 'Teal', 'Which sizes?': 'S, M, and XL please', other: 'x' }), {
    text: 'Which colour? → Teal\nWhich sizes? → S, M, and XL please',
    answers: [{ question: 'Which colour?', answer: 'Teal' }, { question: 'Which sizes?', answer: 'S, M, and XL please' }],
  });
  assert.equal(answerMessage(asked, { 'Which colour?': 7 }).text, 'Which colour? → (no answer)\nWhich sizes? → (no answer)');
  assert.equal(readOpenAsk({ id: 'q', agentId: 'other', questions: asked }, 'lead'), null, 'only the lead\'s');
  assert.equal(readOpenAsk({ id: 'q', agentId: 'lead', questions: [] }, 'lead'), null);
});

test('ask: the card opens, the lead is idle meanwhile, and a click goes to the lead as the person\'s message', async () => {
  const { app, got, pending, items, start, lastText } = setup();
  const conv = await start('Pick one [[ask]]');
  const card = got.find((m) => m.t === 'permission_request')?.request as PermissionRequest;
  assert.ok(card, 'a question card');
  assert.equal(card.kind, 'question');
  assert.equal(card.toolName, 'ask_person');
  assert.equal(card.agentName, 'alpha');
  assert.deepEqual(card.questions?.[0]?.options.map((o) => o.label), ['Teal', 'Red', 'Amber']);
  const tool = items(conv.meta.id, conv.lead.id).find((i) => i.kind === 'tool') as Extract<Item, { kind: 'tool' }>;
  assert.ok(isAskTool(tool.name), tool.name);
  assert.equal(tool.result, ASK_SHOWN);
  // Only waiting on the person: nothing is working, so nothing keeps the computer awake.
  assert.equal(conv.busy(), false);
  assert.equal(app.workingCount(), 0);
  assert.equal(conv.lead.status, 'idle');
  got.length = 0;
  app.handle({ send: () => {} } as Client, { t: 'permission', requestId: card.id, decision: 'allow', answers: { 'Which colour?': 'Teal' } });
  assert.ok(got.some((m) => m.t === 'permission_resolved' && m.requestId === card.id), 'every tab drops the card');
  assert.equal(pending().length, 0);
  await until('the lead replied', () => lastText(conv)?.text.startsWith('Fake reply: Which colour?') === true);
  const answer = items(conv.meta.id, conv.lead.id).filter((i) => i.kind === 'user').at(-1) as Extract<Item, { kind: 'user' }>;
  assert.equal(answer.text, 'Which colour? → Teal');
  assert.deepEqual(answer.answers, [{ question: 'Which colour?', answer: 'Teal' }]);
  assert.equal(lastText(conv)!.text, 'Fake reply: Which colour? → Teal');
  // A second answer to the same card (another tab) is ignored.
  app.handle({ send: () => {} } as Client, { t: 'permission', requestId: card.id, decision: 'allow', answers: { 'Which colour?': 'Red' } });
  await sleep(30);
  assert.equal(items(conv.meta.id, conv.lead.id).filter((i) => i.kind === 'user').length, 2);
  app.shutdown();
});

test('ask: a typed answer reaches the lead while the turn that asked is still running', async (t) => {
  const { app, convs, items, start, lastText } = setup();
  t.after(() => app.shutdown());
  let answeredDuringTurn = false;
  const responder: Client = {
    send(msg) {
      if (msg.t !== 'permission_request' || !isAskTool(msg.request.toolName)) return;
      const { id, convId } = msg.request;
      // Simulate the answer arriving before the fake finishes emitting its "I asked you" turn.
      queueMicrotask(() => {
        answeredDuringTurn = convs.get(convId)!.lead.busy;
        app.handle(responder, { t: 'permission', requestId: id, decision: 'allow', answers: { 'Which colour?': 'Green, please' } });
      });
    },
  };
  app.connect(responder);
  const conv = await start('[[ask]]');
  assert.equal(answeredDuringTurn, true);
  const answer = items(conv.meta.id, conv.lead.id).find((i) => i.kind === 'user' && i.answers?.length);
  assert.equal(answer?.kind, 'user');
  assert.equal(answer.text, 'Which colour? → Green, please');
  assert.match(lastText(conv)?.text ?? '', /Fake reply: Which colour\? → Green, please/);
});

test('ask: question text can match a property on Object.prototype', async (t) => {
  const { app, local, pending, items, start } = setup();
  t.after(() => app.shutdown());
  const conv = await start('Reply with exactly the word HI');
  const options = [{ label: 'Teal' }, { label: 'Red' }];
  conv.ask(conv.lead, [{ question: 'constructor', options }, { question: '__proto__', options }]);
  const card = pending()[0]!;
  app.handle(local, { t: 'permission', requestId: card.id, decision: 'allow', answers: { constructor: 'Teal', ['__proto__']: 'Red' } });
  const answer = items(conv.meta.id, conv.lead.id).at(-1);
  assert.equal(answer?.kind, 'user');
  assert.equal(answer.text, 'constructor → Teal\n__proto__ → Red');
});

test('ask: several questions with multi-select and typed text', async () => {
  const { app, pending, items, start } = setup();
  const conv = await start('[[ask-several]]');
  const card = pending()[0]!;
  assert.equal(card.questions?.length, 2);
  assert.equal(card.questions?.[1]?.multiSelect, true);
  app.handle({ send: () => {} } as Client, { t: 'permission', requestId: card.id, decision: 'allow', answers: { 'Which colour?': 'Violet, if we can', 'Which sizes?': 'Small, Large' } });
  await until('answered', () => items(conv.meta.id, conv.lead.id).some((i) => i.kind === 'user' && !!i.answers));
  const answer = items(conv.meta.id, conv.lead.id).find((i) => i.kind === 'user' && !!i.answers) as Extract<Item, { kind: 'user' }>;
  assert.equal(answer.text, 'Which colour? → Violet, if we can\nWhich sizes? → Small, Large');
  app.shutdown();
});

test('ask: dismissing starts no turn; the next report tells the lead once, and a report while it is open says so', async () => {
  const { app, pending, items, start, lastText } = setup();
  const conv = await start('[[ask]]');
  // Still open: a helper's report wakes the lead and says the question is open.
  conv.spawn(conv.lead, 'Helper', 'Reply with exactly the word ONE', undefined);
  await until('report handled', () => lastText(conv)?.text.startsWith('Fake reply: [Your question') === true && !conv.busy());
  assert.equal(lastText(conv)!.text, `Fake reply: ${ASK_STILL_OPEN}`);
  assert.equal(pending().length, 1, 'the card stays');
  const turns = conv.lead.info.usage.turns;
  app.handle({ send: () => {} } as Client, { t: 'permission', requestId: pending()[0]!.id, decision: 'deny' });
  assert.equal(pending().length, 0);
  await sleep(40);
  assert.equal(conv.lead.info.usage.turns, turns, 'no turn for a dismissal');
  assert.equal(conv.busy(), false);
  const notice = items(conv.meta.id, conv.lead.id).at(-1) as Extract<Item, { kind: 'notice' }>;
  assert.equal(notice.text, 'You closed the question without answering.');
  assert.equal(conv.toStored().askDismissed, true, 'saved, so a restart still tells it');
  conv.spawn(conv.lead, 'Helper two', 'Reply with exactly the word TWO', undefined);
  await until('second report', () => lastText(conv)?.text === `Fake reply: ${ASK_CLOSED}` && !conv.busy());
  assert.equal(conv.toStored().askDismissed, undefined);
  conv.spawn(conv.lead, 'Helper three', 'Reply with exactly the word THREE', undefined);
  await until('third report', () => !!lastText(conv)?.text.startsWith('Fake reply: <agent-report') && !conv.busy());
  app.shutdown();
});

test('ask: the person writing instead closes it with no note; a new question replaces the open one', async () => {
  const { app, got, pending, start, say, lastText } = setup();
  const conv = await start('[[ask]]');
  const first = pending()[0]!;
  await say(conv, 'again [[ask-several]]');
  assert.ok(got.some((m) => m.t === 'permission_resolved' && m.requestId === first.id), 'the person wrote: the old card goes');
  assert.equal(pending().length, 1);
  assert.equal(pending()[0]!.questions?.length, 2);
  // The lead asks again in one turn: the new card replaces the old.
  const second = pending()[0]!;
  conv.ask(conv.lead, [{ question: 'Go on?', options: [{ label: 'Yes' }, { label: 'No' }] }]);
  assert.ok(got.some((m) => m.t === 'permission_resolved' && m.requestId === second.id));
  assert.deepEqual(pending().map((p) => p.questions?.[0]?.question), ['Go on?']);
  await say(conv, 'Reply with exactly the word FINE');
  assert.equal(pending().length, 0);
  assert.equal(lastText(conv)!.text, 'FINE', 'no note: the person answered in their own words');
  app.shutdown();
});

test('ask: stopping keeps it; a restart brings the card back and its answer reaches the lead', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-ask-'));
  const one = setup(dir);
  const conv = await one.start('[[ask]]');
  const id = one.pending()[0]!.id;
  one.app.handle(one.local, { t: 'stop_all', convId: conv.meta.id });
  one.app.cancelPermissions(conv.lead.id);
  assert.equal(one.pending().length, 1, 'stop and cancel leave the question');
  one.app.shutdown();
  assert.ok(!one.got.some((m) => m.t === 'permission_resolved' && m.requestId === id), 'shutting down does not deny it');
  const saved = JSON.parse(readFileSync(join(dir, 'conversations', conv.meta.id, 'conversation.json'), 'utf8'));
  assert.equal(saved.format, 2, 'format 2: the field is optional');
  assert.equal(saved.ask.id, id);

  const two = setup(dir);
  // The start's own work (afterRestart) runs before anyone can click.
  await sleep(0);
  const state = (two.got.find((m) => m.t === 'state')?.state ?? two.app.state(two.local)) as { pending: PermissionRequest[] };
  assert.deepEqual(state.pending.map((p) => [p.id, p.toolName]), [[id, 'ask_person']]);
  const conv2 = two.convs.get(conv.meta.id)!;
  two.app.handle(two.local, { t: 'permission', requestId: id, decision: 'allow', answers: { 'Which colour?': 'Red' } });
  // The fake backend's sessions do not outlive its process, so the lead also hears it starts afresh.
  await until('answered after the restart', () => two.lastText(conv2)?.text.endsWith('Fake reply: Which colour? → Red') === true);
  two.app.shutdown();
});

test('ask: a read device cannot answer, an approve device can; every tab and chat sees its own card', async () => {
  const { app, got, local, pending, start, lastText } = setup();
  const a = await start('[[ask]]');
  const b = await start('[[ask-several]]');
  const summaries = (app.state({ send: () => {}, role: 'read' } as Client) as unknown as { pending: PermissionRequest[] }).pending;
  assert.deepEqual(new Set(summaries.map((p) => p.convId)), new Set([a.meta.id, b.meta.id]), 'one card per chat, for its badge');
  const device = (role: 'approve' | 'read') => {
    const out: Array<Record<string, any>> = [];
    const c: Client = { send: (m) => void out.push(JSON.parse(JSON.stringify(m))), role };
    app.connect(c);
    app.handle(c, { t: 'hello', protocol: 2 });
    app.handle(c, { t: 'subscribe', convId: a.meta.id });
    return { c, out };
  };
  const reader = device('read');
  const approver = device('approve');
  const cardA = pending().find((p) => p.convId === a.meta.id)!;
  reader.out.length = 0;
  app.handle(reader.c, { t: 'permission', requestId: cardA.id, decision: 'allow', answers: { 'Which colour?': 'Red' } });
  assert.equal(reader.out[0]?.code, 'refused');
  assert.equal(pending().length, 2);
  got.length = 0;
  app.handle(approver.c, { t: 'permission', requestId: cardA.id, decision: 'allow', answers: { 'Which colour?': 'Amber' } });
  assert.ok(got.some((m) => m.t === 'permission_resolved' && m.requestId === cardA.id), 'the local tab drops it too');
  assert.ok(reader.out.some((m) => m.t === 'permission_resolved' && m.requestId === cardA.id), 'and the read device');
  await until('answered', () => lastText(a)?.text === 'Fake reply: Which colour? → Amber');
  assert.deepEqual(pending().map((p) => p.convId), [b.meta.id]);
  // Deleting a chat removes its card.
  app.handle(local, { t: 'delete', convId: b.meta.id });
  assert.equal(pending().length, 0);
  app.shutdown();
});

test('ask: a real 0.2.1 conversation loads unchanged and can ask', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-ask-'));
  copyV021Fixture(dir);
  // The fixture is shared with test/mixed-team.test.ts; this test uses its "question" conversation.
  const id = (JSON.parse(readFileSync(join(dir, 'ids.json'), 'utf8')) as { question: string }).question;
  const { app, convs, pending, items, say, lastText } = setup(dir);
  const conv = convs.get(id)!;
  assert.ok(conv, 'loaded');
  assert.equal(conv.agents.size, 2);
  assert.equal(pending().length, 0, 'no open question in 0.2.1 data');
  const old = items(id, conv.lead.id);
  assert.ok(old.some((i) => i.kind === 'tool' && i.name === 'AskUserQuestion' && i.result === 'teal'), "0.2.1's own question card answer is still there");
  assert.equal(conv.toStored().ask, undefined);
  await say(conv, 'Now choose [[ask]]');
  assert.equal(pending().length, 1);
  app.handle({ send: () => {} } as Client, { t: 'permission', requestId: pending()[0]!.id, decision: 'allow', answers: { 'Which colour?': 'Teal' } });
  await until('answered', () => lastText(conv)?.text === 'Fake reply: Which colour? → Teal');
  app.shutdown();
});

test('ask: in mixed teams only the lead gets ask_person, on whichever program it runs; Claude Code\'s own question tool is off for all', async () => {
  // Two scripted fakes stand in for Claude Code and Codex (as in test/mixed-team.test.ts).
  const dir = mkdtempSync(join(tmpdir(), 'mh-ask-mixed-'));
  const claude = new FakeBackend({ id: 'claude-code', label: 'Claude Code', stepMs: 1 });
  const codex = new FakeBackend({ id: 'codex', label: 'Codex', stepMs: 1, caps: { sessionEnv: false, background: false, liveEffort: false, efforts: ['low', 'medium', 'high'] } });
  const registry = new BackendRegistry({ claude: { path: '/fake/claude', version: '1.0.0' }, codex: false, extra: [claude, codex] });
  await registry.detectAll();
  const level = (team: string, i: number, backend: string, model: string): TierSpec => ({ id: `${team}:${i}`, label: `${backend} ${model}`, backend, model, effort: 'high', max: 2, lean: false, colour: 'blue' });
  const base = defaultSettings();
  const profiles: TeamProfile[] = [
    { id: 'mix', label: 'mix', builtIn: false, tiers: [level('mix', 0, 'claude-code', 'fake-large'), level('mix', 1, 'codex', 'fake-small')] },
    { id: 'rev', label: 'rev', builtIn: false, tiers: [level('rev', 0, 'codex', 'fake-small'), level('rev', 1, 'claude-code', 'fake-large')] },
  ];
  const app = new App({ store: new Store(join(dir, 'c')), settingsFile: join(dir, 's.json'), settings: { ...base, defaultCwd: dir, profiles: [...base.profiles, ...profiles] }, registry, scratchRoot: null, usageFile: null });
  const got: Array<Record<string, any>> = [];
  const client: Client = { send: (m) => void got.push(JSON.parse(JSON.stringify(m))) };
  app.connect(client);
  const convs = (app as unknown as { conversations: Map<string, Conversation> }).conversations;
  const spawn = `Call the tool spawn_agent with input ${JSON.stringify({ title: 'helper', task: 'Reply with exactly the word OK' })}`;
  for (const [profile, leadOn, helperOn] of [['mix', claude, codex], ['rev', codex, claude]] as const) {
    const ref = `r-${profile}`;
    app.handle(client, { t: 'send', convId: null, cwd: dir, profile, text: spawn, ref });
    await until('created', () => got.some((m) => m.t === 'created' && m.ref === ref));
    const conv = convs.get(got.find((m) => m.t === 'created' && m.ref === ref)!.convId)!;
    await until('the helper reported', () => conv.agents.size === 2 && !conv.busy() && app.readItems(conv.meta.id, conv.lead.id).filter((i) => i.kind === 'text').length >= 2);
    const leadSpec = leadOn.sessions.at(-1)!.spec;
    const helperSpec = helperOn.sessions.at(-1)!.spec;
    assert.ok(leadSpec.tools.some((t) => t.name === 'ask_person') && leadSpec.canAskPerson, `${profile}: the lead (${leadOn.id}) has ask_person`);
    assert.ok(!helperSpec.tools.some((t) => t.name === 'ask_person') && !helperSpec.canAskPerson, `${profile}: the helper (${helperOn.id}) does not`);
    // The lead asks on its own program; the answer comes back to it.
    app.handle(client, { t: 'send', convId: conv.meta.id, text: '[[ask]]' });
    await until('a card', () => got.some((m) => m.t === 'permission_request' && m.request.convId === conv.meta.id && m.request.toolName === 'ask_person'));
    const card = got.find((m) => m.t === 'permission_request' && m.request.convId === conv.meta.id)!.request as PermissionRequest;
    await until('lead idle', () => !conv.busy());
    app.handle(client, { t: 'permission', requestId: card.id, decision: 'allow', answers: { 'Which colour?': 'Teal' } });
    await until('answered', () => app.readItems(conv.meta.id, conv.lead.id).some((i) => i.kind === 'text' && i.text === 'Fake reply: Which colour? → Teal'));
  }
  app.shutdown();

  // A real Claude Code session (its query replaced): AskUserQuestion is disallowed for the lead too.
  const options: Array<{ disallowedTools?: string[] }> = [];
  const backend = new ClaudeBackend({
    path: '/usr/bin/false',
    query: (({ options: o }: { options: { disallowedTools?: string[] } }) => {
      options.push(o);
      return { async *[Symbol.asyncIterator]() {}, close() {}, interrupt: async () => {} };
    }) as never,
  });
  const ev = new Proxy({}, { get: () => () => {} }) as never;
  for (const canAskPerson of [true, false]) backend.open({ model: 'm', effort: 'low', cwd: dir, instructions: '', tools: [], canAskPerson, permissionMode: 'bypassPermissions', lean: false, env: {} }, ev).close('now');
  assert.deepEqual(options.map((o) => o.disallowedTools?.includes('AskUserQuestion')), [true, true]);
});
