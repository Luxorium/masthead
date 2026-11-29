<script lang="ts">
  import { onMount } from 'svelte';
  import Composer from './lib/Composer.svelte';
  import FirstRun from './lib/FirstRun.svelte';
  import FolderCheckCard from './lib/FolderCheckCard.svelte';
  import LeanNotice from './lib/LeanNotice.svelte';
  import PermissionCard from './lib/PermissionCard.svelte';
  import SettingsView from './lib/SettingsView.svelte';
  import CompactCard from './lib/team/CompactCard.svelte';
  import GuardCard from './lib/transcript/GuardCard.svelte';
  import CompactProgress from './lib/team/CompactProgress.svelte';
  import DeviceRequestCard from './lib/remote/DeviceRequestCard.svelte';
  import RemoteSignIn from './lib/remote/RemoteSignIn.svelte';
  import type { RemoteState } from './lib/remote/types.ts';
  import Sidebar from './lib/Sidebar.svelte';
  import TeamPanel from './lib/TeamPanel.svelte';
  import Transcript from './lib/Transcript.svelte';
  import ChatMenu from './lib/find/ChatMenu.svelte';
  import FindLayer from './lib/find/FindLayer.svelte';
  import { find } from './lib/find/find.svelte.ts';
  import { tabTitle } from './lib/find/filter.ts';
  import { displayName } from '../../shared/protocol.ts';
  import { store } from './lib/store.svelte.ts';
  import { T, friendlyError, planName } from './lib/text.ts';
  import { ui } from './lib/ui.svelte.ts';

  let renaming = $state(false);
  let titleDraft = $state('');

  onMount(() => {
    store.connect();
    const onHash = () => {
      // The sign-in address pasted into this tab changes only the fragment: take the key from it.
      store.keyFromAddress();
      const m = /^#\/c\/([A-Za-z0-9_-]+)$/.exec(location.hash);
      if (m && m[1] !== store.convId && store.conversations.some((c) => c.id === m[1])) store.open(m[1]!);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  });

  $effect(() => {
    // "(2) Title · Masthead" while answers wait in any chat: only the title, never a sound or a notification.
    document.title = tabTitle(store.conv?.title, find.waitingTotal, T.app.name);
  });

  function startRename() {
    if (!store.conv) return;
    titleDraft = store.conv.title;
    renaming = true;
  }

  function finishRename(save: boolean) {
    // Escape ends renaming first; the blur that follows when the field goes away must not save.
    if (!renaming) return;
    if (save && store.conv && titleDraft.trim() && titleDraft.trim() !== store.conv.title) {
      store.send({ t: 'rename', convId: store.conv.id, title: titleDraft });
    }
    renaming = false;
  }

  /** Devices asking to be let in (local page only): their cards sit above the message box. */
  const remoteRequests = $derived(((store.remote as RemoteState | null)?.requests ?? []) as RemoteState['requests']);

  /** Helpers exist in the open chat: only then is there a team to show. */
  const hasTeam = $derived(store.agentList.some((a) => !!a.parentId));
  const showPanel = $derived(hasTeam && ui.teamOpen);

  // Advanced on a wide screen opens the team panel by itself when the first helper starts, unless the
  // person has opened or closed it. Simple leaves it closed: the Team button is enough.
  $effect(() => {
    if (hasTeam && ui.advanced && !ui.teamTouched && ui.wide) ui.teamOpen = true;
  });

  /** On narrow screens the chat list and the team panel are drawers over the chat. */
  const sidebarDrawer = $derived(ui.narrow && ui.sidebarOpen);
  const teamDrawer = $derived(showPanel && !ui.wide);
  const drawerOpen = $derived(sidebarDrawer || teamDrawer);
  const columns = $derived(
    [ui.sidebarOpen && !ui.narrow ? 'var(--sidebar-width)' : '', 'minmax(0, 1fr)', showPanel && ui.wide ? `${ui.teamWidth}px` : ''].filter(Boolean).join(' '),
  );

  function closeDrawers() {
    if (sidebarDrawer) ui.sidebarOpen = false;
    if (teamDrawer) ui.toggleTeam(false);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented && drawerOpen && !document.querySelector('[role="dialog"]')) closeDrawers();
  }

  // A polite announcement for screen readers: a finished reply, or a card that needs an answer.
  let announce = $state('');
  let lastLeadStatus: string | undefined;
  let lastPending = 0;
  $effect(() => {
    const status = store.lead?.status;
    if (lastLeadStatus === 'running' && status && status !== 'running' && store.lead) announce = T.shell.replied(displayName(store.lead.name));
    lastLeadStatus = status;
  });
  $effect(() => {
    const n = store.convPending.length;
    if (n > lastPending) {
      const p = store.convPending[n - 1]!;
      // A question is read out with its text, so it is heard even when focus stays where the person is typing.
      announce = p.kind === 'question' ? T.card.asksAnnounce(displayName(p.agentName), (p.questions ?? []).map((q) => q.question).join(' ')) : T.card.permission(displayName(p.agentName));
    }
    lastPending = n;
  });

  const path = $derived(store.viewAgent && store.viewAgent.parentId ? store.pathTo(store.viewAgent.id) : []);

  /** Adds an editable prompt while keeping any text the person already wrote. */
  function useExample(text: string) {
    const draft = store.composerFor(store.composerKey);
    draft.text = draft.text ? `${draft.text}\n\n${text}` : text;
    find.focusMessage();
  }
</script>

<svelte:window onkeydown={onKey} />

{#snippet code(text: string)}
  <!-- Backticks in a string from text.ts mark a command, shown in code style. -->
  {#each text.split('`') as part, i (i)}{#if i % 2}<code>{part}</code>{:else}{part}{/if}{/each}
{/snippet}

{#snippet dock()}
  <div class="dock">
    <div class="column">
      {#each remoteRequests as request (request.id)}
        <DeviceRequestCard {request} />
      {/each}
      <!-- Every device sees what is waiting; a read-only one is told it cannot answer (PermissionCard). -->
      {#each store.convPending as request (request.id)}
        <PermissionCard {request} />
      {/each}
      {#each store.currentFolderChecks as request (request.id)}
        <FolderCheckCard {request} />
      {/each}
      <CompactCard />
      <!-- Messages between agents held back (meta.messageGuard), with Allow more. -->
      <GuardCard />
      <CompactProgress />
      {#if store.viewAgent?.archived}
        <div class="archived-note" role="note">
          <span class="archived-tag">{T.compact.archivedLabel}</span>
          <span class="archived-words">{T.compact.archivedNote}</span>
          {#if store.mayAct}
            <button class="btn" title={T.compact.restoreTitle} onclick={() => store.viewAgent && store.restoreAgent(store.viewAgent.id)}>{T.compact.restore}</button>
          {/if}
        </div>
      {:else if store.mayAct}
        {#key store.composerKey}
          <Composer />
        {/key}
      {/if}
      {#if !store.mayAct}
        <div class="role-line" role="note">
          <p>{store.deviceRole === 'approve' ? T.device.roleApprove : T.device.roleRead}</p>
          <p>{T.device.askMore}</p>
          {#if store.mayStop && store.convId && (store.lead?.status === 'running' || store.liveCount > 0)}
            <div class="role-stops">
              {#if store.lead?.status === 'running'}
                <button class="btn" title={T.composer.stopTitle} onclick={() => store.convId && store.send({ t: 'interrupt', convId: store.convId })}>{T.device.stopReply}</button>
              {/if}
              {#if store.liveCount > 0}
                <button class="btn danger" onclick={() => store.convId && store.send({ t: 'stop_all', convId: store.convId })}>{T.composer.stopAll}</button>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/snippet}

{#if store.signedOut === 'device' || store.signedOut === 'withdrawn'}
  <!-- A remote device without an approved token: golf's pairing screen (web/src/lib/remote). -->
  <RemoteSignIn withdrawn={store.signedOut === 'withdrawn'} onapproved={(token) => store.deviceApproved(token)} />
{:else if store.signedOut}
  <div class="signed-out">
    <div class="signed-out-box">
      <h1>Masthead</h1>
      <p>{@render code(T.signIn.open)}</p>
      {#if store.signedOut === 'refused'}
        <p class="muted small">{@render code(T.signIn.refused)}</p>
        <button class="btn primary" onclick={() => store.retryConnect()}>{T.signIn.tryAgain}</button>
      {/if}
    </div>
  </div>
{:else}
<a class="skip" href="#message">{T.shell.skip}</a>
<div class="sr-only" aria-live="polite">{announce}</div>
<FindLayer />
<div class="shell" class:narrow={ui.narrow} class:phone={ui.phone} class:team-col={showPanel && ui.wide} style:grid-template-columns={columns}>
  {#if ui.sidebarOpen}
    <Sidebar onhide={() => (ui.sidebarOpen = false)} onpick={() => {
      ui.settingsOpen = false;
      if (ui.narrow) ui.sidebarOpen = false;
    }} />
  {/if}

  <main inert={drawerOpen}>
    <header class:untitled={!store.conv}>
      {#if !ui.sidebarOpen || ui.narrow}
        <button class="btn ghost icon" onclick={() => (ui.sidebarOpen = true)} title={T.shell.showChats} aria-label={T.shell.showChats} aria-expanded={ui.sidebarOpen}>
          <span class="sidebar-icon" aria-hidden="true"></span>
        </button>
      {/if}
      <div class="title">
        {#if store.conv}
          {#if renaming}
            <!-- svelte-ignore a11y_autofocus -->
            <input
              class="rename"
              bind:value={titleDraft}
              aria-label={T.shell.rename}
              autofocus
              maxlength="120"
              onblur={() => finishRename(true)}
              onkeydown={(e) => {
                if (e.key === 'Enter') finishRename(true);
                else if (e.key === 'Escape') finishRename(false);
              }}
            />
          {:else if store.mayAct && store.currentFolderChecks.length === 0}
            <button class="title-btn" onclick={startRename} title={T.shell.rename}>{store.conv.title}</button>
          {:else}
            <!-- A device that may not act cannot rename (the server refuses it): the title is just words. -->
            <span class="title-text">{store.conv.title}</span>
          {/if}
        {:else}
          <span class="title-text">{T.shell.newChatTitle}</span>
        {/if}
      </div>
      {#if store.conv}
        <ChatMenu onrename={startRename} />
      {/if}
      {#if store.conv && hasTeam}
        <button class="team-btn" class:on={showPanel} onclick={() => ui.toggleTeam()} aria-expanded={showPanel} title={T.shell.teamTitle}>
          {ui.phone ? T.shell.teamShort(store.liveCount) : T.shell.team(store.liveCount)}
        </button>
      {/if}
    </header>

    {#each ((store.app as { problems?: { what: string; message: string }[] } | null)?.problems ?? []) as p (p.what)}
      <!-- Saved files this Masthead leaves alone (from a newer version): the server's sentence, as is. -->
      <div class="banner bad" role="status">{p.message}</div>
    {/each}
    {#if !store.connected && store.app}
      <div class="banner" role="status">{T.shell.reconnecting}</div>
    {/if}
    {#if store.rateLimit}
      <div class="banner" class:bad={store.rateLimit.status === 'rejected'}>
        {(store.rateLimit.status === 'rejected' ? T.banner.limitReached : T.banner.limitNear)(planName(store.rateLimit, (id) => store.backends.find((b) => b.id === id)?.label as string | undefined))}
        {#if store.rateLimit.resetsAt}{T.banner.resets(new Date(store.rateLimit.resetsAt * 1000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}{/if}
        <button class="btn ghost" onclick={() => store.dismissLimit()}>{T.banner.dismiss}</button>
      </div>
    {/if}
    <LeanNotice />

    {#if ui.settingsOpen}
      <SettingsView />
    {:else if store.app && !store.canRun}
      <FirstRun />
    {:else if store.convId === null}
      <div class="new-chat">
        <div class="launch">
          <div class="welcome">
            <img src="/favicon.svg" alt="" width="40" height="40" />
            <h1>{T.empty.heading}</h1>
            {#if store.mayAct}<p>{T.empty.intro}</p>{/if}
          </div>
          {@render dock()}
          {#if store.creating}
            <p class="starting" role="status"><span class="dot running" aria-hidden="true"></span>{T.composer.starting}</p>
          {:else if store.mayAct}
            <div class="examples" role="group" aria-label={T.empty.examplesLabel}>
              {#each T.empty.examples as example (example.label)}
                <button class="example" onclick={() => useExample(example.prompt)}>
                  {example.label}<span aria-hidden="true">↗</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>
      </div>
    {:else}
      {#if path.length > 1}
        <nav class="crumbs" aria-label={T.shell.breadcrumb}>
          {#each path as a, i (a.id)}
            {#if i > 0}<span class="sep">/</span>{/if}
            <button class:current={i === path.length - 1} onclick={() => store.viewOf(a.id)}>{displayName(a.name)}{#if a.title && i === path.length - 1}<span class="crumb-title"> · {a.title}</span>{/if}</button>
          {/each}
          <button class="btn ghost back" onclick={() => store.lead && store.viewOf(store.lead.id)}>{T.shell.backTo(displayName(store.lead?.name ?? 'lead'))}</button>
        </nav>
      {/if}
      <Transcript />
      {@render dock()}
    {/if}
  </main>

  {#if showPanel}
    <TeamPanel />
  {/if}

  {#if drawerOpen}
    <!-- Tapping outside a drawer closes it. -->
    <button class="backdrop" onclick={closeDrawers} aria-label={T.shell.closePanel} tabindex="-1"></button>
  {/if}

  {#if store.error}
    <div class="toast" role="alert">{friendlyError(store.error)}</div>
  {/if}
</div>
{/if}

<style>
  .signed-out {
    display: grid;
    place-items: center;
    height: 100%;
    padding: 24px;
  }
  .signed-out-box {
    max-width: 460px;
    padding: 28px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--raised);
    box-shadow: var(--shadow);
  }
  .signed-out-box h1 {
    margin: 0 0 12px;
    font-family: var(--serif);
    font-size: 28px;
    font-weight: 600;
  }
  .signed-out-box .small {
    font-size: 13px;
  }
  /* Columns come from the script: chat list, chat, and the team panel when there is room for it. */
  .shell {
    display: grid;
    height: 100%;
  }
  main {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    height: 100%;
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    height: var(--toolbar-height);
    flex: none;
    padding-inline: var(--chat-gutter);
    border-bottom: 1px solid var(--border);
  }
  header.untitled .title {
    color: var(--muted);
  }
  .title {
    display: flex;
    align-items: baseline;
    gap: 12px;
    min-width: 0;
    flex: 1;
  }
  .title-btn,
  .title-text {
    font-size: 14px;
    font-weight: 650;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
    text-align: left;
  }
  .title-btn:hover {
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  .rename {
    flex: 1;
    max-width: 420px;
    padding: 3px 8px;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    background: var(--raised);
    font-weight: 600;
  }
  .archived-note {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
    padding: 10px 14px;
    border: 1px dashed var(--border-strong);
    border-radius: 12px;
    font-size: 13.5px;
    color: var(--muted);
  }
  .archived-tag {
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--border-strong);
    color: var(--text);
    font-size: 12px;
    font-weight: 600;
  }
  .archived-words {
    flex: 1;
    min-width: 12em;
  }
  .role-line p {
    margin: 0;
  }
  .role-line p + p {
    margin-top: 4px;
  }
  .role-stops {
    display: flex;
    justify-content: center;
    gap: 8px;
    margin-top: 10px;
  }
  .role-line {
    margin: 0;
    padding: 12px 14px;
    border: 1px dashed var(--border-strong);
    border-radius: 12px;
    color: var(--muted);
    font-size: 13.5px;
    text-align: center;
  }
  .team-btn {
    flex: none;
    padding: 6px 12px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--raised);
    font-size: 13px;
    font-weight: 600;
    color: var(--muted);
  }
  @media (pointer: coarse) {
    .team-btn,
    .title-btn {
      min-height: 44px;
    }
  }
  .team-btn:hover,
  .team-btn.on {
    color: var(--text);
    border-color: var(--muted);
  }
  .team-btn.on {
    color: var(--accent);
    background: var(--accent-soft);
    border-color: var(--accent);
  }
  .icon {
    flex: none;
    justify-content: center;
    min-width: 36px;
    min-height: 36px;
    padding: 0;
  }
  .sidebar-icon {
    display: block;
    width: 18px;
    height: 15px;
    border: 1.5px solid currentColor;
    border-radius: 3px;
  }
  .sidebar-icon::before {
    content: '';
    display: block;
    width: 6px;
    height: 100%;
    border-right: 1.5px solid currentColor;
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    padding: 8px 16px;
    background: var(--accent-soft);
    border-bottom: 1px solid var(--border);
    font-size: 13.5px;
  }
  .banner.bad {
    color: var(--bad);
  }
  .banner .btn {
    margin-left: auto;
  }
  .crumbs {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    padding: 7px var(--chat-gutter);
    border-bottom: 1px solid var(--border);
    font-size: 13px;
    color: var(--muted);
  }
  .crumbs button:not(.btn):hover {
    color: var(--text);
    text-decoration: underline;
  }
  .crumbs .current {
    color: var(--text);
    font-weight: 600;
  }
  .crumb-title {
    font-weight: 400;
    color: var(--muted);
  }
  .crumbs .sep {
    color: var(--faint);
  }
  .crumbs .back {
    margin-left: auto;
    padding: 2px 8px;
    font-size: 12.5px;
  }
  .dock {
    flex: none;
    padding: 0 var(--chat-gutter) calc(14px + env(safe-area-inset-bottom));
  }
  .column {
    max-width: var(--chat-width);
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .new-chat {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    padding: 28px var(--chat-gutter) max(28px, env(safe-area-inset-bottom));
  }
  .launch {
    width: 100%;
    max-width: 672px;
    margin: auto;
  }
  .welcome {
    margin-bottom: clamp(22px, 4vh, 34px);
  }
  .welcome img {
    display: block;
    margin-bottom: 17px;
    border-radius: 8px;
  }
  .welcome h1 {
    margin: 0;
    font: 400 clamp(2rem, 5vw, 3.5rem)/1.05 var(--serif);
    letter-spacing: -0.045em;
    text-wrap: balance;
  }
  .welcome p {
    margin: 10px 0 0;
    color: var(--muted);
    text-wrap: pretty;
  }
  .new-chat .dock {
    padding: 0;
  }
  .examples {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    margin-top: 22px;
  }
  .example {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 44px;
    padding: 9px 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    color: var(--muted);
    font-size: 13px;
    font-weight: 550;
    text-align: start;
  }
  .example span {
    color: var(--accent);
    font-size: 16px;
    line-height: 1;
  }
  .example:hover {
    color: var(--text);
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .starting {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 12px 0 0;
    color: var(--muted);
    font-size: 13px;
  }
  .toast {
    position: fixed;
    left: 50%;
    bottom: 96px;
    transform: translateX(-50%);
    max-width: min(560px, 90vw);
    padding: 10px 16px;
    border-radius: 10px;
    background: var(--text);
    color: var(--bg);
    font-size: 13.5px;
    box-shadow: var(--shadow);
    z-index: 30;
  }
  /* Drawers: the chat list on narrow screens, the team panel below 1280 px. */
  .shell.narrow :global(aside.left),
  .shell:not(.team-col) :global(aside.right) {
    position: fixed;
    top: 0;
    bottom: 0;
    z-index: 20;
    max-width: 88vw;
    box-shadow: var(--shadow);
  }
  .shell.narrow :global(aside.left) {
    left: 0;
  }
  .shell:not(.team-col) :global(aside.right) {
    right: 0;
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 15;
    background: rgb(15 13 11 / 46%);
  }
  .shell.phone {
    --toolbar-height: 56px;
    --chat-gutter: 14px;
  }
  .shell.phone header {
    padding-inline: 8px 12px;
  }
  .shell.phone .examples {
    grid-template-columns: 1fr;
    gap: 5px;
    margin-top: 16px;
  }
  .shell.phone .example {
    padding-block: 7px;
  }
  @media (pointer: coarse) {
    .icon {
      min-width: 44px;
      min-height: 44px;
    }
  }
</style>
