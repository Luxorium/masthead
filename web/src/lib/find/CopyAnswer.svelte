<script lang="ts">
  // "Copy" under an agent's answer: copies the answer's Markdown source, says "Copied" on the button and
  // to screen readers, and says plainly when the browser would not copy (clipboard.ts tries two ways).
  import { T } from '../text.ts';
  import { copyText } from './clipboard.ts';
  import { find } from './find.svelte.ts';

  let { text }: { text: string } = $props();
  let state = $state<'idle' | 'copied' | 'failed'>('idle');
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function copy() {
    const ok = await copyText(text);
    state = ok ? 'copied' : 'failed';
    find.say(ok ? T.find.copied : T.find.copyFailed);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => (state = 'idle'), ok ? 1600 : 5000);
  }

  const label = $derived(state === 'copied' ? T.find.copied : state === 'failed' ? T.find.copyFailedShort : T.find.copy);
</script>

<div class="answer-tools" class:shown={state !== 'idle'}>
  <button class="copy-answer" class:bad={state === 'failed'} onclick={copy} aria-label={state === 'idle' ? T.find.copyAnswer : label} title={state === 'failed' ? T.find.copyFailed : T.find.copyAnswer}>
    {label}
  </button>
</div>

<style>
  .answer-tools {
    display: flex;
    margin-top: 2px;
    /* Hidden by opacity, not visibility, so the keyboard can still reach it. */
    opacity: 0;
  }
  :global(.item:hover) .answer-tools,
  .answer-tools:focus-within,
  .answer-tools.shown {
    opacity: 1;
  }
  .copy-answer {
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .copy-answer:hover {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 7%, transparent);
  }
  .copy-answer.bad {
    color: var(--bad);
  }
  /* Touch screens have no hover: always shown, and big enough to tap without adding much height. */
  @media (pointer: coarse) {
    .answer-tools {
      opacity: 1;
      margin: -6px 0 -10px -8px;
    }
    .copy-answer {
      min-height: 44px;
      min-width: 44px;
      padding: 0 8px;
    }
  }
</style>
