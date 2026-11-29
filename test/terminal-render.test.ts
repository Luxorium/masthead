import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentInfo, ConversationMeta, PermissionRequest } from '../shared/protocol.ts';
import { renderDraft, renderPending, renderTerminalScreen, renderTranscriptItem } from '../server/terminal/render.ts';
import { terminalTextWidth } from '../server/terminal/text.ts';

const request: PermissionRequest = {
  id: 'p1', convId: 'chat-1', agentId: 'a1', agentName: 'Bravo', kind: 'permission',
  toolName: 'Bash', input: { command: 'echo hello && rm /a/long/path' }, canAlways: false, ts: 0,
};

function safeRows(rows: string[], width: number): void {
  for (const row of rows) {
    assert.doesNotMatch(row, /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u206f]/u);
    assert.ok(terminalTextWidth(row) <= width, `${JSON.stringify(row)} exceeds ${width} columns`);
  }
}

test('narrow pending cards show complete command, folder and question choices with stable action numbers', () => {
  const rows = renderPending([
    { kind: 'permission', request },
    { kind: 'question', request: { ...request, id: 'q', kind: 'question', questions: [{ question: 'Choose a route', multiSelect: true, options: [{ label: 'First', description: 'Long explanation' }, { label: 'Second' }] }] } },
    { kind: 'folder', check: { id: 'f', cwd: '/projects/a-long-folder', programs: ['codex'], entries: [{ program: 'codex', path: '/projects/a-long-folder/.codex/config.toml', kind: 'config', detail: 'Changes startup' }], codexTrust: true } },
  ], 12, [7, 20, 31]);
  safeRows(rows, 12);
  const joined = rows.join('');
  for (const expected of ['[7]', '/allow 7', '/deny 7', 'echo hello && rm /a/long/path', '[20]', '/answer 20', 'Choose a route', 'Long explanation', 'Second', '[31]', '/projects/a-long-folder/.codex/config.toml', 'Changes startup', '/trust 31 or /cancel 31']) assert.ok(joined.includes(expected), expected);
});

test('blocked folder reviews only offer cancel', () => {
  const rows = renderPending([{ kind: 'folder', check: { id: 'f', cwd: '/x', programs: ['codex'], entries: [], blocked: true } }], 80);
  assert.match(rows.join('\n'), /Blocked/);
  assert.match(rows.join('\n'), /\/cancel/);
  assert.doesNotMatch(rows.join('\n'), /\/trust/);
});

test('streamed and final text stays readable without terminal escape injection', () => {
  const text = 'Hello\x1b]0;bad\x07\nworld\t😀\u202Eend';
  for (const rows of [renderDraft({ kind: 'text', text }, 10), renderTranscriptItem({ id: 'i', ts: 0, kind: 'text', text }, 10)]) {
    safeRows(rows, 10);
    const joined = rows.join('');
    assert.ok(joined.includes('\\x1B]0;bad\\x07'));
    assert.ok(joined.includes('\\u202Eend'));
    assert.ok(joined.includes('world'));
  }
  const tiny = renderDraft({ kind: 'text', text: '😀' }, 1);
  safeRows(tiny, 1);
  assert.ok(tiny.join('').includes('\\u{1f600}'));
});

test('screen presents history, team status, paging and pending without terminal state', () => {
  const conversation: ConversationMeta = { id: 'c', title: 'A chat', cwd: '/work', createdAt: 0, updatedAt: 0, leadId: 'a', busy: true };
  const agent = { id: 'a', name: 'Alpha', status: 'queued', title: 'Research', parked: true, waitingFor: 'Bravo' } as AgentInfo;
  const history = renderTerminalScreen({ width: 80, mode: 'history', conversations: [conversation] }).join('\n');
  assert.match(history, /\[1\] A chat \(working\)/);
  assert.match(history, /\/resume N/);
  const team = renderTerminalScreen({ width: 80, mode: 'team', agents: [agent], selectedAgentId: 'a' }).join('\n');
  assert.match(team, /Alpha \(selected\): queued/);
  assert.match(team, /Waiting for: Bravo/);
  assert.match(team, /without a working place/);
  const chat = renderTerminalScreen({ width: 80, mode: 'chat', conversation, agents: [agent], selectedAgentId: 'a', more: true, pending: [{ kind: 'permission', request }], status: 'Working', queue: '2 messages' }).join('\n');
  for (const expected of ['Status: Working', 'Queue: 2 messages', '/older', '/pending']) assert.ok(chat.includes(expected));
});
