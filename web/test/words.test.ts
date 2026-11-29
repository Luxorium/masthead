import { describe, expect, it } from 'vitest';
import type { AgentInfo } from '../../shared/protocol.ts';
import { dotClass, fmtTokens, holdsPlace, shortPath, shortReason, statusWords } from '../src/lib/words.ts';

const agent = (over: Partial<AgentInfo>): AgentInfo => ({
  id: 'a1', convId: 'c1', name: 'bravo', tier: 'opus', parentId: 'l', title: '', task: '', status: 'running',
  model: 'claude-opus-5-5', effort: 'low', createdAt: 0,
  usage: { context: 0, contextMax: 1, output: 0, costUsd: 0, turns: 0 }, ...over,
});

describe('words', () => {
  it('formats token counts', () => {
    expect(fmtTokens(850)).toBe('850');
    expect(fmtTokens(1234)).toBe('1.2k');
    expect(fmtTokens(12_345)).toBe('12k');
    expect(fmtTokens(1_250_000)).toBe('1.25M');
  });
  it('shortens the home folder', () => {
    expect(shortPath('/home/x/p', '/home/x')).toBe('~/p');
    expect(shortPath('/home/xy', '/home/x')).toBe('/home/xy');
  });
  it('names known stop reasons plainly', () => {
    expect(shortReason('Stopped by the person.')).toBe('by you');
    expect(shortReason('Stopped after 30 minutes: the run-time limit set by the person.')).toBe('run-time limit');
    expect(shortReason('Stopped by "alpha-ii".')).toBe('by Alpha II');
    expect(shortReason('"bravo" ended before this agent finished.')).toBe('Bravo ended first');
    expect(shortReason('x'.repeat(80))).toHaveLength(60);
  });
  it('words each status', () => {
    expect(statusWords(agent({ activity: 'Reading a.ts' }))).toBe('Reading a.ts');
    expect(statusWords(agent({ status: 'waiting', waitingFor: 'alpha' }))).toBe('Waiting for an answer from Alpha');
    expect(statusWords(agent({ status: 'stopped', error: 'Stopped by the person.' }))).toBe('Stopped · by you');
    expect(statusWords(agent({ status: 'queued' }))).toBe('Waiting its turn');
    expect(statusWords(agent({ pausedUntil: Date.now() + 1e6 }))).toMatch(/^Paused until .* · usage limit$/);
  });
  it('words an agent waiting on purpose (the wait tool) as waiting until a time, never working', () => {
    const until = new Date(2026, 10, 28, 14, 5).getTime();
    const time = new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const waiting = agent({ status: 'running', activity: 'wait', waitUntil: until });
    expect(statusWords(waiting)).toBe(`Waiting · until ${time}`);
    expect(statusWords(waiting, 2)).toBe(`Waiting for 2 helpers · until ${time}`);
    expect(statusWords(waiting, 1)).toBe(`Waiting for 1 helper · until ${time}`);
    expect(dotClass(waiting)).toBe('waiting');
    // Once it has ended, the old time means nothing.
    expect(statusWords(agent({ status: 'done', waitUntil: until }))).toBe('Done');
    expect(dotClass(agent({ status: 'done', waitUntil: until }))).toBe('done');
    expect(dotClass(agent({ status: 'running' }))).toBe('running');
  });
  it('says when a waiting helper gave its place back, and does not count it as working', () => {
    expect(statusWords(agent({ status: 'waiting', parked: true }))).toBe('Waiting · place freed');
    expect(statusWords(agent({ status: 'waiting', waitingFor: 'alpha', parked: true }))).toBe('Waiting for an answer from Alpha · place freed');
    expect(holdsPlace(agent({ status: 'waiting', parked: true }))).toBe(false);
    expect(holdsPlace(agent({ status: 'waiting' }))).toBe(true);
    expect(holdsPlace(agent({ status: 'running' }))).toBe(true);
    expect(holdsPlace(agent({ status: 'queued' }))).toBe(false);
  });
});

import { childPath } from '../src/lib/words.ts';
describe('paths on every system', () => {
  it('shortens a Windows home without case', () => {
    expect(shortPath('C:\\Users\\Ann\\proj', 'c:\\users\\ann')).toBe('~\\proj');
  });
  it('builds child paths with the parent separator', () => {
    expect(childPath('/', 'home')).toBe('/home');
    expect(childPath('/home/x', 'p')).toBe('/home/x/p');
    expect(childPath('C:\\', 'Users')).toBe('C:\\Users');
    expect(childPath('C:\\Users', 'x')).toBe('C:\\Users\\x');
  });
});
