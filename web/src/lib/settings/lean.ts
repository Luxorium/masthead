// The one-time notice about teams whose second level leaves out connected services: the default before
// 0.2.1, which saved teams kept. Plain logic, tested on its own; nothing changes until the person answers.
import type { Settings, TeamProfile } from '../../../../shared/protocol.ts';

const leanSecond = (p: TeamProfile) => p.tiers.length > 1 && p.tiers[1]?.lean === true;

/** The teams the notice is about, or [] when there is nothing to ask (or the person already answered). */
export function leanNoticeTeams(s: Settings | null | undefined): TeamProfile[] {
  if (!s || s.leanNoticeDone === true) return [];
  return (s.profiles ?? []).filter(leanSecond);
}

/**
 * The person's answer, applied to a copy of the settings (for store.updateSettings). `allow`: the ids of
 * the teams the notice named, as shown; only their second level is let use connected services, never a
 * team that became lean since. "Keep as it is" passes none. Either way the notice is not shown again.
 */
export function answerLeanNotice(s: Settings, allow: readonly string[]): void {
  for (const p of s.profiles ?? []) if (allow.includes(p.id) && p.tiers[1]) p.tiers[1].lean = false;
  s.leanNoticeDone = true;
}
