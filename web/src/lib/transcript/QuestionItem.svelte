<script lang="ts">
  // The main assistant's question card (ask_person) as it stays in the chat: the questions and their
  // options, read-only. The live card is in the dock above the message box while the question is open;
  // the answer follows as the person's message ("Your answer", UserItem.svelte).
  import { displayName, type Item, type Question } from '../../../../shared/protocol.ts';
  import { store } from '../store.svelte.ts';
  import { T } from '../text.ts';

  let { item, questions }: { item: Extract<Item, { kind: 'tool' }>; questions: Question[] } = $props();
  const name = $derived(displayName(store.viewAgent?.name ?? store.lead?.name ?? ''));
</script>

<div class="ask" role="group" aria-label={T.card.asked(name)} class:err={item.isError}>
  <div class="head"><span class="mark" aria-hidden="true">?</span>{T.card.asked(name)}</div>
  {#each questions as q, qi (qi)}
    <p class="q">{q.question}{#if q.multiSelect}{" "}<span class="several">({T.card.several})</span>{/if}</p>
    <ul class="opts">
      {#each q.options as o, oi (oi)}
        <li title={o.description ?? ''}>{o.label}</li>
      {/each}
    </ul>
  {/each}
</div>

<style>
  .ask {
    max-width: 85%;
    padding: 10px 14px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--raised);
  }
  .ask.err {
    border-color: var(--danger, var(--border));
  }
  .head {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .mark {
    display: inline-grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 1px solid var(--border-strong);
    font-size: 12px;
    font-weight: 600;
  }
  .q {
    margin: 8px 0 4px;
    font-size: 15.5px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .several {
    font-weight: 400;
    color: var(--muted);
  }
  .opts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .opts li {
    padding: 4px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    background: var(--surface-hover);
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }
</style>
