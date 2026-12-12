// Row → wire DTO mapping of the planner transfer surface (docs/29,
// packages/shared/src/schemas/planner-transfers.ts). Pure functions.

import type {
  PlannerAssignmentDto,
  PlannerResignationCancelCause,
  PlannerTransferDto,
  PlannerTransferPersonDto,
  PlannerUnassignBlocker,
} from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type {
  PlannerAssignmentRequestRow,
  PlannerAssignmentRow,
} from '../vehicles/vehicle-planner-assignments.repository';
import type {
  PlannerTransferPersonRow,
  PlannerTransferRow,
} from '../vehicles/vehicle-planner-transfers.repository';
import { decisionRefusal } from './planner-transfer.rules';

function person(p: PlannerTransferPersonRow): PlannerTransferPersonDto {
  return { id: p.id, login: p.login, name: p.name, role: p.role, lider: p.lider };
}

/**
 * Facts about OTHER tables a request DTO needs (2026-11-17), read by the
 * service in one batch per response (`PlannerTransfersService._dtos`):
 *  - `activeTripVehicleIds` — vehicles with an unfinished trip; read for the
 *    vehicles of PENDING resignations only (`needsActiveTripCheck`);
 *  - `cancelledByUnassignIds` — ids of cancelled resignations whose cancel was
 *    a direct removal of the planista (`needsCancelCause`).
 */
export interface PlannerTransferDtoContext {
  activeTripVehicleIds: ReadonlySet<string>;
  cancelledByUnassignIds: ReadonlySet<string>;
}

/** For rows that need neither fact — every row is closed / a transfer. */
export const NO_DTO_CONTEXT: PlannerTransferDtoContext = {
  activeTripVehicleIds: new Set<string>(),
  cancelledByUnassignIds: new Set<string>(),
};

/** A pending resignation — its approval may be blocked by an unfinished trip. */
export function needsActiveTripCheck(row: Pick<PlannerTransferRow, 'kind' | 'status'>): boolean {
  return row.kind === 'resignation' && row.status === 'pending';
}

/**
 * A cancelled resignation closed by someone other than its author — a direct
 * removal or a deactivation; only the journal can tell which.
 */
export function needsCancelCause(
  row: Pick<PlannerTransferRow, 'kind' | 'status' | 'decidedById' | 'requestedById' | 'decidedAt'>,
): boolean {
  return (
    row.kind === 'resignation' &&
    row.status === 'cancelled' &&
    row.decidedAt !== null &&
    row.decidedById !== row.requestedById
  );
}

/** `approveBlockedBy` — `active_trip` only on a pending resignation of a busy vehicle. */
function approveBlockedByOf(
  row: PlannerTransferRow,
  ctx: PlannerTransferDtoContext,
): PlannerUnassignBlocker | null {
  if (!needsActiveTripCheck(row)) return null;
  return ctx.activeTripVehicleIds.has(row.vehicleId) ? 'active_trip' : null;
}

/**
 * `cancelCause` of a cancelled resignation (see the shared schema): the
 * author himself, a direct removal (journal match, `ctx`), else a
 * deactivation / deletion. `null` for transfers and open / decided rows.
 */
function cancelCauseOf(
  row: PlannerTransferRow,
  ctx: PlannerTransferDtoContext,
): PlannerResignationCancelCause | null {
  if (row.kind !== 'resignation' || row.status !== 'cancelled') return null;
  if (!needsCancelCause(row)) return 'author';
  return ctx.cancelledByUnassignIds.has(row.id) ? 'unassign' : 'deactivation';
}

/**
 * Maps one request for `viewer`. The three `viewer*` flags are computed with
 * the same rule the mutations enforce (`decisionRefusal`), so a button the UI
 * shows is a call the server accepts. `ctx` — see `PlannerTransferDtoContext`.
 */
export function toPlannerTransferDto(
  row: PlannerTransferRow,
  viewer: Pick<AuthUser, 'sub' | 'role' | 'lider'>,
  ctx: PlannerTransferDtoContext,
): PlannerTransferDto {
  const pending = row.status === 'pending';
  const refusal = decisionRefusal(viewer, row);
  return {
    id: row.id,
    status: row.status,
    kind: row.kind,
    vehicle: {
      id: row.vehicle.id,
      plateNumber: row.vehicle.plateNumber,
      sideNumber: row.vehicle.sideNumber,
      active: row.vehicle.active,
      carrier: row.vehicle.carrier,
      dispatchTeam: row.vehicle.dispatchTeam,
    },
    fromPlanner: { ...person(row.fromPlanner), leader: row.fromPlanner.leader },
    // T2 — `team`: where an approval moves the vehicle (active team or null).
    // `null` for a resignation (no target).
    toPlanner: row.toPlanner ? { ...person(row.toPlanner), team: row.toPlanner.team } : null,
    requestedBy: person(row.requestedBy),
    decidedBy: row.decidedBy ? person(row.decidedBy) : null,
    reason: row.reason,
    decisionComment: row.decisionComment,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    viewerCanDecide: pending && refusal === null,
    viewerBlockedReason:
      pending && (refusal === 'requester' || refusal === 'target') ? refusal : null,
    viewerCanCancel: pending && row.requestedById === viewer.sub,
    approveBlockedBy: approveBlockedByOf(row, ctx),
    cancelCause: cancelCauseOf(row, ctx),
  };
}

/** How a journal row ended — the four `close*` fields of its DTO. */
type AssignmentClosing = Pick<
  PlannerAssignmentDto,
  'closeSource' | 'closedBy' | 'closeReason' | 'closeTransfer'
>;

const OPEN: AssignmentClosing = {
  closeSource: null,
  closedBy: null,
  closeReason: null,
  closeTransfer: null,
};

/**
 * Stage B (2026-11-13) — how `row` ended, read against the vehicle's whole
 * journal (`all`):
 *  - open (`validTo` null) → nothing;
 *  - `endReason` set → removed, by `endedBy`: `resignation` (2026-11-17) when
 *    an approved resignation of his did it (`endTransferId` — the request is
 *    `closeTransfer`, its reason is `endReason`), else `unassign`;
 *  - otherwise → `transfer`: closed by an approval, which opened the next row
 *    (`source = transfer`) at the SAME instant; its actor is the approver.
 */
function closingOf(row: PlannerAssignmentRow, all: readonly PlannerAssignmentRow[]): AssignmentClosing {
  if (row.validTo === null) return OPEN;
  if (row.endReason !== null) {
    const resignation = row.endTransferId !== null;
    return {
      closeSource: resignation ? 'resignation' : 'unassign',
      closedBy: row.endedBy ? person(row.endedBy) : null,
      closeReason: row.endReason,
      closeTransfer: resignation && row.endTransfer ? requestDto(row.endTransfer) : null,
    };
  }
  const closedAt = row.validTo.getTime();
  const next = all.find(
    (r) => r.source === 'transfer' && r.id !== row.id && r.validFrom.getTime() === closedAt,
  );
  return {
    closeSource: 'transfer',
    closedBy: next?.actor ? person(next.actor) : null,
    closeReason: null,
    closeTransfer: null,
  };
}

/** Maps a vehicle's whole planista journal (rows of ONE vehicle, any order kept). */
export function toPlannerAssignmentDtos(rows: readonly PlannerAssignmentRow[]): PlannerAssignmentDto[] {
  return rows.map((row) => toPlannerAssignmentDto(row, closingOf(row, rows)));
}

function requestDto(r: PlannerAssignmentRequestRow): NonNullable<PlannerAssignmentDto['transfer']> {
  return {
    id: r.id,
    requestedBy: person(r.requestedBy),
    decidedBy: r.decidedBy ? person(r.decidedBy) : null,
    reason: r.reason,
    decisionComment: r.decisionComment,
    decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  };
}

/** Maps one row of the vehicle's planista journal; `closing` — see `toPlannerAssignmentDtos`. */
function toPlannerAssignmentDto(
  row: PlannerAssignmentRow,
  closing: AssignmentClosing,
): PlannerAssignmentDto {
  return {
    id: row.id,
    planner: person(row.planner),
    validFrom: row.validFrom.toISOString(),
    validTo: row.validTo ? row.validTo.toISOString() : null,
    source: row.source,
    actor: row.actor ? person(row.actor) : null,
    ...closing,
    transfer: row.transfer ? requestDto(row.transfer) : null,
  };
}
