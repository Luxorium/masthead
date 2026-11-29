// A chat as a Markdown file, built in the page from what it already shows (tested in
// web/test/find-export.test.ts). Pure: no DOM, no store. The person's messages and the agents' answers
// in order, tool calls as one line each, notices kept, thinking left out, pictures as a placeholder.

import { displayName, type Item } from '../../../../shared/protocol.ts';
import { T } from '../text.ts';
import { askQuestions, toolLine } from '../tools.ts';

export interface ExportInput {
  title: string;
  cwd: string;
  createdAt: number;
  exportedAt: number;
  /** The agent whose chat this is (its stored name, e.g. "alpha"). */
  agentName: string;
  /** Set when a helper's chat is exported: what it was asked to do, as a short title. */
  helper?: { title?: string } | null;
  items: readonly Item[];
  /** Older messages could not be loaded: the file says so instead of looking whole. */
  incomplete?: boolean;
  /** How dates are written; the person's own locale by default. */
  date?: (ts: number) => string;
}

const defaultDate = (ts: number) => new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** One line of plain text that Markdown must not read as formatting (titles, names, tool verbs). */
export function inline(s: string): string {
  return s.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>#|~]/g, '\\$&');
}

/** A code span that holds any text, backticks included (CommonMark: a longer run of backticks around it). */
export function codeSpan(s: string): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = flat.startsWith('`') || flat.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${flat}${pad}${fence}`;
}

/**
 * Closes a code fence left open at the end of a message, so the rest of the file is not swallowed into
 * it. A fence closes only with the same character, at least as long, and nothing after it but spaces.
 */
export function closeFences(text: string): string {
  let open: { ch: string; len: number } | null = null;
  for (const line of text.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) continue;
    const ch = m[1]![0]!;
    const len = m[1]!.length;
    if (!open) {
      // A backtick fence's info string may not contain a backtick (then it is not a fence).
      if (ch === '`' && m[2]!.includes('`')) continue;
      open = { ch, len };
    } else if (ch === open.ch && len >= open.len && m[2]!.trim() === '') open = null;
  }
  return open ? `${text.replace(/\n*$/, '')}\n${open.ch.repeat(open.len)}` : text;
}

function block(text: string): string {
  return closeFences(text.replace(/\r\n?/g, '\n')).replace(/^\n+|\s+$/g, '');
}

function quote(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');
}

function pictures(n: number): string {
  return `_${T.find.mdPictures(n)}_`;
}

/** The whole chat as Markdown. */
export function chatMarkdown(input: ExportInput): string {
  const date = input.date ?? defaultDate;
  const name = displayName(input.agentName);
  const out: string[] = [];
  out.push(`# ${inline(input.title) || T.find.untitled}`, '');
  out.push(`- ${T.find.mdFolder}: ${codeSpan(input.cwd)}`);
  out.push(`- ${T.find.mdStarted}: ${inline(date(input.createdAt))}`);
  out.push(`- ${T.find.mdExported}: ${inline(date(input.exportedAt))}`);
  if (input.helper) out.push(`- ${T.find.mdHelper}: ${inline(input.helper.title ? `${name} · ${input.helper.title}` : name)}`);
  if (input.incomplete) out.push(`- ${T.find.mdIncomplete}`);
  out.push('', '---');

  // A heading each time the speaker changes; tool lines and pictures sit under the agent that made them.
  let speaker: string | null = null;
  const say = (who: string) => {
    if (speaker === who) return;
    speaker = who;
    out.push('', `## ${inline(who)}`);
  };
  for (const item of input.items) {
    switch (item.kind) {
      case 'user': {
        say(T.find.mdYou);
        const n = Array.isArray(item.images) ? item.images.length : (item.images ?? 0);
        if (n > 0) out.push('', pictures(n));
        // An answer to a question card (0.3.0 adds `answers`; `text` says the same in words).
        const answers = (item as { answers?: unknown }).answers;
        if (Array.isArray(answers) && answers.length > 0) {
          out.push('', `**${T.find.mdYourAnswer}**`, '');
          for (const a of answers as { question?: unknown; answer?: unknown }[]) out.push(`- ${inline(String(a?.question ?? ''))}: ${inline(String(a?.answer ?? ''))}`);
        } else if (item.text.trim()) out.push('', block(item.text));
        break;
      }
      case 'text':
        if (!item.text.trim()) break;
        say(name);
        out.push('', block(item.text));
        break;
      case 'thinking':
        break;
      case 'tool': {
        say(name);
        // A question card the agent asked (0.3.0 ask_person): the questions and their choices, not a tool line.
        const asked = askQuestions(item);
        if (asked) {
          out.push('', `**${inline(T.card.asked(name))}**`, '');
          for (const q of asked) out.push(`- ${inline(q.question)}${q.options.length ? ` (${q.options.map((o) => inline(o.label)).join(', ')})` : ''}`);
          break;
        }
        const line = toolLine(item.name, item.input, false);
        const target = line.target ? ` ${codeSpan(line.target)}` : '';
        out.push('', `- ${inline(line.verb)}${target}${item.isError ? ` (${T.transcript.failed})` : ''}`);
        if (item.images?.length) out.push('', pictures(item.images.length));
        break;
      }
      case 'inbound': {
        const from = displayName(item.from);
        const head = item.via === 'task' ? `${T.transcript.askedBy} ${from}` : item.via === 'report' ? T.transcript.finished(from) : T.transcript.says(from);
        speaker = null;
        say(head);
        if (item.text.trim()) out.push('', block(item.text));
        speaker = null;
        break;
      }
      case 'notice':
        if (!item.text.trim()) break;
        out.push('', quote(item.level === 'error' ? `**${T.find.mdProblem}** ${item.text}` : item.text));
        break;
    }
  }
  out.push('');
  // Messages keep their own blank lines (code blocks included): nothing here squeezes them.
  return out.join('\n');
}

/** Characters no file name may hold on Windows, macOS or Linux, controls, and text-direction marks. */
const BAD = /[\u0000-\u001f\u007f<>:"/\\|?*‎‏‪-‮⁦-⁩]/g;
/** Names Windows keeps for devices, with or without an extension. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

/**
 * A file name from a chat title that every system accepts: no reserved characters, no leading dot
 * (hidden) or trailing dot or space (Windows), at most 60 characters (well under 255 bytes in UTF-8),
 * never a device name, never empty. Ends in ".md".
 */
export function safeFileName(title: string, extra?: string): string {
  const raw = extra ? `${title} - ${extra}` : title;
  let s = raw.normalize('NFC').replace(BAD, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+/, '');
  s = [...s].slice(0, 60).join('').replace(/[.\s]+$/, '');
  if (!s) s = T.find.fileFallback;
  if (RESERVED.test(s)) s = `_${s}`;
  return `${s}.md`;
}
