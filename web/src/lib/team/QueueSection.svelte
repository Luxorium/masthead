<script lang="ts">
  // The queue (0.3.0): shown above the team outline while helpers of this chat wait for a place. Each
  // level lets only so many helpers work at once, across every chat (server/core/scheduler.ts). Per
  // level: how many work across all chats, this chat's waiting helpers in the order they will start,
  // how many more wait in other chats, and the level's limit with − / + (it changes the setting for
  // every chat, so only a page that may change settings gets the buttons). The app-wide numbers come
  // from the server's `slots` message; without it (an older server, or before the first one) the
  // section counts this chat's own agents and says so.
  import { MAX_PER_TIER, PALETTE, displayName, modelLabel, profileOfTier, type AgentInfo, type TierSpec } from '../../../../shared/protocol.ts';
  import { fmtSpan } from '../progress.ts';
  import { progress } from '../progress.svelte.ts';
  import { store } from '../store.svelte.ts';
  import { T } from '../text.ts';
  import { chatTeam, editTier, stepMax, tierClass, tierLabel, tierSpec } from '../tiers.ts';
  import { holdsPlace } from '../words.ts';

  /** The queue's − never goes below 1: at 0 the level is off and every helper waiting in it fails. */
  const MIN = 1;

  interface Level {
    tier: string;
    label: string;
    cls: string;
    /** This chat's helpers waiting for a place in this level, in the order they will get one. */
    agents: { agent: AgentInfo; since: number }[];
    /** Holding a place, across all chats when `allChats`, else in this chat only. */
    working: number;
    allChats: boolean;
    limit: number | undefined;
    /** Waiting in other chats (0 when the server has not said). */
    others: number;
    /** The team whose setting the − / + change; undefined when it cannot be changed here. */
    owner: string | undefined;
  }

  const team = $derived(chatTeam(store.settings, store.conv));

  const levels = $derived.by((): Level[] => {
    const slots = store.slots;
    const convId = store.convId;
    const queue = slots?.queue ?? [];
    // The server's order and start of waiting, for this chat's helpers.
    const order = new Map<string, number>();
    const since = new Map<string, number>();
    queue.forEach((q, i) => {
      if (q.convId !== convId) return;
      order.set(q.agentId, i);
      since.set(q.agentId, q.since);
    });
    // Queued, or (by the server's queue) a waiting helper asking for its place back.
    const waiting = store.agentList.filter((a) => !!a.parentId && (a.status === 'queued' || (a.status === 'waiting' && order.has(a.id))));
    if (waiting.length === 0) return [];
    // Since when: the server's time; else when its status last changed; a helper that never had another
    // status (a new one waits from the start) has no such time, so its creation.
    const when = (a: AgentInfo) => since.get(a.id) ?? a.activitySince ?? a.createdAt;
    const pos = (a: AgentInfo) => order.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    waiting.sort((a, b) => pos(a) - pos(b) || when(a) - when(b));
    // Levels in the team's order (a level the team does not have goes last).
    const rank = (tier: string) => {
      const i = team.profile?.tiers.findIndex((t) => t.id === tier) ?? -1;
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    const tiers = [...new Set(waiting.map((a) => a.tier))].sort((a, b) => rank(a) - rank(b));
    return tiers.map((tier): Level => {
      const spec: TierSpec | undefined = team.profile?.tiers.find((t) => t.id === tier) ?? tierSpec(store.settings, tier);
      const slot = slots?.tiers.find((t) => t.tier === tier);
      const agents = waiting.filter((a) => a.tier === tier);
      const owner = !team.gone && store.settings ? profileOfTier(store.settings, tier)?.id : undefined;
      return {
        tier,
        label: spec ? tierLabel(spec) : modelLabel(agents[0]!.model),
        // A removed team's levels are no longer in the settings, so their own colour.
        cls: team.gone && spec && PALETTE.includes(spec.colour) ? `pal-${spec.colour}` : tierClass(store.settings, tier),
        agents: agents.map((a) => ({ agent: a, since: when(a) })),
        working: slot ? slot.working : store.agentList.filter((a) => a.tier === tier && holdsPlace(a)).length,
        allChats: !!slot,
        // The setting shows a change at once; the server's own number otherwise.
        limit: owner && spec ? spec.max : slot && slot.limit >= 0 ? slot.limit : spec?.max,
        others: queue.filter((q) => q.tier === tier && q.convId !== convId).length,
        owner,
      };
    });
  });

  // The waited times tick while the section shows.
  $effect(() => {
    if (levels.length > 0) return progress.useClock();
  });

  /** How long it has waited, live with the clock. */
  const waited = (since: number) => T.queue.waited(fmtSpan(Math.max(0, progress.now - since)));

  function step(l: Level, by: number) {
    const owner = l.owner;
    if (!owner || !store.mayAct) return;
    store.updateSettings((s) => editTier(s, owner, l.tier, (t) => (t.max = stepMax(t.max, by, MIN))));
  }

  function workingWords(l: Level): string {
    if (!l.allChats) return l.limit !== undefined ? T.queue.workingHere(l.working, l.limit) : T.team.working(l.working);
    return l.limit !== undefined && l.limit > 0 ? T.queue.working(l.working, l.limit) : T.queue.workingAll(l.working);
  }
</script>

{#if levels.length > 0}
  <section class="queue" aria-labelledby="queue-h">
    <h3 id="queue-h"><span class="dot queued" aria-hidden="true"></span>{T.queue.title}</h3>
    <p class="help">{T.queue.help}</p>
    {#each levels as l, i (l.tier)}
      <div class="level {l.cls}" role="group" aria-labelledby="queue-level-{i}">
        <div class="level-head">
          <span class="tier-badge {l.cls}" id="queue-level-{i}">{l.label}</span>
          <span class="count">{workingWords(l)}</span>
        </div>
        <ul aria-label={T.queue.list(l.agents.length, l.label)}>
          {#each l.agents as w (w.agent.id)}
            <li>
              <span class="name">{displayName(w.agent.name)}</span>
              {#if w.agent.title}<span class="title">{w.agent.title}</span>{/if}
              <span class="since">{waited(w.since)}</span>
            </li>
          {/each}
        </ul>
        {#if l.others > 0}<p class="others">{T.queue.others(l.others)}</p>{/if}
        {#if store.mayAct && l.limit !== undefined}
          <div class="limit">
            <span id="queue-limit-{i}">{T.queue.limit}</span>
            <span class="stepper" role="group" aria-labelledby="queue-limit-{i} queue-level-{i}">
              <button onclick={() => step(l, -1)} disabled={!l.owner || l.limit <= MIN} aria-label={T.queue.fewer(l.label)}>−</button>
              <output aria-live="polite">{l.limit === 0 ? T.team.off : l.limit}</output>
              <button onclick={() => step(l, 1)} disabled={!l.owner || l.limit >= MAX_PER_TIER} aria-label={T.queue.more(l.label)}>+</button>
            </span>
          </div>
        {/if}
      </div>
    {/each}
    {#if team.gone && store.mayAct}<p class="others gone">{T.queue.gone}</p>{/if}
  </section>
{/if}

<style>
  .queue {
    --team-paper: color-mix(in srgb, var(--bg) 94%, #d9c5a3);
    --team-line: color-mix(in srgb, var(--border) 78%, #a38367);
    --team-teal: color-mix(in srgb, var(--text) 68%, #39766d);
    margin: 8px 4px 4px;
    padding: 10px 10px 4px;
    border: 1px solid var(--team-line);
    border-left: 3px solid color-mix(in srgb, var(--team-teal) 68%, var(--team-line));
    border-radius: 10px;
    background: var(--team-paper);
  }
  h3 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 13.5px;
    font-weight: 600;
  }
  .help {
    margin: 4px 0 8px;
    font-size: 12px;
    color: var(--muted);
  }
  .level {
    margin-bottom: 8px;
    padding: 8px 10px;
    border: 1px solid var(--team-line);
    border-left: 3px solid var(--tier);
    border-radius: 8px;
    background: color-mix(in srgb, var(--bg) 90%, #e0d2b9);
  }
  .level-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 8px;
    row-gap: 2px;
  }
  .tier-badge {
    flex: none;
  }
  .count {
    font-size: 12.5px;
    color: var(--team-teal);
  }
  ul {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  li {
    display: flex;
    align-items: baseline;
    column-gap: 8px;
    min-width: 0;
    padding: 4px 6px;
    border-left: 1px solid var(--team-line);
    border-radius: 0 5px 5px 0;
    background: color-mix(in srgb, var(--raised) 62%, transparent);
    font-size: 13px;
  }
  .name {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-weight: 600;
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--muted);
  }
  .since {
    flex: none;
    margin-left: auto;
    font-size: 12px;
    color: var(--faint);
    font-variant-numeric: tabular-nums;
  }
  .others {
    margin: 6px 0 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .gone {
    margin: 0 0 8px;
  }
  .limit {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 30px;
    margin-top: 6px;
    padding-top: 7px;
    border-top: 1px solid var(--team-line);
    font-size: 13px;
    color: var(--text);
  }
  .stepper {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    background: var(--raised);
    overflow: hidden;
  }
  .stepper button {
    width: 26px;
    height: 24px;
    font-size: 15px;
    line-height: 1;
  }
  .stepper button:hover:not(:disabled) {
    background: color-mix(in srgb, #628b80 17%, var(--raised));
  }
  .stepper button:focus-visible {
    position: relative;
    z-index: 1;
    outline: 2px solid var(--team-teal);
    outline-offset: -2px;
  }
  .stepper output {
    min-width: 38px;
    padding: 0 4px;
    text-align: center;
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--team-teal);
  }
  @media (pointer: coarse) {
    .stepper button {
      width: 44px;
      height: 44px;
    }
  }
  /* Phones: the job title goes under the name, so the name and the time keep their room. */
  @media (max-width: 599px) {
    li {
      flex-wrap: wrap;
    }
    .title {
      order: 3;
      flex-basis: 100%;
      padding-left: 2px;
      white-space: normal;
      overflow-wrap: anywhere;
    }
  }
</style>
