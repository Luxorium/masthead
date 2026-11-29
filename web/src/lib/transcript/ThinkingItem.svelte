<script lang="ts">
  import { T } from '../text.ts';
  import type { Item } from '../../../../shared/protocol.ts';
  import { renderMarkdown } from '../markdown.ts';

  let { item }: { item: Extract<Item, { kind: 'thinking' }> } = $props();
</script>

<details class="thinking">
  <summary>{T.transcript.thought}</summary>
  <div class="md">{@html renderMarkdown(item.text)}</div>
</details>

<style>
  .thinking summary {
    display: list-item;
    width: fit-content;
    min-height: 32px;
    padding: 3px 8px;
    border-radius: 6px;
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
  }
  .thinking .md {
    margin-top: 6px;
    padding-left: 12px;
    border-left: 2px solid var(--border);
    color: var(--muted);
    font-size: 14px;
    line-height: 1.55;
  }
  @media (pointer: coarse), (max-width: 599px) {
    .thinking summary {
      min-height: 44px;
    }
  }
</style>
