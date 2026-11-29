<script lang="ts">
  // The keyboard shortcut list: opened with "?" or from Settings (phones have no "?" key). A modal
  // <dialog>, so the keyboard stays inside it; Esc, the × or a tap outside closes it and focus goes back.
  import { onMount } from 'svelte';
  import { T } from '../text.ts';
  import { find } from './find.svelte.ts';

  let dlg = $state<HTMLDialogElement | null>(null);
  let opener: HTMLElement | null = null;

  onMount(() => {
    opener = document.activeElement as HTMLElement | null;
    if (dlg && typeof dlg.showModal === 'function' && !dlg.open) dlg.showModal();
    else dlg?.setAttribute('open', '');
    dlg?.querySelector<HTMLElement>('.close')?.focus();
    return () => {
      const back = opener;
      queueMicrotask(() => back?.isConnected && back.focus());
    };
  });

  function close() {
    find.shortcutsOpen = false;
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<dialog
  bind:this={dlg}
  class="keys"
  aria-labelledby="keys-title"
  onkeydown={onKey}
  oncancel={(e) => {
    e.preventDefault();
    close();
  }}
  onclick={(e) => e.target === dlg && close()}
>
  <div class="inner">
    <div class="top">
      <h2 id="keys-title">{T.find.shortcuts}</h2>
      <button class="btn ghost close" onclick={close} aria-label={T.find.closeShortcuts}>×</button>
    </div>
    <table>
      <tbody>
        {#each T.find.keys as k (k.key)}
          <tr>
            <th scope="row">
              {#if 'spoken' in k}<kbd><span aria-hidden="true">{k.key}</span><span class="sr-only">{k.spoken}</span></kbd>{:else}<kbd>{k.key}</kbd>{/if}
            </th>
            <td>{k.what}</td>
          </tr>
        {/each}
      </tbody>
    </table>
    <p class="note">{T.find.shortcutsNote}</p>
    <label class="check">
      <input type="checkbox" checked={find.singleKeys} onchange={(e) => find.setSingleKeys(e.currentTarget.checked)} />
      <span><b>{T.find.singleKeys}</b><small>{T.find.singleKeysHelp}</small></span>
    </label>
  </div>
</dialog>

<style>
  .keys {
    width: min(440px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    background: var(--bg);
    color: var(--text);
    box-shadow: var(--shadow);
  }
  .keys::backdrop {
    background: rgb(0 0 0 / 35%);
  }
  .inner {
    padding: 14px 18px 18px;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }
  h2 {
    flex: 1;
    margin: 0;
    font-family: var(--serif);
    font-size: 20px;
    font-weight: 600;
  }
  .close {
    min-width: 44px;
    min-height: 44px;
    justify-content: center;
    font-size: 20px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 14px;
  }
  th {
    width: 4.5em;
    padding: 6px 10px 6px 0;
    text-align: left;
    vertical-align: top;
    font-weight: 400;
  }
  td {
    padding: 6px 0;
    color: var(--text);
  }
  tr + tr th,
  tr + tr td {
    border-top: 1px solid var(--border);
  }
  kbd {
    display: inline-block;
    min-width: 1.8em;
    padding: 1px 6px;
    border: 1px solid var(--border-strong);
    border-bottom-width: 2px;
    border-radius: 6px;
    background: var(--raised);
    font-family: var(--mono, monospace);
    font-size: 13px;
    text-align: center;
  }
  .note {
    margin: 12px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    margin-top: 12px;
    font-size: 14px;
  }
  .check input {
    margin-top: 4px;
    accent-color: var(--accent);
  }
  .check b {
    display: block;
    font-weight: 500;
  }
  .check small {
    display: block;
    font-size: 12.5px;
    color: var(--muted);
  }
  @media (pointer: coarse) {
    .check {
      min-height: 44px;
    }
    .check input {
      width: 22px;
      height: 22px;
    }
  }
</style>
