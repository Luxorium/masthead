<script lang="ts">
  // The team: one outline of every agent (team/TeamOutline.svelte), which scrolls only up and down.
  // Shown once the main assistant has started a helper. The queue is above the outline. Tidying, memory,
  // and the Advanced level controls are below it.
  import QueueSection from './team/QueueSection.svelte';
  import TeamOutline from './team/TeamOutline.svelte';
  import CompactProgress from './team/CompactProgress.svelte';
  import CompactHistory from './team/CompactHistory.svelte';
  import TierControls from './team/TierControls.svelte';
  import { fmtTokens, store } from './store.svelte.ts';
  import { T } from './text.ts';
  import { ui } from './ui.svelte.ts';
  import { profileById, tierSpec } from './tiers.ts';

  const lead = $derived(store.lead);
  const chatTeam = $derived(store.conv ? profileById(store.settings, store.conv.profileId ?? store.settings?.defaultProfile) : undefined);
  const pct = $derived(lead && lead.usage.contextMax > 0 ? Math.min(100, Math.round((lead.usage.context / lead.usage.contextMax) * 100)) : 0);
  const agents = $derived([...store.agentList, ...store.archivedAgents]);
  const totalOut = $derived(agents.reduce((n, a) => n + a.usage.output, 0));
  const outputUncertain = $derived(agents.some((a) => a.usage.outputUncertain));
  const totalCost = $derived(agents.reduce((n, a) => n + a.usage.costUsd, 0));
  const costOld = $derived(agents.some((a) => a.usage.costOld));
  const costPartial = $derived(agents.some((a) => a.usage.costPartial && (a.backend ?? tierSpec(store.settings, a.tier)?.backend) !== 'codex'));
  const hasCodex = $derived(agents.some((a) => (a.backend ?? tierSpec(store.settings, a.tier)?.backend) === 'codex'));
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });

  /** Dragging the left edge: the column grows as the pointer moves left. */
  function startDrag(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = ui.teamWidth;
    const move = (ev: PointerEvent) => ui.setTeamWidth(startW + (startX - ev.clientX));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('lostpointercapture', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
  }
</script>

<aside class="right" class:column={ui.wide} aria-label={T.team.title}>
  {#if ui.wide}
    <!-- Drag (or arrow keys) to make the column wider or narrower; remembered on this device. A
         focusable separator with a value is the ARIA pattern for a splitter, which Svelte's check
         does not know. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={T.team.resize}
      aria-valuenow={ui.teamWidth}
      aria-valuemin={300}
      aria-valuemax={560}
      tabindex="0"
      onpointerdown={startDrag}
      onkeydown={(e) => {
        if (e.key === 'ArrowLeft') ui.setTeamWidth(ui.teamWidth + 20);
        else if (e.key === 'ArrowRight') ui.setTeamWidth(ui.teamWidth - 20);
        else return;
        e.preventDefault();
      }}
    ></div>
  {/if}
  <div class="head">
    <h2>{T.team.title}</h2>
    <button class="btn ghost close" onclick={() => ui.toggleTeam(false)} aria-label={T.team.close} title={T.team.close}>×</button>
  </div>

  {#if lead}
    <section class="grow">
      <CompactProgress />
      {#if chatTeam && (store.settings?.profiles.length ?? 0) > 1}
        <!-- Simple too: which team this chat uses (its levels are only editable in Advanced). -->
        <p class="small muted chat-team">{T.team.usesTeam(chatTeam.label)}</p>
      {/if}
      <QueueSection />
      <TeamOutline />
      {#if store.conv && store.mayAct}
        <!-- Per chat: the person may switch automatic tidying off here only (the setting covers all chats). -->
        <label class="small chat-tidy">
          <input type="checkbox" checked={store.conv.autoCompact !== false && store.settings?.autoCompact !== false} disabled={store.settings?.autoCompact === false} onchange={(e) => store.request({ t: 'auto_compact', convId: store.conv!.id, on: e.currentTarget.checked })} />
          <span>{T.compact.chatSetting}</span>
        </label>
      {/if}
      <!-- When this chat's team was last tidied; opens the list of runs. Read-only, so every device sees it. -->
      <CompactHistory />
      <p class="small muted memory" title={T.team.memoryDetail(fmtTokens(lead.usage.context), fmtTokens(lead.usage.contextMax), fmtTokens(totalOut))}>
        {T.team.memory(pct)}{#if ui.advanced} · {T.team.memoryDetail(fmtTokens(lead.usage.context), fmtTokens(lead.usage.contextMax), fmtTokens(totalOut))}{#if outputUncertain} {T.team.outputEstimate}{/if}{/if}
      </p>
      {#if ui.advanced}
        <p class="small muted memory" title={T.team.costHelp}>
          {#if totalCost > 0}{T.team.cost(`${costPartial && !costOld ? '≥' : ''}${usd.format(totalCost)}`)}
          {:else if !hasCodex}{T.team.noCost}
          {/if}
          {#if costOld} {T.team.costUncertain}{/if}
          {#if costPartial} {T.team.costPartial}{/if}
          {#if hasCodex} {T.team.codexCost}{/if}
        </p>
      {/if}
    </section>
  {/if}

  {#if ui.advanced && store.mayAct}
    <TierControls />
  {/if}
</aside>

<style>
  aside {
    position: relative;
    display: flex;
    flex-direction: column;
    /* A drawer on narrower screens; a column (sized by the grid in App.svelte) on wide ones. */
    width: min(400px, 88vw);
    min-width: 0;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    border-left: 1px solid var(--border);
    background: var(--raised);
  }
  aside.column {
    width: auto;
  }
  .resize {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    z-index: 2;
    width: 7px;
    cursor: col-resize;
    touch-action: none;
  }
  .resize:hover {
    background: color-mix(in srgb, var(--accent) 25%, transparent);
  }
  .resize:focus-visible {
    background: var(--accent);
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  section {
    min-width: 0;
    padding: 14px 10px 18px;
    border-bottom: 1px solid var(--border);
  }
  section.grow {
    flex: 1;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    box-sizing: border-box;
    height: var(--toolbar-height, 64px);
    padding: 10px 12px 10px 18px;
    border-bottom: 1px solid var(--border);
  }
  .head h2 {
    flex: 1;
  }
  .close {
    min-width: 36px;
    min-height: 36px;
    padding: 2px 8px;
    border-radius: 8px;
    font-size: 20px;
    line-height: 1;
  }
  .chat-team {
    margin: 6px 12px 0;
  }
  .chat-tidy {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 14px 8px 0;
    color: var(--muted);
    line-height: 1.4;
  }
  .chat-tidy input {
    accent-color: var(--accent);
    flex: none;
  }
  @media (pointer: coarse) {
    .chat-tidy {
      min-height: 44px;
    }
    .close {
      min-width: 44px;
      min-height: 44px;
    }
  }
  .memory {
    margin: 12px 8px 0;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  h2 {
    display: flex;
    align-items: center;
    margin: 0;
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 19px;
    font-weight: 600;
    letter-spacing: 0;
    color: var(--text);
  }
  .small {
    font-size: 12.5px;
  }
</style>
