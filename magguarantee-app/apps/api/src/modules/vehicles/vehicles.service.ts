import { randomUUID } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  AGREEMENT_SCAN_CATEGORY,
  blocksDeparture,
  documentStatusForUploader,
  effectivePlannerTeam,
  fillModeCreate,
  isAgreementEffective,
  isCountingDocument,
  kontrolaVehicleFlags,
  resolveVehicleTeamOnCreate,
  resolveVehicleTeamOnUpdate,
  startOfBusinessTodayUtc,
  VEHICLE_PLANNER_ALREADY_ASSIGNED,
  VEHICLE_PLANNER_ALREADY_ASSIGNED_MESSAGE,
  VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER,
  VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER_MESSAGE,
} from '@magguarantee/shared';

import type {
  CreateVehicleDto,
  CreateVehicleFillModeDto,
  DocumentStatus,
  FillModeCreateValues,
  UpdateVehicleDto,
  VehicleAttachmentCategory,
  VehicleAttachmentDto,
  VehicleDto,
  VehicleFilters,
  VehicleLifecycleStatus,
} from '@magguarantee/shared';

import {
  VehicleDelegationStatusRepository,
  type VehicleDelegationStatus,
} from './vehicle-delegation-status.repository';
import {
  EMPTY_DELEGATION_STATUS,
  computeVehicleLifecycle,
  type VehicleLifecycleInfo,
} from './vehicle-lifecycle';

import {
  assertMayRemoveAttachments,
  assertUploadAllowed,
  documentLifecycleToDto,
  parseExpiresAt,
  type UploadedFile,
} from '../../common/attachments';
import { AuditContext } from '../../common/audit';
import { can } from '../../common/authz/can';
import { dispatcherTeamIds, isInDispatcherScope } from '../../common/authz/dispatcher-scope';
import {
  isPrismaUniqueViolation,
  uniqueViolationToConflict,
} from '../../common/errors/prisma-error';
import {
  auditPendingMarksSynced,
  auditStaleMarksDropped,
  hideVehiclePendingFrom,
  pendingFieldsAfterSave,
  pendingFieldsAfterState,
  pendingFieldsAfterSync,
} from '../../common/utils/pending-fields';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarriersRepository } from '../carriers/carriers.repository';
import {
  VehicleGpsLinkService,
  linksNewDevice,
  type AppliedGpsLink,
  type GpsLinkPlan,
} from '../gps-devices/vehicle-gps-link.service';
import { GuaranteeWatchdogService } from '../guarantee-watchdog/guarantee-watchdog.service';
import { StorageService, type StorageObject } from '../storage/storage.service';
import { TeamsRepository } from '../teams/teams.repository';
import { UsersRepository } from '../users/users.repository';
import {
  extensionForMime,
  isAllowedMimeType,
  type CategorizedUpload,
} from './attachment-validation';
import {
  VehicleAttachmentsRepository,
  type VehicleAttachmentRow,
} from './vehicle-attachments.repository';
import {
  computeVehicleAssignmentFlag,
  computeVehicleDerivedFlags,
} from './vehicle-derived-flags';
import {
  hasKontrolaListFilters,
  matchesKontrolaListFilters,
  type KontrolaListFilters,
} from './vehicle-list-filters';
import { VehiclePlannerTransfersRepository } from './vehicle-planner-transfers.repository';
import {
  VehiclesRepository,
  type VehicleListFilters,
  type VehicleRow,
  type VehicleRowAttachment,
} from './vehicles.repository';

/**
 * Machine code for the same-plate soft-delete recreate block (anti-abuse).
 * Published in docs/13-api-design.md#vehicles — do NOT rename. A carrier must
 * not be able to delete+recreate a vehicle to reset its idle clock, so a
 * soft-deleted tombstone for `(carrierId, plateNumber)` blocks the recreate
 * with a distinct, self-explanatory 409.
 */
const VEHICLE_PLATE_SOFT_DELETED_CODE = 'VEHICLE_PLATE_SOFT_DELETED';

/** Canonical `list()` response — one cursor-paginated page of vehicle DTOs. */
interface VehiclePage {
  items: VehicleDto[];
  nextCursor: string | null;
}

/**
 * Role-scoped repository filters: `VehicleFilters` after `_scopeFilters`, minus
 * the derived `lifecycleStatus` — the repository has no such column, so `list()`
 * peels it off and resolves it itself before delegating down.
 */
type ScopedVehicleFilters = Omit<
  VehicleFilters,
  'lifecycleStatus' | 'inRoute' | 'gps' | 'agreement'
> &
  Pick<VehicleListFilters, 'carrierIds' | 'dispatchTeamIds'> & {
    /** The Kontrola denominator «włączone» (repository `enabledOnly`). */
    enabledOnly?: boolean;
  };

/** The DERIVED filters of `GET /vehicles` — classified in memory, then paged. */
interface DerivedVehicleFilters extends KontrolaListFilters {
  lifecycleStatus?: VehicleLifecycleStatus;
}

/** The canonical empty `list()` page (a fresh object per call). */
function emptyPage(): VehiclePage {
  return { items: [], nextCursor: null };
}

/**
 * A vehicle create with every NOT NULL column filled — the strict DTO as is,
 * or a data-fill mode DTO after its placeholders (`fillModeCreate`: `false`,
 * `STD`, the rates `null`). The strict `CreateVehicleDto` is assignable to it.
 */
type VehicleCreateValues = FillModeCreateValues<'vehicle', CreateVehicleFillModeDto>;

/** How a create validates — strict, or the data-fill mode (docs/37 §4.4–4.5). */
interface VehicleCreateMode {
  /** The umowa GPS and «min. 2 z 3» become marks instead of 422s. */
  fillMode: boolean;
  /** The marks to store with the row (`[]` in strict mode). */
  pendingFields: string[];
}

const STRICT_CREATE: VehicleCreateMode = { fillMode: false, pendingFields: [] };

/**
 * Vehicle CRUD service per docs/13-api-design.md#vehicles.
 *
 * Invariants enforced here (per docs/04-data-model.md):
 *   - `plannerId` → User.role='planista'
 *   - `dispatchTeamId` → an ACTIVE `Team` (Phase 11 — replaces the legacy
 *     single `dispatcherId → User.role='dyspozytor'`)
 *   - T2 (2026-11-13): `dispatchTeamId` = the planista's ACTIVE team
 *     (`resolveVehicleTeamOnCreate` / `…OnUpdate`, shared
 *     `domain/vehicle-team.ts`): a value the client sends is ignored when the
 *     planista has one; only a planista without an active team leaves the
 *     manual choice (validated as before).
 *   - composite UNIQUE (carrierId, plateNumber) — DB; we translate the
 *     P2002 to 409 Conflict.
 *
 * GPS device (docs/31 §3 п. 19, 28; §6.2 — stage 10): the form's
 * `gpsDeviceNumber` is linked to the registry «Urządzenia GPS» by
 * `VehicleGpsLinkService` — planned before any write (409
 * `GPS_DEVICE_MOUNTED_ELSEWHERE` / `GPS_DEVICE_IN_SERVICE`), applied in ONE
 * transaction with the vehicle row, undone before the create rollback
 * hard-deletes the vehicle (`ON DELETE RESTRICT`). A soft-deleted vehicle
 * releases its device to `wolny`; a deactivated one keeps it. The DTO carries
 * the device as `gpsDevice` only (the old vehicle column and its derived copy
 * were dropped in stage 12).
 *
 * Required-attachment rule (umowa GPS) — service-layer, because files arrive
 * as separate multipart parts and cannot be expressed in the body Zod schema:
 * ≥1 APPROVED, live `gps` attachment (umowa GPS scan) when
 *   - create: the vehicle gets a GPS device;
 *   - PATCH: the save links a device other than the mounted one (`mount` /
 *     `create` plan — re-sending the same number is no change), or the device
 *     stays mounted and the PATCH removes an approved umowa (the last one must
 *     not go). A PATCH that leaves the device untouched otherwise does NOT
 *     check it (user decision 2026-11-18, docs/36 §3 p. 14: imported vehicles
 *     arrive with a device but without the scan; the opiekun must still be
 *     able to save other fields).
 * Pending / rejected files do not count (docs/30 §3 row 3); files uploaded
 * through these `fleet.write` routes are staff uploads, hence `approved`. A
 * mount from the registry does not check it (a hint on the web, docs/14
 * §20.9.2), and neither does a later form save that keeps that device.
 * Vehicle files carry NO expiry since 2026-11-12 (`DOCUMENT_EXPIRY_RULE.vehicle`
 * = `none`): every new file is stored with `expiresAt = null`; the legacy
 * `gpsExpiresAt` / `agreementExpiresAt` parts of a stale form are dropped
 * before validation (`coerceVehicleMultipartBody`), and the explicit
 * expiry-edit route refuses a date (422 `DOCUMENT_EXPIRY_NOT_ALLOWED`).
 * Kabotaż left the vehicle 2026-10-29 (docs/30 §3 row 6): no `cabotageDe` /
 * `cabotageFr`, no `cabotage_de_insurance` scan rule. The `contract` (scanned
 * umowa) category was removed 2026-07; porozumienie (`agreement`, SOFT) is the
 * only vehicle agreement document. The `adr` boolean stays on the vehicle
 * (permit flag); the ADR certificate scan lives on the Driver (2026-05-29).
 * On create the rules are checked BEFORE any DB/storage write. On update they
 * hold over the post-update set (existing approved live attachments + newly
 * uploaded − removed).
 *
 * Role-scoped list filtering happens here because guards can only fire on
 * per-row routes; collection routes need service-side narrowing.
 */
@Injectable()
export class VehiclesService {
  private readonly logger = new Logger(VehiclesService.name);

  /**
   * Row cap for the derived-filter list path (`_listByDerived`). Matches the
   * fleet aggregates' `limit: 500` full-scan posture — a fleet larger than this
   * gets its tail truncated rather than a slow query.
   */
  private static readonly LIFECYCLE_FILTER_SCAN_CAP = 500;

  constructor(
    private readonly vehicles: VehiclesRepository,
    private readonly users: UsersRepository,
    private readonly carriers: CarriersRepository,
    private readonly attachments: VehicleAttachmentsRepository,
    private readonly storage: StorageService,
    private readonly teams: TeamsRepository,
    // docs/31 stage 10 — the device number of the form ↔ the GPS registry.
    private readonly gpsLink: VehicleGpsLinkService,
    // Guarantee Watchdog — agreement-toggle hook (true→false resolves the open
    // idle episode). `@Optional()` so the positional service-test fakes keep
    // compiling; the hook no-ops when absent.
    @Optional() private readonly guaranteeWatchdog?: GuaranteeWatchdogService,
    // Batched delegation-status lookup for the read-time lifecycle status
    // (`lifecycleStatus`/`daysSinceReturn` on the DTO). `@Optional()` so the
    // positional service-test fakes keep compiling; `toDto` falls back to the
    // no-delegation classification when it is absent (`wylaczona` from the
    // `active` switch, else `bez_wyjazdu` — no idle clock without a return).
    @Optional()
    private readonly delegationStatus?: VehicleDelegationStatusRepository,
    // docs/29 U6 — switching a vehicle off (deactivate, PATCH active=false,
    // soft-delete) cancels its pending planista-transfer request. `@Optional()`
    // like the two above so the positional service-test fakes keep compiling;
    // the hook no-ops when absent.
    @Optional()
    private readonly plannerTransfers?: VehiclePlannerTransfersRepository,
  ) {}

  async list(
    user: AuthUser,
    filters: VehicleFilters,
  ): Promise<VehiclePage> {
    const page = await this._listResolved(user, filters);
    // Capability-scrub every row on the wire (`_scrubForViewer`): dyspozytor never
    // sees the four km rates, and only admin/opiekun/przewoznik see the fuel-card
    // number + PIN. Applied ONCE here so both list paths (`_listPage` /
    // `_listByDerived`) are covered without threading the viewer through
    // each private method.
    return {
      items: page.items.map((v) => this._scrubForViewer(v, user)),
      nextCursor: page.nextCursor,
    };
  }

  private async _listResolved(
    user: AuthUser,
    filters: VehicleFilters,
  ): Promise<VehiclePage> {
    const effective = await this._scopeFilters(user, filters);
    const { lifecycleStatus, inRoute, gps, agreement, ...scoped } = effective;
    const kontrola: KontrolaListFilters = { inRoute, gps, agreement };
    const withKontrola = hasKontrolaListFilters(kontrola);
    if (!lifecycleStatus && !withKontrola) return this._listPage(scoped);

    // Every derived filter implies an `active` value: `wylaczona` IS
    // `active=false`, every other lifecycle bucket requires `active=true` (the
    // classifier short-circuits on the manual switch), and a Kontrola
    // drill-down (`inRoute` / `gps` / `agreement`, docs/31 §4.2) works on the
    // «włączone» set — active vehicles of a live, aktywny carrier. A caller
    // asking for the opposite `active` (or `wylaczona` with a Kontrola filter)
    // can match nothing — answer with the canonical empty page instead of
    // firing a query that provably returns 0 rows.
    const requiredActive = lifecycleStatus !== 'wylaczona';
    if (withKontrola && !requiredActive) return emptyPage();
    if (typeof scoped.active === 'boolean' && scoped.active !== requiredActive) {
      return emptyPage();
    }

    // `wylaczona` is a STORED column — plain SQL path, cursor pagination and
    // the single-page delegation lookup stay exactly as they are.
    if (!requiredActive) {
      return this._listPage({ ...scoped, active: false });
    }

    return this._listByDerived(
      { ...scoped, active: true, ...(withKontrola ? { enabledOnly: true } : {}) },
      { lifecycleStatus, ...kontrola },
    );
  }

  /** The plain SQL list path — everything the repository can filter itself. */
  private async _listPage(filters: ScopedVehicleFilters): Promise<VehiclePage> {
    const rows = await this.vehicles.list(filters);
    const hasNext = rows.length > filters.limit;
    const page = hasNext ? rows.slice(0, filters.limit) : rows;
    // ONE batched delegation-status lookup for the whole page (no N+1) → the
    // per-row lifecycle status.
    const lifecycle = await this._lifecycleBatch(page);
    return {
      items: page.map((r) => this.toDto(r, lifecycle.get(r.id))),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * List path for the DERIVED filters: the active-side lifecycle buckets
   * (`aktywna` / `bez_wyjazdu` / `stojaca` / `nieaktywna` / `do_usuniecia`)
   * and the Kontrola drill-down
   * (`inRoute` / `gps` / `agreement`, docs/31 §4.2). There is no column to put
   * in the `WHERE`, so we scan the already role-scoped ACTIVE set (capped at
   * {@link LIFECYCLE_FILTER_SCAN_CAP}; «włączone» only when a Kontrola filter
   * is present), classify it through the SAME batched delegation lookups and
   * shared predicates the fleet aggregates and the Kontrola counters use — so
   * a KPI tile / comparison cell and this list can never disagree — and then
   * page in memory.
   *
   * The scan mirrors the established fleet-aggregate posture (`vehicles.list`
   * with `limit: 200…500` + in-memory classification); it is ONE extra
   * `findMany` over an FK-indexed, `active=true`-narrowed set plus the two
   * grouped delegation reads (and one `w_trasie` read for `inRoute`). Beyond
   * the cap the tail is dropped — same truncation the aggregates already
   * accept.
   *
   * `cursor` keeps its meaning (the last id of the previous page) but is
   * resolved against the FILTERED sequence; an unknown cursor restarts from the
   * top rather than 404-ing.
   */
  private async _listByDerived(
    filters: ScopedVehicleFilters,
    derived: DerivedVehicleFilters,
  ): Promise<VehiclePage> {
    const scan = await this.vehicles.list({
      ...filters,
      cursor: undefined,
      limit: VehiclesService.LIFECYCLE_FILTER_SCAN_CAP,
    });
    const lifecycle = await this._lifecycleBatch(scan);
    const inRoute =
      derived.inRoute === undefined ? new Set<string>() : await this._inRouteIds(scan);
    const matching = scan.filter(
      (r) =>
        (derived.lifecycleStatus === undefined ||
          lifecycle.get(r.id)?.status === derived.lifecycleStatus) &&
        matchesKontrolaListFilters(
          kontrolaVehicleFlags({ ...r, inRoute: inRoute.has(r.id) }),
          derived,
        ),
    );
    const start = filters.cursor
      ? matching.findIndex((r) => r.id === filters.cursor) + 1
      : 0;
    const rest = matching.slice(start);
    const hasNext = rest.length > filters.limit;
    const page = rest.slice(0, filters.limit);
    return {
      items: page.map((r) => this.toDto(r, lifecycle.get(r.id))),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * Ids of `rows` with a `w_trasie` outing — the read behind Kontrola A1
   * (`VehicleDelegationStatusRepository.vehicleIdsInRoute`). Without the
   * optional repository (positional test fakes) nothing is in route.
   */
  private async _inRouteIds(rows: VehicleRow[]): Promise<Set<string>> {
    if (!this.delegationStatus) return new Set();
    return this.delegationStatus.vehicleIdsInRoute(rows.map((r) => r.id));
  }

  async getById(user: AuthUser, id: string): Promise<VehicleDto> {
    const row = await this.vehicles.findById(id);
    if (!row) throw new NotFoundException('Pojazd nie znaleziony');
    this._assertVehicleReadable(user, row);
    // Single vehicle → one delegation lookup for the lifecycle status.
    const ds = await this._delegationStatusOf(id);
    return this._scrubForViewer(this.toDto(row, this._lifecycleFor(row, ds)), user);
  }

  /**
   * Creates a vehicle plus its GPS device link and umowa GPS / porozumienie
   * attachments.
   *
   * Order: plan the GPS device (409s) → validate the rules (422) → ONE
   * transaction: insert Vehicle + link the device (`VehicleGpsLinkService`)
   * → upload each file to MinIO → insert `VehicleAttachment` rows. On any
   * post-commit failure the uploaded objects are removed, the device link is
   * undone (a device created here is deleted, a mounted free one returns to
   * `wolny`) and THEN the vehicle row is hard-deleted (`ON DELETE RESTRICT`) —
   * all-or-nothing.
   */
  async create(
    user: AuthUser,
    dto: CreateVehicleDto,
    uploads: CategorizedUpload[],
  ): Promise<VehicleDto> {
    return this._create(user, dto, uploads, STRICT_CREATE);
  }

  /**
   * `POST /vehicles` while «Tryb uzupełniania danych» is active (docs/37
   * §4.3–4.5; the controller took the snapshot and parsed the relaxed body).
   * Empty `certificateL` / `type` / rates get their placeholders (`false`,
   * `STD`, `NULL`) and marks; a device without the umowa GPS file part gets
   * the mark `gpsAgreementScan`, fewer than 2 of GB / IT / FR the mark
   * `countries` — both instead of a 422 (shared `fillModeCreate`). Every
   * other rule (fuel card, waste, ADR classes, porozumienie flag, the GPS
   * registry 409s, the plate tombstone) is as strict as ever.
   */
  async createInFillMode(
    user: AuthUser,
    dto: CreateVehicleFillModeDto,
    uploads: CategorizedUpload[],
  ): Promise<VehicleDto> {
    const { values, pendingFields } = fillModeCreate('vehicle', dto, {
      fileCategories: uploads.map((u) => u.category),
    });
    AuditContext.setMetadata({ dataFillMode: true });
    return this._create(user, values, uploads, { fillMode: true, pendingFields });
  }

  /** The common create of both modes (see `create` for the order of steps). */
  private async _create(
    user: AuthUser,
    dto: VehicleCreateValues,
    uploads: CategorizedUpload[],
    mode: VehicleCreateMode,
  ): Promise<VehicleDto> {
    await this._assertCarrierAccessibleForWrite(user, dto.carrierId);
    // R7 — the first planista is set here, directly, when chosen; the
    // repository opens the `create` row of the planista journal in the same
    // INSERT. Stage A (2026-11-13): optional — `null` / absent = «na razie
    // brak», no journal row; the first planista then comes later via `update`.
    if (dto.plannerId) await this._assertRole(dto.plannerId, 'planista');
    // T2 — the team follows the planista; the body's team (may be `null`)
    // without a planista or for a planista without an active team.
    const dispatchTeamId = await this._teamOnCreate(dto);

    // Anti-abuse: block recreating a vehicle with the same
    // `(carrierId, plateNumber)` as a SOFT-DELETED tombstone. The plain unique
    // index would already 409 with a generic "już istnieje", but that hides the
    // real reason — the plate belongs to a previously-removed vehicle and a
    // delete+recreate must not silently reset the idle clock. We surface a
    // DISTINCT, self-explanatory 409 instead.
    //
    // FUTURE: the coming "no re-add for 3 months after ADMIN deletion" rule will
    // RELAX this — a tombstone older than 3 months becomes re-addable, and the
    // recreate should RESURRECT the tombstone (restore `deletedAt=null`) rather
    // than insert a fresh row, so the idle anchor (the last zjechał) is
    // preserved. Do NOT implement that here, and do NOT relax the unique index.
    // (T2: a resurrected vehicle must take its planista's team in the same
    // write — `resolveVehicleTeamOnUpdate`; no restore path exists today.)
    await this._assertNoSoftDeletedTombstone(dto.carrierId, dto.plateNumber);

    // GPS device (docs/31 stage 10) — decided before any write: a number
    // mounted elsewhere / in service is a 409 with nothing written.
    const gpsPlan = await this.gpsLink.plan(null, dto.gpsDeviceNumber);

    // Required-attachment + cross-field rules — checked BEFORE any write so a
    // missing screenshot / bad field combo fails clean with 422 (no orphans).
    this._assertVehicleRulesOnCreate(dto, uploads, gpsPlan.deviceAfter, mode.fillMode);

    const { row, gps } = await this._persistVehicleWithDevice(
      user,
      dto,
      gpsPlan,
      dispatchTeamId,
      mode.pendingFields,
    );
    const persisted = await this._attachUploadsWithRollback(
      row,
      uploads,
      this._provenanceOf(user),
      // On create, a failed attachment step must also remove the vehicle row
      // so the request is all-or-nothing (no half-built vehicle left behind) —
      // after undoing its device link (RESTRICT FK).
      { rollbackVehicle: true, beforeVehicleRollback: () => this.gpsLink.undo(gps) },
    );

    // Onboarding state is derived on read from the live child-count snapshot
    // (see `CarriersService.toDto`) — creating a vehicle no longer needs a
    // side-effect to mutate any carrier-level flag.
    //
    // A freshly created vehicle cannot yet have any delegation (the FK points at
    // the row we just inserted), so its lifecycle is the no-delegation case —
    // no lookup needed.
    // Marks as the viewer may see them (docs/36 decisions 11, 15).
    return hideVehiclePendingFrom(
      this.toDto(persisted, this._lifecycleFor(persisted, EMPTY_DELEGATION_STATUS)),
      user,
    );
  }

  /**
   * Updates a vehicle. Supports adding new attachments (file parts) and
   * removing existing ones (`removeAttachmentIds`). The required-attachment
   * rule must hold over the post-update set: existing live attachments minus
   * removed plus newly uploaded.
   *
   * The planista (docs/29 R1, revised 2026-11-13 stage A): a vehicle WITH a
   * planista refuses any `plannerId` with 422
   * `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER` (transfer requests only); a
   * vehicle WITHOUT one takes its FIRST planista here — once, see
   * `_firstPlannerOf` / `_assignFirstPlanner`. `actor` closes a pending
   * transfer request when the PATCH switches the vehicle off (U6).
   *
   * Removing needs `carrier_documents.delete` on top of the route's
   * `fleet.write` — admin and the carrier's opiekun (customer decision
   * 2026-11-12, reverting 2026-11-04; the check itself dates from docs/30 §6
   * «Доработка (2026-11-04)»): a non-empty `removeAttachmentIds` without it
   * is 403 `ATTACHMENT_REMOVE_FORBIDDEN` before anything is read or written
   * (`assertMayRemoveAttachments`, a `can()` capability check — the scope
   * is the route's `@OpiekunOwns`; fails closed without `actor`). New file
   * parts alone are not affected.
   *
   * GPS device (docs/31 stage 10): `gpsDeviceNumber` is planned before any
   * write — 409 for a device mounted elsewhere / in service — and applied in
   * ONE transaction with the scalar
   * update (clear / replace → the previous device returns to `wolny`; the
   * same number → no-op). The umowa GPS rule fires only when the save links a
   * different device or removes an approved umowa of a device that stays
   * (`_gpsScanRequiredOnUpdate`, decision 2026-11-18).
   */
  async update(
    id: string,
    dto: UpdateVehicleDto,
    uploads: CategorizedUpload[],
    actor?: AuthUser,
  ): Promise<VehicleDto> {
    // `removeAttachmentIds` deletes documents: `carrier_documents.delete`
    // (admin and the carrier's opiekun — customer decision 2026-11-12,
    // reverting 2026-11-04). Checked FIRST — before any lookup, storage
    // put or DB write — so a refused request changes nothing (403
    // `ATTACHMENT_REMOVE_FORBIDDEN`).
    assertMayRemoveAttachments(dto.removeAttachmentIds, actor);
    const existing = await this.vehicles.findById(id);
    if (!existing) throw new NotFoundException('Pojazd nie znaleziony');
    // ONE delegation-status lookup, reused for both the before-image and the
    // response: a vehicle update does not touch delegations, so the delegation
    // state is identical pre/post. (`active` may still flip, so
    // the two lifecycle results are computed per-row against this shared state.)
    const ds = await this._delegationStatusOf(id);
    // Capture the pre-mutation row for the audit interceptor — the trimmer
    // narrows this down to the keys present in `after` (= response body)
    // before the audit row lands.
    AuditContext.setBefore(this.toDto(existing, this._lifecycleFor(existing, ds)));
    // Stage A — the first planista of a vehicle without one (422 / no-op
    // otherwise); written below, in the transaction of the scalar update.
    const firstPlanner = await this._firstPlannerOf(existing, dto.plannerId);
    // T2 — the planista's team wins (and re-aligns a drifted vehicle); the
    // body's team only without a planista or for a planista without an active
    // team (validated; `null` = «Bez zespołu»). A first planista counts here:
    // his active team comes along with him.
    const dispatchTeamId = await this._teamOnUpdate(
      existing,
      dto,
      firstPlanner?.id ?? existing.plannerId,
    );

    const removeIds = dto.removeAttachmentIds ?? [];
    const toRemove = await this._resolveRemovals(id, removeIds);

    // GPS device — decided before any write (409s), applied with the update.
    const gpsPlan = await this.gpsLink.plan(existing.gpsDevice, dto.gpsDeviceNumber);

    // Required-attachment + cross-field rules over the post-update state.
    this._assertVehicleRulesOnUpdate(
      existing,
      dto,
      uploads,
      new Set(toRemove.map((a) => a.id)),
      gpsPlan,
    );

    const patch = this._buildUpdatePatch(existing, dto);
    if (dispatchTeamId !== undefined) patch.dispatchTeamId = dispatchTeamId;
    // docs/36 §3.1 p. 11 — the marks this save clears (from the parsed DTO,
    // multipart already coerced). `certificateL` / `type` clear by presence, a
    // rate by any number ≥ 0 (decision 15; `0` is a valid rate) — the form
    // sends a pending key once it is filled (§3.1 p. 12). No rule here demands
    // a rate: an imported vehicle with its rates still `NULL` saves partially
    // (decision 9). Same UPDATE, so the same transaction as the scalars and the
    // GPS link.
    const pendingFields = pendingFieldsAfterSave('vehicle', existing.pendingFields, dto);
    if (pendingFields !== undefined) patch.pendingFields = pendingFields;

    // Guarantee Watchdog — maintain `Vehicle.agreementSince` on the agreement
    // toggle (plan §4). `agreement` is `Boolean?`; NULL is treated as false. Only
    // acts when `dto.agreement` was actually supplied (else `agreementSince` is
    // left untouched). Date-only UTC-midnight (same convention as markReturned's
    // `actualReturnAt`). The value lands in the SAME update as the scalar.
    const agreementTransition = this._resolveAgreementTransition(existing, dto);
    if (agreementTransition !== 'unchanged') {
      patch.agreementSince =
        agreementTransition === 'enabled' ? startOfBusinessTodayUtc() : null;
    }

    const row = await this._updateVehicleWithDevice(existing, patch, gpsPlan, actor, firstPlanner);
    if (firstPlanner) this._auditFirstPlanner(existing, row, firstPlanner);

    // docs/29 U6 — a PATCH that switches the vehicle off cancels its pending
    // planista-transfer request, exactly like `POST /:id/deactivate`.
    if (existing.active && dto.active === false) {
      await this._cancelPendingTransfer(id, actor);
    }

    // Apply attachment removals (soft-delete only — the MinIO object stays,
    // the rule for every user delete since 2026-11-04) and new uploads. The
    // vehicle scalars are already persisted at this point.
    for (const a of toRemove) {
      await this.attachments.softDelete(a.id);
    }
    // The uploader is recorded on PATCH too (it was lost before 2026-10-29).
    await this._attachUploadsWithRollback(row, uploads, this._provenanceOf(actor));

    const fresh = await this.vehicles.findById(id);
    // docs/37 §4.6 — the non-field marks re-checked on the state AFTER the
    // whole save (device, GB / IT / FR, files added / removed).
    const finalRow = await this._dropStaleMarks(fresh ?? row);

    // Guarantee Watchdog — the vehicle just stopped being «na porozumieniu»
    // (docs/31 §4.5): the flag went OFF, or the PATCH removed its last approved
    // porozumienie scan. Close its open idle episode (reason agreement_off).
    if (
      agreementTransition === 'disabled' ||
      (isAgreementEffective(existing) && !isAgreementEffective(finalRow))
    ) {
      this._notifyAgreementLost(id);
    }

    // Marks as the viewer may see them (docs/36 decisions 11, 15).
    return hideVehiclePendingFrom(this.toDto(finalRow, this._lifecycleFor(finalRow, ds)), actor);
  }

  /**
   * The scalar UPDATE and the GPS device link in ONE transaction
   * (`PATCH /vehicles/:id` is `manualTransaction` — uploads stay outside).
   * A first planista (stage A) is written FIRST in the same transaction, so a
   * lost race (409) leaves nothing of the PATCH behind. Answers the re-read
   * row when the link changed (its `gpsDevice`).
   */
  private async _updateVehicleWithDevice(
    existing: VehicleRow,
    patch: Record<string, unknown>,
    gpsPlan: GpsLinkPlan,
    actor: AuthUser | undefined,
    firstPlanner: FirstPlanner | null = null,
  ): Promise<VehicleRow> {
    return this.gpsLink.transaction(async () => {
      if (firstPlanner) await this._assignFirstPlanner(existing.id, firstPlanner, actor);
      let row: VehicleRow;
      try {
        row = await this.vehicles.update(existing.id, patch);
      } catch (err) {
        if (isPrismaUniqueViolation(err)) {
          throw uniqueViolationToConflict(
            err,
            'Pojazd o tym numerze rejestracyjnym już istnieje u tego przewoźnika',
          );
        }
        throw err;
      }
      const gps = await this.gpsLink.apply(row, gpsPlan, actor?.sub ?? null);
      this._auditGpsLink(gps);
      return gps.changed ? ((await this.vehicles.findById(existing.id)) ?? row) : row;
    });
  }

  /**
   * Fires the watchdog agreement-lost hook (closes the vehicle's open idle
   * episode, reason `agreement_off`). Off-path: the hook catches everything
   * internally; the belt-and-suspenders guard here ensures a hook failure never
   * breaks the request. No-op when the service isn't wired (unit tests).
   */
  private _notifyAgreementLost(vehicleId: string): void {
    if (!this.guaranteeWatchdog) return;
    void this.guaranteeWatchdog.onAgreementLost(vehicleId).catch((err) => {
      this.logger.warn({
        msg: 'guarantee watchdog agreement-lost hook enqueue failed (non-fatal)',
        vehicleId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /**
   * Classifies the agreement toggle for the watchdog `agreementSince`
   * maintenance (plan §4). `Vehicle.agreement` is `Boolean?` — NULL is treated
   * as false. Returns `unchanged` when `dto.agreement` was not supplied or the
   * effective boolean did not flip. Otherwise `enabled` (false/null→true) or
   * `disabled` (true→false/null).
   */
  private _resolveAgreementTransition(
    existing: VehicleRow,
    dto: UpdateVehicleDto,
  ): 'enabled' | 'disabled' | 'unchanged' {
    if (dto.agreement === undefined) return 'unchanged';
    const before = existing.agreement === true;
    const after = dto.agreement === true;
    if (before === after) return 'unchanged';
    return after ? 'enabled' : 'disabled';
  }

  /**
   * Switches the vehicle off. `actor` (the caller) closes the vehicle's pending
   * planista-transfer request, in the same `@Audit` transaction (docs/29 U6).
   */
  async deactivate(id: string, actor?: AuthUser): Promise<VehicleDto> {
    const existing = await this.vehicles.findById(id);
    if (!existing) throw new NotFoundException('Pojazd nie znaleziony');
    if (!existing.active) {
      throw new ConflictException('Pojazd jest już nieaktywny');
    }
    const ds = await this._delegationStatusOf(id);
    AuditContext.setBefore(this.toDto(existing, this._lifecycleFor(existing, ds)));
    const row = await this.vehicles.setActive(id, false);
    await this._cancelPendingTransfer(id, actor);
    // active→false ⇒ status collapses to `wylaczona` (short-circuits the clock).
    return this.toDto(row, this._lifecycleFor(row, ds));
  }

  async reactivate(id: string): Promise<VehicleDto> {
    const existing = await this.vehicles.findById(id);
    if (!existing) throw new NotFoundException('Pojazd nie znaleziony');
    if (existing.active) {
      throw new ConflictException('Pojazd jest już aktywny');
    }
    const ds = await this._delegationStatusOf(id);
    AuditContext.setBefore(this.toDto(existing, this._lifecycleFor(existing, ds)));
    const row = await this.vehicles.setActive(id, true);
    return this.toDto(row, this._lifecycleFor(row, ds));
  }

  /**
   * Soft-deletes the vehicle. A removed vehicle can never be handed over, so
   * its pending planista-transfer request is cancelled too (docs/29 U6 — the
   * same rule as deactivation; otherwise it would sit in the inbox forever).
   * Its GPS device returns to `wolny` (docs/31 §3 п. 28; stamped by `actor`)
   * in the same `@Audit` transaction; `metadata.releasedGpsDevice` names it.
   * (Deactivation keeps the device.)
   */
  async softDelete(id: string, actor?: AuthUser): Promise<void> {
    const existing = await this.vehicles.findById(id);
    if (!existing) throw new NotFoundException('Pojazd nie znaleziony');
    const ds = await this._delegationStatusOf(id);
    AuditContext.setBefore(this.toDto(existing, this._lifecycleFor(existing, ds)));
    // The vehicle row first: its UPDATE takes the row lock a concurrent
    // registry mount waits on, so the release below sees any committed mount.
    await this.vehicles.softDelete(id);
    const released = await this.gpsLink.releaseForDeletedVehicle(id, actor?.sub ?? null);
    if (released) AuditContext.setMetadata({ releasedGpsDevice: released });
    await this._cancelPendingTransfer(id, actor);
  }

  /**
   * docs/29 U6 — closes the vehicle's `pending` planista-transfer request as
   * `cancelled`, with `decidedById` = the user who switched the vehicle off.
   * Runs in the caller's ambient transaction when there is one. The count is
   * stashed in the audit metadata so the vehicle's audit row shows it.
   */
  private async _cancelPendingTransfer(
    vehicleId: string,
    actor: AuthUser | undefined,
  ): Promise<void> {
    if (!this.plannerTransfers) return;
    const cancelled = await this.plannerTransfers.cancelPendingForVehicle(
      vehicleId,
      actor?.sub ?? null,
      new Date(),
    );
    if (cancelled > 0) {
      AuditContext.setMetadata({ cancelledPlannerTransfers: cancelled });
    }
  }

  /**
   * Anti-abuse guard for `create`: refuses a recreate whose
   * `(carrierId, plateNumber)` matches a SOFT-DELETED tombstone. A carrier could
   * otherwise delete a vehicle and re-add it under the same plate to zero the
   * idle clock — this makes the block EXPLICIT (a distinct machine code) instead
   * of the generic unique-index "już istnieje". An ACTIVE duplicate is NOT
   * handled here — it keeps its existing "już istnieje" 409 from the unique
   * index (see `_persistVehicle`).
   */
  private async _assertNoSoftDeletedTombstone(
    carrierId: string,
    plateNumber: string,
  ): Promise<void> {
    const tombstone = await this.vehicles.findSoftDeletedByCarrierAndPlate(
      carrierId,
      plateNumber,
    );
    if (tombstone) throw this._plateSoftDeletedConflict();
  }

  /**
   * Builds the 409 for a same-plate recreate of a soft-deleted vehicle — a
   * `ConflictException` (mirroring `TeamsService`/`TrailerTypesService`) with the
   * machine code lifted into the RFC-7807 `extensions` bag (the envelope the web
   * reads via `body.extensions.code`). The code (`VEHICLE_PLATE_SOFT_DELETED`)
   * is published in docs/13-api-design.md#vehicles.
   */
  private _plateSoftDeletedConflict(): ConflictException {
    return new ConflictException({
      code: VEHICLE_PLATE_SOFT_DELETED_CODE,
      message:
        'Ten numer rejestracyjny należy do wcześniej usuniętego pojazdu tego ' +
        'przewoźnika i nie może zostać utworzony ponownie. Skontaktuj się z ' +
        'administratorem, jeśli pojazd ma wrócić do eksploatacji.',
      extensions: { code: VEHICLE_PLATE_SOFT_DELETED_CODE },
    });
  }

  // ── Attachments ──────────────────────────────────────────

  /** Lists the non-deleted attachments of a vehicle as public DTOs. */
  async listAttachments(vehicleId: string): Promise<VehicleAttachmentDto[]> {
    const vehicle = await this.vehicles.findById(vehicleId);
    if (!vehicle) throw new NotFoundException('Pojazd nie znaleziony');
    const rows = await this.attachments.listByVehicle(vehicleId);
    return rows.map((r) => attachmentRowToDto(r));
  }

  /**
   * Returns the byte stream + metadata for an attachment so the controller
   * can proxy it to the HTTP response. MinIO is not publicly reachable —
   * downloads always go through the API.
   */
  async downloadAttachment(
    vehicleId: string,
    attachmentId: string,
  ): Promise<{
    object: StorageObject;
    fileName: string;
    mimeType: string;
    category: VehicleAttachmentCategory;
  }> {
    const att = await this._loadAttachmentOf(vehicleId, attachmentId);
    const object = await this.storage.getObject(att.storageKey);
    return {
      object,
      fileName: att.fileName,
      mimeType: att.mimeType,
      // For the controller's download log line (ids + category, no filename).
      category: att.category,
    };
  }

  /**
   * Soft-deletes an attachment row. The MinIO object stays under the row's
   * `storageKey` — the rule for every user delete (decision 2026-11-04, same
   * as carriers / drivers / trailers), so ops can restore the file by clearing
   * `deletedAt`.
   *
   * Deleting a counting (approved, live) porozumienie scan can end «na
   * porozumieniu» (docs/31 §4.5): the post-delete row is re-read and, when the
   * shared predicate no longer holds, the watchdog closes the vehicle's open
   * idle episode (`agreement_off`).
   *
   * The route does NOT refuse the last approved umowa GPS of a vehicle whose
   * device stays (docs/13 «Правило обязательных вложений» — only a PATCH does);
   * instead the vehicle gets the «Do uzupełnienia» mark `gpsAgreementScan`
   * (docs/37 §5.2 decision 9, `metadata.pendingMarksAdded`) — its new wyjazdy
   * are blocked until an approved umowa is back (decision 7).
   */
  async deleteAttachment(
    vehicleId: string,
    attachmentId: string,
  ): Promise<void> {
    const att = await this._loadAttachmentOf(vehicleId, attachmentId);
    await this.attachments.softDelete(att.id);
    const after = await this.vehicles.findById(vehicleId);
    if (!after) return;
    // docs/37 §5.2 decision 9 — the one fleet path that can OPEN a file
    // mark's condition: sync (add + drop), not drop-only.
    await this._syncMarks(after);
    if (att.category === AGREEMENT_SCAN_CATEGORY && isCountingDocument(att)) {
      if (!isAgreementEffective(after)) {
        this._notifyAgreementLost(vehicleId);
      }
    }
  }

  /**
   * `PATCH /vehicles/:id/attachments/:attachmentId` — the explicit "change the
   * date of an existing file" route (docs/30 §3 rows 2, 13; docs/14 B.5a).
   * Vehicle documents have no expiry since 2026-11-12
   * (`DOCUMENT_EXPIRY_RULE.vehicle` = `none`), so the shared rule check
   * (`parseExpiresAt`) answers a date with 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`
   * before any write. Unlike the legacy date parts of an UPLOAD (dropped
   * silently — the upload itself is what the caller wants), a date here IS
   * the whole request, so it is refused. `null` stays accepted: it clears a
   * date left over on an old row (the same `none` semantics as CEIDG / KRS).
   * Audited with before / after.
   */
  async updateAttachmentExpiry(
    vehicleId: string,
    attachmentId: string,
    expiresAt: string | null,
  ): Promise<VehicleAttachmentDto> {
    const att = await this._loadAttachmentOf(vehicleId, attachmentId);
    const parsed = parseExpiresAt('vehicle', att.category, expiresAt);
    AuditContext.setBefore(attachmentRowToDto(att));
    const row = await this.attachments.updateExpiry(att.id, parsed);
    return attachmentRowToDto(row);
  }

  /**
   * Stores ONE file for an existing vehicle: validate it (MIME / size) → put
   * the bytes to MinIO → insert the row; the object is removed again when the
   * insert fails. The caller decides category, status and uploader — reused by
   * the carrier-scoped upload of the «Dokumenty» tab (docs/30 §3 row 10, stage
   * 4). No expiry: vehicle documents have none since 2026-11-12.
   */
  async attachFile(
    vehicleId: string,
    category: VehicleAttachmentCategory,
    file: UploadedFile,
    meta: UploadProvenance,
  ): Promise<VehicleAttachmentDto> {
    const vehicle = await this.vehicles.findById(vehicleId);
    if (!vehicle) throw new NotFoundException('Pojazd nie znaleziony');
    assertUploadAllowed(file);
    const row = await this._putAndInsert(vehicleId, category, file, meta);
    // docs/37 §4.6 — a staff upload is approved at once and can close the
    // `gpsAgreementScan` mark; a carrier's (pending) one cannot.
    const after = await this.vehicles.findById(vehicleId);
    if (after) await this._dropStaleMarks(after);
    return attachmentRowToDto(row);
  }

  /**
   * Drops the vehicle's non-field marks that no longer hold on `row` — the
   * state AFTER a change (docs/37 §4.6, shared `stalePendingKeys`): the
   * `gpsAgreementScan` mark once the device is off or an approved, live umowa
   * GPS exists; `countries` once 2 of GB / IT / FR are on. Only removes;
   * writes (and notes it on the audit row) only when something changed.
   * Answers the row to answer with.
   */
  private async _dropStaleMarks(row: VehicleRow): Promise<VehicleRow> {
    const next = pendingFieldsAfterState('vehicle', row.pendingFields, row);
    if (next === undefined) return row;
    const updated = await this.vehicles.update(row.id, { pendingFields: next });
    auditStaleMarksDropped('vehicle', row.id, next);
    return updated;
  }

  /**
   * {@link _dropStaleMarks} plus the adding half (docs/37 §5.2 decision 9,
   * shared `syncPendingStateKeys`): `gpsAgreementScan` is added when the device
   * is mounted and no approved, live umowa GPS is left. Only the attachment
   * DELETE uses it. Writes (and notes `pendingMarksAdded` / `staleMarksDropped`
   * on the audit row) only when something changed.
   */
  private async _syncMarks(row: VehicleRow): Promise<VehicleRow> {
    const next = pendingFieldsAfterSync('vehicle', row.pendingFields, row);
    if (next === undefined) return row;
    const updated = await this.vehicles.update(row.id, { pendingFields: next });
    auditPendingMarksSynced('vehicle', row.id, row.pendingFields, next);
    return updated;
  }

  // ── Internals: persistence ───────────────────────────────

  /**
   * The vehicle INSERT and its GPS device link in ONE transaction
   * (`POST /vehicles` is `manualTransaction` — the MinIO uploads stay outside
   * it). Answers the re-read row (with `gpsDevice`) and what the link did, for
   * the rollback and the audit row.
   */
  private async _persistVehicleWithDevice(
    user: AuthUser,
    dto: VehicleCreateValues,
    gpsPlan: GpsLinkPlan,
    dispatchTeamId: string | null,
    pendingFields: string[],
  ): Promise<{ row: VehicleRow; gps: AppliedGpsLink }> {
    return this.gpsLink.transaction(async () => {
      const inserted = await this._persistVehicle(user, dto, dispatchTeamId, pendingFields);
      const gps = await this.gpsLink.apply(inserted, gpsPlan, user.sub);
      this._auditGpsLink(gps);
      const row = gps.changed ? ((await this.vehicles.findById(inserted.id)) ?? inserted) : inserted;
      return { row, gps };
    });
  }

  /** Stashes what the device link did on the vehicle's audit row (`metadata.gpsDevice`). */
  private _auditGpsLink(applied: AppliedGpsLink): void {
    const metadata = this.gpsLink.auditMetadataOf(applied);
    if (metadata) AuditContext.setMetadata(metadata);
  }

  /**
   * `dispatchTeamId` — decided by `_teamOnCreate` (T2), not read from `dto`.
   * `pendingFields` — the marks of a data-fill mode create (`[]` = strict).
   */
  private async _persistVehicle(
    user: AuthUser,
    dto: VehicleCreateValues,
    dispatchTeamId: string | null,
    pendingFields: string[],
  ): Promise<VehicleRow> {
    // Normalise fuel-card fields: cleared to null unless fuelCard=true (rule 4).
    const fuelCard = dto.fuelCard ?? false;
    try {
      return await this.vehicles.create({
        carrierId: dto.carrierId,
        plateNumber: dto.plateNumber,
        active: dto.active,
        plannerId: dto.plannerId ?? null,
        dispatchTeamId,
        notes: dto.notes ?? null,
        certificateL: dto.certificateL,
        euro: dto.euro,
        fuelCard,
        fuelCardNumber: fuelCard ? (dto.fuelCardNumber ?? null) : null,
        fuelCardExpiry:
          fuelCard && dto.fuelCardExpiry ? new Date(dto.fuelCardExpiry) : null,
        fuelCardPin: fuelCard ? (dto.fuelCardPin ?? null) : null,
        type: dto.type,
        gb: dto.gb ?? null,
        it: dto.it ?? null,
        fr: dto.fr ?? null,
        agreement: dto.agreement ?? null,
        // Guarantee Watchdog — a vehicle created WITH the guarantee is watched
        // from its creation, exactly like one toggled on later by PATCH: the
        // same business-today (Warsaw date, UTC-midnight) the toggle stamps
        // (docs/31, 2026-11-04). Flag off / absent ⇒ null.
        agreementSince: dto.agreement === true ? startOfBusinessTodayUtc() : null,
        rateDe: dto.rateDe,
        rateUe: dto.rateUe,
        rateExport: dto.rateExport,
        rateImport: dto.rateImport,
        ratesPlusTolls: dto.ratesPlusTolls,
        wasteAllowed: dto.wasteAllowed,
        wasteCountries: dto.wasteCountries ?? [],
        adr: dto.adr,
        adrClasses: dto.adrClasses ?? [],
        sideNumber: dto.sideNumber ?? null,
        createdById: user.sub,
        pendingFields,
      });
    } catch (err) {
      throw uniqueViolationToConflict(
        err,
        'Pojazd o tym numerze rejestracyjnym już istnieje u tego przewoźnika',
      );
    }
  }

  private _buildUpdatePatch(
    existing: VehicleRow,
    dto: UpdateVehicleDto,
  ): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    // `plannerId` is intentionally absent — docs/29 R1 (transfer requests only).
    // `dispatchTeamId` too — T2: decided by `_teamOnUpdate` (it follows the
    // planista), written by `update` next to this patch.
    const passthrough: (keyof UpdateVehicleDto)[] = [
      'plateNumber',
      'active',
      'notes',
      'certificateL',
      'euro',
      'fuelCard',
      'type',
      'gb',
      'it',
      'fr',
      'agreement',
      'rateDe',
      'rateUe',
      'rateExport',
      'rateImport',
      'ratesPlusTolls',
      'wasteAllowed',
      'wasteCountries',
      'adr',
      'adrClasses',
      // `gpsDeviceNumber` is NOT passthrough: the device link belongs to
      // `VehicleGpsLinkService`.
      'sideNumber',
    ];
    for (const k of passthrough) {
      if (dto[k] !== undefined) patch[k] = dto[k];
    }
    // Fuel-card fields: cleared to null whenever the EFFECTIVE fuelCard is
    // false (rule 4); otherwise apply the provided values (expiry → Date).
    const effectiveFuelCard =
      dto.fuelCard !== undefined ? dto.fuelCard : existing.fuelCard;
    if (!effectiveFuelCard) {
      patch.fuelCardNumber = null;
      patch.fuelCardExpiry = null;
      patch.fuelCardPin = null;
    } else {
      if (dto.fuelCardNumber !== undefined) {
        patch.fuelCardNumber = dto.fuelCardNumber;
      }
      if (dto.fuelCardPin !== undefined) patch.fuelCardPin = dto.fuelCardPin;
      if (dto.fuelCardExpiry !== undefined) {
        patch.fuelCardExpiry = dto.fuelCardExpiry
          ? new Date(dto.fuelCardExpiry)
          : null;
      }
    }
    if (dto.active !== undefined && !dto.active) {
      patch.deactivatedAt = new Date();
    } else if (dto.active === true) {
      patch.deactivatedAt = null;
    }
    return patch;
  }

  /**
   * Who stores the files of this request and with which status (docs/30 §3
   * row 3): staff → `approved`, a przewoznik → `pending`. `actor` is optional
   * only for positional unit-test calls (→ approved, no uploader).
   */
  private _provenanceOf(actor: AuthUser | undefined): UploadProvenance {
    return {
      status: documentStatusForUploader(actor?.role ?? 'admin'),
      uploadedById: actor?.sub ?? null,
    };
  }

  /**
   * Stores each uploaded file (`_putAndInsert`). If anything fails, every row /
   * object stored in this call is removed; when `opts.rollbackVehicle` is set
   * (the CREATE path) the vehicle row is removed too — so a failed create
   * never leaves a half-built vehicle. `opts.beforeVehicleRollback` runs just
   * before that hard delete (the GPS device link must go first — RESTRICT FK).
   */
  private async _attachUploadsWithRollback(
    vehicle: VehicleRow,
    uploads: CategorizedUpload[],
    meta: UploadProvenance,
    opts: { rollbackVehicle?: boolean; beforeVehicleRollback?: () => Promise<void> } = {},
  ): Promise<VehicleRow> {
    if (uploads.length === 0) return vehicle;

    const inserted: VehicleAttachmentRow[] = [];
    try {
      for (const up of uploads) {
        inserted.push(await this._putAndInsert(vehicle.id, up.category, up.file, meta));
      }
    } catch (err) {
      await this._rollbackUploads(inserted);
      if (opts.rollbackVehicle) {
        if (opts.beforeVehicleRollback) await opts.beforeVehicleRollback();
        try {
          await this.vehicles.hardDelete(vehicle.id);
        } catch (e) {
          this.logger.error({
            msg: 'rollback: failed to remove vehicle row',
            vehicleId: vehicle.id,
            err: errorForLog(e),
          });
        }
      }
      throw err;
    }

    const fresh = await this.vehicles.findById(vehicle.id);
    return fresh ?? vehicle;
  }

  /**
   * Put one file to MinIO → insert its `VehicleAttachment` row (no expiry —
   * `DOCUMENT_EXPIRY_RULE.vehicle` = `none`). A failed insert removes the
   * just-uploaded object (no orphan blob) and rethrows.
   */
  private async _putAndInsert(
    vehicleId: string,
    category: VehicleAttachmentCategory,
    file: UploadedFile,
    meta: UploadProvenance,
  ): Promise<VehicleAttachmentRow> {
    const key = this._buildStorageKey(vehicleId, category, file.mimetype);
    await this.storage.put(key, file.buffer, file.mimetype);
    try {
      return await this.attachments.create({
        vehicleId,
        category,
        storageKey: key,
        fileName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
        uploadedById: meta.uploadedById,
        status: meta.status,
      });
    } catch (err) {
      await this._discardOrphanObject(key);
      throw err;
    }
  }

  /** Best-effort cleanup of the rows (and their objects) of a failed batch. */
  private async _rollbackUploads(rows: VehicleAttachmentRow[]): Promise<void> {
    for (const row of rows) {
      try {
        await this.attachments.hardDelete(row.id);
      } catch (e) {
        this.logger.error({
          msg: 'rollback: failed to remove vehicle attachment row',
          attachmentId: row.id,
          err: errorForLog(e),
        });
      }
      await this._discardOrphanObject(row.storageKey);
    }
  }

  /**
   * Best-effort removal of the object of a FAILED upload (its row was never
   * written or was rolled back) — logs but never throws (idempotent). Never
   * called for a user delete: those keep the object (decision 2026-11-04).
   */
  private async _discardOrphanObject(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (e) {
      this.logger.error({
        msg: 'rollback: failed to remove vehicle attachment storage object',
        key,
        err: errorForLog(e),
      });
    }
  }

  private _buildStorageKey(
    vehicleId: string,
    category: VehicleAttachmentCategory,
    mimetype: string,
  ): string {
    const ext = isAllowedMimeType(mimetype) ? extensionForMime(mimetype) : 'bin';
    return `vehicles/${vehicleId}/${category}/${randomUUID()}.${ext}`;
  }

  /**
   * Resolves the `removeAttachmentIds` list to live attachment rows. Each id
   * must point at a non-deleted attachment of THIS vehicle — otherwise 404.
   */
  private async _resolveRemovals(
    vehicleId: string,
    ids: string[],
  ): Promise<VehicleAttachmentRow[]> {
    const rows: VehicleAttachmentRow[] = [];
    for (const id of ids) {
      const row = await this.attachments.findById(id);
      if (!row || row.vehicleId !== vehicleId) {
        throw new NotFoundException(
          `Załącznik ${id} nie należy do tego pojazdu`,
        );
      }
      rows.push(row);
    }
    return rows;
  }

  private async _loadAttachmentOf(
    vehicleId: string,
    attachmentId: string,
  ): Promise<VehicleAttachmentRow> {
    const vehicle = await this.vehicles.findById(vehicleId);
    if (!vehicle) throw new NotFoundException('Pojazd nie znaleziony');
    const att = await this.attachments.findById(attachmentId);
    if (!att || att.vehicleId !== vehicleId) {
      throw new NotFoundException('Załącznik nie znaleziony');
    }
    return att;
  }

  // ── Internals: required-attachment + cross-field rules ───

  /**
   * Create-time rules. Throws a SINGLE 422 collecting every violation:
   *   - attachments: `gps` (when the vehicle gets a GPS device — `deviceAfter`).
   *   - cross-field (rules 4-7): fuel-card completeness, waste countries, adr
   *     classes, min-2-of-{gb,it,fr}.
   * Uploads of this request count as present: these routes are `fleet.write`
   * (staff), so the new files are stored `approved`.
   *
   * Data-fill mode (`fillMode`, docs/37 §4.4–4.5): the umowa GPS and
   * «min. 2 z 3» are not checked — they became the marks `gpsAgreementScan` /
   * `countries` (`fillModeCreate`); the other rules are unchanged.
   */
  private _assertVehicleRulesOnCreate(
    dto: VehicleCreateValues,
    uploads: CategorizedUpload[],
    deviceAfter: boolean,
    fillMode: boolean,
  ): void {
    const present = this._categoriesPresent(uploads);
    const required = this._requiredCategories(deviceAfter && !fillMode);
    const violations = [
      ...this._attachmentViolations(required, present),
      ...this._crossFieldViolations(
        {
          fuelCard: dto.fuelCard ?? false,
          fuelCardNumber: dto.fuelCardNumber ?? null,
          fuelCardExpiry: dto.fuelCardExpiry ?? null,
          fuelCardPin: dto.fuelCardPin ?? null,
          wasteAllowed: dto.wasteAllowed ?? false,
          wasteCountries: dto.wasteCountries ?? [],
          adr: dto.adr ?? false,
          adrClasses: dto.adrClasses ?? [],
          agreement: dto.agreement ?? false,
          gb: dto.gb ?? null,
          it: dto.it ?? null,
          fr: dto.fr ?? null,
        },
        { countries: !fillMode },
      ),
    ];
    if (violations.length > 0) {
      throw new UnprocessableEntityException({ violations });
    }
  }

  /**
   * Update-time rules over the post-update effective state. The attachment set
   * is (existing APPROVED live − removed + newly uploaded); pending / rejected
   * files count nowhere (docs/30 §3 row 3). Whether `gps` is required at all —
   * `_gpsScanRequiredOnUpdate`.
   *
   * «Min. 2 z 3: GB / IT / FR» is skipped while the vehicle carries the
   * `countries` mark (docs/37 §4.7 — a vehicle created in the data-fill mode
   * with fewer than 2 must stay saveable; the mark goes once 2 are on). The
   * umowa GPS rule needs no such tolerance: it fires only when the device
   * changes, and then the scan is required as always (docs/14 §19.12.4).
   */
  private _assertVehicleRulesOnUpdate(
    existing: VehicleRow,
    dto: UpdateVehicleDto,
    uploads: CategorizedUpload[],
    removedIds: Set<string>,
    gpsPlan: GpsLinkPlan,
  ): void {
    const eff = this._effectiveState(existing, dto);
    const required = this._requiredCategories(
      this._gpsScanRequiredOnUpdate(existing, removedIds, gpsPlan),
    );

    const survivingExisting = existing.attachments.filter(
      (a) => a.status === 'approved' && !removedIds.has(a.id),
    );
    const present = new Set<VehicleAttachmentCategory>([
      ...survivingExisting.map((a) => a.category),
      ...this._categoriesPresent(uploads),
    ]);
    const violations = [
      ...this._attachmentViolations(required, present),
      ...this._crossFieldViolations(eff, {
        countries: !existing.pendingFields.includes('countries'),
      }),
    ];
    if (violations.length > 0) {
      throw new UnprocessableEntityException({ violations });
    }
  }

  /**
   * Does this PATCH need the umowa GPS scan (user decision 2026-11-18, docs/36
   * §3 p. 14)? Yes when
   *   - the save links a device other than `existing.gpsDevice`
   *     (`linksNewDevice` — re-sending the mounted number is no change), or
   *   - the device stays mounted and the PATCH removes an approved live umowa
   *     — the last one must not go (unchanged from before the decision; a
   *     replacement uploaded in the same request satisfies it).
   * A PATCH that leaves the device untouched otherwise does not: an imported
   * vehicle with a device but without the scan saves its other fields.
   */
  private _gpsScanRequiredOnUpdate(
    existing: VehicleRow,
    removedIds: Set<string>,
    gpsPlan: GpsLinkPlan,
  ): boolean {
    if (linksNewDevice(gpsPlan)) return true;
    return (
      gpsPlan.deviceAfter &&
      existing.attachments.some(
        (a) => a.category === 'gps' && a.status === 'approved' && removedIds.has(a.id),
      )
    );
  }

  /** Merges existing + patch into the effective post-write state (rules 4-7). */
  private _effectiveState(
    existing: VehicleRow,
    dto: UpdateVehicleDto,
  ): {
    fuelCard: boolean;
    fuelCardNumber: string | null;
    fuelCardExpiry: string | Date | null;
    fuelCardPin: string | null;
    wasteAllowed: boolean;
    wasteCountries: string[];
    adr: boolean;
    adrClasses: string[];
    agreement: boolean | null;
    gb: boolean | null;
    it: boolean | null;
    fr: boolean | null;
  } {
    const pick = <T>(next: T | undefined, prev: T): T =>
      next !== undefined ? next : prev;
    return {
      fuelCard: pick(dto.fuelCard, existing.fuelCard),
      fuelCardNumber: pick(dto.fuelCardNumber, existing.fuelCardNumber),
      fuelCardExpiry:
        dto.fuelCardExpiry !== undefined
          ? dto.fuelCardExpiry
          : existing.fuelCardExpiry,
      fuelCardPin: pick(dto.fuelCardPin, existing.fuelCardPin),
      wasteAllowed: pick(dto.wasteAllowed, existing.wasteAllowed),
      wasteCountries: pick(dto.wasteCountries, existing.wasteCountries),
      adr: pick(dto.adr, existing.adr),
      adrClasses: pick(dto.adrClasses, existing.adrClasses),
      // `agreement` is `Boolean?` — resolve the post-patch value (NULL/false
      // both count as "not true" for the hard fuel-card gate below).
      agreement: pick(dto.agreement, existing.agreement),
      gb: pick(dto.gb, existing.gb),
      it: pick(dto.it, existing.it),
      fr: pick(dto.fr, existing.fr),
    };
  }

  /** Set of attachment categories present among the uploaded files. */
  private _categoriesPresent(
    uploads: CategorizedUpload[],
  ): Set<VehicleAttachmentCategory> {
    return new Set(uploads.map((u) => u.category));
  }

  /**
   * Maps the CONDITIONAL flag to required attachment categories (rule 2):
   *   - the umowa GPS trigger fired ⇒ `gps` (create: the vehicle gets a
   *     device; PATCH: `_gpsScanRequiredOnUpdate`)
   * `agreement` is deliberately NOT required — the porozumienie scan is SOFT
   * (its absence only surfaces the derived `agreementScanMissing`/
   * `fuelCardBlocked` flags, never blocks a save). The kabotaż rule left with
   * the vehicle flags (2026-10-29, docs/30 §3 row 6).
   */
  private _requiredCategories(
    gpsScanRequired: boolean,
  ): Set<VehicleAttachmentCategory> {
    const required = new Set<VehicleAttachmentCategory>();
    if (gpsScanRequired) required.add('gps');
    return required;
  }

  private _attachmentViolations(
    required: Set<VehicleAttachmentCategory>,
    present: Set<VehicleAttachmentCategory>,
  ): string[] {
    const violations: string[] = [];
    for (const cat of required) {
      if (!present.has(cat)) violations.push(REQUIRED_ATTACHMENT_MESSAGES[cat]);
    }
    return violations;
  }

  /**
   * Cross-field rules 4-7 over the effective vehicle state. `check.countries`
   * = false skips rule 7 (a data-fill mode create; a vehicle with the
   * `countries` mark — docs/37 §4.4, §4.7).
   */
  private _crossFieldViolations(
    eff: {
      fuelCard: boolean;
      fuelCardNumber: string | null;
      fuelCardExpiry: string | Date | null;
      fuelCardPin: string | null;
      wasteAllowed: boolean;
      wasteCountries: string[];
      adr: boolean;
      adrClasses: string[];
      agreement: boolean | null;
      gb: boolean | null;
      it: boolean | null;
      fr: boolean | null;
    },
    check: { countries: boolean },
  ): string[] {
    const v: string[] = [];
    // Rule 4 — fuel-card completeness.
    if (eff.fuelCard) {
      if (!/^\d{16}$/.test(eff.fuelCardNumber ?? '')) {
        v.push(CROSS_FIELD_MESSAGES.fuelCardNumber);
      }
      if (!eff.fuelCardExpiry) v.push(CROSS_FIELD_MESSAGES.fuelCardExpiry);
      if (!/^\d{4,6}$/.test(eff.fuelCardPin ?? '')) {
        v.push(CROSS_FIELD_MESSAGES.fuelCardPin);
      }
    }
    // Rule 5 — waste countries.
    if (eff.wasteAllowed && eff.wasteCountries.length < 1) {
      v.push(CROSS_FIELD_MESSAGES.wasteCountries);
    }
    // Rule 6 — adr classes.
    if (eff.adr && eff.adrClasses.length < 1) {
      v.push(CROSS_FIELD_MESSAGES.adrClasses);
    }
    // Rule 6b — HARD: a fuel card requires the porozumienie FLAG (`agreement`,
    // `Boolean?` — NULL/false both count as not-true). Effective-state check
    // (post-patch), so it fires symmetrically: setting fuelCard=true on an
    // agreement≠true vehicle AND setting agreement=false on a fuelCard=true
    // vehicle both 422 here even when the OTHER field is absent from the PATCH
    // payload. This is the HARD gate on the FLAG only — UNRELATED to the soft,
    // derived `fuelCardBlocked` badge (missing porozumienie SCAN), which never
    // blocks a save.
    if (eff.fuelCard && eff.agreement !== true) {
      v.push(CROSS_FIELD_MESSAGES.fuelCardAgreement);
    }
    // Rule 7 — min 2 of {gb, it, fr} (unless it is a `countries` mark).
    const trues = [eff.gb, eff.it, eff.fr].filter((x) => x === true).length;
    if (check.countries && trues < 2) v.push(CROSS_FIELD_MESSAGES.ukItFr);
    return v;
  }

  // ── Internals: scoping / role checks ─────────────────────

  private async _scopeFilters(
    user: AuthUser,
    filters: VehicleFilters,
  ): Promise<VehicleFilters & Pick<VehicleListFilters, 'carrierIds' | 'dispatchTeamIds'>> {
    // scope: which vehicles a list returns — admin all, opiekun via
    // Carrier.opiekunId, planista Vehicle.plannerId, dyspozytor
    // Vehicle.dispatchTeamId ∈ his teams, przewoznik Carrier.userId; else 403
    // (docs/25 §0).
    if (user.role === 'admin') {
      return filters;
    }
    if (user.role === 'opiekun') {
      // Restrict to vehicles of carriers this opiekun owns. Phase 5.1:
      // opiekun no longer needs to pass `carrierId` — without one we narrow
      // to the union of their owned carriers; with one, we verify it's in
      // the union (else 403) and keep the more specific filter. Single
      // carriers query + the main vehicles query — performance budget OK.
      // Every owned carrier — not a capped list page (docs/39 stage 0).
      const ownedIds = await this.carriers.listIdsForOpiekun(user.sub);
      if (filters.carrierId) {
        if (!ownedIds.includes(filters.carrierId)) {
          throw new ForbiddenException(
            'Nie masz uprawnień do tego przewoźnika',
          );
        }
        // `carrierId` already narrows the query — no need to forward the
        // union set. Repo `where.carrierId = ?` uses the FK index directly.
        return filters;
      }
      // Narrow by `carrierIds: [...]` so the SQL is `WHERE carrierId IN (...)`
      // — single query, FK-indexed. Empty union → repo short-circuits to ∅.
      return { ...filters, carrierIds: ownedIds };
    }
    if (user.role === 'planista') {
      return { ...filters, plannerId: user.sub };
    }
    if (user.role === 'dyspozytor') {
      // Phase 11 / T3 — dyspozytor sees vehicles of ALL his dispatch teams. No
      // team → an EMPTY set (`[]` → 0 rows), never "all". A client
      // `dispatchTeamId` only narrows inside the scope: one of his teams → that
      // team, any other → nothing.
      const { dispatchTeamId, ...rest } = filters;
      const teamIds = dispatcherTeamIds(user);
      return {
        ...rest,
        dispatchTeamIds: dispatchTeamId
          ? teamIds.filter((id) => id === dispatchTeamId)
          : teamIds,
      };
    }
    if (user.role === 'przewoznik') {
      // THIS user's carrier, resolved from the JWT `sub` (Carrier.userId).
      const carrierId = await this.carriers.findIdByUserId(user.sub);
      if (!carrierId) {
        throw new ForbiddenException('Brak profilu przewoźnika');
      }
      if (filters.carrierId && filters.carrierId !== carrierId) {
        throw new ForbiddenException('Nie masz uprawnień do tego przewoźnika');
      }
      return { ...filters, carrierId };
    }
    throw new ForbiddenException('Brak uprawnień');
  }

  /**
   * Read-ownership gate for a SINGLE vehicle (getById). The route's ownership
   * guards already scope opiekun (OpiekunOwnershipGuard) and przewoznik
   * (CarrierOwnershipGuard); this closes the gap for planista/dyspozytor, which
   * NO guard covers — without it any planista/dyspozytor could read any vehicle
   * by UUID (IDOR). Kept exhaustive (all reader roles) as defence-in-depth so
   * the check still holds if a guard is ever dropped from the route.
   */
  private _assertVehicleReadable(user: AuthUser, row: VehicleRow): void {
    // scope: one vehicle — planista Vehicle.plannerId, dyspozytor
    // Vehicle.dispatchTeamId; opiekun / przewoznik are row-checked by the
    // route's ownership guards; any other role 403 (docs/25 §0).
    switch (user.role) {
      case 'admin':
        return;
      // opiekun / przewoznik ownership is enforced by the route guards
      // (OpiekunOwnershipGuard / CarrierOwnershipGuard) BEFORE the service runs.
      case 'opiekun':
      case 'przewoznik':
        return;
      case 'planista':
        if (row.plannerId !== user.sub) {
          throw new ForbiddenException('Brak uprawnień do tego pojazdu');
        }
        return;
      case 'dyspozytor':
        // Phase 11 / T3 — only vehicles on one of the dyspozytor's teams. No
        // team (his or the vehicle's) → 403.
        if (!isInDispatcherScope(user, row.dispatchTeamId)) {
          throw new ForbiddenException('Brak uprawnień do tego pojazdu');
        }
        return;
      default:
        throw new ForbiddenException('Brak uprawnień do tego pojazdu');
    }
  }

  /**
   * Capability scrub of sensitive vehicle fields on the read wire — two
   * independent flags (docs/25 §3 B3):
   *  - fuel-card NUMBER + PIN → `vehicles.fuel_card.read` (admin / opiekun /
   *    przewoznik — the operator who actually fuels the truck). Everyone else
   *    gets `null`.
   *  - the four km rates + «+ opłaty drogowe» → `vehicles.rates.read`: of the roles that reach this
   *    code (`vehicles.read`) only `dyspozytor` lacks it (mirrors the
   *    delegation-modal server scrub, docs/14 §6.4.2). eksport / weryfikator
   *    hold it for that modal but never get here.
   * The DTO fields are all nullable, so nulling them is type-safe.
   *
   * Plus (stage A, user decision 3, 2026-11-13) — a CARRIER viewing his
   * vehicle «czeka na przypisanie» gets `awaitingAssignment` only: planista
   * and team are blanked, so the payload does not tell him which of the two
   * is missing. Staff get them as they are.
   *
   * And (docs/36 decision 11) a carrier gets no «Do uzupełnienia» marks —
   * `pendingFields: []`; a viewer without `vehicles.rates.read` gets the marks
   * without the rate keys (decision 15 — a missing rate is pricing too). Both
   * via `hideVehiclePendingFrom`.
   */
  private _scrubForViewer(dto: VehicleDto, user: AuthUser): VehicleDto {
    const canSeeFuelCard = can(user, 'vehicles.fuel_card.read');
    const canSeeRates = can(user, 'vehicles.rates.read');
    // scope: the audience of the assignment reason — the carrier (role) is the
    // one viewer it is hidden from; not a capability (docs/25 §0).
    const hideAssignment = user.role === 'przewoznik' && dto.awaitingAssignment;
    const visible = hideVehiclePendingFrom(dto, user);
    if (canSeeFuelCard && canSeeRates && !hideAssignment) return visible;
    return {
      ...visible,
      ...(hideAssignment
        ? { plannerId: null, planner: null, dispatchTeamId: null, dispatchTeam: null }
        : {}),
      ...(canSeeFuelCard
        ? {}
        : { fuelCardNumber: null, fuelCardPin: null }),
      ...(canSeeRates
        ? {}
        : {
            rateDe: null,
            rateUe: null,
            rateExport: null,
            rateImport: null,
            // «+ opłaty drogowe» is part of the pricing — hidden with the rates.
            ratesPlusTolls: null,
          }),
    };
  }

  private async _assertCarrierAccessibleForWrite(
    user: AuthUser,
    carrierId: string,
  ): Promise<void> {
    // scope: writes only under a carrier the caller manages — admin any,
    // opiekun Carrier.opiekunId, przewoznik Carrier.userId; else 403 (docs/25 §0).
    if (user.role === 'admin') return;
    const carrier = await this.carriers.findById(carrierId);
    if (!carrier) throw new NotFoundException('Przewoźnik nie znaleziony');
    if (user.role === 'opiekun') {
      if (carrier.opiekunId !== user.sub) {
        throw new ForbiddenException(
          'Nie masz uprawnień do tego przewoźnika',
        );
      }
      return;
    }
    if (user.role === 'przewoznik') {
      if (carrier.userId !== user.sub) {
        throw new ForbiddenException(
          'Nie masz uprawnień do tego przewoźnika',
        );
      }
      return;
    }
    throw new ForbiddenException('Brak uprawnień');
  }

  /** An existing, ACTIVE user of `requiredRole` (422 otherwise); answers who he is. */
  private async _assertRole(
    userId: string,
    requiredRole: 'planista',
  ): Promise<FirstPlanner> {
    const target = await this.users.findById(userId);
    if (!target) {
      throw new UnprocessableEntityException(
        `Wskazany użytkownik (${requiredRole}) nie istnieje`,
      );
    }
    if (target.role !== requiredRole) {
      throw new UnprocessableEntityException(
        `Wskazany użytkownik nie ma roli ${requiredRole}`,
      );
    }
    if (!target.active) {
      throw new UnprocessableEntityException(
        `Wskazany użytkownik (${requiredRole}) jest nieaktywny`,
      );
    }
    return { id: target.id, login: target.login, name: target.name };
  }

  // ── Internals: the first planista (stage A, 2026-11-13) ──

  /**
   * What `PATCH … { plannerId }` means for THIS vehicle (docs/29 R1 + user
   * decision 5, 2026-11-13):
   *  - key absent → nothing;
   *  - the vehicle HAS a planista → any value (a uuid, the same one, `null`)
   *    is 422 `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER` — later changes go
   *    through a transfer request, taking him off is stage B;
   *  - no planista, `null` → nothing (the form re-sends «Bez planisty»);
   *  - no planista, a uuid → the FIRST planista: an active `planista` (422
   *    otherwise, as on create). Written by `_assignFirstPlanner`.
   * The right is the edit's own (`fleet.write` + `@OpiekunOwns`).
   */
  private async _firstPlannerOf(
    existing: VehicleRow,
    requested: string | null | undefined,
  ): Promise<FirstPlanner | null> {
    if (requested === undefined) return null;
    if (existing.plannerId !== null) {
      throw new UnprocessableEntityException({
        message: VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER_MESSAGE,
        extensions: { code: VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER },
      });
    }
    if (requested === null) return null;
    return this._assertRole(requested, 'planista');
  }

  /**
   * Writes the first planista inside the PATCH transaction: the conditional
   * `UPDATE … WHERE "plannerId" IS NULL` (a concurrent first assignment or an
   * approved transfer that got there first makes it match nothing → 409
   * `VEHICLE_PLANNER_ALREADY_ASSIGNED`, the whole PATCH rolls back) plus the
   * `assign` row of the planista journal (`validFrom = now`, `actorId` = who
   * assigned, no request). A leftover open journal row would trip the
   * partial unique index — answered with the same 409.
   */
  private async _assignFirstPlanner(
    vehicleId: string,
    planner: FirstPlanner,
    actor: AuthUser | undefined,
  ): Promise<void> {
    let assigned: boolean;
    try {
      assigned = await this.vehicles.assignFirstPlanner(vehicleId, {
        plannerId: planner.id,
        actorId: actor?.sub ?? null,
        at: new Date(),
      });
    } catch (err) {
      if (!isPrismaUniqueViolation(err)) throw err;
      assigned = false;
    }
    if (!assigned) {
      throw new ConflictException({
        message: VEHICLE_PLANNER_ALREADY_ASSIGNED_MESSAGE,
        extensions: { code: VEHICLE_PLANNER_ALREADY_ASSIGNED },
      });
    }
  }

  /**
   * The audit row of a first assignment (`updateVehicle`): who was set and
   * whether the team moved with him. `before` / `after` already carry the
   * ids; the metadata names it for the reader.
   */
  private _auditFirstPlanner(
    existing: VehicleRow,
    after: VehicleRow,
    planner: FirstPlanner,
  ): void {
    const teamRef = (t: VehicleRow['dispatchTeam']) => (t ? { id: t.id, name: t.name } : null);
    const teamMoved = existing.dispatchTeamId !== after.dispatchTeamId;
    AuditContext.setMetadata({
      plannerAssignment: {
        source: 'assign',
        plannerId: planner.id,
        plannerLogin: planner.login,
        plannerName: planner.name,
      },
      ...(teamMoved
        ? { dispatchTeamChange: { from: teamRef(existing.dispatchTeam), to: teamRef(after.dispatchTeam) } }
        : {}),
    });
  }

  // ── Internals: the vehicle's team follows its planista (T2) ──

  /**
   * The team a new vehicle gets: its planista's ACTIVE team, whatever the body
   * says; only a planista without one leaves the body's (manual) choice, which
   * must be an existing active team (422).
   *
   * Stale tabs — may be tightened later: a form opened before T2 still sends
   * the manually picked team; it is ignored silently (logged + audit metadata
   * `ignoredDispatchTeamId`), not refused.
   */
  private async _teamOnCreate(
    dto: Pick<VehicleCreateValues, 'plannerId' | 'dispatchTeamId'>,
  ): Promise<string | null> {
    const plannerTeamId = await this._plannerTeamIdOf(dto.plannerId ?? null);
    const decision = resolveVehicleTeamOnCreate(plannerTeamId, dto.dispatchTeamId);
    if (decision.source === 'manual' && decision.teamId !== null) {
      await this._assertTeamActive(decision.teamId);
    }
    this._noteIgnoredTeam(null, decision.ignoredRequestedTeamId, decision.teamId);
    return decision.teamId;
  }

  /**
   * The `dispatchTeamId` to write on an edit (`undefined` = leave it): with a
   * planista's active team the body's value is ignored and a vehicle outside
   * that team is brought into it; without one (or without a planista) the
   * body's value works as before — validated when set, `null` clears it
   * («Bez zespołu», stage A).
   *
   * @param plannerId — the vehicle's planista AFTER the edit: the stored one,
   *   or the first planista this PATCH assigns (stage A).
   */
  private async _teamOnUpdate(
    existing: VehicleRow,
    dto: UpdateVehicleDto,
    plannerId: string | null,
  ): Promise<string | null | undefined> {
    const plannerTeamId = await this._plannerTeamIdOf(plannerId);
    const decision = resolveVehicleTeamOnUpdate(
      plannerTeamId,
      existing.dispatchTeamId,
      dto.dispatchTeamId,
    );
    if (decision.source === 'manual' && typeof decision.teamId === 'string') {
      await this._assertTeamActive(decision.teamId);
    }
    this._noteIgnoredTeam(existing.id, decision.ignoredRequestedTeamId, plannerTeamId);
    return decision.teamId;
  }

  /**
   * The planista's team when it is ACTIVE (`effectivePlannerTeam`), else
   * `null`. His own `active` / `deletedAt` are not looked at (same rule as the
   * data migration `20261113120000_vehicle_team_follows_planner`).
   */
  private async _plannerTeamIdOf(plannerId: string | null): Promise<string | null> {
    if (plannerId === null) return null;
    return effectivePlannerTeam(await this.teams.findPlannerTeam(plannerId))?.id ?? null;
  }

  /** Logs + stashes on the audit row a client team value that was ignored. */
  private _noteIgnoredTeam(
    vehicleId: string | null,
    ignored: string | null,
    applied: string | null,
  ): void {
    if (ignored === null) return;
    AuditContext.setMetadata({ ignoredDispatchTeamId: ignored });
    this.logger.log({
      msg: 'vehicle team from the request ignored — it follows the planista team',
      vehicleId,
      ignoredTeamId: ignored,
      appliedTeamId: applied,
    });
  }

  /**
   * Phase 11 — a vehicle may only be assigned to an EXISTING, ACTIVE dispatch
   * Team. A missing or inactive team is a 422 (matches the role-assert posture
   * for `plannerId`). The team's dispatcher membership is NOT validated here —
   * a team with zero dispatchers is a legal (if temporarily empty) assignment.
   * T2: only for the manual choice (a planista without an active team).
   */
  private async _assertTeamActive(teamId: string): Promise<void> {
    const team = await this.teams.findById(teamId);
    if (!team) {
      throw new UnprocessableEntityException(
        `Wskazany zespół (${teamId}) nie istnieje`,
      );
    }
    if (!team.active) {
      throw new UnprocessableEntityException(
        `Wskazany zespół (${teamId}) jest nieaktywny`,
      );
    }
  }

  // ── Lifecycle status resolution ──────────────────────────

  /**
   * Batched delegation-status → per-vehicle lifecycle info for a page of rows.
   * ONE query for the whole page (no N+1). When the delegation repo isn't wired
   * (unit-test fakes) every row degrades to the no-delegation classification.
   */
  private async _lifecycleBatch(
    rows: VehicleRow[],
  ): Promise<Map<string, VehicleLifecycleInfo>> {
    const today = startOfBusinessTodayUtc();
    const out = new Map<string, VehicleLifecycleInfo>();
    if (rows.length === 0) return out;
    const statuses = this.delegationStatus
      ? await this.delegationStatus.getByVehicleIds(rows.map((r) => r.id))
      : new Map<string, VehicleDelegationStatus>();
    for (const r of rows) {
      const ds = statuses.get(r.id) ?? EMPTY_DELEGATION_STATUS;
      out.set(r.id, computeVehicleLifecycle(r, ds, today));
    }
    return out;
  }

  /** Resolves the delegation state for a single vehicle (fallback: empty). */
  private async _delegationStatusOf(
    vehicleId: string,
  ): Promise<VehicleDelegationStatus> {
    if (!this.delegationStatus) return EMPTY_DELEGATION_STATUS;
    const map = await this.delegationStatus.getByVehicleIds([vehicleId]);
    return map.get(vehicleId) ?? EMPTY_DELEGATION_STATUS;
  }

  /** Computes lifecycle info for one row against a resolved delegation state. */
  private _lifecycleFor(
    row: VehicleRow,
    ds: VehicleDelegationStatus,
  ): VehicleLifecycleInfo {
    return computeVehicleLifecycle(row, ds, startOfBusinessTodayUtc());
  }

  // ── DTO mapping ──────────────────────────────────────────

  /**
   * Maps a vehicle row to its DTO. `lifecycle` carries the DERIVED
   * `lifecycleStatus`/`daysSinceReturn`; callers that have resolved the
   * delegation state pass it in. When omitted (before-image snapshots, tests
   * without the delegation repo) it falls back to the no-delegation
   * classification — `wylaczona` from `active`, else `bez_wyjazdu`.
   */
  toDto(row: VehicleRow, lifecycle?: VehicleLifecycleInfo): VehicleDto {
    const lc =
      lifecycle ?? this._lifecycleFor(row, EMPTY_DELEGATION_STATUS);
    return {
      id: row.id,
      carrierId: row.carrierId,
      plateNumber: row.plateNumber,
      active: row.active,
      notes: row.notes,
      certificateL: row.certificateL,
      euro: row.euro,
      fuelCard: row.fuelCard,
      fuelCardNumber: row.fuelCardNumber,
      fuelCardExpiry: row.fuelCardExpiry
        ? row.fuelCardExpiry.toISOString().slice(0, 10)
        : null,
      fuelCardPin: row.fuelCardPin,
      type: row.type,
      gb: row.gb,
      it: row.it,
      fr: row.fr,
      agreement: row.agreement,
      rateDe: row.rateDe,
      rateUe: row.rateUe,
      rateExport: row.rateExport,
      rateImport: row.rateImport,
      ratesPlusTolls: row.ratesPlusTolls,
      wasteAllowed: row.wasteAllowed,
      wasteCountries: row.wasteCountries as VehicleDto['wasteCountries'],
      adr: row.adr,
      adrClasses: row.adrClasses as VehicleDto['adrClasses'],
      gpsDevice: row.gpsDevice,
      sideNumber: row.sideNumber,
      lastDroveAt: row.lastDroveAt ? row.lastDroveAt.toISOString() : null,
      lifecycleStatus: lc.status,
      daysSinceReturn: lc.daysSinceReturn,
      plannerId: row.plannerId,
      planner: row.planner,
      dispatchTeamId: row.dispatchTeamId,
      dispatchTeam: row.dispatchTeam,
      carrier: row.carrier,
      opiekun: row.opiekun,
      attachments: row.attachments.map((a) => vehicleRowAttachmentToDto(a)),
      ...computeVehicleDerivedFlags(row),
      ...computeVehicleAssignmentFlag(row),
      // docs/36 §2 — the full marks (staff view); every route answering a
      // viewer goes through `_scrubForViewer` / `hideVehiclePendingFrom`
      // (carrier → `[]`, decision 11; no `vehicles.rates.read` → no rate
      // keys, decision 15).
      pendingFields: row.pendingFields,
      // docs/37 decision 7 — from the FULL marks, so it survives the stripping.
      departureBlocked: blocksDeparture(row.pendingFields),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/**
 * Polish 422 messages for each missing required-attachment category.
 *
 * `gps` is required when a create / PATCH sets or changes the GPS device, or a
 * PATCH removes the last approved umowa of a device that stays (decision
 * 2026-11-18). `agreement` never
 * appears as a required violation (SOFT), but the Record must be total over
 * the enum.
 */
const REQUIRED_ATTACHMENT_MESSAGES: Record<VehicleAttachmentCategory, string> =
  {
    gps: 'Wymagany skan umowy GPS (gps) gdy pojazd ma urządzenie GPS',
    agreement: 'Wymagany skan porozumienia (agreement)',
  };

/** Polish 422 messages for the cross-field rules (4-7). */
const CROSS_FIELD_MESSAGES = {
  fuelCardNumber:
    'fuelCardNumber (16 cyfr) wymagany gdy fuelCard=true',
  fuelCardExpiry: 'fuelCardExpiry wymagany gdy fuelCard=true',
  fuelCardPin: 'fuelCardPin (4–6 cyfr) wymagany gdy fuelCard=true',
  // HARD rule — kept in lockstep with `vehicleFuelCardAgreementRefine`'s Zod
  // message. Gate is on the porozumienie FLAG only, not the (soft) scan.
  fuelCardAgreement: 'Karta paliwowa wymaga zaznaczenia porozumienia',
  wasteCountries:
    'wasteCountries wymaga min. 1 kraju gdy wasteAllowed=true',
  adrClasses: 'adrClasses wymaga min. 1 klasy gdy adr=true',
  ukItFr: 'Wymagane min. 2 z 3 dostępów: gb / it / fr',
} as const;

/** Maps a standalone attachment repo row to the public DTO (no storageKey). */
function attachmentRowToDto(row: VehicleAttachmentRow): VehicleAttachmentDto {
  return {
    id: row.id,
    vehicleId: row.vehicleId,
    category: row.category,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row),
  };
}

/**
 * Error fields for a structured log line. Nest's `Logger` takes ONE object
 * (`{ msg, ... }`); the pino-style `(obj, 'msg')` signature does not fit it
 * (2026-08-14 logging audit, item 21).
 */
function errorForLog(e: unknown): { name: string; message: string; stack?: string } {
  return e instanceof Error
    ? { name: e.name, message: e.message, stack: e.stack }
    : { name: 'NonError', message: String(e) };
}

/** Maps an included vehicle-row attachment to the public DTO (no storageKey). */
function vehicleRowAttachmentToDto(
  row: VehicleRowAttachment,
): VehicleAttachmentDto {
  return {
    id: row.id,
    vehicleId: row.vehicleId,
    category: row.category,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row),
  };
}

/** A planista validated for a vehicle (create, or the first assignment — stage A). */
interface FirstPlanner {
  id: string;
  login: string;
  name: string | null;
}

/** Status + uploader of the files stored in one request (docs/30 §3 row 3). */
export interface UploadProvenance {
  status: DocumentStatus;
  uploadedById: string | null;
}
