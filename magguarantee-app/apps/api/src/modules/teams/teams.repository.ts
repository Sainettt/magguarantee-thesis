import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';

import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';

/**
 * The roster a `team_members` row belongs to (Prisma enum `TeamMemberKind`,
 * equal to the role names). Both rosters live there: planiści since T1
 * (2026-11-12), dispatchers since T3 (2026-11-13; before it `User.teamId` —
 * DEPRECATED, never read nor written here).
 */
const PLANNER_KIND = 'planista' as const;
const DISPATCHER_KIND = 'dyspozytor' as const;
export type TeamRosterKind = typeof PLANNER_KIND | typeof DISPATCHER_KIND;

/** The team columns of a membership read — `{ id, name, active }`. */
const PLANNER_TEAM_SELECT = { id: true, name: true, active: true } as const;

/** A vehicle not soft-deleted — the filter of a nested read (the extension skips those). */
export const LIVE_VEHICLE = { deletedAt: null } as const;

/**
 * Vehicles of `plannerIds` that are NOT in `teamId` (`NULL` team included —
 * `dispatchTeamId <> x` alone would drop the NULLs). `teamId = null` = no
 * target team yet: every vehicle of the planiści.
 */
function vehiclesOutsideTeam(
  teamId: string | null,
  plannerIds: readonly string[],
): Prisma.VehicleWhereInput {
  const ofPlanners: Prisma.VehicleWhereInput = { plannerId: { in: [...plannerIds] } };
  if (teamId === null) return ofPlanners;
  return {
    ...ofPlanners,
    OR: [{ dispatchTeamId: null }, { dispatchTeamId: { not: teamId } }],
  };
}

/**
 * A member of either roster — compact `{ id, name, login, active }`. `active`
 * is `false` for a deactivated OR soft-deleted user: neither removes the
 * membership (decision 2026-11-12), so the roster still lists him, the web
 * marks him, and a save that leaves him out removes him like anyone else.
 */
export interface TeamMemberRow {
  id: string;
  name: string | null;
  login: string;
  active: boolean;
}

/** Former name of {@link TeamMemberRow}. */
export type TeamDispatcherRow = TeamMemberRow;

/**
 * Flat Team row returned by the repository. `Team` uses an `active` flag and
 * NO `deletedAt` soft-delete (per docs/04-data-model.md), so this repository
 * never filters on `deletedAt` and the model is NOT in the soft-delete
 * extension's model list.
 *
 * `name` is the team's single identifier («Nazwa zespołu», unique) — the
 * former `code` + optional `name` pair was collapsed on 2026-10-29.
 *
 * Two rosters, both from `team_members`: `dispatchers` (kind=dyspozytor,
 * since T3) and `planners` (kind=planista, since T1). Both sorted by login.
 */
export interface TeamRow {
  id: string;
  name: string;
  active: boolean;
  dispatchers: TeamMemberRow[];
  planners: TeamMemberRow[];
  /** Count of vehicles currently assigned to this team. */
  vehicleCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface TeamListFilters {
  active?: boolean;
  q?: string;
}

/** A user named in a roster body — what the service validates role/active on. */
export interface TeamCandidateRow {
  id: string;
  role: string;
  active: boolean;
}

/**
 * A team a user is a member of, with its `active` flag — a planista's team
 * (an inactive one counts as «bez zespołu» for his vehicles, T2,
 * `effectivePlannerTeam`) or one of a dispatcher's teams (T3).
 */
export interface PlannerTeamRow {
  id: string;
  name: string;
  active: boolean;
}

/** A dispatcher's team — same shape as {@link PlannerTeamRow}. */
export type MemberTeamRow = PlannerTeamRow;

/** What a full-replacement roster sync changed (for logging). */
export interface RosterSyncResult {
  removed: string[];
  added: string[];
  /** Planiści only: the joiners taken out of their previous team. */
  movedFrom: string[];
}

/** A bare team reference. */
export interface TeamRefRow {
  id: string;
  name: string;
}

/** A person reference (a planista in the impact preview). */
export interface UserRefRow {
  id: string;
  name: string | null;
  login: string;
}

/**
 * One group of vehicles a planista would bring into a team (T2): his live
 * vehicles NOT in that team, grouped by their current team (`null` = none).
 */
export interface VehicleMoveGroupRow {
  plannerId: string;
  fromTeamId: string | null;
  vehicleCount: number;
}

@Injectable()
export class TeamsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<TeamRow | null> {
    const row = await this.prisma.tx.team.findUnique({
      where: { id },
      ...this.queryShape(),
    });
    return row ? this.flatten(row) : null;
  }

  async findByName(name: string): Promise<TeamRow | null> {
    const row = await this.prisma.tx.team.findUnique({
      where: { name },
      ...this.queryShape(),
    });
    return row ? this.flatten(row) : null;
  }

  async list(filters: TeamListFilters): Promise<TeamRow[]> {
    const where: Record<string, unknown> = {};
    if (typeof filters.active === 'boolean') where.active = filters.active;
    if (filters.q) {
      where.name = { contains: filters.q, mode: 'insensitive' };
    }
    const rows = await this.prisma.tx.team.findMany({
      where,
      orderBy: { name: 'asc' },
      ...this.queryShape(),
    });
    return rows.map((r) => this.flatten(r));
  }

  async create(data: { name: string; active?: boolean }): Promise<TeamRow> {
    const row = await this.prisma.tx.team.create({
      data: {
        name: data.name,
        active: data.active ?? true,
      },
      ...this.queryShape(),
    });
    return this.flatten(row);
  }

  async update(
    id: string,
    data: Partial<{ name: string; active: boolean }>,
  ): Promise<TeamRow> {
    const row = await this.prisma.tx.team.update({
      where: { id },
      data,
      ...this.queryShape(),
    });
    return this.flatten(row);
  }

  /**
   * Hard-deletes a team row. The service guards against deletion when the team
   * still references users or vehicles — a referenced team must be deactivated
   * (`active=false`) instead. `Team` is NOT a soft-delete model, so this is a
   * straight `delete` (the soft-delete extension does not rewrite it).
   * `team_members.teamId` is ON DELETE RESTRICT: a member row left behind
   * surfaces as P2003.
   */
  async hardDelete(id: string): Promise<void> {
    await this.prisma.tx.team.delete({ where: { id } });
  }

  // ── Membership ───────────────────────────────────────────

  /**
   * Loads the users named by `ids` as `{ id, role, active }` so the service
   * can validate role/active before adding them to either roster.
   * Short-circuits on an empty id set. Soft-deleted users are excluded by the
   * soft-delete extension on `User` (they read as "does not exist").
   */
  async findUsersByIds(ids: string[]): Promise<TeamCandidateRow[]> {
    if (ids.length === 0) return [];
    return this.prisma.tx.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, role: true, active: true },
    });
  }

  /**
   * Makes `dispatcherIds` the team's whole DISPATCHER roster (T3,
   * 2026-11-13), in ONE transaction (the ambient `@Audit` one when called
   * from a route, else its own): dispatchers of this team not listed leave
   * it, listed ones not yet in it join. A dispatcher's rows in OTHER teams are
   * never touched — he may be in several. Rows are deleted by
   * (team, kind, user), so a soft-deleted member is removed like anyone else.
   * A concurrent identical write losing on the (team, user) primary key →
   * Prisma P2002 propagates to the caller.
   */
  async syncDispatchers(
    teamId: string,
    dispatcherIds: readonly string[],
  ): Promise<RosterSyncResult> {
    const next = [...new Set(dispatcherIds)];
    return this.prisma.inTransaction(async () => {
      const { removed, added } = await this.replaceRosterRows(teamId, DISPATCHER_KIND, next);
      if (added.length > 0) {
        await this.prisma.tx.teamMember.createMany({
          data: added.map((userId) => ({ teamId, userId, kind: DISPATCHER_KIND })),
        });
      }
      return { removed, added, movedFrom: [] };
    });
  }

  /**
   * Makes `plannerIds` the team's whole planiści roster, in ONE transaction
   * (the ambient `@Audit` one when called from a route, else its own):
   *   1. planiści of this team not in `plannerIds` leave it;
   *   2. a listed planista still in ANOTHER team leaves that one (the move —
   *      a planista is in at most one team, partial unique
   *      `TeamMember_planista_one_team_key`);
   *   3. listed planiści not yet in this team join it.
   * A concurrent move of the same planista loses on the partial unique →
   * Prisma P2002 (`target: ["userId"]`) propagates to the caller.
   *
   * Returns the ids that left / joined (for logging).
   */
  async syncPlanners(teamId: string, plannerIds: readonly string[]): Promise<RosterSyncResult> {
    const next = [...new Set(plannerIds)];
    return this.prisma.inTransaction(async () => {
      const { removed, added } = await this.replaceRosterRows(teamId, PLANNER_KIND, next);
      if (added.length === 0) return { removed, added, movedFrom: [] };

      const elsewhere = await this.prisma.tx.teamMember.findMany({
        where: { kind: PLANNER_KIND, userId: { in: added }, teamId: { not: teamId } },
        select: { userId: true },
      });
      if (elsewhere.length > 0) {
        await this.prisma.tx.teamMember.deleteMany({
          where: {
            kind: PLANNER_KIND,
            userId: { in: elsewhere.map((r) => r.userId) },
            teamId: { not: teamId },
          },
        });
      }
      await this.prisma.tx.teamMember.createMany({
        data: added.map((userId) => ({ teamId, userId, kind: PLANNER_KIND })),
      });
      return { removed, added, movedFrom: elsewhere.map((r) => r.userId) };
    });
  }

  /**
   * The teams of each listed DISPATCHER (`team_members`, kind=dyspozytor —
   * several since T3) with their `active` flag, sorted by team name — the
   * `teams` of `/lookups/dyspozytor`. A dispatcher in no team is absent from
   * the map. Short-circuits on an empty id set; one query.
   */
  async findDispatcherTeams(userIds: readonly string[]): Promise<Map<string, MemberTeamRow[]>> {
    const out = new Map<string, MemberTeamRow[]>();
    if (userIds.length === 0) return out;
    const rows = await this.prisma.tx.teamMember.findMany({
      where: { kind: DISPATCHER_KIND, userId: { in: [...userIds] } },
      select: { userId: true, team: { select: PLANNER_TEAM_SELECT } },
    });
    for (const r of rows) {
      const list = out.get(r.userId) ?? [];
      list.push({ ...r.team });
      out.set(r.userId, list);
    }
    for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
    return out;
  }

  /**
   * The team of each listed planista (`team_members`, kind=planista) with its
   * `active` flag — the `team` of `/lookups/planisci`. A planista in no team
   * is absent from the map. Short-circuits on an empty id set.
   */
  async findPlannerTeams(userIds: readonly string[]): Promise<Map<string, PlannerTeamRow>> {
    const out = new Map<string, PlannerTeamRow>();
    if (userIds.length === 0) return out;
    const rows = await this.prisma.tx.teamMember.findMany({
      where: { kind: PLANNER_KIND, userId: { in: [...userIds] } },
      select: { userId: true, team: { select: PLANNER_TEAM_SELECT } },
    });
    for (const r of rows) out.set(r.userId, { ...r.team });
    return out;
  }

  /**
   * The team of ONE planista, active or not (`null` = in no team) — the
   * caller reduces it with `effectivePlannerTeam` (T2). The planista's own
   * `active` / `deletedAt` are deliberately NOT checked (a deactivated
   * planista in an active team still has that team — same condition as the
   * data migration `20261113120000_vehicle_team_follows_planner`).
   */
  async findPlannerTeam(userId: string): Promise<PlannerTeamRow | null> {
    const row = await this.prisma.tx.teamMember.findFirst({
      where: { kind: PLANNER_KIND, userId },
      select: { team: { select: PLANNER_TEAM_SELECT } },
    });
    return row ? { ...row.team } : null;
  }

  // ── Vehicles following their planista (T2, 2026-11-13) ───

  /**
   * The live vehicles (`deletedAt IS NULL`; switched-off ones included) of
   * `plannerIds` that are NOT in `teamId`, grouped by planista × current team
   * — what bringing those planiści into `teamId` moves. `teamId = null` = a
   * team not created yet: every vehicle of theirs counts. `groupBy` is not
   * rewritten by the soft-delete extension, hence the explicit `deletedAt`.
   */
  async countVehicleMoves(
    teamId: string | null,
    plannerIds: readonly string[],
  ): Promise<VehicleMoveGroupRow[]> {
    if (plannerIds.length === 0) return [];
    const groups = await this.prisma.tx.vehicle.groupBy({
      by: ['plannerId', 'dispatchTeamId'],
      where: { ...vehiclesOutsideTeam(teamId, plannerIds), deletedAt: null },
      _count: { _all: true },
    });
    const out: VehicleMoveGroupRow[] = [];
    for (const g of groups) {
      if (g.plannerId === null) continue; // excluded by the WHERE; narrows the type
      out.push({ plannerId: g.plannerId, fromTeamId: g.dispatchTeamId, vehicleCount: g._count._all });
    }
    return out;
  }

  /**
   * Moves the live vehicles of `plannerIds` that are not in `teamId` into it
   * (one UPDATE, the ambient transaction). Returns how many rows moved. The
   * soft-delete extension adds `deletedAt IS NULL` to `updateMany`; it is
   * repeated here so the rule reads in one place.
   */
  async moveVehiclesOfPlanners(teamId: string, plannerIds: readonly string[]): Promise<number> {
    if (plannerIds.length === 0) return 0;
    const res = await this.prisma.tx.vehicle.updateMany({
      where: { ...vehiclesOutsideTeam(teamId, plannerIds), deletedAt: null },
      data: { dispatchTeamId: teamId },
    });
    return res.count;
  }

  /** `{ id, name }` of each listed team (unknown ids are absent). */
  async findTeamRefs(ids: readonly string[]): Promise<Map<string, TeamRefRow>> {
    const out = new Map<string, TeamRefRow>();
    if (ids.length === 0) return out;
    const rows = await this.prisma.tx.team.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true },
    });
    for (const r of rows) out.set(r.id, r);
    return out;
  }

  /**
   * `{ id, name, login }` of each listed user — soft-deleted ones included
   * (a soft-deleted planista keeps his vehicles and may still own a row of the
   * impact preview).
   */
  async findUserRefs(ids: readonly string[]): Promise<Map<string, UserRefRow>> {
    const out = new Map<string, UserRefRow>();
    if (ids.length === 0) return out;
    const rows = await this.prisma.tx.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true, login: true },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.UserFindManyArgs);
    for (const r of rows as UserRefRow[]) out.set(r.id, { id: r.id, name: r.name, login: r.login });
    return out;
  }

  // ── Reference checks (hard-delete guard) ─────────────────

  /**
   * Count of `team_members` rows of this team — every kind: planiści and,
   * since T3, dispatchers. Any row blocks the delete (FK RESTRICT), so all of
   * them count. The DEPRECATED `users.teamId` no longer counts (its FK is
   * ON DELETE SET NULL; the api does not read it).
   */
  async countMembershipRows(teamId: string): Promise<number> {
    return this.prisma.tx.teamMember.count({ where: { teamId } });
  }

  /** Count of vehicles (`Vehicle.dispatchTeamId`) still pointing at this team. */
  async countVehicles(teamId: string): Promise<number> {
    return this.prisma.tx.vehicle.count({ where: { dispatchTeamId: teamId } });
  }

  // ── helpers ──────────────────────────────────────────────

  /**
   * Step 1 of a full-replacement sync of ONE roster of ONE team (call inside
   * a transaction): reads the current `kind` rows of `teamId`, deletes those
   * not in `next`, and returns who left and who is to join. Inserting the
   * joiners is the caller's (a planista also leaves his other team first).
   */
  private async replaceRosterRows(
    teamId: string,
    kind: TeamRosterKind,
    next: readonly string[],
  ): Promise<{ removed: string[]; added: string[] }> {
    const current = await this.prisma.tx.teamMember.findMany({
      where: { teamId, kind },
      select: { userId: true },
    });
    const currentIds = new Set(current.map((r) => r.userId));
    const removed = [...currentIds].filter((id) => !next.includes(id));
    const added = next.filter((id) => !currentIds.has(id));
    if (removed.length > 0) {
      await this.prisma.tx.teamMember.deleteMany({
        where: { teamId, kind, userId: { in: removed } },
      });
    }
    return { removed, added };
  }

  private queryShape() {
    const memberSelect = {
      id: true,
      name: true,
      login: true,
      active: true,
      deletedAt: true,
    } as const;
    return {
      include: {
        // Both rosters in one nested read; split by `kind` in `flatten`. The
        // nested `user` bypasses the soft-delete extension on purpose — a
        // soft-deleted member stays listed (`active: false`).
        members: {
          select: { kind: true, user: { select: memberSelect } },
        },
        // Live vehicles only (switched-off ones count — the same set as the
        // T2 move count). A nested `_count` bypasses the soft-delete
        // extension, so `deletedAt` is explicit: without it a vehicle
        // deleted one by one — or archived with its carrier (docs/39 §5),
        // which keeps its `active` — still counted.
        _count: { select: { vehicles: { where: LIVE_VEHICLE } } },
      },
    } as const;
  }

  private flatten(row: TeamPrismaShape): TeamRow {
    const members = row.members ?? [];
    return {
      id: row.id,
      name: row.name,
      active: row.active,
      dispatchers: rosterOf(members, DISPATCHER_KIND),
      planners: rosterOf(members, PLANNER_KIND),
      vehicleCount: row._count?.vehicles ?? 0,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

interface MemberPrismaShape {
  id: string;
  name: string | null;
  login: string;
  active: boolean;
  deletedAt: Date | null;
}

interface TeamPrismaShape {
  id: string;
  name: string;
  active: boolean;
  members?: { kind: TeamRosterKind; user: MemberPrismaShape }[];
  _count?: { vehicles: number };
  createdAt: Date;
  updatedAt: Date;
}

/** The members of one roster, by login. */
function rosterOf(
  members: readonly { kind: TeamRosterKind; user: MemberPrismaShape }[],
  kind: TeamRosterKind,
): TeamMemberRow[] {
  return members
    .filter((m) => m.kind === kind)
    .map((m) => toMemberRow(m.user))
    .sort((a, b) => a.login.localeCompare(b.login));
}

function toMemberRow(u: MemberPrismaShape): TeamMemberRow {
  return {
    id: u.id,
    name: u.name,
    login: u.login,
    active: u.active && u.deletedAt === null,
  };
}
