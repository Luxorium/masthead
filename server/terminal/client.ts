import { homedir } from 'node:os';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { clearScreenDown, createInterface, cursorTo, emitKeypressEvents, moveCursor } from 'node:readline';
import type { Key } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { ReadStream, WriteStream } from 'node:tty';
import type { Item, Question } from '../../shared/protocol.js';
import { CLAUDE_PROFILE, VERSION } from '../../shared/protocol.js';
import type { ClientMsgV2, ServerMsgV2 } from '../../shared/protocol-v2.js';
import { TerminalEditor } from './editor.js';
import { renderDraft, renderPending, renderTerminalScreen, renderTranscriptItem, wrapTerminalRow } from './render.js';
import { TerminalSession } from './session.js';
import type { TerminalPending } from './session.js';
import { sanitizeTerminalText, terminalTextWidth } from './text.js';

export interface TerminalConnection {
  send(message: ClientMsgV2): void;
  subscribe(onEvent: (message: ServerMsgV2) => void, onClose: (reason: string) => void): () => void;
  close(): void;
}

interface TerminalOptions {
  input?: Readable & Partial<Pick<ReadStream, 'isTTY' | 'isRaw' | 'setRawMode'>>;
  output?: Writable & Partial<Pick<WriteStream, 'isTTY' | 'columns' | 'rows'>>;
  cwd?: string;
  term?: string;
}

const HELP = [
  'Chats: /new [folder], /history, /resume N, /transcript, /older',
  'Teams: /profiles, /profile N, /team, /agent NAME or N, /lead',
  'Requests: /pending, /review N, /allow N, /deny N, /answer N, /trust N, /cancel N',
  'Work: /stop stops the chat. /details N shows a tool call. /send TEXT sends an agent command.',
  'Enter sends. Tab completes /commands. Up and Down recall input. Ctrl+C clears input or leaves a form.',
  'Ctrl+D on empty input or /quit detaches. Work can continue.',
];
const COMMANDS = [
  '/agent', '/allow', '/answer', '/cancel', '/compact', '/deny', '/details', '/help', '/history', '/lead',
  '/new', '/older', '/pending', '/profile', '/profiles', '/quit', '/resume', '/review', '/send', '/stop',
  '/transcript', '/trust',
] as const;
const TONES = { brand: 36, you: 32, reply: 37, request: 33, error: 31, tool: 34 };

type QuestionForm = { id: string; questions: Question[]; answers: Map<string, string>; index: number };
const number = (value: string): number => /^[1-9]\d*$/.test(value) ? Number(value) : 0;
const requestId = (entry: TerminalPending): string => entry.kind === 'folder' ? entry.check.id : entry.request.id;

/** Run a keyboard-only client on an already-open transport. Exiting only detaches this client. */
export async function runTerminal(connection: TerminalConnection, options: TerminalOptions = {}): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const cwd = options.cwd ?? process.cwd();
  const term = options.term ?? process.env.TERM;
  const interactive = term !== 'dumb' && input.isTTY && output.isTTY && !!input.setRawMode;
  const bracketedPaste = interactive && term !== 'linux';
  const color = interactive && !Object.hasOwn(process.env, 'NO_COLOR');
  const wasRaw = input.isRaw === true;
  const editor = new TerminalEditor();
  const session = new TerminalSession(message => connection.send(message));
  const state = session.state;
  let folder = cwd;
  let profile: string | null = null;
  let historyIds: string[] = [];
  let teamIds: string[] = [];
  let profileIds: string[] = [];
  let question: QuestionForm | null = null;
  let pager: { rows: string[]; offset: number } | null = null;
  let pendingCount = 0;
  const pendingNumbers = new Map<string, number>();
  const tools = new Map<string, number>();
  const shownItems = new Map<string, Item>();
  let shownPending = new Set<string>();
  let view: { conv: string | null; agent: string | null } | undefined;
  let shownStatus: string | null = null;
  let shownError: string | null = null;
  let shownAgent = '';
  let canPageBack = false;
  let draftRows = 0;
  let promptVisible = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = true;
  let completions: string[] = [];
  let preview: { draft: typeof state.draft; width: number; rows: string[] } | undefined;
  let commandRows: string[] = [];
  let deferredRows: string[] = [];
  let deferredOverflow = false;
  let olderRequested = false;
  let done = false;
  let settle!: (code: number) => void;
  const completed = new Promise<number>(resolve => { settle = resolve; });
  let unsubscribe: (() => void) | undefined;
  let lines: ReturnType<typeof createInterface> | undefined;

  const width = (): number => Math.max(1, output.columns ?? 80);
  const pageSize = (): number => Math.max(1, (output.rows ?? 24) - 4);
  const wrap = (text: string): string[] => wrapTerminalRow(text, width());
  const styled = (text: string, tone: keyof typeof TONES): string => color ? '\u001b[1;' + TONES[tone] + 'm' + text + '\u001b[0m' : text;
  const currentChat = () => state.conversations.find(chat => chat.id === state.convId);
  const currentAgent = () => state.agents.find(agent => agent.id === state.agentId);
  const numbered = (entry: TerminalPending) => {
    const id = requestId(entry);
    let n = pendingNumbers.get(id);
    if (!n) { n = ++pendingCount; pendingNumbers.set(id, n); }
    return n;
  };

  function erase(): void {
    if (!interactive || !promptVisible) return;
    if (draftRows) moveCursor(output, 0, -draftRows);
    cursorTo(output, 0);
    clearScreenDown(output);
    draftRows = 0;
    promptVisible = false;
  }

  function print(rows: string[]): void {
    if (rows.length) output.write(rows.join('\n') + '\n');
  }

  function finish(code: number, message: string): void {
    if (done) return;
    done = true;
    clearTimeout(timer);
    try {
      erase();
      if (promptVisible) output.write('\n');
      if (message) print([sanitizeTerminalText(message)]);
    } finally {
      settle(code);
    }
  }

  function nextPage(): void {
    if (!pager) return;
    const { rows, offset } = pager;
    if (offset >= rows.length) { pager = null; return; }
    const end = offset + pageSize();
    commandRows.push(...rows.slice(offset, end));
    pager.offset = end;
    commandRows.push(end < rows.length ? 'Enter for more, or q to return.' : 'End. Enter or q to return.');
  }

  function show(rows: string[]): void {
    if (!interactive || rows.length <= pageSize()) {
      for (const row of rows) commandRows.push(row);
    } else {
      pager = { rows, offset: 0 };
      nextPage();
    }
  }

  function location(path: string): string {
    const prefix = relative(homedir(), path);
    const local = !prefix || prefix !== '..' && !prefix.startsWith('..' + sep) && !isAbsolute(prefix);
    const shown = local ? (prefix ? '~' + sep + prefix : '~') : path;
    return terminalTextWidth(shown) > width() - 8 ? '…' + sep + basename(path) : shown;
  }

  function renderItem(item: Item): string[] {
    if (item.kind === 'tool') {
      let n = tools.get(item.id);
      if (!n) { n = tools.size + 1; tools.set(item.id, n); }
      const label = '[' + n + '] ';
      const [summary] = renderTranscriptItem(item, Math.max(1, width() - label.length));
      return wrap(label + (summary ?? 'Tool')).map(row => styled(row, 'tool'));
    }
    const rows = renderTranscriptItem(item, width());
    const first = rows[0];
    if (first !== undefined) {
      const tone = item.kind === 'user' ? 'you' : item.kind === 'text' ? 'reply'
        : item.kind === 'notice' && item.level === 'error' ? 'error' : undefined;
      const colon = first.indexOf(':');
      if (tone && colon >= 0) rows[0] = styled(first.slice(0, colon), tone) + first.slice(colon);
    }
    return rows;
  }

  function showChat(items = false): void {
    const chat = currentChat();
    const wantProfile = chat ? chat.profileId ?? CLAUDE_PROFILE : profile ?? state.defaultProfile;
    const selected = state.profiles.find(entry => entry.id === wantProfile);
    const rows = renderTerminalScreen({
      width: width(), heading: false, mode: 'chat', conversation: chat ? { ...chat, cwd: location(chat.cwd) } : null,
      agents: state.agents, selectedAgentId: state.agentId, more: state.page.more,
    });
    if (!chat) rows.push('New chat', ...wrap('Folder: ' + location(folder)));
    if (selected) rows.push(...wrap('Team profile: ' + selected.label));
    else if (chat?.team?.length) rows.push(...wrap('Team: ' + chat.team.map(tier => tier.label).join(' → ')));
    if (!chat) rows.push('', ...wrap('Enter to send  /history to resume  /help for keys'), ...wrap(interactive ? 'Tab completes commands. Up and Down recall input.' : 'Enter /quit to detach.'));
    if (items) for (const item of state.items) for (const row of renderItem(item)) rows.push(row);
    if (items) show(rows);
    else commandRows.push(...rows);
  }

  function showQuestion(form: QuestionForm): void {
    const q = form.questions[form.index]!;
    const rows = [sanitizeTerminalText(q.question)];
    if (q.multiSelect) rows.push('Enter choice numbers separated by commas, or type your own answer.');
    else rows.push('Enter a choice number, or type your own answer.');
    q.options.forEach((option, i) => {
      rows.push('  ' + (i + 1) + '. ' + sanitizeTerminalText(option.label));
      if (option.description) rows.push('     ' + sanitizeTerminalText(option.description));
    });
    rows.push('/text VALUE enters a literal answer. /back leaves the question open.');
    show(rows.flatMap(wrap));
  }

  function answer(text: string): void {
    const form = question!;
    if (text === '/back') { question = null; return; }
    if (!state.pending.some(entry => entry.kind === 'question' && entry.request.id === form.id)) {
      question = null;
      commandRows.push('That question was closed. Nothing was sent.');
      return;
    }
    if (!text) { showQuestion(form); return; }
    const q = form.questions[form.index]!;
    const literal = text.startsWith('/text ');
    let value = literal ? text.slice(6).trim() : text;
    if (!literal && (q.multiSelect ? /^\d+(?:\s*,\s*\d+)*$/.test(text) : /^\d+$/.test(text))) {
      const picks = [...new Set(text.split(',').map(s => Number(s.trim())))];
      const choices = picks.map(n => q.options[n - 1]?.label);
      if (choices.some(choice => choice === undefined)) { commandRows.push('That choice number is not listed.'); return; }
      value = choices.join(', ');
    }
    if (!value) { commandRows.push('Enter an answer.'); return; }
    const previous = form.answers.get(q.question);
    form.answers.set(q.question, previous === undefined ? value : previous + ' | ' + value);
    form.index++;
    if (form.index === form.questions.length) {
      session.decide(form.id, 'allow', { answers: Object.fromEntries(form.answers) });
      question = null;
    } else {
      showQuestion(form);
    }
  }

  function requestAction(command: string, argument: string): void {
    const n = number(argument);
    const entry = state.pending.find(entry => pendingNumbers.get(requestId(entry)) === n);
    if (!entry) { commandRows.push('Use a currently open request number from /pending.'); return; }
    if (command === 'review') {
      show(renderPending([entry], width(), [n]));
    } else if (entry.kind === 'folder' && (command === 'trust' || command === 'cancel')) {
      if (command === 'trust' && entry.check.blocked) {
        commandRows.push('This review is blocked. Use /cancel ' + n + ', fix the folder settings, and try again.');
      } else {
        session.answerFolder(entry.check.id, command);
      }
    } else if (entry.kind === 'permission' && (command === 'allow' || command === 'deny')) {
      session.decide(entry.request.id, command);
    } else if (entry.kind === 'question' && command === 'answer' && entry.request.questions?.length) {
      question = { id: entry.request.id, questions: entry.request.questions, answers: new Map(), index: 0 };
      showQuestion(question);
    } else {
      commandRows.push('That action is not available for this request. Use /review ' + n + '.');
    }
  }

  function send(text: string): void {
    if (state.convId && !state.agentId) { commandRows.push('The conversation is loading. Try again shortly.'); return; }
    session.sendMessage(text, { cwd: folder, ...(profile ? { profile } : {}) });
  }

  function handle(line: string): void {
    const text = line.trim();
    if (text === '/quit' || text === '/exit') { finish(0, 'Detached from Masthead.'); return; }
    if (pager) {
      if (!text) nextPage();
      else if (text === 'q' || text === '/back') pager = null;
      else commandRows.push('Enter for more, or q to return.');
      return;
    }
    if (question) {
      answer(text);
      return;
    }
    if (!text) return;
    const match = !/[\r\n]/.test(text) && /^\/([a-z][a-z-]*)(?:\s+(.*))?$/i.exec(text);
    const command = match && match[1]?.toLowerCase();
    const argument = match && match[2] || '';
    if (command === 'quit' || command === 'exit') { finish(0, 'Detached from Masthead.'); return; }
    if (command === 'help') { show(HELP.flatMap(wrap)); return; }
    if (!state.ready) { commandRows.push('Connecting to Masthead. Try again shortly.'); return; }
    switch (command) {
      case 'new':
        if (session.newConversation()) {
          const path = argument === '~' ? homedir() : argument.startsWith('~/') || argument.startsWith('~\\')
            ? resolve(homedir(), argument.slice(2)) : resolve(cwd, argument);
          folder = path;
          profile = null;
          if (view?.conv === null) showChat();
        }
        break;
      case 'history':
        historyIds = state.conversations.map(chat => chat.id);
        show(renderTerminalScreen({ width: width(), heading: false, mode: 'history', conversations: state.conversations }));
        break;
      case 'resume': {
        const id = historyIds[number(argument) - 1] ?? state.conversations.find(chat => chat.id === argument)?.id;
        if (id) session.selectConversation(id);
        else commandRows.push('Use /history, then /resume N.');
        break;
      }
      case 'team':
        teamIds = state.agents.map(agent => agent.id);
        show(renderTerminalScreen({ width: width(), heading: false, mode: 'team', agents: state.agents, selectedAgentId: state.agentId }));
        break;
      case 'agent': {
        const id = teamIds[number(argument) - 1] ?? state.agents.find(agent => agent.name.toLowerCase() === argument.toLowerCase())?.id;
        if (id) session.selectAgent(id);
        else commandRows.push('Use /team, then /agent NAME or /agent N.');
        break;
      }
      case 'lead': {
        const id = currentChat()?.leadId;
        if (id) session.selectAgent(id);
        else commandRows.push('Open a chat first.');
        break;
      }
      case 'profiles':
        profileIds = state.profiles.map(entry => entry.id);
        show(['Team profiles', ...state.profiles.map((entry, i) => {
          const backend = state.backends.find(backend => backend.id === entry.tiers[0]?.backend);
          return sanitizeTerminalText('[' + (i + 1) + '] ' + entry.label +
            ((profile ?? state.defaultProfile) === entry.id ? ' (selected)' : '') +
            (backend && !backend.available ? ' (lead program unavailable)' : '') +
            ' — ' + entry.tiers.map(tier => tier.label).join(' → '));
        }), 'Use /profile N for the next chat.'].flatMap(wrap));
        break;
      case 'profile': {
        if (state.convId) { commandRows.push('Use /new before choosing a profile for a new chat.'); break; }
        const id = profileIds[number(argument) - 1] ?? argument;
        const choice = state.profiles.find(entry => entry.id === id);
        if (!choice) { commandRows.push('Use /profiles, then /profile N.'); break; }
        profile = choice.id;
        commandRows.push('Team profile: ' + sanitizeTerminalText(choice.label));
        break;
      }
      case 'transcript':
        showChat(true);
        break;
      case 'details': {
        const n = number(argument);
        const tool = state.items.find(item => item.kind === 'tool' && tools.get(item.id) === n);
        if (!tool) commandRows.push('Use a tool number from the transcript.');
        else show(renderTranscriptItem(tool, width(), { toolDetails: true }));
        break;
      }
      case 'older':
        if (!state.page.more) commandRows.push('No earlier messages are loaded or available.');
        else if (!state.page.loading) { olderRequested = true; session.older(); }
        break;
      case 'pending':
        show(renderPending(state.pending, width(), state.pending.map(numbered)));
        break;
      case 'review': case 'allow': case 'deny': case 'trust': case 'cancel': case 'answer':
        requestAction(command, argument);
        break;
      case 'stop':
        session.stop();
        break;
      case 'send':
        if (!argument) commandRows.push('Use /send followed by the text to send.');
        else send(argument);
        break;
      case 'compact':
        send(line);
        break;
      default:
        if (command) commandRows.push('Unknown terminal command. Use /help, or /send to pass it to the agent.');
        else send(line);
    }
  }

  function collectRows(): { commands: string[]; updates: string[] } {
    const agent = currentAgent();
    const oldView = view;
    const changedView = !oldView || oldView.conv !== state.convId || oldView.agent !== state.agentId;
    if (state.ready && changedView) {
      view = { conv: state.convId, agent: state.agentId };
      shownItems.clear();
      tools.clear();
      if (oldView?.conv !== state.convId) teamIds = [];
      shownAgent = '';
      canPageBack = false;
      olderRequested = false;
      if (!oldView) {
        commandRows.push(...wrap('MASTHEAD  /  ' + VERSION).map(row => styled(row, 'brand')), '');
      }
      if (!state.convId || agent) showChat();
    }
    const commands = commandRows;
    commandRows = [];
    const rows: string[] = [];
    if (state.status && state.status !== shownStatus) rows.push(sanitizeTerminalText(state.status) + '.');
    if (state.error && state.error !== shownError) {
      const inTranscript = state.items.some(item => item.kind === 'notice' && item.level === 'error' && item.text === state.error);
      if (!inTranscript) for (const row of wrap('Error: ' + state.error)) rows.push(styled(row, 'error'));
      if (interactive && state.failedSend) rows.push('Up recalls your earlier input.');
    }
    shownStatus = state.status;
    shownError = state.error;
    if (agent) {
      const status = agent.waitUntil ? 'waiting for news' : agent.status;
      const label = agent.name + ' ' + status + (agent.parked ? ' (place released)' : '');
      if (shownAgent && label !== shownAgent && status !== 'idle' && status !== 'running' && status !== 'done') {
        rows.push(...wrap(label + '.'));
      }
      shownAgent = label;
    }
    const itemRows: string[] = [];
    for (const item of state.items) {
      const previous = shownItems.get(item.id);
      if (previous === item) continue;
      shownItems.set(item.id, item);
      if (item.kind === 'tool' && (!item.done || previous?.kind === 'tool' && previous.done && previous.isError === item.isError)) continue;
      for (const row of renderItem(item)) itemRows.push(row);
    }
    if (itemRows.length && olderRequested && !state.page.loading) {
      olderRequested = false;
      show(['Earlier transcript', ...itemRows]);
    } else if (interactive && itemRows.length > pageSize()) {
      rows.push(...wrap('Recent transcript. Use /transcript to page through loaded messages.'));
      rows.push(...itemRows.slice(-Math.max(1, pageSize() - 2)));
    } else {
      for (const row of itemRows) rows.push(row);
    }
    if (state.page.more && !canPageBack) rows.push('Use /older to load earlier messages.');
    canPageBack = state.page.more;
    const nextPending = new Set(state.pending.map(requestId));
    const added = state.pending.filter(entry => !shownPending.has(requestId(entry)));
    const removed = [...shownPending].filter(id => !nextPending.has(id));
    shownPending = nextPending;
    for (const id of removed) {
      const n = pendingNumbers.get(id);
      if (n) { rows.push('Request [' + n + '] closed.'); pendingNumbers.delete(id); }
    }
    for (const entry of added) {
      const n = numbered(entry);
      const details = renderPending([entry], width(), [n]);
      if (details.length <= pageSize() && !pager) rows.push(styled(details[0]!, 'request'), ...details.slice(1));
      else rows.push(...wrap('Request [' + n + '] — /review ' + n + ' to read the details.').map(row => styled(row, 'request')));
    }
    if (commandRows.length) { for (const row of commandRows) commands.push(row); commandRows = []; }
    return { commands, updates: rows };
  }

  function paint(): void {
    timer = undefined;
    if (done) return;
    const { commands: rows, updates } = dirty ? collectRows() : { commands: [], updates: [] };
    dirty = false;
    if (pager) {
      if (deferredRows.length + updates.length > 80) deferredOverflow = true;
      deferredRows = deferredRows.concat(updates).slice(-80);
    } else {
      if (deferredOverflow) rows.push(...wrap('More output arrived while reading. Use /transcript to review it.'));
      rows.push(...deferredRows);
      for (const row of updates) rows.push(row);
      deferredRows = [];
      deferredOverflow = false;
    }
    const agent = currentAgent();
    const prompt = pager ? 'page> ' : question ? 'answer> ' : sanitizeTerminalText(agent?.name ?? 'masthead') + '> ';
    if (interactive) {
      erase();
      print(rows);
      const draft = state.draft;
      const maxDraftRows = Math.max(0, Math.min(4, (output.rows ?? 24) - 2));
      const columns = Math.max(1, width() - 1);
      if (maxDraftRows && completions.length) {
        const suggestions = wrapTerminalRow(completions.join('  '), columns).slice(0, maxDraftRows);
        print(suggestions);
        draftRows = suggestions.length;
      } else if (draft && maxDraftRows && !pager && !question) {
        if (preview?.draft !== draft || preview.width !== columns) {
          const lastText = draft.text.slice(-Math.max(32, columns * 8));
          preview = { draft, width: columns, rows: renderDraft({ ...draft, text: lastText }, columns) };
        }
        const tail = preview.rows.slice(-maxDraftRows);
        print(tail);
        draftRows = tail.length;
      }
      const display = editor.display(prompt, width());
      output.write(styled(display.label, 'you') + display.text);
      cursorTo(output, display.cursor);
      promptVisible = true;
    } else if (rows.length || !promptVisible) {
      if (promptVisible) output.write('\n');
      print(rows);
      output.write(prompt);
      promptVisible = true;
    }
  }

  function schedule(refresh = true): void {
    if (refresh) dirty = true;
    if (!done && !timer) timer = setTimeout(paint, 30);
  }
  const onResize = () => schedule();

  function submit(line: string): void {
    if (done) return;
    if (!interactive) promptVisible = false;
    handle(line);
    schedule();
  }

  function onKey(text: string | undefined, key: Key): void {
    if (done) return;
    if (key.name === 'tab' && !editor.inPaste && !question && !pager) {
      completions = editor.empty ? ['Type / and press Tab to see matching commands.'] : editor.complete(COMMANDS);
      schedule(false);
      return;
    }
    completions = [];
    const action = editor.key(text, key);
    if (action === 'submit' && editor.overflow) {
      editor.clear();
      commandRows.push('Input was too long. Nothing was sent. Enter a shorter message.');
      schedule();
    } else if (action === 'submit') submit(editor.take(!question && !pager));
    else if (action === 'exit') finish(0, 'Detached from Masthead.');
    else if (action === 'cancel') {
      if (!editor.empty) editor.clear();
      else if (pager) pager = null;
      else if (question) question = null;
      else finish(0, 'Detached from Masthead.');
      schedule();
    }
    if (action) schedule(false);
  }

  const onEnd = () => finish(0, 'Detached from Masthead.');
  const onInt = () => finish(130, 'Detached from Masthead.');
  const onTerm = () => finish(143, 'Detached from Masthead.');
  const onHup = () => finish(129, '');
  const onError = (error: Error) => finish(1, 'Terminal error: ' + error.message);
  try {
    if (interactive) {
      input.setRawMode?.(true);
      emitKeypressEvents(input);
      input.on('keypress', onKey);
      input.on('end', onEnd);
      input.resume();
      if (bracketedPaste) output.write('\u001b[?2004h');
    } else {
      lines = createInterface({ input, terminal: false, crlfDelay: Infinity });
      lines.on('line', submit);
      lines.on('close', onEnd);
    }
    output.on('resize', onResize);
    input.on('error', onError);
    output.on('error', onError);
    if (input === process.stdin) {
      process.on('SIGINT', onInt);
      process.on('SIGTERM', onTerm);
      process.on('SIGHUP', onHup);
    }
    unsubscribe = connection.subscribe(message => {
      if (!done) { session.receive(message); schedule(); }
    }, reason => finish(1, 'Disconnected from Masthead: ' + reason));
    if (!done) { session.start(); schedule(); }
    return await completed;
  } catch (error) {
    finish(1, error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    clearTimeout(timer);
    input.off('keypress', onKey);
    input.off('end', onEnd);
    input.off('error', onError);
    output.off('resize', onResize);
    output.off('error', onError);
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
    process.off('SIGHUP', onHup);
    lines?.close();
    if (interactive) {
      if (bracketedPaste) output.write('\u001b[?2004l');
      input.setRawMode?.(wasRaw);
      input.pause();
    }
    unsubscribe?.();
    connection.close();
  }
}
