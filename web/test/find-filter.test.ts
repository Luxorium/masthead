// Chat list search and filters, next/previous chat, and the tab title (web/src/lib/find/filter.ts).
import { describe, expect, it } from 'vitest';
import { filterChats, fold, matches, queryWords, stepChat, tabTitle, type Searchable } from '../src/lib/find/filter.ts';

const chat = (id: string, title: string, cwd = '/home/me/work', busy = false): Searchable => ({ id, title, cwd, busy });
const chats = [
  chat('a', 'Fix the failing tests', '/home/me/shop'),
  chat('b', 'Write a README', '/home/me/notes', true),
  chat('c', 'Café menu prices', '/srv/site'),
  chat('d', 'Plan the release', '/home/me/shop', true),
];
const none = () => 0;

describe('search', () => {
  it('folds case and accents', () => {
    expect(fold('ÉTÉ Café')).toBe('ete cafe');
    expect(queryWords('  Cafe   MENU ')).toEqual(['cafe', 'menu']);
  });

  it('matches every word in the title or the folder, in any order', () => {
    expect(filterChats(chats, 'tests fix', 'all', none).map((c) => c.id)).toEqual(['a']);
    expect(filterChats(chats, 'shop', 'all', none).map((c) => c.id)).toEqual(['a', 'd']);
    expect(filterChats(chats, 'shop release', 'all', none).map((c) => c.id)).toEqual(['d']);
    expect(filterChats(chats, 'cafe', 'all', none).map((c) => c.id)).toEqual(['c']);
    expect(filterChats(chats, 'CAFÉ', 'all', none).map((c) => c.id)).toEqual(['c']);
  });

  it('an empty search with no filter returns the list itself, in order', () => {
    expect(filterChats(chats, '   ', 'all', none)).toBe(chats);
  });

  it('takes odd characters literally (no patterns)', () => {
    const odd = [chat('x', 'What is .* (regex) [1]?'), chat('y', 'Plain')];
    expect(filterChats(odd, '.*', 'all', none).map((c) => c.id)).toEqual(['x']);
    expect(filterChats(odd, '[1]?', 'all', none).map((c) => c.id)).toEqual(['x']);
    expect(filterChats(odd, '(', 'all', none).map((c) => c.id)).toEqual(['x']);
  });

  it('says no match when nothing matches', () => {
    expect(filterChats(chats, 'zebra', 'all', none)).toEqual([]);
    expect(matches(chats[0]!, [])).toBe(true);
  });
});

describe('filters', () => {
  const waiting = (id: string) => (id === 'c' ? 2 : id === 'd' ? 1 : 0);

  it('"Needs you" keeps chats with answers waiting', () => {
    expect(filterChats(chats, '', 'needs', waiting).map((c) => c.id)).toEqual(['c', 'd']);
  });

  it('"Working" keeps chats with an agent working', () => {
    expect(filterChats(chats, '', 'working', waiting).map((c) => c.id)).toEqual(['b', 'd']);
  });

  it('a filter and a search together', () => {
    expect(filterChats(chats, 'release', 'needs', waiting).map((c) => c.id)).toEqual(['d']);
    expect(filterChats(chats, 'readme', 'needs', waiting)).toEqual([]);
  });

  it('stays quick with thousands of chats', () => {
    const many = Array.from({ length: 5000 }, (_, i) => chat(`id${i}`, `Chat number ${i} about thing ${i % 37}`, `/home/me/project-${i % 50}`, i % 3 === 0));
    const t = performance.now();
    for (const q of ['c', 'ch', 'cha', 'chat', 'chat 4', 'chat 49', 'project-7 thing 1']) filterChats(many, q, 'all', none);
    filterChats(many, 'thing', 'working', none);
    expect(performance.now() - t).toBeLessThan(500);
    expect(filterChats(many, 'number 4999', 'all', none).map((c) => c.id)).toEqual(['id4999']);
  });
});

describe('next and previous chat', () => {
  const ids = ['a', 'b', 'c'];
  it('moves one step and stops at the ends', () => {
    expect(stepChat(ids, 'a', 1)).toBe('b');
    expect(stepChat(ids, 'b', -1)).toBe('a');
    expect(stepChat(ids, 'c', 1)).toBeNull();
    expect(stepChat(ids, 'a', -1)).toBeNull();
  });
  it('starts at the top when no chat is open or the open one is filtered out', () => {
    expect(stepChat(ids, null, 1)).toBe('a');
    expect(stepChat(ids, null, -1)).toBe('a');
    expect(stepChat(ids, 'gone', 1)).toBe('a');
    expect(stepChat([], 'a', 1)).toBeNull();
  });
});

describe('tab title', () => {
  it('is the chat title, or the app name', () => {
    expect(tabTitle('Fix tests', 0, 'Masthead')).toBe('Fix tests · Masthead');
    expect(tabTitle(null, 0, 'Masthead')).toBe('Masthead');
  });
  it('puts the number of waiting answers in front', () => {
    expect(tabTitle('Fix tests', 2, 'Masthead')).toBe('(2) Fix tests · Masthead');
    expect(tabTitle(undefined, 1, 'Masthead')).toBe('(1) Masthead');
    expect(tabTitle('x', 150, 'Masthead')).toBe('(99+) x · Masthead');
    expect(tabTitle('x', -1, 'Masthead')).toBe('x · Masthead');
  });
});
