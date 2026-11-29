<script lang="ts">
  import { T } from '../text.ts';
  import type { Item } from '../../../../shared/protocol.ts';
  import { toolLine } from '../tools.ts';
  import { store } from '../store.svelte.ts';
  import Thumbs from '../images/Thumbs.svelte';
  import DiffView from './DiffView.svelte';
  import { changeStat, fileChangesOnce, shellCommand, type ChangeStat } from '../diff.ts';
  import { hasHidden, showHidden } from '../visible.ts';

  let { item }: { item: Extract<Item, { kind: 'tool' }> } = $props();

  let open = $state(false);
  /** Arrived clipped (a very long input or result): opening it fetches the whole item. */
  const clipped = $derived(!!store.clipped[item.id]);
  function toggle() {
    open = !open;
    if (open && clipped && store.viewAgent) store.fetchFull(store.viewAgent.id, item.id);
  }
  const line = $derived(toolLine(item.name, item.input, !item.done));
  /** The wait tool (0.3.0) waits on purpose: its line shows the waiting dot, not the working one. */
  const waits = $derived(item.name === 'mcp__masthead__wait_for_news');
  /** A file change drawn as a diff, or a shell command as its text; anything else stays JSON. */
  const files = $derived(fileChangesOnce(item.name, item.input));
  const command = $derived(files ? null : shellCommand(item.name, item.input));
  const stat = $derived(files ? changeStat(files) : null);
  /** A file change or command holds hidden characters (shown as marks), or some of a change is not drawn. */
  const strange = $derived(files ? files.some((f) => f.strange) : !!command && (hasHidden(command.command) || hasHidden(command.cwd) || hasHidden(command.description)));
  const partial = $derived(!!files?.some((f) => f.cut || f.hidden > 0 || f.binary));
  /** The raw input under a diff ("Show details"): it holds everything the diff leaves out. */
  let raw = $state(false);
  /** A failed or denied change was not made: its line says what it would have done ("Edit x … failed"). */
  const verb = $derived.by(() => {
    if (!item.isError || !files) return line.verb;
    const one = files.length === 1 ? files[0]! : null;
    return one ? (T.diff.verb[one.action] ?? T.diff.verb.edit!)[2] : T.diff.changeFiles(files.length);
  });
  /** The closed line's counts, shown and said. */
  function statText(s: ChangeStat, said: boolean): string {
    const parts = [s.kind === 'lines' ? T.diff.lines(s.n) : said ? T.diff.countsSaid(s.added, s.removed) : T.diff.counts(s.added, s.removed)];
    if (s.everyMatch) parts.push(T.diff.everyMatchShort);
    if (s.notCounted) parts.push(T.diff.notCounted(s.notCounted));
    return parts.join(', ');
  }

  function pretty(value: unknown): string {
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
</script>

<div class="tool" class:err={item.isError}>
  <button class="tool-line" onclick={toggle} aria-expanded={open}>
    {#if !item.done}<span class="dot {waits ? 'waiting' : 'running'}"></span>{/if}
    <span class="verb">{verb}</span>
    {#if line.target}<span class="target mono">{files || command ? showHidden(line.target) : line.target}</span>{/if}
    {#if stat}
      <span class="stat mono" aria-hidden="true">({statText(stat, false)})</span>
      <span class="sr-only">{statText(stat, true)}</span>
    {/if}
    {#if item.isError}<span class="failed">{T.transcript.failed}</span>{/if}
    <span class="chev">{open ? '▾' : '›'}</span>
  </button>
  {#if item.images?.length}
    <!-- Shown even when the line is closed: a screenshot is usually the point of the tool call. -->
    <div class="tool-images"><Thumbs refs={item.images} label={T.images.fromTool} /></div>
  {/if}
  {#if open}
    <div class="tool-body">
      {#if files}
        <DiffView {files} tense={item.isError ? 'asked' : item.done ? 'done' : 'live'} />
        {#if strange}<p class="warn">{T.diff.hiddenChange}</p>{/if}
        {#if partial}<p class="note">{T.diff.partial}</p>{/if}
        <button class="more" aria-expanded={raw} onclick={() => (raw = !raw)}>{raw ? T.card.hideDetails : T.card.showDetails}</button>
        {#if raw}
          <div class="tool-label">{T.transcript.input}</div>
          <pre>{showHidden(pretty(item.input))}</pre>
        {/if}
      {:else if command}
        <div class="tool-label">{T.diff.command}</div>
        {#if command.description}<p class="cmd-desc">{showHidden(command.description)}</p>{/if}
        <pre class="cmd">{showHidden(command.command)}</pre>
        {#if command.cwd}<div class="cwd mono">{T.diff.inFolder(showHidden(command.cwd))}</div>{/if}
        {#if strange}<p class="warn">{T.diff.hiddenCommand}</p>{/if}
      {:else}
        <div class="tool-label">{T.transcript.input}</div>
        <pre>{pretty(item.input)}</pre>
      {/if}
      {#if item.result !== undefined}
        <div class="tool-label">{T.transcript.result}</div>
        <pre>{item.result || T.transcript.empty}</pre>
      {/if}
    </div>
  {/if}
</div>

<style>
  .tool {
    margin: -4px 0;
  }
  .tool-line {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    max-width: 100%;
    min-height: 32px;
    padding: 4px 8px;
    border: 1px solid transparent;
    border-radius: 7px;
    font-size: 13px;
    color: var(--muted);
    text-align: left;
  }
  .tool-line:hover {
    border-color: var(--border);
    background: var(--surface-hover);
    color: var(--text);
  }
  .tool-line:focus-visible {
    border-color: var(--border-strong);
  }
  .verb {
    flex: none;
  }
  .target {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text);
    opacity: 0.85;
  }
  .stat {
    flex: none;
    font-size: 12px;
  }
  .failed {
    flex: none;
    color: var(--bad);
  }
  .chev {
    flex: none;
    color: var(--faint);
  }
  .tool-body {
    margin: 4px 0 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--raised);
    overflow: hidden;
  }
  .tool-label {
    padding: 6px 12px 0;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .tool-body pre {
    margin: 0;
    padding: 6px 12px 10px;
    max-height: 320px;
    overflow: auto;
    font: 12.5px/1.5 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .tool-body .cmd {
    padding-bottom: 6px;
  }
  .cmd-desc {
    margin: 0;
    padding: 4px 12px 0;
    font-size: 13px;
    color: var(--muted);
  }
  .cwd {
    padding: 0 12px 10px;
    font-size: 12px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .tool-images {
    margin: 4px 0 10px;
  }
  .warn,
  .note {
    margin: 0;
    padding: 6px 12px 0;
    font-size: 12.5px;
  }
  .warn {
    font-weight: 600;
  }
  .note {
    color: var(--muted);
  }
  .more {
    display: block;
    padding: 6px 12px 8px;
    font-size: 12.5px;
    color: var(--muted);
    text-decoration: underline;
  }
  .more:hover {
    color: var(--text);
  }
  .more:focus-visible {
    outline-offset: -2px;
  }
  @media (pointer: coarse), (max-width: 599px) {
    .tool-line {
      min-height: 44px;
    }
    .more {
      min-height: 44px;
    }
  }
</style>
