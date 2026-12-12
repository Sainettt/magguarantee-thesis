// The viewer's own teams (Teams T3, 2026-11-13, docs/14 §7.9.21): a dyspozytor
// may be in several teams and sees the vehicles of all of them. `/auth/me`
// carries them as `teams: { id, name }[]` — every team of a dyspozytor (by
// name, inactive ones too), `[]` for every other role and for a dispatcher in
// no team. The dispatcher's screens adapt to the count:
//   - the km-board subtitle picks «Twojego zespołu» / «Twoich zespołów»
//     (`myKm.subtitle.dyspozytor`, ICU plural on `count`);
//   - the «Auta» list of his panel gets a «Zespół» column at ≥ 2 teams (with
//     one team every row would say the same).
// Pure, so it is unit-tested (vitest runs `.ts` only).

import type { TeamRefDto, UserDto } from '@magguarantee/shared';

const NO_TEAMS: readonly TeamRefDto[] = [];

/**
 * `me.teams`, or `[]` without a user. `?? []` also covers an api from before T3
 * (a rolling deploy may answer without the field).
 */
export function viewerTeams(
  user: Pick<UserDto, 'teams'> | null | undefined,
): readonly TeamRefDto[] {
  return user?.teams ?? NO_TEAMS;
}

/** §7.9.21 — the «Zespół» column of the dispatcher's vehicle list: only at ≥ 2 teams. */
export function showTeamColumn(teams: readonly unknown[]): boolean {
  return teams.length >= 2;
}
