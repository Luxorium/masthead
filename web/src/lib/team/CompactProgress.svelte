<script lang="ts">
  // A quiet status line while the team is being tidied (a compaction), with Cancel while it may be.
  import { store } from '../store.svelte.ts';
  import { T } from '../text.ts';

  const c = $derived(store.compact);
  const running = $derived(!!c && (c.phase === 'asked' || c.phase === 'archiving' || c.phase === 'compacting'));
  const total = $derived(c ? c.keep.length : 0);
  const done = $derived(c ? Math.max(0, total - c.pending.length) : 0);
  const words = $derived(
    !c ? '' : c.phase === 'asked' ? T.compact.asking : c.phase === 'archiving' ? T.compact.archiving : total > 0 ? T.compact.progress(done, total) : T.compact.working,
  );
</script>

{#if running}
  <div class="tidy" role="status">
    <span class="dot running" aria-hidden="true"></span>
    <span class="words">{words}</span>
    {#if store.mayAnswer}
      <button class="btn ghost" onclick={() => store.cancelCompact()}>{T.compact.stop}</button>
    {/if}
  </div>
{/if}

<style>
  .tidy {
    --team-paper: color-mix(in srgb, var(--bg) 94%, #d9c5a3);
    --team-teal: color-mix(in srgb, var(--text) 68%, #39766d);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin: 4px 8px;
    padding: 7px 10px;
    border: 1px solid color-mix(in srgb, var(--border) 78%, #a38367);
    border-left: 3px solid var(--team-teal);
    border-radius: 8px;
    background: var(--team-paper);
    font-size: 13px;
    color: var(--muted);
  }
  .words {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .btn {
    padding: 2px 10px;
  }
  .btn:focus-visible {
    outline: 2px solid var(--team-teal);
    outline-offset: 2px;
  }
  @media (pointer: coarse) {
    .btn {
      min-height: 44px;
    }
  }
</style>
