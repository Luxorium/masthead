# Folder startup review

Masthead checks startup files before handing the working directory to an agent program. Claude Code
can run project hooks and connect to project MCP servers before a tool approval exists. Codex may
record trust when Masthead supplies a sandbox, after which its project settings can take effect.

## Inspection and launch

- `server/settings/folder-check.ts` resolves the working directory and reads only named startup
  settings and Codex rules. It reads Claude Code's cwd settings, a Git root's local settings and
  parent `.mcp.json` files. For Claude Code it lists hook commands, project services, allow rules and
  settings that can execute helpers or alter the process environment. Environment values and
  separate authentication fields stay in the source file. The scanner lists Codex project config
  and rule files. Inherit-only settings and rules already covered by bypass are filtered at review.
- Reads are limited to 1 MiB per file and 8 MiB in total, with limits on the number and depth of
  directory entries. Links in settings paths, oversized files and unreadable paths prevent Start.
  The reader checks paths and file identity around the read. Filesystem reads and the program's own
  reads are separate, so concurrent replacement of files or their containing directories remains
  possible. The check covers config contents, not files or programs referenced by those settings.
- `server/app/folder-checks.ts` compares the launching program's current items with accepted hashes
  and holds work when there is something to review. Start rechecks before writing the decision and
  releasing work. An old card cannot approve a changed snapshot. `Agent.launch()` checks again
  after the scheduler grants a slot, and Codex checks at the thread boundary, including reconnects.
- The scanner runs no commands. For a bounded, nonempty Codex TOML file, `CodexBackend.projectConfig()`
  reads its parsed layer through the installed Codex app-server's `config/read` RPC. It includes
  disabled project layers and does not open a thread. The review uses the matching layer and lists
  startup effects such as connected-service commands and addresses, notification commands and
  approval or sandbox settings. A missing or empty layer for a nonempty file blocks Start. Codex
  also requires separate hook approval. Startup settings introduced by a newer agent program
  may be outside the current list. Composer discovery waits for a reviewed folder as well.

## Data and page

Settings format 2 stores `folderChecks` as a map of canonical folders and programs to accepted item
hashes. On the first start with no map, settings present in existing chats' folders are recorded
before the jobs Masthead restores can open agents. Unreadable items remain eligible for a review.
Pending reviews and held sends are in memory. Disconnecting the browser releases its held send and
does not start agents. A startup attempt after a restart can recreate its review.

The protocol remains 2. The page advertises `folder-check` and displays the card for the local
browser or a full device. It can see startup details, cancel or explicitly start the held launch.
Approve and read devices cannot answer the check. The card focuses **Don't start** and wraps
commands and paths with hidden characters made visible. **Start** opens a separate confirmation.

## Verification

- `test/folder-check.test.ts` exercises fixtures for scope, hashes, safe paths and size limits.
- `test/folder-check-app.test.ts` uses a marker written by a fake backend's open method. It covers
  decline, scope of device roles, stale approvals, persistence and upgrade from stored 0.2.1 data.
- `web/test/folder-check.test.ts` covers the card, roles and draft handling in the page.
- `test/ui.e2e.mjs` tests the first send with a fake backend and an inert hook fixture.
- `test/folder-check.live.ts` tries the same sequence on real Claude Code. With its own temp data,
  isolated Claude configuration and a scratch working folder, the only project hook writes a marker
  to that fixture. Run with `MASTHEAD_TEST_CLAUDE` set to the CLI's absolute path and
  `node --import tsx test/folder-check.live.ts`.

- `test/folder-config.live.ts` reads a valid and then a malformed project layer using an isolated
  Codex app-server and compares the isolated Codex settings before and after. Run with
  `MASTHEAD_TEST_CODEX` set to the CLI's absolute path and
  `node --import tsx test/folder-config.live.ts`.
