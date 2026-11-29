// Settings v2 and team profiles (0.2.0 Core 4): migration from 0.1.x, validation in one place, the
// compatibility view the page still uses, and conversations on a chosen profile.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { test } from 'node:test';
import { Conversation, type ConversationHost } from '../server/core/conversation.ts';
import { Scheduler } from '../server/core/scheduler.ts';
import { absoluteFolder, claudeProfile, defaultSettings, freshProfileIds, loadSettings, MESSAGE_LOOP_LIMIT, MESSAGE_RATE_LIMIT, sanitizeSettings, tierLimit } from '../server/settings/settings.ts';
import { childTierOf, findTier, isLeadTier, type Settings } from '../shared/protocol.ts';

const twoTier = { id: 'duo', label: 'Duo', tiers: [{ model: 'claude-opus-5-5', effort: 'high' }, { model: 'claude-haiku-5-5', max: 2, colour: 'rose' }] };

test('settings v2: defaults hold the claude profile, and the compatibility view mirrors it', () => {
  const s = defaultSettings();
  assert.equal(s.version, 2);
  assert.deepEqual(s.profiles.map((p) => p.id), ['claude']);
  assert.equal(s.defaultProfile, 'claude');
  assert.deepEqual(s.profiles[0]!.tiers.map((t) => t.id), ['lead', 'opus', 'sonnet', 'haiku']);
  assert.deepEqual(s.profiles[0]!.tiers.map((t) => t.colour), ['amber', 'violet', 'blue', 'teal']);
  assert.equal(s.tiers.opus.model, 'claude-opus-5-5');
  assert.equal(s.leanSubagents, true);
  assert.equal(s.leanOpus, false, 'since 0.2.1 the Opus level has the person\'s connectors');
  assert.deepEqual(s.profiles[0]!.tiers.map((t) => t.lean), [false, false, true, true]);
  assert.deepEqual(sanitizeSettings(JSON.parse(JSON.stringify(s))), s, 'a saved v2 file reads back the same');
});

test('settings v2: a 0.1.x file migrates into the claude profile, with a backup written first', () => {
  const dir = mkdtempSync(join(tmpdir(), 'masthead-settings-'));
  const file = join(dir, 'settings.json');
  const v1 = { tiers: { opus: { model: 'my-opus', effort: 'high', max: 2 }, haiku: { max: 0 } }, leanSubagents: false, leanOpus: true, permissionMode: 'acceptEdits', defaultCwd: '/tmp' };
  writeFileSync(file, JSON.stringify(v1));
  const s = loadSettings(file);
  assert.equal(readFileSync(`${file}.v1.bak`, 'utf8'), JSON.stringify(v1), 'backup is the original file');
  const c = s.profiles.find((p) => p.id === 'claude')!;
  const opus = c.tiers.find((t) => t.id === 'opus')!;
  assert.equal(opus.model, 'my-opus');
  assert.equal(opus.label, 'my-opus', 'the label follows the model');
  assert.equal(opus.max, 2);
  assert.equal(c.tiers.find((t) => t.id === 'haiku')!.max, 0);
  assert.equal(c.tiers.find((t) => t.id === 'sonnet')!.lean, false);
  assert.equal(opus.lean, true);
  assert.equal(s.permissionMode, 'acceptEdits');
  // A later load of a v2 file does not touch the backup.
  writeFileSync(`${file}.v1.bak`, 'kept');
  writeFileSync(file, JSON.stringify(s));
  loadSettings(file);
  assert.equal(readFileSync(`${file}.v1.bak`, 'utf8'), 'kept');
  const fresh = join(dir, 'v2.json');
  writeFileSync(fresh, JSON.stringify(defaultSettings()));
  loadSettings(fresh);
  assert.equal(existsSync(`${fresh}.v1.bak`), false);
});

test('settings v2: profiles are validated in one place', () => {
  const s = sanitizeSettings({
    profiles: [
      twoTier,
      { id: 'duo', tiers: [{ model: 'x' }] }, // duplicate
      { id: 'Bad Id', tiers: [{ model: 'x' }] },
      { id: 'six', tiers: Array.from({ length: 6 }, () => ({ model: 'm' })) }, // too many tiers
      { id: 'empty', tiers: [] },
      { id: 'nomodel', tiers: [{ effort: 'low' }] },
      { id: 'claude', tiers: [{ model: 'claude-fable-5-2', max: 9 }, { max: 99, effort: 'max', colour: 'neon' }] },
    ],
    defaultProfile: 'duo',
  });
  assert.deepEqual(s.profiles.map((p) => p.id), ['duo', 'claude']);
  const duo = s.profiles[0]!;
  assert.deepEqual(duo.tiers.map((t) => t.id), ['duo:0', 'duo:1']);
  assert.equal(duo.tiers[0]!.max, 1, 'the lead tier keeps max 1');
  assert.equal(duo.tiers[1]!.colour, 'rose');
  assert.equal(duo.tiers[1]!.label, 'Haiku 5.5');
  assert.equal(duo.builtIn, false);
  const c = s.profiles[1]!;
  assert.deepEqual(c.tiers.map((t) => t.id), ['lead', 'opus', 'sonnet', 'haiku'], 'the claude profile keeps its four tiers');
  assert.equal(c.tiers[1]!.max, 12, 'clamped');
  assert.equal(c.tiers[1]!.effort, 'xhigh', 'no max effort');
  assert.equal(c.tiers[1]!.colour, 'violet', 'unknown colour ignored');
  assert.equal(s.defaultProfile, 'duo');
  assert.equal(sanitizeSettings({ defaultProfile: 'nope' }, s).defaultProfile, 'duo');
  assert.equal(sanitizeSettings({ profiles: [twoTier] }).profiles.some((p) => p.id === 'claude'), true, 'claude is always there');
  assert.equal(sanitizeSettings({ profiles: [] }, s).defaultProfile, 'claude', 'a default that disappears falls back');
});

test('settings v2: a page patch in the old shape changes the claude profile', () => {
  const s = sanitizeSettings({ tiers: { opus: { max: 1 } }, leanOpus: false }, defaultSettings());
  assert.equal(s.profiles[0]!.tiers[1]!.max, 1);
  assert.equal(s.tiers.opus.max, 1);
  assert.equal(s.profiles[0]!.tiers[1]!.lean, false);
  assert.equal(s.leanOpus, false);
});

test('settings v2: the default folder must be absolute on this system (C:\\ on Windows)', () => {
  assert.equal(absoluteFolder('C:\\Users\\me', path.win32), true);
  assert.equal(absoluteFolder('\\\\server\\share', path.win32), true);
  assert.equal(absoluteFolder('relative\\x', path.win32), false);
  assert.equal(absoluteFolder('C:\\Users\\me', path.posix), false);
  assert.equal(absoluteFolder('/home/me', path.posix), true);
  assert.equal(absoluteFolder('relative', path.posix), false);
  assert.equal(absoluteFolder('', path.posix), false);
  assert.equal(absoluteFolder(42, path.posix), false);
  assert.equal(sanitizeSettings({ defaultCwd: 'relative' }).defaultCwd, defaultSettings().defaultCwd);
});

test('profiles: tier lookups, the lead tier, children and limits', () => {
  const s = sanitizeSettings({ profiles: [claudeProfile(), twoTier] });
  assert.equal(childTierOf(s, 'lead'), 'opus');
  assert.equal(childTierOf(s, 'haiku'), null);
  assert.equal(childTierOf(s, 'duo:0'), 'duo:1');
  assert.equal(childTierOf(s, 'duo:1'), null);
  assert.equal(childTierOf(s, 'gone'), null);
  assert.equal(isLeadTier(s, 'duo:0'), true);
  assert.equal(findTier(s, 'duo:1')!.model, 'claude-haiku-5-5');
  assert.equal(tierLimit(s, 'lead'), Infinity);
  assert.equal(tierLimit(s, 'duo:0'), Infinity);
  assert.equal(tierLimit(s, 'duo:1'), 2);
  assert.equal(tierLimit(s, 'gone'), 0);
  const sched = new Scheduler((t) => tierLimit(s, t));
  assert.equal(sched.running('duo:0' as never), 0);
});

test('profiles: the top tier of a custom or Codex team is never limited, whatever its id', async () => {
  const codex = { id: 'codex', label: 'Codex', tiers: [{ backend: 'codex', model: 'gpt-6-luna' }, { backend: 'codex', model: 'gpt-6-luna', max: 1 }] };
  const s = sanitizeSettings({ profiles: [claudeProfile(), twoTier, codex] });
  assert.deepEqual(s.profiles.map((p) => p.tiers[0]!.id), ['lead', 'duo:0', 'codex:0']);
  const sched = new Scheduler((t) => tierLimit(s, t));
  const started: string[] = [];
  for (const tier of ['duo:0', 'codex:0', 'codex:1']) for (const n of [1, 2, 3]) void sched.acquire(tier as never, `${tier}#${n}`, 'x').then(() => started.push(`${tier}#${n}`));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(started.filter((x) => x.startsWith('duo:0')).length, 3, 'custom team leads all start');
  assert.equal(started.filter((x) => x.startsWith('codex:0')).length, 3, 'Codex team leads all start');
  assert.equal(started.filter((x) => x.startsWith('codex:1')).length, 1, 'helpers keep their limit');
  assert.equal(isLeadTier(s, 'codex:0'), true);
  assert.equal(isLeadTier(s, 'codex:1'), false);
});

test('profiles: a new team does not take the id of a deleted team that chats still use', () => {
  const s = sanitizeSettings({ profiles: [claudeProfile(), twoTier] });
  const held = new Set(['claude', 'duo', 'gone', 'gone-2']);
  const out = freshProfileIds([claudeProfile(), twoTier, { ...twoTier, id: 'gone', label: 'New' }, { ...twoTier, id: 'free' }], s, held) as Array<{ id: string; label?: string }>;
  assert.deepEqual(out.map((p) => p.id), ['claude', 'duo', 'gone-3', 'free'], 'existing and unheld ids stay; a held one gets a fresh id');
  assert.equal(out[2]!.label, 'New');
  const next = sanitizeSettings({ profiles: out }, s);
  assert.deepEqual(next.profiles.find((p) => p.id === 'gone-3')!.tiers.map((t) => t.id).slice(0, 1), ['gone-3:0'], 'its tiers follow the new id');
});

function host(settings: Settings): ConversationHost {
  return {
    scheduler: new Scheduler((t) => tierLimit(settings, t)),
    settings: () => settings,
    claudePath: () => null,
    agentChanged() {},
    itemChanged() {},
    draftChanged() {},
    metaChanged() {},
    rateLimit() {},
    askPermission: async () => ({ decision: 'deny' }) as never,
    cancelPermissions() {},
  };
}

test('profiles: a conversation runs on the profile chosen for it; 0.1.x conversations are claude', () => {
  const s = sanitizeSettings({ profiles: [claudeProfile(), twoTier] });
  const conv = Conversation.create(host(s), tmpdir(), 'duo');
  assert.equal(conv.meta.profileId, 'duo');
  assert.equal(conv.lead.tier, 'duo:0');
  assert.equal(conv.lead.info.model, 'claude-opus-5-5');
  assert.match(conv.spawn(conv.lead, 'A', 'task', undefined), /^Started Haiku 5\.5 agent "bravo"/);
  const bravo = [...conv.agents.values()].find((a) => a.name === 'bravo')!;
  assert.equal(bravo.tier, 'duo:1');
  assert.match(conv.spawn(bravo, 'B', 'task', undefined), /^Error: Haiku 5\.5 agents cannot start other agents\./, 'the last tier starts nothing');
  const plain = Conversation.create(host(s), tmpdir());
  assert.equal(plain.meta.profileId, 'claude');
  assert.equal(plain.lead.tier, 'lead');
  const unknown = Conversation.create(host(s), tmpdir(), 'nope');
  assert.equal(unknown.meta.profileId, 'claude', 'an unknown profile falls back to the default');
});

test('settings v2: a whole settings object whose compatibility view was edited applies the edit', () => {
  const s = defaultSettings();
  s.tiers.opus.max = 1; // as test/live.e2e.ts and older pages do
  s.leanOpus = false;
  const out = sanitizeSettings(JSON.parse(JSON.stringify(s)), defaultSettings());
  assert.equal(out.profiles[0]!.tiers[1]!.max, 1);
  assert.equal(out.profiles[0]!.tiers[1]!.lean, false);
  assert.equal(out.profiles[0]!.tiers[2]!.lean, true, 'unchanged fields stay');
});

test('settings v2: generated built-in profiles are added once; a stored copy wins', async () => {
  const { withBuiltInProfiles } = await import('../server/settings/settings.ts');
  const codex = { id: 'codex', label: 'Codex', builtIn: true, tiers: [0, 1].map((i) => ({ id: `codex:${i}`, label: `M${i}`, backend: 'codex', model: `m-${i}`, effort: 'medium' as const, max: i ? 3 : 1, lean: i > 0, colour: 'amber' as const })) };
  const s = withBuiltInProfiles(defaultSettings(), [codex]);
  const p = s.profiles.find((x) => x.id === 'codex')!;
  assert.equal(p.builtIn, true);
  assert.deepEqual(p.tiers.map((t) => t.id), ['codex:0', 'codex:1']);
  assert.equal(p.tiers[1]!.backend, 'codex');
  const edited = sanitizeSettings({ profiles: s.profiles.map((x) => (x.id === 'codex' ? { ...x, tiers: [x.tiers[0], { ...x.tiers[1], max: 1 }] } : x)) }, s);
  const again = withBuiltInProfiles(edited, [codex]);
  assert.equal(again.profiles.find((x) => x.id === 'codex')!.tiers[1]!.max, 1);
  assert.equal(again.profiles.find((x) => x.id === 'codex')!.builtIn, true);
});

test('settings v2: a profile keeps a short description', () => {
  const s = sanitizeSettings({ profiles: [{ ...twoTier, description: `  Built from\nthe list. ${'x'.repeat(300)}` }] });
  const d = s.profiles.find((p) => p.id === 'duo')!.description!;
  assert.ok(d.startsWith('Built from the list.'));
  assert.equal(d.length, 200);
});

test('settings v2: keepAwake is a boolean, on by default and for older files', () => {
  assert.equal(defaultSettings().keepAwake, true);
  assert.equal(sanitizeSettings({ keepAwake: false }).keepAwake, false);
  assert.equal(sanitizeSettings({ keepAwake: 'no' }).keepAwake, true);
  const old = defaultSettings() as Partial<Settings>;
  delete old.keepAwake;
  assert.equal(sanitizeSettings({}, old as Settings).keepAwake, true);
});

test('settings v2: keepAgentProcesses and agentMemoryLimitMb are off by default and for a 0.2.1 file', () => {
  const s = defaultSettings();
  assert.equal(s.keepAgentProcesses, false);
  assert.equal(s.agentMemoryLimitMb, 0);
  // A settings file 0.2.1 wrote: format 2, without the two fields, with the person's own choices.
  const dir = mkdtempSync(join(tmpdir(), 'masthead-settings-'));
  const file = join(dir, 'settings.json');
  const old = { ...sanitizeSettings({ keepAwake: false, maxRunMinutes: 30 }) } as Partial<Settings>;
  delete old.keepAgentProcesses;
  delete old.agentMemoryLimitMb;
  assert.equal(old.version, 2);
  writeFileSync(file, JSON.stringify(old));
  const loaded = loadSettings(file);
  assert.equal(loaded.keepAgentProcesses, false);
  assert.equal(loaded.agentMemoryLimitMb, 0);
  assert.equal(loaded.keepAwake, false, 'the rest is kept');
  assert.equal(loaded.maxRunMinutes, 30);
  assert.equal(existsSync(`${file}.v1.bak`), false, 'not a migration');
  // An old object as the base of an update, as the app does with what it has in memory.
  assert.equal(sanitizeSettings({}, old as Settings).keepAgentProcesses, false);
  assert.equal(sanitizeSettings({}, old as Settings).agentMemoryLimitMb, 0);
  // The settings file Masthead 0.2.1 itself wrote (test/fixtures/v0.2.1), copied so nothing writes into the fixture.
  const real = readFileSync(join(import.meta.dirname, 'fixtures', 'v0.2.1', 'settings.json'), 'utf8');
  assert.ok(!/keepAgentProcesses|agentMemoryLimitMb/.test(real), 'the fixture predates the fields');
  writeFileSync(file, real);
  const fromReal = loadSettings(file);
  assert.deepEqual([fromReal.version, fromReal.keepAgentProcesses, fromReal.agentMemoryLimitMb], [2, false, 0]);
  assert.equal(fromReal.defaultProfile, (JSON.parse(real) as Settings).defaultProfile, 'the rest of it is kept');
  // Saved values read back.
  writeFileSync(file, JSON.stringify(sanitizeSettings({ keepAgentProcesses: true, agentMemoryLimitMb: 4096 })));
  assert.deepEqual([loadSettings(file).keepAgentProcesses, loadSettings(file).agentMemoryLimitMb], [true, 4096]);
});

test('settings v2: the memory limit per agent is clamped; a small one becomes the smallest allowed', async () => {
  const { MAX_AGENT_MEMORY_MB, MIN_AGENT_MEMORY_MB } = await import('../server/settings/settings.ts');
  const mb = (v: unknown, base?: Settings) => sanitizeSettings({ agentMemoryLimitMb: v }, base).agentMemoryLimitMb;
  assert.equal(MIN_AGENT_MEMORY_MB, 256);
  assert.equal(mb(0), 0, 'off');
  assert.equal(mb(-5), 0);
  assert.equal(mb(1), 256);
  assert.equal(mb(255), 256);
  assert.equal(mb(256), 256);
  assert.equal(mb(4096.9), 4096, 'whole megabytes');
  assert.equal(mb(MAX_AGENT_MEMORY_MB), MAX_AGENT_MEMORY_MB);
  assert.equal(mb(MAX_AGENT_MEMORY_MB + 1), MAX_AGENT_MEMORY_MB);
  assert.equal(mb(Number.MAX_SAFE_INTEGER), MAX_AGENT_MEMORY_MB);
  const base = sanitizeSettings({ agentMemoryLimitMb: 2048 });
  for (const bad of ['4096', null, undefined, NaN, Infinity, true, {}]) assert.equal(mb(bad, base), 2048, `${String(bad)} keeps the base`);
  assert.equal(sanitizeSettings({ keepAgentProcesses: true }).keepAgentProcesses, true);
  assert.equal(sanitizeSettings({ keepAgentProcesses: 'yes' }, sanitizeSettings({ keepAgentProcesses: true })).keepAgentProcesses, true, 'a non-boolean keeps the base');
  assert.equal(sanitizeSettings({ keepAgentProcesses: 1 }).keepAgentProcesses, false);
});

test('settings v2: a built-in profile can be reset to its defaults', async () => {
  const { resetProfile } = await import('../server/settings/settings.ts');
  const edited = sanitizeSettings({ tiers: { opus: { max: 1, model: 'x-model' } } });
  const reset = resetProfile(edited, 'claude');
  assert.deepEqual(reset.profiles.find((p) => p.id === 'claude'), claudeProfile());
  assert.equal(reset.tiers.opus.max, 3);
  const withDuo = sanitizeSettings({ profiles: [claudeProfile(), twoTier] });
  assert.equal(resetProfile(withDuo, 'duo'), withDuo, 'user profiles have no defaults');
});

// ---- data safety (bravo's review) ----

test('data safety: going back to 0.1.4 and returning keeps the teams (the v2 copy)', async () => {
  const { saveSettings, v2CopyOf } = await import('../server/settings/settings.ts');
  const dir = mkdtempSync(join(tmpdir(), 'masthead-safety-'));
  const file = join(dir, 'settings.json');
  const mine = sanitizeSettings({ profiles: [claudeProfile(), twoTier], defaultProfile: 'duo', keepAwake: false });
  saveSettings(mine, file);
  assert.ok(existsSync(v2CopyOf(file)));
  // 0.1.4 rewrites settings.json in its own shape, with one change the person made there.
  const v1 = { tiers: { ...mine.tiers, opus: { ...mine.tiers.opus, max: 1 } }, leanSubagents: true, leanOpus: true, permissionMode: 'acceptEdits', autoEffort: true, collapseReports: false, maxRunMinutes: 0, defaultCwd: '/tmp' };
  writeFileSync(file, JSON.stringify(v1));
  const back = loadSettings(file);
  assert.deepEqual(back.profiles.map((p) => p.id), ['claude', 'duo'], 'the teams survive');
  assert.equal(back.defaultProfile, 'duo');
  assert.equal(back.keepAwake, false, '0.2.0-only fields come from the copy');
  assert.equal(back.profiles[0]!.tiers[1]!.max, 1, 'what 0.1.4 changed is kept');
  assert.equal(back.permissionMode, 'acceptEdits');
});

test('data safety: an unreadable settings file is kept aside; a newer one is never overwritten', async () => {
  const { saveSettings, settingsProblem } = await import('../server/settings/settings.ts');
  const { readdirSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'masthead-safety-'));
  const file = join(dir, 'settings.json');
  writeFileSync(file, '{ broken');
  assert.deepEqual(loadSettings(file), defaultSettings());
  const aside = readdirSync(dir).filter((f) => f.startsWith('settings.json.unreadable-'));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(dir, aside[0]!), 'utf8'), '{ broken');

  const newer = JSON.stringify({ version: 3, profiles: [], futureField: 1 });
  writeFileSync(file, newer);
  const s = loadSettings(file);
  assert.deepEqual(s, defaultSettings(), 'runs on defaults in memory');
  assert.match(settingsProblem(file) ?? '', /newer Masthead/);
  saveSettings(s, file);
  assert.equal(readFileSync(file, 'utf8'), newer, 'never written');
  writeFileSync(file, JSON.stringify(defaultSettings()));
  loadSettings(file);
  assert.equal(settingsProblem(file), undefined, 'cleared once the file is one this version can write');
});

test('data safety: a tier with an invalid program name keeps it and is marked unusable', () => {
  const s = sanitizeSettings({ profiles: [claudeProfile(), { id: 'cx', tiers: [{ model: 'gpt-x', backend: 'Codex CLI!' }] }] });
  const t = s.profiles.find((p) => p.id === 'cx')!.tiers[0]!;
  assert.equal(t.backend, 'Codex CLI!', 'not swapped for claude-code');
  assert.equal(t.model, 'gpt-x');
  assert.match(t.unusable ?? '', /not a valid agent program name/);
  const fixed = sanitizeSettings({ profiles: s.profiles.map((p) => (p.id === 'cx' ? { ...p, tiers: [{ ...p.tiers[0], backend: 'codex' }] } : p)) }, s);
  assert.equal(fixed.profiles.find((p) => p.id === 'cx')!.tiers[0]!.unusable, undefined);
});

test('data safety: deleting a team counts the chats using it; the claude team cannot be deleted', async () => {
  const { chatsUsing, deleteProfile } = await import('../server/settings/settings.ts');
  const s = sanitizeSettings({ profiles: [claudeProfile(), twoTier], defaultProfile: 'duo' });
  assert.equal(chatsUsing('duo', ['duo', 'claude', undefined, 'duo']), 2);
  assert.equal(chatsUsing('claude', ['duo', undefined]), 1, 'no profile id means claude');
  const after = deleteProfile(s, 'duo');
  assert.deepEqual(after.profiles.map((p) => p.id), ['claude']);
  assert.equal(after.defaultProfile, 'claude', 'a deleted default falls back');
  assert.equal(deleteProfile(s, 'claude'), s);
  assert.equal(tierLimit(after, 'duo:0'), Infinity, 'a lead of a deleted team is never limited');
});

/** A settings file exactly as Masthead 0.2.1 wrote it (format 2, before the 0.3.0 fields). */
const SETTINGS_0_2_1 = {
  version: 2,
  profiles: [
    {
      id: 'claude',
      label: 'Claude',
      builtIn: true,
      tiers: [
        { id: 'lead', label: 'Fable 5.2', backend: 'claude-code', model: 'claude-fable-5-2', effort: 'xhigh', max: 1, lean: false, colour: 'amber' },
        { id: 'opus', label: 'Opus 5.5', backend: 'claude-code', model: 'claude-opus-5-5', effort: 'xhigh', max: 3, lean: false, colour: 'violet' },
        { id: 'sonnet', label: 'Sonnet 5.5', backend: 'claude-code', model: 'claude-sonnet-5-5', effort: 'high', max: 4, lean: true, colour: 'blue' },
        { id: 'haiku', label: 'Haiku 5.5', backend: 'claude-code', model: 'claude-haiku-5-5', effort: 'medium', max: 4, lean: true, colour: 'teal' },
      ],
    },
  ],
  defaultProfile: 'claude',
  tiers: {
    lead: { model: 'claude-fable-5-2', effort: 'xhigh', max: 1 },
    opus: { model: 'claude-opus-5-5', effort: 'xhigh', max: 3 },
    sonnet: { model: 'claude-sonnet-5-5', effort: 'high', max: 4 },
    haiku: { model: 'claude-haiku-5-5', effort: 'medium', max: 4 },
  },
  permissionMode: 'inherit',
  autoEffort: true,
  leanSubagents: true,
  leanOpus: false,
  collapseReports: false,
  maxRunMinutes: 0,
  keepAwake: true,
  autoCompact: true,
  defaultCwd: '/home/someone',
};

test('data safety: a 0.2.1 settings file loads with the 0.3.0 settings filled in, still format 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'masthead-settings-'));
  const file = join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify(SETTINGS_0_2_1, null, 2));
  const s = loadSettings(file);
  assert.equal(s.version, 2);
  assert.equal(s.messageRateLimit, MESSAGE_RATE_LIMIT);
  assert.equal(s.messageLoopLimit, MESSAGE_LOOP_LIMIT);
  assert.equal(s.backgroundWaitMinutes, 0, 'no limit');
  assert.equal(s.parkWhileWaiting, true);
  // Everything the file held is kept as it was.
  const { messageRateLimit, messageLoopLimit, backgroundWaitMinutes, parkWhileWaiting, keepAgentProcesses, agentMemoryLimitMb, compactTokens, ...rest } = s;
  void [messageRateLimit, messageLoopLimit, backgroundWaitMinutes, parkWhileWaiting, keepAgentProcesses, agentMemoryLimitMb, compactTokens];
  assert.deepEqual(rest, SETTINGS_0_2_1);
  assert.deepEqual(sanitizeSettings(JSON.parse(JSON.stringify(s))), s, 'saved and read back, it stays the same');
  // A base from before the fields (settings held in memory by older code) gets them too.
  const old = structuredClone(SETTINGS_0_2_1) as unknown as Settings;
  const filled = sanitizeSettings({ autoEffort: false }, old);
  assert.equal(filled.messageRateLimit, MESSAGE_RATE_LIMIT);
  assert.equal(filled.messageLoopLimit, MESSAGE_LOOP_LIMIT);
  assert.equal(filled.backgroundWaitMinutes, 0);
  assert.equal(filled.parkWhileWaiting, true);
});

test('settings: the message limits, the background wait and parking are checked and clamped', () => {
  const s = sanitizeSettings({ messageRateLimit: 25.7, messageLoopLimit: 0, backgroundWaitMinutes: 90, parkWhileWaiting: false });
  assert.deepEqual([s.messageRateLimit, s.messageLoopLimit, s.backgroundWaitMinutes, s.parkWhileWaiting], [25, 0, 90, false]);
  const big = sanitizeSettings({ messageRateLimit: 1e9, messageLoopLimit: 20_000, backgroundWaitMinutes: 5000 });
  assert.deepEqual([big.messageRateLimit, big.messageLoopLimit, big.backgroundWaitMinutes], [10_000, 10_000, 1440]);
  const low = sanitizeSettings({ messageRateLimit: -5, messageLoopLimit: -1, backgroundWaitMinutes: -10 });
  assert.deepEqual([low.messageRateLimit, low.messageLoopLimit, low.backgroundWaitMinutes], [0, 0, 0]);
  // Not a number, or not a boolean: the value before stays.
  const bad = sanitizeSettings({ messageRateLimit: '50', messageLoopLimit: null, backgroundWaitMinutes: NaN, parkWhileWaiting: 'no' }, s);
  assert.deepEqual([bad.messageRateLimit, bad.messageLoopLimit, bad.backgroundWaitMinutes, bad.parkWhileWaiting], [25, 0, 90, false]);
  // A patch naming one field changes only that one.
  const patched = sanitizeSettings({ messageLoopLimit: 300 }, s);
  assert.deepEqual([patched.messageRateLimit, patched.messageLoopLimit, patched.parkWhileWaiting], [25, 300, false]);
});
