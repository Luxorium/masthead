<script lang="ts">
  // The files one tool call changes, as diffs: a heading per file (what happens, the path, +added −removed),
  // then its lines marked + and − as well as coloured. Long ones show the first `limit` lines and a
  // "Show all" button. Used by the tool line (opened) and by the approval card.
  import { T } from '../text.ts';
  import type { FileDiff } from '../diff.ts';

  let {
    files,
    tense = 'done',
    limit = 40,
  }: {
    files: FileDiff[];
    /** done: it happened; live: happening now; asked: waiting for an answer (or it failed). */
    tense?: 'done' | 'live' | 'asked';
    limit?: number;
  } = $props();

  let all = $state(false);
  const total = $derived(files.reduce((n, f) => n + f.lines.length, 0));
  const hidden = $derived(files.reduce((n, f) => n + f.hidden, 0));
  /** Each file's lines on show: all of them, or the first `limit` lines across the files in order. */
  const shown = $derived.by(() => {
    if (all || total <= limit) return files.map((f) => f.lines);
    let left = limit;
    return files.map((f) => {
      const part = f.lines.slice(0, Math.max(0, left));
      left -= part.length;
      return part;
    });
  });
  const which = { done: 0, live: 1, asked: 2 } as const;
  const verb = (f: FileDiff) => (T.diff.verb[f.action] ?? T.diff.verb.edit!)[which[tense]];
  const SIGN = { add: '+', del: '−', same: ' ' } as const;
  const SAID = { add: T.diff.added, del: T.diff.removed, same: '' } as const;
  /** The heading's counts in words, for screen readers. */
  function said(f: FileDiff): string {
    if (f.binary) return '';
    if (f.action === 'edit' || f.action === 'move') return T.diff.countsSaid(f.added, f.removed);
    return f.cell?.mode === 'delete' ? '' : T.diff.lines(f.action === 'delete' ? f.removed : f.added);
  }
  function cellNote(f: FileDiff): string {
    const c = f.cell;
    return c ? T.diff.cell[c.mode](c.id) : '';
  }
</script>

<div class="diff">
  {#each files as f, fi (fi)}
    <div class="file">
      <div class="file-head">
        <span class="verb">{verb(f)}</span>
        <span class="path mono">{f.path}</span>
        {#if f.movedTo}
          <span class="arrow" aria-hidden="true">→</span><span class="sr-only">{T.diff.to}</span>
          <span class="path mono">{f.movedTo}</span>
        {/if}
        {#if !f.binary && (f.added || f.removed)}
          <span class="counts mono" aria-hidden="true">
            {#if f.action === 'edit' || f.action === 'move'}
              <span class="plus">+{f.added}</span> <span class="minus">−{f.removed}</span>
            {:else if f.action === 'delete'}
              <span class="minus">−{f.removed}</span>
            {:else}
              <span class="plus">+{f.added}</span>
            {/if}
          </span>
        {/if}
        {#if said(f)}<span class="sr-only">{said(f)}</span>{/if}
      </div>
      {#if f.everyMatch}<p class="note">{T.diff.everyMatch}</p>{/if}
      {#if f.cell}<p class="note">{cellNote(f)}</p>{/if}
      {#if f.binary}
        <p class="note">{T.diff.binary}</p>
      {:else if f.lines.length === 0 && !f.cell}
        <p class="note">{T.diff.empty}</p>
      {:else if shown[fi]?.length}
        <div class="code">
          {#each shown[fi] ?? [] as l, li (li)}
            {#if l.kind === 'gap'}
              <div class="row gap"><span class="sign" aria-hidden="true">⋯</span><span class="txt">{l.at ? T.diff.fromLine(l.at) : T.diff.skipped}</span></div>
            {:else}
              <div class="row {l.kind}">
                <span class="sign" aria-hidden="true">{SIGN[l.kind]}</span>
                {#if SAID[l.kind]}<span class="sr-only">{SAID[l.kind]}</span>{/if}
                <span class="txt">{l.text || ' '}</span>
              </div>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/each}
  {#if !all && total > limit}
    <button class="show-all" onclick={() => (all = true)}>{T.diff.showAll(total)}</button>
  {:else if hidden > 0}
    <p class="note">{T.diff.notShown(hidden)}</p>
  {/if}
</div>

<style>
  .diff {
    font-size: 13px;
  }
  .file + .file {
    border-top: 1px solid var(--border);
  }
  .file-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
    padding: 8px 12px 6px;
  }
  .verb {
    font-weight: 600;
  }
  .path {
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: 12.5px;
  }
  .arrow {
    color: var(--muted);
  }
  .counts {
    margin-left: auto;
    font-size: 12.5px;
    white-space: nowrap;
  }
  .plus {
    color: var(--ok);
  }
  .minus {
    color: var(--bad);
  }
  .note {
    margin: 0;
    padding: 0 12px 8px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .code {
    padding-bottom: 6px;
    font: 12.5px/1.5 var(--mono);
  }
  /* The sign has its own column, so a long line wraps under its text and not under the sign. */
  .row {
    display: grid;
    grid-template-columns: 1.7em minmax(0, 1fr);
    padding-right: 12px;
  }
  .sign {
    text-align: center;
    color: var(--muted);
    user-select: none;
  }
  .txt {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .row.add {
    background: color-mix(in srgb, var(--ok) 12%, transparent);
  }
  .row.add .sign {
    color: var(--ok);
    font-weight: 700;
  }
  .row.del {
    background: color-mix(in srgb, var(--bad) 11%, transparent);
  }
  .row.del .sign {
    color: var(--bad);
    font-weight: 700;
  }
  .row.gap {
    margin: 2px 0;
    padding-top: 2px;
    padding-bottom: 2px;
    background: var(--panel);
    color: var(--muted);
    font-family: var(--font);
    font-size: 12px;
  }
  .show-all {
    display: block;
    width: 100%;
    padding: 8px 12px;
    border-top: 1px solid var(--border);
    font-size: 13px;
    color: var(--accent);
    text-align: left;
  }
  .show-all:hover {
    text-decoration: underline;
  }
  /* Inside, so a box that clips its overflow does not hide the ring. */
  .show-all:focus-visible {
    outline-offset: -2px;
  }
  @media (pointer: coarse), (max-width: 599px) {
    .show-all {
      min-height: 44px;
    }
  }
</style>
