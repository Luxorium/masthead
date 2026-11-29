# Styles and web build files (app.css, tiers.ts, favicon, Vite and Svelte config)

The page's global styles, tier colours, icon and build files. Components also have scoped styles, described alongside the corresponding component.

## `web/src/app.css`

Imported once by `main.ts`. It holds the colour tokens, tier palette, shared controls, accessibility rules and Markdown styles. The web interface uses warm paper and ink, a rust accent in light mode and a lighter clay accent in dark mode. Display headings use a serif. Controls and running text use the system sans-serif.

### Light and dark

Tokens on `:root` include the canvas (`--bg`), side panels (`--panel`), raised surfaces (`--raised`), borders, levels of text contrast, and status colours. `--accent-soft` and `--surface-hover` tint interactive surfaces. `--on-accent` is the text colour for controls filled with `--accent`. `--font`, `--serif` and `--mono` use local fonts.

Dark colours apply in two cases:

- `:root[data-theme='dark']`: the person chose Dark in Settings > Appearance (`ui.setTheme`).
- `@media (prefers-color-scheme: dark)` on `:root:not([data-theme='light'])`: the system is dark and the person did not choose Light.

The same dark values are written out in both blocks. `data-theme` also sets `color-scheme`, so form controls and scroll bars follow.

Code blocks stay dark in both schemes, to suit highlight.js's `github-dark` theme that `main.ts` imports.

`--faint` supplies secondary text that stays readable on the canvas and the navigation surface.

### Tier colours

Tier colours are data in 0.2.0: a team profile gives each level a colour **slot** from the shared `PALETTE` (`amber`, `violet`, `blue`, `teal`, `rose`, `green`, `slate`, `orange`), and the page owns what each slot looks like. `app.css` defines `--pal-<slot>` in light and dark, each, per its comment, at least 4.5:1 on the page background so names stay readable. The class `pal-<slot>` sets `--tier` for everything inside it; `.tier-badge` (a small pill with the model name) and the level boxes use `--tier`. The badge's background is an opaque tint, `--tier` at 10% over `--raised`, so a hovered or selected row behind it cannot lower its contrast.

The older `--tier-lead`, `--tier-opus`, `--tier-sonnet`, `--tier-haiku` variables and `.tier-*` classes stay for 0.1.x agents whose tier ids are the Claude names.

### Tier colours (`tiers.ts`)

`web/src/lib/tiers.ts` maps an agent's tier to its look. An agent's `tier` is a tier id; its label, model and colour come from the profile in the settings. Nothing here knows Claude's model names.

- `tierSpec(settings, tier)`: the `TierSpec` for a tier id (`findTier` from `shared/protocol.ts`), or undefined.
- `tierClass(settings, tier)`: `pal-<colour>` from the profile. If the profile is gone, 0.1.x ids fall back to fixed colours (lead amber, opus violet, sonnet blue, haiku teal); anything else, or a colour not in `PALETTE`, is `pal-slate`.
- `profileById(settings, id)`: that profile, else the built-in Claude profile, else the first.
- `tierLabel(tier)`: the level's own label, else its model's.
- `chatTeam(settings, conv)`: the team a chat uses; `gone` when its team was removed (the stored copy of the levels, not changeable).
- `stepMax(max, by, min)`: a level's limit after − or +, kept within `min` and `MAX_PER_TIER`.
- `editTier(settings, profileId, tierId, edit)`: changes one level inside a copy of the settings, for `store.updateSettings`.

Used by `TeamOutline` (rows and the archived list), `TierControls`, `QueueSection` and `Composer`. Tested in `web/test/tiers.test.ts`.

### Status dots

`.dot` is an 8 px circle in `--faint`. `.running` is the accent and pulses (1.4 s); `.waiting` is `--warn`; `.queued` is an empty ring; `.done` is `--ok`; `.failed` is `--bad`. With reduced motion the pulse is off.

### Buttons

`.btn` is the shared button: inline-flex, 6×12 px padding, `--border-strong` border, 8 px radius, `--raised` background, 13.5 px medium text. `.primary` is ink on paper (`--text` background); `.danger` has `--bad` text; `.ghost` has no border or background until hovered. Disabled buttons are at half opacity.

### Global resets and helpers

`box-sizing: border-box` everywhere; `html`, `body` and `#app` fill the height, and `#app` uses `100dvh` so a phone's on-screen keyboard does not cover the message box. Body text is 15 px / 1.55. Form controls inherit the font and colour; buttons have no border or background by default. Helpers: `.muted`, `.mono`, `.sr-only` (text for screen readers only), `.skip` (the skip link, off screen until focused).

### Focus and selection

`:focus-visible` draws a 2 px accent outline 2 px outside, with a 6 px radius. Selected text uses the accent at 30%.

### Touch and motion

- `@media (pointer: coarse)`: `.btn` is at least 44 px high, and inputs, selects and textareas use 16 px text so iOS does not zoom (the selectors start with `:root` to win over the `font: inherit` rule). Most components add their own 44 px rules.
- `@media (prefers-reduced-motion: reduce)`: animations and transitions take 0.01 ms and run once, and smooth scrolling is off.

### Markdown and code blocks

Rules under `.md` style rendered Markdown ([Rendering Markdown safely](Source-Web-Front-End.md#rendering-markdown-safely-markdownts)):

- Paragraphs, lists, quotes, tables and code blocks have 0.7 em margins; the first and last child have none. Headings are 650 weight, 1.35 em down to 1 em.
- Inline `code` is mono on a faint tint. Links use the accent.
- `.code-block`: `--code-bg`, 9 px radius; `pre` scrolls sideways.
- `.code-lang`: an 11 px mono label at top left; when present, `pre` gets 28 px top padding.
- `.code-copy`: top right, hidden until the block is hovered or the button has keyboard focus. On touch screens it is always shown and 32 px high.
- Tables are `display: block` and scroll sideways on narrow screens instead of squeezing words.
- Quotes have a left rule; `img` is at most the column's width; `.md` breaks long words anywhere.

## Layout regions (`web/src/App.svelte`)

The grid in `App.svelte` uses `--sidebar-width` for the chat list, a flexible main column, and the resizable team panel on a wide screen. `--toolbar-height` sets a 64 px toolbar and drops to 56 px on a phone. A conversation shares `--chat-width` (760 px) and `--chat-gutter` between its scrolling transcript and bottom dock. The new-chat composer and examples are in a centred 672 px workspace that scrolls when room is tight. The dock accounts for the bottom safe-area inset.

On narrow screens `aside.left`, and below 1280 px `aside.right`, become full-height drawers with a shadow and a shaded backdrop. Details per width are on [Layout per width](Source-Web-Front-End.md#layout-per-width).

## `web/public/favicon.svg`

A 32×32 square with rounded corners, three paper-coloured bars and a clay underline. The browser tab and new-chat welcome use the same mark. Vite copies `public/` into the build unchanged.

## `vite.config.ts`

From the page's side: `root: 'web'` makes `web/index.html` the entry, and `vite build` writes to `dist/web` (target ES2022). The dev server (`npm run dev:web`) listens on `MASTHEAD_DEV_WEB_PORT` (default 7718, `strictPort`) and proxies `/ws`, `/api` and `/blob` to the Masthead server on `127.0.0.1:MASTHEAD_PORT` (default 7717). Set both to run beside an installed Masthead. A port outside 1024–65535 stops with a clear error. `vite.config.ts` is at the repository root and loads `../svelte.config.js` relative to `web/`. Full detail: [Build configuration](Source-Build-Config.md#viteconfigts).

## `svelte.config.js`

One line: `preprocess: vitePreprocess()`, which lets `<script lang="ts">` hold TypeScript. The page tests load the same file ([Page tests](Source-Web-Tests.md#vitestconfigts-and-setupts)). See [Build configuration](Source-Build-Config.md#svelteconfigjs).

## `tsconfig.web.json`

Type-checks only (`noEmit`); Vite builds. ES2022 target, `Bundler` resolution, DOM libraries, `strict`, and the `svelte` and `vite/client` types. It includes `web/src/**/*.ts`, `web/src/**/*.svelte` and `shared/**/*.ts`, because the page imports the shared protocol and tool-line code. `npm run check` runs `svelte-check` with it. See [Build configuration](Source-Build-Config.md#tsconfigwebjson).

## Related pages

[Web front end](Source-Web-Front-End.md) · [Web components](Source-Web-Components.md) · [Build configuration](Source-Build-Config.md) · [Team profiles and settings](Team-Profiles-and-Settings.md)
