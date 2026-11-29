# Masthead 0.3.0

**Current target: 0.3.0-beta.1.** This is a pre-release. Integration and final verification are
in progress. The latest stable release is [0.2.0](https://github.com/Luxorium/masthead/releases/latest).

## Beta 1 scope

The beta builds on 0.2.1-beta.1. Long team runs exposed stale Claude Code cost totals,
slow tidying, congestion from waiting helpers, and loss of work when the shared Codex
process closed. The feature review also identified places where users could use more
control and visibility.

| Area | Work in the beta |
| --- | --- |
| Mixed teams | Choose Claude Code or Codex per level. Remember the program on each agent and show usage for each program. [Design](mixed-teams.md) · [Guide](../../guide/teams-and-agent-programs.md) |
| Questions | Clickable choices from the main assistant on either program. The question stays open across a restart and the agent can end its turn while it waits. [Design](answer-choices.md) · [Guide](../../guide/first-chat.md) |
| Linux process scopes | Isolate Claude Code agents and the shared Codex server from Masthead under the systemd user service. Optional memory limit and restart retention for Claude Code. Add a rotating Masthead log and improve memory reporting. [Design](agent-scopes.md) · [Platform details](../../wiki/Platforms.md#agents-programs-in-their-own-groups) |
| Codex recovery and tidying | Restart the shared app-server on unexpected exit, resume interrupted work once when possible, compact idle Codex assistants, and keep diagnostics in the log. Check tidying as work arrives and show a history of tidying runs. [Codex backend](../../wiki/Source-Backend-Codex.md) · [Tidying](../../guide/tidying-a-long-chat.md) |
| Costs and scratch | Correct cumulative Claude Code costs on resumed sessions, account for compaction turns, and give agents their own scratch folders. Review the old-cost fallback and the scratch lifetime with the integration. |
| Waiting and limits | Let agents wait for incoming work without polling. Show the helper queue, let waiting helpers make room for others, keep long-running background commands by default, and use a message-rate guard. |
| Diffs | Show file changes and commands in the transcript and in approvals, with explicit markers for invisible characters and shortened previews. [Web components](../../wiki/Source-Web-Components.md) |
| Find and export | Search titles, folders and recent transcript entries. Filter by activity, see outstanding answers in the tab title, copy Markdown, export a transcript and use keyboard shortcuts. [Guide](../../guide/finding-copying-and-shortcuts.md) |
| Composer and permissions | Surface supported slash commands and skills and working-folder file mentions. Clarify standing approvals, allow a denial note and check folder configuration before a new or changed folder is used. Reconcile each feature with the changes that merge. [Permissions](../../wiki/Permissions-and-Questions.md) |
| Install and maintenance | Install a checksum-verified local tarball with npm 12. Fix the moving helper row that could swallow a Stop click and clean up temporary folders from the Codex live test. [Install guide](../../guide/installing.md) |

## Before tagging

- [ ] Merge and review the remaining costs and scratch, waiting and limits, composer, session
  approvals, and folder check work. Confirm the mixed-team and Codex recovery review fixes.
- [ ] Recheck this page, the changelog and the user and developer guides against the merged
  code. Check permission scopes, folder confirmation during upgrades, message limits, scratch
  cleanup, and any remaining search and diff limits. Separate test evidence from code inspection.
- [ ] Run the project checks on the final release commit. Cover type checking, unit tests,
  web tests, build, wiki coverage, the fake-backend browser run and applicable live scenarios
  on each agent program. Record any skipped or unverified scenarios.
- [ ] Follow the release procedure for a GitHub **Pre-release**. Match the tag, manifest,
  lockfile, app version in `shared/protocol.ts`, and changelog heading. Check the published tarball and checksum
  on the release page. [Release procedure](../../../CONTRIBUTING.md#making-a-release-maintainers)

The real-machine checks from 0.2.0 stay recorded in its
[release checklist](../0.2.0/release-checklist.md). Installing on a real Mac, keep-awake on
Windows, a whole-machine out-of-memory event and a real provider usage-limit recovery remain
unverified for this beta. Process-scoping results from a real systemd user service are described
in the [scope design](agent-scopes.md).

## Later betas

See the [ranked gaps](ranked-gaps.md) from the product studies and the real-use review. OpenCode
via ACP is the planned backend candidate for beta 2. The remaining items are candidates and
their order reflects the evidence available during beta 1 development.
