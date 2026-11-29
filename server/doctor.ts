// `masthead doctor`: one line per check, with the fix. Every probe of the system is injected through
// DoctorDeps so the checks can be tested without one.
import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { mastheadCommand } from './paths.js';
import { SCRATCH_MAX_AGE_DAYS, scratchPathLimit } from './service/scratch.js';
import { VERSION } from '../shared/protocol.js';
import type { ServiceManager } from './service/types.js';
import type { scratchUsage } from './service/scratch-size.js';

export interface Check {
  name: string;
  ok: boolean;
  /** ok, but worth a look. */
  warn?: boolean;
  detail: string;
  fix?: string;
}

export interface DoctorFs {
  /** null when the path does not exist. `mode` is only read off Windows. */
  stat(path: string): { isDirectory: boolean; mode: number } | null;
  writable(path: string): boolean;
}

export interface DoctorDeps {
  platform: NodeJS.Platform;
  /** process.versions.node */
  nodeVersion: string;
  findClaude(): Promise<{ path: string | null; version: string | null; error?: string }>;
  paths: { configDir: string; dataDir: string; secretFile: string };
  fs: DoctorFs;
  port: number;
  probe(port: number): Promise<'free' | 'ours' | 'other'>;
  service?: ServiceManager | null;
  /** The folder of the Agent SDK's private Claude Code binary package, or null when it is not installed. See `sdkBinaryPackage`. */
  sdkBinary(): string | null;
  /** The program that keeps the computer awake while agents work (server/service/awake.ts), or null where there is none, and whether it is on PATH. */
  awakeTool?(): { cmd: string | null; found: boolean };
  /** Windows: whether only the current user can reach a file (icacls). See isPrivate in transport/auth.ts. */
  isPrivate?(file: string): boolean;
  /** Linux: the running service's memory and child processes (server/service/usage.ts), null when not running. */
  serviceUsage?(): { memoryBytes: number | null; children: number | null; largest?: Array<{ name: string; bytes: number }> } | null;
  /** Linux: how agents' programs are grouped, as far as can be told from here (server/service/scopes.ts). */
  agentProcesses?(): AgentProcessesInfo | null;
  /** Masthead's own log file (server/service/logfile.ts) and its size, null when it does not exist yet. */
  logFile?: { path: string; size: number | null };
  /** os.totalmem() */
  totalMemory?: number;
  /** The running server's open agent programs and how many wait without a working place (/api/health), or null. */
  agentPrograms?(): Promise<{ open: number; parked: number } | null>;
  /** Linux: what /tmp is (server/service/usage.ts tmpInfo). */
  tmp?(): { path: string; fstype: string; size: number; free: number } | null;
  /** What the conversations' scratch folders hold (scratchUsage in server/service/scratch-size.ts), null when their folder does not exist. */
  scratch?(): ReturnType<typeof scratchUsage>;
  scratchRoot?: string;
  /** The saved teams: each one's name and the program of each level, the main assistant first (teamsFromSettings). */
  teams?(): DoctorTeam[];
  /** An agent program other than Claude Code, detected as the server does at start; null for one Masthead does not know. */
  detectProgram?(id: string): Promise<ProgramInfo | null>;
}

export interface AgentProcessesInfo {
  /** `systemctl --user` answers. */
  userManager: boolean;
  /** The system uses cgroup v2 only. */
  cgroupV2: boolean;
  /** systemd-run is on PATH. */
  systemdRun: boolean;
  /** MASTHEAD_AGENT_SCOPES=off in this shell or in the service's environment. */
  disabled: boolean;
  /** The live scopes of this data folder, largest first. */
  scopes: Array<{ name: string; memoryBytes: number | null; since: number | null }>;
  /** When the service last started (ms since the epoch): older scopes were kept from before it. */
  serviceSince: number | null;
  /** What the server said at its last start in its log file (scopes.ts lastScopeDecision), if known. */
  serverSays?: { scopes: boolean; why: string | null; at: number } | null;
  keep: boolean;
  limitMb: number;
  now: number;
}

export interface DoctorTeam {
  label: string;
  programs: string[];
}

/** What detection says about a program (a BackendInfo; never credentials). */
export interface ProgramInfo {
  label: string;
  available: boolean;
  path: string | null;
  version: string | null;
  signedIn: boolean | null;
  error?: string;
  warning?: string;
}

/** Programs `masthead doctor` always reports on, used by a team or not. Claude Code has its own check. */
const KNOWN_PROGRAMS = ['codex'];

/** The service using this share of RAM or more is worth a warning. */
export const MEMORY_WARN_SHARE = 0.5;
/** A tmpfs /tmp smaller than this, or with less than TMP_FREE_SHARE of it free, is worth a warning. */
export const TMP_SMALL_BYTES = 2 * 1024 ** 3;
export const TMP_FREE_SHARE = 0.2;
/** Scratch folders holding this much or more together are worth a warning. */
export const SCRATCH_WARN_BYTES = 5 * 1024 ** 3;

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}

export const MIN_NODE = 22;

/** The real file system for DoctorDeps.fs. */
export const systemDoctorFs: DoctorFs = {
  stat(path) {
    try {
      const s = statSync(path);
      return { isDirectory: s.isDirectory(), mode: s.mode };
    } catch {
      return null;
    }
  },
  writable(path) {
    try {
      accessSync(path, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  },
};

/**
 * Where the SDK's optional platform package (a private copy of Claude Code, which Masthead never runs)
 * is installed, resolved from the SDK as the SDK itself would find it; null when it is absent.
 */
export function sdkBinaryPackage(platform: string = process.platform, arch: string = process.arch, resolve?: (id: string) => string): string | null {
  let res = resolve;
  if (!res) {
    try {
      const sdk = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk');
      res = createRequire(sdk).resolve;
    } catch {
      return null;
    }
  }
  const base = `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`;
  for (const name of [base, `${base}-musl`]) {
    try {
      return dirname(res(`${name}/package.json`));
    } catch {
      // not this one
    }
  }
  return null;
}

function nodeCheck(version: string): Check {
  const major = Number(version.replace(/^v/, '').split('.')[0]);
  return major >= MIN_NODE
    ? { name: 'Node.js', ok: true, detail: `v${version.replace(/^v/, '')}` }
    : { name: 'Node.js', ok: false, detail: `v${version.replace(/^v/, '')} is too old`, fix: `Install Node.js ${MIN_NODE} or newer.` };
}

async function claudeCheck(deps: DoctorDeps): Promise<Check> {
  const name = 'Claude Code';
  const fix = 'Install Claude Code (https://code.claude.com/docs/en/setup) and sign in by running `claude` once.';
  try {
    const c = await deps.findClaude();
    if (!c.path) return { name, ok: false, detail: c.error ?? 'not found', fix };
    if (c.error || !c.version) return { name, ok: false, detail: `${c.path}: ${c.error ?? 'its version could not be read'}`, fix: `Check that \`${c.path} --version\` works.` };
    return { name, ok: true, detail: `${c.version} at ${c.path}` };
  } catch (e) {
    return { name, ok: false, detail: (e as Error).message, fix };
  }
}

/**
 * The teams in a settings file's contents (`settings.json`), read defensively: without a readable
 * file only the built-in Claude team, which always exists.
 */
export function teamsFromSettings(raw: unknown): DoctorTeam[] {
  const claude: DoctorTeam = { label: 'Claude', programs: ['claude-code', 'claude-code', 'claude-code', 'claude-code'] };
  const profiles = raw && typeof raw === 'object' ? (raw as { profiles?: unknown }).profiles : undefined;
  if (!Array.isArray(profiles)) return [claude];
  const out: DoctorTeam[] = [];
  for (const p of profiles as Array<{ id?: unknown; label?: unknown; tiers?: unknown }>) {
    if (!p || typeof p !== 'object' || !Array.isArray(p.tiers)) continue;
    const programs = (p.tiers as Array<{ backend?: unknown }>).map((t) => (t && typeof t.backend === 'string' ? t.backend : 'claude-code'));
    out.push({ label: typeof p.label === 'string' && p.label ? p.label : String(p.id ?? 'team'), programs });
  }
  if (!out.some((t) => t.label === 'Claude')) out.unshift(claude);
  return out;
}

function names(teams: DoctorTeam[]): string {
  return teams.map((t) => t.label).join(', ');
}

/**
 * One line per agent program other than Claude Code that a team uses (and Codex always): found or not,
 * its version, and whether it looks signed in as far as its own CLI says. Not used by any team: a plain
 * note. Used as some team's main assistant and not usable: a failure (that team cannot start); used only
 * by helper levels: a warning (those levels cannot start).
 */
async function programChecks(deps: DoctorDeps): Promise<Check[]> {
  if (!deps.teams || !deps.detectProgram) return [];
  const teams = deps.teams();
  const ids = [...new Set([...KNOWN_PROGRAMS, ...teams.flatMap((t) => t.programs)])].filter((id) => id !== 'claude-code' && id !== 'fake');
  const out: Check[] = [];
  for (const id of ids) {
    const using = teams.filter((t) => t.programs.includes(id));
    const leading = teams.filter((t) => t.programs[0] === id);
    let info: ProgramInfo | null;
    try {
      info = await deps.detectProgram(id);
    } catch (e) {
      info = { label: id, available: false, path: null, version: null, signedIn: null, error: (e as Error).message };
    }
    const name = info?.label ?? id;
    const usedBy = using.length ? `used by ${names(using)}` : 'no team uses it';
    if (!info) {
      out.push({ name, ok: true, warn: true, detail: `Masthead does not know this agent program; ${usedBy}`, fix: 'Edit those teams in the settings and choose another program.' });
      continue;
    }
    const signed = info.signedIn === true ? 'signed in' : info.signedIn === false ? 'not signed in' : 'sign-in not known';
    if (info.available) {
      const detail = `${info.version ?? '?'} at ${info.path ?? '?'}, ${signed}; ${usedBy}`;
      out.push({ name, ok: true, ...(info.warning ? { warn: true, fix: info.warning } : {}), detail });
      continue;
    }
    const found = info.path ? `${info.version ?? 'version unknown'} at ${info.path}, ${signed}` : 'not found';
    const why = info.error ?? `${name} cannot be used`;
    if (!using.length) out.push({ name, ok: true, detail: `${found}; ${usedBy}` });
    else if (leading.length) out.push({ name, ok: false, detail: `${found}; ${usedBy}`, fix: why });
    else out.push({ name, ok: true, warn: true, detail: `${found}; ${usedBy} (only for helpers, which cannot start)`, fix: why });
  }
  return out;
}

function folderCheck(deps: DoctorDeps, name: string, dir: string): Check {
  const s = deps.fs.stat(dir);
  // A folder that does not exist yet is made on first start.
  if (!s) return { name, ok: true, warn: true, detail: `${dir} does not exist yet (made on first start)` };
  if (!s.isDirectory) return { name, ok: false, detail: `${dir} is not a folder`, fix: `Move ${dir} out of the way.` };
  if (!deps.fs.writable(dir)) return { name, ok: false, detail: `${dir} is not writable`, fix: `Make ${dir} writable by your user.` };
  return { name, ok: true, detail: dir };
}

function secretCheck(deps: DoctorDeps): Check {
  const name = 'Secret';
  const file = deps.paths.secretFile;
  const s = deps.fs.stat(file);
  if (!s) return { name, ok: true, warn: true, detail: `${file} does not exist yet (made on first start)` };
  if (s.isDirectory) return { name, ok: false, detail: `${file} is a folder`, fix: `Remove ${file}; a new secret is made on the next start.` };
  // Windows has no POSIX modes: the file is private through the ACL of the user's profile folder.
  if (deps.platform === 'win32') {
    // Windows has no POSIX modes: the ACL is read (icacls) through deps.isPrivate.
    if (!deps.isPrivate) return { name, ok: true, warn: true, detail: `${file} (permissions not checked)` };
    return deps.isPrivate(file)
      ? { name, ok: true, detail: `${file} (only you have access)` }
      : { name, ok: false, detail: `${file} can be reached by others, or its permissions could not be read`, fix: `Delete ${file} and restart Masthead; a new private secret is made.` };
  }
  const mode = s.mode & 0o777;
  if (mode & 0o077) {
    return { name, ok: false, detail: `${file} can be read by others (mode ${mode.toString(8).padStart(3, '0')})`, fix: 'Restart Masthead: a secret others could read is replaced with a new one (sign in again with masthead).' };
  }
  return { name, ok: true, detail: `${file} (mode ${mode.toString(8).padStart(3, '0')})` };
}

async function portCheck(deps: DoctorDeps): Promise<Check> {
  const name = `Port ${deps.port}`;
  try {
    const p = await deps.probe(deps.port);
    if (p === 'free') return { name, ok: true, detail: 'free' };
    if (p === 'ours') return { name, ok: true, detail: 'served by this Masthead' };
    return { name, ok: false, detail: 'in use by another program', fix: `Stop that program, or use another port: ${mastheadCommand(deps.platform)} --port <n>.` };
  } catch (e) {
    return { name, ok: false, warn: true, detail: `could not be checked: ${(e as Error).message}` };
  }
}

async function serviceCheck(deps: DoctorDeps): Promise<Check> {
  const name = 'Service';
  if (!deps.service) return { name, ok: true, warn: true, detail: `none on ${deps.platform}; run Masthead with: ${mastheadCommand(deps.platform)}` };
  try {
    const s = await deps.service.status();
    if (!s.installed) return { name, ok: true, warn: true, detail: `not installed (${deps.service.kind})`, fix: `${mastheadCommand(deps.platform)} service install` };
    if (s.running === false) return { name, ok: false, detail: s.detail, fix: `${mastheadCommand(deps.platform)} service install` };
    if (s.outdated) return { name, ok: true, warn: true, detail: `${s.detail}; ${s.outdated}`, fix: `${mastheadCommand(deps.platform)} service install (or run scripts/install.sh again if you installed with it)` };
    return { name, ok: true, warn: s.running === null, detail: s.detail };
  } catch (e) {
    return { name, ok: false, warn: true, detail: `could not be checked: ${(e as Error).message}` };
  }
}

/** The GitHub release tarball of a Masthead version (Masthead is not published to the npm registry). */
export function releaseTarball(version: string): string {
  return `https://github.com/Luxorium/masthead/releases/download/v${version}/luxorium-masthead-${version}.tgz`;
}

/** "4 agent programs open (2 waiting without a working place)", or '' when not known. */
export function programsLine(p: { open: number; parked: number } | null | undefined): string {
  if (!p || !Number.isFinite(p.open)) return '';
  const n = `${p.open} agent program${p.open === 1 ? '' : 's'} open`;
  return p.parked > 0 ? `${n} (${p.parked} waiting without a working place)` : n;
}

function memoryCheck(deps: DoctorDeps, programs: { open: number; parked: number } | null = null): Check | null {
  if (!deps.serviceUsage || !deps.totalMemory) return null;
  let u: ReturnType<NonNullable<DoctorDeps['serviceUsage']>>;
  try {
    u = deps.serviceUsage();
  } catch {
    return null;
  }
  if (!u || u.memoryBytes === null) return null;
  const name = 'Service memory';
  const big = u.largest?.length ? `; largest: ${u.largest.map((p) => `${p.name} ${formatBytes(p.bytes)}`).join(', ')}` : '';
  const kids = u.children === null ? '' : `, ${u.children} other process${u.children === 1 ? '' : 'es'}`;
  // Programs' own memory (memory.stat anon): file cache is left out, the kernel gives it back when needed.
  const progs = programsLine(programs);
  const detail = `${formatBytes(u.memoryBytes)} of ${formatBytes(deps.totalMemory)} RAM in use by programs${kids}${big}${progs ? `; ${progs}` : ''}`;
  if (u.memoryBytes < deps.totalMemory * MEMORY_WARN_SHARE) return { name, ok: true, detail };
  return {
    name,
    ok: true,
    warn: true,
    detail: `${detail}: high; if memory runs out, the system stops programs and work can be lost`,
    fix: `Close conversations you no longer need and ask agents to close programs they have finished with.${programs && programs.parked > 0 ? ' Waiting helpers that gave their place to others keep their programs open. Switch off "Waiting helpers give their place to others" in Settings, Advanced, to keep fewer open.' : ''}`,
  };
}

/** Memory (Linux service) with the open agent programs in it; elsewhere the programs on a line of their own. And /tmp. */
async function usageChecks(deps: DoctorDeps): Promise<Check[]> {
  const programs = (await deps.agentPrograms?.().catch(() => null)) ?? null;
  const memory = memoryCheck(deps, programs);
  const progs = programsLine(programs);
  const own: Check | null = !memory && progs ? { name: 'Agent programs', ok: true, detail: progs } : null;
  return [memory, own, await agentProcessesCheck(deps), tmpCheck(deps)].filter((c): c is Check => c !== null);
}

function ago(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

async function agentProcessesCheck(deps: DoctorDeps): Promise<Check | null> {
  const name = 'Agent processes';
  if (deps.platform === 'win32') return { name, ok: true, detail: "each agent's programs are stopped together as a process tree (taskkill /T); no memory groups per agent on Windows" };
  if (deps.platform !== 'linux') return { name, ok: true, detail: "each agent's programs are stopped together as a process group; no memory groups per agent on this system" };
  let a: AgentProcessesInfo | null = null;
  try {
    a = deps.agentProcesses?.() ?? null;
  } catch {
    return null;
  }
  if (!a) return null;
  const inside = "agents' programs run inside Masthead's own process group, as before";
  if (a.disabled) return { name, ok: true, detail: `switched off with MASTHEAD_AGENT_SCOPES=off: ${inside}` };
  if (!a.userManager) return { name, ok: true, detail: `no systemd user manager: ${inside}` };
  if (!a.cgroupV2) return { name, ok: true, detail: `the system does not use cgroup v2 only: ${inside}` };
  if (!a.systemdRun) return { name, ok: true, warn: true, detail: `systemd-run was not found: ${inside}`, fix: 'Install systemd-run (part of systemd) to give each agent its own memory group.' };
  let running = false;
  try {
    running = (await deps.service?.status())?.running === true;
  } catch {
    running = false;
  }
  if (!running && !a.scopes.length) {
    return { name, ok: true, detail: `Masthead is not running as the systemd user service: ${inside}; as the service (${mastheadCommand(deps.platform)} service install) each agent gets its own` };
  }
  // The running service's own word, from its log, when it is from this run of the service.
  const said = a.serverSays && a.serviceSince !== null && a.serverSays.at >= a.serviceSince - 60_000 ? a.serverSays : null;
  if (said && !said.scopes && !a.scopes.length) return { name, ok: true, warn: true, detail: `the running service keeps ${inside.replace("agents' programs run", "agents' programs")}${said.why ? ` (${said.why})` : ''}` };
  const known = a.scopes.filter((x) => x.memoryBytes !== null);
  const total = known.reduce((n, x) => n + (x.memoryBytes ?? 0), 0);
  const kept = a.serviceSince === null ? [] : a.scopes.filter((x) => x.since !== null && x.since < a!.serviceSince!);
  const top = a.scopes.slice(0, 4).map((x) => `${x.name} ${x.memoryBytes === null ? '?' : formatBytes(x.memoryBytes)}`).join(', ');
  const parts = [
    `each agent in its own systemd scope outside masthead.service: ${a.scopes.length} running${a.scopes.length ? `, ${formatBytes(total)} in use by their programs (${top})` : ''}`,
    ...(kept.length ? [`kept from before the last restart: ${kept.map((x) => `${x.name} (${ago(a!.now - x.since!)}, ${x.memoryBytes === null ? '?' : formatBytes(x.memoryBytes)})`).join(', ')}`] : []),
    a.limitMb > 0 ? `memory limit per agent ${formatBytes(a.limitMb * 1024 ** 2)}` : 'no memory limit per agent',
    `programs kept through a restart: ${a.keep ? 'yes' : 'no'}`,
  ];
  const detail = parts.join('; ');
  if (deps.totalMemory && total >= deps.totalMemory * MEMORY_WARN_SHARE) {
    return { name, ok: true, warn: true, detail: `${detail}: high`, fix: 'Stop agents you no longer need, or set a memory limit per agent in Settings.' };
  }
  return { name, ok: true, detail };
}

function logCheck(deps: DoctorDeps): Check | null {
  if (!deps.logFile) return null;
  const { path, size } = deps.logFile;
  const shown = size === null ? '' : size < 1024 ** 2 ? `${Math.ceil(size / 1024)} KB` : formatBytes(size);
  return { name: 'Log file', ok: true, detail: size === null ? `${path} (made on the next start)` : `${path} (${shown}; Masthead's own lines, the newest at the end)` };
}

function tmpCheck(deps: DoctorDeps): Check | null {
  if (!deps.tmp) return null;
  const t = deps.tmp();
  if (!t || t.fstype !== 'tmpfs' || t.size <= 0) return null;
  const name = 'Temporary folder';
  const detail = `${t.path} is in memory (tmpfs): ${formatBytes(t.free)} free of ${formatBytes(t.size)}`;
  const small = t.size < TMP_SMALL_BYTES;
  const full = t.free < t.size * TMP_FREE_SHARE;
  if (!small && !full) return { name, ok: true, detail };
  return {
    name,
    ok: true,
    warn: true,
    detail: `${detail}${full ? ': nearly full' : ': small'}`,
    fix: `Masthead's agents use their own scratch folders on disk; other programs still use ${t.path}. Remove what you no longer need from ${t.path}, or make it larger (systemctl edit tmp.mount, Options=size=...).`,
  };
}

function sdkBinaryCheck(deps: DoctorDeps): Check {
  const name = 'SDK private binary';
  const dir = deps.sdkBinary();
  if (!dir) return { name, ok: true, detail: 'not installed (Masthead runs your own Claude Code)' };
  return {
    name,
    ok: true,
    warn: true,
    detail: `${dir} holds an unused private copy of Claude Code`,
    // npm ignores --omit=optional for a global install; os/cpu "none" skips every platform package.
    // Masthead is not on the npm registry: it installs from the release tarball of this version, downloaded
    // first because npm 12 refuses to install from an address (allow-remote defaults to none).
    fix: `Reinstall without it: download ${releaseTarball(VERSION)} and the release's SHA256SUMS, check the sum, then run npm i -g --os=none --cpu=none ./luxorium-masthead-${VERSION}.tgz (the install commands in docs/guide/installing.md do exactly this)`,
  };
}

function awakeCheck(deps: DoctorDeps): Check | null {
  if (!deps.awakeTool) return null;
  const name = 'Keep awake';
  const t = deps.awakeTool();
  if (!t.cmd) return { name, ok: true, warn: true, detail: `not supported on ${deps.platform}; the computer may sleep while agents work` };
  if (!t.found) return { name, ok: true, warn: true, detail: `${t.cmd} was not found; the computer may sleep while agents work`, fix: deps.platform === 'linux' ? 'Install systemd (systemd-inhibit), or keep the computer awake yourself' : undefined };
  return { name, ok: true, detail: `${t.cmd} holds off idle sleep while agents work` };
}

function scratchPathCheck(deps: DoctorDeps): Check | null {
  const length = deps.scratchRoot && scratchPathLimit(deps.scratchRoot, deps.platform);
  if (!length || length.bytes <= length.max) return null;
  return {
    name: 'Agent temporary folder path',
    ok: true,
    warn: true,
    detail: `programs started by agents, such as browsers, may fail to start because their temporary path is ${length.bytes} bytes (limit ${length.max})`,
    fix: deps.platform === 'linux'
      ? 'Set XDG_CACHE_HOME to a shorter private path on disk for Masthead and restart it. If using MASTHEAD_DATA_DIR, use a shorter path for that folder instead.'
      : 'Use a shorter private path on disk for MASTHEAD_DATA_DIR and restart Masthead. See the guide before moving existing data.',
  };
}

function scratchCheck(deps: DoctorDeps): Check | null {
  if (!deps.scratch) return null;
  let u: ReturnType<NonNullable<DoctorDeps['scratch']>>;
  try {
    u = deps.scratch();
  } catch {
    return null;
  }
  if (!u) return null;
  const name = 'Scratch folders';
  const n = u.chats.length;
  if (!n && !u.total) return { name, ok: true, detail: 'empty' };
  const largest = u.chats.slice(0, 3).map((c) => `${c.id.slice(0, 8)} ${formatBytes(c.bytes)}`);
  const detail = `${u.partial ? 'at least ' : ''}${formatBytes(u.total)} in ${n} chat${n === 1 ? '' : 's'}${largest.length ? `; largest: ${largest.join(', ')}` : ''}`;
  if (u.total < SCRATCH_WARN_BYTES) return { name, ok: true, detail };
  return {
    name,
    ok: true,
    warn: true,
    detail: `${detail}: large`,
    fix: `Scratch folders go with their chat, and at start for chats idle ${SCRATCH_MAX_AGE_DAYS} days. Delete chats you no longer need, or remove a chat's folder from ${u.root} when no agent of it is working.`,
  };
}

export async function doctor(deps: DoctorDeps): Promise<Check[]> {
  return [
    nodeCheck(deps.nodeVersion),
    await claudeCheck(deps),
    ...(await programChecks(deps)),
    folderCheck(deps, 'Config folder', deps.paths.configDir),
    folderCheck(deps, 'Data folder', deps.paths.dataDir),
    secretCheck(deps),
    await portCheck(deps),
    await serviceCheck(deps),
    ...(await usageChecks(deps)),
    sdkBinaryCheck(deps),
    ...[awakeCheck(deps), logCheck(deps)].filter((c): c is Check => c !== null),
    ...[scratchPathCheck(deps), scratchCheck(deps)].filter((c): c is Check => c !== null),
  ];
}

export function formatChecks(checks: readonly Check[]): string {
  return checks
    .map((c) => {
      const mark = !c.ok ? 'FAIL' : c.warn ? 'WARN' : ' OK ';
      const line = `[${mark}] ${c.name}: ${c.detail}`;
      return c.fix && (!c.ok || c.warn) ? `${line}\n       fix: ${c.fix}` : line;
    })
    .join('\n');
}

/** 0 when every check is ok (warnings included), else 1. */
export function doctorExitCode(checks: readonly Check[]): number {
  return checks.every((c) => c.ok) ? 0 : 1;
}
