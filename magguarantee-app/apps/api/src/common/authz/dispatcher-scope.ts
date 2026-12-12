// The dyspozytor's team scope (Phase 11; several teams since stage T3,
// 2026-11-13 — docs/03-roles.md#dyspozytor, docs/15 «AuthUser»).
//
// A dyspozytor sees the vehicles (and their outings, km, GPS) whose
// `Vehicle.dispatchTeamId` is one of the teams of his dispatcher roster
// memberships — `AuthUser.teamIds`. Two rules every caller keeps:
//   - an EMPTY list is "0 rows", never "no filter" (a dispatcher in no team
//     sees nothing);
//   - only the `dyspozytor` role reads it — a planista is in a team too, but
//     his membership does not widen what he sees.
// Whether a team is active plays no part (an inactive team's dispatchers keep
// seeing its vehicles, as before T3).

import type { AuthUser } from '../../modules/auth/decorators/current-user.decorator';

/**
 * The dispatch teams `user` sees vehicles of: `user.teamIds` for a
 * `dyspozytor`, `[]` for any other role. `[]` means "nothing" — never "all".
 */
export function dispatcherTeamIds(user: Pick<AuthUser, 'role' | 'teamIds'>): readonly string[] {
  return user.role === 'dyspozytor' ? user.teamIds : [];
}

/**
 * One-row check: is a vehicle on `dispatchTeamId` in the dyspozytor's scope.
 * `null` / `undefined` (a vehicle in no team) is never in it; any role other
 * than `dyspozytor` is never in it either.
 */
export function isInDispatcherScope(
  user: Pick<AuthUser, 'role' | 'teamIds'>,
  dispatchTeamId: string | null | undefined,
): boolean {
  if (!dispatchTeamId) return false;
  return dispatcherTeamIds(user).includes(dispatchTeamId);
}
