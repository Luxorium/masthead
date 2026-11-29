#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../shared/protocol.js';
import { UsageError, commandPort, onPath, openSignedIn, parseCommand, parseDevWebPort, parsePort, serverProves, signInDir, signInUrl, unitPortFrom, type Opener } from './cli.js';
import { DATA_DIR, DEFAULT_PORT, HOME, LOG_FILE, mastheadCommand, SECRET_FILE } from './paths.js';
import { isPrivate, loadSecret, readSecret } from './transport/auth.js';
import { serve } from './transport/http.js';
import { chooseTarget, startRemote } from './transport/remote.js';
import { RemoteAccess, targetUrl } from './remote/access.js';
import { tailscaleFor } from './remote/tailscale.js';
import { serviceFor, ServiceError, systemDeps } from './service/index.js';
import { serviceUsage, tmpInfo } from './service/usage.js';
import { scratchRoots } from './service/scratch.js';
import { scratchUsageForRoots } from './service/scratch-size.js';
import { statusSummary } from './service/common.js';
import { Awake, awakeCommand } from './service/awake.js';
import { lastStopNotice, takeLastStop } from './service/laststop.js';
import { LogFile, teeConsole } from './service/logfile.js';
import { instanceId, lastScopeDecision, listScopes, realScopeDeps } from './service/scopes.js';
import { unitEnvFrom } from './service/systemd.js';
import { sanitizeSettings } from './settings/settings.js';
import { doctor, doctorExitCode, formatChecks, sdkBinaryPackage, systemDoctorFs, teamsFromSettings } from './doctor.js';
import { findClaude } from './backends/claude/env.js';
import { CONFIG_DIR, SETTINGS_FILE } from './paths.js';

// Masthead approves its own tools ahead of the permission callback on purpose; the SDK's notice about that is noise here.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const first = rest[0] as { code?: string } | string | undefined;
  const code = typeof first === 'object' && first ? first.code : rest[1];
  if (code === 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED') return;
  (emitWarning as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const here = dirname(fileURLToPath(import.meta.url));
const webDir = join(here, '..', 'web');

function port(): number {
  try {
    return parsePort(process.argv.slice(2), process.env);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(e.message);
    process.exit(2);
  }
}

/** The port for `cmd`: as asked, else the installed service's, else the default (see commandPort). */
async function portFor(cmd: string): Promise<number> {
  try {
    return await commandPort(cmd, process.argv.slice(2), process.env, async () => serviceFor(process.platform)?.status() ?? null);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(e.message);
    process.exit(2);
  }
}

const url = (p: number) => `http://127.0.0.1:${p}`;

async function health(p: number): Promise<{ version: string; pid: number; agents?: { open: number; parked: number } } | null> {
  try {
    const res = await fetch(`${url(p)}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { name?: string; version: string; pid: number; agents?: { open: number; parked: number } };
    return body.name === 'masthead' ? body : null;
  } catch {
    return null;
  }
}

/** What to say when the server on `p` did not prove it knows this data folder's secret. It was never sent the secret. */
function notOurs(p: number): string {
  return `Another Masthead (or another program) is using port ${p}: it did not prove it knows ${SECRET_FILE}, so it was not sent the key. If it is a Masthead started with another data folder (this one is ${DATA_DIR}), use that one; if it is an older Masthead, restart it; otherwise use another port.`;
}

/**
 * Whether the installed systemd user service is the one that serves port `p`, so `open` and `stop` go
 * through systemctl. On macOS and Windows the launcher starts a copy itself and stops it through
 * /api/shutdown; launchd and Task Scheduler do not restart a server that exits cleanly.
 */
function unitServes(p: number): boolean {
  if (process.platform !== 'linux') return false;
  const r = spawnSync('systemctl', ['--user', 'show', '-p', 'LoadState', '-p', 'Environment', 'masthead.service'], { encoding: 'utf8' });
  return r.status === 0 && unitPortFrom(r.stdout ?? '') === p;
}

/**
 * Turns off Masthead's own `tailscale serve` entry if remote access was on (used by `service uninstall`
 * and `masthead remote off`, which uninstall.sh runs). Only our entry, on our port and target, is ever
 * removed. Returns lines for the person; if Tailscale refuses, the exact command to run instead.
 */
async function removeRemoteServe(): Promise<string[]> {
  const remote = new RemoteAccess({ dir: join(DATA_DIR, 'remote'), tailscale: tailscaleFor(process.env), target: chooseTarget(process.env, DATA_DIR) });
  if (!remote.enabled) return [];
  const target = targetUrl(remote.target);
  const command = `tailscale serve --https=${remote.port} off`;
  try {
    const state = await remote.tailscale.serveState(remote.port, target);
    if (state.kind !== 'ours') return [];
    await remote.tailscale.removeServe(remote.port, target);
    return [`Turned off Masthead's Tailscale entry on port ${remote.port}.`];
  } catch (e) {
    return [`Could not turn off Masthead's Tailscale entry (${(e as Error).message}). Run: ${command}`];
  }
}

/** `masthead service install|uninstall|status`. */
async function serviceCommand(p: number): Promise<void> {
  const args = process.argv.slice(2).filter((a, i, all) => !a.startsWith('-') && all[i - 1] !== '--port');
  const sub = args[1] ?? 'status';
  const svc = serviceFor(process.platform);
  if (!svc) {
    console.error(`Masthead has no background service for ${process.platform}; run \`masthead serve\` instead.`);
    process.exit(1);
  }
  try {
    if (sub === 'install') {
      const h = await health(p);
      const busy = h && typeof (h as { busy?: unknown }).busy === 'number' ? (h as unknown as { busy: number }).busy : 0;
      if (busy > 0 && !process.argv.includes('--force')) {
        console.error(`Masthead has agents working in ${busy} conversation(s); installing restarts it and stops them. Run again when they have finished, or with --force.`);
        process.exit(1);
      }
      const claude = findClaude();
      for (const line of await svc.install({ node: process.execPath, mainJs: fileURLToPath(import.meta.url), port: p, env: process.env, claudePath: claude.path })) console.log(line);
      // Say what is true now, not what was meant: a copy started by hand keeps the port.
      // A copy that was already up answers at once; give the service's own copy a moment to start or fail.
      if (h) await new Promise((r) => setTimeout(r, 1500));
      let up = !!(await health(p));
      for (let i = 0; i < 10 && !up; i++) {
        await new Promise((r) => setTimeout(r, 500));
        up = !!(await health(p));
      }
      const st = await svc.status();
      console.log(statusSummary(svc.kind, st, up, st.port ?? p));
      if (up && st.running === false) console.log(`To let the service run it now: \`${mastheadCommand()} stop\`, then \`${mastheadCommand()} service install\` again.`);
    } else if (sub === 'uninstall') {
      for (const line of await removeRemoteServe()) console.log(line);
      for (const line of await svc.uninstall()) console.log(line);
    } else if (sub === 'status') {
      const st = await svc.status();
      const port = st.port ?? p;
      console.log(statusSummary(svc.kind, st, !!(await health(port)), port));
      process.exit(st.installed ? 0 : 3);
    } else {
      console.error('Usage: masthead service install|uninstall|status [--port N] [--force]');
      process.exit(2);
    }
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}

/** `masthead doctor`: one line per check, exit 1 when something is wrong. */
async function doctorCommand(p: number): Promise<void> {
  const { CodexBackend } = await import('./backends/codex/index.js');
  const { root, legacy } = scratchRoots(process.platform, process.env, HOME, DATA_DIR);
  const checks = await doctor({
    platform: process.platform,
    nodeVersion: process.versions.node,
    findClaude: async () => findClaude(),
    paths: { configDir: CONFIG_DIR, dataDir: DATA_DIR, secretFile: SECRET_FILE },
    fs: systemDoctorFs,
    port: p,
    probe: async (port) => {
      if (!(await health(port))) return 'free';
      const key = readSecret();
      return key && (await serverProves(url(port), port, key)) ? 'ours' : 'other';
    },
    service: serviceFor(process.platform),
    sdkBinary: () => sdkBinaryPackage(),
    isPrivate: (file) => isPrivate(file),
    ...(process.platform === 'linux' ? { serviceUsage: () => serviceUsage(systemDeps().run), tmp: () => tmpInfo(), agentProcesses: () => agentProcessesInfo() } : {}),
    logFile: { path: LOG_FILE, size: fileSize(LOG_FILE) },
    totalMemory: totalmem(),
    agentPrograms: async () => (await health(p))?.agents ?? null,
    // The teams as saved (read only: doctor never rewrites the settings) and the programs they use,
    // detected the way the server does at start.
    teams: () => {
      try {
        return teamsFromSettings(JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')));
      } catch {
        return teamsFromSettings(null);
      }
    },
    detectProgram: async (id) => (id === 'codex' ? new CodexBackend().detect() : null),
    awakeTool: () => {
      const c = awakeCommand(process.platform, process.pid);
      return { cmd: c?.cmd ?? null, found: c ? onPath(c.cmd, process.env, process.platform, existsSync) : false };
    },
    scratchRoot: root,
    scratch: () => scratchUsageForRoots(root, legacy),
  });
  if (process.argv.includes('--json')) console.log(JSON.stringify(checks, null, 2));
  else console.log(formatChecks(checks));
  process.exit(doctorExitCode(checks));
}

function fileSize(file: string): number | null {
  try {
    return statSync(file).size;
  } catch {
    return null;
  }
}

/** For the doctor: how agents' programs are grouped here (Linux), read without starting anything. */
function agentProcessesInfo() {
  const run = systemDeps().run;
  const show = run('systemctl', ['--user', 'show', '--timestamp=unix', '-p', 'Environment', '-p', 'ActiveEnterTimestamp', 'masthead.service']);
  const userManager = run('systemctl', ['--user', 'show-environment']).status === 0;
  const since = /^ActiveEnterTimestamp=@(\d+)$/m.exec(show.stdout)?.[1];
  // Read without the side effects of loadSettings (it may write backups): the doctor only looks.
  let settings = sanitizeSettings(null);
  try {
    settings = sanitizeSettings(JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')));
  } catch {
    // no settings yet: the defaults
  }
  return {
    userManager,
    cgroupV2: existsSync('/sys/fs/cgroup/cgroup.controllers'),
    systemdRun: onPath('systemd-run', process.env, process.platform, existsSync),
    disabled: process.env.MASTHEAD_AGENT_SCOPES === 'off' || unitEnvFrom(show.stdout).MASTHEAD_AGENT_SCOPES === 'off',
    scopes: userManager ? listScopes(realScopeDeps, instanceId(DATA_DIR)) : [],
    serviceSince: since ? Number(since) * 1000 : null,
    serverSays: (() => {
      try {
        return lastScopeDecision(readFileSync(LOG_FILE, 'utf8').slice(-64 * 1024));
      } catch {
        return null;
      }
    })(),
    keep: settings.keepAgentProcesses,
    limitMb: settings.agentMemoryLimitMb,
    now: Date.now(),
  };
}

/** The real opener (xdg-open, gio, open or explorer.exe), looked up on PATH without a shell. */
const systemOpener: Opener = {
  has: (cmd) => onPath(cmd, process.env, process.platform, existsSync),
  run: (cmd, args) =>
    new Promise((resolve) => {
      // Detached and unreferenced: an opener that runs the browser in the foreground must not keep `masthead` waiting.
      const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
      child.unref();
      child.on('error', () => resolve(null));
      child.on('exit', (code) => resolve(code));
    }),
  detach: (cmd, args) => {
    // A helper that cannot start (say, a missing program) must not crash the launcher.
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  },
  log: (line) => console.log(line),
};

function secretOrExit(): string {
  try {
    return loadSecret();
  } catch (e) {
    console.error(`Could not read or create ${SECRET_FILE}: ${(e as Error).message}`);
    process.exit(1);
  }
}

async function runServer(): Promise<void> {
  // Terminal clients attach to this process and do not need to load the agent runtimes themselves.
  const { App } = await import('./app/app.js');
  // Masthead's own lines also go to a small capped file in the data folder (the journal can lose them).
  teeConsole(new LogFile(LOG_FILE));
  const p = port();
  // Remote access over Tailscale: off by default; Masthead adds and removes only its own serve entry.
  const remote = new RemoteAccess({ dir: join(DATA_DIR, 'remote'), tailscale: tailscaleFor(process.env), target: chooseTarget(process.env, DATA_DIR) });
  // Why the last run ended, when systemd recorded it (the computer ran out of memory): chats it cut off say so.
  const app = new App({ remote, awake: new Awake(), restartReason: lastStopNotice(takeLastStop()) });
  const dev = process.env.MASTHEAD_DEV === '1';
  let devWeb = 7718;
  try {
    devWeb = parseDevWebPort(process.env);
  } catch (e) {
    console.error((e as Error).message.replace('Invalid port', 'Invalid MASTHEAD_DEV_WEB_PORT'));
    process.exit(2);
  }
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    app.shutdown();
    // Give the Claude Code processes a moment to end before the server does.
    setTimeout(() => process.exit(0), 300);
  };
  const secret = secretOrExit();
  try {
    await serve(app, { port: p, webDir, secret, extraOrigins: dev ? [`http://localhost:${devWeb}`, `http://127.0.0.1:${devWeb}`] : [], onShutdown: shutdown, blobs: app.blobs, convExists: (id) => app.hasConversation(id) });
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    console.error(err.code === 'EADDRINUSE' ? `Port ${p} is already in use. Is Masthead already running?` : `Could not start: ${err.message}`);
    process.exit(1);
  }
  // Opens the private listener when remote access is on; Tailscale missing is not an error.
  void startRemote(app, remote, { webDir, blobs: app.blobs, convExists: (id) => app.hasConversation(id) }).catch((e) =>
    console.error(`Masthead: remote access did not start: ${(e as Error).message}`),
  );
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // Windows never sends SIGTERM: closing the console window gives SIGHUP, Ctrl+Break gives SIGBREAK.
  process.on('SIGHUP', shutdown);
  if (process.platform === 'win32') process.on('SIGBREAK', shutdown);
  // Once serving, a stray rejected promise is logged and the server keeps running for the agents that
  // are working. Errors during start-up above still end the process. Uncaught exceptions keep Node's
  // default (exit; the service restarts it): after one, the state cannot be trusted.
  process.on('unhandledRejection', (reason) => {
    console.error(`Masthead: unhandled rejection: ${(reason as Error)?.stack ?? String(reason)}`);
  });
  console.log(`Masthead ${VERSION} is running at ${url(p)}`);
  if (dev) {
    // The dev page keeps the key in its own storage and forwards the socket here. Printed to this
    // terminal only; start Vite with MASTHEAD_PORT=${p} so it forwards to this server.
    // Straight to the terminal, not through console.log: the sign-in address must not reach the log file.
    process.stdout.write(`Development page (Vite, MASTHEAD_PORT=${p} MASTHEAD_DEV_WEB_PORT=${devWeb} npm run dev:web):\n  ${signInUrl(`http://localhost:${devWeb}`, secret)}\n`);
  } else {
    console.log(`Open it with \`${mastheadCommand()} open${p === DEFAULT_PORT ? '' : ` --port ${p}`}\` to sign the browser in.`);
  }
}

async function start(p: number): Promise<boolean> {
  if (await health(p)) return true;
  if (unitServes(p)) {
    spawnSync('systemctl', ['--user', 'start', 'masthead.service'], { stdio: 'inherit' });
  } else {
    const child = spawn(process.execPath, ['--disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED', fileURLToPath(import.meta.url), 'serve', '--port', String(p)], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  }
  for (let i = 0; i < 40; i++) {
    if (await health(p)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function main(): Promise<void> {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const cmd = parseCommand(process.argv.slice(2), interactive);
  const p = await portFor(cmd);
  switch (cmd) {
    case 'serve':
      await runServer();
      return;
    case 'chat':
    case 'open': {
      if (cmd === 'chat' && !interactive) {
        console.error('Masthead chat needs an interactive terminal. Use masthead open to open the browser.');
        process.exitCode = 2;
        return;
      }
      if (cmd === 'open' && !existsSync(join(webDir, 'index.html'))) {
        console.error('The web page has not been built. Run: npm run build');
        process.exit(1);
      }
      if (!(await start(p))) {
        console.error(`Masthead did not start. Try \`${mastheadCommand()} serve${p === DEFAULT_PORT ? '' : ` --port ${p}`}\` to see why.`);
        process.exit(1);
      }
      const secret = secretOrExit();
      // The key goes only to a server that proves it knows it (never to whatever else holds the port).
      if (!(await serverProves(url(p), p, secret))) {
        console.error(notOurs(p));
        process.exit(1);
      }
      if (cmd === 'chat') {
        try {
          const { connectTerminal } = await import('./terminal/connection.js');
          const { runTerminal } = await import('./terminal/client.js');
          const connection = await connectTerminal(p, secret);
          try {
            process.exitCode = await runTerminal(connection);
          } finally {
            connection.close();
          }
        } catch (e) {
          console.error((e as Error).message);
          process.exitCode = 1;
        }
        return;
      }
      console.log(`Masthead is at ${url(p)}`);
      // The key signs the browser in: the page keeps it for this address and removes it from the address bar.
      if (!process.argv.includes('--no-browser')) {
        await openSignedIn({ base: url(p), secret, dir: signInDir(process.env, DATA_DIR), opener: systemOpener, tty: process.stdout.isTTY === true });
      }
      else if (process.stdout.isTTY) console.log(`Sign-in address (keep it private):\n  ${signInUrl(url(p), secret)}`);
      return;
    }
    case 'status': {
      const h = await health(p);
      console.log(h ? `Masthead ${h.version} is running at ${url(p)} (pid ${h.pid})` : 'Masthead is not running.');
      process.exit(h ? 0 : 3);
      return;
    }
    case 'stop': {
      if (!(await health(p))) {
        console.log('Masthead is not running.');
        return;
      }
      if (unitServes(p)) spawnSync('systemctl', ['--user', 'stop', 'masthead.service'], { stdio: 'inherit' });
      if (await health(p)) {
        const key = readSecret();
        if (!key) {
          console.error(`There is no local secret (${SECRET_FILE}) for this data folder, so the Masthead on port ${p} cannot be stopped from here. Use the data folder it was started with (MASTHEAD_DATA_DIR or XDG_DATA_HOME).`);
          process.exit(1);
        }
        if (!(await serverProves(url(p), p, key))) {
          console.error(notOurs(p));
          process.exit(1);
        }
        const res = await fetch(`${url(p)}/api/shutdown`, { method: 'POST', headers: { 'x-masthead': '1', 'x-masthead-key': key } }).catch(() => null);
        if (res?.status === 403) {
          console.error(`Masthead on port ${p} refused to stop: it was started with a secret other than ${SECRET_FILE} (another data folder?).`);
          process.exit(1);
        }
      }
      for (let i = 0; i < 20 && (await health(p)); i++) await new Promise((r) => setTimeout(r, 250));
      if (await health(p)) {
        console.error('Masthead is still running.');
        process.exit(1);
      }
      console.log('Masthead stopped.');
      return;
    }
    case 'service':
      await serviceCommand(p);
      return;
    case 'doctor':
      await doctorCommand(p);
      return;
    case 'remote': {
      // Only `masthead remote off` exists here; switching remote access on is done in the page.
      const sub = process.argv.slice(2).filter((a) => !a.startsWith('-'))[1];
      if (sub !== 'off') {
        console.error('Usage: masthead remote off   (switch remote access on in Settings → Remote access)');
        process.exit(2);
      }
      const lines = await removeRemoteServe();
      console.log(lines.length ? lines.join('\n') : 'Masthead has no Tailscale entry to turn off.');
      return;
    }
    case 'version':
    case '--version':
      console.log(VERSION);
      return;
    default:
      console.log(`Masthead ${VERSION}

  masthead            chat with your team in this terminal, in the current folder
  masthead chat       explicitly start the keyboard-operated terminal client
  masthead open       open the same Masthead in your web browser
  masthead serve      run the server in this terminal
  masthead status     say whether it is running
  masthead stop       stop it (agents that are working are stopped too)
  masthead service install|uninstall|status
                      start Masthead at login (systemd, launchd or Task Scheduler)
  masthead doctor     check the set-up and say how to fix what is wrong (--json)
  masthead remote off turn off Masthead's Tailscale entry (remote access)

  --port N            use a port other than the installed service's or ${DEFAULT_PORT} (or set MASTHEAD_PORT)
  --no-browser        by itself or with open: print the
                      sign-in address instead (when run in a terminal)`);
      process.exit(cmd === 'help' || cmd === '--help' ? 0 : 2);
  }
}

if (process.argv.includes('--version')) console.log(VERSION);
else if (process.argv.includes('--help') || process.argv.includes('-h')) process.argv.splice(2, process.argv.length, 'help'), void main();
else void main();
