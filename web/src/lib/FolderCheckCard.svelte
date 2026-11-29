<script lang="ts">
  import { tick } from 'svelte';
  import type { FolderCheckRequest } from '../../../shared/protocol.ts';
  import { store } from './store.svelte.ts';
  import { T } from './text.ts';
  import { showHidden } from './visible.ts';

  let { request }: { request: FolderCheckRequest } = $props();
  let cancelButton = $state<HTMLButtonElement>();
  let panel = $state<HTMLDivElement>();
  let startButton = $state<HTMLButtonElement>();
  let confirming = $state(false);
  const program = (name: 'claude-code' | 'codex') => name === 'codex' ? T.folderCheck.codex : T.folderCheck.claude;

  // No key can start the program just because the card appeared.
  $effect(() => { cancelButton?.focus(); });
  async function confirm() {
    confirming = true;
    await tick();
    panel?.focus();
  }
  async function back() {
    confirming = false;
    await tick();
    startButton?.focus();
  }
  function answer(decision: 'trust' | 'cancel') {
    store.answerFolderCheck(request.id, decision);
  }
  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape' && confirming) {
      event.preventDefault();
      void back();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape closes the confirmation) -->
<section class="card" aria-label={T.folderCheck.title} onkeydown={onKey}>
  <h2>{T.folderCheck.title}</h2>
  <p>{T.folderCheck.intro}</p>
  <p><strong>{T.folderCheck.folder}:</strong> <span class="path">{showHidden(request.cwd)}</span></p>
  <p>{request.programs.map(program).join(', ')}</p>
  <ul>
    {#each request.entries as entry, i (i)}
      <li>
        <strong>{program(entry.program)} · {T.folderCheck.kinds[entry.kind]}</strong>
        {#if entry.change}<span> · {entry.change === 'new' ? T.folderCheck.new : T.folderCheck.changed}</span>{/if}
        <div class="path">{showHidden(entry.path)}</div>
        {#if entry.detail}<div class="detail">{showHidden(entry.detail)}</div>{/if}
      </li>
    {/each}
  </ul>
  {#if request.entries.some((e) => e.kind === 'unreadable')}<p>{T.folderCheck.unreadable}</p>{/if}
  {#if request.codexTrust}<p>{T.folderCheck.codexTrust}</p>{/if}
  {#if request.blocked}<p role="note">{T.folderCheck.blocked}</p>{/if}
  {#if confirming}
    <div class="confirmation" bind:this={panel} tabindex="-1" role="group" aria-label={T.folderCheck.confirmTitle}>
      <p>{T.folderCheck.confirmText}</p>
      <div class="actions">
        <button class="btn" onclick={back}>{T.folderCheck.back}</button>
        <button class="btn primary" onclick={() => answer('trust')}>{T.folderCheck.confirm}</button>
      </div>
    </div>
  {:else}
    <div class="actions">
      <button class="btn" bind:this={cancelButton} onclick={() => answer('cancel')}>{T.folderCheck.cancel}</button>
      <button class="btn primary" bind:this={startButton} disabled={request.blocked} onclick={confirm}>{T.folderCheck.trust}</button>
    </div>
  {/if}
</section>

<style>
  .card { padding: 12px 14px; border: 1px solid var(--accent); border-radius: 12px; background: var(--raised); box-shadow: var(--shadow); max-height: 50vh; max-height: 50dvh; overflow: auto; }
  h2 { margin: 0; font-size: 15px; }
  p { margin: 8px 0; font-size: 13px; overflow-wrap: anywhere; }
  ul { padding-left: 20px; margin: 8px 0; font-size: 13px; }
  li { margin: 8px 0; overflow-wrap: anywhere; }
  .path, .detail { font-family: var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  .confirmation { border: 1px solid var(--border); border-radius: 8px; padding: 8px; }
  .confirmation:focus { outline: 2px solid var(--accent); outline-offset: 2px; }
  .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
  @media (pointer: coarse), (max-width: 599px) { .actions .btn { min-height: 44px; } }
</style>
