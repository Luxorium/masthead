// `masthead doctor` with every probe faked.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { doctor, doctorExitCode, formatChecks, programsLine, SCRATCH_WARN_BYTES, sdkBinaryPackage, systemDoctorFs, teamsFromSettings, type Check, type DoctorDeps, type ProgramInfo } from '../server/doctor.ts';
import type { ServiceManager, ServiceStatus } from '../server/service/types.ts';
import { VERSION } from '../shared/protocol.ts';

const paths = { configDir: '/c/masthead', dataDir: '/d/masthead', secretFile: '/d/masthead/secret' };

function svc(status: ServiceStatus | Error): ServiceManager {
  return {
    kind: 'systemd',
    install: async () => [],
    uninstall: async () => [],
    status: async () => {
      if (status instanceof Error) throw status;
      return status;
    },
    serves: () => false,
  };
}

function deps(over: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    platform: 'linux',
    nodeVersion: '22.12.0',
    findClaude: async () => ({ path: '/u/bin/claude', version: '2.1.0 (Claude Code)' }),
    paths,
    fs: {
      stat: (p) => (p === paths.secretFile ? { isDirectory: false, mode: 0o100600 } : { isDirectory: true, mode: 0o40700 }),
      writable: () => true,
    },
    port: 7720,
    probe: async () => 'free',
    service: svc({ installed: true, running: true, port: 7720, detail: 'masthead.service active, port 7720' }),
    sdkBinary: () => null,
    ...over,
  };
}

const byName = (checks: Check[], prefix: string) => checks.find((c) => c.name.startsWith(prefix))!;

test('doctor: a healthy system passes every check', async () => {
  const checks = await doctor(deps());
  assert.deepEqual(
    checks.map((c) => c.name),
    ['Node.js', 'Claude Code', 'Config folder', 'Data folder', 'Secret', 'Port 7720', 'Service', 'SDK private binary'],
  );
  assert.ok(checks.every((c) => c.ok && !c.warn), formatChecks(checks));
  assert.equal(doctorExitCode(checks), 0);
  assert.match(byName(checks, 'Claude Code').detail, /2\.1\.0 \(Claude Code\) at \/u\/bin\/claude/);
  assert.match(byName(checks, 'Secret').detail, /mode 600/);
});

test('doctor: Node older than 22 fails', async () => {
  const checks = await doctor(deps({ nodeVersion: 'v20.18.0' }));
  const c = byName(checks, 'Node.js');
  assert.equal(c.ok, false);
  assert.match(c.fix!, /22/);
  assert.equal(doctorExitCode(checks), 1);
});

test('doctor: Claude Code missing, broken or throwing fails with a fix', async () => {
  for (const findClaude of [
    async () => ({ path: null, version: null }),
    async () => ({ path: '/x/claude', version: null, error: 'exit code 1' }),
    async () => {
      throw new Error('boom');
    },
  ]) {
    const c = byName(await doctor(deps({ findClaude })), 'Claude Code');
    assert.equal(c.ok, false);
    assert.ok(c.fix);
  }
});

test('doctor: folders that are missing warn, not writable or not a folder fail', async () => {
  const missing = await doctor(deps({ fs: { stat: () => null, writable: () => false } }));
  for (const n of ['Config folder', 'Data folder', 'Secret']) {
    const c = byName(missing, n);
    assert.ok(c.ok && c.warn, n);
  }
  const ro = byName(await doctor(deps({ fs: { stat: () => ({ isDirectory: true, mode: 0o40700 }), writable: (p) => p !== paths.dataDir } })), 'Data folder');
  assert.equal(ro.ok, false);
  assert.match(ro.detail, /not writable/);
  const file = byName(await doctor(deps({ fs: { stat: () => ({ isDirectory: false, mode: 0o100600 }), writable: () => true } })), 'Config folder');
  assert.equal(file.ok, false);
});

test('doctor: a secret others can read fails; on Windows the ACL decides, not the mode', async () => {
  const open = { stat: (p: string) => (p === paths.secretFile ? { isDirectory: false, mode: 0o100644 } : { isDirectory: true, mode: 0o40755 }), writable: () => true };
  const c = byName(await doctor(deps({ fs: open })), 'Secret');
  assert.equal(c.ok, false);
  assert.match(c.detail, /mode 644/);
  assert.match(c.fix!, /replaced with a new one/);
  const winOk = byName(await doctor(deps({ fs: open, platform: 'win32', isPrivate: () => true })), 'Secret');
  assert.ok(winOk.ok && !winOk.warn);
  assert.match(winOk.detail, /only you/);
  const winOpen = byName(await doctor(deps({ fs: open, platform: 'win32', isPrivate: () => false })), 'Secret');
  assert.equal(winOpen.ok, false);
  assert.match(winOpen.fix!, /Delete/);
  const unchecked = byName(await doctor(deps({ fs: open, platform: 'win32' })), 'Secret');
  assert.ok(unchecked.warn, 'without an ACL probe it says so, never "private"');
});

test('doctor: the port is free or ours, else it fails', async () => {
  assert.match(byName(await doctor(deps({ probe: async () => 'ours' })), 'Port').detail, /this Masthead/);
  const other = byName(await doctor(deps({ probe: async () => 'other' })), 'Port');
  assert.equal(other.ok, false);
  assert.match(other.fix!, /--port/);
  let asked = 0;
  await doctor(deps({ probe: async (p) => ((asked = p), 'free') }));
  assert.equal(asked, 7720);
});

test('doctor: the service is reported; stopped fails, missing warns', async () => {
  const stopped = byName(await doctor(deps({ service: svc({ installed: true, running: false, port: 7717, detail: 'failed' }) })), 'Service');
  assert.equal(stopped.ok, false);
  const none = byName(await doctor(deps({ service: svc({ installed: false, running: false, port: null, detail: 'Not installed.' }) })), 'Service');
  assert.ok(none.ok && none.warn);
  assert.equal(none.fix, 'masthead service install');
  // Stock Windows PowerShell refuses masthead.ps1; masthead.cmd works there and in Command Prompt.
  const win = byName(await doctor(deps({ platform: 'win32', service: svc({ installed: false, running: false, port: null, detail: 'Not installed.' }) })), 'Service');
  assert.equal(win.fix, 'masthead.cmd service install');
  const unknown = byName(await doctor(deps({ service: svc({ installed: true, running: null, port: 7717, detail: 'x' }) })), 'Service');
  assert.ok(unknown.ok && unknown.warn);
  const err = byName(await doctor(deps({ service: svc(new Error('no bus')) })), 'Service');
  assert.match(err.detail, /no bus/);
  const platform = byName(await doctor(deps({ service: null, platform: 'freebsd' })), 'Service');
  assert.ok(platform.ok && platform.warn);
});

test('doctor: the SDK private binary package warns with the reinstall fix', async () => {
  const c = byName(await doctor(deps({ sdkBinary: () => '/g/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64' })), 'SDK');
  assert.ok(c.ok && c.warn);
  // npm ignores --omit=optional for a global install; --os=none --cpu=none skips the platform package.
  // Masthead is not on the npm registry: the fix names this version's release tarball, to download and
  // check first, because npm 12 refuses to install from an address.
  assert.ok(c.fix!.includes(`download https://github.com/Luxorium/masthead/releases/download/v${VERSION}/luxorium-masthead-${VERSION}.tgz and the release's SHA256SUMS`), c.fix);
  assert.ok(c.fix!.includes(`npm i -g --os=none --cpu=none ./luxorium-masthead-${VERSION}.tgz`), c.fix);
  assert.ok(c.fix!.includes('docs/guide/installing.md'), c.fix);
  assert.doesNotMatch(c.fix!, /npm i(nstall)? -g[^(]*https:/, 'npm is never handed the address');
  assert.ok(!c.fix!.includes('@luxorium'));
  // The resolver tries <platform>-<arch>, then the musl build.
  const asked: string[] = [];
  const found = sdkBinaryPackage('linux', 'arm64', (id) => {
    asked.push(id);
    if (id.includes('musl')) return '/m/node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64-musl/package.json';
    throw new Error('not found');
  });
  assert.equal(found, '/m/node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64-musl');
  assert.deepEqual(asked, ['@anthropic-ai/claude-agent-sdk-linux-arm64/package.json', '@anthropic-ai/claude-agent-sdk-linux-arm64-musl/package.json']);
  assert.equal(sdkBinaryPackage('darwin', 'x64', () => { throw new Error('x'); }), null);
});

test('doctor: format shows one line per check and the fix for problems', () => {
  const text = formatChecks([
    { name: 'A', ok: true, detail: 'fine', fix: 'never shown' },
    { name: 'B', ok: true, warn: true, detail: 'hm', fix: 'do b' },
    { name: 'C', ok: false, detail: 'bad', fix: 'do c' },
  ]);
  assert.equal(text, '[ OK ] A: fine\n[WARN] B: hm\n       fix: do b\n[FAIL] C: bad\n       fix: do c');
  assert.equal(doctorExitCode([{ name: 'B', ok: true, warn: true, detail: '' }]), 0, 'warnings do not fail');
});

test('doctor: the real file system helper reads modes and writability', { skip: process.platform === 'win32' && 'POSIX modes' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'masthead-doctor-'));
  const f = join(dir, 'secret');
  writeFileSync(f, 'x');
  chmodSync(f, 0o600);
  assert.equal(systemDoctorFs.stat(f)!.mode & 0o777, 0o600);
  assert.equal(systemDoctorFs.stat(dir)!.isDirectory, true);
  assert.equal(systemDoctorFs.writable(dir), true);
  assert.equal(systemDoctorFs.stat(join(dir, 'missing')), null);
});

test('doctor: says whether the computer can be kept awake, as a warning at most', async () => {
  const ok = byName(await doctor(deps({ awakeTool: () => ({ cmd: 'systemd-inhibit', found: true }) })), 'Keep awake');
  assert.ok(ok.ok && !ok.warn);
  const missing = byName(await doctor(deps({ awakeTool: () => ({ cmd: 'systemd-inhibit', found: false }) })), 'Keep awake');
  assert.ok(missing.ok && missing.warn, 'a missing tool never fails doctor');
  assert.match(missing.detail, /may sleep/);
  const none = byName(await doctor(deps({ platform: 'freebsd', awakeTool: () => ({ cmd: null, found: false }) })), 'Keep awake');
  assert.ok(none.warn);
  assert.equal(doctorExitCode(await doctor(deps({ awakeTool: () => ({ cmd: 'caffeinate', found: false }) }))), 0);
  assert.equal(byName(await doctor(deps()), 'Keep awake'), undefined, 'not checked when no probe is given');
});

test('doctor: open agent programs, parked ones included, on the memory line or a line of their own', async () => {
  assert.equal(programsLine({ open: 4, parked: 2 }), '4 agent programs open (2 waiting without a working place)');
  assert.equal(programsLine({ open: 1, parked: 0 }), '1 agent program open');
  assert.equal(programsLine(null), '');
  const total = 8 * 1024 ** 3;
  const high = await doctor(deps({ serviceUsage: () => ({ memoryBytes: 6 * 1024 ** 3, children: 9 }), totalMemory: total, agentPrograms: async () => ({ open: 6, parked: 3 }) }));
  const mem = high.find((c) => c.name === 'Service memory')!;
  assert.match(mem.detail, /9 other processes; 6 agent programs open \(3 waiting without a working place\): high/);
  assert.match(mem.fix ?? '', /Waiting helpers give their place to others/);
  const elsewhere = await doctor(deps({ platform: 'darwin', agentPrograms: async () => ({ open: 2, parked: 1 }) }));
  assert.equal(elsewhere.find((c) => c.name === 'Agent programs')?.detail, '2 agent programs open (1 waiting without a working place)');
  const off = await doctor(deps({ agentPrograms: async () => null }));
  assert.equal(off.some((c) => c.name === 'Agent programs'), false, 'no server running: no line');
});

test('doctor: says how much the scratch folders hold, warning past the limit', async () => {
  const MB = 1024 ** 2;
  const usage = (total: number, partial = false) => ({
    root: '/k/scratch',
    total,
    chats: [
      { id: '3f2a9c1e-0000-4000-8000-000000000001', bytes: 900 * MB },
      { id: '7b1d0a22-0000-4000-8000-000000000002', bytes: 200 * MB },
      { id: '9c3e4f10-0000-4000-8000-000000000003', bytes: 50 * MB },
      { id: 'aaaaaaaa-0000-4000-8000-000000000004', bytes: 1 * MB },
    ],
    partial,
  });
  assert.equal(byName(await doctor(deps()), 'Scratch'), undefined, 'not checked when no probe is given');
  assert.equal(byName(await doctor(deps({ scratch: () => null })), 'Scratch'), undefined, 'no line without a scratch folder');
  assert.equal(byName(await doctor(deps({ scratch: () => { throw new Error('boom'); } })), 'Scratch'), undefined);

  const checks = await doctor(deps({ scratch: () => usage(1229 * MB) }));
  assert.equal(checks.at(-1)!.name, 'Scratch folders', 'the last line');
  const ok = byName(checks, 'Scratch');
  assert.ok(ok.ok && !ok.warn);
  assert.equal(ok.detail, '1.2 GB in 4 chats; largest: 3f2a9c1e 900 MB, 7b1d0a22 200 MB, 9c3e4f10 50 MB');
  const empty = byName(await doctor(deps({ scratch: () => ({ root: '/k/scratch', total: 0, chats: [], partial: false }) })), 'Scratch');
  assert.ok(empty.ok && !empty.warn);
  assert.equal(empty.detail, 'empty');
  const one = byName(await doctor(deps({ scratch: () => ({ root: '/k/scratch', total: 3 * MB, chats: [{ id: 'abc', bytes: 3 * MB }], partial: false }) })), 'Scratch');
  assert.equal(one.detail, '3 MB in 1 chat; largest: abc 3 MB');

  const big = await doctor(deps({ scratch: () => usage(SCRATCH_WARN_BYTES) }));
  const warn = byName(big, 'Scratch');
  assert.ok(warn.ok && warn.warn, 'large scratch folders never fail doctor');
  assert.equal(warn.detail, '5.0 GB in 4 chats; largest: 3f2a9c1e 900 MB, 7b1d0a22 200 MB, 9c3e4f10 50 MB: large');
  assert.match(warn.fix!, /idle 7 days/);
  assert.match(warn.fix!, /from \/k\/scratch when no agent of it is working/);
  assert.equal(doctorExitCode(big), 0);
  assert.ok(!byName(await doctor(deps({ scratch: () => usage(SCRATCH_WARN_BYTES - 1) })), 'Scratch').warn);

  const partial = byName(await doctor(deps({ scratch: () => usage(1229 * MB, true) })), 'Scratch');
  assert.match(partial.detail, /^at least 1\.2 GB in 4 chats; largest: 3f2a9c1e 900 MB/);
});

test('doctor: each agent program the teams use is reported (found, version, signed in); one no team uses is a plain note', async () => {
  const codex = (over: Partial<ProgramInfo> = {}): ProgramInfo => ({ label: 'Codex', available: true, path: '/u/bin/codex', version: '0.172.0', signedIn: true, ...over });
  const claudeOnly = [{ label: 'Claude', programs: ['claude-code', 'claude-code'] }];
  const mixed = [...claudeOnly, { label: 'Mixed', programs: ['claude-code', 'codex'] }];
  const codexLed = [...claudeOnly, { label: 'Codex', programs: ['codex', 'codex'] }];
  const run = async (teams: typeof mixed, info: ProgramInfo | null) => byName(await doctor(deps({ teams: () => teams, detectProgram: async () => info })), 'Codex');

  assert.deepEqual(await run(mixed, codex()), { name: 'Codex', ok: true, detail: '0.172.0 at /u/bin/codex, signed in; used by Mixed' });
  // No team uses it: a note, never a problem, found or not.
  assert.deepEqual(await run(claudeOnly, codex()), { name: 'Codex', ok: true, detail: '0.172.0 at /u/bin/codex, signed in; no team uses it' });
  assert.deepEqual(await run(claudeOnly, codex({ available: false, path: null, version: null, signedIn: null, error: 'Codex was not found.' })), { name: 'Codex', ok: true, detail: 'not found; no team uses it' });
  // Only helper levels use it: a warning; a team's main assistant: a failure.
  const signedOut = codex({ available: false, signedIn: false, error: 'Codex is not signed in. Run `codex login`.' });
  const helpersOnly = await run(mixed, signedOut);
  assert.equal(helpersOnly.ok, true);
  assert.equal(helpersOnly.warn, true);
  assert.equal(helpersOnly.detail, '0.172.0 at /u/bin/codex, not signed in; used by Mixed (only for helpers, which cannot start)');
  assert.equal(helpersOnly.fix, 'Codex is not signed in. Run `codex login`.');
  const lead = await run(codexLed, signedOut);
  assert.equal(lead.ok, false);
  assert.equal(doctorExitCode([lead]), 1);
  // An untested version is ok with a note; sign-in that cannot be told is said so.
  const untested = await run(mixed, codex({ signedIn: null, warning: 'Codex 0.180.0 has not been tested with Masthead (tested: 0.172.x).' }));
  assert.equal(untested.warn, true);
  assert.match(untested.detail, /sign-in not known/);
  // A program Masthead does not know, named by a hand-edited team.
  const odd = byName(await doctor(deps({ teams: () => [{ label: 'Odd', programs: ['other'] }], detectProgram: async (id) => (id === 'codex' ? codex() : null) })), 'other');
  assert.equal(odd.warn, true);
  assert.match(odd.detail, /does not know this agent program; used by Odd/);
  // Without the probes (older callers), no program lines.
  assert.equal((await doctor(deps())).some((c) => c.name === 'Codex'), false);
});

test('doctor: the teams are read from a settings file defensively', () => {
  assert.deepEqual(teamsFromSettings(null), [{ label: 'Claude', programs: ['claude-code', 'claude-code', 'claude-code', 'claude-code'] }]);
  assert.deepEqual(teamsFromSettings({ profiles: 'x' }).map((t) => t.label), ['Claude']);
  assert.deepEqual(
    teamsFromSettings({ profiles: [{ id: 'claude', label: 'Claude', tiers: [{ backend: 'claude-code' }] }, { id: 'm', label: 'Mixed', tiers: [{ backend: 'claude-code' }, { backend: 'codex' }, {}] }, null, { id: 'bad' }] }),
    [{ label: 'Claude', programs: ['claude-code'] }, { label: 'Mixed', programs: ['claude-code', 'codex', 'claude-code'] }],
  );
});

test('doctor: warns about the agent temporary folder path even before scratch exists', async () => {
  const warning = (root: string) => doctor(deps({ platform: 'linux', scratchRoot: root })).then((checks) => checks.find((c) => c.name === 'Agent temporary folder path'));
  assert.equal(await warning('/u/.cache/mh'), undefined);
  assert.match((await warning('/' + 'é'.repeat(23)))!.detail, /64 bytes.*limit 61/);
});
