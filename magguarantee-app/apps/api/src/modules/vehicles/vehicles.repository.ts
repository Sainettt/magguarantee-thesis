import { Injectable } from '@nestjs/common';

import type { Prisma, WasteCountry } from '@magguarantee/database';
import type {
  DocumentStatus,
  DocumentUploader,
  GpsDeviceRef,
  VehicleAttachmentCategory,
  VehicleDispatchTeamDto,
} from '@magguarantee/shared';

import {
  UPLOADED_BY_SELECT,
  type AttachmentLifecycleRow,
} from '../../common/attachments';
import { idInOrNoMatch, NO_MATCH_ID } from '../../common/utils/no-match-id';
import {
  DISPATCHER_MEMBERS_SELECT,
  dispatchersOf,
  PLANNER_TEAM_MEMBERSHIP_SELECT,
  type RosterDispatcherRow,
} from '../teams/team-roster.select';
import { PrismaService } from '../prisma/prisma.service';
import { ENABLED_VEHICLE_WHERE } from './vehicle-enabled.where';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';

/**
 * Attachment metadata as included on a Vehicle row. `storageKey` is carried
 * through so the service can drive the download proxy / rollback; it is
 * stripped at the DTO boundary (never returned to clients).
 */
export interface VehicleRowAttachment extends AttachmentLifecycleRow {
  id: string;
  vehicleId: string;
  category: VehicleAttachmentCategory;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedById: string | null;
  createdAt: Date;
}

/**
 * Row shape returned by the vehicle repository.
 *
 * `certificateL`, `euro`, `type` are NOT NULL since phase3_blocks.
 * `certificateL` was collapsed from enum `CertificateL { L1 | L2 | L3 }` to
 * Boolean (TAK/NIE) in 20260515130307_vehicle_certificate_l_to_boolean. The
 * legacy `contract` boolean was dropped 2026-05; the scanned-umowa
 * `VehicleAttachment` category `contract` was dropped 2026-07 (the umowa
 * concept no longer exists — porozumienie is the only agreement document).
 * `euro` is restricted to `V`/`VI`
 * (legacy III/IV removed from `enum EuroNorm`). The GPS tracker is the
 * registry device in `gpsDevice` (docs/31 stage 10) — the only source of the
 * device number since the old vehicle column was dropped (stage 12).
 */
export interface VehicleRow {
  id: string;
  carrierId: string;
  plateNumber: string;
  active: boolean;
  notes: string | null;
  certificateL: boolean;
  euro: 'VI';
  fuelCard: boolean;
  fuelCardNumber: string | null;
  fuelCardExpiry: Date | null;
  fuelCardPin: string | null;
  type: 'MEGA' | 'STD' | 'COIL';
  gb: boolean | null;
  it: boolean | null;
  fr: boolean | null;
  agreement: boolean | null;
  // Nullable per phase3_blocks_audit_revert (rates negotiated post-creation).
  rateDe: number | null;
  rateUe: number | null;
  rateExport: number | null;
  rateImport: number | null;
  /** «+ opłaty drogowe» — one flag for all four rates (NOT NULL, default false). */
  ratesPlusTolls: boolean;
  wasteAllowed: boolean;
  wasteCountries: string[];
  adr: boolean;
  adrClasses: string[];
  /** The registry device mounted in the vehicle (docs/31 §6); `null` = none. */
  gpsDevice: GpsDeviceRef | null;
  sideNumber: string | null;
  lastDroveAt: Date | null;
  plannerId: string | null;
  /**
   * The current planista; `team` = his RAW team membership (`team_members`,
   * kind=planista) `{ id, name, active }`, active or not, `null` = none — T3
   * (2026-11-13), so the vehicle form knows the team of a planista that
   * `/lookups/planisci` (active only) does not list.
   */
  planner: VehiclePlannerRow | null;
  // Phase 11 — dispatch Team FK + the team with its dispatcher roster
  // (replaces the single `dispatcherId`/`dispatcher`; the roster comes from
  // `team_members` kind=dyspozytor since T3).
  dispatchTeamId: string | null;
  dispatchTeam: VehicleDispatchTeamDto | null;
  carrier: { id: string; login: string; name: string | null } | null;
  /** Carrier's opiekun (`Carrier.opiekun`, a `User`) resolved via `carrier.opiekun`. Non-sensitive; additive. */
  opiekun: { id: string; login: string; name: string | null } | null;
  /**
   * Non-deleted umowa GPS / porozumienie attachments in EVERY status (the
   * include filters `deletedAt` explicitly). Rules and derived flags count only
   * the `approved` ones (docs/30 §3 row 3).
   */
  attachments: VehicleRowAttachment[];
  /** «Do uzupełnienia» — keys holding an import placeholder (docs/36 §2); `[]` = complete. */
  pendingFields: string[];
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/** `VehicleRow.planner` — the planista with his raw team (T3). */
export interface VehiclePlannerRow {
  id: string;
  login: string;
  name: string | null;
  team: { id: string; name: string; active: boolean } | null;
}

/**
 * Lean per-vehicle projection for the weryfikator km-board / km-report. Carries
 * only the columns the board renders — the day-cells are joined in by the
 * service from `VehicleDailyKmRepository.listForWeek`.
 */
export interface VehicleBoardRow {
  id: string;
  plateNumber: string;
  sideNumber: string | null;
  /**
   * The carrier itself (`Vehicle.carrier`). `id` is `Carrier.id`; `name` is
   * the carrier's display name (`carrier.user.name`), nullable only because
   * `User.name` is. Re-added alongside `opiekun` (owner correction 2026-06-10
   * #3 — the board shows BOTH, not either/or).
   */
  carrier: { id: string; name: string | null } | null;
  /**
   * The carrier's opiekun (`Vehicle.carrier.opiekun`, a `User`). The relation
   * `Carrier.opiekunId → User` is NOT NULL, so this is effectively always
   * present; `name` is nullable only because `User.name` is.
   */
  opiekun: { id: string; name: string | null } | null;
  plannerName: string | null;
  /** `Vehicle.plannerId` — the CURRENT planista (docs/29: a live pointer). */
  plannerId: string | null;
  /**
   * `Vehicle.createdAt` — surfaced on the board DTO so the monthly-km modal can
   * bound its lower selectable month. Read-only, purely additive.
   */
  createdAt: Date;
}

/**
 * Who may explain a vehicle's days (docs/31 §5.3): its current planista
 * (`null` = no planista). Since 2026-11-17 the planista's lider no longer
 * counts.
 */
export interface VehiclePlannerLink {
  plannerId: string | null;
}

/**
 * Vehicle scope for the km-board / km-report active-vehicle query
 * (`listActiveForBoard`). All fields optional and AND-composed; an absent
 * field means "no narrowing on that axis":
 *  - `plannerId` — planista km-report (unchanged).
 *  - `dispatchTeamIds` — dyspozytor km-report (Phase 11; T3 2026-11-13 — the
 *    dyspozytor's TEAMS, `AuthUser.teamIds`). IMPORTANT: an EMPTY array (a
 *    dyspozytor in no team) means 0 rows, never "no filter".
 *  - `carrierId` — single carrier (przewoznik km-report, resolved from the JWT).
 *  - `carrierIds` — a SET of carriers (opiekun km-report, the supervised set).
 *    IMPORTANT: an EMPTY `carrierIds` array means "0 carriers" → 0 rows, and
 *    must NOT degrade into "no filter" (see `listActiveForBoard`).
 * (2026-11-17: the lider-only `plannerOrLedBy` — own vehicles plus his
 * planistów' — was removed; a lider's km-report is `plannerId` like any
 * planista's.)
 */
export interface VehicleBoardScope {
  plannerId?: string;
  dispatchTeamIds?: readonly string[];
  carrierId?: string;
  carrierIds?: string[];
}

export interface VehicleListFilters {
  carrierId?: string;
  /**
   * Restrict to vehicles whose `carrierId` is in this set. Used by the
   * opiekun-scoped list path (`VehiclesService._scopeFilters`) — opiekun
   * without an explicit `carrierId` filter sees the union of their owned
   * carriers' vehicles. Stays repo-side so the single SQL query the list
   * route fires still narrows by the FK index instead of fetching all rows
   * and filtering client-side. Composes with `carrierId` (both apply); the
   * service intersects before calling so an empty `in:` set returns 0 rows.
   */
  carrierIds?: string[];
  plannerId?: string;
  /**
   * Phase 11 — filter to a single dispatch Team (`Vehicle.dispatchTeamId`),
   * the admin's `?dispatchTeamId=`. Replaces the legacy `dispatcherId` filter.
   * Ignored when `dispatchTeamIds` is set.
   */
  dispatchTeamId?: string;
  /**
   * T3 (2026-11-13) — the dyspozytor scope: `dispatchTeamId IN (...)`, the
   * server-side `AuthUser.teamIds` (never client-supplied). An EMPTY array (a
   * dyspozytor in no team) matches zero rows — never "all".
   */
  dispatchTeamIds?: readonly string[];
  active?: boolean;
  /**
   * Narrow to the Kontrola denominator «włączone» (docs/31 §2): active
   * vehicle of a live, aktywny carrier (`ENABLED_VEHICLE_WHERE`). Set by the
   * service when a Kontrola drill-down filter (`inRoute` / `gps` /
   * `agreement`) is present, so the list holds the same vehicles the
   * Kontrola cell counts.
   */
  enabledOnly?: boolean;
  q?: string;
  cursor?: string;
  limit: number;
}

/**
 * Impossible team id that forces "0 rows" — what an EMPTY `dispatchTeamIds`
 * (a dyspozytor in no team) turns into (`idInOrNoMatch`): an unassigned
 * dyspozytor must see an EMPTY fleet, never the whole fleet. A valid uuid
 * that matches nothing — see {@link NO_MATCH_ID} for why it can't be a
 * free-form string.
 */
export const NO_TEAM_SENTINEL = NO_MATCH_ID;

@Injectable()
export class VehiclesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<VehicleRow | null> {
    const row = await this.prisma.tx.vehicle.findFirst({
      where: { id },
      include: this.includeShape(),
    });
    return row ? this.flatten(row) : null;
  }

  async list(filters: VehicleListFilters): Promise<VehicleRow[]> {
    const where: Record<string, unknown> = {};
    // `carrierId` and `carrierIds` are both narrowing filters; the service
    // never sends both (if `carrierId` is in the opiekun's set it forwards
    // only `carrierId` for the FK-index path). If a future caller does send
    // both, the explicit `carrierId` wins — the union set is a default-scope
    // hint, not a hard restriction at the repo level.
    if (filters.carrierId) {
      where.carrierId = filters.carrierId;
    } else if (filters.carrierIds) {
      if (filters.carrierIds.length === 0) {
        // Empty union → 0 rows. Prisma rejects `IN ()` at the SQL layer
        // (Postgres won't accept an empty list); we short-circuit with an
        // impossible id filter so the route still returns the canonical
        // `{ items: [], nextCursor: null }` shape with one cheap query.
        where.id = NO_MATCH_ID;
      } else {
        where.carrierId = { in: filters.carrierIds };
      }
    }
    if (filters.plannerId) where.plannerId = filters.plannerId;
    // T3 — the dyspozytor's teams (server-side); `[]` → 0 rows. Wins over the
    // admin's single-team filter.
    if (filters.dispatchTeamIds) {
      where.dispatchTeamId = idInOrNoMatch(filters.dispatchTeamIds);
    } else if (filters.dispatchTeamId) {
      where.dispatchTeamId = filters.dispatchTeamId;
    }
    if (typeof filters.active === 'boolean') where.active = filters.active;
    if (filters.enabledOnly) {
      where.active = ENABLED_VEHICLE_WHERE.active;
      where.carrier = ENABLED_VEHICLE_WHERE.carrier;
    }
    if (filters.q) {
      // 2026-11-05 (docs/32) — the side number is part of the vehicle's label
      // (after the plate since 2026-11-19), so the search box matches it as
      // well as the plate.
      where.OR = [
        { plateNumber: { contains: filters.q, mode: 'insensitive' } },
        { sideNumber: { contains: filters.q, mode: 'insensitive' } },
      ];
    }
    const rows = await this.prisma.tx.vehicle.findMany({
      where,
      include: this.includeShape(),
      orderBy: { createdAt: 'desc' },
      take: filters.limit + 1,
      ...(filters.cursor
        ? { skip: 1, cursor: { id: filters.cursor } }
        : {}),
    });
    return rows.map((r) => this.flatten(r));
  }

  /**
   * Lean projection of every ACTIVE, non-soft-deleted vehicle for the
   * weryfikator km-board (`GET /vehicles/km-board`) and the scoped km-report
   * (`GET /vehicles/km-report`). The soft-delete extension AND-s
   * `deletedAt: null`; we add `active: true` explicitly so deactivated trucks
   * never appear. Only the columns the board renders are selected (no
   * attachments / rates / GPS device) — keeps the query cheap.
   *
   * The optional `scope` narrows by `plannerId` (planista km-report),
   * `dispatchTeamIds` (dyspozytor km-report — his teams), `carrierId` (przewoznik km-report —
   * their OWN carrier, resolved server-side from the JWT) or `carrierIds` (the
   * opiekun km-report — the set of carriers they supervise). The board
   * (weryfikator/admin) and the eksport/admin report pass no scope and see all
   * active vehicles. An EMPTY `carrierIds` set (opiekun supervising nobody)
   * returns 0 rows — it must never degrade into "no filter" (mirrors the
   * `list()` empty-union short-circuit).
   *
   * The row shows BOTH the carrier itself (`carrier`, `{ id, name }` where
   * `name` is `carrier.user.name`) AND the carrier's OPIEKUN (`carrier.opiekun`,
   * a `User`) — owner correction 2026-06-10 #3, see
   * docs/20-phase-7-eksport-weryfikator.md §0′. The `Carrier.opiekunId → User`
   * relation is NOT NULL, so every active vehicle resolves an opiekun.
   * `planner` is projected to its display NAME.
   */
  async listActiveForBoard(
    scope?: VehicleBoardScope,
  ): Promise<VehicleBoardRow[]> {
    const where: Record<string, unknown> = { active: true };
    if (scope?.plannerId) where.plannerId = scope.plannerId;
    // Phase 11 / T3 — dyspozytor km-report scopes by his TEAMS. An empty list
    // (the dyspozytor-without-team case) is an impossible id → 0 rows, never
    // "all".
    if (scope?.dispatchTeamIds) where.dispatchTeamId = idInOrNoMatch(scope.dispatchTeamIds);
    // Carrier scoping (przewoznik → own; opiekun → supervised set). The
    // explicit single `carrierId` (if both somehow present) wins; otherwise an
    // `in:` over the set. An EMPTY set must yield 0 rows — Postgres rejects
    // `IN ()`, so we short-circuit with an impossible id (same posture as
    // `list()`), guaranteeing the empty-supervision opiekun gets an empty board
    // rather than the whole fleet.
    if (scope?.carrierId) {
      where.carrierId = scope.carrierId;
    } else if (scope?.carrierIds) {
      where.carrierId =
        scope.carrierIds.length === 0
          ? NO_MATCH_ID
          : { in: scope.carrierIds };
    }
    const rows = await this.prisma.tx.vehicle.findMany({
      where,
      select: {
        id: true,
        plateNumber: true,
        sideNumber: true,
        createdAt: true,
        carrier: {
          select: {
            id: true,
            user: { select: { name: true } },
            opiekun: { select: { id: true, name: true } },
          },
        },
        plannerId: true,
        planner: { select: { name: true } },
      },
      orderBy: { plateNumber: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      plateNumber: r.plateNumber,
      sideNumber: r.sideNumber,
      carrier: r.carrier
        ? { id: r.carrier.id, name: r.carrier.user?.name ?? null }
        : null,
      opiekun: r.carrier?.opiekun
        ? { id: r.carrier.opiekun.id, name: r.carrier.opiekun.name ?? null }
        : null,
      plannerName: r.planner?.name ?? null,
      plannerId: r.plannerId,
      createdAt: r.createdAt,
    }));
  }

  /**
   * The vehicle's current planista — the scope of
   * `PUT /vehicles/:id/daily-km/:date/explanation` (docs/31 §5.3). `null` when
   * the vehicle does not exist or is soft-deleted (top-level read → the
   * soft-delete extension applies). Inactive vehicles are returned: their
   * recorded days stay explainable.
   */
  async findPlannerLink(id: string): Promise<VehiclePlannerLink | null> {
    const row = await this.prisma.tx.vehicle.findFirst({
      where: { id },
      select: { plannerId: true },
    });
    if (!row) return null;
    return { plannerId: row.plannerId };
  }

  async create(data: {
    carrierId: string;
    plateNumber: string;
    active?: boolean;
    plannerId?: string | null;
    /** Phase 11 — dispatch Team FK (replaces `dispatcherId`). */
    dispatchTeamId?: string | null;
    notes?: string | null;
    certificateL: boolean;
    euro: 'VI';
    fuelCard?: boolean;
    fuelCardNumber?: string | null;
    fuelCardExpiry?: Date | null;
    fuelCardPin?: string | null;
    type: 'MEGA' | 'STD' | 'COIL';
    gb?: boolean | null;
    it?: boolean | null;
    fr?: boolean | null;
    agreement?: boolean | null;
    /**
     * Guarantee Watchdog — the date the guarantee went on (date-only, UTC
     * midnight). The service sets it to business-today when the vehicle is
     * created with `agreement = true` (docs/31, 2026-11-04), else `null`.
     */
    agreementSince?: Date | null;
    rateDe?: number | null;
    rateUe?: number | null;
    rateExport?: number | null;
    rateImport?: number | null;
    ratesPlusTolls?: boolean;
    wasteAllowed?: boolean;
    wasteCountries?: string[];
    adr?: boolean;
    adrClasses?: string[];
    // No device number: the registry device is linked after the insert, in
    // the same transaction, by `VehicleGpsLinkService`.
    sideNumber?: string | null;
    createdById?: string | null;
    /** «Do uzupełnienia» marks of a data-fill mode create (docs/37 §4.4); omitted = `{}`. */
    pendingFields?: string[];
  }): Promise<VehicleRow> {
    // docs/29 R7 — a vehicle created WITH a planista opens its planista
    // journal in the same statement: the `create` row is a nested insert, so
    // the vehicle and its row commit (or fail) together even though
    // `POST /vehicles` runs outside an ambient transaction (manualTransaction,
    // S3 uploads). `validFrom` = the vehicle's `createdAt` — one instant, set
    // here rather than by the DB default so both columns carry the same value.
    // The create-rollback path (`hardDelete`) removes the row with the vehicle
    // (FK ON DELETE CASCADE).
    const createdAt = new Date();
    const plannerId = data.plannerId ?? null;
    const row = await this.prisma.tx.vehicle.create({
      data: {
        createdAt,
        ...(plannerId
          ? {
              plannerAssignments: {
                create: {
                  plannerId,
                  validFrom: createdAt,
                  source: 'create' as const,
                  actorId: data.createdById ?? null,
                },
              },
            }
          : {}),
        carrierId: data.carrierId,
        plateNumber: data.plateNumber,
        active: data.active ?? true,
        plannerId: data.plannerId ?? null,
        dispatchTeamId: data.dispatchTeamId ?? null,
        notes: data.notes ?? null,
        certificateL: data.certificateL,
        euro: data.euro,
        fuelCard: data.fuelCard ?? false,
        fuelCardNumber: data.fuelCardNumber ?? null,
        fuelCardExpiry: data.fuelCardExpiry ?? null,
        fuelCardPin: data.fuelCardPin ?? null,
        type: data.type,
        gb: data.gb ?? null,
        it: data.it ?? null,
        fr: data.fr ?? null,
        agreement: data.agreement ?? null,
        agreementSince: data.agreementSince ?? null,
        rateDe: data.rateDe,
        rateUe: data.rateUe,
        rateExport: data.rateExport,
        rateImport: data.rateImport,
        ratesPlusTolls: data.ratesPlusTolls ?? false,
        wasteAllowed: data.wasteAllowed ?? false,
        wasteCountries: (data.wasteCountries ?? []) as WasteCountry[],
        adr: data.adr ?? false,
        adrClasses: data.adrClasses ?? [],
        sideNumber: data.sideNumber ?? null,
        createdById: data.createdById ?? null,
        ...(data.pendingFields !== undefined ? { pendingFields: data.pendingFields } : {}),
      },
      include: this.includeShape(),
    });
    return this.flatten(row);
  }

  async update(
    id: string,
    data: Record<string, unknown>,
  ): Promise<VehicleRow> {
    const row = await this.prisma.tx.vehicle.update({
      where: { id },
      data,
      include: this.includeShape(),
    });
    return this.flatten(row);
  }

  /**
   * `SELECT … FOR UPDATE` on one vehicle row — the first step of a planista
   * transfer approval (docs/29 §3.2). Must run inside a transaction (the
   * ambient `@Audit` one): the lock is held until it commits, so a concurrent
   * approval, deactivation or edit of the same vehicle waits and then sees
   * the committed result. Returns `false` when the row does not exist
   * (soft-deleted rows still lock — the caller re-reads through the
   * soft-delete-filtered `findById`).
   */
  async lockForUpdate(id: string): Promise<boolean> {
    const rows = await this.prisma.tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "vehicles" WHERE "id" = ${id}::uuid FOR UPDATE`;
    return rows.length > 0;
  }

  /**
   * The FIRST planista of a vehicle created without one (stage A, user
   * decision 5, 2026-11-13) — or, since stage B, a new one after the previous
   * was removed (`unassignPlanner`). Besides the create INSERT, the transfer
   * approval and the removal, the only direct write of `plannerId`. Two
   * statements, run in the
   * caller's transaction (`PATCH /vehicles/:id` → `gpsLink.transaction`):
   *  1. a CONDITIONAL update `WHERE id = ? AND "plannerId" IS NULL` — the row
   *     lock serialises a concurrent first assignment / transfer approval,
   *     and the loser re-reads the committed row and matches nothing;
   *  2. the `assign` row of the planista journal (`validFrom = at`,
   *     `transferId` NULL — CHECK `vehicle_planner_assignment_transfer_link`).
   * Returns `false` when step 1 matched nothing (nothing written). A leftover
   * open journal row makes step 2 fail on the partial unique index (P2002) —
   * the caller maps both to 409.
   */
  async assignFirstPlanner(
    id: string,
    data: { plannerId: string; actorId: string | null; at: Date },
  ): Promise<boolean> {
    const res = await this.prisma.tx.vehicle.updateMany({
      where: { id, plannerId: null },
      data: { plannerId: data.plannerId },
    });
    if (res.count === 0) return false;
    await this.prisma.tx.vehiclePlannerAssignment.create({
      data: {
        vehicleId: id,
        plannerId: data.plannerId,
        validFrom: data.at,
        validTo: null,
        source: 'assign',
        actorId: data.actorId,
      },
    });
    return true;
  }

  /**
   * Stage B (2026-11-13, docs/29 §12) — takes the planista OFF the vehicle:
   * a CONDITIONAL update `WHERE id = ? AND "plannerId" = <the one being
   * removed>` → `plannerId = NULL` (soft-deleted rows never match — the
   * extension filters `updateMany`). `dispatchTeamId` is NOT touched (user
   * decision 4). Runs in the caller's transaction, after the vehicle row lock;
   * `false` = nothing matched (removed / changed meanwhile → the caller's 409).
   * The journal row is closed by `VehiclePlannerAssignmentsRepository
   * .closeOpenByRemoval` in the same transaction.
   */
  async unassignPlanner(id: string, expectedPlannerId: string): Promise<boolean> {
    const res = await this.prisma.tx.vehicle.updateMany({
      where: { id, plannerId: expectedPlannerId },
      data: { plannerId: null },
    });
    return res.count > 0;
  }

  /**
   * Points the vehicle at its new CURRENT planista — only ever called by the
   * transfer approval, next to closing/opening the journal rows (docs/29 R1).
   */
  async setPlanner(id: string, plannerId: string): Promise<void> {
    await this.prisma.tx.vehicle.update({
      where: { id },
      data: { plannerId },
    });
  }

  /**
   * Moves the vehicle into its new planista's team — the transfer approval
   * (Teams T2, 2026-11-13), in the same transaction as `setPlanner`.
   */
  async setDispatchTeam(id: string, dispatchTeamId: string): Promise<void> {
    await this.prisma.tx.vehicle.update({
      where: { id },
      data: { dispatchTeamId },
    });
  }

  async setActive(id: string, active: boolean): Promise<VehicleRow> {
    const row = await this.prisma.tx.vehicle.update({
      where: { id },
      data: {
        active,
        deactivatedAt: active ? null : new Date(),
      },
      include: this.includeShape(),
    });
    return this.flatten(row);
  }

  async softDelete(id: string): Promise<void> {
    await this.prisma.tx.vehicle.delete({ where: { id } });
  }

  /**
   * Physically removes a vehicle row — used by the create rollback path (a
   * failed post-insert step must leave nothing behind) and the Phase 4.4
   * admin hard-delete. The soft-delete extension rewrites BOTH `delete` and
   * `deleteMany` into a soft-delete update, so a REAL delete MUST opt out via
   * the `[INCLUDE_SOFT_DELETED]` escape hatch — otherwise the row survives as
   * a soft-deleted ghost, still occupying the `(carrierId, plateNumber)`
   * unique slot and leaking into nested relation reads.
   */
  async hardDelete(id: string): Promise<void> {
    await this.prisma.tx.vehicle.deleteMany({
      where: { id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.VehicleDeleteManyArgs);
  }

  /**
   * Looks up a SOFT-DELETED tombstone for a `(carrierId, plateNumber)` pair —
   * drives the anti-abuse create guard (409 `VEHICLE_PLATE_SOFT_DELETED`). A
   * carrier could otherwise delete a vehicle and re-add it under the same plate
   * to reset its idle clock.
   *
   * CRITICAL: the soft-delete extension auto-filters `deletedAt: null` on reads,
   * so a tombstone is INVISIBLE to a normal `findFirst`. We opt into the
   * `[INCLUDE_SOFT_DELETED]` escape hatch AND filter `deletedAt: { not: null }`
   * so this returns ONLY tombstones (never a live row — the live duplicate keeps
   * its own unique-index "już istnieje" 409). Returns the bare id or `null`.
   */
  async findSoftDeletedByCarrierAndPlate(
    carrierId: string,
    plateNumber: string,
  ): Promise<{ id: string } | null> {
    const row = await this.prisma.tx.vehicle.findFirst({
      where: { carrierId, plateNumber, deletedAt: { not: null } },
      select: { id: true },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.VehicleFindFirstArgs);
    return row ? { id: (row as { id: string }).id } : null;
  }

  // ── helpers ──────────────────────────────────────────────

  private includeShape() {
    return {
      // The current planista + his raw team (T3 — `planner.team` of the DTO).
      planner: {
        select: {
          id: true,
          login: true,
          name: true,
          teamMemberships: PLANNER_TEAM_MEMBERSHIP_SELECT,
        },
      },
      // Phase 11 — the dispatch Team with its dispatcher roster (replaces the
      // single `dispatcher` relation; `team_members` kind=dyspozytor since T3).
      // NON-SENSITIVE — no rates surface here.
      dispatchTeam: {
        select: {
          id: true,
          name: true,
          active: true,
          members: DISPATCHER_MEMBERS_SELECT,
        },
      },
      carrier: {
        select: {
          id: true,
          user: { select: { login: true, name: true } },
          opiekun: { select: { id: true, login: true, name: true } },
        },
      },
      // The soft-delete extension only intercepts TOP-LEVEL operations —
      // nested relation reads bypass it, so the live-rows filter must be
      // explicit here. Derived flags (fuelCardBlocked/agreementScanMissing)
      // and required-attachment enforcement both depend on this filter.
      attachments: {
        where: { deletedAt: null },
        include: { uploadedBy: UPLOADED_BY_SELECT },
        orderBy: { createdAt: 'asc' },
      },
      // docs/31 stage 10 — the mounted registry device. A soft-deleted device
      // is always unmounted (CHECK `gps_device_deleted_unmounted`), so this
      // nested read needs no `deletedAt` filter. `gpsId` («ID urządzenia»,
      // stage 16) rides along to every DTO that carries the number.
      gpsDevice: { select: { id: true, number: true, gpsId: true, status: true } },
    } as const;
  }

  private flatten(row: VehiclePrismaShape): VehicleRow {
    return {
      id: row.id,
      carrierId: row.carrierId,
      plateNumber: row.plateNumber,
      active: row.active,
      notes: row.notes,
      // The fallbacks below are defensive sentinels for the soft-delete
      // extension's wider inferred type — never observed at runtime since
      // the column is NOT NULL post-phase3_blocks.
      certificateL: row.certificateL ?? false,
      euro: row.euro ?? 'VI',
      fuelCard: row.fuelCard,
      fuelCardNumber: row.fuelCardNumber,
      fuelCardExpiry: row.fuelCardExpiry,
      fuelCardPin: row.fuelCardPin,
      type: row.type ?? 'STD',
      gb: row.gb,
      it: row.it,
      fr: row.fr,
      agreement: row.agreement,
      rateDe: decimalToNumber(row.rateDe),
      rateUe: decimalToNumber(row.rateUe),
      rateExport: decimalToNumber(row.rateExport),
      rateImport: decimalToNumber(row.rateImport),
      ratesPlusTolls: row.ratesPlusTolls,
      wasteAllowed: row.wasteAllowed,
      wasteCountries: row.wasteCountries,
      adr: row.adr,
      adrClasses: row.adrClasses ?? [],
      gpsDevice: row.gpsDevice ?? null,
      sideNumber: row.sideNumber,
      lastDroveAt: row.lastDroveAt,
      plannerId: row.plannerId,
      planner: row.planner
        ? {
            id: row.planner.id,
            login: row.planner.login,
            name: row.planner.name,
            team: row.planner.teamMemberships?.[0]?.team ?? null,
          }
        : null,
      dispatchTeamId: row.dispatchTeamId,
      dispatchTeam: row.dispatchTeam
        ? {
            id: row.dispatchTeam.id,
            name: row.dispatchTeam.name,
            active: row.dispatchTeam.active,
            dispatchers: dispatchersOf(row.dispatchTeam.members),
          }
        : null,
      carrier: row.carrier
        ? {
            id: row.carrier.id,
            login: row.carrier.user.login,
            name: row.carrier.user.name,
          }
        : null,
      opiekun: row.carrier?.opiekun
        ? {
            id: row.carrier.opiekun.id,
            login: row.carrier.opiekun.login,
            name: row.carrier.opiekun.name,
          }
        : null,
      attachments: (row.attachments ?? []).map((a) => ({
        id: a.id,
        vehicleId: a.vehicleId,
        category: a.category,
        storageKey: a.storageKey,
        fileName: a.fileName,
        mimeType: a.mimeType,
        size: a.size,
        uploadedById: a.uploadedById,
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
        status: a.status,
        reviewedAt: a.reviewedAt,
        rejectReason: a.rejectReason,
        uploadedBy: a.uploadedBy ?? null,
      })),
      pendingFields: row.pendingFields ?? [],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }
}

interface VehicleAttachmentPrismaShape {
  id: string;
  vehicleId: string;
  category: VehicleAttachmentCategory;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedById: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  status: DocumentStatus;
  reviewedAt: Date | null;
  rejectReason: string | null;
  uploadedBy?: DocumentUploader | null;
}

interface VehiclePrismaShape {
  id: string;
  carrierId: string;
  plateNumber: string;
  active: boolean;
  notes: string | null;
  // Wide variants — soft-delete extension widens scalars in the inferred type.
  certificateL: boolean | null;
  euro: 'VI' | null;
  fuelCard: boolean;
  fuelCardNumber: string | null;
  fuelCardExpiry: Date | null;
  fuelCardPin: string | null;
  type: 'MEGA' | 'STD' | 'COIL' | null;
  gb: boolean | null;
  it: boolean | null;
  fr: boolean | null;
  agreement: boolean | null;
  rateDe: { toNumber(): number } | number | null;
  rateUe: { toNumber(): number } | number | null;
  rateExport: { toNumber(): number } | number | null;
  rateImport: { toNumber(): number } | number | null;
  ratesPlusTolls: boolean;
  wasteAllowed: boolean;
  wasteCountries: string[];
  adr: boolean;
  adrClasses: string[] | null;
  gpsDevice?: GpsDeviceRef | null;
  sideNumber: string | null;
  lastDroveAt: Date | null;
  plannerId: string | null;
  planner?: {
    id: string;
    login: string;
    name: string | null;
    teamMemberships?: { team: { id: string; name: string; active: boolean } }[];
  } | null;
  dispatchTeamId: string | null;
  dispatchTeam?: {
    id: string;
    name: string;
    active: boolean;
    members?: { user: RosterDispatcherRow }[];
  } | null;
  carrier?: {
    id: string;
    user: { login: string; name: string | null };
    opiekun?: { id: string; login: string; name: string | null } | null;
  } | null;
  attachments?: VehicleAttachmentPrismaShape[];
  // Optional — a row without it (a test double) reads as «nothing pending».
  pendingFields?: string[] | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

function decimalToNumber(
  v: { toNumber(): number } | number | null | undefined,
): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (typeof (v as { toNumber?: () => number }).toNumber === 'function') {
    return (v as { toNumber(): number }).toNumber();
  }
  return null;
}
