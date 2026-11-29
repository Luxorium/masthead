<script lang="ts">
  // The answers under an approval card: Deny, Deny with a note, Don't ask again (what it covers, where it
  // is kept) and Allow. No key press alone allows anything standing: the "don't ask again" panel takes
  // focus on itself, and Enter in the note field denies.
  import { tick } from 'svelte';
  import { MAX_DENY_NOTE, displayName, type PermissionRequest } from '../../../shared/protocol.ts';
  import { store } from './store.svelte.ts';
  import { T } from './text.ts';
  import { coverWords } from './approval-words.ts';

  let { request }: { request: PermissionRequest } = $props();

  let panel = $state<'note' | 'standing' | null>(null);
  let note = $state('');
  let choice = $state<string | undefined>(undefined);
  let field = $state<HTMLTextAreaElement | null>(null);
  let group = $state<HTMLDivElement | null>(null);
  let root = $state<HTMLDivElement | null>(null);

  const name = $derived(displayName(request.agentName));
  const options = $derived(request.standing ?? []);
  /** "Don't ask again" needs a device that may do everything; the server refuses it from others too. */
  const offered = $derived(store.mayAct && request.canAlways && options.length > 0);
  /** An older server: it can stop asking but does not say what that covers. */
  const legacy = $derived(store.mayAct && request.canAlways && !request.standing);
  const temporary = $derived(options.find((o) => o.where !== 'codexRules'));
  const chosen = $derived(options.find((o) => o.id === choice) ?? temporary);
  const details = $derived(chosen ?? options[0]);
  const id = $derived(request.id);

  /** The card is gone once answered: the keyboard goes back to the message box. */
  function refocus() {
    const box = document.getElementById('message');
    if (box && root?.closest('.card')?.contains(document.activeElement)) box.focus();
  }

  function send(decision: 'allow' | 'always' | 'deny', extra?: { message?: string; standing?: string }) {
    refocus();
    if (extra) store.answer(request.id, decision, undefined, extra);
    else store.answer(request.id, decision);
  }

  async function open(which: 'note' | 'standing') {
    panel = which;
    if (which === 'standing') choice = undefined;
    await tick();
    (which === 'note' ? field : group)?.focus();
  }

  async function close() {
    const was = panel;
    panel = null;
    await tick();
    root?.querySelector<HTMLElement>(was === 'note' ? '.open-note' : '.open-standing')?.focus();
  }

  function denyWithNote() {
    const text = note.trim();
    send('deny', text ? { message: text } : undefined);
  }

  function noteKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      denyWithNote();
    }
  }

  function panelKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      void close();
    }
  }
</script>

<div bind:this={root}>
  {#if !store.mayAnswer}
    <!-- A read-only device sees what is waiting, but the server refuses its answers: no buttons. -->
    <p class="cannot" role="note">{T.device.cannotAnswer}</p>
  {:else if panel === 'note'}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape closes the panel) -->
    <div class="panel" role="group" aria-labelledby={`note-label-${id}`} onkeydown={panelKey}>
      <label class="label" id={`note-label-${id}`} for={`note-${id}`}>{T.card.noteLabel(name)}</label>
      <textarea
        bind:this={field}
        id={`note-${id}`}
        rows="2"
        maxlength={MAX_DENY_NOTE}
        bind:value={note}
        onkeydown={noteKey}
        aria-describedby={`note-keys-${id} note-count-${id}`}
      ></textarea>
      <div class="foot">
        <span class="hint"><span id={`note-keys-${id}`}>{T.card.noteKeys}</span> <span id={`note-count-${id}`}>{T.card.noteCount(note.length, MAX_DENY_NOTE)}</span></span>
        <button class="btn ghost" onclick={close}>{T.card.cancel}</button>
        <button class="btn danger" onclick={denyWithNote}>{note.trim() ? T.card.noteSend : T.card.deny}</button>
      </div>
    </div>
  {:else if panel === 'standing' && details}
    <!-- Focus lands on the panel itself, so Enter alone allows nothing. -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape closes the panel) -->
    <div
      class="panel"
      role="group"
      tabindex="-1"
      bind:this={group}
      aria-labelledby={`standing-head-${id}`}
      aria-describedby={`covers-${id} scope-${id}`}
      onkeydown={panelKey}
    >
      <p class="label" id={`standing-head-${id}`}>{T.card.dontAskHead}</p>
      <ul class="covers" id={`covers-${id}`} aria-live="polite">
        {#each details.covers as c, i (i)}
          {@const w = coverWords(c)}
          <li>{w.lead}{#if w.text}{' '}<code>{w.text}</code>{/if}</li>
        {/each}
      </ul>
      {#if options.length > 1 || !temporary}
        <fieldset class="where">
          <legend>{T.card.whereKeep}</legend>
          {#each options as o (o.id)}
            <label class="choice"><input type="radio" name={`where-${id}`} value={o.id} checked={o.id === chosen?.id} onchange={() => (choice = o.id)} /><span>{T.standing.where[o.where](name)}</span></label>
          {/each}
        </fieldset>
        <span class="sr" id={`scope-${id}`}>{T.standing.where[details.where](name)}</span>
      {:else}
        <p class="scope" id={`scope-${id}`}>{T.standing.where[details.where](name)}</p>
      {/if}
      <div class="foot">
        <button class="btn ghost" onclick={close}>{T.card.cancel}</button>
        <button class="btn" disabled={!chosen} onclick={() => chosen && send('always', { standing: chosen.id })} aria-describedby={`covers-${id} scope-${id}`}>{T.card.allowStanding}</button>
      </div>
    </div>
  {:else}
    <div class="actions">
      <button class="btn danger" onclick={() => send('deny')}>{T.card.deny}</button>
      <button class="btn ghost open-note" aria-expanded="false" onclick={() => open('note')}>{T.card.denyNote}</button>
      {#if offered}
        <button class="btn ghost open-standing" aria-expanded="false" onclick={() => open('standing')}>{T.card.dontAsk}</button>
      {:else if legacy}
        <button class="btn" onclick={() => send('always')} title={T.card.alwaysTitle}>{T.card.always}</button>
      {/if}
      <button class="btn primary" onclick={() => send('allow')}>{T.card.allow}</button>
    </div>
  {/if}
</div>

<style>
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
  }
  .cannot {
    margin: 12px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .panel {
    margin-top: 12px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
  }
  .panel:focus {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .label {
    display: block;
    margin: 0 0 6px;
    font-size: 13.5px;
    font-weight: 600;
  }
  textarea {
    width: 100%;
    padding: 6px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--raised);
    font: inherit;
    font-size: 13.5px;
    resize: vertical;
  }
  .covers {
    margin: 0;
    padding-left: 18px;
    font-size: 13.5px;
  }
  .covers li + li {
    margin-top: 4px;
  }
  code {
    font: 12.5px/1.5 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .scope {
    margin: 8px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .where {
    margin: 10px 0 0;
    padding: 0;
    border: 0;
  }
  .where legend {
    padding: 0;
    margin-bottom: 4px;
    font-size: 13px;
    font-weight: 600;
  }
  .choice {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 4px 0;
    font-size: 13px;
  }
  .choice input {
    margin-top: 3px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 10px;
  }
  .hint {
    margin-right: auto;
    font-size: 12px;
    color: var(--faint);
  }
  @media (pointer: coarse) {
    .btn,
    .choice {
      min-height: 44px;
    }
    .choice {
      align-items: center;
    }
    textarea {
      min-height: 88px;
    }
    /* No keyboard to speak of: no key hint. */
    .hint > span:first-child {
      display: none;
    }
  }
</style>
