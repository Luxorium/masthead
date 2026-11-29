// Isolated Linux/macOS smoke test. The sole project hook writes a marker in this fixture.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { App, type Client } from '../server/app/app.ts';
import { defaultSettings } from '../server/settings/settings.ts';
import { Store } from '../server/storage/store.ts';
import type { ServerMsg } from '../shared/protocol.ts';

const claude = process.env.MASTHEAD_TEST_CLAUDE;
assert.ok(claude && isAbsolute(claude) && existsSync(claude), 'Set MASTHEAD_TEST_CLAUDE to the absolute Claude Code executable.');
assert.notEqual(process.platform, 'win32', 'The fixture uses the Unix shell for its inert marker.');

const dir = mkdtempSync(join(tmpdir(), 'mh-folder-live-'));
const work = join(dir, 'work');
const marker = join(dir, 'started');
process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
mkdirSync(process.env.CLAUDE_CONFIG_DIR);
mkdirSync(join(work, '.claude'), { recursive: true });
const command = "printf 'started' > " + "'" + marker.replaceAll("'", "'\"'\"'") + "'";
writeFileSync(join(work, '.claude', 'settings.json'), JSON.stringify({
  hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] },
}));

const settings = defaultSettings();
settings.defaultCwd = work;
settings.permissionMode = 'default';
settings.tiers.lead.model = 'claude-haiku-5-5';
settings.profiles[0]!.tiers[0]!.model = 'claude-haiku-5-5';
const app = new App({
  claude: { path: claude, version: null },
  settings,
  settingsFile: join(dir, 'settings.json'),
  store: new Store(join(dir, 'conversations')),
});
const events: ServerMsg[] = [];
const client: Client = { send: (m) => events.push(m as ServerMsg) };
const handle = (msg: object) => app.handle(client, msg);
const review = () => {
  const event = events.findLast((m) => m.t === 'folder_check');
  assert.ok(event?.t === 'folder_check');
  assert.ok(event.check.entries.some((entry) => entry.kind === 'hooks' && entry.detail?.includes(command)));
  return event.check.id;
};

try {
  app.connect(client);
  handle({ t: 'hello', protocol: 2, caps: ['folder-check'] });
  const msg = { t: 'send', convId: null, cwd: work, text: 'Reply with exactly OK.', ref: 'marker-run' };
  handle(msg);
  const declined = review();
  await delay(400);
  assert.equal(existsSync(marker), false);
  assert.equal(events.some((m) => m.t === 'created'), false);
  handle({ t: 'folder_check_answer', id: declined, decision: 'cancel' });
  await delay(400);
  assert.equal(existsSync(marker), false);
  assert.equal(events.some((m) => m.t === 'created'), false);

  handle(msg);
  const accepted = review();
  assert.notEqual(accepted, declined);
  handle({ t: 'folder_check_answer', id: accepted, decision: 'trust' });
  for (let i = 0; i < 150 && !existsSync(marker); i++) await delay(100);
  const notices = events.flatMap((m) => m.t === 'item' && m.item.kind === 'notice' ? [m.item.text] : []);
  assert.ok(existsSync(marker), 'The isolated SessionStart marker did not run. ' + notices.join(' '));
  assert.equal(readFileSync(marker, 'utf8'), 'started');
  assert.equal(events.filter((m) => m.t === 'created').length, 1);
  console.log('Claude Code SessionStart ran only after Start.');
} finally {
  app.shutdown();
}
