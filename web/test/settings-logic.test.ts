import { describe, expect, it } from 'vitest';
import type { TeamProfile } from '../../shared/protocol.ts';
import { addLevel, askPrograms, copyOf, fitEffort, levelNote, mixed, problems, programsUsed, removeLevel, usable, usableProfiles, withModel, withProgram } from '../src/lib/settings/logic.ts';
import { readBackends } from '../src/lib/settings/types.ts';
import { askWords } from '../src/lib/text.ts';
import { backends, claude, codex, mixedTeam } from './settings-fixtures.ts';

/** A Codex main assistant with Claude Code helpers. */
const reverse = (): TeamProfile => ({ ...codex(), id: 'rev', label: 'Reverse', builtIn: false, tiers: [codex().tiers[0]!, { ...claude().tiers[1]!, id: 'rev:1' }] });
const shape = (p: TeamProfile) => p.tiers.map((t) => `${t.backend}/${t.model}/${t.label}/${t.effort}`);

describe('team settings logic', () => {
  it('usable teams are those whose program is ready', () => {
    expect(usableProfiles([claude(), codex()], backends()).map((p) => p.id)).toEqual(['claude', 'codex']);
    expect(usableProfiles([claude(), codex()], backends(false)).map((p) => p.id)).toEqual(['claude']);
  });

  it('problems are plain and specific', () => {
    const b = backends();
    expect(problems(claude(), [claude(), codex()], b)).toEqual([]);
    const p = claude();
    p.label = ' ';
    p.tiers[1]!.model = 'claude-gone';
    p.tiers.push({ ...p.tiers[1]!, id: 'x', model: 'claude-haiku-5-5', label: 'Haiku 5.5', effort: 'xhigh', max: 0 });
    p.tiers[1]!.max = 0;
    const out = problems(p, [p], b);
    expect(out[0]).toBe('Give the team a name.');
    expect(out.some((x) => /Level 2 uses .* no longer offers/.test(x))).toBe(true);
    expect(out.some((x) => /level 3 does not offer that thinking time/.test(x))).toBe(true);
    expect(out).toContain('On level 2, none can work at once, so the levels after it would never start. Remove them or allow at least 1.');
    p.tiers[2]!.max = 99;
    expect(problems(p, [p], b)).toContain('On level 3, from 0 to 12 can work at once.');
    const named = claude();
    named.label = 'codex';
    expect(problems(named, [named, codex()], b)).toContain('Another team already has this name.');
  });

  it('never uses the banned words in problems', () => {
    const p = claude();
    p.tiers.push({ ...codex().tiers[0]!, id: 'y' });
    for (const text of problems(p, [p], backends(false))) expect(text).not.toMatch(/\b(tier|lead|effort|sub-agent)\b/i);
  });

  it('a team can start when its main assistant’s program is ready, whatever its helper levels use', () => {
    expect(usable(mixedTeam(), backends(false))).toBe(true);
    expect(usable(reverse(), backends(false))).toBe(false);
    expect(usable(reverse(), backends())).toBe(true);
    expect(usable({ ...claude(), tiers: [] }, backends())).toBe(false);
    // A program not reported yet counts as not ready.
    expect(usable(claude(), [])).toBe(false);
  });

  it('allows levels on different programs; only the main assistant’s program must be ready to save', () => {
    expect(problems(mixedTeam(), [mixedTeam()], backends())).toEqual([]);
    expect(problems(mixedTeam(), [mixedTeam()], backends(false))).toEqual([]);
    expect(problems(reverse(), [reverse()], backends(false))).toEqual(['Codex is not ready on this computer, so this team cannot start yet.']);
  });

  it('notes a helper level whose program is not ready', () => {
    const note = 'Codex is not ready on this computer, so helpers on this level cannot start. The rest of the team works.';
    expect(levelNote(mixedTeam(), 1, backends(false))).toBe(note);
    expect(levelNote(mixedTeam(), 1, backends())).toBeUndefined();
    // Not on the main assistant (the team cannot start at all), nor for a program not reported yet.
    expect(levelNote(reverse(), 0, backends(false))).toBeUndefined();
    expect(levelNote(mixedTeam(), 1, backends().slice(0, 1))).toBeUndefined();
    expect(levelNote(mixedTeam(), 5, backends(false))).toBeUndefined();
  });

  it('knows which teams mix programs and every program the teams use', () => {
    expect(mixed(mixedTeam())).toBe(true);
    expect(mixed(claude())).toBe(false);
    expect(programsUsed([claude(), codex(), mixedTeam()])).toEqual(['claude-code', 'codex']);
    expect(programsUsed([reverse()])).toEqual(['codex', 'claude-code']);
    expect(programsUsed([])).toEqual([]);
  });

  it('moves one level, or the whole team, to another program', () => {
    const b = backends();
    // One level: its model is the program's at its place, the thinking time fitted to it.
    const one = withProgram(claude(), 1, 'codex', b, false);
    expect(shape(one)).toEqual(['claude-code/claude-fable-5-2/Fable 5.2/xhigh', 'codex/gpt-6-luna/GPT-6-Luna/high']);
    // The whole team: every level, each to the model at its place.
    expect(shape(withProgram(claude(), 0, 'codex', b, true))).toEqual(['codex/gpt-6.2-astra/GPT-6.2-Astra/xhigh', 'codex/gpt-6-luna/GPT-6-Luna/high']);
    // Following the main assistant again: only the levels on another program move.
    expect(shape(withProgram(one, 0, 'claude-code', b, true))).toEqual(['claude-code/claude-fable-5-2/Fable 5.2/xhigh', 'claude-code/claude-opus-5-5/Opus 5.5/high']);
    // Past the end of the program's list: its last model. A name the person gave stays.
    const three = addLevel(claude(), b);
    three.tiers[2]!.label = 'Checker';
    expect(shape(withProgram(three, 2, 'codex', b, false))[2]).toBe('codex/gpt-6-luna/Checker/medium');
    // A program with no model list leaves the model to be chosen.
    expect(withProgram(claude(), 1, 'codex', backends(false), false).tiers[1]!.model).toBe('');
  });

  it('names the programs whose own settings “As set in …” follows', () => {
    const b = backends();
    expect(askPrograms([claude()], b)).toEqual(['Claude Code']);
    expect(askPrograms([codex()], b)).toEqual(['Codex']);
    expect(askPrograms([claude(), mixedTeam()], b)).toEqual(['Claude Code', 'Codex']);
    expect(askPrograms([{ ...claude(), tiers: claude().tiers.map((t) => ({ ...t, backend: 'fake' })) }], b)).toEqual([]);
    expect([askWords('inherit', []), askWords('inherit', [], true)]).toEqual(['As set in Claude Code', 'Claude Code settings']);
    expect([askWords('inherit', ['Claude Code']), askWords('inherit', ['Claude Code'], true)]).toEqual(['As set in Claude Code', 'Claude Code settings']);
    expect([askWords('inherit', ['Codex']), askWords('inherit', ['Codex'], true)]).toEqual(['As set in Codex', 'Codex settings']);
    expect([askWords('inherit', ['Claude Code', 'Codex']), askWords('inherit', ['Claude Code', 'Codex'], true)]).toEqual(['As set in each program', 'Each program’s settings']);
    // The other choices do not depend on the programs.
    expect([askWords('default', ['Codex']), askWords('acceptEdits', ['Codex'], true)]).toEqual(['Always ask', 'Ask except edits']);
  });

  it('adds, removes and copies levels', () => {
    const b = backends();
    const p = addLevel(claude(), b);
    expect(p.tiers).toHaveLength(3);
    expect(p.tiers[2]!.model).toBe('claude-haiku-5-5');
    expect(p.tiers[2]!.effort).toBe('medium');
    expect(new Set(p.tiers.map((t) => t.colour)).size).toBe(3);
    expect(removeLevel(p, 0).tiers).toHaveLength(3);
    expect(removeLevel(p, 2).tiers).toHaveLength(2);
    let full = claude();
    for (let i = 0; i < 6; i++) full = addLevel(full, b);
    expect(full.tiers).toHaveLength(5);
    // Connected services as in the built-in teams: the main assistant and the first level of helpers
    // use them, deeper levels leave them out.
    expect(full.tiers.map((t) => t.lean)).toEqual([false, true, true, true, true]);
    let built = addLevel({ ...claude(), tiers: [] }, b);
    for (let i = 0; i < 4; i++) built = addLevel(built, b);
    expect(built.tiers.map((t) => t.lean)).toEqual([false, false, true, true, true]);
    const c = copyOf(claude(), [claude()]);
    expect(c.builtIn).toBe(false);
    expect(c.label).toBe('Claude (copy)');
    expect(c.tiers.map((t) => t.id)).toEqual([`${c.id}:0`, `${c.id}:1`]);
    // A removed team's id still named by a chat is not handed out again.
    expect(copyOf(claude(), [claude()], [c.id]).id).not.toBe(c.id);
  });

  it('a new model fits the thinking time and carries its name unless renamed', () => {
    const [b] = backends();
    const haiku = b!.models[2]!;
    expect(fitEffort(haiku, 'xhigh')).toBe('high');
    const t = claude().tiers[1]!;
    expect(withModel(t, haiku, b!.models[1]).label).toBe('Haiku 5.5');
    expect(withModel({ ...t, label: 'Reviewer' }, haiku, b!.models[1]).label).toBe('Reviewer');
  });

  it('reads a malformed backends report safely', () => {
    expect(readBackends(null)).toEqual([]);
    expect(readBackends([{ id: 'x', models: [{ id: 'm' }, null] }])[0]).toMatchObject({ id: 'x', available: false, models: [{ id: 'm', label: 'm', efforts: [] }] });
  });
});
