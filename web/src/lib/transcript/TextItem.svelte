<script lang="ts">
  import type { Item } from '../../../../shared/protocol.ts';
  import CopyAnswer from '../find/CopyAnswer.svelte';
  import { renderMarkdown } from '../markdown.ts';

  let { item }: { item: Extract<Item, { kind: 'text' }> } = $props();
</script>

<div class="md assistant">{@html renderMarkdown(item.text)}</div>
<CopyAnswer text={item.text} />
