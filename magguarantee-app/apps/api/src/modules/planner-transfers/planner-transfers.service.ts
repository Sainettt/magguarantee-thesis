import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  PLANNER_RESIGNATION_FORBIDDEN,
  PLANNER_TRANSFER_ALREADY_PENDING,
  PLANNER_TRANSFER_CANCEL_NOT_AUTHOR,
  PLANNER_TRANSFER_DECIDED_STATUSES,
  PLANNER_TRANSFER_DECIDER_IS_REQUESTER,
  PLANNER_TRANSFER_DECIDER_IS_TARGET,
  PLANNER_TRANSFER_NOT_DECIDER,
  PLANNER_TRANSFER_NOT_PENDING,
  PLANNER_TRANSFER_NO_CURRENT_PLANNER,
  PLANNER_TRANSFER_PLANNER_CHANGED,
  PLANNER_TRANSFER_REQUEST_FORBIDDEN,
  PLANNER_TRANSFER_TARGET_INVALID,
  PLANNER_TRANSFER_VEHICLE_INACTIVE,
  VEHICLE_HAS_ACTIVE_DELEGATION,
  VEHICLE_PLANNER_CHANGED,
  VEHICLE_PLANNER_UNASSIGN_FORBIDDEN,
  type ApprovePlannerTransferDto,
  type CreatePlannerResignationDto,
  type CreatePlannerTransferDto,
  type PlannerTransferDto,
  type PlannerTransferListDto,
  type PlannerTransferListQuery,
  type PlannerTransferStatus,
  type RejectPlannerTransferDto,
  type UnassignVehiclePlannerDto,
  type VehiclePlannerHistoryDto,
  type VehiclePlannerResignDto,
  type VehiclePlannerUnassignDto,
} from '@magguarantee/shared';

import { effectivePlannerTeam } from '@magguarantee/shared';

import { AuditContext } from '../../common/audit';
import { isPrismaUniqueViolation } from '../../common/errors/prisma-error';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { DelegationsRepository } from '../delegations/delegations.repository';
import { TeamsRepository } from '../teams/teams.repository';
import { UsersRepository } from '../users/users.repository';
import { VehicleDelegationStatusRepository } from '../vehicles/vehicle-delegation-status.repository';
import {
  VehiclePlannerAssignmentsRepository,
  momentKey,
} from '../vehicles/vehicle-planner-assignments.repository';
import {
  VehiclePlannerTransfersRepository,
  type PlannerTransferListFilters,
  type PlannerTransferRow,
} from '../vehicles/vehicle-planner-transfers.repository';
import { VehiclesRepository, type VehicleRow } from '../vehicles/vehicles.repository';
import {
  needsActiveTripCheck,
  needsCancelCause,
  toPlannerAssignmentDtos,
  toPlannerTransferDto,
  type PlannerTransferDtoContext,
} from './planner-transfer.mapper';
import {
  TRANSFERABLE_DELEGATION_STATUSES,
  decisionRefusal,
  isCurrentPlanner,
  isPlannerAuthority,
  resignBlocker,
  resignationEndReason,
} from './planner-transfer.rules';

/** A vehicle that has a planista — the only kind that can be handed over. */
type VehicleWithPlanner = VehicleRow & { plannerId: string };

/**
 * What a removal of the planista writes (stage B; 2026-11-17 also the approval
 * of his resignation): who is removed (compare-and-set), why (`endReason`),
 * and — for a resignation — the request it carries out (`endTransferId`).
 */
interface PlannerRemoval {
  plannerId: string;
  reason: string;
  endTransferId?: string;
}

/** «Has the vehicle an unfinished trip?» — read at most once per response. */
type BusyProbe = () => Promise<boolean>;

/**
 * The leader link of a vehicle's planista — what `isPlannerAuthority` reads.
 * `null` when it was not needed (the viewer is not a planista-lider) or the
 * planista could not be read.
 */
type PlannerLink = { liderId: string | null } | null;

/** `{ id, name }` of a team, as the approval's audit metadata names it. */
interface TeamRef {
  id: string;
  name: string;
}

/** The team move an approval made (T2) — `audit_log.metadata.dispatchTeamChange`. */
interface DispatchTeamChange {
  from: TeamRef | null;
  to: TeamRef;
}

/**
 * Vehicle planner transfer — request → approval (docs/29 §3).
 *
 * After creation a vehicle changes its planista ONLY here (R1). An admin (any
 * vehicle), the opiekun of the vehicle's carrier or its current planista files
 * a request (R2, U1 since 2026-10-23); an admin or the CURRENT lider of the
 * current planista decides (R3), never the author nor the target (R4) — so an
 * admin's own request goes to another admin or to that lider. Approval takes
 * effect at once (U5) and re-validates everything under a row lock (U6). No
 * e-mail, no Chat (R9).
 *
 * Every mutation runs inside the ambient `@Audit` transaction (the controller
 * does not opt out), so the vehicle lock, the writes and the audit row commit
 * together. Authorization of the decision is resource-level (`decisionRefusal`)
 * — the controller's `@RequirePermission('vehicles.planner_transfer.decide')`
 * (admin, a planista only as lider) only lets the roles reach it.
 *
 * Teams T2 (2026-11-13): the approval also moves the vehicle into the new
 * planista's ACTIVE team, by the same transaction; a new planista without one
 * leaves the vehicle in its team (user decision 3).
 *
 * Stage B (2026-11-13, docs/29 §12): the same deciders may REMOVE the planista
 * from a vehicle (`unassign`) — never while it has an unfinished trip; the
 * vehicle keeps its team and waits for a new planista (stage A `assign`).
 *
 * «Zrezygnuj z ciągnika» (2026-11-17, docs/29 §13): the vehicle's current
 * planista ASKS to be taken off (`requestResignation` — a request of kind
 * `resignation`, no target). Rejected / cancelled like a transfer; approved by
 * the same deciders, the approval IS the stage-B removal (`_removePlanner`),
 * refused while the vehicle has an unfinished trip.
 */
@Injectable()
export class PlannerTransfersService {
  private readonly logger = new Logger(PlannerTransfersService.name);

  constructor(
    private readonly transfers: VehiclePlannerTransfersRepository,
    private readonly assignments: VehiclePlannerAssignmentsRepository,
    private readonly vehicles: VehiclesRepository,
    private readonly users: UsersRepository,
    private readonly delegations: DelegationsRepository,
    // T2 — the new planista's team (`team_members`).
    private readonly teams: TeamsRepository,
    // Stage B — "has an unfinished trip" (the canonical active-status set).
    private readonly delegationStatus: VehicleDelegationStatusRepository,
  ) {}

  // ── File a request ──────────────────────────────────────

  /**
   * `POST /vehicles/:id/planner-transfers`. Order of refusals: 404 vehicle →
   * 403 who may file → 422 vehicle off / without planista → 422 target → 409
   * already pending. The partial unique index backs the 409 under a race.
   */
  async request(
    user: AuthUser,
    vehicleId: string,
    dto: CreatePlannerTransferDto,
  ): Promise<PlannerTransferDto> {
    const vehicle = await this._requireVehicle(vehicleId);
    this._assertMayRequest(user, vehicle);
    const transferable = this._assertTransferable(vehicle);
    await this._assertTarget(dto.toPlannerId, transferable.plannerId);
    const pending = await this.transfers.findPendingByVehicle(vehicleId);
    if (pending) throw this._alreadyPending();
    const row = await this._insertRequest(() =>
      this.transfers.create({
        vehicleId,
        fromPlannerId: transferable.plannerId,
        toPlannerId: dto.toPlannerId,
        requestedById: user.sub,
        reason: dto.reason,
      }),
    );
    AuditContext.setMetadata({
      kind: row.kind,
      vehicleId,
      fromPlannerId: row.fromPlannerId,
      toPlannerId: row.toPlannerId,
      requestedByRole: user.role,
    });
    return this._dto(row, user);
  }

  /**
   * `POST /vehicles/:id/planner-resignation` (2026-11-17, docs/29 §13) — the
   * vehicle's CURRENT planista asks to be taken off it. Order of refusals: 404
   * vehicle → 403 not its current planista (`PLANNER_RESIGNATION_FORBIDDEN`) →
   * (vehicle row lock, re-read) → 403 again → 422 vehicle off → 409 a request
   * of either kind pending. The lock makes a concurrent removal / transfer
   * approval of the same vehicle finish first, so a stale filing is refused
   * here instead of landing in the lider's inbox. The partial unique index
   * still backs the 409.
   */
  async requestResignation(
    user: AuthUser,
    vehicleId: string,
    dto: CreatePlannerResignationDto,
  ): Promise<PlannerTransferDto> {
    this._assertMayResign(user, await this._requireVehicle(vehicleId));
    await this.vehicles.lockForUpdate(vehicleId);
    const vehicle = await this._requireVehicle(vehicleId);
    const plannerId = this._assertMayResign(user, vehicle);
    if (!vehicle.active) throw this._vehicleInactive();
    const pending = await this.transfers.findPendingByVehicle(vehicleId);
    if (pending) throw this._alreadyPending();
    const row = await this._insertRequest(() =>
      this.transfers.createResignation({ vehicleId, plannerId, reason: dto.reason }),
    );
    AuditContext.setMetadata({
      kind: row.kind,
      vehicleId,
      fromPlannerId: row.fromPlannerId,
      toPlannerId: null,
      requestedByRole: user.role,
    });
    return this._dto(row, user);
  }

  // ── Decide ──────────────────────────────────────────────

  /**
   * `POST /planner-transfers/:id/approve` — the transaction of docs/29 §3.2:
   * lock the vehicle row, re-read and re-validate (U6), then by kind —
   * a transfer hands the vehicle over (`_approveTransfer`), a resignation
   * removes the planista (`_approveResignation`, 2026-11-17).
   */
  async approve(
    user: AuthUser,
    id: string,
    dto: ApprovePlannerTransferDto,
  ): Promise<PlannerTransferDto> {
    const initial = await this._requireTransfer(id);
    this._assertMayDecide(user, initial);
    // Serialises concurrent approvals / removals / deactivations / edits of the vehicle.
    await this.vehicles.lockForUpdate(initial.vehicleId);
    const t = await this._requireTransfer(id);
    this._assertMayDecide(user, t);
    this._assertPending(t);
    const vehicle = await this._assertStillApplicable(t);
    return t.kind === 'resignation'
      ? this._approveResignation(user, t, vehicle, dto)
      : this._approveTransfer(user, t, vehicle, dto);
  }

  /**
   * `POST /planner-transfers/:id/reject` — the reason is required (U3). No
   * vehicle lock and no U6 re-validation: a stale request (planista changed,
   * vehicle off, target gone) can and should still be rejected.
   */
  async reject(
    user: AuthUser,
    id: string,
    dto: RejectPlannerTransferDto,
  ): Promise<PlannerTransferDto> {
    const t = await this._requireTransfer(id);
    this._assertMayDecide(user, t);
    this._assertPending(t);
    AuditContext.setBefore(await this._dto(t, user));
    await this._close(t.id, {
      status: 'rejected',
      decidedById: user.sub,
      decidedAt: new Date(),
      decisionComment: dto.reason,
    });
    AuditContext.setMetadata({ kind: t.kind, vehicleId: t.vehicleId });
    return this._dto(await this._requireTransfer(id), user);
  }

  /**
   * `POST /planner-transfers/:id/cancel` — the author withdraws his own
   * `pending` request (U4). `decidedById` = the author (CHECK: every close
   * stamps `decidedAt`).
   */
  async cancel(user: AuthUser, id: string): Promise<PlannerTransferDto> {
    const t = await this._requireTransfer(id);
    if (t.requestedById !== user.sub) {
      throw new ForbiddenException({
        message: 'Wniosek może anulować tylko jego autor.',
        extensions: { code: PLANNER_TRANSFER_CANCEL_NOT_AUTHOR },
      });
    }
    this._assertPending(t);
    AuditContext.setBefore(await this._dto(t, user));
    await this._close(
      t.id,
      { status: 'cancelled', decidedById: user.sub, decidedAt: new Date(), decisionComment: null },
      user.sub,
    );
    AuditContext.setMetadata({ kind: t.kind, vehicleId: t.vehicleId });
    return this._dto(await this._requireTransfer(id), user);
  }

  // ── Remove the planista (stage B) ───────────────────────

  /**
   * `POST /vehicles/:id/planner/unassign` (docs/29 §12, user decisions
   * 2026-11-13). Order of refusals: 404 vehicle (soft-deleted too; a switched
   * off one is fine) → 403 neither admin nor the lider of `dto.plannerId` → 409
   * the vehicle's planista is not `dto.plannerId` → (vehicle row lock, re-read)
   * → 409 again → 422 unfinished trip. Then, with ONE `now`, in the ambient
   * `@Audit` transaction: the conditional `plannerId = NULL`, the open journal
   * row closed with who / why, the pending transfer request cancelled (as U6).
   * The team stays. Answers the journal after the removal, for the remover.
   */
  async unassign(
    user: AuthUser,
    vehicleId: string,
    dto: UnassignVehiclePlannerDto,
  ): Promise<VehiclePlannerHistoryDto> {
    const initial = await this._requireVehicle(vehicleId);
    await this._assertMayUnassign(user, dto.plannerId);
    this._assertStillPlanner(initial, dto.plannerId);
    // Serialises concurrent removals / transfer approvals / edits of the vehicle.
    await this.vehicles.lockForUpdate(vehicleId);
    const vehicle = await this._requireVehicle(vehicleId);
    this._assertStillPlanner(vehicle, dto.plannerId);
    if (await this._hasUnfinishedTrip(vehicleId)) throw this._activeTrip();
    // Cancels a pending request of EITHER kind — a transfer, or the planista's
    // own resignation (2026-11-17: he is removed anyway).
    const cancelled = await this._removePlanner(user.sub, vehicle, dto, new Date());
    this._auditUnassign(vehicle, dto, cancelled);
    return this._historyDto(user, await this._requireVehicle(vehicleId), null);
  }

  // ── Read ────────────────────────────────────────────────

  /**
   * `GET /planner-transfers` — `scope=decide`: an admin sees every request, a
   * planista-lider the requests of his planisci (`fromPlanner.liderId = me`,
   * including rows he may not decide — flagged `viewerBlockedReason`), anyone
   * else 403. `scope=mine`: the caller's own requests. The target planista
   * does not see a request before it is approved (U11) — it is in none of
   * his scopes.
   */
  async list(user: AuthUser, query: PlannerTransferListQuery): Promise<PlannerTransferListDto> {
    const filters = this._listFilters(user, query);
    const rows = await this.transfers.list(filters);
    const hasNext = rows.length > filters.limit;
    const page = hasNext ? rows.slice(0, filters.limit) : rows;
    return {
      items: await this._dtos(page, user),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * `GET /vehicles/:id/planner-history` — the planista journal + every
   * request of the vehicle (U11: admin, the opiekun of its carrier, its
   * current planista, that planista's current lider; nobody else — the
   * previous planista loses the vehicle at once, U7) + whether the caller may
   * remove the planista (stage B, `unassign`) or — as that planista — ask to
   * be taken off (2026-11-17, `resign`).
   */
  async history(user: AuthUser, vehicleId: string): Promise<VehiclePlannerHistoryDto> {
    const vehicle = await this._requireVehicle(vehicleId);
    const planner = await this._plannerLinkFor(user, vehicle.plannerId);
    this._assertMayReadHistory(user, vehicle, planner);
    return this._historyDto(user, vehicle, planner);
  }

  // ── Internals: request ──────────────────────────────────

  private async _requireVehicle(vehicleId: string): Promise<VehicleRow> {
    const vehicle = await this.vehicles.findById(vehicleId);
    if (!vehicle) throw new NotFoundException('Pojazd nie znaleziony');
    return vehicle;
  }

  /**
   * R2 / U1 — who may file: an admin (any vehicle, U1 reversed 2026-10-23),
   * the opiekun of the vehicle's carrier (the route's `OpiekunOwnershipGuard`
   * checks it first; repeated here as defence in depth) or the vehicle's
   * CURRENT planista. The admin still passes every later check (422 / 409);
   * R4 (`decisionRefusal` → `requester`) stops him deciding his own request.
   */
  private _assertMayRequest(user: AuthUser, vehicle: VehicleRow): void {
    // scope: who may file for THIS vehicle — admin any, the opiekun of its
    // carrier (vehicle.opiekun ← Carrier.opiekunId), its current planista
    // (Vehicle.plannerId); else 403 (docs/25 §0).
    const allowed =
      user.role === 'admin' ||
      (user.role === 'opiekun' && vehicle.opiekun?.id === user.sub) ||
      (user.role === 'planista' && vehicle.plannerId === user.sub);
    if (allowed) return;
    throw new ForbiddenException({
      message: 'Wniosek może złożyć administrator, opiekun przewoźnika lub obecny planista pojazdu.',
      extensions: { code: PLANNER_TRANSFER_REQUEST_FORBIDDEN },
    });
  }

  /**
   * 2026-11-17, user decision 1 — only the vehicle's CURRENT planista asks to
   * be taken off it (`isCurrentPlanner`); nobody files on his behalf (C). Also
   * the answer when he WAS the planista on screen but lost the vehicle
   * meanwhile. Returns his id (= `fromPlannerId` = the author).
   */
  private _assertMayResign(user: AuthUser, vehicle: VehicleRow): string {
    if (isCurrentPlanner(user, vehicle)) return user.sub;
    throw new ForbiddenException({
      message: 'O zdjęcie z ciągnika może poprosić tylko jego obecny planista.',
      extensions: { code: PLANNER_RESIGNATION_FORBIDDEN },
    });
  }

  /** The vehicle must be switched on (A5) and have a planista to hand over from. */
  private _assertTransferable(vehicle: VehicleRow): VehicleWithPlanner {
    if (!vehicle.active) throw this._vehicleInactive();
    const plannerId = vehicle.plannerId;
    if (!plannerId) {
      throw new UnprocessableEntityException({
        message: 'Pojazd nie ma przypisanego planisty.',
        extensions: { code: PLANNER_TRANSFER_NO_CURRENT_PLANNER },
      });
    }
    return { ...vehicle, plannerId };
  }

  /**
   * U2 — any ACTIVE planista except the vehicle's current one. Returns the
   * target id; a missing one (`null` — only a resignation has none, and it
   * never comes here) is refused like any invalid target.
   */
  private async _assertTarget(
    toPlannerId: string | null,
    currentPlannerId: string,
  ): Promise<string> {
    const target =
      toPlannerId === null || toPlannerId === currentPlannerId
        ? null
        : await this.users.findById(toPlannerId);
    if (toPlannerId !== null && target && target.role === 'planista' && target.active) {
      return toPlannerId;
    }
    throw new UnprocessableEntityException({
      message: 'Wskazany planista jest nieaktywny lub jest obecnym planistą pojazdu.',
      extensions: { code: PLANNER_TRANSFER_TARGET_INVALID },
    });
  }

  /** Runs the INSERT of a request (either kind); P2002 → 409 already pending. */
  private async _insertRequest(
    insert: () => Promise<PlannerTransferRow>,
  ): Promise<PlannerTransferRow> {
    try {
      return await insert();
    } catch (err) {
      // `VehiclePlannerTransfer_pending_vehicle_key` — a concurrent filing won.
      if (isPrismaUniqueViolation(err)) throw this._alreadyPending();
      throw err;
    }
  }

  // ── Internals: decide ───────────────────────────────────

  private async _requireTransfer(id: string): Promise<PlannerTransferRow> {
    const row = await this.transfers.findById(id);
    if (!row) throw new NotFoundException('Wniosek o przekazanie nie znaleziony');
    return row;
  }

  /** R3 / R4 / U10 — see `decisionRefusal`. Each refusal has its own code. */
  private _assertMayDecide(user: AuthUser, t: PlannerTransferRow): void {
    const refusal = decisionRefusal(user, t);
    if (refusal === null) return;
    const byRefusal = {
      not_decider: {
        code: PLANNER_TRANSFER_NOT_DECIDER,
        message: 'Decyzję podejmuje administrator lub lider obecnego planisty.',
      },
      requester: {
        code: PLANNER_TRANSFER_DECIDER_IS_REQUESTER,
        message:
          'Autor wniosku nie może go rozpatrzyć — decyzję podejmuje inny administrator lub lider obecnego planisty.',
      },
      target: {
        code: PLANNER_TRANSFER_DECIDER_IS_TARGET,
        message: 'Jesteś planistą docelowym tego wniosku — decyzję podejmuje administrator.',
      },
    } as const;
    const { code, message } = byRefusal[refusal];
    throw new ForbiddenException({ message, extensions: { code } });
  }

  private _assertPending(t: PlannerTransferRow): void {
    if (t.status !== 'pending') throw this._notPending();
  }

  /**
   * U6, under the vehicle lock, for either kind: the vehicle still exists, is
   * on, and is still led by `fromPlanner` (else the request is stale — 409).
   * The target (a transfer's) is re-checked by `_approveTransfer`. Returns the
   * locked, re-read vehicle.
   */
  private async _assertStillApplicable(t: PlannerTransferRow): Promise<VehicleRow> {
    const vehicle = await this.vehicles.findById(t.vehicleId);
    if (!vehicle || !vehicle.active) throw this._vehicleInactive();
    if (vehicle.plannerId !== t.fromPlannerId) {
      throw new ConflictException({
        message: 'Wniosek jest nieaktualny — planista pojazdu zmienił się w międzyczasie.',
        extensions: { code: PLANNER_TRANSFER_PLANNER_CHANGED },
      });
    }
    return vehicle;
  }

  /**
   * The approval of a TRANSFER (docs/29 §3.2), under the lock: the target is
   * still an active planista (U6), then with ONE `now` — close the request,
   * move the vehicle, the journal and the not-yet-departed trips (R6) — and
   * (T2) the vehicle's team to the new planista's active team
   * (`metadata.dispatchTeamChange` when it changed).
   */
  private async _approveTransfer(
    user: AuthUser,
    t: PlannerTransferRow,
    vehicle: VehicleRow,
    dto: ApprovePlannerTransferDto,
  ): Promise<PlannerTransferDto> {
    const toPlannerId = await this._assertTarget(t.toPlannerId, t.fromPlannerId);
    AuditContext.setBefore(await this._dto(t, user));

    const now = new Date();
    await this._close(t.id, {
      status: 'approved',
      decidedById: user.sub,
      decidedAt: now,
      decisionComment: dto.comment ?? null,
    });
    const movedDelegations = await this._handOver(t, toPlannerId, user.sub, now);
    const teamChange = await this._followPlannerTeam(vehicle, toPlannerId);
    AuditContext.setMetadata({
      kind: t.kind,
      vehicleId: t.vehicleId,
      fromPlannerId: t.fromPlannerId,
      toPlannerId,
      movedDelegations,
      ...(teamChange ? { dispatchTeamChange: teamChange } : {}),
    });
    return this._dto(await this._requireTransfer(t.id), user);
  }

  /**
   * The approval of a RESIGNATION (2026-11-17, docs/29 §13) = the stage-B
   * removal, under the same lock: 422 `VEHICLE_HAS_ACTIVE_DELEGATION` while
   * the vehicle has an unfinished trip (nothing written, the request stays
   * pending) (C); then with ONE `now` — close the request as `approved`, and
   * only THEN `_removePlanner` (it cancels the vehicle's pending request — run
   * first, it would cancel this very one and the compare-and-set close would
   * 409): `plannerId = NULL`, the open journal row closed by the approver with
   * the planista's own reason and `endTransferId` = this request. No new row,
   * the team stays, no trip moves (none is unfinished), no hand-over / target /
   * team-follow.
   */
  private async _approveResignation(
    user: AuthUser,
    t: PlannerTransferRow,
    vehicle: VehicleRow,
    dto: ApprovePlannerTransferDto,
  ): Promise<PlannerTransferDto> {
    if (await this._hasUnfinishedTrip(vehicle.id)) throw this._activeTrip();
    AuditContext.setBefore(await this._dto(t, user));

    const now = new Date();
    await this._close(t.id, {
      status: 'approved',
      decidedById: user.sub,
      decidedAt: now,
      decisionComment: dto.comment ?? null,
    });
    const endReason = resignationEndReason(t.reason);
    await this._removePlanner(
      user.sub,
      vehicle,
      { plannerId: t.fromPlannerId, reason: endReason, endTransferId: t.id },
      now,
    );
    const team = vehicle.dispatchTeam;
    AuditContext.setMetadata({
      kind: t.kind,
      vehicleId: t.vehicleId,
      fromPlannerId: t.fromPlannerId,
      toPlannerId: null,
      reason: endReason,
      // Unchanged — the vehicle stays in its team (stage B, user decision 4).
      dispatchTeam: team ? { id: team.id, name: team.name } : null,
    });
    return this._dto(await this._requireTransfer(t.id), user);
  }

  /**
   * T2 (user decision 3) — the vehicle follows its new planista into his
   * ACTIVE team (`effectivePlannerTeam`; his own `active` is not looked at).
   * No team, an inactive one, or the vehicle already in it → nothing changes
   * (`null`). `vehicle` is the row re-read under the lock.
   */
  private async _followPlannerTeam(
    vehicle: VehicleRow,
    toPlannerId: string,
  ): Promise<DispatchTeamChange | null> {
    const team = effectivePlannerTeam(await this.teams.findPlannerTeam(toPlannerId));
    if (!team || team.id === vehicle.dispatchTeamId) return null;
    await this.vehicles.setDispatchTeam(vehicle.id, team.id);
    const from = vehicle.dispatchTeam;
    return {
      from: from ? { id: from.id, name: from.name } : null,
      to: { id: team.id, name: team.name },
    };
  }

  /** Compare-and-set close; `0` rows = closed concurrently → 409. */
  private async _close(
    id: string,
    data: Parameters<VehiclePlannerTransfersRepository['closeIfPending']>[1],
    onlyRequestedById?: string,
  ): Promise<void> {
    const closed = await this.transfers.closeIfPending(id, data, onlyRequestedById);
    if (closed === 0) throw this._notPending();
  }

  /**
   * The hand-over itself (docs/29 §3.2 p.3–4), with the approval's `now`:
   * close the open journal row at `now`, open the `transfer` row from `now`
   * (actor = the decider), point the vehicle at the new planista, and move
   * the trips that have not left yet (R6). Returns how many trips moved.
   */
  private async _handOver(
    t: PlannerTransferRow,
    toPlannerId: string,
    deciderId: string,
    now: Date,
  ): Promise<number> {
    await this.assignments.closeOpen(t.vehicleId, now);
    await this.assignments.openFromTransfer({
      vehicleId: t.vehicleId,
      plannerId: toPlannerId,
      validFrom: now,
      transferId: t.id,
      actorId: deciderId,
    });
    await this.vehicles.setPlanner(t.vehicleId, toPlannerId);
    return this.delegations.reassignPlannerSnapshot({
      vehicleId: t.vehicleId,
      fromPlannerId: t.fromPlannerId,
      toPlannerId,
      statuses: TRANSFERABLE_DELEGATION_STATUSES,
    });
  }

  // ── Internals: remove the planista (stage B) ────────────

  /**
   * User decision 2 — an admin, or the CURRENT lider of the planista being
   * removed (`isPlannerAuthority`, the rule of the transfer decision; U10:
   * `lider = true` now). An opiekun / a plain planista never reach here (the
   * route's `vehicles.planner_transfer.decide`); a lider of somebody else → 403.
   */
  private async _assertMayUnassign(user: AuthUser, plannerId: string): Promise<void> {
    // scope: resource-level — admin any vehicle, a lider only the vehicles of
    // HIS planisci (User.liderId), see `isPlannerAuthority` (docs/25 §0).
    if (isPlannerAuthority(user, await this._plannerLinkFor(user, plannerId))) return;
    throw new ForbiddenException({
      message: 'Planistę może zdjąć administrator lub lider tego planisty.',
      extensions: { code: VEHICLE_PLANNER_UNASSIGN_FORBIDDEN },
    });
  }

  /** 409 unless `plannerId` (what the caller saw) is still the vehicle's planista. */
  private _assertStillPlanner(vehicle: VehicleRow, plannerId: string): void {
    if (vehicle.plannerId !== plannerId) throw this._plannerChanged();
  }

  /** An unfinished trip — `zgloszony` / `gotowy` / `w_trasie`, not soft-deleted. */
  private async _hasUnfinishedTrip(vehicleId: string): Promise<boolean> {
    const busy = await this.delegationStatus.vehicleIdsWithActiveDelegation([vehicleId]);
    return busy.has(vehicleId);
  }

  /**
   * The writes of a removal, with one `now`: the conditional `plannerId =
   * NULL` (0 rows → 409, belt and braces under the lock), the open journal
   * row closed with who / why (+ `endTransferId` when an approved resignation
   * is being carried out, 2026-11-17), and the vehicle's pending request — a
   * transfer or a resignation — cancelled by the remover: the U6 mechanism of
   * deactivation (`decidedBy` = who, no comment). The resignation approval
   * closes its own request BEFORE calling this, so it is not the one
   * cancelled. `dispatchTeamId` is not touched (user decision 4). Returns how
   * many requests were cancelled (0 or 1).
   */
  private async _removePlanner(
    removerId: string,
    vehicle: VehicleRow,
    removal: PlannerRemoval,
    now: Date,
  ): Promise<number> {
    if (!(await this.vehicles.unassignPlanner(vehicle.id, removal.plannerId))) {
      throw this._plannerChanged();
    }
    const closed = await this.assignments.closeOpenByRemoval(vehicle.id, {
      at: now,
      endedById: removerId,
      endReason: removal.reason,
      ...(removal.endTransferId ? { endTransferId: removal.endTransferId } : {}),
    });
    if (closed === 0) {
      // Not expected (every planista has an open row since the backfill); the
      // removal still stands — the audit row keeps who and why.
      this.logger.warn({
        msg: 'planista removed from a vehicle without an open journal row',
        vehicleId: vehicle.id,
        plannerId: removal.plannerId,
      });
    }
    return this.transfers.cancelPendingForVehicle(vehicle.id, removerId, now);
  }

  /**
   * The audit row (`vehicle.unassignPlanner`, the response body is omitted):
   * `before.plannerId` = who was removed; metadata — him by name, the reason,
   * the team the vehicle keeps and the cancelled request count.
   */
  private _auditUnassign(
    vehicle: VehicleRow,
    dto: UnassignVehiclePlannerDto,
    cancelledPlannerTransfers: number,
  ): void {
    const p = vehicle.planner;
    const team = vehicle.dispatchTeam;
    AuditContext.setBefore({ plannerId: dto.plannerId });
    AuditContext.setMetadata({
      vehicleId: vehicle.id,
      removedPlanner: p ? { id: p.id, login: p.login, name: p.name } : { id: dto.plannerId },
      reason: dto.reason,
      // Unchanged — the vehicle stays in its team (user decision 4).
      dispatchTeam: team ? { id: team.id, name: team.name } : null,
      ...(cancelledPlannerTransfers > 0 ? { cancelledPlannerTransfers } : {}),
    });
  }

  // ── Internals: read ─────────────────────────────────────

  /**
   * The leader link of planista `plannerId`, read only when the viewer's
   * authority depends on it — a planista with the leader flag; an admin
   * qualifies by role, anyone else never (`isPlannerAuthority`).
   */
  private async _plannerLinkFor(user: AuthUser, plannerId: string | null): Promise<PlannerLink> {
    if (plannerId === null || user.role !== 'planista' || user.lider !== true) return null;
    const planner = await this.users.findById(plannerId);
    return planner ? { liderId: planner.liderId } : null;
  }

  /**
   * The history body for `user` — the journal, the requests, the `unassign`
   * and (2026-11-17) `resign` blocks. Sequential reads: on the removal path
   * they run inside the `@Audit` interactive transaction. «Unfinished trip?»
   * is read at most once and shared by the three consumers (a pending
   * resignation's `approveBlockedBy`, `unassign.blockedBy`,
   * `resign.activeTrip`).
   */
  private async _historyDto(
    user: AuthUser,
    vehicle: VehicleRow,
    planner: PlannerLink,
  ): Promise<VehiclePlannerHistoryDto> {
    const assignments = await this.assignments.listByVehicle(vehicle.id);
    const transfers = await this.transfers.listByVehicle(vehicle.id);
    const ctx = await this._dtoContext(transfers);
    const tripRead = transfers.some(needsActiveTripCheck);
    let probe: Promise<boolean> | null = null;
    const busy: BusyProbe = () =>
      (probe ??= tripRead
        ? Promise.resolve(ctx.activeTripVehicleIds.has(vehicle.id))
        : this._hasUnfinishedTrip(vehicle.id));
    const hasPending = transfers.some((t) => t.status === 'pending');
    return {
      vehicleId: vehicle.id,
      currentPlannerId: vehicle.plannerId,
      assignments: toPlannerAssignmentDtos(assignments),
      transfers: transfers.map((t) => toPlannerTransferDto(t, user, ctx)),
      unassign: await this._unassignFor(user, vehicle, planner, busy),
      resign: await this._resignFor(user, vehicle, hasPending, busy),
    };
  }

  /**
   * docs/14 §7.9.23 G — the same rule as `unassign`: allowed = the vehicle has
   * a planista and the caller is his authority; `blockedBy` only then.
   */
  private async _unassignFor(
    user: AuthUser,
    vehicle: VehicleRow,
    planner: PlannerLink,
    busy: BusyProbe,
  ): Promise<VehiclePlannerUnassignDto> {
    if (vehicle.plannerId === null || !isPlannerAuthority(user, planner)) {
      return { allowed: false, blockedBy: null };
    }
    return { allowed: true, blockedBy: (await busy()) ? 'active_trip' : null };
  }

  /**
   * docs/14 §7.9.24 — the rules of `requestResignation`: only the current
   * planista; `blockedBy` = the refusal he would get (vehicle off / a pending
   * request); `activeTrip` only when allowed (the dialog's warning — the
   * approval would wait for the trip).
   */
  private async _resignFor(
    user: AuthUser,
    vehicle: VehicleRow,
    hasPending: boolean,
    busy: BusyProbe,
  ): Promise<VehiclePlannerResignDto> {
    if (!isCurrentPlanner(user, vehicle)) {
      return { allowed: false, blockedBy: null, activeTrip: false };
    }
    const blockedBy = resignBlocker(vehicle, hasPending);
    if (blockedBy !== null) return { allowed: false, blockedBy, activeTrip: false };
    return { allowed: true, blockedBy: null, activeTrip: await busy() };
  }

  /** One request's DTO for `user` — `_dtos` of one row. */
  private async _dto(row: PlannerTransferRow, user: AuthUser): Promise<PlannerTransferDto> {
    return toPlannerTransferDto(row, user, await this._dtoContext([row]));
  }

  /** The DTOs of a page of requests, their cross-table facts read in one batch. */
  private async _dtos(
    rows: readonly PlannerTransferRow[],
    user: AuthUser,
  ): Promise<PlannerTransferDto[]> {
    const ctx = await this._dtoContext(rows);
    return rows.map((r) => toPlannerTransferDto(r, user, ctx));
  }

  /**
   * 2026-11-17 — the cross-table facts of `rows` (`PlannerTransferDtoContext`):
   * at most one query for the unfinished trips of the vehicles with a PENDING
   * resignation (`approveBlockedBy`, the batch of stage B's
   * `vehicleIdsWithActiveDelegation`), and at most one for the direct removals
   * that may have cancelled a resignation (`cancelCause`). Rows needing
   * neither → no query.
   */
  private async _dtoContext(rows: readonly PlannerTransferRow[]): Promise<PlannerTransferDtoContext> {
    const tripVehicleIds = [...new Set(rows.filter(needsActiveTripCheck).map((r) => r.vehicleId))];
    const moments = rows.filter(needsCancelCause).flatMap((r) =>
      r.decidedAt ? [{ id: r.id, vehicleId: r.vehicleId, at: r.decidedAt }] : [],
    );
    const activeTripVehicleIds =
      tripVehicleIds.length > 0
        ? await this.delegationStatus.vehicleIdsWithActiveDelegation(tripVehicleIds)
        : new Set<string>();
    const removals =
      moments.length > 0
        ? await this.assignments.directRemovalMoments(moments)
        : new Set<string>();
    return {
      activeTripVehicleIds,
      cancelledByUnassignIds: new Set(
        moments.filter((m) => removals.has(momentKey(m.vehicleId, m.at))).map((m) => m.id),
      ),
    };
  }

  private _listFilters(
    user: AuthUser,
    query: PlannerTransferListQuery,
  ): PlannerTransferListFilters {
    const statuses: readonly PlannerTransferStatus[] =
      query.status === 'decided' ? PLANNER_TRANSFER_DECIDED_STATUSES : [query.status];
    const base: PlannerTransferListFilters = {
      statuses,
      order: query.status === 'pending' ? 'queue' : 'decided',
      vehicleId: query.vehicleId,
      cursor: query.cursor,
      limit: query.limit,
    };
    if (query.scope === 'mine') return { ...base, requestedById: user.sub };
    // scope: the decide inbox — admin all, a planista-lider only requests whose
    // fromPlanner he leads (User.liderId); else 403 (docs/25 §0).
    if (user.role === 'admin') return base;
    if (user.role === 'planista' && user.lider === true) {
      return { ...base, fromPlannerLiderId: user.sub };
    }
    throw new ForbiddenException({
      message: 'Skrzynka decyzji jest dostępna dla administratora i liderów planistów.',
      extensions: { code: PLANNER_TRANSFER_NOT_DECIDER },
    });
  }

  /**
   * U11 — who may read a vehicle's planista journal. `planner` — the current
   * planista's leader link (`_plannerLinkFor`). A vehicle without a planista
   * (never had one, or he was removed — stage B) is readable by admin and its
   * opiekun only.
   */
  private _assertMayReadHistory(user: AuthUser, vehicle: VehicleRow, planner: PlannerLink): void {
    // scope: admin any vehicle, the opiekun of its carrier, its current
    // planista or that planista's lider (User.liderId); else 403 (docs/25 §0).
    if (user.role === 'admin') return;
    // The route's OpiekunOwnershipGuard already checked the carrier; repeated.
    if (user.role === 'opiekun' && vehicle.opiekun?.id === user.sub) return;
    if (user.role === 'planista' && vehicle.plannerId) {
      if (vehicle.plannerId === user.sub) return;
      if (isPlannerAuthority(user, planner)) return;
    }
    throw new ForbiddenException('Brak uprawnień do historii planistów tego pojazdu');
  }

  // ── Errors ──────────────────────────────────────────────

  private _alreadyPending(): ConflictException {
    return new ConflictException({
      // Either kind (2026-11-17): a pending transfer or a pending resignation.
      message: 'Dla tego pojazdu istnieje już oczekujący wniosek dotyczący planisty.',
      extensions: { code: PLANNER_TRANSFER_ALREADY_PENDING },
    });
  }

  /** Stage B / 2026-11-17 — a removal (direct or by approving a resignation) waits for the trip. */
  private _activeTrip(): UnprocessableEntityException {
    return new UnprocessableEntityException({
      message:
        'Ciągnik ma niezakończony wyjazd — planistę można zdjąć dopiero po jego zakończeniu lub anulowaniu.',
      extensions: { code: VEHICLE_HAS_ACTIVE_DELEGATION },
    });
  }

  private _notPending(): ConflictException {
    return new ConflictException({
      message: 'Wniosek nie oczekuje już na decyzję.',
      extensions: { code: PLANNER_TRANSFER_NOT_PENDING },
    });
  }

  private _plannerChanged(): ConflictException {
    return new ConflictException({
      message: 'Planista ciągnika zmienił się w międzyczasie — odśwież dane ciągnika.',
      extensions: { code: VEHICLE_PLANNER_CHANGED },
    });
  }

  private _vehicleInactive(): UnprocessableEntityException {
    return new UnprocessableEntityException({
      message: 'Pojazd jest wyłączony.',
      extensions: { code: PLANNER_TRANSFER_VEHICLE_INACTIVE },
    });
  }
}
