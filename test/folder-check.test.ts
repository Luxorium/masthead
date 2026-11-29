import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { codexConfigEntries, scanFolder } from '../server/settings/folder-check.ts';

function fixture(t: import('node:test').TestContext) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'folder-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function put(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}
const at = (entries: ReturnType<typeof scanFolder>['entries'], file: string, kind: string) => entries.some((e) => e.path === file && e.kind === kind);

test('Claude settings and parent MCPs, with a git worktree marker', (t) => {
  const dir = fixture(t), repo = path.join(dir, 'repo'), cwd = path.join(repo, 'child');
  mkdirSync(cwd, { recursive: true });
  put(path.join(repo, '.git'), 'gitdir: ../dummy-gitdir\n');
  const local = path.join(repo, '.claude/settings.local.json');
  const settings = path.join(cwd, '.claude/settings.json');
  const ignored = path.join(repo, '.claude/settings.json');
  const mcp = path.join(dir, '.mcp.json');
  put(local, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'dummy' }] }] }, permissions: { allow: ['Bash(dummy:*)'], defaultMode: 'acceptEdits' } }));
  put(settings, JSON.stringify({ env: { PASSWORD: 'DO_NOT_EXPOSE' }, enableAllProjectMcpServers: true }));
  put(ignored, JSON.stringify({ hooks: {} }));
  put(mcp, '{"mcpServers":{"dummy":{"command":"dummy"}}}');
  const r = scanFolder(cwd, ['claude-code']);
  assert.equal(r.cwd, cwd);
  assert.match(r.entries.find((entry) => entry.kind === 'hooks')?.detail ?? '', /dummy/);
  for (const kind of ['hooks', 'permissions']) assert.ok(at(r.entries, local, kind));
  assert.ok(at(r.entries, settings, 'config'));
  assert.ok(at(r.entries, settings, 'mcp'));
  assert.ok(at(r.entries, mcp, 'mcp'));
  assert.ok(!r.entries.some((e) => e.path === ignored));
  assert.ok(!JSON.stringify(r).includes('DO_NOT_EXPOSE'));
  assert.ok(r.entries.every((entry) => entry.key && /^[a-f0-9]{64}$/.test(entry.fingerprint)));
  assert.equal(new Set(r.entries.map((entry) => entry.key)).size, r.entries.length);
  assert.equal(r.fingerprint, scanFolder(cwd, ['claude-code']).fingerprint);
  put(local, JSON.stringify({ hooks: {}, permissions: { allow: ['Bash(other:*)'] } }));
  assert.notEqual(r.fingerprint, scanFolder(cwd, ['claude-code']).fingerprint);
});

test('Codex root-to-cwd config, hooks and rules are inventoried and membership is hashed', (t) => {
  const dir = fixture(t), cwd = path.join(dir, 'nested');
  mkdirSync(path.join(dir, '.git'), { recursive: true });
  mkdirSync(cwd);
  const config = path.join(dir, '.codex/config.toml');
  const hooks = path.join(cwd, '.codex/hooks.json');
  const rules = path.join(cwd, '.codex/rules/default.rules');
  put(config, 'approval_policy = "never"\n');
  put(hooks, '{"hooks":{"SessionStart":[]}}');
  put(rules, 'prefix_rule(pattern=["dummy"], decision="allow")\n');
  const r = scanFolder(cwd, ['codex']);
  assert.ok(at(r.entries, config, 'config'));
  const candidate = r.entries.find((entry) => entry.path === config)!;
  assert.equal(candidate.needsConfig, true);
  assert.deepEqual(codexConfigEntries(candidate, { model: 'dummy-model', personality: 'friendly' }), []);
  assert.equal(codexConfigEntries(candidate, {})[0]?.kind, 'unreadable');
  const [server] = codexConfigEntries(candidate, { mcp_servers: { dummy: { command: 'fixture-mcp', args: ['one'], env: { TOKEN: 'not-for-the-card' } } } });
  assert.equal(server?.detail, 'dummy — fixture-mcp "one"');
  assert.equal(JSON.stringify(server).includes('not-for-the-card'), false);
  assert.ok(at(r.entries, hooks, 'hooks'));
  assert.ok(at(r.entries, rules, 'rules'));
  put(path.join(cwd, '.codex/rules/another.rules'), 'dummy');
  assert.notEqual(r.fingerprint, scanFolder(cwd, ['codex']).fingerprint);
  assert.ok(!scanFolder(cwd, ['fake']).entries.length);
});

test('refuses invalid, oversized, inaccessible, symlinked and non-file candidates', (t) => {
  const dir = fixture(t);
  const settings = path.join(dir, '.claude/settings.json');
  put(settings, '{broken');
  assert.ok(at(scanFolder(dir, ['claude-code']).entries, settings, 'unreadable'));
  put(settings, 'x'.repeat(1024 * 1024 + 1));
  assert.ok(at(scanFolder(dir, ['claude-code']).entries, settings, 'unreadable'));
  put(settings, '{}');
  if (process.platform !== 'win32') {
    chmodSync(settings, 0);
    assert.ok(at(scanFolder(dir, ['claude-code']).entries, settings, 'unreadable'));
    chmodSync(settings, 0o600);
  }
  rmSync(settings);
  mkdirSync(settings);
  assert.ok(at(scanFolder(dir, ['claude-code']).entries, settings, 'unreadable'));
  rmSync(settings, { recursive: true });
  try { symlinkSync(path.join(dir, 'missing'), settings); }
  catch (err) { if (process.platform === 'win32') return; throw err; }
  assert.ok(at(scanFolder(dir, ['claude-code']).entries, settings, 'unreadable'));
});

test('canonical cwd aliases have the same fingerprint; bad cwd fails', (t) => {
  const dir = fixture(t), target = path.join(dir, 'target'), alias = path.join(dir, 'alias');
  mkdirSync(target);
  try { symlinkSync(target, alias, 'dir'); }
  catch (err) { if (process.platform === 'win32') return; throw err; }
  assert.deepEqual(scanFolder(alias, ['codex']), scanFolder(target, ['codex']));
  assert.throws(() => scanFolder(path.join(dir, 'missing'), ['codex']));
});
