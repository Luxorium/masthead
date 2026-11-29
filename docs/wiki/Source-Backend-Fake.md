# server/backends/fake/

**Role:** a scripted backend with no CLI behind it. It is for unit tests, the backend conformance suite (`test/backend-conformance.ts`, run on it by `test/fake-backend.test.ts`), the browser test (`test/ui.e2e.mjs`) and CI on machines without any account (`scripts/ci-e2e.mjs`). It is deterministic: what it does follows only from the text of the messages it gets.

| File | Contents |
|---|---|
| `script.ts` | `plan(text, info?)`: the steps a message leads to (`info.hasImage` adds the image reply); the `Step` type |
| `index.ts` | `fakeBackendSelected`, `FAKE_CAPS`, `FAKE_MODELS`, `FAKE_COMMANDS`, `FakeOptions`, `secondFake`, `FAKE_PNG`, `FakeBackend`, `FakeSession`, and a re-export of `plan` and `Step` |

## Selection

`fakeBackendSelected(env)` (`index.ts` line 17) is true only for `MASTHEAD_BACKEND=fake` **and** `MASTHEAD_ALLOW_FAKE=1`.

- `BackendRegistry` refuses to start (throws "MASTHEAD_BACKEND=fake is for tests only and also needs MASTHEAD_ALLOW_FAKE=1.") when only the first is set.
- With both, the registry holds the fake, and it stands in for every backend id that has no fake of its own ([Backend interface](Backend-Interface.md#serverbackendsregistryts)). `App` then reports Claude Code as `{ path: null, version: 'fake backend (tests only)' }`.
- `MASTHEAD_FAKE_STEP_MS` sets the pause between steps (registry default 20 ms).
- `MASTHEAD_FAKE_SECOND` (0.3.0, for the browser test of a mixed team; only read when the fake is selected): `1` adds a **second fake program** beside the first, `missing` adds it as not signed in. `secondFake(mode, stepMs)` (`index.ts` line 68) builds it: id `fake-2`, label "Second fake program", Codex's differences (`sessionEnv`, `background` and `liveEffort` off), and one model, `fake-2-mini` ("Fake Mini", low to high, 100,000 context). With `missing`, `detect()` reports it unavailable and not signed in, with the error "Second fake program is not signed in. Sign in to it, then press “Check again”." `scripts/ci-e2e.mjs` sets `MASTHEAD_FAKE_SECOND=1`.
- The page can never choose it: no setting or message selects it.

## The script (`script.ts`, `plan()`)

### Plain phrases

These are also used by the conformance suite, so real backends get the same prompts. Matching ignores case.

| Phrase | Step | What happens |
|---|---|---|
| "Reply with exactly the word X" | `word` | Replies X and stores it as the session's last word. |
| "What word did you reply with before?" | `recall` | Replies the stored word (survives a resume), else "I do not remember any word." |
| "Call the tool NAME with input {json}" | `tool` | Calls that team tool and replies "Tool result: …". Invalid JSON becomes `{ raw }`; an unknown tool gives an error `toolFinished` and "The tool NAME does not exist."; a throwing tool gives "The tool failed: …". |
| "Run the shell command \`cmd\`" | `command` | Asks permission (kind `command`, tool `Bash`, title "Run cmd", `canAlways` = `caps.approvalsAlways`), then "Ran cmd." (with " (always allowed)" for an always), or "Permission denied." Under `bypassPermissions` (the spec's mode, or one set with `setPermissionMode()`) it runs without asking: the tool finishes with "ran: cmd" and the reply is "Ran cmd." |
| "Count slowly …" | `slow` | Waits `slowMs` (default 150 ms), then replies `1` to `5` and `DONE` on separate lines, so messages can arrive during the turn. |
| "Also reply with the word X" | `reply` | Adds X as a reply. Not listed in the file's header comment. |
| "Call compact_team with the finished helpers" | `compact` | The core's tidy message; see [below](#compaction-and-the-tidy-message). |
| (a message with an image part) | `reply` | Adds "I see an image." |
| anything else | `reply` | "Fake reply: <first line, markers removed, at most 120 characters>" or "(empty)". |

### Markers

Written `[[name]]` or `[[name arg]]`, lowercase. Durations need a unit, `<n>ms` or `<n>s`; a bare number is ignored and the default applies (`[[limit 60]]` is the default 60 s, never 60 ms).

| Marker | What happens |
|---|---|
| `[[think]]` / `[[think text]]` | A thinking draft and `thinking()` ("Thinking about it." by default). |
| `[[image]]` | A `Screenshot` tool call whose result carries a 1×1 PNG (`FAKE_PNG`); replies "I took a screenshot." |
| `[[question]]` | A question to the person (`AskUserQuestion`, title "A question for you", "Which colour?" with teal / red); replies `COLOUR=<answer>` (`(no answer)` when none), or "Permission denied." on a deny. A session with `canAskPerson: false` replies "I may not ask the person." without asking. This is the program's own blocking question; the fake does not apply Claude Code's `DISALLOWED` list. |
| `[[ask]]` | The lead asks with Masthead's own `ask_person`: a `tool` step whose input is the first of `FAKE_ASK` (`script.ts`): "Which colour?" with Teal ("Calm and cool"), Red, Amber. The tool runs through the session's `ToolDef` like any team tool; on success the reply is "I asked you." (the lead ends its turn, as the tool says), on an `Error:` result "Tool result: …". An agent without the tool (any non-lead) gets "The tool ask_person does not exist." |
| `[[ask-several]]` | As `[[ask]]` with both `FAKE_ASK` questions: "Which colour?" and "Which sizes?" (Small, Medium, Large, `multiSelect`). |
| `[[background]]` / `[[background 200ms]]` | Starts a background task (default `backgroundMs`, 50 ms), replies "Started a background task (bg-…).". When it ends: an updated `background()` set, then a turn the backend starts by itself. |
| `[[background-silent]]` | As above, but when it ends only `background()` is sent; no turn follows. |
| `[[limit]]` / `[[limit 60s]]` | `rateLimit({ status: 'rejected', type: 'five_hour', utilization: 1, resetsAt: now in seconds + the duration })` (default 60 s), and the message's steps stop with error "You've hit your usage limit." and `apiError: 'rate_limit'`. |
| `[[error text]]` | The message's steps stop with that error (default "The fake turn failed."). |
| `[[crash]]` | The process "dies": `exited({ failure: 'The fake process crashed.' })`, no `turnEnded`. |
| `[[memory 250k]]` / `[[memory 5000]]` | New in 0.3.0. The session's memory grows by that many tokens (digits, optionally followed by `k`; anything else is ignored): the amount is added to `extra` in `stored`, and `usage({ context })` is sent at once. It stays until the session is compacted, so tests can push an agent past the tidying thresholds ([Compact team](Compact-Team.md#when-it-runs)). It says nothing, so a message with no other step still gets the fallback reply. |
| `[[edit]]` | An `Edit` tool call on `<cwd>/notes.md` with Claude Code's Edit input (`file_path`, `old_string`, `new_string`; 46 lines, +42 −1, one of them long), so the page draws a folded diff. Unless the mode is `bypassPermissions` it asks first (`kind: 'file'`, tool `Edit`, no title); a deny ends the call with an error and "Edit denied.", otherwise the result is "The file was updated." and the reply "Edited notes.md.". Nothing is written. Since 0.3.0. |
| `[[edit odd]]` | The same, on `<cwd>/run‮txt.sh` (a right-to-left override, U+202E, in the name), changing a 1200-character line past its first 1000 characters, with a U+202E in the new text: what the page must neither hide nor disguise. Since 0.3.0. |

Order of steps for one message: markers in the order written, then compact, tool, command, slow, "also reply", recall, word, image reply. A message whose only steps are `think` or `memory` markers (or that has none) also gets the fallback reply. Unknown markers are ignored.

Before planning, `plan()` removes the note Masthead puts before a compacted helper's next message ("[Masthead compacted your memory. …]" and the blank line after it): it quotes the helper's task, which must not be read as a request.

## `FakeBackend` (`index.ts`)

- `id` and `label` from `opts.id` and `opts.label`, default `'fake'` and `'Fake backend'` (0.3.0: a test of a mixed team runs two fakes, e.g. one as `claude-code` and one as `codex`). `caps` is `FAKE_CAPS` (every flag on; table on [the interface page](Backend-Interface.md#capabilities-per-backend)) merged with `opts.caps`.
- `detect()`: available, `version: 'fake-1'`, `signedIn: true`, overridden by `opts.detected` (for example a program that is not signed in). `models()`: copies of `FAKE_MODELS` (`fake-large`, all levels, 200,000 context, default; `fake-small`, low to high, 100,000) or `opts.models`.
- Options (`FakeOptions`): `id`, `label`, `detected`, `caps` and `models` (above), `stepMs` (default 0, so unit tests run fast), `slowMs` (150), `backgroundMs` (50).
- `commands(cwd)` (0.3.0): copies of `FAKE_COMMANDS`, whatever the folder, shaped like a Claude Code list: two of the person's own (`greet` "Says hello (a skill)"; `hello` "A command of your own", hint `<word>`) and three built in (`model`, hint `<model>`; `clear`, alias `new`; `compact`), all with `prefix: '/'`. The team rules ([Team rules](Team-Rules.md#commands-typed-in-the-message-box)) pass the first two and refuse the built-ins (the fake has no allow list), so the `/` menu shows `/greet` and `/hello`, and `/model …` is refused (`/compact` with a picture, or to a helper, too). A fake with another id (`fake-2`) runs no commands (`prefixOf()` knows only `claude-code`, `codex` and `fake`), so its menu has none.
- `sessions`: every session opened, for tests to inspect.
- `stored`: session id → `{ lastWord, extra? }`, standing in for a CLI's session files (`extra`: tokens `[[memory]]` added since the last compaction). `forget(id)` (line 118) deletes one, as if its file were removed.

## `FakeSession` (`index.ts`)

| Behaviour | Detail |
|---|---|
| Start (`boot`, line 161) | In a microtask, from the constructor. A resume of an id not in `stored` → `exited({ failure: 'No session found with id …', sessionMissing: true })` and `ended` settles. Otherwise the old id is reused, or a new `fake-<uuid>` is stored; then `sessionStarted(id)`. |
| `send` (line 179) | Ignored after a crash or close. During a turn, with `midTurnDelivery` the message joins the running turn and is planned when reached; without it, it waits and runs as the next batch. |
| A turn (`turn`, line 281) | `turnStarted()`, the steps of every message in the batch, then (unless interrupted) the joined reply text streamed as `draft` chunks of 40 characters and `draft(null)`, then `text(text, isError)`, `usage({ context: 1000 + turns × 500 + extra, output: text length })`, `turnEnded()`. |
| Consumed ids | `null` when `caps.consumedIds` is false; `[]` for a self-started turn; otherwise every message of the batch reached (all of them when interrupted). |
| Background turn (`finishBackground`, line 459) | Waits for any running turn, then runs a self-started turn whose text is "The background task bg-… finished.", then any queued messages. |
| `interrupt()` (line 188) | Marks a running turn interrupted (it stops at the next step and ends with `interrupted: true`, empty text) and **withdraws open approvals** (aborts their signals). |
| `close('graceful')` (line 214) | Drops messages not yet started, lets the running turn finish with its `turnEnded`, then settles `ended`. Idle: settles at once. |
| `close('now')` | Stops at once, withdraws open approvals; the running turn sends no `turnEnded`. |
| After `close()` | No `exited`, ever. |
| `setEffort`, `setModel`, `setPermissionMode` | Only record the value (`effort`, `model`, `permissionMode`, which starts as the spec's). |
| `contextUsage()` | `{ used: 1000 + turns × 500 + extra, max }` with `max` from `FAKE_MODELS` (200,000 otherwise). |

## Compaction and the tidy message

`FakeSession.compact()` (line 228; caps `compact: true`) refuses while a turn runs, waits one step, sets `extra` back to 0 (what `[[memory]]` added is "summarized away"), calls `compacted()` and resolves; the session keeps its remembered word; `compactions` counts the calls. A message containing "Call compact_team with the finished helpers" (the core's tidy message, see [Compact team](Compact-Team.md)) makes the fake lead call `list_agents`, keep the first helper listed as done ("its findings are still needed") and call `compact_team` with the note "Tidied by the fake lead."

## Points to be aware of

- Written from the code. `test/fake-backend.test.ts` was run on 2026-11-27: 30 passed, 1 skipped ("a message sent during a turn is not lost"), none failed.
- `[[limit]]` and `[[error]]` stop only that message's steps. Other messages in the same batch still run, and the turn ends with the error.
- The text stream does not begin with a `draft({ append: '' })` block start as the Claude adapter's does; it starts with the first chunk.
- `usage.output` counts characters, not tokens, and there is no `costUsd`.
- `contextUsage()` reads `FAKE_MODELS` even when the backend was given other `models`.
- The comment above the fallback reply says markers that say nothing (`think`, `background`, `memory`) "still need a reply", but only `think` and `memory` are exempted in the code; a background marker replies with its own "Started a background task" text instead.
- The fake ignores `SessionSpec.memoryWindow`: it never compacts by itself.
- A graceful close while a background task is pending ends the session; the task's turn never runs.

## Tests

`test/fake-backend.test.ts` (conformance suite and the fake's own behaviour), `test/registry.test.ts` (selection), `test/composer.test.ts` (`FAKE_COMMANDS` through the App's menus and command check), `test/agent.test.ts`, `test/send-images.test.ts` and `test/ask.test.ts` (`[[ask]]`, `[[ask-several]]`) use it; `test/ui.e2e.mjs` and `scripts/ci-e2e.mjs` start a server with it.

## Related pages

[Backend interface](Backend-Interface.md) · [Claude Code backend](Source-Backend-Claude.md) · [Building, testing, installing](Building-Testing-Installing.md)
