import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentInfo, ConversationMeta, Item, PermissionRequest, TeamProfile } from '../shared/protocol.ts';
import type { BackendStatusV2, ClientMsgV2, ServerMsgV2 } from '../shared/protocol-v2.ts';
import { TerminalSession } from '../server/terminal/session.js';

const conv = (id: string, updatedAt: number): ConversationMeta => ({
  id, title: `Chat ${id}`, cwd: '/work', createdAt: 1, updatedAt, leadId: `lead-${id}`,
});

const agent = (convId: string, id = `lead-${convId}`): AgentInfo => ({
  id, convId, name: 'alpha', tier: 'lead', parentId: null, title: '', task: '', status: 'idle',
  effort: 'low', model: 'claude-haiku-5-5', createdAt: 1,
  usage: { context: 0, contextMax: 100_000, output: 0, costUsd: 0, turns: 0 },
} as AgentInfo);

const ask = (convId: string, id = 'ask-1'): PermissionRequest => ({
  id, convId, agentId: `lead-${convId}`, agentName: 'alpha', kind: 'question', toolName: 'ask_person',
  input: { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] },
  questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }], canAlways: false, ts: 5,
});

const text = (id: string, ts: number, value: string): Item => ({ id, ts, kind: 'text', text: value });

function harness() {
  const sent: ClientMsgV2[] = [];
  const session = new TerminalSession((msg) => sent.push(structuredClone(msg)));
  const receive = (msg: ServerMsgV2 | Record<string, unknown>) => session.receive(msg as never);
  const helloState = (conversations: ConversationMeta[], pending: unknown[] = [], epoch = 'epoch-1') => receive({
    t: 'state', protocol: 2, epoch,
    state: { version: 'test', conversations, pending, settings: {}, home: '/home/test', usage: [], claude: { path: null, version: null } },
  } as ServerMsgV2);
  const snapshot = (meta: ConversationMeta, agents: AgentInfo[], pending: PermissionRequest[] = [], seq = 0) => receive({
    t: 'conversation', conv: meta, agents, pending, drafts: {}, lastItemIds: {}, seq,
  } as ServerMsgV2);
  return { session, sent, receive, helloState, snapshot };
}

test('terminal session: cold start negotiates V2, stays empty, and /resume subscribes before loading its lead page', () => {
  const { session, sent, helloState, snapshot, receive } = harness();
  const newest = conv('newest', 20);
  const older = conv('older', 10);

  session.start();
  assert.equal(sent[0]?.t, 'hello');
  assert.equal((sent[0] as Extract<ClientMsgV2, { t: 'hello' }>).protocol, 2);

  helloState([newest, older], [{ id: 'ask-newest', convId: 'newest', agentName: 'alpha', kind: 'question' }]);
  assert.equal(session.state.ready, true);
  assert.equal(session.state.convId, null, 'startup never silently resumes a saved conversation');
  assert.equal(sent.length, 1, 'the initial state alone does not subscribe');

  session.selectConversation('newest');
  assert.equal(session.state.convId, 'newest', 'the user explicitly resumes the latest chat');
  assert.deepEqual(sent.at(-1), { t: 'subscribe', convId: 'newest' });

  snapshot(newest, [agent('newest')], [], 7);
  const request = sent.at(-1) as Record<string, unknown>;
  assert.equal(request.t, 'items');
  assert.equal(request.convId, 'newest');
  assert.equal(request.agentId, 'lead-newest');

  const page = [text('i1', 1, 'hello'), text('i2', 2, 'world')];
  receive({ t: 'items', convId: 'newest', agentId: 'lead-newest', items: page, draft: null, cursor: 2, more: true });
  assert.deepEqual(session.state.items, page);
  assert.equal(session.state.agentId, 'lead-newest');
});

test('terminal session: a new send carries its ref and folder check answers use the real V2 messages', () => {
  const { session, sent, helloState, receive } = harness();
  session.start();
  const existing = conv('existing', 1);
  helloState([existing]);
  session.selectConversation(existing.id);
  const lead = agent(existing.id);
  receive({ t: 'conversation', conv: existing, agents: [lead], pending: [], drafts: {}, lastItemIds: {}, seq: 0 } as ServerMsgV2);
  receive({ t: 'items', convId: existing.id, agentId: lead.id, items: [], draft: null, cursor: null, more: false });

  session.newConversation();
  session.sendMessage('Build the thing', { cwd: '/work', profile: 'compact' });

  const send = sent.at(-1) as Extract<ClientMsgV2, { t: 'send' }>;
  assert.equal(send.t, 'send');
  assert.equal(send.convId, null);
  assert.equal(send.text, 'Build the thing');
  assert.equal(send.cwd, '/work');
  assert.equal(send.profile, 'compact');
  assert.ok(typeof send.ref === 'string' && send.ref.length > 0);

  receive({
    t: 'folder_check', ref: send.ref,
    check: { id: 'folder-1', cwd: '/work', entries: [], programs: ['codex'] },
  });
  const beforeSwitch = sent.length;
  session.selectConversation(existing.id);
  assert.equal(session.state.convId, null, 'an in-flight new chat keeps its own context');
  assert.equal(sent.length, beforeSwitch, 'the refused switch sends no unsubscribe or subscribe');
  assert.ok(session.state.pending.some((entry) => entry.kind === 'folder' && entry.check.id === 'folder-1'), 'the folder prompt remains answerable');

  session.answerFolder('folder-1', 'trust');
  assert.deepEqual(sent.at(-1), { t: 'folder_check_answer', id: 'folder-1', decision: 'trust' });

  receive({ t: 'created', convId: 'created-1', ref: send.ref });
  assert.equal(session.state.convId, 'created-1');
  assert.deepEqual(sent.at(-1), { t: 'subscribe', convId: 'created-1' });
});

test('terminal session: a live item survives an older page arriving late and duplicate ids keep the live copy', () => {
  const { session, sent, helloState, snapshot, receive } = harness();
  const meta = conv('c1', 1);
  const lead = agent('c1');
  session.start();
  helloState([meta]);
  session.selectConversation(meta.id);
  snapshot(meta, [lead], [], 4);
  receive({ t: 'items', convId: 'c1', agentId: lead.id, items: [text('i2', 2, 'newer page'), text('i3', 3, 'latest')], draft: null, cursor: 2, more: true });

  session.older();
  assert.deepEqual(sent.at(-1), { t: 'items', convId: 'c1', agentId: lead.id, before: 2, limit: 50 });
  receive({ t: 'item', convId: 'c1', agentId: lead.id, seq: 5, item: text('i4', 4, 'arrived live') });
  receive({ t: 'items', convId: 'c1', agentId: lead.id, items: [text('i1', 1, 'oldest'), text('i2', 2, 'stale duplicate')], draft: null, cursor: null, more: false });

  assert.deepEqual(session.state.items.map((item: Item) => item.id), ['i1', 'i2', 'i3', 'i4']);
  assert.equal((session.state.items[1] as Extract<Item, { kind: 'text' }>).text, 'newer page');
  assert.equal(session.state.page.cursor, null);
  assert.equal(session.state.page.more, false);
});

test('terminal session: draft deltas append, but a missing dseq requests a whole-draft sync', () => {
  const { session, sent, helloState, snapshot, receive } = harness();
  const meta = conv('c1', 1);
  const lead = agent('c1');
  session.start();
  helloState([meta]);
  session.selectConversation(meta.id);
  snapshot(meta, [lead], [], 5);

  receive({ t: 'draft', convId: 'c1', agentId: lead.id, seq: 6, dseq: 1, kind: 'text', text: 'Hel' });
  receive({ t: 'draft', convId: 'c1', agentId: lead.id, seq: 7, dseq: 2, kind: 'text', append: 'lo' });
  assert.deepEqual(session.state.draft, { kind: 'text', text: 'Hello' });

  receive({ t: 'draft', convId: 'c1', agentId: lead.id, seq: 8, dseq: 4, kind: 'text', append: '!' });
  assert.deepEqual(sent.at(-1), { t: 'draft_sync', convId: 'c1', agentId: lead.id });
  receive({ t: 'draft', convId: 'c1', agentId: lead.id, seq: 8, dseq: 4, kind: 'text', text: 'Hello!' });
  assert.deepEqual(session.state.draft, { kind: 'text', text: 'Hello!' });
});

test('terminal session: a sequence gap resubscribes from the last contiguous sequence and epoch', () => {
  const { session, sent, helloState, snapshot, receive } = harness();
  const meta = conv('c1', 1);
  const lead = agent('c1');
  session.start();
  helloState([meta]);
  session.selectConversation(meta.id);
  snapshot(meta, [lead], [], 10);
  receive({ t: 'item', convId: 'c1', agentId: lead.id, seq: 12, item: text('i12', 12, 'after the gap') });

  assert.deepEqual(sent.at(-1), { t: 'subscribe', convId: 'c1', since: 10, epoch: 'epoch-1' });
  assert.deepEqual(session.state.items, [], 'the event after the gap is not applied before replay');
});

test('terminal session: a restored ask stays pending through the snapshot; decisions and V2 errors retain their payloads', () => {
  const { session, sent, helloState, snapshot, receive } = harness();
  const meta = conv('c1', 1);
  const request = ask('c1');
  session.start();
  helloState([meta], [{ id: request.id, convId: 'c1', agentName: 'alpha', kind: 'question' }]);
  session.selectConversation(meta.id);
  assert.equal(session.state.pending.length, 0, 'hello carries ask summaries; the selectable card arrives in the conversation snapshot');

  snapshot(meta, [agent('c1')], [request], 2);
  const restored = session.state.pending.find((pending) => pending.kind === 'question' && pending.request.id === request.id);
  assert.ok(restored?.kind === 'question' && restored.request.toolName === 'ask_person');
  session.decide(request.id, 'allow', { answers: { 'Which?': 'A' } });
  assert.deepEqual(sent.at(-1), { t: 'permission', requestId: request.id, decision: 'allow', answers: { 'Which?': 'A' } });

  receive({ t: 'permission_resolved', requestId: request.id });
  assert.equal(session.state.pending.some((pending) => pending.kind === 'question' && pending.request.id === request.id), false);
  const ref = session.sendMessage('Rejected user message');
  assert.ok(ref);
  receive({ t: 'error', code: 'invalid', message: 'The message was refused.', ref });
  assert.equal(session.state.error, 'The message was refused.');
  assert.deepEqual(session.state.failedSend, { ref, text: 'Rejected user message', convId: 'c1', agentId: 'lead-c1' });

  receive({ t: 'item', convId: 'c1', agentId: 'lead-c1', seq: 3, item: { id: 'err', ts: 3, kind: 'notice', level: 'error', text: 'backend turn failed' } });
  assert.ok(session.state.items.some((item: Item) => item.id === 'err' && item.kind === 'notice'));
  assert.equal(session.state.error, 'backend turn failed', 'turn failures arrive as error notice items, not a turn_error message');
});

test('terminal session: hello supplies profiles and backends; later settings and backend messages replace them', () => {
  const { session, receive } = harness();
  const profile = { id: 'compact', label: 'Compact', builtIn: false, tiers: [] } as unknown as TeamProfile;
  const backend = { id: 'codex', label: 'Codex', available: true, path: '/codex', version: '1', signedIn: true, models: [] } as BackendStatusV2;
  receive({
    t: 'state', protocol: 2, epoch: 'epoch-1',
    state: { version: 'test', conversations: [], pending: [], settings: { profiles: [profile], defaultProfile: profile.id }, backends: [backend], home: '/home/test', usage: [], claude: { path: null, version: null } },
  } as ServerMsgV2);
  assert.deepEqual(session.state.profiles, [profile]);
  assert.equal(session.state.defaultProfile, 'compact');
  assert.deepEqual(session.state.backends, [backend]);

  const nextProfile = { ...profile, id: 'large', label: 'Large' };
  const nextBackend = { ...backend, version: '2' };
  receive({ t: 'settings', settings: { profiles: [nextProfile], defaultProfile: 'large' } } as never);
  receive({ t: 'backends', backends: [nextBackend] } as ServerMsgV2);
  assert.deepEqual(session.state.profiles, [nextProfile]);
  assert.equal(session.state.defaultProfile, 'large');
  assert.deepEqual(session.state.backends, [nextBackend]);
});
