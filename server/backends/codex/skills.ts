/**
 * Codex skills as commands. Codex 0.172 runs a skill when a message's text names it as `$name` (seen
 * live: the app-server adds the skill's instructions to that turn); `/name` text is not special to it.
 * `skills/list` gives each skill's scope: `system` skills are Codex's own (built in), the others are the
 * person's (user, admin) or the project's (repo). Skills switched off are left out: they do not run.
 */
import type { BackendCommand } from '../types.js';
import type { SkillsListResponse } from './protocol/v2/SkillsListResponse.js';

export function fromSkills(r: SkillsListResponse, cwd: string): BackendCommand[] {
  const entry = r.data.find((e) => e.cwd === cwd) ?? r.data[0];
  const seen = new Set<string>();
  const out: BackendCommand[] = [];
  for (const s of entry?.skills ?? []) {
    if (!s || typeof s.name !== 'string' || !s.name || !s.enabled || seen.has(s.name)) continue;
    seen.add(s.name);
    const description = s.interface?.shortDescription || s.shortDescription || s.description || '';
    out.push({ name: s.name, description, builtin: s.scope === 'system', prefix: '$' });
  }
  return out;
}
