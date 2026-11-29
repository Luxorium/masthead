# 0.3.0: mixed teams

Status: built, 2026-11-28, by hotel, on branch `work/mixed-teams` (design accepted by the lead with the
additions in §7). A **mixed team** is one team profile
whose levels run on different agent programs: for example a Claude Code main assistant with Codex
helpers, or a Codex main assistant with Claude Code helpers. Deferred from 0.2.1
([0.2.1 plan](../0.2.1/README.md#deferred)).

## 1. What stops it today

The data model already allows it: since settings format 2 every tier carries its own `backend`
(`TierSpec.backend`, `shared/protocol.ts`), `sanitizeSettings()` keeps a different backend per tier, and
`test/codex-app.live.ts` ran a Claude lead with a Codex helper once by writing the profile by hand. What
stops a person, and what goes wrong when a team mixes programs:

| Where | What assumes one program per team |
|---|---|
| `web/src/lib/settings/logic.ts:35-36` | `problems()` refuses to save: "Every level of a team uses the same agent program for now." |
| `web/src/lib/settings/TeamEditor.svelte:37-45, 84-92` | Only the main assistant's level has a program picker, and `setProgram()` moves every level to it. |
| `web/src/lib/settings/logic.ts:18-21` | `usable()`: a team counts as unusable when *any* level's program is not ready, so a Claude team with one Codex helper level could not even start while Codex is signed out. |
| `web/src/lib/settings/ProfilesSection.svelte:121` | The "not ready" line names only the main assistant's program; the mini list does not say which program a level uses. |
| `server/app/app.ts:164-167` | `App.backend(tier)` looks the program up **by tier id in the live settings**, falling back to `claude-code`. A helper started on Codex whose level is later moved to Claude Code is relaunched on Claude Code with a Codex model and a Codex thread id; an agent of a deleted Codex team (its tier is in no profile) runs on Claude Code. One-program teams hit this only when the whole team was switched; per-level programs make it an everyday case. |
| `server/runtime/agent.ts:401-403, 922` | The lead follows its tier's model at every launch and on a settings change, whatever program the tier now names, so a main assistant whose program changed would resume a session of one program on the other. |
| `server/core/tools.ts:43` | The effort levels of `spawn_agent` (and `set_agent_effort`) come from the **caller's** backend, not from the program of the agent being started or set. |
| `server/core/conversation.ts:1363-1389` | `spawn()` starts a helper whose program is not ready; it fails later with "No agent backend is available: the program this tier runs on was not found on this machine." (`agent.ts:397`), which names neither the program nor what to do. |
| `server/app/app.ts:236-239`, `web/src/lib/UsageMeter.svelte` | Usage notices are keyed by window `type` only and do not say which program sent them; the meter shows Claude's names and Codex windows as raw ids (`codex:300m`) in one undivided list. |
| `web/src/lib/text.ts:211-219` | "When to ask you" offers "As set in Claude Code" for `inherit`, which is wrong for Codex levels. |
| `web/src/lib/team/TierControls.svelte:63` | The team panel's thinking-time picker offers all four levels whatever the level's model supports. |

Checked and already per agent (no change): the scratch folder (`TMPDIR` only when the agent's backend has
`caps.sessionEnv`; the prompt says "folder" without "$TMPDIR" otherwise; `dirs` for both), the prompt's
effort, background and mid-turn lines (`systemAppend()` gets the agent's own caps), `canAskPerson`, lean
mode, pictures (`caps.images`, all yes), the permission-mode mapping (each adapter maps the one setting),
the usage-limit pause (per agent, `Agent.limits`), slot limits (per tier id), and the team tool names
(Claude Code shows `mcp__masthead__x`, Codex `x`; the runtime maps both).

## 2. Design

### 2.1 An agent's program is fixed when it is created

`AgentInfo` gains `backend?: string`, set when the agent is created (`Conversation.create()` for the lead,
`spawn()` for a helper) from its tier, exactly as `model` is today. The runtime opens, resumes and compacts
the agent on that program (`Conversation.backend(agent)` passes it to `host.backend(tier, backendId)`).

- A **helper** keeps its program and model when its level is changed later, as it already keeps its model.
- The **main assistant** follows its level's model while the level stays on its program. If the person
  moves the main assistant's level to another program, chats already started keep their main assistant on
  its program and model (its memory is a session of that program); new chats use the new program. The
  editor says so under the picker.
- Older data has no `backend`: when a conversation loads, each agent gets what 0.2.x would have run it on:
  its tier's backend in the settings, else in the conversation's team copy (`meta.team`), else
  `claude-code`. This also fixes chats of a deleted Codex team, which today fall back to Claude Code.

### 2.2 Each level is judged by its own program

- **Effort levels**: `spawn_agent`'s `effort` input lists the child level's program's levels;
  `set_agent_effort` lists the levels any program below the caller has, and refuses a level the target's
  program lacks ("Error: "charlie" runs on Codex, which has no xhigh level."). `set_effort` keeps the
  agent's own program's levels. (Today all three backends advertise all four levels, so nobody sees a
  difference yet; the rule is right for a program that has fewer.)
- **A program that is missing or signed out**: `spawn()` refuses at once, like a level switched off:
  'Error: Codex is not ready on this computer (<its reason>), so <label> agents cannot start. Do this work
  yourself.' A finished helper on such a program cannot be woken (same wording through `message()`), and
  a launch that finds its program gone fails with "<Program> is not ready on this computer: <reason>"
  instead of today's neutral text. The rest of the team works. The main assistant's program must be ready
  to start a chat, as today.
- **Prompts**: no new lines. The spawn tool and prompt already name the level below by its label (its
  model, e.g. "Start a Sonnet 5.5 agent" for a Codex lead); each agent's own lines follow its own program.
- **Usage**: `RateLimitNotice` gains `backend?: string`, set by the runtime from the agent's program. The
  app keys notices by program and window, and the meter groups them under each program's name when more
  than one program has reported (one program: exactly as today). Codex windows get plain names ("5 hours",
  "This week") instead of raw ids.
- **"When to ask you"**: the `inherit` choice names the programs the saved teams use: "As set in Claude
  Code" (today, for Claude-only teams), "As set in Codex", or "As set in each program" when both are used.

### 2.3 The page

The simple case stays as it is: one **Runs on** picker on the main assistant's level that moves the whole
team. New:

- A checkbox under it, **Choose a program for each level**, shown when more than one program is ready on
  this computer or the team already mixes programs. Ticked, every level gets its own **Runs on** picker
  (the main assistant's then changes only its own level). It starts ticked for a team that already mixes.
  Unticking moves every level to the main assistant's program (each to that program's model at its place,
  as today); Cancel still undoes it.
- A new level takes the program of the level above it (today's rule).
- A level whose program is not ready shows a note on that level: "Codex is not ready on this computer, so
  helpers on this level cannot start. The rest of the team works." The team list says the same in one
  line, and adds the program after each level's name when the team mixes programs ("Level 2 helper:
  gpt-6-luna (Codex)").
- A team can start when its **main assistant's** program is ready (`usable()`); the team pickers (default
  team, the "Uses …" chip) follow. Saving still refuses a team whose main assistant's program is not ready
  (today's rule); a helper level on a program that is not ready can be saved.
- The team panel's levels (Advanced) say "Runs on Codex" on each level of a mixed team, and offer only the
  thinking times the level's model has.
- **Plain words** in the editor (reported jargon): "Agent program" → "Runs on"; "Thinking time up to" →
  "Longest thinking time" (or "Thinking time" with automatic thinking off); "Helpers at a time" → "How many
  can work at once"; "Name shown" → "Name"; "Keep light" → "Leave out connected services", with the hint
  rewritten; "The main assistant is always one." → "There is always one main assistant."

No new setting: whether a team mixes programs is the team itself. Nothing changes for an existing team or
for a person with one program.

## 3. Format changes

| Format | Change | Version | Migration and test |
|---|---|---|---|
| `conversation.json` (storage `FORMAT` 2) | `agents[].info.backend?: string` | stays 2 | Optional; 0.2.x ignores it and runs as before, so a downgrade still opens the chats (a bump to 3 would make 0.2.x refuse every chat). Filled on load (§2.1). Test: a format-2 file written by 0.2.1, with a Claude chat, a Codex chat and a chat of a deleted Codex team, loads with `claude-code`, `codex`, `codex`. |
| `usage.json` (`{version: 1, notices}`) | `notices[].backend?: string` | stays 1 | Optional; 0.2.x ignores it. A notice without it is given one from its window id (`<limit>:<span>` is Codex's shape, else Claude Code). Test: a 0.2.1 file with both kinds loads with the right programs and keys. |
| Page protocol (version 2) | `AgentInfo.backend?`, `RateLimitNotice.backend?` | stays 2 | Additive and optional; version 1 and 2 pages ignore them. Test: protocol tests check a v1 page still gets its `state` and `agent` messages unchanged apart from the new optional field. |
| `settings.json` (format 2) | none | stays 2 | Per-tier `backend` already exists. Test: a 0.2.1 settings file with a hand-made mixed team loads unchanged. |

## 4. Tests

- **Fake backends with ids**: `FakeBackend` takes `id`, `label` and caps, so a test runs a "claude-code"
  fake and a "codex" fake with Codex's caps (`sessionEnv: false`, `liveEffort: false`, `background:
  false`). The registry takes extra backends for tests; with the scripted fake selected, a second fake
  program can be switched on by `MASTHEAD_FAKE_SECOND=1` (or `=missing`, shown as not signed in) for the
  browser test. Neither is reachable without `MASTHEAD_ALLOW_FAKE=1`.
- **Unit (server)**: a Claude lead starts a Codex helper and the reverse, each on its own fake: sessions
  open on the right backend, scratch folder as env only for the Claude one, prompt wording per program,
  report delivered; spawn effort enum from the child's program; `set_agent_effort` refusal; spawn refused
  with the program's reason when it is not ready, the lead still answers; a helper keeps its program when
  its level moves; the main assistant keeps its program when its level moves; loading 0.2.1 data; usage
  notice keys and `loadUsage` of a 0.2.1 file.
- **Page**: `logic.ts` (usable by the main assistant, no one-program problem, level notes, program per level
  and follow-all), the editor component (checkbox shown only when useful, per-level pickers, untick moves
  all, plain labels), the meter grouping, the `inherit` wording.
- **Browser** (`scripts/ci-e2e.mjs`): make a mixed team with the second fake program on level 2, start a
  chat, spawn a helper, see it run on the second program; with the second program missing, the level note
  shows and the main assistant still answers.
- **Live**: `test/mixed-team.live.ts` (run: `node --import tsx test/mixed-team.live.ts`), both ways (Claude Code Haiku lead with a Codex helper on the
  cheapest Codex model, and a Codex lead with a Claude Code Haiku helper), each through the real App; every
  Codex thread it makes is deleted afterwards. `npm run test:live` as required.

## 5. Change list

- `shared/protocol.ts`: `AgentInfo.backend?`, `RateLimitNotice.backend?`.
- `server/core/conversation.ts`: set `info.backend`; fill it on load; `backend()`/`caps()` per agent;
  `capsOf(tier)`; spawn and wake refusals; `setAgentEffort()` check.
- `server/core/tools.ts`: effort enums from the child's / descendants' programs.
- `server/runtime/agent.ts`: lead follows the model only on its own program; clearer "not ready" failure;
  `backend` on rate-limit notices.
- `server/app/app.ts`: `backend(tier, id?)`, `backendProblem(id)`, usage keyed by program; `loadUsage()`.
- `server/backends/fake/index.ts`, `server/backends/registry.ts`: fake ids, extra backends for tests,
  `MASTHEAD_FAKE_SECOND`.
- `web/src/lib/settings/logic.ts`, `TeamEditor.svelte`, `ProfilesSection.svelte`, `text.ts`,
  `UsageMeter.svelte`, `team/TierControls.svelte`, `SettingsView`/menu ask wording.
- Tests as in §4; docs: `docs/guide/teams-and-agent-programs.md` and the wiki pages for team profiles,
  team rules, thinking effort, permissions, backend interface, storage, the source pages touched.

## 6. Going back to 0.2.x

Nothing is rewritten in a way 0.2.x cannot read (§3). What a downgrade does:

- **Chats** open as before. 0.2.x ignores `AgentInfo.backend` and looks each agent's program up by its
  level at every start, as it always did. A mixed team's chat therefore still runs level by level on the
  programs its levels name.
- An agent whose **level was moved to another program after it started** is resumed by 0.2.x on the
  level's new program with its old session: the resume fails and it starts afresh. A lead gets the level's
  model from 0.2.x at every launch, so it then works there; a helper keeps its own model, which that
  program does not have, so it fails.
- Chats of a **deleted Codex team** run on Claude Code again (the 0.2.x behaviour this branch fixes).
- 0.2.x's **team editor** will not save a mixed team ("Every level of a team uses the same agent program
  for now") until every level uses one program, and lists the team as unusable while any of its levels'
  programs is not ready.
- 0.2.x drops `leanNoticeDone` when it next saves the settings, so after coming back to 0.3.0 the
  connected-services notice can show once more (only if a second level still leaves services out).
- `usage.json`: 0.2.x ignores `backend` on each notice.

**Coming back to 0.3.0** (found in review). 0.2.x copies each agent's `info` whole, so it keeps
`backend` as 0.3.0 saved it, while it may have run the agent elsewhere:

- A **lead** whose level 0.2.x moved to another program got the level's model and ran there; its stored
  `backend` would launch the old program with the new program's model on every message.
  `storedProgram()` (`restore()`) moves a lead to its level's program when its model is the level's and its
  stored program is not; in 0.3.0 itself a lead whose level moved keeps its old program's model, so this
  never matches. The level is the settings', else the one in the chat's copy of its team (0.2.x kept the
  copy up to date, so a team switched there and then deleted is covered). Its `sessionId` is kept: a session 0.2.x started there resumes; one from the old program is
  not found, and the lead starts fresh once (the runtime's existing retry, both programs report a missing
  session). Model lists are not used: they are read after start-up, and 0.2.x's rule (a lead always gets
  its level's model) is what marks the case.
- A **helper** keeps its model in 0.2.x, so its stored program still fits its model and it runs there
  again. A session 0.2.x replaced with one on the other program is not found, and it starts fresh once.

## 7. Decisions after review (lead, 2026-11-28)

1. No version bumps (§3), with tests that load real 0.2.1 files: `test/fixtures/v0.2.1/` was written by
   0.2.1's own code (commit 7acb504) on its fake backend: four chats (Claude, Codex, a deleted Codex team,
   a hand-made mixed team), `settings.json` and `usage.json`; `test/mixed-team.test.ts` loads them and
   sends a 0.2.1 page's hello and settings patch.
2. The main assistant keeps its program in chats already started; the editor says so in one line when
   the main assistant's program is changed.
3. `masthead doctor` reports each program a saved team uses: found or not, version, and signed in as far
   as its CLI says (Codex detected as the server does at start). A program no team uses is a note; used
   only by helper levels, a warning; a team's main assistant's program not usable, a failure.
4. The team panel, its preview and `list_agents` name each agent's program in a mixed team only.
5. The renamed words are used everywhere the person sees them; the guide keeps the old ones once.
6. A one-time notice outside the settings for saved teams whose second level still leaves out connected
   services (the default before 0.2.1): "Let them use connected services" or "Keep as it is", remembered in
   `leanNoticeDone`. Nothing changes without a click.
7. Not done here: recovery from a Codex app-server that died (another builder). The hook is
   `CodexBackend.ensureServer()`'s exit handling in `server/backends/codex/index.ts`, which calls `lost()`
   on every open session; a restart-and-resume would start there.

## 8. Open questions

1. Should Masthead offer a ready-made mixed team when both programs are ready? Not done: it would change
   what people see by default.
2. A new level added in the editor still leaves out connected services by default (`addLevel()`, every
   level after the first), unlike the built-in teams since 0.2.1, where only the third level on does. A
   one-line change, left as it is because it changes a default.
3. A running session keeps the team tools it was launched with: when a level's program changes, the
   `effort` choices of the level above follow at its next launch (the conversation still refuses a level
   the target's program lacks).
