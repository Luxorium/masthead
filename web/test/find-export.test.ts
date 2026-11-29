// A chat as Markdown, built in the page (web/src/lib/find/exportChat.ts): odd titles, code fences
// inside answers, every kind of item, safe file names, and very long chats.
import { describe, expect, it } from 'vitest';
import type { Item } from '../../shared/protocol.ts';
import { chatMarkdown, closeFences, codeSpan, inline, safeFileName, type ExportInput } from '../src/lib/find/exportChat.ts';

let n = 0;
const id = () => `i${++n}`;
const user = (text: string, images?: number): Item => ({ id: id(), ts: 0, kind: 'user', text, ...(images ? { images } : {}) });
const text = (t: string): Item => ({ id: id(), ts: 0, kind: 'text', text: t });
const base = (items: Item[], over: Partial<ExportInput> = {}): ExportInput => ({
  title: 'Fix the tests',
  cwd: '/home/me/shop',
  createdAt: 1,
  exportedAt: 2,
  agentName: 'alpha',
  items,
  date: (ts) => `day ${ts}`,
  ...over,
});

describe('chatMarkdown', () => {
  it('has the title, folder and dates, then the messages in order', () => {
    const md = chatMarkdown(base([user('Please fix the tests'), text('Done. All **green**.')]));
    expect(md).toBe(
      [
        '# Fix the tests',
        '',
        '- Folder: `/home/me/shop`',
        '- Started: day 1',
        '- Exported: day 2',
        '',
        '---',
        '',
        '## You',
        '',
        'Please fix the tests',
        '',
        '## Alpha',
        '',
        'Done. All **green**.',
        '',
      ].join('\n'),
    );
  });

  it('keeps notices, makes tool calls one line, leaves thinking out, and puts placeholders for pictures', () => {
    const items: Item[] = [
      user('Look at this', 2),
      { id: id(), ts: 0, kind: 'thinking', text: 'SECRET THOUGHTS' },
      { id: id(), ts: 0, kind: 'tool', name: 'Read', input: { file_path: 'src/a.ts' }, result: 'lots of file text', done: true },
      { id: id(), ts: 0, kind: 'tool', name: 'Bash', input: { command: 'npm test' }, result: 'boom', isError: true, done: true },
      { id: id(), ts: 0, kind: 'tool', name: 'Screenshot', input: {}, done: true, images: [{ hash: 'h', mediaType: 'image/png' }] as never },
      text('The test was wrong.'),
      { id: id(), ts: 0, kind: 'notice', level: 'info', text: 'Stopped by you.' },
      { id: id(), ts: 0, kind: 'notice', level: 'error', text: 'It failed.\nSecond line.' },
    ];
    const md = chatMarkdown(base(items));
    expect(md).not.toContain('SECRET THOUGHTS');
    expect(md).not.toContain('lots of file text');
    expect(md).toContain('_(2 pictures, not included)_');
    expect(md).toContain('- Read `src/a.ts`');
    expect(md).toContain('- Ran `npm test` (failed)');
    expect(md).toContain('_(1 picture, not included)_');
    expect(md).toContain('> Stopped by you.');
    expect(md).toContain('> **Problem:** It failed.\n> Second line.');
    // One heading for the agent's tools and its answer together.
    expect(md.match(/## Alpha/g)).toHaveLength(1);
  });

  it("names helpers' tasks, reports and messages, and a helper's own chat", () => {
    const items: Item[] = [
      { id: id(), ts: 0, kind: 'inbound', via: 'task', from: 'alpha', text: 'Count the files' },
      text('There are 3.'),
      { id: id(), ts: 0, kind: 'inbound', via: 'message', from: 'charlie', text: 'Hi' },
      text('Noted.'),
    ];
    const md = chatMarkdown(base(items, { agentName: 'bravo', helper: { title: 'count files' } }));
    expect(md).toContain("- Helper's chat: Bravo · count files");
    expect(md).toContain('## Asked by Alpha\n\nCount the files\n\n## Bravo\n\nThere are 3.');
    expect(md).toContain('## Charlie says\n\nHi\n\n## Bravo\n\nNoted.');
    const report = chatMarkdown(base([{ id: id(), ts: 0, kind: 'inbound', via: 'report', from: 'bravo', text: 'All done' }]));
    expect(report).toContain('## Bravo finished\n\nAll done');
  });

  it("shows an answer to a question card as the person's answer", () => {
    const answered = { ...user('Which colour? → Red'), answers: [{ question: 'Which colour?', answer: 'Red' }, { question: 'Size *big*?', answer: 'Yes' }] } as Item;
    const md = chatMarkdown(base([answered]));
    expect(md).toContain('## You\n\n**Your answer**\n\n- Which colour?: Red\n- Size \\*big\\*?: Yes');
    expect(md).not.toContain('→');
  });

  it('shows a question card the agent asked as its questions and choices', () => {
    const ask = { id: id(), ts: 0, kind: 'tool', name: 'ask_person', input: { questions: [{ question: 'Which colour?', options: [{ label: 'Teal' }, { label: 'Red' }] }] }, done: true } as Item;
    const md = chatMarkdown(base([ask, { ...user('Which colour? → Teal'), answers: [{ question: 'Which colour?', answer: 'Teal' }] } as Item]));
    expect(md).toContain('## Alpha\n\n**Alpha asked you**\n\n- Which colour? (Teal, Red)\n\n## You\n\n**Your answer**\n\n- Which colour?: Teal');
    expect(md).not.toContain('Asked you a question');
  });

  it('says when earlier messages could not be loaded', () => {
    expect(chatMarkdown(base([], { incomplete: true }))).toContain('- Earlier messages could not be loaded');
  });

  it('escapes odd titles so they stay one plain heading', () => {
    const md = chatMarkdown(base([], { title: 'Why does *this* fail? #2 <b>x</b> [link](y) `code`\nnext' }));
    const head = md.split('\n')[0]!;
    expect(head).toBe('# Why does \\*this\\* fail? \\#2 \\<b\\>x\\</b\\> \\[link\\](y) \\`code\\` next');
    expect(chatMarkdown(base([], { title: '   ' })).split('\n')[0]).toBe('# Chat');
  });

  it('a folder with backticks still makes one code span', () => {
    expect(codeSpan('/a/`b`/c')).toBe('``/a/`b`/c``');
    expect(codeSpan('`x')).toBe('`` `x ``');
    expect(inline('a_b|c')).toBe('a\\_b\\|c');
  });

  it('keeps code fences in answers whole, and closes one left open', () => {
    const answer = 'Here:\n\n```ts\nconst a = 1;\n// ## You\n```\n\nAnd ~~~ text.';
    const md = chatMarkdown(base([text(answer), user('thanks')]));
    expect(md).toContain(answer);
    const open = 'Start:\n\n````python\nprint("```")\n';
    const md2 = chatMarkdown(base([text(open), user('next question')]));
    // The open fence is closed before the next heading, so "## You" is a heading again.
    expect(md2).toContain('print("```")\n````\n\n## You\n\nnext question');
  });

  it('keeps blank lines inside a message as written', () => {
    const answer = '```\na\n\n\n\nb\n```';
    expect(chatMarkdown(base([text(answer)]))).toContain(answer);
    expect(chatMarkdown(base([text('x'), text('y')]))).not.toMatch(/\n{3,}/);
  });

  it('keeps trailing spaces in message text', () => {
    expect(chatMarkdown(base([text('first line  \nsecond line  '), user('next')]))).toContain('first line  \nsecond line  \n\n## You');
  });

  it('closeFences: only a matching, long enough, bare fence closes', () => {
    expect(closeFences('```\na\n```')).toBe('```\na\n```');
    expect(closeFences('```\na\n~~~')).toBe('```\na\n~~~\n```');
    expect(closeFences('````\na\n```')).toBe('````\na\n```\n````');
    expect(closeFences('```\na\n``` not closing')).toBe('```\na\n``` not closing\n```');
    expect(closeFences('~~~\nx')).toBe('~~~\nx\n~~~');
    expect(closeFences('inline ``` is not a fence')).toBe('inline ``` is not a fence');
    expect(closeFences('``` a`b\nnot a fence')).toBe('``` a`b\nnot a fence');
  });

  it('builds a very long chat quickly and whole', () => {
    const items: Item[] = [];
    for (let i = 0; i < 20_000; i++) items.push(i % 2 ? text(`Answer ${i}\n\n\`\`\`\ncode ${i}\n\`\`\``) : user(`Question ${i}`));
    const t = performance.now();
    const md = chatMarkdown(base(items));
    expect(performance.now() - t).toBeLessThan(2000);
    expect(md).toContain('Question 0');
    expect(md).toContain('Answer 19999');
    expect(md.match(/^## You$/gm)).toHaveLength(10_000);
  });
});

describe('safeFileName', () => {
  it('uses the title', () => {
    expect(safeFileName('Fix the tests')).toBe('Fix the tests.md');
    expect(safeFileName('Fix the tests', 'Bravo')).toBe('Fix the tests - Bravo.md');
  });
  it('replaces characters no system allows, and control and direction marks', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j.md');
    expect(safeFileName('tab\there\nnew')).toBe('tab here new.md');
    expect(safeFileName('evil‮dm.exe')).toBe('evil dm.exe.md');
  });
  it('no hidden file, no trailing dot or space, never empty', () => {
    expect(safeFileName('...secret')).toBe('secret.md');
    expect(safeFileName('notes. . ')).toBe('notes.md');
    expect(safeFileName('???')).toBe('chat.md');
    expect(safeFileName('')).toBe('chat.md');
  });
  it('never a Windows device name', () => {
    expect(safeFileName('con')).toBe('_con.md');
    expect(safeFileName('NUL.txt')).toBe('_NUL.txt.md');
    expect(safeFileName('COM1')).toBe('_COM1.md');
    expect(safeFileName('console')).toBe('console.md');
  });
  it('at most 60 characters, without splitting a character', () => {
    const long = '😀'.repeat(100);
    const name = safeFileName(long);
    expect([...name.replace(/\.md$/, '')]).toHaveLength(60);
    expect(name.replace(/\.md$/, '')).toBe('😀'.repeat(60));
    expect(new TextEncoder().encode(name).length).toBeLessThan(255);
  });
});
