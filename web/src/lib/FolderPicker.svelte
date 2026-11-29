<script lang="ts">
  import { T } from './text.ts';
  import { onMount } from 'svelte';
  import { shortPath, store } from './store.svelte.ts';
  import { childPath } from './words.ts';

  /** The server's name for the list of drives on Windows (server/app/app.ts DRIVES). */
  const DRIVES = 'drives:';

  let { onclose }: { onclose: () => void } = $props();
  let typed = $state(store.newCwd);
  let dialog: HTMLDivElement;

  onMount(() => {
    // A listing from the last time the picker was open must not be shown or chosen.
    store.dirs = null;
    store.send({ t: 'dirs', path: store.newCwd });
    dialog.focus({ preventScroll: true });
  });

  $effect(() => {
    if (store.dirs) typed = store.dirs.path;
  });

  function go(path: string) {
    store.send({ t: 'dirs', path });
  }

  function choose() {
    if (!store.dirs || store.dirs.error) return;
    store.newCwd = store.dirs.path;
    onclose();
  }
</script>

<div
  class="picker"
  role="dialog"
  aria-label={T.folder.dialog}
  tabindex="-1"
  bind:this={dialog}
  onkeydown={(e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    onclose();
  }}
>
  <form
    onsubmit={(e) => {
      e.preventDefault();
      go(typed);
    }}
  >
    <input class="mono" bind:value={typed} spellcheck="false" aria-label={T.folder.path} />
  </form>
  <div class="list">
    {#if store.dirs?.parent}
      <!-- On Windows a drive root's parent is the sentinel 'drives:', the list of drives. -->
      <button onclick={() => go(store.dirs!.parent!)}>{T.folder.up(store.dirs.parent === DRIVES ? T.folder.drives : shortPath(store.dirs.parent, store.app?.home))}</button>
    {/if}
    {#if store.dirs?.error}
      <p class="err">{store.dirs.error}</p>
    {:else}
      {#each store.dirs?.entries ?? [] as name (name)}
        <button onclick={() => go(store.dirs!.path === DRIVES ? name : childPath(store.dirs!.path, name))}>{name}</button>
      {:else}
        <p class="muted">{T.folder.empty}</p>
      {/each}
    {/if}
  </div>
  <div class="actions">
    <button class="btn ghost" onclick={onclose}>{T.folder.cancel}</button>
    <button class="btn primary" disabled={!store.dirs || !!store.dirs.error || store.dirs.path === DRIVES} onclick={choose}>{T.folder.use}</button>
  </div>
</div>

<style>
  .picker {
    position: absolute;
    left: 0;
    bottom: calc(100% + 6px);
    z-index: 20;
    display: flex;
    flex-direction: column;
    width: 380px;
    max-width: 86vw;
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    background: var(--raised);
    box-shadow: var(--shadow);
    overflow: hidden;
  }
  form {
    padding: 8px;
    border-bottom: 1px solid var(--border);
  }
  input {
    width: 100%;
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    font-size: 12.5px;
  }
  .list {
    max-height: min(260px, 27dvh);
    overflow-y: auto;
    padding: 4px;
  }
  .list button {
    display: block;
    width: 100%;
    padding: 5px 10px;
    border-radius: 6px;
    text-align: left;
    font-size: 13.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .list button:hover {
    background: color-mix(in srgb, var(--text) 7%, transparent);
  }
  .list p {
    margin: 0;
    padding: 6px 10px;
    font-size: 13px;
  }
  .err {
    color: var(--bad);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    padding: 8px;
    border-top: 1px solid var(--border);
  }
  @media (max-width: 599px), (max-height: 719px) {
    .picker {
      position: fixed;
      top: 50%;
      left: 50%;
      bottom: auto;
      transform: translate(-50%, -50%);
      max-height: calc(100dvh - 24px);
    }
    .list {
      max-height: 45dvh;
    }
  }
  @media (pointer: coarse) {
    input {
      min-height: 44px;
    }
    .list button {
      min-height: 44px;
    }
  }
</style>
