<script lang="ts">
  // Mounted once by App.svelte: the keyboard shortcuts, their list, and a polite announcer for
  // "Copied", "Opened …" and the like. Which key is which shortcut is decided in keys.ts.
  import { find, focusChat } from './find.svelte.ts';
  import { shortcutFor } from './keys.ts';
  import ShortcutsDialog from './ShortcutsDialog.svelte';
  import { ui } from '../ui.svelte.ts';

  /** Another dialog (settings, a picture, the folder picker) or the shortcut list has the keyboard. */
  function dialogOpen(): boolean {
    return find.shortcutsOpen || ui.settingsOpen || !!document.querySelector('[role="dialog"], [role="alertdialog"][aria-modal="true"], dialog[open]');
  }

  function messageEmpty(): boolean {
    const box = document.getElementById('message') as HTMLTextAreaElement | null;
    return !!box && box.value === '';
  }

  function onKey(e: KeyboardEvent) {
    const sc = shortcutFor(e, { singleKeys: find.singleKeys, messageEmpty: messageEmpty() });
    if (!sc) return;
    if (sc === 'escape') {
      // Esc in the message box leaves it (so single keys work); it never stops or clears anything.
      if ((e.target as HTMLElement | null)?.id === 'message' && !dialogOpen() && focusChat()) e.preventDefault();
      return;
    }
    if (sc === 'recall') {
      if (find.recall()) e.preventDefault();
      return;
    }
    if (dialogOpen()) return;
    e.preventDefault();
    if (sc === 'help') find.shortcutsOpen = true;
    else if (sc === 'search') void find.focusSearch();
    else if (sc === 'next') void find.step(1);
    else if (sc === 'prev') void find.step(-1);
    else if (sc === 'message') void find.focusMessage();
  }
</script>

<svelte:window onkeydown={onKey} />

{#if find.shortcutsOpen}
  <ShortcutsDialog />
{/if}
<div class="sr-only" aria-live="polite">{find.announce}</div>
