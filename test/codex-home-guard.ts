// For live Codex tests: they run on the person's own Codex home (signing in elsewhere would mean copying
// credentials), so they must leave its settings and rules as they were. Codex 0.172 records a folder as
// trusted in config.toml when a thread starts there with a sandbox (docs/plans/0.3.0/
// approvals-and-folder-check.md); an explicit entry for the folder given with `-c` stops that, so the
// test's app-servers get one. The two files are hashed before and after (their content is never read
// out), and the test fails if either changed.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { makeSpawnAppServer, type SpawnAppServer } from '../server/backends/codex/cli.ts';

const home = () => process.env.CODEX_HOME || join(homedir(), '.codex');
const FILES = () => [join(home(), 'config.toml'), join(home(), 'rules', 'default.rules')];

function hashes(): Record<string, string> {
  return Object.fromEntries(FILES().map((f) => [f, existsSync(f) ? createHash('sha256').update(readFileSync(f)).digest('hex') : 'absent']));
}

/** `-c` arguments that mark these folders as trusted for this app-server only. */
export function trustArgs(dirs: string[]): string[] {
  return ['-c', `projects={${dirs.map((d) => `${JSON.stringify(d)}={trust_level="trusted"}`).join(',')}}`];
}

export function guardCodexHome(dirs: string[]): { spawnAppServer: SpawnAppServer; changed(): string[] } {
  const before = hashes();
  const spawn = makeSpawnAppServer();
  return {
    spawnAppServer: (path, args, env) => spawn(path, [...args, ...trustArgs(dirs)], env),
    changed: () => {
      const after = hashes();
      return Object.keys(before).filter((f) => before[f] !== after[f]);
    },
  };
}
