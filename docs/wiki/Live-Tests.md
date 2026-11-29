# Live tests

**Role:** how to run the tests that drive the real agent CLIs on this machine, per backend, and what they cost. None of them is part of `npm test` or CI: each needs the CLI installed and signed in, and each spends real usage on the person's account. For everything that runs without an account, see [Tests](Source-Tests.md).

| Backend | Command | What it runs | Cost |
|---|---|---|---|
| Claude Code | `npm run test:live` | `test/live.e2e.ts`: eight scenarios through a real `App` | Real Claude usage; every tier on `claude-haiku-5-5` |
| Codex | `node --import tsx --test test/codex.live.ts` | The backend conformance suite on the real Codex CLI | Real, small Codex usage; `gpt-6-luna` at low effort |
| Claude Code | `node --import tsx test/compact.live.ts` | `Agent.compact()` on a finished agent, through a minimal host | Two short Haiku turns plus one compaction |
| Claude Code | `node --import tsx test/tidy.live.ts` | Tidying in 0.3.0: a lead in one long turn compacted by its own program; a repeatedly woken helper compacting before its next piece of work | One long Haiku turn reading five files, four short helper turns, two compactions |
| Claude Code | `node --import tsx test/settings.live.ts` | A permission mode change reaching a running session, and the scratch folder as `$TMPDIR`, through a minimal host | Four short Haiku turns |
| Claude Code | `node --import tsx test/restart.live.ts [1] [2] [3]` | Restart handling: a clean stop with a helper mid-command, an unanswered person message, a hard kill | A few short Haiku turns per case |
| Claude Code and systemd (Linux) | `node --import tsx test/scopes.live.ts [A] [B] [C]` | Agents' programs in their own systemd scopes: a test server as its own transient user unit; stops, restarts, keeping, and an out-of-memory kill under a limit | A few short Haiku turns per scenario |
| Codex | `node --import tsx test/codex-team.live.ts` | One conversation on the generated Codex team through a real `App` | Real, small Codex usage; every tier `gpt-6-luna` at low effort |
| Codex (and Claude Code) | `node --import tsx test/codex-app.live.ts` | A permission prompt, an image, stop all, a mixed Claude + Codex team, and the sandbox put back after a bypass turn, through a real `App` | Real, small Codex usage (`gpt-6-luna`, low effort) and a little Claude usage (`claude-haiku-5-5`, low effort) |
| Claude Code | `node --import tsx test/waiting.live.ts claude` | `test/waiting.live.ts`: the wait tool (`wait_for_news`) and parking, four rounds (the fourth moves a shell call to the background) | Real, small Haiku usage; every tier `claude-haiku-5-5` |
| Codex | `node --import tsx test/waiting.live.ts codex` | The same, rounds 1 to 3 (round 4 is Claude Code only) | Real, small Codex usage; every tier `gpt-6-luna` (`MASTHEAD_CODEX_MODEL`) |
| Codex | `node --import tsx test/codex-compact.live.ts` | `Agent.compact()` on a finished Codex agent (its thread reopened only for this), through a minimal host | One short turn plus one compaction (`gpt-6-luna`, low effort) |
| Codex | `node --import tsx test/codex-restart.live.ts` | The shared app-server killed (by its pid) while a helper works: restart, carry-on, notices, an idle second chat, through a real `App`; then killed again while a lead works with two steered messages (one kept, one lost) | A few short turns (`gpt-6-luna`, low effort); about two minutes |
| Claude Code and Codex | `node --import tsx test/mixed-team.live.ts` | A mixed team both ways (Claude Code lead with a Codex helper, Codex lead with a Claude Code helper), through a real `App` (0.3.0) | Real, small usage of both: `claude-haiku-5-5` and `MASTHEAD_CODEX_MODEL` (default `gpt-6-luna`), automatic effort off |
| Fake | (none needed) | The fake backend runs in `npm test` and in CI's browser test | Nothing: no account, no CLI. See [server/backends/fake/](Source-Backend-Fake.md) |

Each live run's work folder is removed when everything passed and kept, with its path printed, when something failed (`finishWorkFolder()` in `test/workdir.ts`, see [Source-Tests](Source-Tests.md#work-folders-of-live-and-browser-runs-testworkdirts)).

`AGENTS.md` asks for `npm run test:live` for any change that touches agents, messaging, limits or effort. Never point a live run at the installed app's data: each creates its own temp folder (and, except `compact.live.ts`, its own `App`), with no HTTP server and no port. Two run a real server instead, still on their own folders and never on port 7717: `restart.live.ts` case 3 (port 7801) and `scopes.live.ts` (port 7821, as a transient systemd user unit).

## Claude Code: `test/live.e2e.ts`

`npm run test:live` runs `node --disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED --import tsx test/live.e2e.ts` (`package.json`). Needs Claude Code found by `findClaude()` and signed in.

**Set-up** (top of the file):

- A fresh folder `masthead-live-…` under the system temp directory (`mkdtempSync`), used as `defaultCwd`, for conversations and for the settings file. It is left behind; the path is printed at the end.
- `defaultSettings()`, then `setTier()` sets **every tier's model to `claude-haiku-5-5`** through the team profiles (the source of truth since 0.2.0) and the old `tiers` view; the second tier (`opus`) may run 2 at once, the third (`sonnet`) 1. `permissionMode` is `default`, and the stand-in client allows every approval request.
- A stand-in `Client` copies each message (as the network would), records agents and items, and logs with timestamps. Each `until()` wait gives up after 4 minutes by default.

**Scenarios** (the `--- n.` log lines), 26 checks in all (25 in the eight scenarios plus the final usage check), each printed as PASS or FAIL:

1. **Chain:** lead → second tier → third tier; reports travel back up (three tiers used, sub-agents `done`, PINEAPPLE-OK reached the person, names `alpha`, `bravo`, `charlie` in order).
2. **Messaging a finished agent resumes it; an effort request goes to its parent** (bravo resumed and finished again, its effort was raised to medium by its parent, the lead reported back).
3. **Limits:** with one slot, two agents run one after the other; stopping the first from the app works.
4. **Background command:** an agent with a background command still running is `waiting`, not finished, and reports once, after the command ends.
5. **`wait: true`:** a question keeps the asker alive until it is answered; the question is not taken as a report.
6. **Settings change, then a resume whose session file is gone** (the file is deleted on purpose): one fresh session, the message answered.
7. **Automatic effort switched back** restarts the process on the same session, with no second fresh start.
8. **`/compact`** ([Compact team](Compact-Team.md)): the lead chooses which finished helpers to keep with `compact_team`; the rest are archived and every kept agent compacts, the lead last, right after the turn that called `compact_team`. Checks: helpers archived, the lead never archived, the summary notice says the lead's memory was compacted ("compacted the memory of 1 that stays", no "Not compacted: alpha"), then a further turn: `send_message` to an archived helper is refused and `read_archive` lists it. Passed on 2026-11-27 (26 checks, about 90 s).
10. **The lead asks with `ask_person`** (0.3.0; the file numbers it 10 and has no step 9): the lead is asked to use the tool for "Which fruit?" with Apple and Banana, then end its turn and reply `FRUIT=` with the answer. The stand-in client does not answer `ask_person` cards itself (it allows every other request). Checks: the card has the question and both options; the lead is idle, not working, while the card is open; after the answer is sent with `{t:'permission'}`, the person's stored message carries the choice in `answers`, the lead replies with it, and Claude Code's own `AskUserQuestion` was never used. Only a card asked during this step counts: a lead that lost its context in step 6 has been seen asking a question card of its own there. Not run for this page.
11. **Session approval.** Allow one exact shell command for the agent’s session. The test repeats it and checks that a different command still asks.
12. **Deny with a note.** Decline a command with a suggested alternative and check that the agent receives it and the chat records the decision.
13. **The message box's menus** (0.3.0): a project skill `greet` is written into the work folder before the first step (Claude Code loads skills when a session starts), and `notes/secret.txt` before this step. Checks: the `commands` reply lists `/greet`, `/init`, `/context`, `/usage` and `/code-review` and none of `/model`, `/effort`, `/clear`, `/loop`, `/schedule`, `/doctor`, `/compact`, `/batch`; the `files` reply for `secret` is exactly `notes/secret.txt`; `/model …` is refused with its one line and never reaches the lead; `/greet` runs the skill (`SKILL-RAN-5150`); `/tmp looks full. Reply with exactly the word TMP-OK.` reaches the lead as text and is answered; and `What is the secret word in @notes/secret.txt?` is answered with the file's word with no Read, Bash, Grep or Glob call in that turn (Claude Code expanded the mention). Run on 2026-11-29 with Claude Code 2.1.332: all 38 checks of the file passed.

Finally it checks that usage (context and output) was recorded for every agent that ran a turn, logs each agent's usage and cost, and prints `finished all passed` (or `WITH FAILURES`) with the work folder. Exit code 1 on any failure or time-out.

**Cost and time:** real Claude usage at Haiku prices for every agent in all ten scenarios. Not run for this page, so no current timing is given.

## Codex: `test/codex.live.ts`

`node --import tsx --test test/codex.live.ts`. Runs `runConformance('codex (live)', …, { live: true, model, timeoutMs: 240_000 })` from `test/backend-conformance.ts` against a real `CodexBackend`: the same cases as the fake and the scripted Codex server in `npm test` (see [Backend interface](Backend-Interface.md)). In a live run the permission-request case is skipped.

**Cost:** the file header says "real (small) Codex usage": the cheapest model, `MASTHEAD_CODEX_MODEL` (default `gpt-6-luna`), at low effort, a temp folder per session. Threads must be saved for the resume case, so every thread it creates is recorded (from `sessionStarted`) and deleted afterwards with `codex delete --force <id>` (`MASTHEAD_CODEX` names another `codex` binary). It prints how many threads it deleted.

## Codex: `test/codex-team.live.ts`

`node --import tsx test/codex-team.live.ts` (a plain script, not `--test`). A conversation on the **generated Codex team**, through the real `App`, `BackendRegistry` and signed-in Codex CLI:

1. `registry.detectAll()`; checks that Codex is usable and that a Codex team was generated from its model list (at least two tiers).
2. `App` in a temp folder `masthead-codex-team-…`; `backendsDetected()` adds the team; a settings update sets **every tier of the `codex` profile to `MASTHEAD_CODEX_MODEL` (default `gpt-6-luna`) at low effort**, with automatic effort off.
3. Sends a new conversation with `profile: 'codex'` asking the lead to spawn "leaf" (reply PINEAPPLE) and pass its report on; waits up to 240 s.
4. Checks: the leaf ran on the second Codex tier (`codex:1`) and finished; its report reached the lead; the lead passed it on.
5. (0.3.0) In the same conversation the lead is asked to use `ask_person` (a dynamic tool on Codex) for "Which fruit?" with Apple and Banana and end its turn; waits up to 180 s for the card and an idle lead. Checks: the card has the question and two options; the lead is idle and nothing is working while it is open; after the answer, the lead's reply has `FRUIT=` and the choice (another 180 s at most). Not run for this page.

Afterwards it shuts the app down, disposes the registry and deletes every thread it created with `codex delete --force`. Exit 1 on failure.

## Codex: `test/codex-app.live.ts`

`node --import tsx test/codex-app.live.ts` (a plain script, not `--test`). Codex through the real `App` and `BackendRegistry`, for what the conformance run cannot show. Set-up: a temp folder `masthead-codex-app-…`; `permissionMode: 'default'`; automatic effort off; every tier of the `codex` profile set to `MASTHEAD_CODEX_MODEL` (default `gpt-6-luna`) at low effort; and a custom profile `mixed` with a Claude Code lead (`claude-haiku-5-5`, low effort) over one Codex tier. Each wait gives up after 180 s by default (240 s for the mixed team, 30 s for stopping). Checks, printed as PASS or FAIL:

1. **Permission prompt:** a request to run `touch denied.txt` raises a permission request; it is denied and the file is not created. A read-only `ls` also raises one ("Always ask" sends Codex `approvalPolicy: 'untrusted'`, which Codex 0.172 still accepts on `thread/start` without a warning, though its `config.toml` no longer takes it); it is denied. A further request (`touch allowed.txt`) is allowed and the file appears.
2. **Image:** a 16×16 red PNG, made in the script, is sent with the message; the answer must say "red".
3. **Stop all** during a long turn (counting to 400): every agent leaves `queued`, `running` and `waiting` within 30 s.
4. **Mixed team** (skipped with a `SKIP` line when Claude Code is not found): the Claude lead starts a Codex helper `leaf`, which reports PINEAPPLE; checks that the helper on tier `mixed:1` finished and that the word reached the lead's reply.
5. **Sandbox after bypass:** a session in `default` runs a turn, switches to `bypassPermissions` and runs another; a plain `thread/resume` then shows the thread kept full access. A relaunch resuming it in `default` runs a turn, after which the thread reports `workspaceWrite` again. 10 checks in all.

Afterwards it shuts the app down, disposes the registry, deletes every Codex thread it created with `codex delete --force` (`MASTHEAD_CODEX` names another binary), and prints how many it deleted and the work folder. Exit 1 on failure. The Codex cases passed on 2026-11-29 with Codex 0.172.0. Claude Code reached its weekly limit before the mixed-team check completed.

## Codex: `test/codex-compact.live.ts`

`node --import tsx test/codex-compact.live.ts` (a plain script). The Codex counterpart of `compact.live.ts`: a non-lead agent on a minimal host runs one turn ("PLUM") on the real `CodexBackend`, is ended as done (no process), then `agent.compact()` reopens its thread quietly and compacts it. Checks: the compaction succeeded, compaction did not emit a `turnEnded` event, the status stayed done, the agent still remembers PLUM, and the notice "Earlier context was summarized to free up space." was added. Before 0.3.0 this failed at once with "The session is not open.", because the compaction was asked for before Codex had reopened the thread (seen in real use: every idle kept helper of a Codex chat failed to tidy). Threads are deleted afterwards.

## Codex: `test/codex-restart.live.ts`

`node --import tsx test/codex-restart.live.ts` (a plain script). Through a real `App` and registry in a temp folder (bypass mode, every Codex tier on `gpt-6-luna` at low effort): chat A's lead starts a helper that runs `sleep 25; echo LIME-DONE`; chat B has one short exchange (OLIVE) and stays idle. While the helper's command runs, the test finds **its own** app-server (a `/proc` entry whose command line is `/usr/bin/codex app-server` and whose parent is the test process; it refuses otherwise) and sends that one pid SIGTERM. Checks: a new app-server is started; the helper's transcript gets exactly one "Codex stopped unexpectedly" notice and its report (LIME-DONE) reaches the lead; A's main chat names the helper once (its lead was only waiting, so it is not itself told it was cut off) and B's lead gets no notice; no transcript holds any of the server's output; B still remembers OLIVE afterwards (its thread reopened on demand); Masthead's log has the end. Then chat C's lead runs `sleep 5`, then `sleep 30`; the person steers in "add KIWI" during the first command, and "add MELON" during the second while the test has paused its own app-server (SIGSTOP), then sends it SIGKILL (a crash), so the MELON request stays unread in the pipe (steered in the same tick as a plain SIGKILL, Codex still read and kept it). A tap on the app-server's JSON-RPC traffic shows what the reopen was told and sent. Checks: Codex's record of the cut-off turn (read in the `full` view) kept KIWI and not MELON; the carried-on turn's input does not hold KIWI again and holds MELON exactly once, after the "sent again" note; C gets one notice. Threads are deleted afterwards. The test only kills the app-server it started itself. Passed on 2026-11-29 with Codex 0.172.0.

## Claude Code and Codex: `test/mixed-team.live.ts`

`node --import tsx test/mixed-team.live.ts` (a plain script, not `--test`; 0.3.0). A mixed team both ways through the real `App`, `BackendRegistry` and the signed-in Claude Code and Codex. Set-up: a temp folder `masthead-mixed-team-…`; `permissionMode: 'default'`; automatic effort off; two two-level teams, `claude-lead` (Claude Code `claude-haiku-5-5`, then Codex) and `codex-lead` (Codex, then Claude Code Haiku), the Codex model from `MASTHEAD_CODEX_MODEL` (default `gpt-6-luna`). Both programs must be usable, else it fails at once.

Each round asks the lead to start one helper "leaf" that replies with a word (PINEAPPLE, then MANGO), then waits up to 240 s for the report and the lead's reply. Checks per round: the lead's `AgentInfo.backend` is its program, the helper's is the other one and it finished `done`, and the word reached the lead's reply. At the end: every `rate_limit` notice names its program (`backend`).

Afterwards it shuts the app down, disposes the registry, deletes every Codex thread it created with `codex delete --force` (`MASTHEAD_CODEX` names another binary), and prints how many it deleted. Exit 1 on failure. No result of a run is recorded here.

## Claude Code: `test/compact.live.ts`

`node --import tsx test/compact.live.ts`. `Agent.compact()` on the real Claude Code through a minimal host (no `App`): a Haiku agent remembers a word and finishes; `compact()` resumes its session quietly, Claude Code runs `/compact`, the process closes again. Checks: compaction ok, no turn counted, the status stayed done, the "summarized" notice appeared, the slot was given back, and the agent still knew the word afterwards. Temp folder; two short Haiku turns plus one compaction. Passed on 2026-11-27.

## Claude Code: `test/tidy.live.ts`

`node --import tsx test/tidy.live.ts`. Tidying on the real Claude Code through `Conversation` and a minimal host (no `App`, no port), every tier Haiku at low effort, permissions bypassed, `compactTokens` set to 25,000 (so the lead's program window is cut to the 100,000 minimum and Claude Code compacts it near 67,000). Six files of varied words (about 15k tokens each) are written to a fresh temp folder.

1. **A lead in one long turn:** the lead reads five files one after another in one turn. Checks: the "summarized" notice comes while that turn is still running (Claude Code's own compaction, set off by the window Masthead launched it with); the same turn goes on to its last word (FINISHED); one turn in all; the lead's `contextMax` reads 100,000.
2. **A helper woken again and again:** a helper reads `helper.txt` and finishes past the threshold (about 52k). Woken with new work, it shows `queued` (never `done`), compacts first (a `helper-memory` run naming it in `meta.compactHistory`), its memory is under the threshold afterwards, and it does the new work; its statuses run `queued running done`. Two more wakes ask which file its task named (`helper.txt`) and who started it (`alpha`); one report per piece of work (4).

Exit 1 on failure; the temp folder is kept then. 13 checks; passed on 2026-11-28 (about 80–100 s).

## Claude Code: `test/settings.live.ts`

`node --import tsx test/settings.live.ts`. One Haiku `Agent` on the real Claude Code through a minimal host (no `App`), started in permission mode `default` with a work folder and a scratch folder (both in a fresh temp folder) passed as the host's scratch folder. Checks: `$TMPDIR` in the agent's shell is the scratch folder; reading a file there asks nothing (it is in `SessionSpec.dirs`, Claude Code's `additionalDirectories`); a write in `default` mode asks; after `applySettings()` switches to `acceptEdits`, writes in the work folder and the scratch folder ask nothing and the files exist; and the session was opened once (the mode changed through `setPermissionMode()`, no relaunch). Exit 1 on failure; prints the temp folder. Four short Haiku turns. Not run for this page.

## Claude Code: `test/restart.live.ts`

`node --import tsx test/restart.live.ts [1] [2] [3]` (a plain script; no numbers runs all three). The 0.2.1 restart handling against the real Claude Code. Every tier is `claude-haiku-5-5` at low effort, permissions bypassed (the commands are timed waits in node), fresh temp folders with their own data and config, remote access off, never port 7717.

1. **Clean stop while a helper runs a long command:** a new `App` on the same folders gives the lead a turn of its own with a page notice naming the helper ("bravo (sleeper, started by alpha)"); nobody typed anything; the lead resumes or restarts the helper with `send_message` or `spawn_agent`, and the helper's word reaches it. A second restart sends nothing.
2. **An unanswered person message, then a clean stop:** the notice says it was sent to the lead again; it is answered once; no "cut off mid-turn" notice on top. A second restart sends nothing.
3. **Hard kill:** the server runs as a child on port 7801 with its systemd variables removed (so it cannot read or delete the real service's last-stop marker); its whole process group gets SIGKILL while the lead is mid-turn. The stored lead says `running`; on the next start the page notice says the lead was asked to carry on, the person typed once, the answer comes once, and a further restart sends nothing.

The work folder is removed when everything passed and kept otherwise (`finishWorkFolder()`). Exit 1 on failure. See [Restarting the app](Walkthrough-Restarting-the-App.md).

## Claude Code and Codex: `test/waiting.live.ts`

Run it with `node --import tsx test/waiting.live.ts claude` (Haiku for every tier) or `node --import tsx test/waiting.live.ts codex`. For Codex the model is `MASTHEAD_CODEX_MODEL` (default `gpt-6-luna`) and the binary is `MASTHEAD_CODEX`. It checks the wait tool (`wait_for_news`, 0.3.0) and parking on a real agent program. It is not part of `npm test`.

Run `ROUNDS=5 node --import tsx test/waiting.live.ts claude` and `ROUNDS=5 node --import tsx test/waiting.live.ts codex` separately for the 900-second duration check. Use a disposable signed-in CLI home and scratch `TMPDIR` for each run, especially on Codex, which can record trust for the working folder. The harness starts its own CLI and uses no HTTP server. It stops polling on Ctrl+C, SIGTERM, or a rejected provider quota.

**Set-up** (top of the file):

- A fresh folder `masthead-waiting-claude-…` or `masthead-waiting-codex-…` under the system temp directory, used as `defaultCwd`.
- `defaultSettings()`, with every tier of every profile set to the model. For Codex the tiers also get `backend: 'codex'`. `permissionMode` is `bypassPermissions` for Claude Code and `default` for Codex. `autoEffort` is on. The Opus level may run 1 at once and Sonnet 2. Every approval request is allowed.
- A stand-in host records each agent's items and logs them with timestamps. Each wait has its own time limit, from 20 seconds to 6 minutes.

**Rounds**, each printed as PASS or FAIL:

1. **A wait ends early on a report.** The lead starts a helper (`bravo`) and calls `wait_for_news` for 600 s. Checks: the wait's text is `A report from "bravo" arrived`; it ended within 240 s; the lead's reply in the same turn carries the helper's word.
2. **A wait ends early on a message, read in the same turn.** A helper (`bravo`) calls `wait_for_news` for 600 s and the lead sends it a message asking for one more word. The wait ends with `A message from "alpha" arrived`, `waitUntil` clears, and the helper includes the word in its original turn.
3. **Parking.** The Opus level allows one agent at a time. A parent (`bravo`) starts a leaf helper and ends its turn until the leaf reports; a second Opus helper (`charlie`) is queued for the one place. Checks: the waiting parent parked; the queued helper ran while the parent was waiting; never more than one Opus agent working; the parent got its place back and reported the leaf's word; no place is held, parked or queued at the end.
4. **Claude Code only: the person writes during a shell call.** A 45-second foreground Python command runs. The person writes 12 seconds into the command. The test checks for the notice, the answer to the person, and the command's eventual output.
5. **Opt-in duration check.** The lead calls `wait_for_news` for 900 seconds. The test checks that the wait reaches its deadline, clears `waitUntil`, and delivers the exact tool result to the model in a completed turn. The test allows up to 60 seconds for startup, 930 seconds for the tool result, and 60 seconds for turn completion.

Claude Code passed rounds 1–4 on 2026-11-28 after the tool rename. Codex passed rounds 1–3 with GPT-6 Luna on 2026-11-28 and again after the baseline merge. In a fresh Codex duration run, the wait began at 10.8 seconds and returned at 910.8 seconds. The agent repeated the result and finished the turn. A separate Claude duration run was blocked before it reached the tool by the provider’s weekly usage limit. See the [plan's measured results](../plans/0.3.0/waiting-and-limits.md#6-measured-2026-11-28-this-machine) for the original 900-second backend probes.

The work folder is removed when everything passed. Otherwise it is kept and its path printed (`finishWorkFolder()` in `test/workdir.ts`). Codex threads the run created are deleted with `codex delete --force`.

## Claude Code and systemd: `test/scopes.live.ts`

`node --import tsx test/scopes.live.ts [A] [B] [C]` (a plain script with its own `check()` lines; no letters runs all three, letters run in the order given). New in 0.3.0: agents' processes in their own systemd scopes ([scopes.ts](Source-Service.md#scopests)) against the real systemd user manager and the real Claude Code. Every tier is `claude-haiku-5-5` at low effort, permissions bypassed.

- **Skips** (prints `SKIP scopes.live: <why>`, exit 0) when not on Linux, without a systemd user manager (`systemctl --user show-environment` fails), without cgroup v2, when `systemd-run --user --scope --quiet --collect -- true` fails, when Claude Code is not found, or when `$XDG_RUNTIME_DIR/masthead-last-stop` exists (the test server would read and remove the installed service's marker at start).
- **The server under test** runs from the checkout as its own transient user unit, `mhtest-scopes-<pid>.service` (`systemd-run --user --unit=… --collect --quiet -p Restart=no … node --import tsx server/main.ts serve --port 7821`), so scopes apply to it and bind to that unit, never to `masthead.service`. Port **7821** (it aborts if something already answers there). Each scenario has its own `data/`, `config/` (a `settings.json` with every tier on Haiku, `keepAwake` off) and `work/` under one temp folder; the unit gets `MASTHEAD_DATA_DIR`, `MASTHEAD_CONFIG_DIR`, `MASTHEAD_CLAUDE` and `MASTHEAD_TAILSCALE=off`. Agents run small scripts written to `work/`: `daemon.sh N` (`setsid -f sleep N`, so it leaves the agent's process group), `wait.sh N` and `hog.js` (allocates up to 3 GB). Each `sleep` gets a length no other process is likely to use (a random even number from 40,000 to 77,998 seconds plus an odd offset), so the test finds its own `sleep` processes by their command line.
- **A, default:** the scopes are used; the lead's detached `sleep` is in an agent scope of this instance, not the service's cgroup, with the agent program; the scope has `BindsTo=` the test unit and `OOMPolicy=stop`; a helper has its own scope with its detached child and foreground command; Stop on the helper ends both and its scope; Stop all ends the lead's detached child while its program keeps running in its scope; restarting the unit stops a new detached child and every scope from before; in a second chat, deleting the chat ends its child and its scope; after the unit stops no scope of the instance is left.
- **B, `keepAgentProcesses` on:** the lead's scope has no `BindsTo=`; after a restart its detached child runs on with the same pid in its old scope, the old agent program is gone, and the log says `1 agent scope(s) from before this start kept`; the lead resumes and answers while the child runs; Stop all ends the child and the scope.
- **C, `agentMemoryLimitMb` 1024:** the lead's scope has `MemoryMax` 1 GiB and `MemorySwapMax` 0; a helper running `hog.js` fails with `ran out of memory: its programs passed the limit of 1 GB per agent`; Masthead still answers `/api/health`; the lead's scope and detached child are still there; the main chat shows `<helper>: Stopped because it ran out of memory…`; the lead's failed report names it; no scope is left `failed`.
- **Cleanup**, also on failure: the unit and the scopes of the three data folders are stopped and reset, leftover `sleep`s killed, and the last check is that only the installed `masthead.service` matches `masthead*`/`mhtest*`. The work folder is removed when everything passed (`finishWorkFolder()`).

All three scenarios passed on 2026-11-28 on Linux with systemd 262 and cgroup v2 (reported by the branch's author; not re-run for this page).

## When adding scenarios

Check the settings the run actually uses. Live runs made before the profile fix during 0.2.0 development changed only the old `tiers` view, so agents ran on the profile defaults (Fable, Opus, Sonnet) instead of Haiku. `setTier()` in `live.e2e.ts` now changes the profiles too; set any new tier, limit or model through it (or through the profiles), not through `settings.tiers` alone.

## Related pages

[Tests](Source-Tests.md) · [Backend interface](Backend-Interface.md) · [server/backends/claude/](Source-Backend-Claude.md) · [server/backends/codex/](Source-Backend-Codex.md) · [server/backends/fake/](Source-Backend-Fake.md)


## Claude Code `test/costs.live.ts`

Run `node --import tsx test/costs.live.ts` with Claude Code signed in and able to run Haiku.
This uses one short Haiku turn and two resumes, verifying that three CLI processes retain one Claude
Code session id and that Masthead's agent total agrees with the SDK result after each turn.
