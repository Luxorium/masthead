<script lang="ts">
  // The files one tool call changes, as diffs: a heading per file (what happens, the path, +added −removed),
  // then its lines marked + and − as well as coloured. Long ones show the first `limit` lines and a
  // "Show all" button. Used by the tool line (opened) and by the approval card.
  // Every text from the agent program (paths, lines) is drawn with its hidden characters as visible marks
  // (visible.ts); a shortened line says how much is left out; a whole file's text (a Write, a cell's new
  // text) is drawn plain, as what the file will hold, not as added lines.
  import { T } from '../text.ts';
  import type { DiffText, FileDiff } from '../diff.ts';
  import { hiddenParts } from '../visible.ts';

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
  /** Rows kept (lines and gaps), lines kept, and lines past what is kept (counted, not drawn). */
  const total = $derived(files.reduce((n, f) => n + f.lines.length, 0));
  const kept = $derived(files.reduce((n, f) => n + f.lines.filter((l) => l.kind !== 'gap').length, 0));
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
  /** A whole file's text, drawn plain: a Write replaces the file, a cell's new text replaces the cell. */
  const plain = (f: FileDiff) => f.action === 'write' || f.cell?.mode === 'replace';
  /** A line's text in runs: plain, a hidden character's mark, or (a spaces-only pair) visible spaces and tabs. */
  function pieces(l: DiffText): { t: string; c?: 'hid' | 'ws' }[] {
    const out: { t: string; c?: 'hid' | 'ws' }[] = [];
    for (const p of hiddenParts(l.text)) {
      if (p.hidden) out.push({ t: p.text, c: 'hid' });
      else if (!l.ws) out.push({ t: p.text });
      else for (const run of p.text.split(/([ \t]+)/)) if (run) out.push(/^[ \t]/.test(run) ? { t: run.replace(/ /g, '·').replace(/\t/g, '→'), c: 'ws' } : { t: run });
    }
    return out;
  }
  const show = (s: string | undefined) => hiddenParts(s ?? '');
  /** The heading's counts in words, for screen readers. */
  function said(f: FileDiff): string {
    if (f.binary || (!f.added && !f.removed)) return '';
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
        <span class="path mono">{#each show(f.path) as p, pi (pi)}{#if p.hidden}<span class="hid">{p.text}</span>{:else}{p.text}{/if}{/each}</span>
        {#if f.movedTo}
          <span class="arrow" aria-hidden="true">→</span><span class="sr-only">{T.diff.to}</span>
          <span class="path mono">{#each show(f.movedTo) as p, pi (pi)}{#if p.hidden}<span class="hid">{p.text}</span>{:else}{p.text}{/if}{/each}</span>
        {/if}
        {#if !f.binary && (f.added || f.removed)}
          <span class="counts mono" aria-hidden="true">
            {#if plain(f)}
              <span class="n">{T.diff.lines(f.added)}</span>
            {:else if f.action === 'edit' || f.action === 'move'}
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
      {#if f.only}<p class="note">{T.diff.only[f.only]}</p>{/if}
      {#if f.spaces}<p class="note">{T.diff.spaces}</p>{/if}
      {#if f.binary}
        <p class="note">{T.diff.binary}</p>
      {:else if f.lines.length === 0 && f.action === 'move'}
        <p class="note">{T.diff.movedOnly}</p>
      {:else if f.lines.length === 0 && !f.cell && !f.only}
        <p class="note">{T.diff.empty}</p>
      {:else if shown[fi]?.length}
        <div class="code">
          {#each shown[fi] ?? [] as l, li (li)}
            {#if l.kind === 'gap'}
              <div class="row gap"><span class="sign" aria-hidden="true">⋯</span><span class="txt">{l.at ? T.diff.fromLine(l.at) : T.diff.skipped}</span></div>
            {:else}
              {@const flat = plain(f)}
              <div class="row {flat ? 'plain' : l.kind}">
                <span class="sign" aria-hidden="true">{flat ? ' ' : SIGN[l.kind]}</span>
                {#if !flat && SAID[l.kind]}<span class="sr-only">{SAID[l.kind]}</span>{/if}
                <span class="txt"
                  >{#if l.cut?.[0]}<span class="cut">{T.diff.leftOut(l.cut[0])}</span>{/if}{#each pieces(l) as p, pi (pi)}{#if p.c}<span class={p.c}>{p.t}</span>{:else}{p.t}{/if}{/each}{#if l.cut?.[1]}<span class="cut">{T.diff.leftOut(l.cut[1])}</span>{/if}{#if l.ending}<span class="ending">{T.diff.lineEnding[l.ending]}</span>{:else if !l.text && !l.cut}{'\u00a0'}{/if}</span
                >
              </div>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/each}
  {#if !all && total > limit}
    <button class="show-all" onclick={() => (all = true)}>{hidden > 0 ? T.diff.showFirst(kept, kept + hidden) : T.diff.showAll(kept)}</button>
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
    background: var(--raised);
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
  .n {
    color: var(--muted);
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
  /* The signs are a little darker than --ok and --bad, so they keep 4.5:1 on the tinted rows in both themes. */
  .row.add .sign {
    color: color-mix(in srgb, var(--ok) 80%, var(--text));
    font-weight: 700;
  }
  .row.del {
    background: color-mix(in srgb, var(--bad) 11%, transparent);
  }
  .row.del .sign {
    color: color-mix(in srgb, var(--bad) 80%, var(--text));
    font-weight: 700;
  }
  /* What was left out of a long line, and a hidden character's mark: set apart from the line's own text. */
  .cut,
  .ending,
  .hid {
    margin: 0 2px;
    padding: 0 3px;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    font-size: 11.5px;
    white-space: nowrap;
  }
  .cut,
  .ending {
    font-family: var(--font);
    color: var(--muted);
  }
  .hid {
    border-color: var(--bad);
  }
  .ws {
    color: var(--muted);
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
