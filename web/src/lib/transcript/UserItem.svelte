<script lang="ts">
  import type { Item } from '../../../../shared/protocol.ts';
  import { T } from '../text.ts';
  import Thumbs from '../images/Thumbs.svelte';

  let { item }: { item: Extract<Item, { kind: 'user' }> } = $props();
  // 0.1.x stored a count; 0.2.0 stores the images themselves (shown once images land, Stage B).
  const count = $derived(Array.isArray(item.images) ? item.images.length : (item.images ?? 0));
</script>

<div class="user">
  <div class="bubble">
    {#if Array.isArray(item.images) && item.images.length > 0}
      <Thumbs refs={item.images} label={T.images.sent} />
    {:else if count > 0}<div class="attached">{T.transcript.images(count)}</div>{/if}
    {#if item.answers?.length}
      <!-- An answer to the main assistant's question card: each question with what the person chose. -->
      <div class="answer-head">{T.card.yourAnswer}</div>
      <dl class="answers">
        {#each item.answers as a, i (i)}
          <dt>{a.question}</dt>
          <dd>{a.answer}</dd>
        {/each}
      </dl>
    {:else}{item.text}{/if}
  </div>
</div>

<style>
  .user {
    display: flex;
    justify-content: flex-end;
  }
  .bubble {
    max-width: 85%;
    padding: 9px 14px;
    border-radius: 14px;
    background: var(--user-bubble);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .answer-head {
    margin-bottom: 4px;
    font-size: 12px;
    color: var(--muted);
  }
  .answers {
    margin: 0;
  }
  .answers dt {
    font-size: 12.5px;
    color: var(--muted);
  }
  .answers dd {
    margin: 0 0 4px;
  }
  .answers dd:last-child {
    margin-bottom: 0;
  }
  .attached {
    margin-bottom: 4px;
    font-size: 12.5px;
    color: var(--muted);
  }
</style>
