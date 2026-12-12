import { ForbiddenException, Injectable, Optional } from '@nestjs/common';

import {
  LOOKUP_CARRIERS_SEARCH_LIMIT,
  compareCarriersByLabel,
  type LookupCarrierDto,
  type LookupCarrierFilters,
  type LookupCarrierListDto,
  type LookupDispatcherListDto,
  type LookupPlannerListDto,
  type LookupTeamListDto,
  type LookupUserAdminDto,
  type LookupUserAdminFilters,
  type LookupUserAdminListDto,
  type LookupUserListDto,
} from '@magguarantee/shared';

import { can } from '../../common/authz/can';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import {
  CarriersRepository,
  type CarrierLookupRow,
} from '../carriers/carriers.repository';
import { TeamsService } from '../teams/teams.service';
import { UsersRepository } from '../users/users.repository';
import { VehiclesRepository } from '../vehicles/vehicles.repository';

/** Hard cap for the admin-users autocomplete per Phase 4.5 brief. */
const LOOKUP_USERS_LIMIT = 100;

/**
 * Lookups for dropdowns per docs/13-api-design.md#lookups.
 *
 * The three people-pickers (`dyspozytor`, `planisci`, `opiekuni`) all return
 * active users with the matching role.
 *
 * Phase 4.4 added `carriers` for the admin/opiekun autocomplete in the
 * claims / vehicles / drivers / trailers admin pages; since docs/41 stage 2 it
 * is the «Przewoźnik» picker (whole scope without `q`). Role-scoped:
 *  - admin / pracownik see every (non-soft-deleted) carrier;
 *  - opiekun sees only carriers where `Carrier.opiekunId === user.sub`;
 *  - any other role gets a 403 (consistent with the carrier-CRUD surface,
 *    per docs/03-roles.md).
 *
 * The former `certTypes()` static enum echo was removed when
 * `Vehicle.certificateL` was collapsed from the `CertificateL` enum to a
 * Boolean in 20260515130307_vehicle_certificate_l_to_boolean.
 */
@Injectable()
export class LookupsService {
  constructor(
    private readonly users: UsersRepository,
    private readonly carriers: CarriersRepository,
    private readonly teams: TeamsService,
    // docs/29 — the transfer-target picker excludes the vehicle's current
    // planista. `@Optional()` so the positional service-test fakes keep
    // compiling; without it nobody is excluded.
    @Optional() private readonly vehicles?: VehiclesRepository,
  ) {}

  /**
   * `/lookups/dyspozytor` — active dyspozytorzy plus each one's teams (T3,
   * 2026-11-13: a dispatcher may be in several): `teams: [{ id, name, active }]`
   * of every team whose dispatcher roster he is in, by name, inactive teams
   * included; `[]` when none. One batched membership read, no N+1. Feeds the
   * «także w: …» hint of the team form (docs/14 §7.9.21).
   */
  async dyspozytor(): Promise<LookupDispatcherListDto> {
    const rows = await this._listByRole('dyspozytor');
    const teams = await this.teams.dispatcherTeams(rows.map((u) => u.id));
    return rows.map((u) => ({ ...u, teams: teams.get(u.id) ?? [] }));
  }

  /**
   * `/lookups/teams` (Phase 11) — every team with both rosters (dispatchers
   * and, since 2026-11-12, planiści; each member with its `active` flag), so
   * the web vehicle-form draws a member preview without an N+1. Read-only;
   * `lookups.staff` like the people-pickers — the team composition is
   * non-sensitive.
   */
  async teamsList(): Promise<LookupTeamListDto> {
    return this.teams.lookup();
  }

  /**
   * `/lookups/planisci` — active planisci plus each one's team (2026-11-12,
   * company-wide teams): `team: { id, name, active }` of the team whose
   * planiści roster he is in, `null` when none (`active` since T2 — an
   * inactive team counts as «bez zespołu» for his vehicles). One batched
   * membership read, no N+1.
   * The transfer targets carry the team the same way (docs/41 stage 2); the
   * leader picker stays plain rows.
   */
  async planisci(): Promise<LookupPlannerListDto> {
    return this._withPlannerTeams(await this._listByRole('planista'));
  }

  async opiekuni(): Promise<LookupUserListDto> {
    return this._listByRole('opiekun');
  }

  /**
   * Transfer-request target picker (docs/29 U2): active planisci without the
   * CURRENT planista of `vehicleId`. An unknown vehicle excludes nobody — the
   * request endpoint re-validates the target anyway (422
   * `PLANNER_TRANSFER_TARGET_INVALID`). Each row carries the planista's team
   * like `/lookups/planisci` (docs/41 stage 2 — «login · zespół X» under the
   * name, docs/14 §26.7), one batched read for the remaining rows.
   */
  async plannerTransferTargets(vehicleId?: string): Promise<LookupPlannerListDto> {
    const [all, vehicle] = await Promise.all([
      this._listByRole('planista'),
      vehicleId !== undefined && this.vehicles
        ? this.vehicles.findById(vehicleId)
        : Promise.resolve(null),
    ]);
    const current = vehicle?.plannerId ?? null;
    return this._withPlannerTeams(current ? all.filter((u) => u.id !== current) : all);
  }

  /** Leader picker of the admin user form (docs/29 U9): active planisci with `lider = true`. */
  async planistaLiders(): Promise<LookupUserListDto> {
    const rows = await this.users.listActiveLiderPlanisci();
    return rows.map((u) => ({ id: u.id, login: u.login, name: u.name, lider: u.lider }));
  }

  /**
   * The «Przewoźnik» picker (Phase 4.4; docs/41 §4.3), role-scoped to the
   * caller:
   *  - no `q` — every live carrier of the scope, no cap: the web loads the list
   *    once and searches in the browser (firma, accents — docs/14 §26.7);
   *  - `q` — login / name / company / NIP substring, at most
   *    `LOOKUP_CARRIERS_SEARCH_LIMIT` rows (a future server mode).
   * Both ordered by the label `company ?? name ?? login`, Polish collation,
   * tie-break login (`compareCarriersByLabel`); the cap keeps the first rows
   * of that order.
   */
  async carriersList(
    user: AuthUser,
    filters: LookupCarrierFilters,
  ): Promise<LookupCarrierListDto> {
    // scope: role-keyed on purpose, not can('lookups.carriers') — this check
    // guards the `opiekun ? own : all` filter below, so a B6 grant of the
    // lookup right to another role must not widen it to every carrier
    // (docs/25 §0, R4). pracownik is in the "all" set (read-only autocomplete,
    // Phase 4.4 brief) although the carriers routes exclude it.
    if (
      user.role !== 'admin' &&
      user.role !== 'pracownik' &&
      user.role !== 'opiekun'
    ) {
      throw new ForbiddenException('Brak uprawnień do listy przewoźników');
    }
    // Opiekun scope: filter to supervised carriers only, mirroring
    // `CarrierOwnsGuard` and the carriers.service list() behaviour. Other
    // roles see the unfiltered set.
    const opiekunId = user.role === 'opiekun' ? user.sub : undefined;
    const rows = await this.carriers.listForLookup({
      ...(opiekunId !== undefined ? { opiekunId } : {}),
      ...(filters.q !== undefined ? { q: filters.q } : {}),
    });
    const sorted = rows.map(toLookupCarrierDto).sort(compareCarriersByLabel);
    return filters.q !== undefined
      ? sorted.slice(0, LOOKUP_CARRIERS_SEARCH_LIMIT)
      : sorted;
  }

  /**
   * Admin users-autocomplete per Phase 4.5. Returns up to 100 rows. The
   * controller's `@RequirePermission('users.manage')` (an admin-only right)
   * already gates the caller; re-checked here with `can()` as a capability —
   * the list has no row scope, every holder sees all users (docs/25 §3 B3).
   *
   * Includes inactive users so the admin can filter audit rows tied to
   * deactivated accounts; soft-deleted rows are excluded by the soft-delete
   * Prisma extension.
   */
  async usersListAdmin(
    user: AuthUser,
    filters: LookupUserAdminFilters,
  ): Promise<LookupUserAdminListDto> {
    if (!can(user, 'users.manage')) {
      throw new ForbiddenException('Brak uprawnień do listy użytkowników');
    }
    const rows = await this.users.searchAdmin({
      ...(filters.q !== undefined ? { q: filters.q } : {}),
      limit: LOOKUP_USERS_LIMIT,
    });
    return rows.map(
      (r): LookupUserAdminDto => ({
        id: r.id,
        login: r.login,
        name: r.name,
        role: r.role,
        lider: r.lider,
        active: r.active,
      }),
    );
  }

  // ── Internals ────────────────────────────────────────────

  /** Each planista with his team (`null` when none) — ONE batched membership read. */
  private async _withPlannerTeams(rows: LookupUserListDto): Promise<LookupPlannerListDto> {
    const teams = await this.teams.plannerTeams(rows.map((u) => u.id));
    return rows.map((u) => ({ ...u, team: teams.get(u.id) ?? null }));
  }

  private async _listByRole(
    role: 'dyspozytor' | 'planista' | 'opiekun',
  ): Promise<LookupUserListDto> {
    const rows = await this.users.listByRole(role);
    // A leader is listed as the base role (docs/28) — `lider` only lets the
    // picker label them; who is in the list does not change.
    return rows.map((u) => ({ id: u.id, login: u.login, name: u.name, lider: u.lider }));
  }
}

/**
 * Picker row → wire DTO. `hasPendingMarks` lights exactly like the «Do
 * uzupełnienia» badge of the carriers list (docs/36 §2, docs/41 §6.1 п. 8):
 * the carrier's own marks OR any marked ACTIVE, live fleet record.
 */
function toLookupCarrierDto(r: CarrierLookupRow): LookupCarrierDto {
  const { vehicles, trailers, drivers } = r.pendingFleet;
  return {
    id: r.id,
    login: r.login,
    name: r.name,
    company: r.company,
    nip: r.nip,
    hasPendingMarks: r.pendingFields.length > 0 || vehicles + trailers + drivers > 0,
  };
}
