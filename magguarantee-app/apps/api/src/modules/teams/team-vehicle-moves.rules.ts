// Teams T2 (2026-11-13) — which planiści bring their vehicles into a team when
// its planiści roster or its `active` flag changes (user decisions 4, 5 and the
// reactivation rule; docs/13 «Teams»).
//
// A planista's team counts only while it is ACTIVE (`effectivePlannerTeam`),
// so a planista "enters" a team — and his vehicles follow him into it — when,
// after the save, the team is active and he is in its roster, but before the
// save he was NOT «in this active team»:
//   - he joins it (new, or moved in from another team, active or not);
//   - the team itself goes inactive → active (reactivation, by
//     `POST /teams/:id/reactivate` or `PATCH { active: true }`): every planista
//     of it re-enters.
// Leaving a team (removed, no new team) moves nothing — his vehicles stay in
// the last team (decision 5). Deactivating a team moves nothing.
//
// Pure: no Prisma, no Nest.

/** A team's planiści roster and `active` flag around one save. */
export interface PlannerRosterTransition {
  /** The team was active before the save (`false` for a team being created). */
  wasActive: boolean;
  /** The team is active after the save. */
  isActive: boolean;
  /** Planiści before the save (`[]` for a team being created). */
  before: readonly string[];
  /** Planiści after the save. */
  after: readonly string[];
}

/**
 * The planiści whose vehicles move into the team on this save (deduplicated,
 * in `after` order). `[]` when the team ends up inactive.
 */
export function plannersEnteringTeam(t: PlannerRosterTransition): string[] {
  if (!t.isActive) return [];
  const after = [...new Set(t.after)];
  if (!t.wasActive) return after;
  const before = new Set(t.before);
  return after.filter((id) => !before.has(id));
}
