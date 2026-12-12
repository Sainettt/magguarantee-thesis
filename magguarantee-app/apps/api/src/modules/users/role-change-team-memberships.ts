// Team memberships on the write side of a role change — both rosters of a
// company-wide team (planiści: 2026-11-12, stage T1; dispatchers: 2026-11-13,
// stage T3 «Teams — dyspozytor в нескольких командах»).
//
// A `team_members` row only makes sense while the account HAS the roster's
// role: a planista is in at most one team (kind=planista), a dyspozytor in one
// or several (kind=dyspozytor). Every write that takes an account out of such
// a role deletes its rows of that roster — in the SAME update as the role
// (`UserUpdateData.dropPlannerTeamMembership` / `dropDispatcherTeamMemberships`,
// nested relation writes):
//   - `UsersService.update` (admin `PATCH /users/:id`, `roleOverride`
//     included — judged on the effective role `roleOverride ?? role`, the same
//     rule that clears `liderId`); recorded on its own `updateUser` row
//     (`metadata.plannerTeamLeft` / `metadata.dispatcherTeamsLeft`), like the
//     admin-side override prune;
//   - `DirectoryService._syncExisting` (Google sign-in),
//     `DirectoryService.grantAccess` («Nadaj dostęp») and
//     `DirectoryReconcileService.run` — separate `system.leavePlannerTeam` /
//     `system.leaveDispatcherTeams` rows (`teamsLeftAuditEntries`), like
//     `system.pruneUserPermissions`.
// Deactivation and soft-delete do NOT touch the rows (decision 2026-11-12) —
// the roster then shows the member with `active: false`.

import type { AuditEntryInput } from '../audit/audit.types';
import type { UserRow, UserTeamRefRow, UserUpdateData } from './users.repository';

/** Audit action of a directory-side removal from the planiści roster (actor `system`). */
export const PLANNER_TEAM_LEFT_AUDIT_ACTION = 'system.leavePlannerTeam';
/** Audit action of a directory-side removal from the dispatcher rosters (T3). */
export const DISPATCHER_TEAMS_LEFT_AUDIT_ACTION = 'system.leaveDispatcherTeams';

/** Which directory path took the account out of the role — `metadata.trigger`. */
export type TeamLeaveTrigger = 'signIn' | 'grantAccess' | 'reconcile';
/** Former name of {@link TeamLeaveTrigger}. */
export type PlannerTeamLeaveTrigger = TeamLeaveTrigger;

/** The part of a user row the decision reads. */
export type RoleChangeRow = Pick<UserRow, 'role' | 'roleOverride'>;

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
 * True when a write leaving `nextRole` as the account's (effective) role takes
 * it OUT of `rosterRole` — it had that role by `role` or by a pending
 * `roleOverride`, and will not have it. Only then can a membership of that
 * roster exist to remove, so only then does the caller look it up.
 */
export function leavesRosterRole(
  user: RoleChangeRow,
  nextRole: UserRow['role'],
  rosterRole: RosterRole,
): boolean {
  if (nextRole === rosterRole) return false;
  return user.role === rosterRole || user.roleOverride === rosterRole;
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

/**
 * The directory-side audit rows of a removal — one per roster left:
 *  - `system.leavePlannerTeam`: `before` / `after` = `{ role, plannerTeam }`
 *    (`{ id, name }` → `null`);
 *  - `system.leaveDispatcherTeams` (T3): `{ role, dispatcherTeams }`
 *    (`[{ id, name }]` → `[]`).
 * `metadata` = `{ trigger, userId }`, actor `system`.
 */
export function teamsLeftAuditEntries(
  user: Pick<UserRow, 'id' | 'login' | 'role'>,
  left: TeamsLeft | null,
  nextRole: UserRow['role'],
  trigger: TeamLeaveTrigger,
): AuditEntryInput[] {
  if (!left) return [];
  const entries: AuditEntryInput[] = [];
  if (left.plannerTeam) {
    entries.push(plannerTeamLeftAuditEntry(user, left.plannerTeam, nextRole, trigger));
  }
  if (left.dispatcherTeams.length > 0) {
    entries.push({
      action: DISPATCHER_TEAMS_LEFT_AUDIT_ACTION,
      targetType: 'User',
      targetKey: user.login,
      before: { role: user.role, dispatcherTeams: left.dispatcherTeams.map(teamRef) },
      after: { role: nextRole, dispatcherTeams: [] },
      metadata: { trigger, userId: user.id },
      actor: 'system',
    });
  }
  return entries;
}

/**
 * The `system.leavePlannerTeam` row of a directory-side removal: `before` /
 * `after` carry the team and the role on each side, `metadata` the trigger.
 */
export function plannerTeamLeftAuditEntry(
  user: Pick<UserRow, 'id' | 'login' | 'role'>,
  team: UserTeamRefRow,
  nextRole: UserRow['role'],
  trigger: TeamLeaveTrigger,
): AuditEntryInput {
  return {
    action: PLANNER_TEAM_LEFT_AUDIT_ACTION,
    targetType: 'User',
    targetKey: user.login,
    before: { role: user.role, plannerTeam: teamRef(team) },
    after: { role: nextRole, plannerTeam: null },
    metadata: { trigger, userId: user.id },
    actor: 'system',
  };
}

function teamRef(team: UserTeamRefRow): UserTeamRefRow {
  return { id: team.id, name: team.name };
}
