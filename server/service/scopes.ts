/**
 * Linux, when Masthead itself runs as a systemd user service: every agent program runs in a transient
 * scope of its own (`systemd-run --user --scope`), outside the service's cgroup. So its memory is not
 * Masthead's, an out-of-memory kill ends that one scope (OOMPolicy=stop) and nothing else, a memory limit
 * per agent is possible, and a stop reaches everything the agent started, even what left its process group.
 *
 * Lifetimes (docs/plans/0.3.0/agent-scopes.md):
 * - A scope holds one run of an agent program. When the program ends while the agent lives on (a relaunch,
 *   a usage-limit pause, a crashed lead), what it left running stays, as it would have inside the service,
 *   and is stopped when the agent ends, is archived, its chat is deleted or Stop all is pressed.
 * - By default each scope is bound to the service (BindsTo=, After=): stopping, restarting or a crash of
 *   Masthead stops them, and the next start stops any left over. With the setting keepAgentProcesses they
 *   are not bound: at the next start the scopes of agents that still exist are kept, until the agent ends
 *   as above, or for KEEP_MS when it is not woken again.
 *
 * Nothing here is used anywhere else (by hand, macOS, Windows, containers): see scopeSupport().
 * Every system call goes through ScopeDeps, so the logic is tested with a fake (test/scopes.test.ts).
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { ProcessScope, ScopeOutcome } from '../backends/types.js';
import type { RunResult } from './types.js';

export const SCOPE_PREFIX = 'masthead-';
/** Kept programs of an agent that is not woken again within this time are stopped. */
export const KEEP_MS = 6 * 60 * 60_000;
/** How often kept programs are checked against KEEP_MS. */
export const KEEP_CHECK_MS = 10 * 60_000;
/** systemd's stop timeout for a scope: SIGTERM, then SIGKILL after this (as KILL_GRACE_MS in proctree.ts). */
export const STOP_TIMEOUT_S = 3;
/** After a scope could not be made, agents start the old way for this long before scopes are tried again. */
export const RETRY_AFTER_MS = 10 * 60_000;
/** How long to wait for systemd to record why a scope ended. */
export const OUTCOME_WAIT_MS = 2_000;
/**
 * Run inside the new scope just before the agent program: says "go" on fd 3, waits for Masthead's
 * acknowledgement, closes fd 3 and becomes the program. systemd-run exits without "go" when it
 * cannot make the scope; then the program is started the old way (backends/scoped.ts).
 */
export const GO_SCRIPT = 'printf "go\\n" >&3 && IFS= read -r ack <&3 && [ "$ack" = go ] && exec "$0" "$@" 3>&-';

export interface ScopeDeps {
  /** Runs a command to its end; never rejects. */
  run(cmd: string, args: readonly string[]): Promise<RunResult>;
  runSync(cmd: string, args: readonly string[]): RunResult;
  readFile(path: string): string;
  exists(path: string): boolean;
  now(): number;
  /** Six hex characters, different each time. */
  random(): string;
  sleep(ms: number): Promise<void>;
  /** Calls `fn` every `ms` until the returned function is called; must not keep the process alive. */
  every(ms: number, fn: () => void): () => void;
  /** A line for Masthead's own log (the journal and its log file). */
  log(line: string): void;
  /** Masthead's own pid (an agent program's parent) and a way to signal a process; for stray programs. */
  pid?: number;
  kill?(pid: number, signal: NodeJS.Signals): void;
  /** Runs `fn` once after `ms`. */
  later?(ms: number, fn: () => void): void;
}

export const realScopeDeps: ScopeDeps = {
  run: (cmd, args) =>
    new Promise((resolve) => {
      execFile(cmd, [...args], { encoding: 'utf8', timeout: 15_000 }, (error, stdout, stderr) => {
        const code = (error as NodeJS.ErrnoException & { code?: unknown } | null)?.code;
        resolve({ status: error ? (typeof code === 'number' ? code : null) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (error && typeof code !== 'number' ? error.message : '') });
      });
    }),
  runSync: (cmd, args) => {
    const r = spawnSync(cmd, [...args], { encoding: 'utf8', timeout: 5_000 });
    return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr || (r.error?.message ?? '') };
  },
  readFile: (p) => readFileSync(p, 'utf8'),
  exists: existsSync,
  now: () => Date.now(),
  random: () => randomBytes(3).toString('hex'),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms).unref?.()),
  every: (ms, fn) => {
    const t = setInterval(fn, ms);
    t.unref?.();
    return () => clearInterval(t);
  },
  log: (line) => console.error(line),
  pid: process.pid,
  kill: (pid, signal) => {
    try {
      process.kill(pid, signal);
    } catch {
      // gone already
    }
  },
  later: (ms, fn) => void setTimeout(fn, ms).unref?.(),
};

/** The parent pid from /proc/<pid>/stat text (the field after the command name in brackets). */
export function parentPid(stat: string): number | null {
  const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const n = Number(rest[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * The processes in a scope that are no longer under its agent program: those it left behind to run on
 * their own (a daemon, `setsid`, `nohup … &` after its shell ended). The agent program is the one whose
 * parent is Masthead; what descends from it (its MCP servers, the commands it tracks) is not a stray.
 */
export function strays(pids: number[], parentOf: (pid: number) => number | null, masthead: number): number[] {
  const main = pids.filter((p) => parentOf(p) === masthead);
  if (main.length !== 1) return []; // cannot tell which is the program: touch nothing
  const keep = new Set(main);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of pids) {
      const pp = parentOf(p);
      if (!keep.has(p) && pp !== null && keep.has(pp)) {
        keep.add(p);
        grew = true;
      }
    }
  }
  // A process whose parent cannot be read has just ended (or is not ours to judge): left alone.
  return pids.filter((p) => !keep.has(p) && parentOf(p) !== null);
}

// ---- names ----

/** Eight hex characters naming this Masthead's data folder: servers with other data folders never touch these scopes. */
export function instanceId(dataDir: string): string {
  return createHash('sha256').update(dataDir).digest('hex').slice(0, 8);
}

/** An id in a unit name: letters and digits only (a UUID without its dashes), at most 40. */
export function idPart(id: string): string {
  return id.replace(/[^A-Za-z0-9]/g, '').slice(0, 40) || 'x';
}

export function agentKey(convId: string, agentId: string): string {
  return `${idPart(convId)}-${idPart(agentId)}`;
}

/** `masthead-<instance>-<conversation>-<agent>-<random>.scope`, or `masthead-<instance>-codex-<random>.scope`. */
export function scopeName(instance: string, key: string, random: string): string {
  return `${SCOPE_PREFIX}${instance}-${key}-${random.replace(/[^A-Za-z0-9]/g, '')}.scope`;
}

/** The glob that matches every scope of an instance (systemctl matches it against loaded units). */
export function instancePattern(instance: string): string {
  return `${SCOPE_PREFIX}${instance}-*.scope`;
}

/** What a unit name of this instance stands for; null for anything else. */
export function parseScope(instance: string, unit: string): { key: string; conv: string } | { shared: string } | null {
  const head = `${SCOPE_PREFIX}${instance}-`;
  if (!unit.startsWith(head) || !unit.endsWith('.scope')) return null;
  const parts = unit.slice(head.length, -'.scope'.length).split('-');
  if (parts.some((p) => !/^[A-Za-z0-9]+$/.test(p))) return null;
  if (parts.length === 3) return { key: `${parts[0]}-${parts[1]}`, conv: parts[0]! };
  if (parts.length === 2) return { shared: parts[0]! };
  return null;
}

/** A description for the journal and `systemctl --user status`: the agent's name and a short chat id, no titles. */
export function scopeDescription(name: string, convId: string): string {
  const clean = name.replace(/[^A-Za-z0-9 _.-]/g, '').slice(0, 40) || 'agent';
  return `Masthead agent ${clean} (chat ${idPart(convId).slice(0, 8)})`;
}

// ---- when it applies ----

/**
 * The unit Masthead runs as, from the text of /proc/self/cgroup: the last element of its cgroup v2
 * path when that is a service under the user manager (`…/user@1000.service/app.slice/x.service`).
 * Null on cgroup v1 or hybrid (more than the one `0::` line), for a system service or a scope.
 */
export function ownServiceUnit(cgroup: string): string | null {
  const lines = cgroup.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 1 || !lines[0]!.startsWith('0::')) return null;
  const path = lines[0]!.slice(3);
  if (!/\/user@\d+\.service\//.test(path)) return null;
  const last = path.split('/').pop() ?? '';
  return /^[A-Za-z0-9:_.\\-]+\.service$/.test(last) && !last.startsWith('user@') ? last : null;
}

export type ScopeSupport = { on: true; service: string } | { on: false; why: string };

/**
 * Whether agents get scopes: Linux; not switched off (MASTHEAD_AGENT_SCOPES=off); systemd started this
 * process (INVOCATION_ID); pure cgroup v2; this process is a user service; and systemd-run can make a
 * scope here (one probe that runs `true`).
 */
export function scopeSupport(platform: NodeJS.Platform, env: Record<string, string | undefined>, deps: Pick<ScopeDeps, 'readFile' | 'exists' | 'runSync' | 'random' | 'pid'>, instance: string): ScopeSupport {
  if (platform !== 'linux') return { on: false, why: `not used on ${platform}` };
  if (env.MASTHEAD_AGENT_SCOPES === 'off') return { on: false, why: 'switched off with MASTHEAD_AGENT_SCOPES=off' };
  if (!env.INVOCATION_ID) return { on: false, why: 'Masthead is not running as a systemd service' };
  // A Masthead started from a shell inside some service inherits its variables: only the unit's own main
  // process is the service (SYSTEMD_EXEC_PID, systemd 248 and later).
  if (env.SYSTEMD_EXEC_PID && Number(env.SYSTEMD_EXEC_PID) !== (deps.pid ?? process.pid)) return { on: false, why: 'Masthead was started from inside another service, not as one' };
  if (!deps.exists('/sys/fs/cgroup/cgroup.controllers')) return { on: false, why: 'the system does not use cgroup v2 only' };
  let cgroup = '';
  try {
    cgroup = deps.readFile('/proc/self/cgroup');
  } catch {
    return { on: false, why: 'its cgroup cannot be read' };
  }
  const service = ownServiceUnit(cgroup);
  if (!service) return { on: false, why: 'Masthead is not running as a systemd user service on cgroup v2' };
  const probe = deps.runSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', `--unit=${scopeName(instance, 'probe', deps.random())}`, '--', 'true']);
  if (probe.status !== 0) return { on: false, why: `systemd-run cannot make a scope here: ${(probe.stderr || probe.stdout).trim() || (probe.status === null ? 'it could not be started' : `exit code ${probe.status}`)}` };
  return { on: true, service };
}

// ---- reading systemctl ----

function field(show: string, key: string): string {
  return new RegExp(`^${key}=(.*)$`, 'm').exec(show)?.[1]?.trim() ?? '';
}

/** `anon` from a cgroup's memory.stat (programs' own memory, without page cache); null when unreadable. */
export function anonBytes(readFile: (p: string) => string, cgroup: string): number | null {
  try {
    const m = /^anon (\d+)$/m.exec(readFile(`/sys/fs/cgroup${cgroup}/memory.stat`));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

export interface ListedUnit {
  unit: string;
  active: string;
  sub: string;
  description: string;
}

/** The loaded scopes of an instance (`list-units --output=json`); [] when systemctl fails. */
export function listUnits(r: RunResult): ListedUnit[] {
  if (r.status !== 0) return [];
  try {
    const rows = JSON.parse(r.stdout) as Array<Record<string, unknown>>;
    return rows
      .filter((x) => typeof x.unit === 'string')
      .map((x) => ({ unit: String(x.unit), active: String(x.active ?? ''), sub: String(x.sub ?? ''), description: String(x.description ?? '') }));
  } catch {
    return [];
  }
}

const listArgs = (instance: string) => ['--user', 'list-units', '--type=scope', '--all', '--output=json', '--no-pager', instancePattern(instance)];

export interface ScopeInfo {
  unit: string;
  /** The agent's name from the description ("Bravo"), or "Codex". */
  name: string;
  description: string;
  active: string;
  /** Programs' own memory (memory.stat anon), null when unreadable. */
  memoryBytes: number | null;
  /** When it started, ms since the epoch; null when unknown. */
  since: number | null;
}

/** Every live scope of an instance with its memory, for `masthead doctor` (largest first). */
export function listScopes(deps: Pick<ScopeDeps, 'runSync' | 'readFile'>, instance: string): ScopeInfo[] {
  const units = listUnits(deps.runSync('systemctl', listArgs(instance))).filter((u) => u.active !== 'inactive');
  if (!units.length) return [];
  const show = deps.runSync('systemctl', ['--user', 'show', '--timestamp=unix', '-p', 'Id', '-p', 'ControlGroup', '-p', 'ActiveEnterTimestamp', ...units.map((u) => u.unit)]);
  const blocks = show.status === 0 ? show.stdout.split(/\n\s*\n/) : [];
  const out = units.map((u): ScopeInfo => {
    const b = blocks.find((x) => field(x, 'Id') === u.unit) ?? '';
    const cg = field(b, 'ControlGroup');
    const at = /^@(\d+)$/.exec(field(b, 'ActiveEnterTimestamp'))?.[1];
    const parsed = /^Masthead agent (.+) \(chat [A-Za-z0-9]+\)$/.exec(u.description)?.[1];
    return {
      unit: u.unit,
      name: parsed ?? (/-codex-/.test(u.unit) ? 'Codex' : u.unit),
      description: u.description,
      active: u.active,
      memoryBytes: cg.startsWith('/') ? anonBytes(deps.readFile, cg) : null,
      since: at ? Number(at) * 1000 : null,
    };
  });
  return out.sort((a, b) => (b.memoryBytes ?? -1) - (a.memoryBytes ?? -1));
}

// ---- the scopes of one Masthead ----

export interface ScopeSettings {
  keepAgentProcesses: boolean;
  agentMemoryLimitMb: number;
}

interface AgentEntry {
  /** Runs whose program is still up. */
  runs: Set<RunScope>;
  /** Scopes of earlier runs (and kept ones from before a restart) that may still hold programs. */
  leftovers: Set<string>;
  /** Kept from before a restart and the agent not woken since: stopped after this time. */
  keptUntil: number | null;
  /** Units kept at this start (for the restart line). */
  kept: boolean;
  /** The agent ended: a run whose program exits now is stopped with all it left. */
  ended: boolean;
}

export class AgentScopes {
  readonly instance: string;
  readonly service: string;
  private readonly deps: ScopeDeps;
  private readonly settings: () => ScopeSettings;
  private agents = new Map<string, AgentEntry>();
  private shared = new Set<RunScope>();
  private closing = false;
  private suspendedUntil = 0;
  private toldFailure = false;
  private stopCheck: (() => void) | null = null;
  private lastLimit: number;

  constructor(o: { instance: string; service: string; deps?: ScopeDeps; settings: () => ScopeSettings }) {
    this.instance = o.instance;
    this.service = o.service;
    this.deps = o.deps ?? realScopeDeps;
    this.settings = o.settings;
    this.lastLimit = this.limitMb();
  }

  private limitMb(): number {
    const n = this.settings().agentMemoryLimitMb;
    return typeof n === 'number' && n > 0 ? Math.trunc(n) : 0;
  }

  private entry(key: string): AgentEntry {
    let e = this.agents.get(key);
    if (!e) this.agents.set(key, (e = { runs: new Set(), leftovers: new Set(), keptUntil: null, kept: false, ended: false }));
    return e;
  }

  /** False while scopes are suspended after a failed start, and once Masthead is closing. */
  get active(): boolean {
    return !this.closing && this.deps.now() >= this.suspendedUntil;
  }

  /** The scope for the next run of an agent's program, or undefined to start it the old way. */
  forAgent(convId: string, agentId: string, name: string): ProcessScope | undefined {
    if (!this.active) return undefined;
    const key = agentKey(convId, agentId);
    const e = this.entry(key);
    // Woken again: what was kept from before the restart now lives as long as the agent.
    e.keptUntil = null;
    e.ended = false;
    this.checkKept();
    return new RunScope(this, key, scopeDescription(name, convId));
  }

  /** The scope for a program every agent of a backend shares (Codex's app-server); no per-agent limit. */
  forShared(kind: string): ProcessScope | undefined {
    if (!this.active) return undefined;
    return new RunScope(this, null, `Masthead ${kind.replace(/[^A-Za-z0-9]/g, '')} (shared by its agents)`, kind.replace(/[^A-Za-z0-9]/g, '') || 'shared');
  }

  newUnit(key: string): string {
    return scopeName(this.instance, key, this.deps.random());
  }

  /** The `systemd-run` words for a run. */
  wrapArgs(run: RunScope, unit: string, command: string, args: readonly string[]): string[] {
    const s = this.settings();
    const props = ['-p', 'OOMPolicy=stop', '-p', `TimeoutStopSec=${STOP_TIMEOUT_S}`];
    if (!s.keepAgentProcesses) props.push('-p', `BindsTo=${this.service}`, '-p', `After=${this.service}`);
    const mb = this.limitMb();
    if (run.key && mb > 0) props.push('-p', `MemoryMax=${mb}M`, '-p', 'MemorySwapMax=0');
    return ['--user', '--scope', '--quiet', `--unit=${unit}`, `--description=${run.description}`, ...props, '--', '/bin/sh', '-c', GO_SCRIPT, command, ...args];
  }

  started(run: RunScope): void {
    if (run.key) this.entry(run.key).runs.add(run);
    else this.shared.add(run);
  }

  /** systemd-run failed or was slow: the program was started the old way. Said once; scopes rest for a while. */
  failedStart(run: RunScope, why: string): void {
    this.forget(run);
    if (run.unit) {
      const unit = run.unit;
      this.stopUnit(unit);
      // A timed-out systemd-run may still have a StartTransientUnit request in flight. Retry after
      // the request has had time to settle, even if keeping programs across restarts is enabled.
      this.deps.later?.(STOP_TIMEOUT_S * 1000, () => this.stopUnit(unit));
    }
    this.suspendedUntil = this.deps.now() + RETRY_AFTER_MS;
    if (this.toldFailure) return;
    this.toldFailure = true;
    this.deps.log(`Masthead: an agent could not be started in its own systemd scope (${why.trim().slice(0, 300)}); agents start inside Masthead's service for the next ${RETRY_AFTER_MS / 60_000} minutes.`);
  }

  private forget(run: RunScope): void {
    if (run.key) this.agents.get(run.key)?.runs.delete(run);
    else this.shared.delete(run);
  }

  /** Masthead stops the program: everything in its scope goes too (unless closing with keepAgentProcesses). */
  stopRun(run: RunScope): void {
    if (this.closing) return; // shutdown() has dealt with every scope
    this.forget(run);
    if (run.unit && !run.stopped) this.stopUnit(run.unit);
    run.stopped = true;
  }

  /** The program ended. What it left lives with the agent, unless the agent has ended (or it was shared). */
  runExited(run: RunScope): void {
    this.forget(run);
    if (!run.unit || run.stopped || this.closing) return;
    const e = run.key ? this.agents.get(run.key) : undefined;
    if (!e || e.ended) this.stopUnit(run.unit);
    else e.leftovers.add(run.unit);
  }

  /** The agent ended (done, failed, stopped), or was archived: stop what it left; running programs go as they exit. */
  agentEnded(convId: string, agentId: string): void {
    if (this.closing) return; // agents end as Masthead closes: shutdown() decides
    const e = this.agents.get(agentKey(convId, agentId));
    if (!e) return;
    e.ended = true;
    e.keptUntil = null;
    this.stopLeftovers(e);
  }

  /** Stop all in a chat: every agent's leftovers and kept programs (the agents themselves are stopped by the caller). */
  conversationStopped(convId: string): void {
    if (this.closing) return;
    for (const [key, e] of this.agents) {
      if (!key.startsWith(`${idPart(convId)}-`)) continue;
      this.stopLeftovers(e);
      // The lead keeps its program (Stop only interrupts it); what that program left running goes.
      for (const r of e.runs) if (r.unit) void this.stopStrays(r.unit);
    }
  }

  /** SIGTERM to the strays of a running scope (see strays()), SIGKILL to those left after STOP_TIMEOUT_S. */
  async stopStrays(unit: string): Promise<number[]> {
    const { kill, pid, later } = this.deps;
    if (!kill || pid === undefined) return [];
    const r = await this.deps.run('systemctl', ['--user', 'show', '-p', 'ControlGroup', unit]);
    const cg = field(r.stdout, 'ControlGroup');
    if (r.status !== 0 || !cg.startsWith('/')) return [];
    let pids: number[];
    try {
      pids = this.deps.readFile(`/sys/fs/cgroup${cg}/cgroup.procs`).split('\n').filter((l) => /^\d+$/.test(l.trim())).map(Number);
    } catch {
      return [];
    }
    const parentOf = (p: number) => {
      try {
        return parentPid(this.deps.readFile(`/proc/${p}/stat`));
      } catch {
        return null;
      }
    };
    const found = strays(pids, parentOf, pid);
    for (const p of found) kill(p, 'SIGTERM');
    // Only those still in the scope then: a pid number reused meanwhile is someone else's.
    if (found.length) later?.(STOP_TIMEOUT_S * 1000, () => {
      let still: Set<number>;
      try {
        still = new Set(this.deps.readFile(`/sys/fs/cgroup${cg}/cgroup.procs`).split('\n').filter((l) => /^\d+$/.test(l.trim())).map(Number));
      } catch {
        return;
      }
      for (const p of found) if (still.has(p)) kill(p, 'SIGKILL');
    });
    return found;
  }

  /** A chat was deleted: everything of it goes. */
  conversationDeleted(convId: string): void {
    if (this.closing) return;
    for (const [key, e] of [...this.agents]) {
      if (!key.startsWith(`${idPart(convId)}-`)) continue;
      this.stopLeftovers(e);
      for (const r of e.runs) if (r.unit) this.stopUnit(r.unit);
      this.agents.delete(key);
    }
  }

  private stopLeftovers(e: AgentEntry): void {
    for (const u of e.leftovers) this.stopUnit(u);
    e.leftovers.clear();
    e.keptUntil = null;
    e.kept = false;
  }

  /** `systemctl --user stop`, then `reset-failed` so a scope stopped by timeout or memory does not linger. */
  stopUnit(unit: string): void {
    void this.deps.run('systemctl', ['--user', 'stop', unit]).then(() => this.deps.run('systemctl', ['--user', 'reset-failed', unit]));
  }

  /**
   * After an unexpected end: did the out-of-memory killer act? systemd's Result for the scope, or, while
   * the cgroup still exists, its memory.events oom_kill count. Waits up to OUTCOME_WAIT_MS while the scope
   * is still active, since systemd may not have handled the kernel's event yet.
   */
  async outcome(unit: string | null): Promise<ScopeOutcome> {
    const none: ScopeOutcome = { outOfMemory: false, limitBytes: null };
    if (!unit) return none;
    const until = this.deps.now() + OUTCOME_WAIT_MS;
    for (;;) {
      const r = await this.deps.run('systemctl', ['--user', 'show', '-p', 'Result', '-p', 'ActiveState', '-p', 'ControlGroup', '-p', 'MemoryMax', unit]);
      const max = field(r.stdout, 'MemoryMax');
      const limitBytes = /^\d+$/.test(max) ? Number(max) : null;
      if (field(r.stdout, 'Result') === 'oom-kill') return { outOfMemory: true, limitBytes };
      const cg = field(r.stdout, 'ControlGroup');
      if (cg.startsWith('/')) {
        try {
          const n = /^oom_kill (\d+)$/m.exec(this.deps.readFile(`/sys/fs/cgroup${cg}/memory.events`))?.[1];
          if (n && Number(n) > 0) return { outOfMemory: true, limitBytes };
        } catch {
          // the cgroup is gone already
        }
      }
      const state = field(r.stdout, 'ActiveState');
      if (r.status !== 0 || !['active', 'activating', 'deactivating', 'reloading'].includes(state) || this.deps.now() >= until) return none;
      await this.deps.sleep(200);
    }
  }

  /**
   * At start, before the chats are restored: scopes of this instance left from before. Failed ones are
   * reset; with keepAgentProcesses those of agents that `keepable` names (by agentKey) are kept for
   * KEEP_MS; everything else is stopped.
   */
  settleLeftovers(keepable: (key: string) => boolean): { kept: number; stopped: number } {
    const keep = this.settings().keepAgentProcesses;
    let kept = 0;
    let stopped = 0;
    for (const u of listUnits(this.deps.runSync('systemctl', listArgs(this.instance)))) {
      if (u.active === 'failed') {
        void this.deps.run('systemctl', ['--user', 'reset-failed', u.unit]);
        continue;
      }
      if (u.active === 'inactive') continue;
      const p = parseScope(this.instance, u.unit);
      if (keep && p && 'key' in p && keepable(p.key)) {
        const e = this.entry(p.key);
        e.leftovers.add(u.unit);
        e.kept = true;
        e.keptUntil = this.deps.now() + KEEP_MS;
        kept++;
      } else {
        this.stopUnit(u.unit);
        stopped++;
      }
    }
    if (kept || stopped) this.deps.log(`Masthead: ${kept} agent scope(s) from before this start kept, ${stopped} stopped.`);
    this.checkKept();
    return { kept, stopped };
  }

  /**
   * The short line an agent gets with its next message after a restart: "kept" for one whose programs
   * were kept; "stopped" for the lead or a helper the restart cut off; else null.
   */
  restartLine(convId: string, agentId: string, cutOff: boolean): string | null {
    const e = this.agents.get(agentKey(convId, agentId));
    if (e?.kept) return '(Masthead restarted: programs you had left running are still running.)';
    return cutOff ? '(Masthead restarted: programs you had left running were stopped.)' : null;
  }

  /** Kept programs past KEEP_MS go; the check runs only while something is kept. */
  private checkKept(): void {
    const now = this.deps.now();
    let waiting = false;
    for (const e of this.agents.values()) {
      if (e.keptUntil === null) continue;
      if (now >= e.keptUntil) this.stopLeftovers(e);
      else waiting = true;
    }
    if (waiting && !this.stopCheck) this.stopCheck = this.deps.every(KEEP_CHECK_MS, () => this.checkKept());
    else if (!waiting && this.stopCheck) {
      this.stopCheck();
      this.stopCheck = null;
    }
  }

  /** Settings changed: keeping switched off stops what is kept; a new memory limit applies to running agents at once. */
  settingsChanged(): void {
    if (!this.settings().keepAgentProcesses) for (const e of this.agents.values()) if (e.keptUntil !== null) this.stopLeftovers(e);
    const mb = this.limitMb();
    if (mb === this.lastLimit) return;
    this.lastLimit = mb;
    const props = mb > 0 ? [`MemoryMax=${mb}M`, 'MemorySwapMax=0'] : ['MemoryMax=infinity', 'MemorySwapMax=infinity'];
    for (const e of this.agents.values()) {
      const units = [...[...e.runs].map((r) => r.unit), ...e.leftovers].filter((u): u is string => !!u);
      for (const u of units) void this.deps.run('systemctl', ['--user', 'set-property', '--runtime', u, ...props]);
    }
  }

  /**
   * Masthead is closing. By default every scope of this instance is stopped now (BindsTo= would stop
   * them too). With keepAgentProcesses nothing is stopped here: the agent programs end with their
   * process groups (proctree.ts) and what they left is kept.
   */
  shutdown(): void {
    if (this.closing) return;
    this.closing = true;
    this.stopCheck?.();
    this.stopCheck = null;
    if (!this.settings().keepAgentProcesses) this.deps.runSync('systemctl', ['--user', 'stop', '--no-block', instancePattern(this.instance)]);
  }
}

/** One run of a program in its scope. */
export class RunScope implements ProcessScope {
  unit: string | null = null;
  /** Masthead stopped it already: its exit adds nothing to the leftovers. */
  stopped = false;
  constructor(
    private readonly owner: AgentScopes,
    /** agentKey, or null for a shared program. */
    readonly key: string | null,
    readonly description: string,
    private readonly sharedName = '',
  ) {}

  wrap(command: string, args: readonly string[]): { command: string; args: string[] } {
    const unit = this.owner.newUnit(this.key ?? this.sharedName);
    this.unit = unit;
    this.owner.started(this);
    return { command: 'systemd-run', args: this.owner.wrapArgs(this, unit, command, args) };
  }

  failed(why: string): void {
    this.owner.failedStart(this, why);
    this.unit = null;
  }

  stop(): void {
    this.owner.stopRun(this);
  }

  /**
   * The program ended. Decided after the caller had its chance to ask outcome() (in the same exit
   * event), and after that answer: a stop or reset-failed must not wipe the Result it reads.
   */
  exited(): void {
    queueMicrotask(() => {
      void (this.pending ?? Promise.resolve()).finally(() => this.owner.runExited(this));
    });
  }

  private pending: Promise<ScopeOutcome> | null = null;
  outcome(): Promise<ScopeOutcome> {
    return (this.pending ??= this.owner.outcome(this.unit));
  }
}

/**
 * Which way the last server start said agents run, from Masthead's own log (logfile.ts lines start with
 * an ISO time): `{ scopes, why, at }`, or null when the log has no such line. The doctor uses it, since
 * only the running server knows whether its probe worked.
 */
export function lastScopeDecision(log: string): { scopes: boolean; why: string | null; at: number } | null {
  let found: { scopes: boolean; why: string | null; at: number } | null = null;
  for (const line of log.split('\n')) {
    const m = /^(\S+) Masthead: (?:(each agent runs in its own systemd scope)|agents run inside Masthead's own process group \((.*)\))/.exec(line);
    const at = m ? Date.parse(m[1]!) : NaN;
    if (m && Number.isFinite(at)) found = { scopes: !!m[2], why: m[3] ?? null, at };
  }
  return found;
}

/**
 * Masthead's own: the scopes manager when scopes apply here (logging which way agents run, once), else
 * null. Without scopes, leftovers of this data folder from an earlier run as a service are stopped, so
 * nothing kept outlives a switch to running by hand.
 */
export function createAgentScopes(o: { platform: NodeJS.Platform; env: Record<string, string | undefined>; dataDir: string; settings: () => ScopeSettings; deps?: ScopeDeps }): AgentScopes | null {
  const deps = o.deps ?? realScopeDeps;
  const instance = instanceId(o.dataDir);
  const support = scopeSupport(o.platform, o.env, deps, instance);
  if (support.on) {
    deps.log(`Masthead: each agent runs in its own systemd scope (${instancePattern(instance)}), outside ${support.service}.`);
    return new AgentScopes({ instance, service: support.service, deps, settings: o.settings });
  }
  if (o.platform === 'linux') {
    deps.log(`Masthead: agents run inside Masthead's own process group (${support.why}).`);
    const left = listUnits(deps.runSync('systemctl', listArgs(instance)));
    for (const u of left) void deps.run('systemctl', ['--user', u.active === 'failed' ? 'reset-failed' : 'stop', u.unit]);
  }
  return null;
}
