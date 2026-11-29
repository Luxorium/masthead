// The out-of-memory restart notice, the per-conversation scratch folders and the doctor's memory, /tmp,
// agent processes and log file checks. Nothing here runs systemctl; files go to a fresh temporary folder.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { doctor, type AgentProcessesInfo, type DoctorDeps } from '../server/doctor.ts';
import type { ServiceManager } from '../server/service/types.ts';
import { LAST_STOP_FILE, lastStopNotice, parseLastStop, takeLastStop } from '../server/service/laststop.ts';
import { WALK_MAX_DEPTH, WALK_MAX_ENTRIES, ensureScratch, newestChange, removeScratch, scratchDir, scratchEnv, scratchRoots, scratchPathLimit, sweepScratch } from '../server/service/scratch.ts';
import { mountType, parseUsageShow, serviceUsage } from '../server/service/usage.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'masthead-health-'));

test('last stop: only an out-of-memory stop gives a notice', () => {
  const notice = (t: string) => lastStopNotice(parseLastStop(t));
  // Seen with real systemd units (OOMPolicy=stop, then continue with the main process killed, then a plain stop).
  assert.equal(notice('oom-kill killed TERM 1\n'), 'Masthead was restarted because the computer ran out of memory.');
  assert.match(notice('signal killed KILL 1') ?? '', /ran out of memory/);
  assert.equal(notice('signal killed KILL 0'), null, 'a SIGKILL without an OOM kill is not blamed on memory');
  assert.equal(notice('signal killed KILL'), null);
  assert.equal(notice('success killed TERM 1'), null, 'a clean stop after an agent process was OOM-killed');
  assert.equal(notice('exit-code exited 1 0'), null);
  assert.equal(notice(''), null);
  assert.deepEqual(parseLastStop('signal killed KILL 3'), { result: 'signal', code: 'killed', status: 'KILL', oomKills: 3 });
});

test('last stop: the marker is read once, and only under systemd', () => {
  const dir = temp();
  try {
    writeFileSync(join(dir, LAST_STOP_FILE), 'oom-kill killed TERM 2\n');
    assert.equal(takeLastStop({ XDG_RUNTIME_DIR: dir }), null, 'not a systemd service: left alone');
    assert.ok(existsSync(join(dir, LAST_STOP_FILE)));
    // A Masthead started from a shell inside the service inherits INVOCATION_ID; it is not the unit's main process.
    assert.equal(takeLastStop({ XDG_RUNTIME_DIR: dir, INVOCATION_ID: 'x', SYSTEMD_EXEC_PID: '41' }, 42), null, 'not the main process: left alone');
    assert.ok(existsSync(join(dir, LAST_STOP_FILE)));
    assert.equal(takeLastStop({ XDG_RUNTIME_DIR: dir, INVOCATION_ID: 'x', SYSTEMD_EXEC_PID: '42' }, 42)?.result, 'oom-kill');
    writeFileSync(join(dir, LAST_STOP_FILE), 'oom-kill killed TERM 2\n');
    assert.equal(takeLastStop({ XDG_RUNTIME_DIR: dir, INVOCATION_ID: 'x' })?.result, 'oom-kill', 'an older systemd without SYSTEMD_EXEC_PID');
    assert.ok(!existsSync(join(dir, LAST_STOP_FILE)), 'removed after reading');
    assert.equal(takeLastStop({ XDG_RUNTIME_DIR: dir, INVOCATION_ID: 'x' }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scratch: the root per platform, and MASTHEAD_DATA_DIR keeps it with the data', () => {
  assert.deepEqual(scratchRoots('linux', {}, '/home/name', '/d'), { root: '/home/name/.cache/mh', legacy: '/home/name/.cache/masthead/scratch' });
  assert.deepEqual(scratchRoots('linux', { XDG_CACHE_HOME: '/c' }, '/h', '/d'), { root: '/c/mh', legacy: '/c/masthead/scratch' });
  assert.deepEqual(scratchRoots('linux', { MASTHEAD_DATA_DIR: '/d' }, '/h', '/d'), { root: '/d/s', legacy: '/d/scratch' });
  assert.equal(scratchRoots('darwin', {}, '/Users/name', '/d').root, '/Users/name/Library/Caches/mh');
  assert.equal(scratchRoots('win32', { LOCALAPPDATA: 'C:\\L' }, 'C:\\U', 'C:\\d').root, 'C:\\L\\Masthead\\Cache\\s');
  const linux = scratchPathLimit(scratchRoots('linux', {}, '/home/name', '/d').root, 'linux')!;
  const mac = scratchPathLimit(scratchRoots('darwin', {}, '/Users/name', '/d').root, 'darwin')!;
  assert.ok(linux.bytes <= 45);
  assert.ok(mac.bytes <= mac.max);
  assert.throws(() => scratchDir('/r', '../x', 'linux'), /not a conversation id/);
  assert.throws(() => scratchDir('/r', '', 'linux'), /not a conversation id/);
  assert.deepEqual(scratchEnv('/r/a', 'linux'), { TMPDIR: '/r/a', CLAUDE_CODE_TMPDIR: '/r/a' });
  assert.deepEqual(scratchEnv('C:\\r\\a', 'win32'), { TMPDIR: 'C:\\r\\a', CLAUDE_CODE_TMPDIR: 'C:\\r\\a', TMP: 'C:\\r\\a', TEMP: 'C:\\r\\a' });
});

test('scratch: made private, removed with the conversation, swept when gone or old', () => {
  const root = join(temp(), 'scratch');
  try {
    const a = ensureScratch(root, 'conv-a');
    if (process.platform !== 'win32') assert.equal(statSync(a).mode & 0o777, 0o700);
    mkdirSync(join(a, 'chromium-profile', 'Default'), { recursive: true });
    writeFileSync(join(a, 'chromium-profile', 'Default', 'x'), 'x');
    removeScratch(root, 'conv-a');
    assert.ok(!existsSync(a));
    removeScratch(root, 'conv-a'); // nothing there: no error

    const now = Date.now();
    for (const id of ['live', 'gone', 'old', 'oldbusy']) ensureScratch(root, id);
    const past = new Date(now - 10 * 86_400_000);
    utimesSync(join(root, 'old'), past, past);
    utimesSync(join(root, 'oldbusy'), past, past);
    mkdirSync(join(root, 'not an id'));
    const removed = sweepScratch(root, { exists: (id) => id !== 'gone', busy: (id) => id === 'oldbusy', now });
    assert.deepEqual(removed.sort(), ['gone', 'old']);
    assert.ok(existsSync(join(root, 'live')) && existsSync(join(root, 'oldbusy')) && existsSync(join(root, 'not an id')));
    assert.deepEqual(sweepScratch(join(root, 'missing'), { exists: () => true }), []);
  } finally {
    rmSync(join(root, '..'), { recursive: true, force: true });
  }
});

test('scratch: files written deep inside keep a folder, and so does recent activity in its conversation', () => {
  const root = join(temp(), 'scratch');
  try {
    const now = Date.now();
    const past = new Date(now - 10 * 86_400_000);
    const age = (p: string) => utimesSync(p, past, past);
    // A browser profile in use: only a file three levels down changed recently.
    const deep = ensureScratch(root, 'deep');
    mkdirSync(join(deep, 'profile', 'Default', 'Cache'), { recursive: true });
    writeFileSync(join(deep, 'profile', 'Default', 'Cache', 'f'), 'x');
    for (const p of [join(deep, 'profile', 'Default', 'Cache'), join(deep, 'profile', 'Default'), join(deep, 'profile'), deep]) age(p);
    // Nothing changed inside for 10 days, but the conversation was used yesterday.
    const used = ensureScratch(root, 'used');
    writeFileSync(join(used, 'f'), 'x');
    age(join(used, 'f'));
    age(used);
    // Neither: swept.
    const stale = ensureScratch(root, 'stale');
    writeFileSync(join(stale, 'f'), 'x');
    age(join(stale, 'f'));
    age(stale);
    const removed = sweepScratch(root, { exists: () => true, activeAt: (id) => (id === 'used' ? now - 86_400_000 : now - 30 * 86_400_000), now });
    assert.deepEqual(removed, ['stale']);
    assert.ok(existsSync(deep) && existsSync(used));
  } finally {
    rmSync(join(root, '..'), { recursive: true, force: true });
  }
});

test('scratch: the walk is bounded; a folder past its limits counts as changed now', () => {
  const root = join(temp(), 'scratch');
  try {
    const now = Date.now();
    const past = new Date(now - 10 * 86_400_000);
    const wide = ensureScratch(root, 'wide');
    for (let i = 0; i <= WALK_MAX_ENTRIES; i++) writeFileSync(join(wide, `f${i}`), '');
    assert.equal(newestChange(wide, now), now, 'too many entries');
    let d = ensureScratch(root, 'tall');
    for (let i = 0; i <= WALK_MAX_DEPTH; i++) d = join(d, 'd');
    mkdirSync(d, { recursive: true });
    assert.equal(newestChange(join(root, 'tall'), now), now, 'too deep');
    const small = ensureScratch(root, 'small');
    writeFileSync(join(small, 'f'), '');
    utimesSync(join(small, 'f'), past, past);
    utimesSync(small, past, past);
    assert.ok(Math.abs(newestChange(small, now) - past.getTime()) < 1000);
  } finally {
    rmSync(join(root, '..'), { recursive: true, force: true });
  }
});

test('scratch: a scratch folder that is a link is kept, and its target is never walked or removed', { skip: process.platform === 'win32' && 'symlinks need privileges on Windows' }, () => {
  const base = temp();
  const root = join(base, 'scratch');
  try {
    const now = Date.now();
    const past = new Date(now - 30 * 86_400_000);
    const target = join(base, 'elsewhere');
    mkdirSync(target);
    writeFileSync(join(target, 'keep-me'), 'x');
    utimesSync(join(target, 'keep-me'), past, past);
    utimesSync(target, past, past);
    mkdirSync(root);
    symlinkSync(target, join(root, 'linked'));
    assert.equal(newestChange(join(root, 'linked'), now), now, 'a link counts as changed now');
    assert.deepEqual(sweepScratch(root, { exists: () => true, activeAt: () => now - 30 * 86_400_000, now }), []);
    assert.ok(lstatSync(join(root, 'linked')).isSymbolicLink());
    // A link whose conversation is gone: the link goes, never what it points to.
    assert.deepEqual(sweepScratch(root, { exists: () => false, now }), ['linked']);
    assert.ok(existsSync(join(target, 'keep-me')));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('usage: systemctl show and the cgroup give memory and child processes', () => {
  assert.equal(parseUsageShow('ActiveState=inactive\nMemoryCurrent=[not set]\nControlGroup=\n'), null);
  assert.deepEqual(parseUsageShow('ActiveState=active\nMemoryCurrent=[not set]\nControlGroup=\n'), { memoryBytes: null, cgroup: null });
  const run = () => ({ status: 0, stdout: 'ActiveState=active\nMemoryCurrent=3971000000\nControlGroup=/user.slice/m.service\n', stderr: '' });
  const files: Record<string, string> = { '/sys/fs/cgroup/user.slice/m.service/cgroup.procs': '10\n11\n12\n' };
  // Without memory.stat: MemoryCurrent as before.
  assert.deepEqual(serviceUsage(run, (p) => files[p] ?? (() => { throw new Error('ENOENT'); })()), { memoryBytes: 3971000000, children: 2, largest: [] });
  assert.deepEqual(serviceUsage(run, () => { throw new Error('ENOENT'); }), { memoryBytes: 3971000000, children: null, largest: [] });
  // With it: programs' own memory (anon), not page cache; the largest programs by RssAnon, summed by name.
  files['/sys/fs/cgroup/user.slice/m.service/memory.stat'] = 'anon 1500000000\nfile 2400000000\n';
  files['/proc/10/status'] = 'Name:\tnode\nRssAnon:\t  200000 kB\n';
  files['/proc/11/status'] = 'Name:\tchromium\nRssAnon:\t  500000 kB\n';
  files['/proc/12/status'] = 'Name:\tchromium\nRssAnon:\t  300000 kB\n';
  assert.deepEqual(serviceUsage(run, (p) => files[p] ?? (() => { throw new Error('ENOENT'); })()), {
    memoryBytes: 1500000000,
    children: 2,
    largest: [{ name: 'chromium', bytes: 800000 * 1024 }, { name: 'node', bytes: 200000 * 1024 }],
  });
  assert.equal(serviceUsage(() => ({ status: 1, stdout: '', stderr: 'no bus' })), null);
});

test('usage: the mount type of /tmp is the longest matching mount point', () => {
  const mounts = 'sysfs /sys sysfs rw 0 0\n/dev/sda1 / ext4 rw 0 0\ntmpfs /tmp tmpfs rw,size=1g 0 0\ntmpfs /tmpx tmpfs rw 0 0\n';
  assert.equal(mountType(mounts, '/tmp'), 'tmpfs');
  assert.equal(mountType('/dev/sda1 / ext4 rw 0 0\n', '/tmp'), 'ext4');
  assert.equal(mountType(mounts, '/tmpy'), 'ext4');
});

const GB = 1024 ** 3;
function deps(extra: Partial<DoctorDeps>): DoctorDeps {
  return {
    platform: 'linux',
    nodeVersion: '24.0.0',
    findClaude: async () => ({ path: '/c', version: '2' }),
    paths: { configDir: '/c', dataDir: '/d', secretFile: '/d/secret' },
    fs: { stat: () => null, writable: () => true },
    port: 7803,
    probe: async () => 'free',
    service: null,
    sdkBinary: () => null,
    ...extra,
  };
}
const find = async (d: DoctorDeps, name: string) => (await doctor(d)).find((c) => c.name === name);

test('doctor: service memory is a warning from half the RAM, with the child processes', async () => {
  const low = await find(deps({ totalMemory: 8 * GB, serviceUsage: () => ({ memoryBytes: 2 * GB, children: 130 }) }), 'Service memory');
  assert.deepEqual([low?.ok, low?.warn, low?.detail], [true, undefined, '2.0 GB of 8.0 GB RAM in use by programs, 130 other processes']);
  const high = await find(deps({ totalMemory: 7.7 * GB, serviceUsage: () => ({ memoryBytes: 3.9 * GB, children: 130, largest: [{ name: 'cc1plus', bytes: 2 * GB }, { name: 'node', bytes: 0.5 * GB }] }) }), 'Service memory');
  assert.equal(high?.warn, true);
  assert.match(high?.detail ?? '', /^3\.9 GB of 7\.7 GB RAM in use by programs, 130 other processes; largest: cc1plus 2\.0 GB, node 512 MB: high/);
  assert.equal(await find(deps({ totalMemory: 8 * GB, serviceUsage: () => null }), 'Service memory'), undefined, 'not running: no line');
  assert.equal(await find(deps({ totalMemory: 8 * GB }), 'Service memory'), undefined);
});

test('doctor: a small or nearly full tmpfs /tmp is a warning; a disk /tmp says nothing', async () => {
  const tmp = (fstype: string, size: number, free: number) => deps({ tmp: () => ({ path: '/tmp', fstype, size, free }) });
  assert.equal((await find(tmp('tmpfs', 16 * GB, 10 * GB), 'Temporary folder'))?.warn, undefined);
  assert.match((await find(tmp('tmpfs', 16 * GB, 1 * GB), 'Temporary folder'))?.detail ?? '', /nearly full/);
  assert.match((await find(tmp('tmpfs', 1 * GB, 0.9 * GB), 'Temporary folder'))?.detail ?? '', /: small$/);
  assert.equal(await find(tmp('ext4', 1 * GB, 0), 'Temporary folder'), undefined);
});

// ---- agents' processes and the log file ----

const MB = 1024 ** 2;
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
function agents(extra: Partial<AgentProcessesInfo> = {}): AgentProcessesInfo {
  return { userManager: true, cgroupV2: true, systemdRun: true, disabled: false, scopes: [], serviceSince: null, keep: false, limitMb: 0, now: NOW, ...extra };
}
function serviceRunning(running: boolean | null): ServiceManager {
  return {
    kind: 'systemd',
    install: async () => [],
    uninstall: async () => [],
    status: async () => ({ installed: true, running, port: 7717, detail: running ? 'running' : 'stopped' }),
    serves: () => true,
  };
}
const inside = "agents' programs run inside Masthead's own process group, as before";

test('doctor: agent processes on Windows and macOS: process trees, no memory groups', async () => {
  const win = await find(deps({ platform: 'win32', agentProcesses: () => agents() }), 'Agent processes');
  assert.deepEqual([win?.ok, win?.warn], [true, undefined]);
  assert.match(win?.detail ?? '', /process tree \(taskkill \/T\); no memory groups per agent on Windows/);
  const mac = await find(deps({ platform: 'darwin' }), 'Agent processes');
  assert.equal(mac?.detail, "each agent's programs are stopped together as a process group; no memory groups per agent on this system");
});

test('doctor: agent processes on Linux without scopes: why, in words', async () => {
  const line = async (a: Partial<AgentProcessesInfo>, service: ServiceManager | null = null) => find(deps({ agentProcesses: () => agents(a), service }), 'Agent processes');
  assert.equal(await find(deps({}), 'Agent processes'), undefined, 'nothing to tell from: no line');
  assert.equal(await find(deps({ agentProcesses: () => null }), 'Agent processes'), undefined);
  assert.equal(await find(deps({ agentProcesses: () => { throw new Error('x'); } }), 'Agent processes'), undefined);
  assert.equal((await line({ disabled: true }))?.detail, `switched off with MASTHEAD_AGENT_SCOPES=off: ${inside}`);
  assert.equal((await line({ userManager: false }))?.detail, `no systemd user manager: ${inside}`);
  assert.equal((await line({ cgroupV2: false }))?.detail, `the system does not use cgroup v2 only: ${inside}`);
  const noRun = await line({ systemdRun: false });
  assert.deepEqual([noRun?.ok, noRun?.warn, noRun?.detail], [true, true, `systemd-run was not found: ${inside}`]);
  assert.match(noRun?.fix ?? '', /systemd-run/);
  const notRunning = await line({}, serviceRunning(false));
  assert.equal(notRunning?.detail, `Masthead is not running as the systemd user service: ${inside}; as the service (masthead service install) each agent gets its own`);
  assert.equal(notRunning?.warn, undefined);
  assert.equal((await line({}))?.detail, notRunning?.detail, 'no service at all: the same');
});

test('doctor: agent processes with scopes: largest first, kept ones from before the restart, limit and keeping', async () => {
  const scopes = [
    { name: 'Bravo', memoryBytes: 1.1 * GB, since: NOW - 30 * 60_000 },
    { name: 'Alpha', memoryBytes: 310 * MB, since: NOW - 3 * 3_600_000 - 5 * 60_000 },
    { name: 'Codex', memoryBytes: null, since: null },
  ];
  const keep = await find(deps({ service: serviceRunning(true), totalMemory: 16 * GB, agentProcesses: () => agents({ scopes, serviceSince: NOW - 3_600_000, keep: true, limitMb: 2048 }) }), 'Agent processes');
  assert.deepEqual([keep?.ok, keep?.warn], [true, undefined]);
  assert.equal(
    keep?.detail,
    'each agent in its own systemd scope outside masthead.service: 3 running, 1.4 GB in use by their programs (Bravo 1.1 GB, Alpha 310 MB, Codex ?); ' +
      'kept from before the last restart: Alpha (3 h 5 min, 310 MB); memory limit per agent 2.0 GB; programs kept through a restart: yes',
  );
  const plain = await find(deps({ service: serviceRunning(true), agentProcesses: () => agents({ scopes: scopes.slice(0, 1) }) }), 'Agent processes');
  assert.equal(plain?.detail, 'each agent in its own systemd scope outside masthead.service: 1 running, 1.1 GB in use by their programs (Bravo 1.1 GB); no memory limit per agent; programs kept through a restart: no');
  const none = await find(deps({ service: serviceRunning(true), agentProcesses: () => agents() }), 'Agent processes');
  assert.equal(none?.detail, 'each agent in its own systemd scope outside masthead.service: 0 running; no memory limit per agent; programs kept through a restart: no');
  // The running service said in its log that it could not use scopes: that, not a guess.
  const said = (scopes: boolean, at: number) => agents({ serviceSince: NOW - 3_600_000, serverSays: { scopes, why: scopes ? null : 'systemd-run cannot make a scope here: no bus', at } });
  const refused = await find(deps({ service: serviceRunning(true), agentProcesses: () => said(false, NOW - 3_590_000) }), 'Agent processes');
  assert.deepEqual([refused?.warn, refused?.detail], [true, "the running service keeps agents' programs inside Masthead's own process group, as before (systemd-run cannot make a scope here: no bus)"]);
  const stale = await find(deps({ service: serviceRunning(true), agentProcesses: () => said(false, NOW - 2 * 3_600_000) }), 'Agent processes');
  assert.equal(stale?.detail, none?.detail, 'a line from an earlier run of the service is not believed');
  assert.equal((await find(deps({ service: serviceRunning(true), agentProcesses: () => said(true, NOW - 3_590_000) }), 'Agent processes'))?.detail, none?.detail);
  // The service stopped while kept scopes live on: still listed.
  const kept = await find(deps({ service: serviceRunning(false), agentProcesses: () => agents({ scopes: [{ name: 'Alpha', memoryBytes: 20 * MB, since: NOW - 10 * 60_000 }], keep: true }) }), 'Agent processes');
  assert.match(kept?.detail ?? '', /^each agent in its own systemd scope outside masthead\.service: 1 running, 20 MB in use by their programs \(Alpha 20 MB\)/);
  // At most four named.
  const five = ['A', 'B', 'C', 'D', 'E'].map((name, i) => ({ name, memoryBytes: (50 - i) * MB, since: null }));
  const many = await find(deps({ service: serviceRunning(true), agentProcesses: () => agents({ scopes: five }) }), 'Agent processes');
  assert.match(many?.detail ?? '', /5 running, 240 MB in use by their programs \(A 50 MB, B 49 MB, C 48 MB, D 47 MB\);/);
});

test('doctor: agent processes is a warning from half the RAM', async () => {
  const at = (bytes: number) => find(deps({ service: serviceRunning(true), totalMemory: 8 * GB, agentProcesses: () => agents({ scopes: [{ name: 'Bravo', memoryBytes: bytes, since: null }] }) }), 'Agent processes');
  const below = await at(4 * GB - 1);
  assert.equal(below?.warn, undefined);
  const high = await at(4 * GB);
  assert.deepEqual([high?.ok, high?.warn], [true, true]);
  assert.match(high?.detail ?? '', /: high$/);
  assert.match(high?.fix ?? '', /memory limit per agent in Settings/);
});

test('doctor: the log file line, before and after it exists', async () => {
  assert.equal(await find(deps({}), 'Log file'), undefined);
  const missing = await find(deps({ logFile: { path: '/d/masthead.log', size: null } }), 'Log file');
  assert.deepEqual([missing?.ok, missing?.warn, missing?.detail], [true, undefined, '/d/masthead.log (made on the next start)']);
  assert.equal((await find(deps({ logFile: { path: '/d/masthead.log', size: 2048 } }), 'Log file'))?.detail, "/d/masthead.log (2 KB; Masthead's own lines, the newest at the end)");
  assert.equal((await find(deps({ logFile: { path: '/d/masthead.log', size: 1500 } }), 'Log file'))?.detail, "/d/masthead.log (2 KB; Masthead's own lines, the newest at the end)", 'rounded up');
  assert.equal((await find(deps({ logFile: { path: '/d/masthead.log', size: 2 * MB } }), 'Log file'))?.detail, "/d/masthead.log (2 MB; Masthead's own lines, the newest at the end)");
});
