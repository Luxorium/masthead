<script lang="ts">
  // The chat list's search box and its two filters. Filtering happens as the person types (filter.ts);
  // the list itself is in Sidebar.svelte. Esc in the box clears it; a second Esc goes on to close a drawer.
  import { T } from '../text.ts';
  import { find } from './find.svelte.ts';

  let box = $state<HTMLInputElement | null>(null);

  // Words in the box also search the messages' text, on the server, a moment after typing stops.
  $effect(() => find.queueTextSearch(find.query));

  /** What the search left, for screen readers: nothing until the message search has answered. */
  const spoken = $derived.by(() => {
    if (!find.active) return '';
    const parts = [];
    if (find.shown.length) parts.push(T.find.shown(find.shown.length));
    if (find.textHits.length) parts.push(T.find.alsoInMessages(find.textHits.length));
    if (!parts.length && !find.searching) parts.push(T.find.noMatch);
    if (!find.searching && find.partial && find.hitsQuery === find.query.trim()) parts.push(T.find.mayBeMore);
    return parts.join(', ');
  });

  function clearSearch() {
    find.query = '';
    box?.focus();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && find.query) {
      e.preventDefault();
      find.query = '';
    }
  }
</script>

<div class="find" role="search">
  <div class="box">
    <input
      bind:this={box}
      id="chat-search"
      type="search"
      autocomplete="off"
      spellcheck="false"
      bind:value={find.query}
      placeholder={T.find.search}
      aria-label={T.find.search}
      onkeydown={onKey}
    />
    {#if find.query}
      <button class="clear" onclick={clearSearch} aria-label={T.find.clearSearch} title={T.find.clearSearch}>×</button>
    {/if}
  </div>
  <div class="filters" role="group" aria-label={T.find.showOnly}>
    <button class="filter" aria-pressed={find.filter === 'needs'} onclick={() => find.setFilter('needs')}>
      {T.find.needsYou}{#if find.needsCount > 0}{' '}<span class="count">{find.needsCount}</span>{/if}
    </button>
    <button class="filter" aria-pressed={find.filter === 'working'} onclick={() => find.setFilter('working')}>
      {T.find.working}{#if find.workingCount > 0}{' '}<span class="count">{find.workingCount}</span>{/if}
    </button>
  </div>
  <!-- How many chats the search leaves, for screen readers (the list itself says it to the eye). -->
  <div class="sr-only" aria-live="polite">{spoken}</div>
</div>

<style>
  .find {
    flex: none;
    padding: 0 8px 6px;
  }
  .box {
    position: relative;
  }
  input {
    width: 100%;
    padding: 6px 30px 6px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--raised);
    font-size: 14px;
  }
  input:focus-visible {
    border-color: var(--border-strong);
  }
  input::placeholder {
    color: var(--faint);
    opacity: 1;
  }
  input::-webkit-search-cancel-button {
    appearance: none;
  }
  .clear {
    position: absolute;
    top: 50%;
    right: 2px;
    transform: translateY(-50%);
    min-width: 28px;
    min-height: 28px;
    border-radius: 6px;
    color: var(--muted);
    font-size: 16px;
    line-height: 1;
  }
  .clear:hover {
    color: var(--text);
  }
  .filters {
    display: flex;
    gap: 6px;
    margin-top: 6px;
  }
  .filter {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 10px;
    border: 1px solid var(--border);
    border-radius: 999px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .filter:hover {
    color: var(--text);
    border-color: var(--border-strong);
  }
  .filter[aria-pressed='true'] {
    color: var(--bg);
    background: var(--text);
    border-color: var(--text);
  }
  .count {
    font-weight: 600;
  }
  /* Touch screens: big enough to tap, and 16 px text so a phone does not zoom into the box. */
  @media (pointer: coarse) {
    input {
      min-height: 44px;
      font-size: 16px;
    }
    .clear,
    .filter {
      min-width: 44px;
      min-height: 44px;
    }
  }
</style>
