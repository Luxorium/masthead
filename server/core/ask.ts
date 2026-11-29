// The lead's questions to the person (ask_person, docs/plans/0.3.0/answer-choices.md). The tool returns
// at once; the question stays open as a card, saved with the conversation, and the person's answer goes
// to the lead as their message. This file holds the parts that do not need the conversation: the
// tool's definition, checking what the model sent, and the wording.
import type { JSONSchema, ToolDef } from '../backends/types.js';
import { ASK_TOOL, type OpenAsk, type Question, type QuestionAnswer } from '../../shared/protocol.js';

export const MAX_QUESTIONS = 4;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;
const MAX_QUESTION = 500;
const MAX_LABEL = 100;
const MAX_DESCRIPTION = 200;
/** A typed answer longer than this is cut (the person's ordinary messages have their own, larger cap). */
const MAX_ANSWER = 4000;

/** What the tool returns to the lead. */
export const ASK_SHOWN = 'Shown to the person as a card. Their answer arrives later as their message: end your turn now unless you have other work that does not depend on it.';
/** Put before what is delivered to the lead while its question is open (a report wakes it, say). */
export const ASK_STILL_OPEN = '[Your question to the person is still open; their answer will come as their message. Do not ask it again.]';
/** Put before the next thing delivered to the lead after the person closed its question without answering. */
export const ASK_CLOSED = '[The person closed your question without answering.]';
/** In the lead's chat, for the person, when they close the card. */
export const ASK_CLOSED_NOTICE = 'You closed the question without answering.';

const str = (min: number, max: number, description?: string): JSONSchema => ({ type: 'string', minLength: min, maxLength: max, ...(description ? { description } : {}) });

/** The ask_person tool for the lead; `ask` is the conversation's (Conversation.ask). */
export function askToolDef(ask: (input: unknown) => string): ToolDef {
  return {
    name: ASK_TOOL,
    description:
      'Ask the person to choose: they see your options as buttons and can also type their own answer. Use it instead of ending a message with a question. The answer arrives later as their message: end your turn unless you have other work that does not depend on it.',
    input: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_QUESTIONS,
          items: {
            type: 'object',
            properties: {
              question: str(1, MAX_QUESTION),
              options: {
                type: 'array',
                minItems: MIN_OPTIONS,
                maxItems: MAX_OPTIONS,
                items: { type: 'object', properties: { label: str(1, MAX_LABEL), description: str(0, MAX_DESCRIPTION, 'Optional, short') }, required: ['label'], additionalProperties: false },
              },
              multiSelect: { type: 'boolean', description: 'Several may be chosen' },
            },
            required: ['question', 'options'],
            additionalProperties: false,
          },
        },
      },
      required: ['questions'],
      additionalProperties: false,
    },
    run: async (raw) => ask((raw as { questions?: unknown } | null)?.questions),
  };
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * The questions the model sent, checked again (the schema said what they must be; a backend may not
 * enforce it), or the error it is told. Also reads a saved question back.
 */
export function readQuestions(raw: unknown): Question[] | string {
  if (!Array.isArray(raw) || raw.length < 1) return 'Error: give one to four questions.';
  if (raw.length > MAX_QUESTIONS) return `Error: at most ${MAX_QUESTIONS} questions at once.`;
  const out: Question[] = [];
  for (const q of raw as Array<Record<string, unknown> | null>) {
    const question = text(q?.question, MAX_QUESTION);
    if (!question) return 'Error: every question needs its text.';
    const options = (Array.isArray(q?.options) ? (q.options as Array<Record<string, unknown> | null>) : []).flatMap((o) => {
      const label = text(o?.label, MAX_LABEL);
      const description = text(o?.description, MAX_DESCRIPTION);
      return label ? [{ label, ...(description ? { description } : {}) }] : [];
    });
    // The same label twice could not tell the person's choices apart.
    if (new Set(options.map((o) => o.label)).size !== options.length) return `Error: two options of "${question}" have the same label.`;
    if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) return `Error: each question needs ${MIN_OPTIONS} to ${MAX_OPTIONS} options; the person can always type their own answer.`;
    // Answers come back keyed by question text.
    if (out.some((o) => o.question === question)) return 'Error: two questions have the same text.';
    out.push({ question, options, ...(q?.multiSelect === true ? { multiSelect: true } : {}) });
  }
  return out;
}

/** A saved open question, or null when it is not one this version can show. */
export function readOpenAsk(raw: unknown, leadId: string): OpenAsk | null {
  const a = raw as Partial<OpenAsk> | null | undefined;
  if (!a || typeof a.id !== 'string' || !a.id || a.agentId !== leadId) return null;
  const questions = readQuestions(a.questions);
  if (typeof questions === 'string') return null;
  return { id: a.id, agentId: a.agentId, questions, ts: typeof a.ts === 'number' ? a.ts : Date.now() };
}

/**
 * The person's answer as the message the lead gets (and the person sees): one line per question,
 * "Which database? → Postgres". `answers` comes from the page, keyed by question text (as for the
 * program's own question card, PermissionCard.svelte); a question without one reads "(no answer)".
 */
export function answerMessage(asked: Question[], given: Record<string, unknown>): { text: string; answers: QuestionAnswer[] } {
  const answers = asked.map((q) => {
    const a = given[q.question];
    const answer = typeof a === 'string' && a.trim() ? a.trim().slice(0, MAX_ANSWER) : '(no answer)';
    return { question: q.question, answer };
  });
  return { text: answers.map((a) => `${a.question} → ${a.answer}`).join('\n'), answers };
}
