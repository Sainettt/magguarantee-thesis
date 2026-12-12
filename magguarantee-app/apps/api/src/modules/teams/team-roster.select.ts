// Nested Prisma selects of a team's rosters for the reads that embed a team
// (vehicle DTO, delegation vehicle mini, Chat notification) — T3, 2026-11-13.
//
// Since T3 the dispatcher roster is `team_members` (kind=dyspozytor); the
// former `Team.dispatchers` relation (through `User.teamId`) is DEPRECATED and
// must not be read. One select + one mapper, so every embed lists the same
// people in the same order.

/** A dispatcher as embedded on a vehicle — `{ id, name, login }`. */
export interface RosterDispatcherRow {
  id: string;
  name: string | null;
  login: string;
}

/**
 * `members` of a nested `Team` select: the dispatcher roster. Like the former
 * relation it is NOT filtered by the user's `active` / `deletedAt` (a nested
 * read bypasses the soft-delete extension) — membership is what counts.
 */
export const DISPATCHER_MEMBERS_SELECT = {
  where: { kind: 'dyspozytor' },
  select: { user: { select: { id: true, name: true, login: true } } },
} as const;

/** The dispatchers of a `DISPATCHER_MEMBERS_SELECT` read, by login. */
export function dispatchersOf(
  members: readonly { user: RosterDispatcherRow }[] | undefined,
): RosterDispatcherRow[] {
  return (members ?? [])
    .map((m) => ({ id: m.user.id, name: m.user.name, login: m.user.login }))
    .sort((a, b) => a.login.localeCompare(b.login));
}

/**
 * `teamMemberships` of a nested `User` select: a planista's team (at most
 * one — partial unique), `{ id, name, active }`, active or not.
 */
export const PLANNER_TEAM_MEMBERSHIP_SELECT = {
  where: { kind: 'planista' },
  select: { team: { select: { id: true, name: true, active: true } } },
  take: 1,
} as const;
