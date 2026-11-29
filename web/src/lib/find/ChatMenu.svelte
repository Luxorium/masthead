<script lang="ts">
  // The ⋯ beside the chat's title: Rename (devices that may act) and Export as Markdown (any device that
  // can read the chat). A menu button: ↑ ↓ move, Esc or Tab closes, focus goes back to the button.
  import { store } from '../store.svelte.ts';
  import { T } from '../text.ts';
  import { find } from './find.svelte.ts';

  let { onrename }: { onrename: () => void } = $props();

  let open = $state(false);
  let button = $state<HTMLButtonElement | null>(null);
  let menu = $state<HTMLDivElement | null>(null);
  const menuId = `chat-menu-${Math.random().toString(36).slice(2, 8)}`;

  const items = () => [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];

  function toggle() {
    open = !open;
    if (open) queueMicrotask(() => items()[0]?.focus());
  }

  function close(focusButton = true) {
    open = false;
    if (focusButton) button?.focus();
  }

  function keys(e: KeyboardEvent) {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      list[(at + 1) % list.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      list[(at - 1 + list.length) % list.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      list[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      list[list.length - 1]?.focus();
    } else if (e.key === 'Tab') close(false);
  }

  /** A press anywhere else closes the menu. */
  function outside(e: PointerEvent) {
    if (open && !button?.contains(e.target as Node) && !menu?.contains(e.target as Node)) close(false);
  }

  function rename() {
    close(false);
    onrename();
  }

  async function exportChat() {
    await find.exportChat();
    close();
  }
</script>

<svelte:window onpointerdown={outside} />

<div class="chat-menu">
  <button
    bind:this={button}
    class="btn ghost more"
    aria-haspopup="menu"
    aria-expanded={open}
    aria-controls={open ? menuId : undefined}
    aria-label={T.find.chatMenu}
    title={T.find.chatMenu}
    onclick={toggle}>⋯</button
  >
  {#if open}
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <div bind:this={menu} id={menuId} class="menu" role="menu" aria-label={T.find.chatMenu} onkeydown={keys}>
      {#if store.mayAct}
        <button role="menuitem" class="item" onclick={rename}>{T.find.rename}</button>
      {/if}
      <button role="menuitem" class="item" onclick={exportChat} disabled={find.exporting} aria-busy={find.exporting}>
        {find.exporting ? T.find.exporting : T.find.export}
      </button>
    </div>
  {/if}
</div>

<style>
  .chat-menu {
    position: relative;
    flex: none;
  }
  .more {
    padding: 2px 10px;
    font-size: 18px;
    line-height: 1;
  }
  .menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 25;
    display: flex;
    flex-direction: column;
    min-width: 200px;
    padding: 4px;
    background: var(--panel);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
  }
  .item {
    padding: 8px 10px;
    border-radius: calc(var(--radius) - 2px);
    text-align: left;
    font-size: 14px;
    color: var(--text);
  }
  .item:hover:not(:disabled),
  .item:focus-visible {
    background: var(--accent-soft);
  }
  .item:disabled {
    color: var(--muted);
  }
  @media (pointer: coarse) {
    .more,
    .item {
      min-width: 44px;
      min-height: 44px;
    }
  }
</style>
