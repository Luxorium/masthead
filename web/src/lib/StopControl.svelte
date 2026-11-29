<script lang="ts">
  import { T } from './text.ts';
  import { displayName, type AgentInfo } from '../../../shared/protocol.ts';
  import { store } from './store.svelte.ts';

  /** The "Stop ■" that stops a live sub-agent and everything under it. Shown on live helpers' rows in the team outline. */
  let { agent, placement }: { agent: AgentInfo; placement: 'row' } = $props();

  function press() {
    if (store.convId) store.send({ t: 'stop_agent', convId: store.convId, agentId: agent.id });
  }
</script>

{#if store.mayStop}
<button type="button" class="stop {placement}" onclick={press} title={T.team.stopTitle(displayName(agent.name))} aria-label={T.team.stop(displayName(agent.name))}>
  <span class="label" aria-hidden="true">{T.team.stopWord}</span><span class="glyph" aria-hidden="true">■</span>
</button>
{/if}

<style>
  .stop {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 5px;
    min-width: 32px;
    min-height: 32px;
    padding: 0 7px;
    border: 1px solid transparent;
    border-radius: 7px;
    color: var(--text);
    opacity: 0.88;
  }
  .glyph {
    font-size: 14px;
    line-height: 1;
  }
  /* The word is always there next to the square, so it reads as Stop and not as a stray mark. */
  .label {
    font-size: 12px;
    font-weight: 500;
  }
  .stop:hover,
  .stop:focus-visible {
    opacity: 1;
    /* Opaque, so the word does not sit on top of the card's text. */
    background: color-mix(in srgb, var(--bad) 14%, var(--raised));
    border-color: color-mix(in srgb, var(--bad) 32%, var(--border));
    color: var(--bad);
  }
  /* Touch screens: the target is 44 px. */
  @media (pointer: coarse), (max-width: 599px) {
    .stop {
      min-width: 44px;
      min-height: 44px;
    }
  }
</style>
