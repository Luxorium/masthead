<script lang="ts">
  // The open chat's tidying history (store.compactHistory): one quiet line about the last run, which
  // opens the list of runs, newest first, each with what set it off, why, what it archived and
  // compacted, what could not be compacted and how long it took. Nothing when the chat was never tidied.
  import { store } from '../store.svelte.ts';
  import { T } from '../text.ts';
  import Expander from './Expander.svelte';
  import { nameList, runWhat, runWhen, triggerWords } from './history.ts';

  let open = $state(false);
  const runs = $derived([...store.compactHistory].reverse());
  const last = $derived(runs[0]);
</script>

{#if last}
  <div class="history">
    <button class="toggle" aria-expanded={open} onclick={() => (open = !open)}>
      <Expander {open} />
      <span>{T.compact.historyLast(runWhen(last.at), runWhat(last))}</span>
    </button>
    {#if open}
      <ul class="runs" aria-label={T.compact.historyList}>
        {#each runs as r, i (`${r.at}-${i}`)}
          <li class:cancelled={r.outcome === 'cancelled'}>
            <div class="head">
              <span class="when">{runWhen(r.at)}</span>
              <span class="trigger">{triggerWords(r.trigger)}</span>
            </div>
            {#if r.reason}<div>{T.compact.why(r.reason)}</div>{/if}
            {#if r.outcome === 'cancelled'}
              <div>{T.compact.historyCancelled}</div>
            {/if}
            {#if r.archived.length > 0}<div>{T.compact.historyArchivedNames(nameList(r.archived))}</div>{/if}
            {#if r.compacted.length > 0}<div>{T.compact.historyCompactedNames(nameList(r.compacted))}</div>{/if}
            {#each r.failed as f, j (j)}
              <div class="failed">{T.compact.historyFailedOne(nameList([f.name]), f.why)}</div>
            {/each}
            {#if r.outcome !== 'cancelled' && r.archived.length + r.compacted.length + r.failed.length === 0}
              <div>{T.compact.historyNothing}</div>
            {/if}
            <div class="took">{T.compact.historyTook(r.ms)}</div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .history {
    --team-paper: color-mix(in srgb, var(--bg) 94%, #d9c5a3);
    --team-line: color-mix(in srgb, var(--border) 78%, #a38367);
    --team-teal: color-mix(in srgb, var(--text) 68%, #39766d);
    margin: 8px 8px 0;
    padding: 6px;
    border: 1px solid var(--team-line);
    border-radius: 8px;
    background: var(--team-paper);
  }
  .toggle {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    width: 100%;
    padding: 4px;
    border-radius: 6px;
    line-height: 20px;
    font-size: 12.5px;
    color: var(--team-teal);
    text-align: left;
  }
  .toggle span {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .toggle:hover {
    background: color-mix(in srgb, #628b80 12%, var(--team-paper));
    color: var(--text);
  }
  .toggle:focus-visible {
    outline: 2px solid var(--team-teal);
    outline-offset: 1px;
  }
  /* The same expander as the team outline, placed on whole pixels in the 20 px line. */
  .toggle :global(.expander) {
    margin-top: 3px;
  }
  .runs {
    margin: 2px 0 0;
    padding: 0 0 0 25px;
    list-style: none;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--muted);
    border-top: 1px solid var(--team-line);
  }
  .runs li {
    padding: 6px 0;
    overflow-wrap: anywhere;
  }
  .runs li + li {
    border-top: 1px solid var(--team-line);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .when {
    flex: none;
    color: var(--text);
    font-weight: 500;
  }
  .took {
    color: var(--faint);
  }
  .failed {
    color: var(--bad);
  }
  @media (pointer: coarse) {
    .toggle {
      min-height: 44px;
      align-items: center;
    }
    .toggle :global(.expander) {
      margin-top: 0;
    }
  }
</style>
