// Team memberships on the write side of a role change — both rosters of a
// company-wide team (planiści: 2026-11-12, stage T1; dispatchers: 2026-11-13,
// stage T3 «Teams — dyspozytor в нескольких командах»).
//
// A `team_members` row only makes sense while the account HAS the roster's
// role: a planista is in at most one team (kind=planista), a dyspozytor in one
// or several (kind=dyspozytor). A write that takes an account out of such
// a role deletes its rows of that roster — in the SAME update as the role
// (`UserUpdateData.dropPlannerTeamMembership` / `dropDispatcherTeamMemberships`,
// nested relation writes).
// The caller is `UsersService.update` (admin `PATCH /users/:id`, the same rule
// that clears `liderId`); it is recorded on its own `updateUser` row
// (`metadata.plannerTeamLeft` / `metadata.dispatcherTeamsLeft`), like the
// override prune.
// Deactivation and soft-delete do NOT touch the rows (decision 2026-11-12) —
// the roster then shows the member with `active: false`.

import type { UserRow, UserTeamRefRow, UserUpdateData } from './users.repository';

/** The part of a user row the decision reads. */
export type RoleChangeRow = Pick<UserRow, 'role'>;

/** The roles that carry a team roster — equal to `TeamMemberKind`. */
type RosterRole = 'planista' | 'dyspozytor';

/** What the role change takes the account out of; empty = nothing. */
export interface TeamsLeft {
  /** The planiści-roster team (at most one), or `null`. */
  plannerTeam: UserTeamRefRow | null;
  /** The dispatcher-roster teams (any number, by name), or `[]`. */
  dispatcherTeams: UserTeamRefRow[];
}

/** The lookups `teamsLeftOnRoleChange` needs (`UsersRepository`). */
export interface TeamMembershipReader {
  findPlannerTeam(userId: string): Promise<UserTeamRefRow | null>;
  findDispatcherTeams(userId: string): Promise<UserTeamRefRow[]>;
}

/**
 * True when a write leaving `nextRole` as the account's role takes it
 * OUT of `rosterRole`. Only then can a membership of that
 * roster exist to remove, so only then does the caller look it up.
 */
export function leavesRosterRole(
  user: RoleChangeRow,
  nextRole: UserRow['role'],
  rosterRole: RosterRole,
): boolean {
  return user.role === rosterRole && nextRole !== rosterRole;
}

/** {@link leavesRosterRole} for the planiści roster (T1 name, kept). */
export function leavesPlanistaRole(user: RoleChangeRow, nextRole: UserRow['role']): boolean {
  return leavesRosterRole(user, nextRole, 'planista');
}

/**
 * The memberships a write moving `user` to `nextRole` removes, or `null` when
 * there are none. Looks a roster up only when the account really leaves its
 * role — so a role change that leaves nothing costs no query.
 */
export async function teamsLeftOnRoleChange(
  reader: TeamMembershipReader,
  user: RoleChangeRow & Pick<UserRow, 'id'>,
  nextRole: UserRow['role'],
): Promise<TeamsLeft | null> {
  const [plannerTeam, dispatcherTeams] = await Promise.all([
    leavesRosterRole(user, nextRole, 'planista') ? reader.findPlannerTeam(user.id) : null,
    leavesRosterRole(user, nextRole, 'dyspozytor') ? reader.findDispatcherTeams(user.id) : [],
  ]);
  if (plannerTeam === null && dispatcherTeams.length === 0) return null;
  return { plannerTeam, dispatcherTeams };
}

/** The `UserUpdateData` flags that delete what `left` lists, in the role's UPDATE. */
export function membershipDropFlags(
  left: TeamsLeft | null,
): Pick<UserUpdateData, 'dropPlannerTeamMembership' | 'dropDispatcherTeamMemberships'> {
  if (!left) return {};
  return {
    ...(left.plannerTeam ? { dropPlannerTeamMembership: true as const } : {}),
    ...(left.dispatcherTeams.length > 0 ? { dropDispatcherTeamMemberships: true as const } : {}),
  };
}

/**
 * The admin path's record (`updateUser` row `metadata`):
 * `plannerTeamLeft: { id, name }` and / or `dispatcherTeamsLeft: [{ id, name }]`.
 */
export function teamsLeftMetadata(left: TeamsLeft): Record<string, unknown> {
  return {
    ...(left.plannerTeam
      ? { plannerTeamLeft: { id: left.plannerTeam.id, name: left.plannerTeam.name } }
      : {}),
    ...(left.dispatcherTeams.length > 0
      ? { dispatcherTeamsLeft: left.dispatcherTeams.map(teamRef) }
      : {}),
  };
}

function teamRef(team: UserTeamRefRow): UserTeamRefRow {
  return { id: team.id, name: team.name };
}
