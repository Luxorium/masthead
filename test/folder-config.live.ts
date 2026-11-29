// Reads parsed project layers through the installed Codex without opening a thread or using an account.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { CodexBackend } from '../server/backends/codex/index.ts';
import { codexConfigEntries, scanFolder } from '../server/settings/folder-check.ts';

const codex = process.env.MASTHEAD_TEST_CODEX;
assert.ok(codex && isAbsolute(codex), 'Set MASTHEAD_TEST_CODEX to the absolute Codex executable.');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mh-folder-config-')));
const home = join(dir, 'codex-home');
const cwd = join(dir, 'project');
const dot = join(cwd, '.codex');
const config = join(dot, 'config.toml');
const userSettings = join(home, 'config.toml');
mkdirSync(home);
mkdirSync(dot, { recursive: true });
writeFileSync(userSettings, '# Isolated Codex settings\n');
const digest = () => createHash('sha256').update(readFileSync(userSettings)).digest('hex');
const initial = digest();
const backend = new CodexBackend({
  path: codex,
  env: { ...process.env, CODEX_HOME: home },
  dataDir: join(dir, 'data'),
});

async function entries(toml: string) {
  writeFileSync(config, toml);
  const snapshot = scanFolder(cwd, ['codex']);
  const file = snapshot.entries.find((entry) => entry.needsConfig);
  assert.ok(file);
  const layers = await backend.projectConfig(cwd);
  return codexConfigEntries(file, layers.get(dot));
}

try {
  assert.deepEqual(await entries('personality = "friendly"\n'), []);
  const configured = await entries('[mcp_servers.fixture]\ncommand = "fixture-mcp"\n[mcp_servers.fixture.env]\nTOKEN = "do-not-display"\n');
  assert.ok(configured.some((entry) => entry.kind === 'mcp' && entry.detail?.includes('fixture-mcp')));
  assert.equal(JSON.stringify(configured).includes('do-not-display'), false);
  const broken = await entries('[bad\n');
  assert.equal(broken[0]?.kind, 'unreadable');
  assert.equal(digest(), initial, 'reading project layers must leave Codex trust unchanged');
  console.log('Codex project layers were read, including an untrusted layer, without writing trust.');
} finally {
  await backend.dispose();
}
