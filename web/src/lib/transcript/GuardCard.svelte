<script lang="ts">
  // The message guard's card (0.3.0, server/core/guard.ts): Masthead holds back messages between agents
  // that look like a loop, or a chat sending more than anybody could follow. It says what happened in
  // plain words, how many were held back, and offers Allow more (approve and full devices, this computer).
  import { displayName } from '../../../../shared/protocol.ts';
  import { store } from '../store.svelte.ts';
  import { T } from '../text.ts';
  import { clockTime } from '../words.ts';

  const g = $derived(store.conv?.messageGuard);
  const loops = $derived(g?.loops ?? []);
  const shown = $derived(!!(g && (g.rate || loops.length || g.more)));
</script>

{#if g && shown}
  <div class="card" role="alertdialog" tabindex="-1" aria-labelledby="guard-h" aria-describedby="guard-what">
    <h2 id="guard-h">{T.guard.title}</h2>
    <ul id="guard-what">
      {#each loops as l (`${l.a}|${l.b}`)}
        <li>
          <p>{T.guard.loop(displayName(l.a), displayName(l.b), l.limit + 1)}</p>
          <p class="held">{T.guard.held(l.held, clockTime(l.last))}</p>
        </li>
      {/each}
      {#if g.more}
        <li><p>{T.guard.more(g.more.pairs, g.more.held)}</p></li>
      {/if}
      {#if g.rate}
        <li>
          <p>{T.guard.rate(g.rate.limit)}</p>
          <p class="held">{T.guard.held(g.rate.held, clockTime(g.rate.last))}</p>
        </li>
      {/if}
    </ul>
    {#if store.mayAnswer}
      <p class="help">{T.guard.help}</p>
      <div class="actions">
        <button class="btn primary" onclick={() => store.allowMoreMessages()}>{T.guard.allow}</button>
      </div>
    {:else}
      <!-- A read-only device sees what was held back but cannot allow more (the server refuses it). -->
      <p class="cannot" role="note">{T.device.cannotAllow}</p>
    {/if}
  </div>
{/if}

<style>
  .card {
    padding: 12px 14px;
    border: 1px solid var(--accent);
    border-radius: 12px;
    background: var(--raised);
    box-shadow: var(--shadow);
  }
  h2 {
    margin: 0 0 6px;
    font-size: 15px;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    max-height: 30vh;
    overflow-y: auto;
  }
  li + li {
    margin-top: 8px;
  }
  p {
    margin: 0;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .held,
  .help,
  .cannot {
    font-size: 13px;
    color: var(--muted);
  }
  .help,
  .cannot {
    margin-top: 10px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    margin-top: 8px;
  }
  @media (pointer: coarse) {
    .actions .btn {
      min-height: 44px;
      min-width: 44px;
    }
  }
</style>
