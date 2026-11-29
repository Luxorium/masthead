<script lang="ts">
  // How much of the person's usage is spent: one quiet line that opens into every window. When more
  // than one program has reported, each program's windows sit under its name, and the closed line names
  // whose window it is.
  import { CODEX_WINDOW, noticeProgram, type RateLimitNotice } from '../../../shared/protocol.ts';
  import { backendOf } from './settings/logic.ts';
  import { readBackends } from './settings/types.ts';
  import { usageKey } from './state/pure.ts';
  import { store } from './store.svelte.ts';
  import { programName, T } from './text.ts';

  let open = $state(false);
  const ORDER = Object.keys(T.usage.names);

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

  /** The notices per program, in the order the programs first appear. */
  const groups = $derived.by(() => {
    const backends = readBackends(store.backends);
    const out: { id: string; name: string; notices: RateLimitNotice[] }[] = [];
    for (const n of limits) {
      const id = noticeProgram(n);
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

  /** The line shown when closed: the window closest to its limit, with its program's name when there are more. */
  const top = $derived(
    limits.reduce<{ n: RateLimitNotice; p: number } | null>((best, n) => {
      const p = n.status === 'rejected' ? 100 : (percent(n) ?? -1);
      return !best || p > best.p ? { n, p } : best;
    }, null),
  );
  const topWords = $derived.by(() => {
    if (!top) return '';
    const what = top.n.status === 'rejected' ? T.usage.reached : T.usage.used(top.p);
    const g = groups.length > 1 ? groups.find((x) => x.notices.includes(top.n)) : undefined;
    return g ? T.usage.of(g.name, what) : what;
  });
</script>

<section class="usage">
  <button class="summary" onclick={() => (open = !open)} aria-expanded={open} aria-controls="usage-details">
    <span class="label">{T.usage.title}</span>
    {#if top && top.p >= 0}
      <span class="value" class:hot={top.n.status !== 'allowed'}>{topWords}</span>
    {:else if limits.length === 0}
      <span class="value faint">{T.usage.notReported}</span>
    {/if}
    <span class="chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
  </button>
  <div class="list" id="usage-details" hidden={!open}>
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
</section>

<style>
  .usage {
    --usage-paper: color-mix(in srgb, var(--panel) 95%, #e3d7c1);
    --usage-line: color-mix(in srgb, var(--border) 82%, #a99172);
    --usage-teal: color-mix(in srgb, var(--accent) 24%, #347566);
    --usage-rust: color-mix(in srgb, var(--bad) 72%, #9b6048);
    padding: 4px 10px;
  }
  .summary {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 36px;
    padding: 5px 6px;
    border-radius: 6px;
    font-size: 12px;
    color: var(--muted);
    text-align: left;
  }
  .summary:hover {
    background: var(--surface-hover, color-mix(in srgb, var(--text) 6%, transparent));
  }
  .summary:focus-visible {
    background: var(--accent-soft);
  }
  .label {
    color: var(--text);
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .value {
    flex: 1;
    min-width: 0;
    margin-left: auto;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .value.hot {
    color: var(--bad);
  }
  .value.faint {
    color: var(--faint);
  }
  .chev {
    color: var(--faint);
  }
  .list {
    margin: 2px 2px 4px;
    padding: 8px 8px 10px;
    border: 1px solid var(--usage-line);
    border-radius: 8px;
    background: color-mix(in srgb, var(--usage-paper) 72%, var(--bg));
  }
  .list[hidden] {
    display: none;
  }
  .limit + .limit {
    margin-top: 10px;
  }
  /* A program's name over its windows, only when more than one program has reported. */
  .program {
    margin: 0 0 7px;
    padding-left: 8px;
    border-left: 2px solid var(--usage-teal);
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text);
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
    background: var(--usage-teal);
  }
  .bar.hot i {
    background: var(--usage-rust);
  }
  .small {
    margin: 3px 0 0;
    font-size: 12px;
  }
  @media (pointer: coarse) {
    .summary {
      min-height: 44px;
    }
  }
</style>
