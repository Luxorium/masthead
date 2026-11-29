<script lang="ts">
  import { displayName, modelLabel, type ImageAttachment } from '../../../shared/protocol.ts';
  import FolderPicker from './FolderPicker.svelte';
  import AnswerMarker from './transcript/AnswerMarker.svelte';
  import { profileById, tierClass } from './tiers.ts';
  import ProfileChip from './settings/ProfileChip.svelte';
  import { askPrograms, usableProfiles } from './settings/logic.ts';
  import { readBackends } from './settings/types.ts';
  import { MAX_PICK_BYTES, MAX_UPLOAD_BYTES, shrinkIfLarge, toBase64, uploadImage } from './images.ts';
  import { shortPath, store } from './store.svelte.ts';
  import { askWords, T } from './text.ts';
  import { ui } from './ui.svelte.ts';
  import { onDestroy, tick, untrack } from 'svelte';
  import SuggestMenu from './composer/SuggestMenu.svelte';
  import { ComposerMenus } from './composer/menus.svelte.ts';
  import { applyChoice } from './composer/suggest.ts';

  const MAX_IMAGES = 8;
  /** Base64 grows by a third; this keeps a full message well under the server's 48 MB socket limit. */
  const MAX_TOTAL_BYTES = 30 * 1024 * 1024;
  const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

  // The parent remounts this component (in a key block) when the conversation or agent changes, so
  // each keeps its own unsent text and images.
  const key = store.composerKey;
  const draft = store.composerFor(key);
  let area = $state<HTMLTextAreaElement | null>(null);
  let picker = $state<HTMLInputElement | null>(null);
  let folderToggle = $state<HTMLButtonElement | null>(null);
  let choosingFolder = $state(false);
  let dragging = $state(false);

  const agent = $derived(store.viewAgent);
  const isNew = $derived(store.convId === null);
  const direct = $derived(!isNew && agent !== null && !!agent.parentId);
  const leadBusy = $derived(store.lead?.status === 'running');
  const anyLive = $derived(store.liveCount > 0);
  /** Pictures still uploading, or that failed: sending waits for the first and needs the second removed. */
  const imagesBusy = $derived(draft.images.some((i) => i.uploading || i.error));
  const canSend = $derived((draft.text.trim().length > 0 || draft.images.length > 0) && !imagesBusy && store.connected && !store.creating && !store.currentFolderChecks.length && store.canRun);
  const leadName = $derived(displayName(store.lead?.name ?? 'alpha'));
  const placeholder = $derived(
    isNew
      ? T.composer.askAnything
      : direct
        ? T.composer.direct(displayName(agent?.name ?? ''), leadName)
        : leadBusy
          ? T.composer.addTo(leadName)
          : T.composer.reply(leadName),
  );
  const teams = $derived(store.settings ? usableProfiles(store.settings.profiles, readBackends(store.backends)) : []);
  /** The programs the teams run on, for "As set in …" (the `inherit` way of asking). */
  const askFrom = $derived(askPrograms(store.settings?.profiles ?? [], readBackends(store.backends)));
  /** The very first chat: say once what the folder means. */
  const firstChat = $derived(isNew && store.conversations.length === 0);

  function resize() {
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight, 260)}px`;
  }

  $effect(() => {
    void draft.text;
    resize();
  });

  // Typing anywhere starts in the box when a conversation or agent is opened (this mounts then).
  $effect(() => {
    // Keep the desktop keyboard shortcut, but don't raise the on-screen keyboard on a phone.
    if (!store.currentFolderChecks.length && !untrack(() => ui.phone)) area?.focus();
  });

  async function closeFolderPicker() {
    choosingFolder = false;
    await tick();
    if (folderToggle?.isConnected) folderToggle.focus();
  }

  function submit() {
    if (!canSend) return;
    store.sendMessage(key);
  }

  const totalBytes = () => draft.images.reduce((n, img) => n + img.size, 0);

  // The menus: `/` at the start lists Masthead's own commands (/compact, to the lead of a chat that has
  // started) and those of the agent's program; `@` lists files in the chat's folder (composer/).
  const own = $derived(!isNew && !direct ? [{ name: 'compact', insert: T.compact.slashCompact, description: T.compact.slashCompactHelp }] : []);
  const menus = new ComposerMenus(() => ({
    convId: store.convId,
    ...(direct && agent ? { agentId: agent.id } : {}),
    ...(isNew ? { cwd: store.newCwd, ...(store.newProfile ? { profile: store.newProfile } : {}) } : {}),
    own,
  }));
  onDestroy(() => menus.destroy());
  const menuId = `menu-${Math.random().toString(36).slice(2, 10)}`;

  function caretMoved() {
    if (area) menus.update(draft.text, area.selectionStart ?? draft.text.length);
  }
  $effect(() => {
    void draft.text;
    if (isNew) void store.newCwd;
    if (document.activeElement === area) untrack(caretMoved);
  });

  async function pick(i: number) {
    const item = menus.items[i];
    const t = menus.trigger;
    if (!item || !t) return;
    const next = applyChoice(draft.text, t, item.insert);
    draft.text = next.text;
    await tick();
    area?.focus();
    area?.setSelectionRange(next.caret, next.caret);
    caretMoved();
  }

  function onKey(e: KeyboardEvent) {
    if (menus.open && !e.isComposing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (menus.items.length) {
          e.preventDefault();
          menus.move(e.key === 'ArrowDown' ? 1 : -1);
          return;
        }
      } else if (e.key === 'Escape') {
        // Leaves what was typed as it is.
        e.preventDefault();
        e.stopPropagation();
        menus.dismiss();
        return;
      } else if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) {
        const item = menus.items[menus.active];
        const trigger = menus.trigger;
        // A fuzzy command suggestion must not replace a typed slash-leading word on Send.
        const choose = e.key === 'Tab' || trigger?.kind === 'file' || !trigger?.query
          || (menus.navigated && draft.text.trim() !== item?.insert);
        if (item && choose) {
          e.preventDefault();
          void pick(menus.active);
          return;
        }
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  async function addFiles(files: Iterable<File>) {
    for (const file of files) {
      const name = file.name || T.composer.thatImage;
      if (!TYPES.includes(file.type)) {
        store.fail(T.composer.notImage(file.name || T.composer.thatFile));
        continue;
      }
      if (file.size > MAX_PICK_BYTES) {
        store.fail(T.composer.tooBigToShrink(name));
        continue;
      }
      if (draft.images.length >= MAX_IMAGES) {
        store.fail(T.composer.tooMany(MAX_IMAGES));
        break;
      }
      // Large photos are made smaller here first; the server takes at most 5 MB per picture.
      let shrunk: Awaited<ReturnType<typeof shrinkIfLarge>>;
      try {
        shrunk = await shrinkIfLarge(file);
      } catch {
        store.fail(T.composer.unreadable(name));
        continue;
      }
      if (shrunk.blob.size > MAX_UPLOAD_BYTES) {
        store.fail(T.composer.tooBig(name));
        continue;
      }
      // Checked again: another paste or drop may have added images while this one was prepared.
      if (draft.images.length >= MAX_IMAGES) {
        store.fail(T.composer.tooMany(MAX_IMAGES));
        break;
      }
      const convId = store.convId;
      if (!convId && totalBytes() + shrunk.blob.size > MAX_TOTAL_BYTES) {
        store.fail(T.composer.tooMuch(name));
        continue;
      }
      const base = { mediaType: shrunk.mediaType, data: '', url: URL.createObjectURL(shrunk.blob), name, size: shrunk.blob.size };
      if (convId) {
        // An existing chat: upload now, so sending is instant and carries only references.
        draft.images.push({ ...base, uploading: true });
        const entry = draft.images[draft.images.length - 1]!;
        uploadImage(convId, shrunk.blob, shrunk.mediaType).then(
          (ref) => {
            entry.ref = ref;
            entry.uploading = false;
          },
          (e: Error) => {
            entry.uploading = false;
            entry.error = e.message;
          },
        );
      } else {
        // A new chat has no conversation to upload into yet: the first message carries the picture.
        try {
          draft.images.push({ ...base, data: await toBase64(shrunk.blob) });
        } catch {
          URL.revokeObjectURL(base.url);
          store.fail(T.composer.unreadable(name));
        }
      }
    }
  }


  function onPaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  }

  /** Only a drag that carries files is ours: dragged text still drops into the box as usual. */
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');

  function onDragOver(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragging = true;
  }

  function onDragLeave(e: DragEvent) {
    // Moving over the box's own children (the text box, the thumbnails) is not leaving it.
    if (e.relatedTarget instanceof Node && (e.currentTarget as Node).contains(e.relatedTarget)) return;
    dragging = false;
  }

  function onDrop(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragging = false;
    if (e.dataTransfer?.files.length) void addFiles(e.dataTransfer.files);
  }

  /** A file dropped beside the box must not make the browser leave the app to show it. */
  function stray(e: DragEvent) {
    if (hasFiles(e) && !e.defaultPrevented) e.preventDefault();
  }

  function removeImage(i: number) {
    const [gone] = draft.images.splice(i, 1);
    if (gone) URL.revokeObjectURL(gone.url);
  }
</script>

<svelte:window ondragover={stray} ondrop={stray} />

{#if !isNew}<AnswerMarker />{/if}

{#if direct && agent?.status === 'waiting' && agent.waitingFor}
  <p class="hint">{T.composer.waiting(displayName(agent.name), displayName(agent.waitingFor))}</p>
{/if}
{#if direct && agent}
  <!-- Says plainly who the box is pointed at, so nobody types to a sub-agent thinking it is the lead. -->
  <div class="addressee {tierClass(store.settings, agent.tier)}">
    <span class="to">{T.composer.to} <b>{displayName(agent.name)}</b> · {modelLabel(agent.model)}</span>
    {#if store.lead}
      <button class="back" onclick={() => store.lead && store.viewOf(store.lead.id)}>{T.shell.backTo(displayName(store.lead.name))}</button>
    {/if}
  </div>
{/if}
{#if menus.open && menus.trigger}
  <SuggestMenu
    id={menuId}
    label={menus.trigger.kind === 'command' ? T.menus.commands : T.menus.files}
    items={menus.items}
    active={menus.active}
    status={menus.status}
    tight={store.convPending.length > 0}
    onpick={(i) => void pick(i)}
    onhover={(i) => (menus.active = i)}
  />
{/if}
<p class="sr-only" aria-live="polite">{menus.open ? T.menus.announcement([menus.items.length ? T.menus.found(menus.items.length) : '', menus.status].filter(Boolean).join('. ')) : ''}</p>
<div
  class="composer {direct && agent ? `direct ${tierClass(store.settings, agent.tier)}` : ''}"
  class:dragging
  role="group"
  aria-label={direct && agent ? T.composer.labelTo(displayName(agent.name)) : T.composer.label}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
>
  {#if draft.images.length > 0}
    <div class="images">
      {#each draft.images as img, i (img.url)}
        <div class="thumb" class:busy={img.uploading} class:bad={!!img.error} title={img.error ?? ''}>
          <img src={img.url} alt={img.name} />
          {#if img.uploading}<span class="state">{T.images.uploading}</span>{:else if img.error}<span class="state">{T.images.failed}</span>{/if}
          <button onclick={() => removeImage(i)} aria-label={T.composer.removeImage}>×</button>
        </div>
      {/each}
    </div>
  {/if}
  <div class="row">
    <button class="round" onclick={() => picker?.click()} title={T.composer.attach} aria-label={T.composer.attach}>+</button>
    <input bind:this={picker} type="file" accept={TYPES.join(',')} multiple hidden onchange={(e) => {
      void addFiles(e.currentTarget.files ?? []);
      e.currentTarget.value = '';
    }} />
    <textarea
      id="message"
      bind:this={area}
      bind:value={draft.text}
      rows="1"
      {placeholder}
      aria-label={direct && agent ? T.composer.labelTo(displayName(agent.name)) : T.composer.label}
      aria-autocomplete="list"
      aria-controls={menus.open && menus.items.length ? menuId : undefined}
      aria-activedescendant={menus.open && menus.items[menus.active] ? `${menuId}-${menus.active}` : undefined}
      onkeydown={onKey}
      onkeyup={caretMoved}
      onclick={caretMoved}
      onfocus={caretMoved}
      onblur={() => menus.close()}
      onpaste={onPaste}
    ></textarea>
    {#if leadBusy && !direct && !draft.text.trim() && draft.images.length === 0}
      <button class="round stop" onclick={() => store.convId && store.send({ t: 'interrupt', convId: store.convId })} title={T.composer.stopTitle} aria-label={T.composer.stop}>■</button>
    {:else}
      <button class="round send" disabled={!canSend} onclick={submit} title={T.composer.sendTitle} aria-label={T.composer.send}>↑</button>
    {/if}
  </div>
</div>

<div class="under">
  {#if isNew}
    <div class="folder">
      <button bind:this={folderToggle} class="chip" onclick={() => (choosingFolder = !choosingFolder)} title="{T.composer.folderTitle}: {store.newCwd}" aria-expanded={choosingFolder}>
        <span class="muted">{T.composer.folder}</span>
        <span class="mono">{shortPath(store.newCwd, store.app?.home)}</span>
      </button>
      {#if choosingFolder}
        <FolderPicker onclose={() => void closeFolderPicker()} />
      {/if}
    </div>
    {#if teams.length > 1 || (teams.length === 1 && teams[0].id !== (store.settings?.defaultProfile ?? 'claude'))}
      <!-- When there is a real choice (a second usable team), or when the one team that can start is not
           the default: then the chip names it and the chat starts with it. Otherwise hidden: Simple. -->
      <ProfileChip value={store.newProfile ?? store.settings?.defaultProfile ?? 'claude'} onchange={(id) => (store.newProfile = id)} />
    {/if}
    {#if firstChat}<span class="first">{T.composer.folderFirst}</span>{/if}
  {:else}
    {#if store.conv}
      <span class="chip static" title="{T.composer.folderTitle}: {store.conv.cwd}">
        <span class="muted">{T.composer.folder}</span>
        <span class="mono">{shortPath(store.conv.cwd, store.app?.home)}</span>
      </span>
    {/if}
    {#if anyLive}
      <button class="chip danger" onclick={() => store.convId && store.send({ t: 'stop_all', convId: store.convId })}>{T.composer.stopAll}</button>
    {/if}
  {/if}
  <span class="spacer"></span>
  {#if store.settings && ui.advanced}
    <!-- Advanced only: which model answers, its thinking time and when it asks. -->
    <span class="meta">
      {#if direct && agent}
        <b>{modelLabel(agent.model)}</b> {T.effort[agent.effort]}
      {:else}
        {@const first = profileById(store.settings, store.conv?.profileId ?? store.newProfile ?? store.settings.defaultProfile)?.tiers[0]}
        <b>{modelLabel(store.lead?.model ?? first?.model ?? '')}</b> {T.effort[store.lead?.effort ?? (store.settings.autoEffort ? 'low' : (first?.effort ?? 'low'))]}
      {/if}
      <span class="sep">·</span>
      {askWords(store.settings.permissionMode, askFrom, true)}
    </span>
  {/if}
</div>

<style>
  .hint {
    margin: 0 6px 6px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .composer {
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    background: var(--raised);
    box-shadow: inset 0 1px 0 color-mix(in srgb, var(--text) 4%, transparent), var(--shadow);
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  .composer:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft), var(--shadow);
  }
  .composer.direct,
  .composer.direct:focus-within {
    border-color: var(--tier);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--tier) 35%, transparent), var(--shadow);
  }
  .composer.direct:focus-within {
    box-shadow: 0 0 0 3px var(--accent-soft), 0 0 0 1px color-mix(in srgb, var(--tier) 35%, transparent), var(--shadow);
  }
  .addressee {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0 6px 6px;
    font-size: 13px;
  }
  .to {
    color: var(--tier);
  }
  .to b {
    font-weight: 600;
  }
  .back {
    margin-left: auto;
    padding: 1px 9px;
    border: 1px solid var(--border);
    border-radius: 999px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .back:hover {
    border-color: var(--border-strong);
    color: var(--text);
    background: var(--surface-hover, color-mix(in srgb, var(--text) 7%, transparent));
  }
  .composer.dragging {
    border-color: var(--accent);
    border-style: dashed;
  }
  .row {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    padding: 9px;
  }
  textarea {
    flex: 1;
    min-height: 32px;
    max-height: 260px;
    min-width: 0;
    padding: 6px 7px;
    border: 0;
    outline: 0;
    resize: none;
    background: transparent;
    line-height: 1.5;
  }
  textarea::placeholder {
    color: var(--faint);
  }
  @media (pointer: coarse) {
    .round {
      width: 44px !important;
      height: 44px !important;
    }
    .back,
    .chip {
      min-height: 44px;
    }
    textarea {
      min-height: 44px;
      padding-top: 10px;
    }
  }
  .round {
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    font-size: 17px;
    line-height: 1;
    color: var(--muted);
  }
  .round:hover:not(:disabled) {
    background: var(--surface-hover, color-mix(in srgb, var(--text) 8%, transparent));
    color: var(--text);
  }
  .round.send {
    background: var(--accent);
    color: var(--on-accent, #fff);
  }
  .round.send:hover:not(:disabled) {
    background: var(--accent);
    color: var(--on-accent, #fff);
    opacity: 0.88;
  }
  .round.stop {
    background: var(--text);
    color: var(--bg);
    font-size: 11px;
  }
  .images {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 10px 10px 0;
  }
  .thumb {
    position: relative;
  }
  .thumb.busy img {
    opacity: 0.5;
  }
  .thumb.bad img {
    outline: 2px solid var(--bad);
  }
  .thumb .state {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 1px 3px;
    font-size: 10.5px;
    text-align: center;
    background: color-mix(in srgb, var(--raised) 85%, transparent);
    color: var(--text);
    border-radius: 0 0 8px 8px;
  }
  .thumb.bad .state {
    color: var(--bad);
  }
  .thumb img {
    display: block;
    width: 64px;
    height: 64px;
    object-fit: cover;
    border-radius: 8px;
    border: 1px solid var(--border);
  }
  .thumb button {
    position: absolute;
    top: -4px;
    right: -4px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--text);
    color: var(--bg);
    font-size: 13px;
    line-height: 1;
  }
  .under {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 26px;
    min-width: 0;
    padding: 0 6px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .under > * {
    min-width: 0;
    max-width: 100%;
  }
  .under :global(.chip-wrap) {
    min-width: 0;
    max-width: 100%;
  }
  .under :global(.chip-wrap > .chip) {
    max-width: 100%;
  }
  .spacer {
    flex: 1;
  }
  .folder {
    position: relative;
    min-width: 0;
    max-width: 100%;
  }
  .chip {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    max-width: 100%;
    padding: 2px 9px;
    border: 1px solid var(--border);
    border-radius: 999px;
    font-size: 12.5px;
    white-space: nowrap;
  }
  .chip .mono {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .first {
    min-width: 0;
    font-size: 12px;
    color: var(--faint);
  }
  .meta {
    flex: none;
    white-space: nowrap;
  }
  .chip:hover:not(.static) {
    border-color: var(--border-strong);
    background: var(--surface-hover, color-mix(in srgb, var(--text) 7%, transparent));
  }
  .chip.static {
    min-width: 0;
    flex: 0 1 auto;
  }
  .chip.danger {
    color: var(--bad);
  }
  .meta b {
    font-weight: 600;
    color: var(--text);
  }
  .sep {
    margin: 0 3px;
    color: var(--faint);
  }
  @media (pointer: coarse), (max-width: 599px) {
    .thumb button {
      top: -4px;
      right: -4px;
      width: 44px;
      height: 44px;
      display: grid;
      place-items: center;
      padding: 0;
      background: transparent;
      color: transparent;
      font-size: 0;
    }
    .thumb button::before {
      content: '×';
      display: grid;
      width: 22px;
      height: 22px;
      place-items: center;
      border-radius: 50%;
      background: var(--text);
      color: var(--bg);
      font-size: 13px;
      line-height: 1;
    }
  }
  @media (max-width: 599px) {
    .under {
      flex-wrap: wrap;
      align-items: center;
      row-gap: 6px;
    }
    .spacer {
      display: none;
    }
    .meta {
      flex: 1 1 100%;
      white-space: normal;
    }
    .round {
      width: 44px;
      height: 44px;
    }
    .back,
    .chip {
      min-height: 44px;
    }
    .under :global(.chip-wrap > .chip) {
      min-height: 44px;
    }
    textarea {
      min-height: 44px;
      padding-top: 10px;
      font-size: 16px;
    }
  }
</style>
