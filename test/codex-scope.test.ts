// Why the shared Codex app-server ended, as the restart notice says it: the registry's default
// CodexOptions.endReason reads the process's own exitReason() (codex/cli.ts, exitreason.ts). With a scope
// (service/scopes.ts) an out-of-memory kill is known; without one, only signals can be told apart.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BackendRegistry } from '../server/backends/registry.ts';
import type { CodexBackend } from '../server/backends/codex/index.ts';
import type { AppServerProcess, SpawnAppServer } from '../server/backends/codex/cli.ts';
import { exitReason } from '../server/backends/exitreason.ts';
import { FakeCodex } from '../server/backends/codex/testing/fake-app-server.ts';
import type { ScopeOutcome } from '../server/backends/types.ts';
import { Recorder, spec } from './backend-conformance.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The fake app-server, given the exitReason() a real one has (startTree in cli.ts): built from its exit
 * code and signal and, when `scope` says so, the outcome of the scope it ran in.
 */
function withExitReason(spawn: SpawnAppServer, scope: () => ScopeOutcome | null): SpawnAppServer {
  return (path, args, env) => {
    const p = spawn(path, args, env);
    let facts: { code: number | null; signal: string | null } = { code: null, signal: null };
    const wrapped: AppServerProcess = {
      stdin: p.stdin,
      stdout: p.stdout,
      kill: () => p.kill(),
      onExit: (cb) => p.onExit((detail, exit) => {
        facts = exit ?? facts;
        cb(detail, exit);
      }),
      exitReason: async () => exitReason({ ...facts, outcome: scope() }),
    };
    return wrapped;
  };
}

/** A Codex backend as the registry makes it (its default endReason), on the fake app-server. */
function codex(scope: () => ScopeOutcome | null) {
  const fake = new FakeCodex({});
  const registry = new BackendRegistry({
    claude: { path: null, version: null },
    env: {},
    codex: { path: '/fake/codex', dataDir: mkdtempSync(join(tmpdir(), 'masthead-codex-scope-')), runCli: fake.runCli, spawnAppServer: withExitReason(fake.spawnAppServer, scope), env: {}, log: () => {}, restartDelaysMs: [5, 10] },
  });
  return { fake, backend: registry.get('codex') as CodexBackend };
}

/** Ends the app-server while one agent works; returns the notice that agent gets. */
async function noticeAfter(scope: () => ScopeOutcome | null, signal: string | null): Promise<string> {
  const { fake, backend } = codex(scope);
  const r = new Recorder();
  const s = backend.open(spec({ model: 'fake-luna' }), r);
  s.send('w1', 'HANG');
  await r.until('the command runs', () => r.log.some((e) => e.ev === 'toolStarted'), 5000);
  fake.server.exit('panic', signal);
  await r.until('a notice', () => r.log.some((e) => e.ev === 'notice'), 5000);
  const notice = r.log.find((e) => e.ev === 'notice')!.data as string;
  await backend.dispose();
  return notice;
}

const OOM: ScopeOutcome = { outOfMemory: true, limitBytes: null };

test('codex end reason: an app-server whose scope was stopped for memory gives the out-of-memory notice', async () => {
  // systemd stops the scope after the kernel's kill: the app-server itself sees SIGTERM.
  assert.match(await noticeAfter(() => OOM, 'SIGTERM'), /^Codex stopped unexpectedly \(the computer ran out of memory\) while this agent was working/);
});

test('codex end reason: without a scope nothing can tell memory; a clean exit code or a crash gives the unknown wording', async () => {
  // Codex 0.172 exits with code 0 on SIGTERM: the code alone cannot tell a kill.
  assert.match(await noticeAfter(() => null, null), /^Codex stopped unexpectedly while this agent was working/);
  assert.match(await noticeAfter(() => null, 'SIGSEGV'), /^Codex stopped unexpectedly while this agent was working/, 'a crash is not "something outside Masthead"');
});

test('codex end reason: a kill signal Masthead did not send is "something outside Masthead"', async () => {
  assert.match(await noticeAfter(() => null, 'SIGKILL'), /^Codex stopped unexpectedly \(something outside Masthead stopped it\) while/);
});
