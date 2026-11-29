<script lang="ts">
  import type { Item } from '../../../../shared/protocol.ts';
  import { T } from '../text.ts';
  import Thumbs from '../images/Thumbs.svelte';

  let { item }: { item: Extract<Item, { kind: 'user' }> } = $props();
  // 0.1.x stored a count; 0.2.0 stores the images themselves (shown once images land, Stage B).
  const count = $derived(Array.isArray(item.images) ? item.images.length : (item.images ?? 0));
</script>

<div class="user">
  <div class="author">{T.team.you}</div>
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
    flex-direction: column;
    justify-content: flex-end;
    align-items: flex-end;
  }
  .author {
    margin: 0 4px 4px;
    color: var(--muted);
    font-family: var(--font);
    font-size: 12.5px;
    font-weight: 650;
    letter-spacing: 0.025em;
  }
  .bubble {
    max-width: 85%;
    padding: 9px 14px;
    border: 1px solid var(--border);
    border-radius: 14px 14px 4px 14px;
    background: var(--user-bubble);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  @media (max-width: 599px) {
    .bubble {
      max-width: 94%;
    }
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
