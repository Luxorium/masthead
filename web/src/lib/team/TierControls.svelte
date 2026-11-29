<script lang="ts">
  // Advanced only: the levels of this chat's team (its profile), each with how many helpers may work at
  // once and how long they may think. Levels come from the profile in the settings, 1 to 5 of them. On a
  // team whose levels run on different programs, each level says which.
  import { EFFORTS, MAX_PER_TIER, PALETTE, type AgentInfo, type Effort, type Settings, type TierSpec } from '../../../../shared/protocol.ts';
  import { backendOf, mixed, modelOf } from '../settings/logic.ts';
  import { readBackends } from '../settings/types.ts';
  import { store } from '../store.svelte.ts';
  import { programName, T } from '../text.ts';
  import { chatTeam, editTier, stepMax, tierClass, tierLabel as label } from '../tiers.ts';
  import { holdsPlace } from '../words.ts';

  // A chat whose team was removed from Settings keeps its stored copy of the levels (see chatTeam).
  const team = $derived(chatTeam(store.settings, store.conv));
  const gone = $derived(team.gone);
  const profile = $derived(team.profile);

  /** Changes one level of this profile and saves. */
  function change(tierId: string, edit: (t: TierSpec) => void) {
    const id = profile?.id;
    if (!id || gone) return;
    store.updateSettings((s) => editTier(s, id, tierId, edit));
  }

  const count = (tier: string, live: (a: AgentInfo) => boolean) => store.agentList.filter((a) => a.tier === tier && live(a)).length;
  /** Working means holding one of the level's places: a waiting agent that gave its place back (parked) does not count. */
  const running = (tier: string) => count(tier, holdsPlace);
  const queued = (tier: string) => count(tier, (a) => a.status === 'queued');
  const backends = $derived(readBackends(store.backends));
  /** The thinking times the level's model has, when its program reported them; else all four. The level's own stays listed. */
  const efforts = (t: TierSpec): readonly Effort[] => {
    const m = modelOf(backends, t.backend, t.model);
    return m && m.efforts.length > 0 ? EFFORTS.filter((e) => m.efforts.includes(e) || e === t.effort) : EFFORTS;
  };
  /** The level's colour class; a removed team's levels are no longer in the settings, so their own colour. */
  const cls = (s: Settings, t: TierSpec) => (gone && PALETTE.includes(t.colour) ? `pal-${t.colour}` : tierClass(s, t.id));
</script>

{#if store.settings && profile}
  {@const s = store.settings}
  {@const thinking = s.autoEffort ? T.team.thinkingUpTo : T.team.thinking}
  {@const mix = mixed(profile)}
  <section class="levels" aria-labelledby="levels-h">
    <h2 id="levels-h">{T.team.levels}</h2>
    <p class="help">{gone ? T.team.levelsGone : T.team.levelsHelp}</p>
    {#each profile.tiers as t, i (t.id)}
      <div class="tier tier-{t.id} {cls(s, t)}" class:off={i > 0 && t.max === 0}>
        <div class="tier-head">
          <span class="tier-badge {cls(s, t)}">{label(t)}</span>
          <span class="under">{i === 0 ? T.team.theOne : T.team.startedBy(label(profile.tiers[i - 1]!))}</span>
        </div>
        {#if mix}<div class="under runs">{T.team.runsOn(programName(t.backend, backendOf(backends, t.backend)?.label))}</div>{/if}
        {#if i > 0}
          <div class="line">
            <span>
              {T.team.atATime}
              {#if running(t.id) > 0}<span class="now"> · {T.team.working(running(t.id))}</span>{/if}
              {#if queued(t.id) > 0}<span class="queued"> · {T.team.queued(queued(t.id))}</span>{/if}
            </span>
            <span class="stepper">
              <button onclick={() => change(t.id, (x) => (x.max = stepMax(x.max, -1)))} disabled={gone || t.max <= 0} aria-label={T.team.fewer(label(t))}>−</button>
              <output aria-live="polite">{t.max === 0 ? T.team.off : t.max}</output>
              <button onclick={() => change(t.id, (x) => (x.max = stepMax(x.max, 1)))} disabled={gone || t.max >= MAX_PER_TIER} aria-label={T.team.more(label(t))}>+</button>
            </span>
          </div>
        {/if}
        <label class="line">
          <span>{thinking}</span>
          <select value={t.effort} disabled={gone} onchange={(e) => change(t.id, (x) => (x.effort = e.currentTarget.value as Effort))}>
            {#each efforts(t) as e (e)}<option value={e}>{T.effort[e]}</option>{/each}
          </select>
        </label>
      </div>
    {/each}
  </section>
{/if}

<style>
  section {
    --team-paper: color-mix(in srgb, var(--bg) 94%, #d9c5a3);
    --team-line: color-mix(in srgb, var(--border) 78%, #a38367);
    --team-teal: color-mix(in srgb, var(--text) 68%, #39766d);
    --team-rust: color-mix(in srgb, var(--text) 68%, #a45f4b);
    padding: 14px 16px;
    border-bottom: 1px solid var(--border);
    background: color-mix(in srgb, var(--raised) 94%, #ddc9a9);
  }
  h2 {
    margin: 0 0 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .help {
    margin: 0 0 10px;
    font-size: 12px;
    color: var(--muted);
  }
  .tier {
    margin-bottom: 8px;
    padding: 9px 10px;
    border: 1px solid var(--team-line);
    border-left: 3px solid var(--tier);
    border-radius: 8px;
    background: color-mix(in srgb, var(--raised) 88%, #e3d2b5);
  }
  .tier.off {
    background: color-mix(in srgb, var(--team-paper) 72%, var(--raised));
    border-style: dashed;
  }
  .tier-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 4px;
  }
  .under {
    font-size: 12px;
    color: var(--faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .runs {
    margin: -2px 0 2px;
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 30px;
    font-size: 13.5px;
  }
  .queued {
    color: var(--team-rust);
  }
  .now {
    color: var(--team-teal);
  }
  select {
    min-width: 0;
    max-width: 100%;
    padding: 3px 6px;
    border: 1px solid var(--team-line);
    border-radius: 6px;
    background: var(--raised);
    font-size: 13px;
  }
  .stepper {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--team-line);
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
</style>
