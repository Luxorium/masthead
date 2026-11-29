<script lang="ts">
  import { displayName, type AgentInfo, type Item } from '../../../../shared/protocol.ts';
  import CopyAnswer from '../find/CopyAnswer.svelte';
  import { renderMarkdown } from '../markdown.ts';

  let { item, agent }: { item: Extract<Item, { kind: 'text' }>; agent: AgentInfo | null } = $props();
</script>

<div class="assistant-message">
  {#if agent}<div class="author">{displayName(agent.name)}</div>{/if}
  <div class="md assistant">{@html renderMarkdown(item.text)}</div>
</div>
<CopyAnswer text={item.text} />

<style>
  .author {
    margin: 0 0 4px;
    color: var(--muted);
    font-family: var(--font);
    font-size: 13px;
    font-weight: 650;
    letter-spacing: 0.025em;
  }
  .assistant {
    color: var(--text);
    font-family: var(--font);
    font-size: 16px;
    line-height: 1.65;
  }
</style>
