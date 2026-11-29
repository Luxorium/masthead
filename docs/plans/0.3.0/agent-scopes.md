# 0.3.0: agents' processes outside the service (Linux)

Written 2026-11-28 by papa, on branch `work/agent-scopes`. Background: the real incident in
`docs/plans/0.2.1/README.md` (an out-of-memory kill of two browser processes stopped the whole
`masthead.service`), listed there under "Deferred".

## Changes after the lead's answers (2026-11-28), as built

- **Agent-life, not process-run.** Today the main assistant's process stays up between the person's
  messages, and a program that left its process group outlives even that process (until the service
  stops). So what a run leaves behind is tied to the **agent**: it is stopped when the agent ends (done,
  failed, stopped), is archived, its chat is deleted, or Stop on the main assistant / Stop all is pressed.
  Kept scopes after a restart join the same set (6 h if the agent is not woken).
- **Stop all reaches the main assistant's strays.** Stop on the lead only interrupts it, so its own scope
  keeps running; programs in that scope that no longer descend from its program (daemonized, `setsid`,
  `nohup … &` after the shell ended) get SIGTERM, then SIGKILL after 3 s. Its MCP servers and the commands
  it tracks are its descendants and stay (`strays()` in scopes.ts).
- **Never fail because of scopes.** systemd-run execs a shell inside the scope; it writes "go" on fd 3
  and waits for Masthead's acknowledgement before starting the program. If systemd-run exits first or
  "go" does not come within 3 s, the program starts the old way (backends/scoped.ts), logged once,
  scopes rest 10 min, and cleanup is attempted immediately and again after 3 s for a late unit.
- **Only the unit's main process is the service** (`SYSTEMD_EXEC_PID`): a Masthead started from a shell
  inside some service inherits its `INVOCATION_ID`. The same guard now protects the last-stop marker.
- **Journal.** Agents' programs never inherited Masthead's stdout/stderr (they are pipes, with a 4 KB tail
  kept per program), but they did inherit `JOURNAL_STREAM`, `INVOCATION_ID` and friends, and programs
  that log natively were attributed to the service by cgroup. Now those variables are removed from agent
  programs' environment and their native lines are attributed to their scope. Each scope adds 1–4 lines
  of its own (started, consumed, out of memory). Masthead's own lines also go to `<data folder>/masthead.log`
  (1 MB, one older file kept), shown by the doctor.
- **Doctor memory** is `memory.stat` `anon` (programs' own memory, not page cache), naming the largest
  programs (service) or agents (scopes).
- **Restart line**: an agent cut off by a restart (and the lead) gets one short line with its next
  message: "(Masthead restarted: programs you had left running were stopped.)" or "…are still running.)".
- **Codex**: only the app-server's scope and stop; `exitReason()` (backends/exitreason.ts) is exposed as
  `AppServerProcess.exitReason()` for the branch that owns the app-server's exit handling. It should be
  called from the `proc.onExit` callback in `CodexBackend.startServer()` (codex/index.ts), before
  `serverLost()`, to word the notice and decide on a restart.

## The problem

Every agent's processes (Claude Code, the commands it runs, its MCP servers and browsers) live in
`masthead.service`'s control group. So (a) their memory counts as Masthead's and the out-of-memory
killer acts on the whole unit (0.2.1 softened this with `OOMPolicy=continue`); (b) restarting or updating
Masthead ends every agent's browsers and commands; (c) nothing limits or shows one agent's use.

## What was tried on this machine (systemd 262, cgroup v2, 2026-11-28)

All in `$TMPDIR`, with throwaway unit names (`mhx-*`), never with the installed service:

1. `systemd-run --user --scope --unit=X -- cmd`, run from inside a service without `Delegate=`: the user
   manager moves the process into `X.scope` (`app.slice/X.scope`), default `OOMPolicy=stop`,
   `CollectMode=inactive`; the scope disappears when its last process ends.
2. From Node, `spawn('systemd-run', [... '--scope' ... '--', 'cat'], { detached: true })`: systemd-run
   `exec`s the command, so the child's pid is the command's pid, it stays its own process-group and
   session leader, and stdin/stdout pipes work unchanged. `killTree()` therefore works as before.
3. A scope started with `-p BindsTo=S.service -p After=S.service` is stopped when `S` is stopped, and
   also when `S`'s main process is killed with SIGKILL and `Restart=on-failure` restarts it.
4. `-p MemoryMax=100M -p MemorySwapMax=0` and a process allocating past it: the kernel kills it, systemd
   logs "The kernel OOM killer killed some processes in this unit", stops the rest of the scope (its
   other processes got SIGTERM), and the scope stays loaded as `failed` with `Result=oom-kill`,
   `MemoryPeak` and `MemoryMax` readable, until `systemctl --user reset-failed`.
5. Empty slices made implicitly by `--slice=a-b.slice` stay `active` after their last scope is gone,
   so a custom slice would linger in `systemctl --user list-units`. Scopes therefore stay in the
   default `app.slice`, next to the service, and are found by name.
6. `systemctl --user list-units --type=scope --all --output=json 'pattern'` gives machine-readable rows.

## Decisions

### Mechanism: one transient scope per agent process

When, and only when, Masthead itself runs as a systemd **user service** (see "When it applies"), each
agent program is started through `systemd-run --user --scope --quiet --unit=<name> -p ... -- <cmd>`
instead of directly. No D-Bus library is added; `systemd-run` does the D-Bus call
(`StartTransientUnit`) and the move happens before the agent program runs, so nothing it starts can
escape. The process tree code stays exactly as it is (`spawnTree`/`killTree`, its tests unchanged):
the command passed to it is simply `systemd-run …`. A stop now does both: the process-group stop as
before, and `systemctl --user stop <scope>`, which ends everything in the scope even if it left the
process group (`setsid`, double fork, `nohup`), then `reset-failed` so nothing lingers.

- **Name**: `masthead-<instance>-<conversation>-<agent>-<random>.scope`. `<instance>` is the first 8 hex
  characters of the SHA-256 of the data folder, so two Masthead servers with different data folders
  (the installed one, a test server) never touch each other's scopes. Conversation and agent ids are
  UUIDs written without their dashes (any character outside `[A-Za-z0-9]` dropped). `<random>` is 6 hex
  characters: one scope per process, since a scope cannot be restarted.
- **Description**: `Masthead agent <Name> (chat <first 8 of conversation id>)`. No chat titles or tasks:
  descriptions go to the journal.
- **Properties**: `OOMPolicy=stop` (explicit), `TimeoutStopSec=3` (as `KILL_GRACE_MS`), and in the default
  mode `BindsTo=<own service unit>` with `After=<own service unit>`. With a memory limit set:
  `MemoryMax=<n>M` and `MemorySwapMax=0` (a limit means a limit, not "that much RAM and then swap").
- **Own service unit**: read from `/proc/self/cgroup` (the last element, which must end in `.service`
  and sit under `user@<uid>.service`), so a test server running as its own transient unit binds to that
  unit, not to `masthead.service`.
- **Codex**: one `codex app-server` serves every Codex agent, so it gets one scope
  (`masthead-<instance>-codex-<random>.scope`), without the per-agent memory limit. Its memory leaves
  the service and an out-of-memory kill ends Codex only, but per-agent attribution is not possible.

### What moves, and what survives a restart

The agent program itself moves (Claude Code, or Codex's app-server), and with it everything it starts.
The honest answer to "what survives a restart": **the agent program never does.** Its stdin and stdout
are pipes to the Masthead process; when Masthead goes, Claude Code reads end-of-file and exits, and a
resumed agent is always a new process on the saved session (as today). Its MCP servers are its children
on stdio and end with it; a browser driven by an MCP server normally closes with that server.

What can live on is what the agent deliberately started to outlive a command: a browser it launched
itself with a debugging port and a profile in its scratch folder, a dev server, a long build under
`nohup`. Today those die with the service (`KillMode=control-group`). In a scope outside the service
they can survive. A resumed agent finds them again from its own resumed context (it knows the port and
profile it used; the scratch folder is kept across restarts) and Masthead tells it in one short line that
the programs it had left running are still running.

Gained: signed-in browser pages and long jobs survive an update or restart. Dangers: processes nobody
watches, using memory while their agent is stopped; an agent that is never resumed would leave them
forever; and the page's "stopped" no longer means "nothing of it runs". Hence the default below and
hard bounds on what is kept.

### Defaults

- **Default (setting off): nothing survives**, exactly as today. Scopes are bound to the service
  (`BindsTo=`), Masthead stops them on its way down, and the next start stops any left over (an older
  systemd that did not propagate a crash, a server killed before it could clean up).
- **Setting `keepAgentProcesses`** ("Keep agents' browsers and long-running commands when Masthead
  restarts", Linux service only, off by default). Scopes are then not bound to the service; on shutdown
  only each agent program's own process group is stopped (the old `killTree`), not its scope. At the
  next start, scopes of agents that still exist and are not archived are kept; all others are stopped.
  A kept scope then lives as long as the agent: it is stopped when the agent ends, is archived, its chat
  is deleted or Stop all is pressed, after 6 hours if the agent was not woken by then (`KEEP_MS`), when
  the setting is turned off, or by `masthead service uninstall`.
- **Setting `agentMemoryLimitMb`** ("Memory limit per agent", 0 = off, the default). Applies to agents'
  scopes only (not Codex's shared one). A change applies at once to running agents
  (`systemctl --user set-property --runtime <scope> MemoryMax=…`) and to every later start.

### Nothing orphaned

| Event | Default | With `keepAgentProcesses` |
|---|---|---|
| Stop on one agent, Stop all, a finished agent, the run-time limit | process group stop + scope stop | same |
| Agent program exits by itself (clean end, crash) | its scope is stopped | same |
| Deleting a chat | every agent's scope stopped, kept ones too | same |
| Tidying (archiving) | archived agents have no process; kept scopes of an archived agent are stopped | same |
| Masthead stops or restarts (service) | Masthead stops its scopes; `BindsTo=` stops them too | only agent programs stop; their other processes are kept (bounded as above) |
| Masthead crashes or is killed | `BindsTo=` stops them (seen on systemd 262); the next start stops any left | kept; the next start keeps or stops them by the rules above |
| `masthead service uninstall` | `BindsTo=` | also stops `masthead-<instance>-*.scope` of the service's data folder |
| An out-of-memory kill in a scope | `OOMPolicy=stop` ends that scope only | same |

Every stop also runs `reset-failed` for its unit, and the start-up sweep resets failed scopes of this
instance, so `systemctl --user list-units 'masthead*'` shows only live ones.

### Out of memory

The kernel's OOM killer, whether the whole computer ran out or an agent passed its limit, kills a
process in one scope; systemd then stops that scope (`OOMPolicy=stop`). Masthead and the other agents
are in other cgroups and carry on. When an agent program ends without being asked to, the backend asks
systemd for its scope's `Result` (and, while the cgroup still exists, its `memory.events` `oom_kill`),
waiting up to 2 s for systemd to record it. On `oom-kill`:

- the agent ends as failed with: `Stopped because it ran out of memory: its programs passed the limit of
  2 GB per agent, so the system stopped them. A message resumes it.` or, without a limit, `Stopped because
  it ran out of memory: the computer had none left, so the system stopped its programs. A message resumes
  it.` Nothing restarts it by itself;
- the agent above gets this in the usual failed report (`The agent failed: …`, from="<name>");
- when the agent is a helper, the lead's transcript also gets a notice for the person:
  `<Name>: Stopped because it ran out of memory: …`. The lead itself gets the notice in its own
  transcript, as any lost process does.

### What the person sees

- `masthead doctor` gets an **Agent processes** line saying which way it runs: "each agent in its own
  systemd scope outside masthead.service", with how many scopes run and their memory, largest first
  (`Bravo 1.1 GB, Alpha 310 MB`), and whether a limit and keeping are on; or why not ("not running as a
  systemd user service", "no systemd user manager", "switched off with MASTHEAD_AGENT_SCOPES=off", and
  on macOS/Windows "process tree; no per-agent groups on this system"). The **Service memory** line then
  counts Masthead itself only.
- Settings shows the two settings only when the server says agent groups are in use (an optional
  `agentGroups` field on the `settings` message; an older page ignores it).
- Per-agent memory in the team panel is **not built**: it needs polling and a protocol field. Proposed
  for later.

### When it does not apply

Scopes are used only when all hold: Linux; `INVOCATION_ID` set; `/proc/self/cgroup` shows a `.service`
under `user@<uid>.service`; `MASTHEAD_AGENT_SCOPES` is not `off`; and a one-time probe
(`systemd-run --user --scope --quiet -- true`) succeeds at start. Otherwise — no user manager, started
by hand in a terminal (`masthead serve`, `npm run dev`, every test runner), a container, a system
service, macOS, Windows — Masthead runs exactly as today (`spawnTree`/`killTree` only, the same
commands, no `systemctl` calls besides the start-up sweep on Linux when a user manager answers).

macOS and Windows, noted for later, not built: Windows already ends trees with `taskkill /T`; a Job
Object per agent (`JOB_OBJECT_LIMIT_JOB_MEMORY`, `KILL_ON_JOB_CLOSE`) would give limits and a sure stop,
but Node cannot assign a job without a native helper. macOS has no per-process-group memory limit for
user processes short of `launchd` jobs per agent; not worth it now.

### The service unit

No change is needed, and none is made:

- `Delegate=` is for a service that creates and manages cgroups below its own. Masthead does not: the
  user manager creates each scope and moves the process itself (`StartTransientUnit` through
  `systemd-run`), which works from a unit without delegation (tried above).
- `KillMode=control-group` stays: whatever is not in a scope (when scopes are off, or a helper such as
  `systemd-inhibit`) still ends with the service. Scopes are outside its cgroup, so it does not reach
  them; `BindsTo=` on the scope is what ties them to the service in the default mode.
- `OOMPolicy=continue` and the stop marker stay; the marker's `oom_kill` count now counts the server's
  own cgroup only, which is what its notice is about.

So there is no new "older unit" flag: a 0.2.1 unit gets scopes as well. `masthead service install` and
`scripts/install.sh` are unchanged. `masthead service uninstall` additionally stops (and resets) the
scopes of the service's data folder, for the keeping mode.

## Change list

- `server/service/scopes.ts` (new): `scopeSupport()` (when it applies), `instanceId()`, `scopeName()`,
  `AgentScopes` (wrap, stop, outcome after an exit, keep/adopt/sweep, memory limit, listing for the
  doctor), behind a `ScopeDeps` interface (`run`, `runSync`, `readFile`, clock) with a fake in tests.
- `server/backends/types.ts`: `ProcessScope` (neutral: `wrap`, `ended`, `stop`), `SessionSpec.scope?`,
  `SessionEvents.exited` gains `outOfMemory?: { limitBytes: number | null }`.
- `server/backends/claude/session.ts`: spawn through `scope.wrap()`, stop the scope on kill/abort/exit,
  wait for the outcome before reporting an unexpected exit.
- `server/backends/codex/cli.ts`, `index.ts`: the app-server through an optional scope; its loss names
  an out-of-memory kill.
- `server/runtime/agent.ts`: asks the host for a scope per session; turns `outOfMemory` into the
  failure text; `end()` tells the host the agent's processes ended.
- `server/core/conversation.ts`: passes scopes through; the lead notice for a helper's OOM; deleting and
  archiving drop kept scopes.
- `server/app/app.ts`: owns `AgentScopes`; start-up sweep after restore; shutdown; settings changes.
- `server/settings/settings.ts`, `shared/protocol.ts`: `keepAgentProcesses`, `agentMemoryLimitMb`
  (format 2, missing fields default; same precedent as `keepAwake` and `autoCompact`).
- `server/service/systemd.ts`: uninstall stops the instance's scopes.
- `server/doctor.ts`, `server/main.ts`: the Agent processes line.
- `web/src/lib/SettingsView.svelte`, `text.ts`, store: the two settings when `agentGroups`.
- Docs: wiki Source-Service, Platforms, Agent-Life-Cycle, Walkthrough-Stopping-an-Agent,
  Walkthrough-Restarting-the-App, Safety-Model, Source-Backend-Claude, Source-Backend-Codex,
  Source-Doctor, Configuration-and-Settings, Source-Tests, Code-Coverage-Map; guide troubleshooting,
  updating-and-your-data.

## Test plan

- Unit (`test/scopes.test.ts`, fake `ScopeDeps`): when it applies (each refusal), names, the wrapped
  command and its properties per mode and limit, stop (process group and scope, reset-failed), outcome
  (`oom-kill`, `memory.events`, waiting for systemd, not found), keep/adopt/deadline/delete, the sweep in
  both modes, uninstall, live limit change, doctor line on each platform.
- Claude session with a fake scope: wrap used, scope stopped on kill, abort and exit, `outOfMemory`
  reaches `exited`; unchanged behaviour without a scope (existing proctree tests unchanged).
- Settings: a 0.2.1 settings file loads with both fields defaulted; bad values are clamped.
- Live (`test/scopes.live.ts`, skips without a systemd user manager): a test server from the worktree
  as its own transient user unit, own data/config folders in a temp folder, own port, real Claude Code
  on Haiku. Proves: the agent's process and a long-lived child are in the agent's scope, not the test
  unit; Stop, Stop all and deleting a chat leave nothing; restarting the test unit stops everything by
  default and keeps the long-lived child with the setting on, and the resumed agent is told; a real
  out-of-memory kill under a small limit stops only that agent and Masthead says so; at the end no
  `masthead*` unit of the test exists.

## Open questions (for the lead)

1. Keep mode bounds: is "until the agent's next process ends, or 6 hours" right, or should kept
   programs live until the agent itself ends?
2. Is `MemorySwapMax=0` with the limit right (a deterministic limit), or should swap be allowed?
3. Should started-by-hand on a systemd desktop also use scopes (opt-in `MASTHEAD_AGENT_SCOPES=on`)?
   Built as: no.
4. Per-agent memory in the team panel: later?
