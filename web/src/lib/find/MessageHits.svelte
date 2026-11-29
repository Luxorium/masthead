<script lang="ts">
  // Under the chat list while searching: chats found by the text of their messages (not their title),
  // each as its title and a short snippet. The server does the reading (server/app/search.ts).
  import { T } from '../text.ts';
  import { find } from './find.svelte.ts';

  let { onpick }: { onpick?: () => void } = $props();
</script>

{#if find.textHits.length > 0}
  <div class="label" id="msg-hits-label">{T.find.inMessages}</div>
  <ul class="hits" aria-labelledby="msg-hits-label">
    {#each find.textHits as { conv, hit } (hit.convId)}
      <li>
        <button class="hit" onclick={() => { void find.openHit(hit); onpick?.(); }}>
          <span class="name">{conv.title}</span>
          <span class="snippet">{hit.snippet}</span>
        </button>
      </li>
    {/each}
  </ul>
{:else if find.searching && find.shown.length === 0}
  <p class="more">{T.find.searching}</p>
{/if}
{#if !find.searching && find.partial && find.hitsQuery === find.query.trim()}
  <p class="more">{T.find.mayBeMore}</p>
{/if}

<style>
  .label {
    padding: 12px 10px 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .hits {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .hit {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: 6px 10px;
    border-radius: 8px;
    text-align: left;
    font-size: 14px;
  }
  .hit:hover {
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }
  .name,
  .snippet {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .snippet {
    font-size: 12.5px;
    color: var(--muted);
  }
  .more {
    padding: 4px 10px;
    margin: 0;
    color: var(--muted);
    font-size: 12.5px;
  }
  @media (pointer: coarse) {
    .hit {
      min-height: 44px;
    }
  }
</style>
