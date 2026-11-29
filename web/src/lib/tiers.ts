// Tiers as data (0.2.0 team profiles): an agent's `tier` is a tier id; its label, model and colour come
// from the profile in the settings. Nothing here knows Claude's model names.
import {
  CLAUDE_PROFILE,
  MAX_PER_TIER,
  PALETTE,
  findTier,
  modelLabel,
  type ConversationMeta,
  type PaletteColour,
  type Settings,
  type TeamProfile,
  type TierSpec,
} from '../../../shared/protocol.ts';

/** Colours for 0.1.x tier ids, in case a profile is gone; new ids always find their profile. */
const LEGACY: Record<string, PaletteColour> = { lead: 'amber', opus: 'violet', sonnet: 'blue', haiku: 'teal' };

export function tierSpec(settings: Settings | null, tier: string): TierSpec | undefined {
  return settings?.profiles ? findTier(settings, tier) : undefined;
}

/** The class that sets --tier for an agent's tier: `pal-<colour>` from its profile. */
export function tierClass(settings: Settings | null, tier: string): string {
  const colour = tierSpec(settings, tier)?.colour ?? LEGACY[tier] ?? 'slate';
  return `pal-${PALETTE.includes(colour) ? colour : 'slate'}`;
}

/** A profile by id, falling back to the built-in Claude profile. */
export function profileById(settings: Settings | null, id: string | undefined): TeamProfile | undefined {
  const all = settings?.profiles ?? [];
  return all.find((p) => p.id === id) ?? all.find((p) => p.id === CLAUDE_PROFILE) ?? all[0];
}

/** A level's name for people: its own label, else its model's. */
export const tierLabel = (t: { label: string; model: string }): string => t.label || modelLabel(t.model);

/**
 * The team a chat uses. A chat whose team was removed from Settings keeps its stored copy of the levels
 * (conv.team): `gone` is then true and the levels are shown as they are, not changeable, rather than
 * falling back to another team's levels.
 */
export function chatTeam(settings: Settings | null, conv: ConversationMeta | null): { profile: TeamProfile | undefined; gone: boolean } {
  const gone = !!conv?.profileId && !settings?.profiles.some((p) => p.id === conv.profileId) && (conv.team?.length ?? 0) > 0;
  if (gone) return { profile: { id: '', label: '', builtIn: false, tiers: conv!.team! }, gone };
  return { profile: profileById(settings, conv?.profileId ?? settings?.defaultProfile), gone };
}

/**
 * A level's limit after − (by -1) or + (by 1): kept within `min` and MAX_PER_TIER. A − never raises it
 * (a level already under `min` stays where it is).
 */
export const stepMax = (max: number, by: number, min = 0): number => Math.max(Math.min(min, max), Math.min(MAX_PER_TIER, max + by));

/**
 * Changes one level of a team inside a copy of the settings, for store.updateSettings (the whole profile
 * list goes, as the server expects). Nothing happens when the team or level is not there.
 */
export function editTier(s: Settings, profileId: string, tierId: string, edit: (t: TierSpec) => void): void {
  const t = s.profiles.find((p) => p.id === profileId)?.tiers.find((x) => x.id === tierId);
  if (t) edit(t);
}
