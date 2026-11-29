<script lang="ts">
  // A one-time question, under the header in every view: saved teams whose second level leaves out
  // connected services (the default before 0.2.1). Only for a page that may change settings; nothing
  // changes until the person picks an answer, and either answer hides it for good.
  import { answerLeanNotice, leanNoticeTeams } from './settings/lean.ts';
  import { store } from './store.svelte.ts';
  import { leanNoticeBody, T } from './text.ts';

  const teams = $derived(store.mayAct ? leanNoticeTeams(store.settings) : []);

  function answer(allow: boolean): void {
    store.updateSettings((s) => answerLeanNotice(s, allow));
  }
</script>

{#if teams.length > 0}
  <div class="notice" role="region" aria-label={T.leanNotice.label}>
    <p>{leanNoticeBody(teams.map((p) => p.label))}</p>
    <div class="actions">
      <button class="btn primary" onclick={() => answer(true)}>{T.leanNotice.allow}</button>
      <button class="btn ghost" onclick={() => answer(false)}>{T.leanNotice.keep}</button>
    </div>
  </div>
{/if}

<style>
  /* The same look as the page's other banners (App.svelte .banner), with room for two buttons. */
  .notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    flex: none;
    padding: 8px 16px;
    background: var(--accent-soft);
    border-bottom: 1px solid var(--border);
    font-size: 13.5px;
  }
  p {
    flex: 1 1 320px;
    margin: 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-left: auto;
  }
  @media (pointer: coarse) {
    .btn {
      min-height: 44px;
    }
  }
</style>
