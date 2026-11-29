// @vitest-environment jsdom
// The main assistant's question card (ask_person): one click, several questions, number keys, typed
// text, the keyboard going back to the message box, a read-only device, and how it stays in the chat.
import { fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentInfo, Item, PermissionRequest } from '../../shared/protocol.ts';
import PermissionCard from '../src/lib/PermissionCard.svelte';
import Transcript from '../src/lib/Transcript.svelte';
import { openQuestion } from '../src/lib/progress.ts';
import { store } from '../src/lib/store.svelte.ts';

const ask = (questions: PermissionRequest['questions']): PermissionRequest => ({
  id: 'q1', convId: 'c', agentId: 'L', agentName: 'alpha', kind: 'question', toolName: 'ask_person', input: { questions }, canAlways: false, ts: 0, questions,
});
const colour = { question: 'Which colour?', options: [{ label: 'Teal', description: 'Calm' }, { label: 'Red' }, { label: 'Amber' }] };
const sizes = { question: 'Which sizes?', options: [{ label: 'Small' }, { label: 'Medium' }, { label: 'Large' }], multiSelect: true };

afterEach(() => {
  vi.restoreAllMocks();
  store.deviceRole = null;
  document.body.innerHTML = '';
});

describe('the question card', () => {
  it('answers a single question with one click', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: ask([colour]) });
    expect(screen.getByRole('alertdialog', { name: 'Question from Alpha' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: /Red/ }));
    expect(answer).toHaveBeenCalledWith('q1', 'allow', { 'Which colour?': 'Red' });
  });

  it.each(['constructor', '__proto__'])('keeps the selected answer for question text %s', async (question) => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: ask([{ ...colour, question }]) });
    await fireEvent.click(screen.getByRole('button', { name: /Red/ }));
    expect(answer).toHaveBeenCalledWith('q1', 'allow', { [question]: 'Red' });
  });

  it('needs Answer for several questions, with multi-select and typed text', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: ask([colour, sizes]) });
    const send = screen.getByRole('button', { name: 'Answer' }) as HTMLButtonElement;
    await fireEvent.click(screen.getByRole('button', { name: /Teal/ }));
    expect(answer).not.toHaveBeenCalled();
    expect(send.disabled).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: /Small/ }));
    await fireEvent.click(screen.getByRole('button', { name: /Large/ }));
    expect(screen.getByRole('button', { name: /Large/ }).getAttribute('aria-pressed')).toBe('true');
    const [, other] = screen.getAllByRole('textbox', { name: 'Something else…' });
    await fireEvent.input(other!, { target: { value: 'XL too' } });
    expect(send.disabled).toBe(false);
    await fireEvent.click(send);
    expect(answer).toHaveBeenCalledWith('q1', 'allow', { 'Which colour?': 'Teal', 'Which sizes?': 'Small, Large, XL too' });
  });

  it('picks with number keys and answers with Enter in the text box', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: ask([sizes, colour]) });
    const card = screen.getByRole('alertdialog');
    expect(screen.getByRole('button', { name: /Medium/ }).getAttribute('aria-keyshortcuts')).toBe('2');
    expect(card.getAttribute('aria-describedby')).toBe('keys-q1');
    expect(document.getElementById('keys-q1')?.textContent).toBe('Keys 1–3 choose');
    // Keys go to the element with focus, as in a browser.
    const key = async (k: string) => {
      await fireEvent.keyDown(document.activeElement ?? card, { key: k });
      await tick();
    };
    card.focus();
    await key('1'); // the first question: several may be chosen, so focus stays on it
    expect(document.activeElement?.textContent).toContain('Small');
    await key('3');
    expect(screen.getByRole('button', { name: /Large/ }).getAttribute('aria-pressed')).toBe('true');
    // Tab to the second question, where keys then pick; one choice moves on to Answer.
    screen.getByRole('button', { name: /Teal/ }).focus();
    await key('2');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Answer' }));
    expect(answer).not.toHaveBeenCalled();
    await key('7'); // no seventh option: nothing
    await fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(answer).toHaveBeenCalledWith('q1', 'allow', { 'Which sizes?': 'Small, Large', 'Which colour?': 'Red' });
  });

  it('ignores number keys typed into the text box; Enter there answers once complete', async () => {
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: ask([colour]) });
    const box = screen.getByRole('textbox', { name: 'Something else…' });
    await fireEvent.keyDown(box, { key: '2' });
    expect(answer).not.toHaveBeenCalled();
    await fireEvent.input(box, { target: { value: 'Green' } });
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(answer).toHaveBeenCalledWith('q1', 'allow', { 'Which colour?': 'Green' });
  });

  it('gives the keyboard back to the message box after answering or not answering', async () => {
    vi.spyOn(store, 'answer').mockImplementation(() => {});
    const box = document.createElement('textarea');
    box.id = 'message';
    document.body.append(box);
    render(PermissionCard, { request: ask([colour]) });
    const red = screen.getByRole('button', { name: /Red/ });
    red.focus();
    await fireEvent.click(red);
    expect(document.activeElement).toBe(box);
    const again = render(PermissionCard, { request: { ...ask([colour, sizes]), id: 'q2' } });
    const skip = again.getAllByRole('button', { name: "Don't answer" }).at(-1)!;
    expect(skip.getAttribute('title')).toMatch(/Alpha is not woken/);
    skip.focus();
    await fireEvent.click(skip);
    expect(store.answer).toHaveBeenLastCalledWith('q2', 'deny');
    expect(document.activeElement).toBe(box);
  });

  it('a read-only device sees the question but cannot answer', async () => {
    store.deviceRole = 'read';
    const answer = vi.spyOn(store, 'answer').mockImplementation(() => {});
    render(PermissionCard, { request: ask([colour]) });
    const red = screen.getByRole('button', { name: /Red/ }) as HTMLButtonElement;
    expect(red.disabled).toBe(true);
    await fireEvent.keyDown(screen.getByRole('alertdialog'), { key: '1' });
    expect(answer).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
    expect(screen.getByRole('note').textContent).toMatch(/read only/);
  });
});

describe('in the chat', () => {
  const lead: AgentInfo = {
    id: 'L', convId: 'c', name: 'alpha', tier: 'lead', parentId: null, title: '', task: '', status: 'idle',
    model: 'm', effort: 'low', createdAt: 0, usage: { context: 0, contextMax: 1, output: 0, costUsd: 0, turns: 0 },
  };
  const items: Item[] = [
    { id: 'u1', ts: 1, kind: 'user', text: 'Pick a colour for me' },
    { id: 't1', ts: 2, kind: 'tool', name: 'mcp__masthead__ask_person', input: { questions: [colour, sizes] }, result: 'Shown to the person as a card.', done: true },
    { id: 'x1', ts: 3, kind: 'text', text: 'I asked you.' },
    { id: 'u2', ts: 4, kind: 'user', text: 'Which colour? → Teal\nWhich sizes? → Small', answers: [{ question: 'Which colour?', answer: 'Teal' }, { question: 'Which sizes?', answer: 'Small' }] },
  ];

  it('draws the question with its options and the answer as "Your answer"', async () => {
    store.convId = 'c';
    store.agents = { L: lead };
    store.items = { L: items };
    store.viewOf('L');
    const { container, getByRole } = render(Transcript);
    await tick();
    const q = getByRole('group', { name: 'Alpha asked you' });
    expect(q.textContent).toContain('Which colour?');
    expect([...q.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['Teal', 'Red', 'Amber', 'Small', 'Medium', 'Large']);
    expect(q.textContent).toContain('choose any');
    const answer = container.querySelector('.answers')!;
    expect(container.textContent).toContain('Your answer');
    expect([...answer.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['Which colour?', 'Which sizes?']);
    expect([...answer.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['Teal', 'Small']);
    expect(container.querySelector('.tool-line')).toBeNull();
  });

  it('"Waiting for your answer" does not point at a question asked with a card', () => {
    const before: Item = { id: 'x0', ts: 0, kind: 'text', text: 'Which colour do you want?' };
    expect(openQuestion([before, items[1]!, items[2]!])).toBeNull();
    expect(openQuestion([before, items[2]!])).toBe('x0');
  });
});
