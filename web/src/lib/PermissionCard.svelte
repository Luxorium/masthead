<script lang="ts" module>
  // When the person last pressed a key anywhere, so a new card does not take focus mid-typing.
  let lastKey = 0;
  if (typeof window !== 'undefined') window.addEventListener('keydown', () => (lastKey = Date.now()), true);
</script>

<script lang="ts">
  import { T } from './text.ts';
  import { onMount, tick } from 'svelte';
  import { displayName, isAskTool, type PermissionRequest } from '../../../shared/protocol.ts';
  import { store } from './store.svelte.ts';
  import { toolLine } from './tools.ts';
  import DiffView from './transcript/DiffView.svelte';
  import { fileChanges } from './diff.ts';
  import { hasHidden, showHidden } from './visible.ts';

  let { request }: { request: PermissionRequest } = $props();

  // For questions: the options ticked per question, and any free-text answer.
  let picked = $state<Record<number, string[]>>({});
  let other = $state<Record<number, string>>({});
  let showDetail = $state(false);
  let card = $state<HTMLDivElement | null>(null);

  // The card takes focus when it appears so the keyboard can reach it, unless the person is typing:
  // a key pressed in the last 1.5 s, text in the field they are in, or focus already on another card.
  // Focus goes to the card itself, not to Allow, so a stray Enter answers nothing.
  onMount(() => {
    const active = document.activeElement as HTMLElement | null;
    const typing = Date.now() - lastKey < 1500;
    const field = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement ? active.value.trim().length > 0 : !!active?.isContentEditable;
    const onCard = !!active?.closest('.card[role="alertdialog"]');
    if (!typing && !field && !onCard) card?.focus({ preventScroll: true });
  });

  const line = $derived(toolLine(request.toolName, request.input));
  /** A file change drawn as a diff. Codex's apply_patch may also ask to write anywhere in a folder. */
  const files = $derived(request.kind === 'permission' ? fileChanges(request.toolName, request.input) : null);
  const grantRoot = $derived.by(() => {
    const root = files ? (request.input as Record<string, unknown>).grantRoot : undefined;
    return typeof root === 'string' && root ? root : undefined;
  });
  /** A command's working folder, when the program gives one (Codex does). */
  const cwd = $derived.by(() => {
    const dir = (request.input as Record<string, unknown> | null)?.cwd;
    return typeof dir === 'string' && dir ? dir : undefined;
  });
  const wants = $derived(
    request.toolName !== 'other' && typeof T.wants[request.toolName] === 'string'
      ? (T.wants[request.toolName] as string)
      : T.wants.other(request.toolName.replace(/^mcp__/, '').replace(/__/g, ' · ')),
  );
  const detail = $derived.by(() => {
    const i = (request.input ?? {}) as Record<string, unknown>;
    if (typeof i.command === 'string') return i.command;
    try {
      return JSON.stringify(request.input, null, 2);
    } catch {
      return String(request.input);
    }
  });
  const isCommand = $derived(typeof (request.input as Record<string, unknown> | null)?.command === 'string');
  /**
   * What the person must know before allowing a change or command: hidden characters in it (drawn as
   * marks, visible.ts), a shortened line or lines left out (all of it is under Show details), and a Write
   * replacing the whole file.
   */
  const strange = $derived(isCommand ? hasHidden(detail) || hasHidden(cwd) : !!files && (files.some((f) => f.strange) || hasHidden(grantRoot)));
  const partial = $derived(!!files?.some((f) => f.cut || f.hidden > 0 || f.binary));
  const writes = $derived(!!files?.some((f) => f.action === 'write'));

  const questions = $derived(request.questions ?? []);
  const optionsOf = (qi: number) => (Array.isArray(questions[qi]?.options) ? questions[qi]!.options : []);
  /** One question, one choice: a click on an option is the answer (no Answer button needed). */
  const oneClick = $derived(questions.length === 1 && !questions[0]!.multiSelect);
  const name = $derived(displayName(request.agentName));
  /** The most options any question has: the number keys reach that far (none, no hint). */
  const keyCount = $derived(Math.min(9, Math.max(0, ...questions.map((_, qi) => optionsOf(qi).length))));

  function toggle(qi: number, label: string, multi: boolean) {
    const now = picked[qi] ?? [];
    if (multi) picked[qi] = now.includes(label) ? now.filter((l) => l !== label) : [...now, label];
    else picked[qi] = [label];
    if (!multi) other[qi] = '';
    if (oneClick) submitAnswers();
  }

  const answered = (qi: number) => (picked[qi]?.length ?? 0) > 0 || (other[qi] ?? '').trim().length > 0;
  const complete = $derived(questions.every((_, qi) => answered(qi)));

  /** The card is gone once answered: the keyboard goes back to the message box, not to the page's top. */
  function refocus() {
    const box = document.getElementById('message');
    if (box && card?.contains(document.activeElement)) box.focus();
  }

  function skip() {
    refocus();
    store.answer(request.id, 'deny');
  }

  /** Number keys pick an option of the question that holds focus, or of the first unanswered one. */
  function onKey(e: KeyboardEvent) {
    if (request.kind !== 'question' || !store.mayAnswer || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const n = /^[1-9]$/.test(e.key) ? Number(e.key) : 0;
    if (!n) return;
    const holder = (e.target as HTMLElement | null)?.closest?.('fieldset[data-qi]');
    const qi = holder ? Number(holder.getAttribute('data-qi')) : Math.max(0, questions.findIndex((_, i) => !answered(i)));
    const opt = optionsOf(qi)[n - 1];
    if (!opt) return;
    e.preventDefault();
    const multi = !!questions[qi]!.multiSelect;
    toggle(qi, opt.label, multi);
    if (oneClick) return;
    // Several may be chosen: stay on this question. One choice: go on to the next, or to Answer.
    void tick().then(() => {
      const next = multi ? card?.querySelectorAll<HTMLElement>(`fieldset[data-qi="${qi}"] .option`)[n - 1] : (card?.querySelector<HTMLElement>(`fieldset[data-qi="${qi + 1}"] .option`) ?? card?.querySelector<HTMLElement>('.btn.primary'));
      next?.focus();
    });
  }

  function onOtherKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && complete) {
      e.preventDefault();
      submitAnswers();
    }
  }

  function submitAnswers() {
    const answers = new Map<string, string>();
    (request.questions ?? []).forEach((q, qi) => {
      const parts = [...(picked[qi] ?? [])];
      const free = (other[qi] ?? '').trim();
      if (free) parts.push(free);
      const answer = parts.join(', ');
      // Claude Code's AskUserQuestion takes answers keyed by question text (sdk-tools.d.ts), so two
      // questions with the same text share one entry: both answers are kept, in order, separated by " | ".
      const previous = answers.get(q.question);
      answers.set(q.question, previous === undefined ? answer : `${previous} | ${answer}`);
    });
    refocus();
    store.answer(request.id, 'allow', Object.fromEntries(answers));
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (number keys pick options; the card is an alertdialog) -->
<div
  bind:this={card}
  class="card"
  class:question={request.kind === 'question'}
  role="alertdialog"
  tabindex="-1"
  aria-label={request.kind === 'question' ? T.card.question(name) : T.card.permission(name)}
  aria-describedby={request.kind === 'question' && store.mayAnswer && keyCount > 0 ? `keys-${request.id}` : undefined}
  onkeydown={onKey}
>
  {#if request.kind === 'question'}
    <div class="head"><span class="who">{name}</span> <span class="what">{T.card.asks}</span></div>
    {#each questions as q, qi (qi)}
      <fieldset data-qi={qi}>
        <legend>{q.question}{#if q.multiSelect}{" "}<span class="several">({T.card.several})</span>{/if}</legend>
        <div class="options">
          {#each optionsOf(qi) as opt, oi (oi)}
            <button
              class="option"
              disabled={!store.mayAnswer}
              class:on={picked[qi]?.includes(opt.label)}
              onclick={() => toggle(qi, opt.label, !!q.multiSelect)}
              aria-pressed={oneClick ? undefined : !!picked[qi]?.includes(opt.label)}
              aria-keyshortcuts={oi < 9 ? String(oi + 1) : undefined}
            >
              <span class="opt-label">{#if oi < 9}<span class="key" aria-hidden="true">{oi + 1}</span>{/if}{opt.label}</span>
              {#if opt.description}<span class="opt-desc">{opt.description}</span>{/if}
            </button>
          {/each}
        </div>
        <input class="other" disabled={!store.mayAnswer} placeholder={T.card.other} aria-label={T.card.other} bind:value={other[qi]} oninput={() => !q.multiSelect && (picked[qi] = [])} onkeydown={onOtherKey} />
      </fieldset>
    {/each}
    {#if store.mayAnswer}
      <div class="actions">
        {#if keyCount > 0}<span class="keys" id={`keys-${request.id}`}>{T.card.keys(keyCount)}</span>{/if}
        <button class="btn ghost" title={isAskTool(request.toolName) ? T.card.skipAskTitle(name) : undefined} onclick={skip}>{T.card.skip}</button>
        <button class="btn primary" disabled={!complete} onclick={submitAnswers}>{T.card.answer}</button>
      </div>
    {:else}
      <p class="cannot" role="note">{T.device.cannotAnswer}</p>
    {/if}
  {:else}
    <div class="head">
      <span class="who">{displayName(request.agentName)}</span>
      <span class="what">{showHidden(request.title ?? wants)}</span>
    </div>
    {#if isCommand}
      <pre class="detail">{showHidden(detail)}</pre>
      {#if cwd}<div class="cwd mono">{T.diff.inFolder(showHidden(cwd))}</div>{/if}
      {#if strange}<p class="warn">{T.diff.hiddenCommand}</p>{/if}
    {:else if files}
      <!-- Scrolls inside the card, so Allow and Deny stay in view; focusable so the keyboard can scroll it. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrolling region must take focus to be scrolled by keyboard) -->
      <div class="changes" role="region" aria-label={T.diff.region} tabindex="0"><DiffView {files} tense="asked" limit={24} /></div>
      {#if grantRoot}<p class="desc">{T.diff.grantRoot(showHidden(grantRoot))}</p>{/if}
      {#if writes}<p class="desc">{T.diff.replacesWhole}</p>{/if}
      {#if strange}<p class="warn">{T.diff.hiddenChange}</p>{/if}
      {#if partial}<p class="warn">{T.diff.partial}</p>{/if}
      <button class="more" aria-expanded={showDetail} onclick={() => (showDetail = !showDetail)}>{showDetail ? T.card.hideDetails : T.card.showDetails}</button>
      {#if showDetail}<pre class="detail">{showHidden(detail)}</pre>{/if}
    {:else}
      {#if line.target && !request.title}<div class="target mono">{line.target}</div>{/if}
      <button class="more" onclick={() => (showDetail = !showDetail)}>{showDetail ? T.card.hideDetails : T.card.showDetails}</button>
      {#if showDetail}<pre class="detail">{detail}</pre>{/if}
    {/if}
    {#if request.description}<p class="desc">{showHidden(request.description)}</p>{/if}
    {#if store.mayAnswer}
      <div class="actions">
        <button class="btn danger" onclick={() => store.answer(request.id, 'deny')}>{T.card.deny}</button>
        {#if request.canAlways}
          <button class="btn" onclick={() => store.answer(request.id, 'always')} title={T.card.alwaysTitle}>{T.card.always}</button>
        {/if}
        <button class="btn primary" onclick={() => store.answer(request.id, 'allow')}>{T.card.allow}</button>
      </div>
    {:else}
      <!-- A read-only device sees what is waiting, but the server refuses its answers: no buttons. -->
      <p class="cannot" role="note">{T.device.cannotAnswer}</p>
    {/if}
  {/if}
</div>

<style>
  .card {
    padding: 12px 14px;
    border: 1px solid var(--accent);
    border-radius: 12px;
    background: var(--raised);
    box-shadow: var(--shadow);
  }
  .card:focus {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* A long question scrolls inside the card, so the message box stays in view (phones above all). */
  .card.question {
    max-height: 50vh;
    max-height: 50dvh;
    overflow-y: auto;
  }
  .card > .head + fieldset {
    margin-top: 8px;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 14px;
  }
  .who {
    font-weight: 600;
  }
  .target {
    margin-top: 4px;
    overflow-wrap: anywhere;
  }
  .detail {
    margin: 8px 0 0;
    padding: 8px 10px;
    max-height: 200px;
    overflow: auto;
    border-radius: 8px;
    background: var(--code-bg);
    color: var(--code-text);
    font: 12.5px/1.5 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .cwd {
    margin-top: 4px;
    font-size: 12px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .changes {
    margin-top: 8px;
    max-height: min(40vh, 360px);
    max-height: min(40dvh, 360px);
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
  }
  .warn {
    margin: 8px 0 0;
    font-size: 13px;
    font-weight: 600;
  }
  .changes ~ .more {
    margin-top: 8px;
  }
  @media (pointer: coarse), (max-width: 599px) {
    .changes ~ .more {
      min-height: 44px;
    }
  }
  .more {
    margin-top: 4px;
    font-size: 12.5px;
    color: var(--muted);
    text-decoration: underline;
  }
  .desc {
    margin: 8px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .cannot {
    margin: 12px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
  }
  fieldset {
    margin: 0 0 12px;
    padding: 0;
    border: 0;
  }
  legend {
    padding: 0;
    margin-bottom: 8px;
    font-weight: 600;
  }
  .options {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 6px;
  }
  .option {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    text-align: left;
  }
  .option:hover {
    border-color: var(--muted);
  }
  .option.on {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .opt-label {
    font-size: 14px;
    font-weight: 500;
  }
  .opt-desc {
    font-size: 12.5px;
    color: var(--muted);
  }
  .key {
    display: inline-grid;
    place-items: center;
    min-width: 18px;
    height: 18px;
    margin-right: 7px;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    font: 11px/1 var(--mono);
    color: var(--muted);
    vertical-align: 1px;
  }
  .several {
    font-weight: 400;
    color: var(--muted);
  }
  .keys {
    margin-right: auto;
    align-self: center;
    font-size: 12px;
    color: var(--faint);
  }
  @media (pointer: coarse) {
    .option {
      min-height: 44px;
      justify-content: center;
    }
    .other {
      min-height: 44px;
    }
    .actions .btn {
      min-height: 44px;
    }
    /* No keyboard to speak of: no key numbers. */
    .key,
    .keys {
      display: none;
    }
  }
  .other {
    width: 100%;
    margin-top: 6px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    font-size: 13.5px;
  }
</style>
