/**
 * Starting an agent program, in its own group when there is one (ProcessScope, service/scopes.ts),
 * never failing because of it. Without a scope this is exactly spawnTree/killTree (proctree.ts).
 *
 * With a scope the command is `systemd-run --user --scope … -- /bin/sh -c GO_SCRIPT <command> <args>`:
 * systemd-run makes the scope and execs the shell inside it, which says "go" on fd 3 and waits for
 * acknowledgement before execing the program (same pid, same process group, same pipes). If
 * systemd-run exits first (no user bus, a refused property) or "go" does not come within SCOPE_START_MS,
 * the program is started the old way instead, the scope is told (it logs that once), and whoever started
 * it never notices: they hold a stand-in whose streams and events follow whichever process runs.
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { Duplex } from 'node:stream';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { killTree, realTreeDeps, spawnTree, type TreeDeps } from './proctree.js';
import type { ProcessScope } from './types.js';

export const SCOPE_START_MS = 3_000;

/**
 * Variables systemd sets for the service itself. An agent program must not inherit them: with
 * JOURNAL_STREAM a program believes its output goes to the journal and writes there directly (under the
 * service's name), and INVOCATION_ID would make a nested Masthead think it is the service.
 */
export const SERVICE_VARS = ['JOURNAL_STREAM', 'INVOCATION_ID', 'SYSTEMD_EXEC_PID', 'MANAGERPID', 'NOTIFY_SOCKET', 'WATCHDOG_PID', 'WATCHDOG_USEC', 'LISTEN_FDS', 'LISTEN_PID', 'LISTEN_FDNAMES'] as const;

export function withoutServiceVars<T extends Record<string, string | undefined>>(env: T): T {
  if (!SERVICE_VARS.some((k) => k in env)) return env;
  const out = { ...env };
  for (const k of SERVICE_VARS) delete out[k];
  return out;
}

export interface Started {
  /** The process, or a stand-in with the same streams, pid, exit state and events. */
  child: ChildProcess;
  /** Ends the program with its process group and, with a scope, everything in the scope. */
  stop(): void;
}

/** A stand-in ChildProcess: the streams and events of whichever process ends up running. */
class StandIn extends EventEmitter {
  pid: number | undefined = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  real: ChildProcess | null = null;
  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    return this.real?.kill(signal) ?? false;
  }
}

export function startProgram(command: string, args: string[], options: SpawnOptions, scope: ProcessScope | undefined, deps: TreeDeps = realTreeDeps, startMs = SCOPE_START_MS): Started {
  if (!scope) {
    const child = spawnTree(command, args, options, deps);
    return { child, stop: () => killTree(child, deps) };
  }
  const s = new StandIn();
  let settled = false;
  let cancelled = false;
  let over = false;
  let early = '';
  const wrapped = scope.wrap(command, args);
  let a: ChildProcess;
  try {
    a = spawnTree(wrapped.command, wrapped.args, { ...options, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }, deps);
  } catch (e) {
    scope.failed(e instanceof Error ? e.message : String(e));
    const child = spawnTree(command, args, options, deps);
    return { child, stop: () => killTree(child, deps) };
  }

  const attach = (c: ChildProcess, inScope: boolean) => {
    s.real = c;
    s.pid = c.pid;
    c.stdin?.on('error', () => {}); // EPIPE once it has gone
    if (c.stdin) s.stdin.pipe(c.stdin);
    c.stdout?.pipe(s.stdout);
    if (c !== a) c.stderr?.pipe(s.stderr);
    c.once('exit', (code, signal) => {
      if (over) return;
      over = true;
      s.exitCode = code;
      s.signalCode = signal;
      if (inScope) scope.exited();
      s.emit('exit', code, signal);
    });
    c.on('error', (e) => s.emit('error', e));
  };
  const endStandIn = (code: number | null, signal: NodeJS.Signals | null) => {
    if (over) return;
    over = true;
    s.exitCode = code;
    s.signalCode = signal ?? (code === null ? 'SIGTERM' : null);
    s.stdout.end();
    s.stderr.end();
    s.emit('exit', s.exitCode, s.signalCode);
  };
  const fallback = (why: string) => {
    if (settled) return;
    settled = true;
    if (a.exitCode === null && a.signalCode === null) killTree(a, deps);
    scope.failed(why);
    if (cancelled) return;
    let b: ChildProcess;
    try {
      b = spawnTree(command, args, options, deps);
    } catch (e) {
      // As a direct spawn would have thrown: report it as a failed start.
      queueMicrotask(() => {
        s.emit('error', e);
        endStandIn(1, null);
      });
      return;
    }
    attach(b, false);
  };

  // systemd-run's own words (it is quiet on success) and anything the program writes before "go" is read.
  a.stderr?.setEncoding('utf8');
  a.stderr?.on('data', (d: string) => {
    if (s.real === a) s.stderr.write(d);
    else early = (early + d).slice(-2_000);
  });
  a.stdio[3]?.on('data', () => {
    if (settled) return;
    settled = true;
    a.stdio[3]?.removeAllListeners('data');
    attach(a, true);
    if (early) s.stderr.write(early);
    // The wrapper will not exec the program without this acknowledgement. A timeout or stop can
    // therefore fall back without a late wrapper also starting the same program.
    (a.stdio[3] as Duplex).end('go\n');
  });
  a.stdio[3]?.on('error', () => {});
  a.once('exit', (code, signal) => {
    if (cancelled && !s.real) return endStandIn(code, signal);
    if (!settled) fallback(`systemd-run ended (${signal ?? code})${early.trim() ? `: ${early.trim()}` : ''}`);
  });
  a.once('error', (e) => {
    if (cancelled && !s.real) return endStandIn(1, null);
    if (!settled) fallback(e.message);
  });
  deps.setTimeout(() => {
    if (!settled) fallback(`systemd-run did not start the program within ${startMs / 1000} s`);
  }, startMs);

  return {
    child: s as unknown as ChildProcess,
    stop: () => {
      if (s.real) {
        killTree(s.real, deps);
        if (s.real === a) scope.stop();
        return;
      }
      // Stopped before it was running: end whatever is starting, and say the stand-in has ended.
      cancelled = true;
      settled = true;
      scope.stop();
      if (a.pid !== undefined && a.exitCode === null && a.signalCode === null) killTree(a, deps);
      else endStandIn(null, 'SIGTERM');
    },
  };
}
