<script lang="ts">
  // A list of choices under the message box's text: a listbox whose highlighted row the text box names
  // (aria-activedescendant), so the keys stay in the text box. Rows can be clicked or tapped.
  import type { MenuItem } from './menus.svelte.ts';

  let {
    id,
    label,
    items,
    active,
    status = '',
    tight = false,
    onpick,
    onhover,
  }: { id: string; label: string; items: MenuItem[]; active: number; status?: string; /** Less tall: a card above the box shares the screen. */ tight?: boolean; onpick: (i: number) => void; onhover: (i: number) => void } = $props();

  // Keep the highlighted row in view while the arrows move it.
  $effect(() => {
    void items;
    document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  });
</script>

<div class="suggest" class:tight>
  {#if items.length > 0}
    <div {id} class="list" role="listbox" aria-label={label}>
      {#each items as item, i (item.key)}
        <button
          type="button"
          id="{id}-{i}"
          role="option"
          tabindex="-1"
          aria-selected={i === active}
          class="opt"
          class:active={i === active}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => onpick(i)}
          onmousemove={() => i !== active && onhover(i)}
        >
          <span class="label">{item.label}</span>
          {#if item.hint}<span class="hint">{item.hint}</span>{/if}
          {#if item.detail}<span class="detail">{item.detail}</span>{/if}
        </button>
      {/each}
    </div>
  {/if}
  {#if status}<p class="status">{status}</p>{/if}
</div>

<style>
  .suggest {
    margin: 0 6px 6px;
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    background: var(--raised);
    box-shadow: var(--shadow);
    overflow: hidden;
  }
  .list {
    max-height: min(264px, 32vh);
    max-height: min(264px, 32dvh);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  /* A card above the box (at most half the screen) leaves room for this, the box and the header. */
  .tight .list {
    max-height: min(176px, 20vh);
    max-height: min(176px, 20dvh);
  }
  .opt {
    display: flex;
    align-items: baseline;
    gap: 8px;
    width: 100%;
    min-height: 42px;
    padding: 8px 14px;
    text-align: left;
    font-size: 14px;
    min-width: 0;
  }
  .opt.active {
    background: var(--accent-soft);
    box-shadow: inset 3px 0 var(--accent);
  }
  .label {
    flex: none;
    font-weight: 600;
    max-width: 60%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint {
    flex: none;
    font-family: var(--mono, ui-monospace, monospace);
    font-size: 12px;
    color: var(--muted);
  }
  .detail {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
  }
  .status {
    margin: 0;
    padding: 8px 14px;
    font-size: 12.5px;
    color: var(--muted);
    background: var(--panel);
  }
  .list + .status {
    border-top: 1px solid var(--border);
  }
  /* Touch screens, and the phone layout (under 600 px) whatever the pointer. */
  @media (pointer: coarse) {
    .opt {
      min-height: 44px;
      align-items: center;
      font-size: 15px;
    }
  }
  :global(.shell.phone) .opt {
    min-height: 44px;
    align-items: center;
    font-size: 15px;
  }
</style>
