import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type {
  CreateTeamDto,
  LookupTeamDto,
  PlannerTeamDto,
  TeamDto,
  TeamFilters,
  TeamMemberDto,
  TeamPlannerImpactDto,
  TeamPlannerImpactItemDto,
  TeamPlannerImpactRequestDto,
  TeamRefWithActiveDto,
  UpdateTeamDto,
} from '@magguarantee/shared';

import { AuditContext } from '../../common/audit';
import {
  isPrismaForeignKeyViolation,
  isPrismaUniqueViolation,
  uniqueViolationToConflict,
} from '../../common/errors/prisma-error';
import { plannersEnteringTeam, type PlannerRosterTransition } from './team-vehicle-moves.rules';
import { TeamsRepository, type TeamMemberRow, type TeamRow } from './teams.repository';

/** The two rosters of a team and the role each one admits. */
type Roster = 'dispatchers' | 'planners';

const ROSTER_ROLE: Record<Roster, 'dyspozytor' | 'planista'> = {
  dispatchers: 'dyspozytor',
  planners: 'planista',
};

/** Polish noun for the 422 messages («Wskazany dyspozytor / planista …»). */
const ROSTER_LABEL: Record<Roster, string> = {
  dispatchers: 'dyspozytor',
  planners: 'planista',
};

const TEAM_NOT_FOUND = 'Zespół nie znaleziony';
const TEAM_NAME_TAKEN = 'Zespół o tej nazwie już istnieje';
const PLANNER_MOVE_CONFLICT =
  'Planista został w międzyczasie przypisany do innego zespołu. Odśwież listę i spróbuj ponownie.';
const ROSTER_CHANGED_CONFLICT =
  'Skład zespołu zmienił się w międzyczasie. Odśwież listę i spróbuj ponownie.';
const TEAM_IN_USE =
  'Nie można usunąć zespołu, do którego są przypisani dyspozytorzy, planiści lub pojazdy. ' +
  'Przenieś przypisania albo dezaktywuj zespół (active=false).';

/**
 * Team admin CRUD per docs/13-api-design.md#teams-admin-only.
 *
 * Пересмотрено 2026-11-12 (stage T1; cancels the 2026-10-29 decision "the
 * catalog holds dispatch teams only"): a `Team` is a COMPANY-WIDE entity with
 * two rosters, both in `team_members` — dispatchers (kind=dyspozytor, since
 * stage T3, 2026-11-13; `User.teamId` before it, DEPRECATED and unread) and
 * planiści (kind=planista). Vehicles are still assigned through
 * `Vehicle.dispatchTeamId`, and only the dispatchers see them through the team
 * — a dispatcher in several teams sees the vehicles of all of them; a
 * planista's team does not change his scope. Maintained by `admin`.
 *
 * Invariants enforced here (per docs/04-data-model.md):
 *   - `name` («Nazwa zespołu», the single identifier) is globally UNIQUE — P2002 → 409.
 *   - roster bodies (`dispatcherIds`, `plannerIds`): present = full replacement
 *     of THAT roster of THIS team, absent = untouched; one roster never
 *     touches the other. Each user JOINING a roster must be an existing ACTIVE
 *     user with the roster's role (422 otherwise); on PATCH a current member
 *     is not re-checked, so a deactivated one can be kept (docs/14 §7.9.15),
 *     and any current member — soft-deleted included — can be removed.
 *   - a dispatcher joining keeps his other teams (T3: NO move); a planista in
 *     another team is MOVED (his old row deleted, the new one inserted, same
 *     transaction). A concurrent move losing on the partial unique → 409.
 *     Both audited through the team's before → after.
 *   - hard-delete is GUARDED: a team with any `team_members` row (dispatcher
 *     or planista) OR any vehicle is 409 — deactivate (`active=false`)
 *     instead. `Team` is NOT a soft-delete model.
 *
 * Stage T2 (2026-11-13) — the vehicle's team follows its planista's ACTIVE
 * team. A planista ENTERING an active team (`plannersEnteringTeam`: joins it,
 * or the team is reactivated) brings his live vehicles (`deletedAt IS NULL`,
 * switched-off ones included) into it, in the same transaction as the roster
 * write; the audit row of the team change carries
 * `metadata.vehiclesMovedToTeam`. Leaving a team or deactivating one moves
 * nothing. `plannerImpact` previews the move (read-only) for the web's
 * confirmation dialog.
 */
@Injectable()
export class TeamsService {
  private readonly logger = new Logger(TeamsService.name);

  constructor(private readonly repo: TeamsRepository) {}

  async list(filters: TeamFilters): Promise<TeamDto[]> {
    const rows = await this.repo.list(filters);
    return rows.map((r) => this.toDto(r));
  }

  async getById(id: string): Promise<TeamDto> {
    return this.toDto(await this._require(id));
  }

  async create(dto: CreateTeamDto): Promise<TeamDto> {
    // Validate both rosters BEFORE creating the team so a bad id never leaves
    // an orphan team row behind.
    const dispatcherIds = dto.dispatcherIds ?? [];
    await this._assertValidMembers('dispatchers', dispatcherIds);
    if (dto.plannerIds !== undefined) {
      await this._assertValidMembers('planners', dto.plannerIds);
    }

    let row: TeamRow;
    try {
      row = await this.repo.create({
        name: dto.name,
        active: dto.active ?? true,
      });
    } catch (err) {
      throw uniqueViolationToConflict(err, TEAM_NAME_TAKEN);
    }

    // T3 — the dispatchers join; their other teams are kept.
    if (dispatcherIds.length > 0) {
      await this._syncDispatchers(row.id, dispatcherIds);
    }
    if (dto.plannerIds !== undefined && dto.plannerIds.length > 0) {
      await this._syncPlanners(row.id, dto.plannerIds);
    }
    // T2 — the joining planiści bring their vehicles (an inactive new team: none).
    await this._bringPlannerVehicles(row.id, {
      wasActive: false,
      isActive: row.active,
      before: [],
      after: dto.plannerIds ?? [],
    });
    const fresh = await this.repo.findById(row.id);
    return this.toDto(fresh ?? row);
  }

  async update(id: string, dto: UpdateTeamDto): Promise<TeamDto> {
    const existing = await this._require(id);
    AuditContext.setBefore(this.toDto(existing));

    // Only the users JOINING a roster are checked (role + active): a member
    // already in it stays even when deactivated since (docs/14 §7.9.15 — the
    // «(nieaktywny)» chip), so re-sending him with the rest of the roster
    // must not turn the save into a 422.
    if (dto.dispatcherIds !== undefined) {
      await this._assertValidMembers(
        'dispatchers',
        joiningIds(dto.dispatcherIds, existing.dispatchers),
      );
    }
    if (dto.plannerIds !== undefined) {
      await this._assertValidMembers('planners', joiningIds(dto.plannerIds, existing.planners));
    }

    let row: TeamRow;
    try {
      row = await this.repo.update(id, {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.active !== undefined ? { active: dto.active } : {}),
      });
    } catch (err) {
      if (isPrismaUniqueViolation(err)) {
        throw uniqueViolationToConflict(err, TEAM_NAME_TAKEN);
      }
      throw err;
    }

    // Full-replacement roster sync, per roster, only when its key is present.
    if (dto.dispatcherIds !== undefined) {
      await this._syncDispatchers(id, dto.dispatcherIds);
    }
    if (dto.plannerIds !== undefined) {
      await this._syncPlanners(id, dto.plannerIds);
    }
    // T2 — joiners (and, on `active: true` of an inactive team, every planista
    // of it) bring their vehicles; a team left inactive moves nothing.
    await this._bringPlannerVehicles(id, rosterTransition(existing, dto));

    const fresh = await this.repo.findById(id);
    return this.toDto(fresh ?? row);
  }

  /**
   * Toggles a team to `active=false` (deactivate) — the supported way to take a
   * referenced team out of service (hard-delete is guarded). Idempotent guard:
   * 409 if already inactive. Both rosters stay as they are, and so do the
   * vehicles (T2): its planiści count as «bez zespołu» from now on, their
   * vehicles keep this team.
   */
  async deactivate(id: string): Promise<TeamDto> {
    const existing = await this._require(id);
    if (!existing.active) {
      throw new ConflictException('Zespół jest już nieaktywny');
    }
    AuditContext.setBefore(this.toDto(existing));
    const row = await this.repo.update(id, { active: false });
    return this.toDto(row);
  }

  /**
   * `active=true` (409 if already active). T2: its planiści have a team again,
   * so their vehicles in other teams (or none) move into it — same move and
   * audit metadata as a roster change.
   */
  async reactivate(id: string): Promise<TeamDto> {
    const existing = await this._require(id);
    if (existing.active) {
      throw new ConflictException('Zespół jest już aktywny');
    }
    AuditContext.setBefore(this.toDto(existing));
    const row = await this.repo.update(id, { active: true });
    await this._bringPlannerVehicles(id, rosterTransition(existing, { active: true }));
    const fresh = await this.repo.findById(id);
    return this.toDto(fresh ?? row);
  }

  /**
   * `POST /teams/planner-impact` — read-only: which vehicles the save
   * described by `dto` would move into the team, one row per planista × source
   * team (docs/14 §7.9.20 B). Uses the same rule and the same vehicle query as
   * the save itself. `teamId` absent = a team being created; unknown → 404.
   */
  async plannerImpact(dto: TeamPlannerImpactRequestDto): Promise<TeamPlannerImpactDto> {
    if (dto.teamId === undefined) {
      const entering = plannersEnteringTeam({
        wasActive: false,
        isActive: dto.active ?? true,
        before: [],
        after: dto.plannerIds ?? [],
      });
      return this._impactRows(null, entering);
    }
    const existing = await this._require(dto.teamId);
    return this._impactRows(existing.id, plannersEnteringTeam(rosterTransition(existing, dto)));
  }

  /**
   * Hard-deletes a team. GUARDED: rejected with 409 if the team still has any
   * member — dispatcher or planista, i.e. any `team_members` row — OR any
   * vehicle assigned; those references must be moved first (or the team
   * deactivated via `active=false`). The DB backs the members half up
   * (`team_members.teamId` ON DELETE RESTRICT): a row slipping in between the
   * check and the delete surfaces as P2003, answered with the same 409. There
   * is no `reason` requirement (Team is a small admin catalog, not a tenant
   * resource like Vehicle/Carrier).
   */
  async hardDelete(id: string): Promise<void> {
    const existing = await this._require(id);

    const [memberships, vehicles] = await Promise.all([
      this.repo.countMembershipRows(id),
      this.repo.countVehicles(id),
    ]);
    if (memberships > 0 || vehicles > 0) {
      throw new ConflictException(TEAM_IN_USE);
    }

    AuditContext.setBefore(this.toDto(existing));
    try {
      await this.repo.hardDelete(id);
    } catch (err) {
      if (isPrismaForeignKeyViolation(err)) throw new ConflictException(TEAM_IN_USE);
      throw err;
    }
  }

  // ── Lookups ──────────────────────────────────────────────

  /**
   * `/lookups/teams` payload — every team with both rosters (incl. the member
   * `active` flag so the web form can preview greyed-out members without an
   * N+1). Returns ALL teams (active + inactive) so the admin form can show
   * historical assignments; the web layer filters as needed.
   */
  async lookup(): Promise<LookupTeamDto[]> {
    const rows = await this.repo.list({});
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      active: r.active,
      dispatchers: r.dispatchers.map(toMemberDto),
      planners: r.planners.map(toMemberDto),
    }));
  }

  /**
   * The team of each listed planista (`/lookups/planisci`, 2026-11-12), with
   * its `active` flag (T2 — an inactive team = «bez zespołu» for his
   * vehicles). A planista in no team is absent from the map.
   */
  plannerTeams(userIds: readonly string[]): Promise<Map<string, PlannerTeamDto>> {
    return this.repo.findPlannerTeams(userIds);
  }

  /**
   * The teams of each listed dyspozytor (`/lookups/dyspozytor`, T3
   * 2026-11-13) — `[{ id, name, active }]` by name, inactive teams included.
   * A dispatcher in no team is absent from the map.
   */
  dispatcherTeams(userIds: readonly string[]): Promise<Map<string, TeamRefWithActiveDto[]>> {
    return this.repo.findDispatcherTeams(userIds);
  }

  // ── Internals ────────────────────────────────────────────

  private async _require(id: string): Promise<TeamRow> {
    const row = await this.repo.findById(id);
    if (!row) throw new NotFoundException(TEAM_NOT_FOUND);
    return row;
  }

  /**
   * Asserts every id resolves to an existing, active user with the roster's
   * role (`dyspozytor` / `planista`). Throws 422 naming the first offending id.
   * Membership of another team is deliberately ALLOWED here (a planista is
   * moved, a dispatcher keeps it). Callers pass only the JOINING ids (all of
   * them on create; on update those not yet in the roster — `joiningIds`).
   */
  private async _assertValidMembers(roster: Roster, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const role = ROSTER_ROLE[roster];
    const label = ROSTER_LABEL[roster];
    const unique = [...new Set(ids)];
    const found = await this.repo.findUsersByIds(unique);
    const byId = new Map(found.map((u) => [u.id, u]));
    for (const id of unique) {
      const u = byId.get(id);
      if (!u) {
        throw new UnprocessableEntityException(`Wskazany ${label} (${id}) nie istnieje`);
      }
      if (u.role !== role) {
        throw new UnprocessableEntityException(
          `Wskazany użytkownik (${id}) nie ma roli ${role}`,
        );
      }
      if (!u.active) {
        throw new UnprocessableEntityException(`Wskazany ${label} (${id}) jest nieaktywny`);
      }
    }
  }

  /**
   * Full-replacement dispatcher sync of THIS team (repository, one
   * transaction; T3 2026-11-13): leavers out, joiners in — a joiner keeps his
   * other teams, a leaver keeps his other teams. The audit row records the
   * roster before → after. A P2002 means the roster changed under us (a
   * concurrent identical save) → 409.
   */
  private async _syncDispatchers(teamId: string, dispatcherIds: string[]): Promise<void> {
    try {
      const result = await this.repo.syncDispatchers(teamId, dispatcherIds);
      if (result.removed.length > 0 || result.added.length > 0) {
        this.logger.log({
          msg: 'team dispatchers synced',
          teamId,
          removed: result.removed.length,
          added: result.added.length,
        });
      }
    } catch (err) {
      if (isPrismaUniqueViolation(err)) throw new ConflictException(ROSTER_CHANGED_CONFLICT);
      throw err;
    }
  }

  /**
   * Full-replacement planiści sync (repository, one transaction): leavers out,
   * a planista from another team moved in. Losing a concurrent move on the
   * partial unique `TeamMember_planista_one_team_key` (P2002 on `userId`) is a
   * 409 — the admin re-reads and decides again. Any other P2002 (e.g. the
   * (team, user) primary key) is a 409 too: the roster changed under us.
   */
  private async _syncPlanners(teamId: string, plannerIds: string[]): Promise<void> {
    try {
      const result = await this.repo.syncPlanners(teamId, plannerIds);
      if (result.removed.length > 0 || result.added.length > 0) {
        this.logger.log({
          msg: 'team planners synced',
          teamId,
          removed: result.removed.length,
          added: result.added.length,
          movedFromOtherTeam: result.movedFrom.length,
        });
      }
    } catch (err) {
      if (isPrismaUniqueViolation(err)) throw new ConflictException(PLANNER_MOVE_CONFLICT);
      throw err;
    }
  }

  /**
   * T2 — moves the live vehicles of the planiści entering the team (see
   * `plannersEnteringTeam`) into it, in the ambient transaction of the route.
   * What moved, and from where, lands on the team's audit row as
   * `metadata.vehiclesMovedToTeam = { total, groups: [{ plannerId, fromTeam,
   * vehicleCount }] }` — counters per planista × source team, no vehicle ids.
   * Nothing to move → no write, no metadata.
   */
  private async _bringPlannerVehicles(
    teamId: string,
    transition: PlannerRosterTransition,
  ): Promise<void> {
    const entering = plannersEnteringTeam(transition);
    if (entering.length === 0) return;
    const groups = await this._impactRows(teamId, entering);
    if (groups.length === 0) return;
    const total = await this.repo.moveVehiclesOfPlanners(teamId, entering);
    AuditContext.setMetadata({
      vehiclesMovedToTeam: {
        total,
        groups: groups.map((g) => ({
          plannerId: g.planner.id,
          fromTeam: g.fromTeam,
          vehicleCount: g.vehicleCount,
        })),
      },
    });
    this.logger.log({
      msg: 'vehicles moved to their planista team',
      teamId,
      planners: entering.length,
      vehicles: total,
    });
  }

  /**
   * The vehicles of `plannerIds` not in `teamId` (`null` = a team not created
   * yet), as impact rows with names: one per planista × source team, sorted
   * by planista then source team (no team last).
   */
  private async _impactRows(
    teamId: string | null,
    plannerIds: readonly string[],
  ): Promise<TeamPlannerImpactItemDto[]> {
    const groups = await this.repo.countVehicleMoves(teamId, plannerIds);
    if (groups.length === 0) return [];
    const fromTeamIds = [...new Set(groups.flatMap((g) => (g.fromTeamId ? [g.fromTeamId] : [])))];
    const [teams, users] = await Promise.all([
      this.repo.findTeamRefs(fromTeamIds),
      this.repo.findUserRefs([...new Set(groups.map((g) => g.plannerId))]),
    ]);
    const rows = groups.map(
      (g): TeamPlannerImpactItemDto => ({
        planner: users.get(g.plannerId) ?? { id: g.plannerId, name: null, login: g.plannerId },
        fromTeam: g.fromTeamId ? (teams.get(g.fromTeamId) ?? null) : null,
        vehicleCount: g.vehicleCount,
      }),
    );
    return rows.sort(compareImpactRows);
  }

  // ── DTO mapping ──────────────────────────────────────────

  toDto(row: TeamRow): TeamDto {
    return {
      id: row.id,
      name: row.name,
      active: row.active,
      dispatchers: row.dispatchers.map(toMemberDto),
      planners: row.planners.map(toMemberDto),
      vehicleCount: row.vehicleCount,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

function toMemberDto(m: TeamMemberRow): TeamMemberDto {
  return { id: m.id, name: m.name, login: m.login, active: m.active };
}

/**
 * The ids of a roster body that are NOT yet in the team's current roster —
 * the ones joining it, which `update` validates. `current` is that roster as
 * stored (`team_members`, by kind).
 */
function joiningIds(ids: readonly string[], current: readonly TeamMemberRow[]): string[] {
  const members = new Set(current.map((m) => m.id));
  return ids.filter((id) => !members.has(id));
}

/**
 * The planiści roster and `active` flag of an EXISTING team around a save
 * that sends `change` (absent key = unchanged — the PATCH semantics).
 */
function rosterTransition(
  existing: TeamRow,
  change: { plannerIds?: readonly string[]; active?: boolean },
): PlannerRosterTransition {
  const before = existing.planners.map((m) => m.id);
  return {
    wasActive: existing.active,
    isActive: change.active ?? existing.active,
    before,
    after: change.plannerIds ?? before,
  };
}

/** Planista (name, then login), then source team name — «bez zespołu» last. */
function compareImpactRows(a: TeamPlannerImpactItemDto, b: TeamPlannerImpactItemDto): number {
  const byPlanner =
    (a.planner.name ?? a.planner.login).localeCompare(b.planner.name ?? b.planner.login, 'pl') ||
    a.planner.login.localeCompare(b.planner.login, 'pl');
  if (byPlanner !== 0) return byPlanner;
  if (a.fromTeam === null || b.fromTeam === null) {
    return (a.fromTeam === null ? 1 : 0) - (b.fromTeam === null ? 1 : 0);
  }
  return a.fromTeam.name.localeCompare(b.fromTeam.name, 'pl');
}
