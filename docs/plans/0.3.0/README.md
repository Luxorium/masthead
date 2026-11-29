# Masthead 0.3.0

This plan covers the **0.3.0 pre-releases**. The latest stable release is
[0.2.0](https://github.com/Luxorium/masthead/releases/latest).

## Beta 2 scope

The web and terminal clients share the server, team profiles, permission decisions and saved chats.
The web workspace centers the composer in a new chat and keeps conversation navigation and team activity
within reach during work. Running `masthead` in a terminal opens chat in the current folder.
The graphical launcher and `masthead open` open the browser. [Install and launch](../../guide/installing.md#the-commands)

## Beta 1 scope

The beta builds on 0.2.1-beta.1. Long team runs exposed stale Claude Code cost totals,
slow tidying, congestion from waiting helpers, and loss of work when the shared Codex
process closed. The feature review also identified gaps in approvals, change review and chat navigation.

| Area | Work in the beta |
| --- | --- |
| Mixed teams | Choose Claude Code or Codex per level. Remember the program on each agent and show usage for each program. [Design](mixed-teams.md) · [Guide](../../guide/teams-and-agent-programs.md) |
| Questions | Clickable choices from the main assistant on either program. The question stays open across a restart and the agent can end its turn while it waits. [Design](answer-choices.md) · [Guide](../../guide/first-chat.md) |
| Linux process scopes | Isolate Claude Code agents and the shared Codex server from Masthead under the systemd user service. Optional memory limit and restart retention for Claude Code. Add a rotating Masthead log and improve memory reporting. [Design](agent-scopes.md) · [Platform details](../../wiki/Platforms.md#agents-programs-in-their-own-groups) |
| Codex recovery and tidying | Restart the shared app-server on unexpected exit, resume interrupted work once when possible, compact idle Codex assistants, and keep diagnostics in the log. Check tidying as work arrives and show a history of tidying runs. [Codex backend](../../wiki/Source-Backend-Codex.md) · [Tidying](../../guide/tidying-a-long-chat.md) |
| Costs and scratch | Correct cumulative usage across resumes, account for compaction turns, and give agents individual scratch folders. Treat unrecoverable older costs as uncertain. [Data and reported costs](../../guide/updating-and-your-data.md#temporary-files-and-reported-cost) |
| Waiting and limits | Let agents wait for incoming work without polling. Show the helper queue, let waiting helpers make room for others, keep long-running background commands by default, and use a message-rate guard. [Design](waiting-and-limits.md) · [Team controls](../../guide/helpers-and-team.md#when-helpers-wait-for-a-place) |
| Diffs | Show file changes and commands in the transcript and in approvals, with explicit markers for invisible characters and shortened previews. [Web components](../../wiki/Source-Web-Components.md) |
| Find and export | Search titles, folders and recent transcript entries. Filter by activity, see outstanding answers in the tab title, copy Markdown, export a transcript and use keyboard shortcuts. [Guide](../../guide/finding-copying-and-shortcuts.md) |
| Composer | Surface supported slash commands and skills and file mentions within the working folder. [Guide](../../guide/commands-and-files.md) |
| Permissions and startup | Show what standing approvals cover, allow a denial note and review new or changed settings a program can apply on launch. Existing chats keep their readable startup settings on upgrade. [Approvals plan](approvals-and-folder-check.md) · [Folder review](folder-startup-review.md) |
| Install and maintenance | Install a checksum-verified local tarball with npm 12. Fix the moving helper row that could swallow a Stop click and clean up temporary folders from the Codex live test. [Install guide](../../guide/installing.md) |

## Release verification

Run the project checks on the release commit. The commands and hardware requirements are in
[Building, testing and installing](../../wiki/Building-Testing-Installing.md). The
[live test guide](../../wiki/Live-Tests.md) covers Claude Code and Codex scenarios, including
mixed teams, startup review, long waits and Codex recovery.

Match the GitHub pre-release tag, package manifest, lockfile, app version in `shared/protocol.ts`
and changelog heading. After the release job finishes, check the assets and checksum on GitHub.
[Release procedure](../../../CONTRIBUTING.md#making-a-release-maintainers)

Installing on a real Mac, keep-awake on Windows, recovery from a whole-machine out-of-memory
event and a real provider usage-limit recovery remain unverified for the beta. Earlier hardware
checks are in the [0.2.0 release checklist](../0.2.0/release-checklist.md). The
[scope design](agent-scopes.md) records process-scoping probes on a Linux systemd user service.

## Later betas

See the [ranked gaps](ranked-gaps.md) from the product studies and the real-use review. OpenCode
via ACP is a candidate for a later release. The remaining items are candidates and
their order reflects the evidence available during beta 1 development.
