import { Injectable } from '@nestjs/common';

import {
  DelegationCancelReason as PrismaDelegationCancelReason,
  DelegationStatus as PrismaDelegationStatus,
  GpsDeviceStatus as PrismaGpsDeviceStatus,
  VehicleAttachmentCategory as PrismaVehicleAttachmentCategory,
} from '@magguarantee/database';
import type {
  AgreementEffectiveInput,
  AgreementScanLike,
  CarrierDocumentsState,
  DelegationCancelReason,
  DelegationStatus,
  VehicleDispatchTeamDto,
} from '@magguarantee/shared';

import { idInOrNoMatch } from '../../common/utils/no-match-id';
import { PrismaService } from '../prisma/prisma.service';
import {
  DISPATCHER_MEMBERS_SELECT,
  dispatchersOf,
  type RosterDispatcherRow,
} from '../teams/team-roster.select';

/** Identity mini of a user stamped on a delegation (reportedBy, cancelledBy, …). */
type UserMiniRow = { id: string; login: string; name: string | null };

/**
 * docs/33 §4.7 — a vehicle's LIVE porozumienie scans, any status, as
 * `isAgreementEffective` reads them. Nested reads bypass the soft-delete
 * extension → explicit `deletedAt: null`. Shared by the vehicle mini
 * (`includeShape`) and the departure snapshot (`findDepartureSnapshotInputs`),
 * so the snapshot judges exactly what the live gate would.
 */
const LIVE_AGREEMENT_SCANS_SELECT = {
  where: { category: PrismaVehicleAttachmentCategory.agreement, deletedAt: null },
  select: { category: true, status: true, expiresAt: true, deletedAt: true },
} as const;

/**
 * A carrier's LIVE company documents, any status, as `missingCarrierDocuments`
 * reads them (it counts approved ones only). Explicit `deletedAt: null` — a
 * nested read. Departure snapshot only (user decision 2026-11-18).
 */
const LIVE_CARRIER_DOCUMENTS_SELECT = {
  where: { deletedAt: null },
  select: { category: true, status: true, expiresAt: true, createdAt: true, deletedAt: true },
} as const;

/**
 * Flat row shape returned by the delegations repository.
 *
 * Post-`20260518113943_delegation_required_fields_and_date_only` the
 * following columns are NOT NULL:
 *   - `trailerId`, `driverId`
 *   - `departureCountry`, `departurePostalCode`
 *   - `plannedReturnAt` (date-only), `returnCountry`, `returnPostalCode`
 *
 * `actualReturnAt` stays nullable — it is only set on transition to
 * `zjechal`. The legacy `delegation_returned_complete` CHECK has been
 * dropped; api enforces the `actualReturnAt`/status pairing.
 */
export interface DelegationRow {
  id: string;
  vehicleId: string;
  /**
   * `dispatchTeamId` is carried for the Phase 11 `getOne` dyspozytor by-id
   * read scope (the planista scope reads the trip's own snapshot
   * `DelegationRow.plannerId` since docs/29, not `vehicle.plannerId`). Phase 11
   * swapped the single `dispatcherId` for the team FK `dispatchTeamId`.
   *
   * Phase 11 Шаг D (additive) — `dispatchTeam` is resolved LIVE from
   * `Vehicle.dispatchTeam` (NOT a snapshot) and IS surfaced on the vehicle
   * mini-reference in the wire DTO. Same shape the VehicleDto/VehicleListItem
   * already emit (`VehicleDispatchTeamDto`). Identity only — NON-SENSITIVE.
   * `null` when the vehicle is not assigned to any team.
   *
   * The four km-guarantee rates (`rateDe`/`rateUe`/`rateExport`/`rateImport`,
   * EUR/km) are ALSO surfaced on the mini to power the modal's «Stawki» block.
   * Unlike the identity fields these are SENSITIVE — the service scrubs all
   * four (plus the «+ opłaty drogowe» flag `ratesPlusTolls`) to `null` for the `dyspozytor` role at the DTO boundary
   * (`DelegationsService.toDto`, see docs/14-design-system.md §6.4.2 / §6.15).
   */
  vehicle: {
    id: string;
    plateNumber: string;
    // `Vehicle.sideNumber` — the secondary half of the tractor's label, after
    // the plate (docs/32; plate first since 2026-11-19). Identity only,
    // NON-SENSITIVE: every role reading the delegation gets it.
    sideNumber: string | null;
    // "Porozumienie" (`Vehicle.agreement`, `Boolean?`) — carried to the claims
    // guarantee gate + the wire VehicleMini. `null`/`false` ⇒ not guaranteed.
    agreement: boolean | null;
    // docs/33 §4.7 — the vehicle's LIVE porozumienie scans (category
    // `agreement`, not deleted, any status): with `agreement` they decide
    // «na porozumieniu» NOW (shared `isAgreementEffective`) — for the wniosek
    // gate and the claimable picker reason only on a trip WITHOUT the
    // departure snapshot `agreementEffectiveAtDeparture` (2026-11-18).
    // Internal — never on the wire.
    agreementScans: AgreementScanLike[];
    // docs/33 §4.6 — number of the registry device mounted in the vehicle NOW
    // (`uzywany`, not deleted), `null` without one. Wire: `hasGpsDevice` for
    // everyone, the number for internal roles only (DelegationsService.toDto).
    gpsDeviceNumber: string | null;
    // Negotiated km-guarantee rates (EUR/km), Decimal→number at the mapper.
    // SENSITIVE — nulled for `dyspozytor` in `DelegationsService.toDto`.
    rateDe: number | null;
    rateUe: number | null;
    rateExport: number | null;
    rateImport: number | null;
    // «+ opłaty drogowe» — one flag for all four rates. SENSITIVE like the
    // rates: nulled for `dyspozytor` in `DelegationsService.toDto`.
    ratesPlusTolls: boolean | null;
    plannerId: string | null;
    dispatchTeamId: string | null;
    dispatchTeam: VehicleDispatchTeamDto | null;
    // The vehicle's CURRENT planista (`Vehicle.planner`, live). Not the
    // planista of this trip — that is the snapshot `planner` below (docs/29
    // R5); the modal shows «Ciągnik prowadzi obecnie: …» when the two differ.
    planner: { id: string; login: string; name: string | null } | null;
  } | null;
  /**
   * Planista of THIS trip's period — the snapshot `Delegation.plannerId`
   * (docs/29 R5), stamped from `Vehicle.plannerId` on create and moved only by
   * a transfer approval while the trip is `zgloszony` / `gotowy` (R6). Drives
   * the planista read scope (list + by-id) and «ZESPÓŁ PROWADZĄCY».
   */
  plannerId: string | null;
  planner: { id: string; login: string; name: string | null } | null;
  trailerId: string;
  trailer: { id: string; plateNumber: string } | null;
  driverId: string;
  driver: { id: string; firstName: string; lastName: string } | null;
  carrierId: string;
  carrier: { id: string; login: string; name: string | null } | null;
  /**
   * docs/39 §4.10 — the wyjazd's carrier is archived (`Carrier.deletedAt`
   * set; the nested `carrier` read is not filtered). Optional so hand-built
   * rows read as «not archived».
   */
  carrierArchived?: boolean;

  driverNameSnapshot: string | null;
  driverPhoneSnapshot: string | null;

  departureAt: Date;
  departureCountry: string;
  departurePostalCode: string;

  // Required at submit; `plannedReturnAt` is date-only (Prisma returns a
  // `Date` whose UTC midnight matches the stored `@db.Date` value).
  plannedReturnAt: Date;
  returnCountry: string;
  returnPostalCode: string;

  status: DelegationStatus;
  // Actual start of the guarantee period — the day the vehicle really started
  // driving, stamped by the weryfikator on `gotowy → w_trasie`. Date-only stored
  // as UTC midnight (same convention as `actualReturnAt`); `null` until the
  // outing goes `w_trasie`. Drives the linked wniosek's `dateStart`.
  actualDepartureAt: Date | null;
  actualReturnAt: Date | null;

  reportedById: string | null;
  reportedBy: { id: string; login: string; name: string | null } | null;
  reportedAt: Date;
  verifiedById: string | null;
  verifiedBy: { id: string; login: string; name: string | null } | null;
  verifiedAt: Date | null;
  readyById: string | null;
  readyBy: { id: string; login: string; name: string | null } | null;
  readyAt: Date | null;
  // "Nr zlecenia ze spedu" — SpedTrans order number, set on the forward
  // `gotowy` flip, cleared on rollback. `null` until readied.
  spedOrderNumber: string | null;

  notes: string | null;

  /**
   * Phase 7 REWORK (2026-06-20 #4) — the linked wniosek, if any (`@unique` FK on
   * the Claim side). `null` when no claim has been filed against this outing.
   * Used to (a) drive the carrier «claimable wyjazdy» picker and (b) let the
   * UI surface the link. Only the id is carried — the full claim is fetched
   * separately when needed.
   */
  claimId: string | null;
  /**
   * docs/42 stage 2 (docs/14 §27.6) — the linked wniosek's `nrZgl`, read next
   * to `claimId` for the carrier's «Wniosek» column. Optional so hand-built
   * rows read as «no number» (`null`).
   */
  claimNrZgl?: string | null;

  // ── docs/33 — porozumienie time rules (migration 20261106120000) ──
  /** Cancel stamp: written with every `→ anulowany` (manual / auto_stale). */
  cancelledAt: Date | null;
  cancelledById: string | null;
  cancelledBy: UserMiniRow | null;
  cancelReason: DelegationCancelReason | null;
  /** «Przywróć» stamp (stage 4) — never cleared. */
  restoredAt: Date | null;
  restoredById: string | null;
  restoredBy: UserMiniRow | null;
  /** Snapshot at `w_trasie`: the mounted registry device number, or null. */
  gpsDeviceNumberAtDeparture: string | null;
  /**
   * Document snapshots at `w_trasie` (user decision 2026-11-18, migration
   * 20261118120000): «na porozumieniu» (`isAgreementEffective`) and «every
   * mandatory company document» (`missingCarrierDocuments` empty) at the
   * departure. `null` = no snapshot (not departed yet, or departed before the
   * release and the backfill could not tell). Read by the wniosek gates
   * (`firstFailingClaimGate`, `CarrierReadinessService.claimDataIncomplete`).
   */
  agreementEffectiveAtDeparture: boolean | null;
  carrierDocsCompleteAtDeparture: boolean | null;
  /** Snapshots at `w_trasie` (`@db.Date`, UTC midnight): break anchor / last day. */
  breakAnchorAt: Date | null;
  breakDeadlineAt: Date | null;
  /** Snapshot at creation: reported < `delegation_min_notice_hours` before departure. */
  lateNotice: boolean;

  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/**
 * What `markInTransit` snapshots on the departing wyjazd (docs/33 §4.4, §4.6,
 * user decision 2026-11-18), read in the transition's transaction by
 * {@link DelegationsRepository.findDepartureSnapshotInputs}. The documents are
 * handed over RAW — the service judges them with the shared predicates
 * (`isAgreementEffective`, `missingCarrierDocuments`), never a restated rule.
 */
export interface DepartureSnapshotInputs {
  /** Number of the registry device mounted in the vehicle now, or `null`. */
  gpsDeviceNumber: string | null;
  /**
   * Raw `actualReturnAt` (wall-clock labelled UTC, docs/19 #16) of the
   * vehicle's latest `zjechal` wyjazd other than the departing one, or `null`
   * — the ONLY break anchor since 2026-11-12 (a first wyjazd has no break).
   */
  lastReturnAt: Date | null;
  /**
   * The trip's vehicle now: flag `agreement` + its live porozumienie scans
   * (any status) — the `isAgreementEffective` input. The same read as the
   * vehicle mini of {@link DelegationRow}.
   */
  agreement: AgreementEffectiveInput;
  /**
   * The trip's carrier now: `registryKind`, `cabotageDe` + its live company
   * documents (any status) — the `missingCarrierDocuments` input.
   */
  carrierDocuments: CarrierDocumentsState;
}

/**
 * What «Przywróć» checks about the wyjazd's vehicle and carrier (docs/33
 * decision 20), read by {@link DelegationsRepository.findRestoreVehicleState}.
 */
export interface RestoreVehicleState {
  /** `null` — the vehicle is soft-deleted (or gone). */
  vehicle: {
    active: boolean;
    /** The vehicle's CURRENT planista — the restored wyjazd's new snapshot. */
    plannerId: string | null;
    /** The vehicle's team — with `plannerId`, the stage-A gate (2026-11-13). */
    dispatchTeamId: string | null;
  } | null;
  /** The carrier is soft-deleted, or its login user is inactive / deleted. */
  carrierInactive: boolean;
}

/** The «Przywróć» stamp, written by {@link DelegationsRepository.restoreAutoCancelled}. */
export interface RestoreDelegationData {
  restoredAt: Date;
  restoredById: string;
  /** The vehicle's current planista (docs/33 §4.2, docs/29 R5/R6). */
  plannerId: string | null;
}

export interface DelegationListFilters {
  status?: DelegationStatus;
  /**
   * Phase 7 — server-injected status allow-list (the "active board" floor for
   * eksport/weryfikator: `['zgloszony', 'gotowy', 'w_trasie']`, the service's
   * `ACTIVE_DELEGATION_STATUSES`). NEVER client-supplied —
   * `DelegationsService._scopeListFilters` sets it only for those two roles
   * when their `includeHistory` toggle is OFF. It is the ONLY mechanism that
   * restricts which statuses appear, and it is scoped to that one branch so it
   * cannot leak to carrier/planista/dyspozytor/admin/opiekun lists.
   *
   * Precedence: an explicit `status` filter WINS over `statusIn` (the service
   * never sends both, and the repo prefers `status` if both ever arrive) so an
   * explicit `status=zjechal` still resolves to exactly that status — "explicit
   * status always narrows further", per the slice contract.
   */
  statusIn?: DelegationStatus[];
  /**
   * Phase 7 REWORK (2026-06-20 #4) — carrier «claimable wyjazdy» picker. When
   * `true`, restricts to outings that can back a NEW wniosek: status ===
   * `zjechal` AND no claim linked yet (`claim is null`). `w_trasie` is no longer
   * claimable — a wniosek can only back a RETURNED outing. Composes with
   * `carrierId` (the scope branch always pins the carrier). Server-side only —
   * translated to a `status = 'zjechal' AND claim is null` predicate here.
   */
  claimableOnly?: boolean;
  carrierId?: string;
  vehicleId?: string;
  driverId?: string;
  /**
   * Phase 11 dyspozytor auto-scope — restrict to delegations whose vehicle is
   * assigned to one of the dyspozytor's TEAMS
   * (`Delegation.vehicle.dispatchTeamId IN dispatchTeamIds`; several since T3,
   * 2026-11-13). Server-identity driven (never client-supplied); the service
   * sets it from `AuthUser.teamIds`. Translated to a relation filter
   * `vehicle: { dispatchTeamId: { in } }` (the `Vehicle.dispatchTeamId` index
   * keeps the join narrow). An EMPTY list (a dyspozytor with NO team) → 0
   * rows, never "all". Composes with the scalar filters above. (Was
   * `dispatcherId` pre-Phase 11, `dispatchTeamId` until T3.)
   */
  dispatchTeamIds?: readonly string[];
  /**
   * Planista auto-scope — restrict to delegations whose SNAPSHOT planista is
   * this user (`Delegation.plannerId === plannerId`, docs/29 §3.3). Not the
   * vehicle's current planista: after a transfer the previous planista keeps
   * the trips he led and the new one sees only trips from the transfer on
   * (R5/R6). Server-identity driven (never client-supplied); the service sets
   * it from the JWT `sub`. A plain column filter on the
   * `(plannerId, status)` index.
   */
  plannerId?: string;
  /**
   * Opiekun auto-scope — restrict to delegations whose CARRIER is supervised by
   * this opiekun (`Delegation.carrier.opiekunId === carrierOpiekunId`).
   * Server-identity driven (never client-supplied); the service sets it from
   * the JWT `sub` (docs/03-roles.md#opiekun — «Действовать на перевозчиках с
   * другим `opiekunId` (403)»). Translated to a relation filter
   * `carrier: { opiekunId }` (the `Carrier.opiekunId` FK index narrows the
   * join). Mirrors `plannerId` / `dispatchTeamId` exactly, but on the CARRIER
   * axis instead of the vehicle one, so it composes (ANDs) with a `carrierId`
   * pin — the opiekun may narrow to one of their own carriers, and a foreign
   * `carrierId` is already rejected 403 in the service scope branch.
   */
  carrierOpiekunId?: string;
  /**
   * docs/33 decision 26 — `Delegation.cancelReason` equals this value. A
   * client filter (`?cancelReason=`), ANDed with everything else; restored
   * rows keep their `auto_stale` (decision 18).
   */
  cancelReason?: DelegationCancelReason;
  /** ISO datetime — match delegations whose `departureAt` ≥ from. */
  from?: string;
  /** ISO datetime — match delegations whose `departureAt` ≤ to. */
  to?: string;
  q?: string;
  /**
   * docs/42 stage 2 (docs/14 §27.6) — the carrier's own «Wyjazdy» list. NEVER
   * client-supplied: `DelegationsService._scopeListFilters` sets it only in the
   * przewoznik branch. When `true`:
   * - order is `departureAt desc, id desc` (the cursor stays the id);
   * - `q` is split on whitespace and EVERY word must match the plate, the side
   *   number or `driverNameSnapshot` (case-insensitive, any order, no
   *   diacritic folding).
   * Every other role keeps `createdAt desc` and the wider single-string `q`.
   */
  carrierPortal?: boolean;
  cursor?: string;
  limit: number;
}

/**
 * docs/14 §27.6 — the carrier `q`: each whitespace-separated word must hit one
 * of the three fields the carrier sees in a trip row. Words AND, fields OR.
 */
function carrierWordsWhere(q: string): Record<string, unknown>[] {
  return q
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word) => ({
      OR: [
        { vehicle: { plateNumber: { contains: word, mode: 'insensitive' } } },
        { vehicle: { sideNumber: { contains: word, mode: 'insensitive' } } },
        { driverNameSnapshot: { contains: word, mode: 'insensitive' } },
      ],
    }));
}

export interface CreateDelegationData {
  carrierId: string;
  vehicleId: string;
  /** REQUIRED post-migration. */
  trailerId: string;
  /** REQUIRED post-migration. */
  driverId: string;
  driverNameSnapshot: string | null;
  driverPhoneSnapshot: string | null;
  departureAt: Date;
  /** REQUIRED post-migration. */
  departureCountry: string;
  departurePostalCode: string;
  /** REQUIRED post-migration — date-only. */
  plannedReturnAt: Date;
  returnCountry: string;
  returnPostalCode: string;
  notes: string | null;
  reportedById: string | null;
  /**
   * The zgłoszenie moment (true UTC). Passed explicitly — not left to the DB
   * default — so `lateNotice` is computed from exactly the stored value.
   */
  reportedAt: Date;
  /** Snapshot of `Vehicle.plannerId` at registration (docs/29 §3.3). */
  plannerId: string | null;
  /** docs/33 §4.5 — `isLateNotice(reportedAt, departureAt, threshold)`. */
  lateNotice: boolean;
}

export interface UpdateDelegationData {
  status?: DelegationStatus;
  notes?: string | null;
  /**
   * Actual start of the guarantee period — stamped by the weryfikator on the
   * `gotowy → w_trasie` transition (`markInTransit`). Date-only at UTC midnight.
   */
  actualDepartureAt?: Date | null;
  actualReturnAt?: Date | null;
  /**
   * `verifiedBy/At` stamp who advanced an outing's status and when. The
   * weryfikator-driven delegation transitions that used to set these were
   * removed in the Phase 7 rework (2026-06-10 #2) — the columns remain on the
   * model and in this update shape for completeness, but the only delegation
   * mutation today is the carrier cancel path, which leaves them undefined.
   */
  verifiedById?: string | null;
  verifiedAt?: Date | null;
  /** Eksport who marked the outing `gotowy` (stamped in markReady). */
  readyById?: string | null;
  readyAt?: Date | null;
  /**
   * "Nr zlecenia ze spedu" — SpedTrans order number captured on the forward
   * `zgloszony → gotowy` flip (`markReady`). Set to the supplied value on the
   * flip; cleared (`null`) on rollback. Sibling of `readyBy*`.
   */
  spedOrderNumber?: string | null;
  /** docs/33 — cancel stamp, written with `status: 'anulowany'`. */
  cancelledAt?: Date;
  cancelledById?: string | null;
  cancelReason?: DelegationCancelReason;
  /**
   * docs/33 §4.4, §4.6 + user decision 2026-11-18 — the `markInTransit`
   * snapshots. Nothing else writes them (never recomputed after `w_trasie`).
   */
  gpsDeviceNumberAtDeparture?: string | null;
  agreementEffectiveAtDeparture?: boolean;
  carrierDocsCompleteAtDeparture?: boolean;
  breakAnchorAt?: Date | null;
  breakDeadlineAt?: Date | null;
}

@Injectable()
export class DelegationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<DelegationRow | null> {
    const row = await this.prisma.tx.delegation.findFirst({
      where: { id },
      include: this.includeShape(),
    });
    return row ? this.flatten(row) : null;
  }

  /**
   * CREATE-time invariant lookup — returns the conflicting NON-DELETED outing
   * that holds this vehicle in an ACTIVE (non-terminal) status, or `null` when
   * the vehicle is free. Used by `DelegationsService.add` to enforce
   * "≤1 active delegation per vehicle" (docs/04-data-model.md — Delegation
   * status lifecycle invariant).
   *
   * IMPORTANT: unlike `findById` / `list`, this query EXPLICITLY excludes
   * soft-deleted rows (`deletedAt: null`) — a soft-deleted outing must never
   * block a new one. The active set is supplied by the service (the module
   * constant `ACTIVE_DELEGATION_STATUSES`: `{zgloszony, gotowy, w_trasie}`);
   * terminal statuses (`zjechal`, `anulowany`) are outside it and never block.
   * Ordered by `departureAt asc` so the earliest active outing is named first.
   */
  async findActiveByVehicle(
    vehicleId: string,
    activeStatuses: readonly DelegationStatus[],
  ): Promise<DelegationRow | null> {
    return this.findActiveBy({ vehicleId }, activeStatuses);
  }

  /**
   * Same contract as `findActiveByVehicle`, keyed by the trailer: the earliest
   * ACTIVE, non-deleted delegation that holds this trailer, or `null`. Backs
   * the "a trailer can be on at most one active wyjazd" create-time guard.
   */
  async findActiveByTrailer(
    trailerId: string,
    activeStatuses: readonly DelegationStatus[],
  ): Promise<DelegationRow | null> {
    return this.findActiveBy({ trailerId }, activeStatuses);
  }

  /**
   * Same contract as `findActiveByVehicle`, keyed by the driver: the earliest
   * ACTIVE, non-deleted delegation that holds this driver, or `null`. Backs
   * the "a driver can be on at most one active wyjazd" create-time guard.
   */
  async findActiveByDriver(
    driverId: string,
    activeStatuses: readonly DelegationStatus[],
  ): Promise<DelegationRow | null> {
    return this.findActiveBy({ driverId }, activeStatuses);
  }

  private async findActiveBy(
    key: { vehicleId: string } | { trailerId: string } | { driverId: string },
    activeStatuses: readonly DelegationStatus[],
  ): Promise<DelegationRow | null> {
    const row = await this.prisma.tx.delegation.findFirst({
      where: {
        ...key,
        status: { in: [...activeStatuses] },
        deletedAt: null,
      },
      include: this.includeShape(),
      orderBy: { departureAt: 'asc' },
    });
    return row ? this.flatten(row) : null;
  }

  async list(filters: DelegationListFilters): Promise<DelegationRow[]> {
    const where: Record<string, unknown> = {};
    // Explicit single `status` wins over the server-injected `statusIn` floor:
    // an explicit filter is always honoured (and narrows to exactly one status,
    // archived or not). Only when no explicit `status` is present does the
    // active-board allow-list apply — and that is set solely by the
    // eksport/weryfikator scope branch in the service.
    if (filters.status) {
      where.status = filters.status;
    } else if (filters.claimableOnly) {
      // «Claimable» = RETURNED (`zjechal`) AND not yet claimed. A wniosek can only
      // back a returned outing (its period + times + mileage are only final once
      // the weryfikator captured the actual departure/return datetimes), so
      // `w_trasie` is NO LONGER claimable. The status floor is fixed here (not
      // client-supplied) and `claim is null` excludes outings that already back a
      // wniosek (the `@unique` FK means at most one).
      where.status = 'zjechal';
      where.claim = { is: null };
    } else if (filters.statusIn && filters.statusIn.length > 0) {
      where.status = { in: filters.statusIn };
    }
    if (filters.carrierId) where.carrierId = filters.carrierId;
    if (filters.vehicleId) where.vehicleId = filters.vehicleId;
    if (filters.driverId) where.driverId = filters.driverId;
    // Dyspozytor auto-scope — relation filter on the vehicle's CURRENT team
    // (live, the `Vehicle.dispatchTeamId` index narrows the join); `[]` → 0
    // rows.
    if (filters.dispatchTeamIds) {
      where.vehicle = { dispatchTeamId: idInOrNoMatch(filters.dispatchTeamIds) };
    }
    // Planista auto-scope — the trip's own snapshot column (docs/29 §3.3),
    // not the vehicle relation.
    if (filters.plannerId) where.plannerId = filters.plannerId;
    // Opiekun auto-scope — relation filter on the CARRIER (indexed
    // `Carrier.opiekunId`). Independent axis from the vehicle relation above,
    // so it ANDs with `carrierId` / `vehicleId` / the planner+team filters.
    if (filters.carrierOpiekunId) {
      where.carrier = { opiekunId: filters.carrierOpiekunId };
    }
    if (filters.cancelReason) where.cancelReason = filters.cancelReason;
    if (filters.from || filters.to) {
      const range: Record<string, Date> = {};
      if (filters.from) range.gte = new Date(filters.from);
      if (filters.to) range.lte = new Date(filters.to);
      where.departureAt = range;
    }
    if (filters.q && filters.carrierPortal) {
      const words = carrierWordsWhere(filters.q);
      if (words.length > 0) where.AND = words;
    } else if (filters.q) {
      const q = filters.q;
      where.OR = [
        { departureCountry: { contains: q, mode: 'insensitive' } },
        { returnCountry: { contains: q, mode: 'insensitive' } },
        { driverNameSnapshot: { contains: q, mode: 'insensitive' } },
        { vehicle: { plateNumber: { contains: q, mode: 'insensitive' } } },
        { vehicle: { sideNumber: { contains: q, mode: 'insensitive' } } },
        { carrier: { user: { name: { contains: q, mode: 'insensitive' } } } },
        { carrier: { user: { login: { contains: q, mode: 'insensitive' } } } },
      ];
    }
    const rows = await this.prisma.tx.delegation.findMany({
      where,
      include: this.includeShape(),
      // Carrier list: by departure, id as the tiebreak so the id cursor is
      // stable. Staff lists: unchanged `createdAt desc`.
      orderBy: filters.carrierPortal
        ? [{ departureAt: 'desc' }, { id: 'desc' }]
        : { createdAt: 'desc' },
      take: filters.limit + 1,
      ...(filters.cursor
        ? { skip: 1, cursor: { id: filters.cursor } }
        : {}),
    });
    return rows.map((r) => this.flatten(r));
  }

  async create(data: CreateDelegationData): Promise<DelegationRow> {
    const row = await this.prisma.tx.delegation.create({
      data: {
        carrierId: data.carrierId,
        vehicleId: data.vehicleId,
        trailerId: data.trailerId,
        driverId: data.driverId,
        driverNameSnapshot: data.driverNameSnapshot,
        driverPhoneSnapshot: data.driverPhoneSnapshot,
        departureAt: data.departureAt,
        departureCountry: data.departureCountry,
        departurePostalCode: data.departurePostalCode,
        plannedReturnAt: data.plannedReturnAt,
        returnCountry: data.returnCountry,
        returnPostalCode: data.returnPostalCode,
        notes: data.notes,
        reportedById: data.reportedById,
        reportedAt: data.reportedAt,
        plannerId: data.plannerId,
        lateNotice: data.lateNotice,
        status: 'zgloszony',
      },
      include: this.includeShape(),
    });
    return this.flatten(row);
  }

  /**
   * `key → value` of the requested `app_config` rows that exist (absent keys
   * are simply missing) — the docs/33 §4.9 thresholds. Through `prisma.tx`, so
   * a read inside an `@Audit` transaction sees the same snapshot. Same shape
   * as `KontrolaConfigRepository.findValues`.
   */
  async findAppConfigValues(keys: readonly string[]): Promise<Map<string, string>> {
    if (keys.length === 0) return new Map();
    const rows = await this.prisma.tx.appConfig.findMany({
      where: { key: { in: [...keys] } },
      select: { key: true, value: true },
    });
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  /**
   * Inputs of the `markInTransit` snapshots (docs/33 §4.4, §4.6), read on
   * `prisma.tx` — inside the `@Audit('delegation.markInTransit')` transaction,
   * so they are taken in the same transaction as the status flip:
   *   - the registry device mounted in the vehicle now: `gps_devices` row with
   *     this `vehicleId`, status `uzywany`, not soft-deleted (the DB already
   *     keeps `uzywany ⇔ vehicleId` and «deleted ⇒ unmounted»; the filter
   *     states the rule instead of relying on it);
   *   - `max(actualReturnAt)` of the vehicle's OTHER `zjechal`, non-deleted
   *     wyjazdy — the watchdog's `zjechal` anchor (`_latestZjechalReturnByVehicle`
   *     in the watchdog repository, same predicate, one vehicle).
   *   - the documents of the departing trip (user decision 2026-11-18), via
   *     its own vehicle / carrier relations: the vehicle's flag `agreement` +
   *     live porozumienie scans (the vehicle mini's select), the carrier's
   *     `registryKind` / `cabotageDe` + live company documents. Nested reads
   *     bypass the soft-delete extension, so `deletedAt: null` is explicit;
   *     the status is selected, not filtered — the shared predicates decide
   *     what counts. A missing row (unreachable inside the transition) reads
   *     as «no documents».
   * The former agreement read for the break (`agreementSince`, the
   * `effectiveAgreementSince` fallback anchor) is gone since 2026-11-12: the
   * break counts from the last return only.
   */
  async findDepartureSnapshotInputs(
    vehicleId: string,
    departingDelegationId: string,
  ): Promise<DepartureSnapshotInputs> {
    const [device, lastReturn, trip] = await Promise.all([
      this.prisma.tx.gpsDevice.findFirst({
        where: { vehicleId, status: PrismaGpsDeviceStatus.uzywany, deletedAt: null },
        select: { number: true },
      }),
      this.prisma.tx.delegation.aggregate({
        where: {
          vehicleId,
          id: { not: departingDelegationId },
          status: PrismaDelegationStatus.zjechal,
          deletedAt: null,
          actualReturnAt: { not: null },
        },
        _max: { actualReturnAt: true },
      }),
      this.prisma.tx.delegation.findFirst({
        where: { id: departingDelegationId },
        select: {
          vehicle: { select: { agreement: true, attachments: LIVE_AGREEMENT_SCANS_SELECT } },
          carrier: {
            select: { registryKind: true, cabotageDe: true, attachments: LIVE_CARRIER_DOCUMENTS_SELECT },
          },
        },
      }),
    ]);
    return {
      gpsDeviceNumber: device?.number ?? null,
      lastReturnAt: lastReturn._max.actualReturnAt ?? null,
      agreement: {
        agreement: trip?.vehicle.agreement ?? null,
        attachments: trip?.vehicle.attachments ?? [],
      },
      carrierDocuments: {
        registryKind: trip?.carrier.registryKind ?? null,
        cabotageDe: trip?.carrier.cabotageDe ?? false,
        files: trip?.carrier.attachments ?? [],
      },
    };
  }

  /**
   * Transfer approval (docs/29 R6): the vehicle's not-yet-departed trips
   * (`statuses` — `zgloszony` / `gotowy`) whose snapshot is the previous
   * planista move to the new one. `w_trasie` / `zjechal` / `anulowany` keep
   * the planista of their period. Runs in the approval's ambient transaction;
   * returns how many trips moved.
   */
  async reassignPlannerSnapshot(args: {
    vehicleId: string;
    fromPlannerId: string;
    toPlannerId: string;
    statuses: readonly DelegationStatus[];
  }): Promise<number> {
    const res = await this.prisma.tx.delegation.updateMany({
      where: {
        vehicleId: args.vehicleId,
        plannerId: args.fromPlannerId,
        status: { in: [...args.statuses] },
      },
      data: { plannerId: args.toPlannerId },
    });
    return res.count;
  }

  /**
   * «Przywróć» (docs/33 decision 20): is the vehicle still usable — not
   * soft-deleted, `active` — and is its carrier alive (not soft-deleted, login
   * user active and not deleted)? Also the vehicle's CURRENT `plannerId`, which
   * the restored wyjazd takes over. Read on `prisma.tx` — inside the
   * `@Audit('delegation.restore')` transaction. The soft-delete extension
   * filters the top-level vehicle read; the nested carrier read is checked
   * explicitly.
   */
  async findRestoreVehicleState(vehicleId: string): Promise<RestoreVehicleState> {
    const vehicle = await this.prisma.tx.vehicle.findFirst({
      where: { id: vehicleId, deletedAt: null },
      select: {
        active: true,
        plannerId: true,
        dispatchTeamId: true,
        carrier: {
          select: { deletedAt: true, user: { select: { active: true, deletedAt: true } } },
        },
      },
    });
    if (!vehicle) return { vehicle: null, carrierInactive: false };
    const carrier = vehicle.carrier;
    return {
      vehicle: {
        active: vehicle.active,
        plannerId: vehicle.plannerId,
        dispatchTeamId: vehicle.dispatchTeamId,
      },
      carrierInactive:
        carrier.deletedAt !== null || !carrier.user.active || carrier.user.deletedAt !== null,
    };
  }

  /**
   * «Przywróć» write (docs/33 §4.2) — a CONDITIONAL update, so the
   * check-and-set is atomic: only an `anulowany` + `auto_stale` +
   * never-restored, non-deleted row goes back to `zgloszony` with the restore
   * stamp and the new `plannerId`. A double click (or any concurrent change)
   * re-evaluates the predicate on the locked row and updates nothing →
   * `false`. The cancel stamp, `reportedAt`, `departureAt` and `lateNotice`
   * are not touched (decision 18, §4.2). Runs on `prisma.tx`.
   */
  async restoreAutoCancelled(id: string, data: RestoreDelegationData): Promise<boolean> {
    const res = await this.prisma.tx.delegation.updateMany({
      where: {
        id,
        status: PrismaDelegationStatus.anulowany,
        cancelReason: PrismaDelegationCancelReason.auto_stale,
        restoredAt: null,
        deletedAt: null,
      },
      data: {
        status: PrismaDelegationStatus.zgloszony,
        restoredAt: data.restoredAt,
        restoredById: data.restoredById,
        plannerId: data.plannerId,
      },
    });
    return res.count > 0;
  }

  async update(id: string, data: UpdateDelegationData): Promise<DelegationRow> {
    // `undefined` fields are omitted by Prisma (no-op), so passing the whole
    // shape is safe — the cancel path sends only status/notes; the Phase 7
    // transitions add verifiedBy/At (+ actualReturnAt for `returned`).
    const row = await this.prisma.tx.delegation.update({
      where: { id },
      data: {
        status: data.status,
        notes: data.notes,
        actualDepartureAt: data.actualDepartureAt,
        actualReturnAt: data.actualReturnAt,
        verifiedById: data.verifiedById,
        verifiedAt: data.verifiedAt,
        readyById: data.readyById,
        readyAt: data.readyAt,
        spedOrderNumber: data.spedOrderNumber,
        cancelledAt: data.cancelledAt,
        cancelledById: data.cancelledById,
        cancelReason: data.cancelReason,
        gpsDeviceNumberAtDeparture: data.gpsDeviceNumberAtDeparture,
        agreementEffectiveAtDeparture: data.agreementEffectiveAtDeparture,
        carrierDocsCompleteAtDeparture: data.carrierDocsCompleteAtDeparture,
        breakAnchorAt: data.breakAnchorAt,
        breakDeadlineAt: data.breakDeadlineAt,
      },
      include: this.includeShape(),
    });
    return this.flatten(row);
  }

  // ── helpers ──────────────────────────────────────────────

  private includeShape() {
    return {
      // `dispatchTeamId` feeds the Phase 11 `getOne` dyspozytor check; the
      // planista check reads the trip's snapshot `plannerId` (docs/29).
      // Phase 11 Шаг D — `dispatchTeam` (live, with its dispatcher roster) IS
      // surfaced on the vehicle mini. The four km-guarantee rates are selected
      // too (they feed the modal's «Stawki» block); they are SENSITIVE and get
      // scrubbed to `null` for `dyspozytor` in `DelegationsService.toDto`.
      vehicle: {
        select: {
          id: true,
          plateNumber: true,
          // The side number — shown after the plate (docs/32) — identity,
          // NON-SENSITIVE.
          sideNumber: true,
          // "Porozumienie" — half of the claims guarantee gate (with the scans
          // below). NON-SENSITIVE (not a rate).
          agreement: true,
          // docs/33 §4.7 — live porozumienie scans for `isAgreementEffective`.
          // Nested reads bypass the soft-delete extension → explicit filter.
          attachments: LIVE_AGREEMENT_SCANS_SELECT,
          // docs/33 §4.6 — the device mounted now (VehicleMini `hasGpsDevice`).
          // A to-one relation takes no `where`; `flatten` keeps it only when
          // `uzywany` and not deleted (the DB CHECKs already guarantee both).
          gpsDevice: { select: { number: true, status: true, deletedAt: true } },
          // Negotiated km-guarantee rates (EUR/km, Prisma `Decimal?`) → the
          // «Stawki» block. SENSITIVE — role-scrubbed at the DTO boundary.
          rateDe: true,
          rateUe: true,
          rateExport: true,
          rateImport: true,
          ratesPlusTolls: true,
          plannerId: true,
          dispatchTeamId: true,
          dispatchTeam: {
            select: {
              id: true,
              name: true,
              active: true,
              // T3 — the dispatcher roster is `team_members` (kind=dyspozytor).
              members: DISPATCHER_MEMBERS_SELECT,
            },
          },
          // The vehicle's CURRENT planista — identity only (same mini as
          // reportedBy/readyBy). The trip's own planista is `planner` below.
          planner: { select: { id: true, login: true, name: true } },
        },
      },
      // docs/29 — planista of this trip's period (snapshot).
      planner: { select: { id: true, login: true, name: true } },
      trailer: { select: { id: true, plateNumber: true } },
      driver: { select: { id: true, firstName: true, lastName: true } },
      carrier: {
        select: {
          id: true,
          // docs/39 §4.10 — `carrierArchived` (the «Archiwum» badge).
          deletedAt: true,
          user: { select: { login: true, name: true } },
        },
      },
      reportedBy: { select: { id: true, login: true, name: true } },
      verifiedBy: { select: { id: true, login: true, name: true } },
      readyBy: { select: { id: true, login: true, name: true } },
      // docs/33 — who cancelled / restored (identity minis, NON-SENSITIVE).
      cancelledBy: { select: { id: true, login: true, name: true } },
      restoredBy: { select: { id: true, login: true, name: true } },
      // Phase 7 REWORK (2026-06-20 #4) — the linked wniosek (id only). `@unique`
      // FK on the Claim side, so this is at most one row. `nrZgl` since
      // docs/42 stage 2 (the carrier's «Wniosek» column).
      claim: { select: { id: true, nrZgl: true } },
    } as const;
  }

  private flatten(row: DelegationPrismaShape): DelegationRow {
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      vehicle: row.vehicle
        ? {
            id: row.vehicle.id,
            plateNumber: row.vehicle.plateNumber,
            sideNumber: row.vehicle.sideNumber,
            agreement: row.vehicle.agreement,
            // `?? []` / `?? null`: defensive sentinels for the soft-delete
            // extension's widened inferred type (the include always asks).
            agreementScans: (row.vehicle.attachments ?? []).map((a) => ({
              category: a.category,
              status: a.status,
              expiresAt: a.expiresAt,
              deletedAt: a.deletedAt,
            })),
            gpsDeviceNumber: liveDeviceNumber(row.vehicle.gpsDevice),
            // Decimal→number (same helper the vehicles repo uses). `null`
            // preserved; scrubbed for `dyspozytor` later in `toDto`.
            rateDe: decimalToNumber(row.vehicle.rateDe),
            rateUe: decimalToNumber(row.vehicle.rateUe),
            rateExport: decimalToNumber(row.vehicle.rateExport),
            rateImport: decimalToNumber(row.vehicle.rateImport),
            ratesPlusTolls: row.vehicle.ratesPlusTolls,
            plannerId: row.vehicle.plannerId,
            dispatchTeamId: row.vehicle.dispatchTeamId,
            // Phase 11 Шаг D — live dispatch team, normalised to the shared
            // `VehicleDispatchTeamDto` shape (same map the vehicles repo runs).
            dispatchTeam: row.vehicle.dispatchTeam
              ? {
                  id: row.vehicle.dispatchTeam.id,
                  name: row.vehicle.dispatchTeam.name,
                  active: row.vehicle.dispatchTeam.active,
                  dispatchers: dispatchersOf(row.vehicle.dispatchTeam.members),
                }
              : null,
            planner: row.vehicle.planner ?? null,
          }
        : null,
      plannerId: row.plannerId,
      planner: row.planner ?? null,
      trailerId: row.trailerId,
      trailer: row.trailer ?? null,
      driverId: row.driverId,
      driver: row.driver ?? null,
      carrierId: row.carrierId,
      carrier: row.carrier
        ? {
            id: row.carrier.id,
            login: row.carrier.user.login,
            name: row.carrier.user.name,
          }
        : null,
      carrierArchived: (row.carrier?.deletedAt ?? null) !== null,
      driverNameSnapshot: row.driverNameSnapshot,
      driverPhoneSnapshot: row.driverPhoneSnapshot,
      departureAt: row.departureAt,
      departureCountry: row.departureCountry,
      departurePostalCode: row.departurePostalCode,
      plannedReturnAt: row.plannedReturnAt,
      returnCountry: row.returnCountry,
      returnPostalCode: row.returnPostalCode,
      status: row.status,
      actualDepartureAt: row.actualDepartureAt,
      actualReturnAt: row.actualReturnAt,
      reportedById: row.reportedById,
      reportedBy: row.reportedBy ?? null,
      reportedAt: row.reportedAt,
      verifiedById: row.verifiedById,
      verifiedBy: row.verifiedBy ?? null,
      verifiedAt: row.verifiedAt,
      readyById: row.readyById,
      readyBy: row.readyBy ?? null,
      readyAt: row.readyAt,
      spedOrderNumber: row.spedOrderNumber,
      notes: row.notes,
      claimId: row.claim?.id ?? null,
      claimNrZgl: row.claim?.nrZgl ?? null,
      // docs/33 — `?? null` / `?? false`: defensive sentinels for the
      // soft-delete extension's widened inferred type (columns exist since
      // migration 20261106120000).
      cancelledAt: row.cancelledAt ?? null,
      cancelledById: row.cancelledById ?? null,
      cancelledBy: row.cancelledBy ?? null,
      cancelReason: row.cancelReason ?? null,
      restoredAt: row.restoredAt ?? null,
      restoredById: row.restoredById ?? null,
      restoredBy: row.restoredBy ?? null,
      gpsDeviceNumberAtDeparture: row.gpsDeviceNumberAtDeparture ?? null,
      agreementEffectiveAtDeparture: row.agreementEffectiveAtDeparture ?? null,
      carrierDocsCompleteAtDeparture: row.carrierDocsCompleteAtDeparture ?? null,
      breakAnchorAt: row.breakAnchorAt ?? null,
      breakDeadlineAt: row.breakDeadlineAt ?? null,
      lateNotice: row.lateNotice ?? false,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }
}

/**
 * The number of a vehicle's registry device when it is LIVE and MOUNTED
 * (`uzywany`, not soft-deleted) — `null` otherwise. The DB CHECKs make any
 * linked device such a device; the guard keeps a wider read from ever counting
 * a free / in-service / deleted one (same stance as shared `isGpsEffective`).
 */
function liveDeviceNumber(
  device: { number: string; status: string; deletedAt: Date | null } | null | undefined,
): string | null {
  if (!device || device.deletedAt !== null) return null;
  return device.status === PrismaGpsDeviceStatus.uzywany ? device.number : null;
}

interface DelegationPrismaShape {
  id: string;
  vehicleId: string;
  vehicle?: {
    id: string;
    plateNumber: string;
    sideNumber: string | null;
    agreement: boolean | null;
    attachments?: AgreementScanLike[];
    gpsDevice?: { number: string; status: string; deletedAt: Date | null } | null;
    // Prisma returns `Decimal` for these (nullable). Typed the same way the
    // vehicles repo raw shape does so the shared `decimalToNumber` narrows it.
    rateDe: { toNumber(): number } | number | null;
    rateUe: { toNumber(): number } | number | null;
    rateExport: { toNumber(): number } | number | null;
    rateImport: { toNumber(): number } | number | null;
    ratesPlusTolls: boolean;
    plannerId: string | null;
    dispatchTeamId: string | null;
    dispatchTeam?: {
      id: string;
      name: string;
      active: boolean;
      members?: { user: RosterDispatcherRow }[];
    } | null;
    planner?: { id: string; login: string; name: string | null } | null;
  } | null;
  plannerId: string | null;
  planner?: { id: string; login: string; name: string | null } | null;
  trailerId: string;
  trailer?: { id: string; plateNumber: string } | null;
  driverId: string;
  driver?: { id: string; firstName: string; lastName: string } | null;
  carrierId: string;
  carrier?: {
    id: string;
    // Optional: a narrower include / a test double reads as «not archived».
    deletedAt?: Date | null;
    user: { login: string; name: string | null };
  } | null;
  driverNameSnapshot: string | null;
  driverPhoneSnapshot: string | null;
  departureAt: Date;
  departureCountry: string;
  departurePostalCode: string;
  plannedReturnAt: Date;
  returnCountry: string;
  returnPostalCode: string;
  status: DelegationStatus;
  actualDepartureAt: Date | null;
  actualReturnAt: Date | null;
  reportedById: string | null;
  reportedBy?: { id: string; login: string; name: string | null } | null;
  reportedAt: Date;
  verifiedById: string | null;
  verifiedBy?: { id: string; login: string; name: string | null } | null;
  verifiedAt: Date | null;
  readyById: string | null;
  readyBy?: { id: string; login: string; name: string | null } | null;
  readyAt: Date | null;
  spedOrderNumber: string | null;
  notes: string | null;
  claim?: { id: string; nrZgl?: string } | null;
  cancelledAt?: Date | null;
  cancelledById?: string | null;
  cancelledBy?: UserMiniRow | null;
  cancelReason?: DelegationCancelReason | null;
  restoredAt?: Date | null;
  restoredById?: string | null;
  restoredBy?: UserMiniRow | null;
  gpsDeviceNumberAtDeparture?: string | null;
  agreementEffectiveAtDeparture?: boolean | null;
  carrierDocsCompleteAtDeparture?: boolean | null;
  breakAnchorAt?: Date | null;
  breakDeadlineAt?: Date | null;
  lateNotice?: boolean;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

// Prisma `Decimal → number | null` normaliser. Byte-identical to the copy in
// `vehicles.repository.ts` / `trailers.repository.ts` — the codebase keeps one
// private helper per repository rather than a shared export, so this mirrors
// that established convention (NOT a divergent variant).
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
