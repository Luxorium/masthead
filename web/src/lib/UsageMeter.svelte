<script lang="ts">
  // How much of the person's usage is spent: one quiet line that opens into every window. When more
  // than one program has reported, each program's windows sit under its name.
  import type { RateLimitNotice } from '../../../shared/protocol.ts';
  import { backendOf } from './settings/logic.ts';
  import { readBackends } from './settings/types.ts';
  import { usageKey } from './state/pure.ts';
  import { store } from './store.svelte.ts';
  import { programName, T } from './text.ts';

  let open = $state(false);
  const ORDER = Object.keys(T.usage.names);
  /** A Codex window: `<limit>:<minutes>m`, or `<limit>:primary` / `:secondary` when it gave no length. */
  const CODEX_WINDOW = /^([^:]+):(?:(\d+)m|[a-z]+)$/;

  /** Claude's windows in their order, then Codex windows shortest first, then anything else. */
  function rank(n: RateLimitNotice): number {
    const i = ORDER.indexOf(n.type ?? '');
    if (i >= 0) return i;
    const m = CODEX_WINDOW.exec(n.type ?? '');
    return m ? 100 + Number(m[2] ?? 1e6) : 1e9;
  }

  const limits = $derived(
    Object.values(store.usage ?? {}).filter((n): n is RateLimitNotice => !!n && typeof n === 'object').sort((a, b) => rank(a) - rank(b)),
  );

  /** The program a notice came from; notices from before 0.3.0 are told apart by their window id. */
  const programOf = (n: RateLimitNotice) => n.backend ?? (CODEX_WINDOW.test(n.type ?? '') ? 'codex' : 'claude-code');

  /** The notices per program, in the order the programs first appear. */
  const groups = $derived.by(() => {
    const backends = readBackends(store.backends);
    const out: { id: string; name: string; notices: RateLimitNotice[] }[] = [];
    for (const n of limits) {
      const id = programOf(n);
      let g = out.find((x) => x.id === id);
      if (!g) out.push((g = { id, name: programName(id, backendOf(backends, id)?.label), notices: [] }));
      g.notices.push(n);
    }
    return out;
  });

  function name(n: RateLimitNotice): string {
    if (!n.type) return T.usage.other;
    const known = T.usage.names[n.type];
    if (known) return known;
    const m = CODEX_WINDOW.exec(n.type);
    if (!m) return n.type.replace(/_/g, ' ');
    const span = m[2] ? T.usage.span(Number(m[2])) : T.usage.other;
    return m[1] === 'codex' ? span : T.usage.spanOf(span, m[1]!);
  }

  /**
   * Percent used, or null when not reported. sdk.d.ts does not say the scale of this field (its
   * /usage endpoint uses 0-100), so a value of 1 or less is read as a fraction.
   */
  function percent(n: RateLimitNotice): number | null {
    if (typeof n.utilization !== 'number' || !Number.isFinite(n.utilization)) return null;
    const p = n.utilization <= 1 ? n.utilization * 100 : n.utilization;
    return Math.max(0, Math.min(100, Math.round(p)));
  }

  function resets(n: RateLimitNotice): string | null {
    if (!n.resetsAt) return null;
    const d = new Date(n.resetsAt * 1000);
    const soon = d.getTime() - Date.now() < 20 * 3600 * 1000;
    return d.toLocaleString([], soon ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  }

  /** The line shown when closed: the window closest to its limit. */
  const top = $derived(
    limits.reduce<{ n: RateLimitNotice; p: number } | null>((best, n) => {
      const p = n.status === 'rejected' ? 100 : (percent(n) ?? -1);
      return !best || p > best.p ? { n, p } : best;
    }, null),
  );
</script>

<section class="usage">
  <button class="summary" onclick={() => (open = !open)} aria-expanded={open}>
    <span class="label">{T.usage.title}</span>
    {#if top && top.p >= 0}
      <span class="value" class:hot={top.n.status !== 'allowed'}>{top.n.status === 'rejected' ? T.usage.reached : T.usage.used(top.p)}</span>
    {:else if limits.length === 0}
      <span class="value faint">{T.usage.notReported}</span>
    {/if}
    <span class="chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
  </button>
  {#if open}
    <div class="list">
      {#if limits.length === 0}
        <p class="small muted">{T.usage.none}</p>
      {:else}
        {#each groups as g (g.id)}
          {#if groups.length > 1}<h3 class="program">{g.name}</h3>{/if}
          {#each g.notices as n (usageKey(n))}
            {@const p = percent(n)}
            {@const r = resets(n)}
            <div class="limit">
              <div class="limit-head">
                <span>{name(n)}</span>
                {#if n.status === 'rejected'}<span class="limit-hit">{T.usage.reached}</span>{:else if p !== null}<span class="pct">{T.usage.used(p)}</span>{/if}
              </div>
              {#if p !== null}
                <div class="bar" class:hot={n.status !== 'allowed'} role="progressbar" aria-valuenow={p} aria-valuemin="0" aria-valuemax="100" aria-label={groups.length > 1 ? `${g.name}: ${name(n)}` : name(n)}><i style:width="{p}%"></i></div>
              {/if}
              {#if r}<div class="small muted">{T.usage.resets(r)}</div>{/if}
            </div>
          {/each}
        {/each}
      {/if}
    </div>
  {/if}
</section>

<style>
  .usage {
    padding: 4px 10px;
  }
  .summary {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 32px;
    padding: 4px 6px;
    border-radius: 6px;
    font-size: 12.5px;
    color: var(--muted);
    text-align: left;
  }
  .summary:hover {
    background: color-mix(in srgb, var(--text) 6%, transparent);
  }
  .value {
    margin-left: auto;
    font-variant-numeric: tabular-nums;
  }
  .value.hot {
    color: var(--warn);
  }
  .value.faint {
    color: var(--faint);
  }
  .chev {
    color: var(--faint);
  }
  .list {
    padding: 6px 6px 8px;
  }
  .limit + .limit {
    margin-top: 10px;
  }
  /* A program's name over its windows, only when more than one program has reported. */
  .program {
    margin: 0 0 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
  }
  .limit + .program {
    margin-top: 14px;
  }
  .limit-head {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
    font-size: 12.5px;
  }
  .pct {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .limit-hit {
    color: var(--bad);
  }
  .bar {
    height: 6px;
    border-radius: 3px;
    background: var(--border);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .bar.hot i {
    background: var(--warn);
  }
  .small {
    margin: 3px 0 0;
    font-size: 12px;
  }
</style>
