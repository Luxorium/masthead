# 0.3.0: better approval answers, and a folder check before agents start

This design records the approval and startup review work for 0.3.0-beta.1.
The approval choices and folder startup review are separate changes. The
[permission guide](../../guide/first-chat.md) describes the cards, and the
[developer wiki](../../wiki/Permissions-and-Questions.md) describes the integrated approval behaviour.

Formats are unchanged: storage 2, settings 2 (one optional, server-only field, `folderChecks`), page
protocol 2 (optional fields only), usage.json 1.

## The facts this rests on

Established with the installed programs in throwaway folders (Claude Code 2.1.332 with the Agent SDK
0.3.332 and Haiku 5.5; Codex 0.172.0, its app-server, with gpt-6-luna or a local stand-in model). The
evidence (scripts and logs) stayed outside the repository.

### Claude Code: what "always" was, and what it can be

- Each approval (`canUseTool`) comes with Claude Code's own `suggestions` (`PermissionUpdate[]`).
  Seen: an allow rule for Bash (`touch a.txt` → `Bash(touch a.txt)`, the exact command, never a
  prefix in our runs) and WebFetch (`domain:example.com`), both for `localSettings`; for a read
  outside the working folders a `Read(//abs/path/**)` rule for `session`; for Write and Edit only
  `setMode acceptEdits` for `session`. `title` was never set; `description` is the model's own text.
- The Bash suggestion is a bundle: the rule (`localSettings`) **plus** `addDirectories [cwd]` and
  `setMode acceptEdits` (both `session`).
- **Before 0.3.0 Masthead sent the whole bundle back.** One "Allow for this session" therefore also put
  the agent into accepting file edits without asking for the rest of its session, and wrote the rule
  into `<git root or folder>/.claude/settings.local.json`, where it lasted beyond the session, for every
  later Claude Code session in that folder (also outside Masthead). Writing that file also made Claude
  Code create the person's global git ignore file (`~/.config/git/ignore`) listing it.
- A rule sent back with destination `session` takes at once, for that agent's process only, and is
  gone when the process stops: a resume does not bring it back. Masthead's agents stop their process
  when a helper finishes, for a settings change that needs a relaunch, for a compaction and when
  Masthead restarts.

### Claude Code: a deny's message

- The deny's `message` reaches the model word for word as the tool's error result, and the turn goes on.
- Bare, the model treated it as untrusted tool output, ignored it and tried the denied call again (one
  sample). Framed as coming from the person it was obeyed; Masthead's wording ("The person declined
  this. Instead, they said: …") was obeyed with no retry in three of three live runs.

### Codex: what "always" was, and what it can be

- For a command, Codex 0.172 offers (`availableDecisions`) only `accept`, an execpolicy amendment
  (`acceptWithExecpolicyAmendment` with a proposed argument prefix) and `cancel`.
- **Before 0.3.0 Masthead's "always" picked the amendment** when `acceptForSession` was not listed,
  which on 0.172 is every time. Codex saves it as a `prefix_rule(..., decision="allow")` line in the
  person's `~/.codex/rules/default.rules`: every Codex session on the computer, also outside
  Masthead, from then on.
- `acceptForSession` works although Codex does not list it: it covers that exact command in that
  thread; it survives the thread being closed and resumed on the same app-server and is gone when the
  app-server restarts. Another thread asks again.
- Codex sends nothing back when it refuses an answer. A refused answer (a value it cannot read, or a
  JSON-RPC error) leaves the command unstarted; its item ends `failed` with no process id and no exit
  code, and the model reads "approval request failed". A real decline ends `declined`.
- A file change's `acceptForSession` covers later changes to the same file in that thread; a new file
  asks again.
- Permission requests (`item/permissions/requestApproval`) never came: the feature is off on 0.172.
- A decline carries no reason. A message steered into the turn (`turn/steer`) while the approval is
  open, then the decline, works: the model gets both. Declining first and steering after races with the
  turn's end; steering after the turn has ended fails (-32600) and needs a new turn.

### Folder settings (part B)

See [The folder check](#b-the-folder-check-before-agents-start) for what is listed; the facts:

- **Claude Code**, under Masthead's options (no `settingSources`, so user, project and local settings
  all load), in a folder never trusted:
  - hooks in `<cwd>/.claude/settings.json` and `.claude/settings.local.json`, and in the git root's
    `.claude/settings.local.json`, **run with no approval and no trust** (SessionStart at the start,
    others on their events). The git root's `.claude/settings.json` and other parents are not read.
  - `.mcp.json` from the folder **or any parent folder**, git or not, is started without approval,
    unless `strictMcpConfig` (Masthead's agents without the person's connected services) is set.
  - allow rules (`permissions.allow`) in `settings.json` are ignored until the folder is trusted (only
    stderr says so); those in `settings.local.json` apply.
  - an explicit permission mode always wins; with none (Masthead's "As set in …") the folder's
    `permissions.defaultMode` `acceptEdits` applies, `bypassPermissions` does not.
- **Codex**: an untrusted folder's `.codex/` (project config, MCP servers, rules, hooks) is ignored.
  But a thread started with a sandbox (Masthead's modes except "As set in …") **records the folder as
  trusted** in `~/.codex/config.toml` (`[projects."<folder or git root>"] trust_level = "trusted"`),
  after which the project's MCP servers start at thread start and its `.rules` apply. Hooks also need
  each hook trusted, which only Codex's own screen does: they never ran. Trusting the home folder does
  not trust the folders under it. `config/read` with `includeLayers` returns the project layer parsed,
  also while it is disabled, and writes nothing.

## A. Approval answers

### "Don't ask again"

- Only what Masthead can put in plain words, taken from the program's own suggestion; nothing is
  matched or made up by Masthead. Nothing describable: not offered.
- **Claude Code** (`server/backends/claude/standing.ts`): the allow rules it can describe (an exact
  command, a command start `x:*`, fetching from a web host, reading or changing a folder, every use of
  a named tool), always sent back as `addRules` for **this session only**. Suggestions to change mode or
  add working folders do not produce a standing choice. Card:
  "For <name> only, until it stops or restarts." No persistence across resumes in beta 1: a finished
  helper woken again asks again, as does any agent after a settings change, a compaction or a restart.
- **Codex** (`server/backends/codex/standing.ts`): commands get two choices under **Where to keep
  it**, the narrowest preselected: `acceptForSession` ("For <name> only, until Codex or Masthead
  restarts.") and Codex's own permanent rule ("Saved in your Codex rules: every Codex session on this
  computer, from now on, also outside Masthead."). File changes: `acceptForSession` for those files
  (none when the change may also write anywhere in a folder). The permanent scope requires an
  explicit selection even when it is the sole choice. Permission requests: allow once only.
- The guards on the unlisted `acceptForSession` (alpha): it is offered only where Codex offers some
  standing decision at all; `test/codex-app.live.ts` checks on the installed Codex that it covers the
  same command again in that thread and not in another thread. Codex cannot be answered twice and
  says nothing when it refuses, so "fall back to allow once for that request" is not possible after
  the fact; instead, when a command answered with it ends `failed` with no process, the chat says
  "Codex did not accept “don’t ask again” for that command, so it did not run. Until Codex restarts,
  Masthead asks about each command." and only the listed choices are offered until the app-server
  restarts. It never falls back to something wider.

### "Deny with a note…"

- Up to 500 characters (`MAX_DENY_NOTE`), trimmed; empty is exactly today's **Deny** ("The person
  declined this.", nothing new in the chat). It travels in the protocol's existing optional `message`.
- Shown once in the asking agent's chat: "You declined and said: “…”".
- Claude Code: the deny's message, "The person declined this. Instead, they said: <note>".
- Codex: the conversation sends "[The person declined your last request and said what to do
  instead:]" and the note as the person's message, before the decline is answered, so it is steered
  into the running turn; if Codex refuses the steer the backend's usual fallback sends it as the next
  turn. No second entry in the chat. Checked live with a Codex helper asking.

### Who may answer what

- Read devices: nothing (as before).
- Approve devices: allow once and deny, with or without a note. Checked: an approve device may already
  type its own answer to a question card (`APPROVE` in `server/remote/authorise.ts` admits
  `permission`, and `answerPermission()` took any answer strings), so a note is consistent with that.
- Standing rules, including a 0.2.x page's bare "always": a device allowed to do everything, or this
  computer. The server refuses others (`answerFor()` in `server/core/approvals.ts`).

### Keys, phone, screen readers

- The card still takes focus on itself. No key press alone makes a standing rule: **Don’t ask
  again…** opens a panel that takes focus on itself, so Enter there does nothing; the person tabs to
  **Allow and don’t ask again**. Enter in the note field denies, Shift+Enter is a new line; Escape
  closes either panel and gives focus back to what opened it.
- On a touch screen every button and choice is at least 44 px high.
- The panel is a labelled group described by what it covers and its scope; the confirm button is
  described by the same lines; the covers list is a polite live region (it follows the choice).
- Program text on the card (commands, paths, hosts) shows hidden and direction-changing characters as
  marks such as ⟨U+202E⟩ (`showHidden()`).

### Protocol 2, both ways

- New optional fields: `PermissionRequest.standing?: StandingOption[]` and the `permission` message's
  `standing?: string`. The note uses the existing optional `message`.
- A 0.2.1 page reads every field it knew, allows, denies, and its **Allow for this session** sends a
  bare `always`, which selects a temporary rule if offered and allows once otherwise
  (`test/approvals.test.ts`).
- The new page with a server that sends no `standing`: the old **Allow for this session** button, as
  before (`web/test/approval-actions.test.ts`).

## B. The folder check before agents start

Before agent launch, check the startup configuration for the agent's own program and compare it
with the folder's accepted snapshot. Local and full-control devices can accept a current review
and allow the launch. The upgrade accepts readable startup settings already present in saved chats'
folders. Changes to those settings are reviewed on later launches. See the
[folder startup design](folder-startup-review.md) and the
[implementation notes](../../wiki/Folder-Startup-Review.md) for the final scan and checks.
