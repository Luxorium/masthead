<script lang="ts">
  // The team as an outline that scrolls only up and down: one row per agent, helpers indented under
  // whoever started them, joined by thin neutral guide lines (a vertical under each open parent, a tick
  // to each child, the last child's tick turning the corner). Each parent's children sit in one group,
  // and every child draws its own piece of the guide with no gap to the next, so two-line rows,
  // previews and folded rows cannot break the line. The level's colour is on the model badge only. A row says who, which model, the
  // job and what it is doing now; live helpers have Stop at the right. Finished ones stay, dimmed;
  // failed ones keep the bad colour. A tree for the keyboard: ↑ ↓ move, → opens or goes in, ← closes or
  // goes up, Enter opens the chat. Hovering or focusing a row shows its latest lines below it.
  import { displayName, modelLabel, type AgentInfo, type Item } from '../../../../shared/protocol.ts';
  import AgentSpan from '../AgentSpan.svelte';
  import { showsTime } from '../progress.ts';
  import { progress } from '../progress.svelte.ts';
  import StopControl from '../StopControl.svelte';
  import { statusWords, store } from '../store.svelte.ts';
  import { backendOf } from '../settings/logic.ts';
  import { readBackends } from '../settings/types.ts';
  import { programName, T } from '../text.ts';
  import { tierClass, tierSpec } from '../tiers.ts';
  import { toolLine } from '../tools.ts';
  import { dotClass, STATUS_LABEL, waitsOnPurpose } from '../words.ts';
  import { ui } from '../ui.svelte.ts';
  import Expander from './Expander.svelte';
  import { outlineRows, outlineTree, type OutlineNode, type OutlineRow } from './outline.ts';

  /** Measures where an open parent's line ends: at its last child's top (plus the tick's y, in CSS). The
      line is one element drawn once per group, so its pieces cannot round differently row to row. */
  function guide(group: HTMLElement, _count: number) {
    const node = group.parentElement as HTMLElement;
    const set = () => {
      const last = group.lastElementChild as HTMLElement | null;
      if (last) node.style.setProperty('--vend', `${last.offsetTop}px`);
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(set);
    ro?.observe(node);
    ro?.observe(group);
    set();
    return { update: set, destroy: () => ro?.disconnect() };
  }

  $effect(() => ui.teamOf(store.convId));

  const opts = $derived({ collapsed: ui.collapsed, hideFinished: ui.hideFinished, openGroups: ui.openGroups });
  /** Rows in order, for the keyboard; the same rows as nested nodes, for drawing. */
  const rows = $derived(outlineRows(store.agentList, opts));
  const tree$ = $derived(outlineTree(store.agentList, opts));
  const keyOf = (r: OutlineRow) => (r.kind === 'agent' ? r.agent.id : r.key);
  const isLive = (a: AgentInfo) => a.status === 'queued' || a.status === 'running' || a.status === 'waiting';
  const ended = (a: AgentInfo) => a.status === 'done' || a.status === 'stopped';
  /** What the row says it is doing; an agent waiting on purpose (the wait tool) names its live helpers. */
  const doing = (a: AgentInfo) => statusWords(a, a.waitUntil ? store.childrenOf(a.id).filter(isLive).length : 0);
  /** The short state stays visible even when an agent's activity text is long or cut off. */
  const stateLabel = (a: AgentInfo) => (a.pausedUntil ? 'Paused' : waitsOnPurpose(a) ? STATUS_LABEL.waiting : STATUS_LABEL[a.status]);
  const stateClass = (a: AgentInfo) => (a.pausedUntil ? 'paused' : waitsOnPurpose(a) ? 'waiting' : a.status);
  const detail = (a: AgentInfo) => {
    const words = doing(a);
    return words === stateLabel(a) ? '' : words;
  };

  /** The program an agent runs on: its own (fixed when it started), else its level's. */
  const programOf = (a: AgentInfo) => a.backend ?? tierSpec(store.settings, a.tier)?.backend;
  /** Program names per agent, only when this chat's agents run on more than one program. */
  const programs = $derived.by((): Map<string, string> | null => {
    const all = [...store.agentList, ...store.archivedAgents];
    const ids = new Set(all.map(programOf).filter((id): id is string => !!id));
    if (ids.size < 2) return null;
    const backends = readBackends(store.backends);
    const out = new Map<string, string>();
    for (const a of all) {
      const id = programOf(a);
      if (id) out.set(a.id, programName(id, backendOf(backends, id)?.label));
    }
    return out;
  });
  /** The model as read out: with its program in a chat that uses more than one. */
  const modelWords = (a: AgentInfo) => (programs?.get(a.id) ? T.team.modelOn(modelLabel(a.model), programs.get(a.id)!) : modelLabel(a.model));

  /** The row that holds the keyboard focus (one tab stop for the whole tree). */
  let current = $state<string | null>(null);
  /** Whether the "Archived helpers" list is open. */
  let archivedOpen = $state(false);
  const focusKey = $derived(rows.some((r) => keyOf(r) === current) ? current : rows[0] ? keyOf(rows[0]) : null);
  let tree = $state<HTMLDivElement | null>(null);

  function focusRow(key: string) {
    current = key;
    queueMicrotask(() => tree?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus());
  }

  function activate(r: OutlineRow) {
    if (r.kind === 'agent') store.viewOf(r.agent.id);
    else ui.toggleGroup(r.parentId);
  }

  function onKey(e: KeyboardEvent) {
    const i = rows.findIndex((r) => keyOf(r) === focusKey);
    const r = rows[i];
    if (!r) return;
    const go = (j: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, j))];
      if (next) focusRow(keyOf(next));
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === 'ArrowRight' && r.kind === 'agent' && r.hasChildren) {
      if (!r.expanded) ui.toggleBranch(r.agent.id, true);
      else go(i + 1);
    } else if (e.key === 'ArrowLeft') {
      if (r.kind === 'agent' && r.hasChildren && r.expanded) ui.toggleBranch(r.agent.id, false);
      else {
        const parent = r.kind === 'agent' ? r.parentId : r.parentId;
        if (parent) focusRow(parent);
      }
    } else if (e.key === 'Enter' || e.key === ' ') activate(r);
    else return;
    e.preventDefault();
  }

  // ---- preview of an agent's latest lines, below its row ----
  let previewId = $state<string | null>(null);
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  /** The transcript the current preview fetched itself, dropped again when the preview closes. */
  let fetchedFor: string | null = null;

  function enter(id: string) {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => whenFree(() => show(id)), 300);
  }
  function show(id: string) {
    forget();
    previewId = id;
    if (!store.items[id]) {
      fetchedFor = id;
      store.loadItems(id);
    }
  }
  function forget() {
    if (fetchedFor) store.dropItems(fetchedFor);
    fetchedFor = null;
  }
  function leave() {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = null;
    whenFree(() => {
      previewId = null;
      forget();
    });
  }

  // A press moves the focus at once (mousedown), and a focused row's preview closes on blur. Rows and
  // controls below that preview would then move up before the button is released, and the click would
  // land on nothing (pressing Stop on a lower row while a row above has the keyboard focus, say). So
  // during a press the preview stays as it is; the last change asked for is made after the click.
  let pressing = false;
  let presses = 0;
  let afterPress: (() => void) | null = null;
  function whenFree(change: () => void) {
    if (pressing) afterPress = change;
    else change();
  }
  function pressStarted() {
    pressing = true;
    presses++;
  }
  function pressEnded() {
    if (!pressing) return;
    const press = presses;
    // In a task of its own, so after this release's mouseup and click.
    setTimeout(() => {
      if (press !== presses) return;
      pressing = false;
      const change = afterPress;
      afterPress = null;
      change?.();
    });
  }

  const flat = (text: string, max: number) => {
    const t = text.replace(/\s+/g, ' ').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  };

  interface Line {
    id: string;
    who: string;
    text: string;
    kind: Item['kind'];
  }
  function previewLines(a: AgentInfo): Line[] | null {
    const items = store.items[a.id];
    if (!items) return null;
    const lines: Line[] = [];
    for (const item of items.slice(-14)) {
      if (item.kind === 'user') lines.push({ id: item.id, who: T.team.you, text: flat(item.text, 160), kind: item.kind });
      else if (item.kind === 'text') lines.push({ id: item.id, who: displayName(a.name), text: flat(item.text, 200), kind: item.kind });
      else if (item.kind === 'tool') {
        const l = toolLine(item.name, item.input, !item.done);
        lines.push({ id: item.id, who: '', text: flat(`${l.verb} ${l.target ?? ''}`, 110), kind: item.kind });
      } else if (item.kind === 'inbound' && item.via !== 'task') {
        const via = item.via === 'report' ? T.preview.reportFrom : T.preview.messageFrom;
        lines.push({ id: item.id, who: via(displayName(item.from)), text: flat(item.text, 140), kind: item.kind });
      } else if (item.kind === 'notice') lines.push({ id: item.id, who: '', text: flat(item.text, 120), kind: item.kind });
    }
    return lines.slice(-4);
  }
</script>

<!-- Anywhere on the page: the panel's own controls below the outline move with it too. -->
<svelte:window onpointerdowncapture={pressStarted} onpointerupcapture={pressEnded} onpointercancelcapture={pressEnded} />

<div class="bar">
  <label class="hide-finished">
    <input type="checkbox" checked={ui.hideFinished} onchange={(e) => ui.setHideFinished(e.currentTarget.checked)} />
    <span>{T.team.hideFinished}</span>
  </label>
</div>

<!-- Focus moves between rows (one tab stop, roving tabindex), so the tree itself takes none. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_interactive_supports_focus -->
<div class="outline" role="tree" aria-label={T.team.title} bind:this={tree} onkeydown={onKey}>
  {#each tree$ as node (keyOf(node as OutlineRow))}
    {@render branch(node, true)}
  {/each}
</div>

{#if store.archivedAgents.length > 0}
  <!-- Helpers a tidy-up archived: one row that opens the list; each opens read-only, with Restore. -->
  <div class="archived">
    <button class="archived-toggle" aria-expanded={archivedOpen} onclick={() => (archivedOpen = !archivedOpen)}>
      <Expander open={archivedOpen} />
      {T.compact.archivedRow(store.archivedAgents.length)}
    </button>
    {#if archivedOpen}
      <ul class="archived-list">
        {#each store.archivedAgents as a (a.id)}
          <li class:viewing={store.viewAgent?.id === a.id}>
            <button class="archived-open" onclick={() => store.viewOf(a.id)}>
              <span class="name">{displayName(a.name)}</span>
              <span class="tier-badge {tierClass(store.settings, a.tier)}">{modelLabel(a.model)}</span>
              {#if programs?.get(a.id)}<span class="program" title={programs.get(a.id)}>{programs.get(a.id)}</span>{/if}
              <span class="title">{a.title}</span>
              <span class="when">{T.compact.archivedWhen(new Date(a.archived ?? 0).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))}</span>
            </button>
            {#if store.mayAct}
              <button class="btn ghost restore" title={T.compact.restoreTitle} onclick={() => store.restoreAgent(a.id)}>{T.compact.restore}</button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

{#snippet branch(node: OutlineNode, last: boolean)}
  {#if node.kind === 'agent'}
    {@const a = node.agent}
    {@const open = node.hasChildren && node.expanded}
    <div
      class="node"
      class:open
      class:last
      class:child={node.depth > 1}
      role="treeitem"
      aria-level={node.depth}
      aria-expanded={node.hasChildren ? node.expanded : undefined}
      aria-selected={store.viewAgent?.id === a.id}
      aria-label={`${displayName(a.name)}, ${modelWords(a)}${a.title ? `, ${a.title}` : ''}: ${doing(a)}${showsTime(a) && progress.span(a.id) ? `${T.progress.sep}${progress.span(a.id)}` : ''}`}
      tabindex={focusKey === a.id ? 0 : -1}
      data-key={a.id}
      onfocus={(e) => {
        if (e.target !== e.currentTarget) return;
        current = a.id;
        enter(a.id);
      }}
      onblur={(e) => e.target === e.currentTarget && leave()}
    >
      {#if node.depth > 1}<span class="tick" class:leaf={!node.hasChildren} aria-hidden="true"></span>{/if}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="row"
        class:ended={ended(a)}
        class:failed={a.status === 'failed'}
        class:viewing={store.viewAgent?.id === a.id}
        onclick={() => store.viewOf(a.id)}
        onmouseenter={() => enter(a.id)}
        onmouseleave={leave}
      >
        {#if open}<span class="vline" aria-hidden="true"></span>{/if}
        <div class="main">
          {#if node.hasChildren}
            <button
              class="twisty"
              tabindex="-1"
              aria-label={node.expanded ? T.team.collapse(displayName(a.name)) : T.team.expand(displayName(a.name))}
              onclick={(e) => {
                e.stopPropagation();
                ui.toggleBranch(a.id);
              }}><Expander open={node.expanded} /></button
            >
          {:else}
            <span class="twisty-space" aria-hidden="true"></span>
          {/if}
          <span class="dot {dotClass(a)}" aria-hidden="true"></span>
          <span class="name">{displayName(a.name)}</span>
          <span class="tier-badge {tierClass(store.settings, a.tier)}">{modelLabel(a.model)}</span>
          {#if programs?.get(a.id)}<span class="program" title={programs.get(a.id)}>{programs.get(a.id)}</span>{/if}
          {#if !ui.phone}<span class="title">{a.title || (!a.parentId ? T.team.mainAssistant : '')}</span>{/if}
          {#if isLive(a) && a.parentId}
            <span class="stop-slot" role="none" onclick={(e) => e.stopPropagation()}>
              <StopControl agent={a} placement="row" />
            </span>
          {/if}
        </div>
        {#if ui.phone && a.parentId && a.title}
          <div class="phone-title">{a.title}</div>
        {/if}
        <div class="doing">
          <span class="state {stateClass(a)}" aria-hidden="true">{stateLabel(a)}</span>
          <span class="act">{detail(a)}</span>
          {#if showsTime(a)}<AgentSpan agentId={a.id} />{/if}
        </div>
        {#if previewId === a.id}
          {@const lines = previewLines(a)}
          {@const draft = store.drafts[a.id]}
          <div class="preview" aria-hidden="true">
            {#if a.task}<div class="p-task"><b>{T.team.task}</b> {flat(a.task, 200)}</div>{/if}
            {#if lines === null}
              <div class="p-empty">{T.team.loading}</div>
            {:else if lines.length === 0 && !draft?.text}
              <div class="p-empty">{T.team.nothingYet}</div>
            {:else}
              {#each lines as l (l.id)}
                <div class="p-line {l.kind}">{#if l.who}<b>{l.who}</b> {/if}{l.text}</div>
              {/each}
              {#if draft?.text}
                <div class="p-line live">{#if draft.kind === 'thinking'}{T.preview.thinking}{:else}<b>{displayName(a.name)}</b>{/if} {flat(draft.text.slice(-160), 160)}</div>
              {/if}
            {/if}
          </div>
        {/if}
      </div>
      {#if open}
        <div class="group" role="group" use:guide={node.children.length}>
          {#each node.children as c, i (keyOf(c as OutlineRow))}
            {@render branch(c, i === node.children.length - 1)}
          {/each}
        </div>
      {/if}
    </div>
  {:else}
    <div
      class="node child folded-node"
      class:last
      role="treeitem"
      aria-level={node.depth}
      aria-expanded={false}
      aria-selected={false}
      aria-label={T.team.finishedGroup(node.agents.length, node.agents.map((x) => displayName(x.name)).join(', '))}
      tabindex={focusKey === node.key ? 0 : -1}
      data-key={node.key}
      onfocus={() => (current = node.key)}
    >
      <span class="tick leaf" aria-hidden="true"></span>
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="row" onclick={() => ui.toggleGroup(node.parentId)}>
        <div class="main">
          <span class="twisty-space" aria-hidden="true"></span>
          <span class="folded">{T.team.finishedGroup(node.agents.length, node.agents.map((x) => displayName(x.name)).join(', '))}</span>
        </div>
      </div>
    </div>
  {/if}
{/snippet}

<style>
  .bar {
    display: flex;
    justify-content: flex-end;
    padding: 6px 12px 2px;
  }
  .hide-finished {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    line-height: 20px;
    color: var(--muted);
  }
  .hide-finished input {
    accent-color: var(--accent);
  }
  /*
   * Geometry, exact by construction: every value is a whole number of CSS pixels and every guide is a
   * 1 px element, so lines meet at any zoom or pixel ratio.
   *   --tw   indent per level, and the expander column's width
   *   --gx   the guide's x: the middle pixel of the 13 px expander box, which sits at --gx - 6
   *   --pad  the row's top padding; --line the first line's height; --bt the box's top in that line
   *   --ty   the tick's y, through the box's middle pixel: --pad + --bt + 6
   *   --r    the last child's corner radius
   * An open parent's line (.vline) is drawn once, from just under its box to its last child's corner;
   * --vend, the last child's top, is measured by guide(). Each child draws only its tick.
   */
  .outline {
    --tw: 20px;
    --gx: 9px;
    --pad: 4px;
    --line: 24px;
    --bt: 5px;
    --ty: calc(var(--pad) + var(--bt) + 6px);
    --r: 4px;
    --guide: color-mix(in srgb, var(--border-strong) 84%, #98775f);
    --team-paper: color-mix(in srgb, var(--bg) 95%, #d5c4a4);
    --team-teal: color-mix(in srgb, var(--text) 72%, #39766d);
    --team-rust: color-mix(in srgb, var(--text) 72%, #a45f4b);
    padding: 4px 8px 8px;
    min-width: 0;
  }
  .node {
    position: relative;
    min-width: 0;
    outline: none;
  }
  .node.child {
    padding-left: var(--tw);
  }
  .vline {
    position: absolute;
    left: var(--gx);
    top: calc(var(--ty) + 7px);
    width: 1px;
    height: calc(var(--vend, 0px) - var(--r) - 7px);
    background: var(--guide);
    pointer-events: none;
  }
  /* A middle child's tick (├): from the guide to its box, or on towards its dot for a leaf. */
  .tick {
    position: absolute;
    left: var(--gx);
    top: var(--ty);
    width: calc(var(--tw) - 6px);
    height: 1px;
    background: var(--guide);
    pointer-events: none;
  }
  .tick.leaf {
    width: calc(2 * var(--tw) - var(--gx) - 4px);
  }
  /* The last child's corner (└): it takes over from the line --r above the tick. */
  .node.last > .tick {
    top: calc(var(--ty) - var(--r));
    height: calc(var(--r) + 1px);
    box-sizing: border-box;
    border-left: 1px solid var(--guide);
    border-bottom: 1px solid var(--guide);
    border-bottom-left-radius: var(--r);
    background: none;
  }
  .row {
    position: relative;
    padding: var(--pad) 6px 4px 0;
    border-radius: 6px;
    min-width: 0;
    cursor: pointer;
    /* A clickable row otherwise flashes the phone's blue tap colour (and keeps it when Stop vanishes). */
    -webkit-tap-highlight-color: transparent;
  }
  .row:hover,
  .row.viewing {
    background: color-mix(in srgb, #6d978b 11%, var(--team-paper));
  }
  .node:focus-visible > .row {
    box-shadow: 0 0 0 2px var(--accent);
  }
  /* Finished and stopped: dimmed by colour, not opacity, so the words keep AA contrast. */
  .row.ended .name {
    color: var(--muted);
    font-weight: 500;
  }
  .row.ended .title,
  .row.ended .doing {
    color: var(--faint);
  }
  .row.ended .tier-badge {
    color: var(--muted);
    background: color-mix(in srgb, var(--text) 7%, var(--raised));
  }
  .row.failed .doing {
    color: var(--bad);
  }
  /* The first line has a fixed whole-pixel height (it holds the 24 px Stop), so nothing in it can make
     the row a fraction of a pixel taller. */
  .main {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: var(--line);
    line-height: 20px;
  }
  /* The expander column: the box is placed, not centred, so it lands on whole pixels. */
  .twisty,
  .twisty-space {
    flex: none;
    align-self: flex-start;
    width: var(--tw);
    height: var(--line);
    padding: 0;
    /* A button centres its content; flex-start keeps the box where --bt puts it. */
    display: flex;
    align-items: flex-start;
  }
  .twisty :global(.expander) {
    margin: var(--bt) 0 0 calc(var(--gx) - 6px);
  }
  .twisty:hover :global(.expander) {
    color: var(--text);
    border-color: var(--muted);
  }
  .dot {
    flex: none;
  }
  .name {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 42%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-weight: 600;
    font-size: 13.5px;
  }
  .tier-badge {
    flex: none;
  }
  /* Which program the agent runs on, only in a chat whose agents use more than one. It gives way (cut
     with an ellipsis, the whole name on hover) before the row runs sideways on a narrow panel. */
  .program {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 12px;
    color: var(--muted);
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 13px;
    color: var(--muted);
  }
  .stop-slot {
    flex: none;
    margin-left: auto;
  }
  .doing,
  .phone-title,
  .preview {
    margin-left: calc(var(--tw) + 6px);
  }
  .phone-title {
    overflow: hidden;
    color: var(--muted);
    font-size: 12.5px;
    line-height: 18px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* What it is doing, cut short if need be, then how long (never cut). */
  .doing {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    margin-top: 1px;
    white-space: nowrap;
    font-size: 12.5px;
    line-height: 18px;
    color: var(--muted);
  }
  .doing .act {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .state {
    flex: none;
    padding: 0 6px;
    border: 1px solid color-mix(in srgb, var(--team-teal) 22%, transparent);
    border-radius: 999px;
    background: color-mix(in srgb, #5a9085 11%, var(--team-paper));
    color: var(--team-teal);
    font-size: 11px;
    font-weight: 650;
    line-height: 16px;
  }
  .state.queued,
  .state.waiting,
  .state.paused {
    border-color: color-mix(in srgb, var(--team-rust) 24%, transparent);
    background: color-mix(in srgb, #b4755b 10%, var(--team-paper));
    color: var(--team-rust);
  }
  .state.failed {
    border-color: color-mix(in srgb, var(--bad) 30%, transparent);
    background: color-mix(in srgb, var(--bad) 9%, var(--team-paper));
    color: var(--bad);
  }
  .state.done,
  .state.stopped {
    border-color: var(--border);
    background: color-mix(in srgb, var(--text) 4%, var(--team-paper));
    color: var(--muted);
  }
  .folded {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 12.5px;
    color: var(--muted);
  }
  /* The preview sits below the row, inside the panel, so it never makes anything scroll sideways. */
  .preview {
    margin-top: 6px;
    margin-bottom: 2px;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-left: 3px solid color-mix(in srgb, #628b80 70%, var(--border-strong));
    border-radius: 8px;
    background: color-mix(in srgb, var(--raised) 91%, #dcc8a7);
    font-size: 12.5px;
    line-height: 18px;
    overflow-wrap: anywhere;
    cursor: default;
  }
  .p-task {
    margin-bottom: 4px;
    color: var(--muted);
  }
  .p-line + .p-line {
    margin-top: 3px;
  }
  .p-line.tool,
  .p-line.notice {
    color: var(--muted);
  }
  .p-empty {
    color: var(--faint);
  }
  .archived {
    margin: 4px 8px 0;
    padding-top: 6px;
    border-top: 1px solid var(--border-strong);
  }
  .archived-toggle {
    display: flex;
    align-items: flex-start;
    line-height: 20px;
    gap: 8px;
    width: 100%;
    padding: 6px 4px;
    border-radius: 6px;
    font-size: 13px;
    color: var(--muted);
    text-align: left;
  }
  .archived-toggle:hover {
    background: color-mix(in srgb, var(--text) 6%, transparent);
    color: var(--text);
  }
  .archived-toggle:focus-visible,
  .archived-open:focus-visible,
  .restore:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--text) 68%, #39766d);
    outline-offset: 1px;
  }
  /* The same expander as the tree, placed on whole pixels in the 20 px line. */
  .archived-toggle :global(.expander) {
    margin-top: 3px;
  }
  .archived-list {
    margin: 2px 0 0;
    padding: 0 0 0 22px;
    list-style: none;
  }
  .archived-list li {
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: 6px;
    min-width: 0;
    padding: 2px;
  }
  .archived-list li:hover,
  .archived-list li.viewing {
    background: color-mix(in srgb, var(--text) 6%, transparent);
  }
  .archived-open {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
    padding: 5px 4px;
    text-align: left;
  }
  .archived-open .name {
    max-width: 35%;
    color: var(--muted);
    font-weight: 500;
  }
  .when {
    flex: none;
    font-size: 12px;
    color: var(--faint);
    white-space: nowrap;
  }
  /* On the selected row's tint --faint falls under AA. */
  .archived-list li.viewing .when {
    color: var(--muted);
  }
  .restore {
    flex: none;
    padding: 2px 8px;
    font-size: 12.5px;
  }
  @media (pointer: coarse) {
    .archived-toggle {
      padding-top: 12px;
      padding-bottom: 12px;
    }
    .archived-open,
    .restore {
      min-height: 44px;
    }
  }
  @media (max-width: 599px) {
    .name {
      max-width: 38%;
    }
    .archived-open .title {
      display: none;
    }
  }
  /* Touch: a 44 px first line (it holds the 44 px Stop); the box and tick move with it. */
  @media (pointer: coarse) {
    .outline {
      --line: 44px;
      --bt: 15px;
    }
  }
  /* Phones: the job title has a line of its own, leaving room for the name and Stop. */
  @media (max-width: 599px) {
    .outline {
      --tw: 16px;
      --gx: 7px;
    }
    .doing {
      gap: 4px;
    }
    .state {
      padding-right: 5px;
      padding-left: 5px;
      font-size: 12px;
    }
  }
</style>
