import { Injectable } from '@nestjs/common';

import type { PlannerAssignmentSource, Prisma } from '@magguarantee/database';

import { PrismaService } from '../prisma/prisma.service';
import type { PlannerTransferPersonRow } from './vehicle-planner-transfers.repository';

/** A request on a journal row — the one that opened it or (2026-11-17) the resignation that closed it. */
export interface PlannerAssignmentRequestRow {
  id: string;
  reason: string;
  decisionComment: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  requestedBy: PlannerTransferPersonRow;
  decidedBy: PlannerTransferPersonRow | null;
}

/** One row of a vehicle's planista journal, with the people and the request behind it. */
export interface PlannerAssignmentRow {
  id: string;
  vehicleId: string;
  plannerId: string;
  validFrom: Date;
  validTo: Date | null;
  source: PlannerAssignmentSource;
  transferId: string | null;
  actorId: string | null;
  /**
   * Stage B (2026-11-13) — set ONLY on a row closed by removing the planista:
   * who removed him (`null` also after that user was deleted — FK SET NULL)
   * and why (`endReason IS NOT NULL` is the durable "closed by removal" mark).
   */
  endedById: string | null;
  endReason: string | null;
  /**
   * 2026-11-17 — set ONLY on a row closed by approving the planista's own
   * `resignation` request (that request); `endReason` is then its reason.
   */
  endTransferId: string | null;
  planner: PlannerTransferPersonRow;
  actor: PlannerTransferPersonRow | null;
  endedBy: PlannerTransferPersonRow | null;
  transfer: PlannerAssignmentRequestRow | null;
  endTransfer: PlannerAssignmentRequestRow | null;
}

const PERSON_SELECT = {
  id: true,
  login: true,
  name: true,
  role: true,
  lider: true,
} as const;

const REQUEST_SELECT = {
  id: true,
  reason: true,
  decisionComment: true,
  decidedAt: true,
  createdAt: true,
  requestedBy: { select: PERSON_SELECT },
  decidedBy: { select: PERSON_SELECT },
} as const;

const ASSIGNMENT_INCLUDE = {
  planner: { select: PERSON_SELECT },
  actor: { select: PERSON_SELECT },
  endedBy: { select: PERSON_SELECT },
  transfer: { select: REQUEST_SELECT },
  endTransfer: { select: REQUEST_SELECT },
} as const satisfies Prisma.VehiclePlannerAssignmentInclude;

type AssignmentPrismaRow = Prisma.VehiclePlannerAssignmentGetPayload<{
  include: typeof ASSIGNMENT_INCLUDE;
}>;

/**
 * Data access for `VehiclePlannerAssignment` — who was a vehicle's planista,
 * from when to when (docs/29 §2 p.4). APPEND-ONLY: the only UPDATE is closing
 * the open row (`validTo`; plus `endedById` / `endReason` when the planista is
 * removed — stage B — and `endTransferId` when that removal is the approval of
 * his own resignation, 2026-11-17). Invariant held together with `Vehicle.plannerId` in one
 * transaction: a vehicle with a planista has exactly one open row (`validTo IS
 * NULL`, partial unique index) whose `plannerId` equals him; a vehicle without
 * one (never had one, or he was removed) has none.
 *
 * The `create` row is written by `VehiclesRepository.create` as a nested
 * insert of the vehicle itself, the `assign` row (a planista set on a vehicle
 * without one, 2026-11-13) by `VehiclesRepository.assignFirstPlanner` next to
 * its conditional update; this repository handles the `transfer` rows, the
 * closing by removal and the reads.
 */
@Injectable()
export class VehiclePlannerAssignmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The journal of one vehicle, newest first. */
  async listByVehicle(vehicleId: string): Promise<PlannerAssignmentRow[]> {
    const rows = await this.prisma.tx.vehiclePlannerAssignment.findMany({
      where: { vehicleId },
      include: ASSIGNMENT_INCLUDE,
      orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map(flatten);
  }

  /**
   * Closes the vehicle's open row at `at`. Returns the count (`1`, or `0` for
   * a legacy vehicle that never got a row — the new row is opened anyway).
   */
  async closeOpen(vehicleId: string, at: Date): Promise<number> {
    const res = await this.prisma.tx.vehiclePlannerAssignment.updateMany({
      where: { vehicleId, validTo: null },
      data: { validTo: at },
    });
    return res.count;
  }

  /**
   * Stage B (2026-11-13) — closes the vehicle's open row because its planista
   * was REMOVED: `validTo = at`, `endedById` = who removed him, `endReason` =
   * why (trimmed by the api; the CHECKs `…_end_reason_closed`,
   * `…_ended_by_has_reason`, `…_end_reason_not_blank`, `…_end_reason_length`
   * guard the columns), in ONE UPDATE. No row is opened. Returns the count
   * (`1`, or `0` for a vehicle whose planista never got a journal row).
   *
   * 2026-11-17 — `endTransferId`: the approved `resignation` request this
   * removal carries out (journal case b2), written in the same UPDATE; absent
   * (NULL) for a direct removal (b1). CHECK
   * `vehicle_planner_assignment_end_transfer_has_reason` holds — `endReason`
   * is always written with it.
   */
  async closeOpenByRemoval(
    vehicleId: string,
    data: { at: Date; endedById: string; endReason: string; endTransferId?: string },
  ): Promise<number> {
    const res = await this.prisma.tx.vehiclePlannerAssignment.updateMany({
      where: { vehicleId, validTo: null },
      data: {
        validTo: data.at,
        endedById: data.endedById,
        endReason: data.endReason,
        ...(data.endTransferId ? { endTransferId: data.endTransferId } : {}),
      },
    });
    return res.count;
  }

  /**
   * 2026-11-17 — which of `moments` (vehicle + instant) are DIRECT removals of
   * the planista: a journal row of that vehicle closed by removal (`endReason`
   * set) without a resignation behind it (`endTransferId` NULL) at exactly
   * that instant. Used to tell a resignation cancelled by `unassign` (the
   * removal and the cancel share one `now`) from one cancelled by a
   * deactivation. One query for the whole set; an empty input → no query.
   * Returns keys `momentKey(vehicleId, at)`.
   */
  async directRemovalMoments(
    moments: readonly { vehicleId: string; at: Date }[],
  ): Promise<Set<string>> {
    if (moments.length === 0) return new Set();
    const rows = await this.prisma.tx.vehiclePlannerAssignment.findMany({
      where: {
        endReason: { not: null },
        endTransferId: null,
        OR: moments.map((m) => ({ vehicleId: m.vehicleId, validTo: m.at })),
      },
      select: { vehicleId: true, validTo: true },
    });
    const out = new Set<string>();
    for (const r of rows) if (r.validTo) out.add(momentKey(r.vehicleId, r.validTo));
    return out;
  }

  /**
   * Opens the row of an approved transfer: `source = transfer` with the
   * request linked (CHECK `vehicle_planner_assignment_transfer_link`),
   * `validFrom` = the SAME instant the previous row was closed at.
   */
  async openFromTransfer(data: {
    vehicleId: string;
    plannerId: string;
    validFrom: Date;
    transferId: string;
    actorId: string;
  }): Promise<void> {
    await this.prisma.tx.vehiclePlannerAssignment.create({
      data: { ...data, source: 'transfer', validTo: null },
    });
  }
}

/** The key of one (vehicle, instant) pair of `directRemovalMoments`. */
export function momentKey(vehicleId: string, at: Date): string {
  return `${vehicleId}|${at.toISOString()}`;
}

function person(p: AssignmentPrismaRow['planner']): PlannerTransferPersonRow {
  return { id: p.id, login: p.login, name: p.name, role: p.role, lider: p.lider };
}

function request(r: NonNullable<AssignmentPrismaRow['transfer']>): PlannerAssignmentRequestRow {
  return {
    id: r.id,
    reason: r.reason,
    decisionComment: r.decisionComment,
    decidedAt: r.decidedAt,
    createdAt: r.createdAt,
    requestedBy: person(r.requestedBy),
    decidedBy: r.decidedBy ? person(r.decidedBy) : null,
  };
}

function flatten(row: AssignmentPrismaRow): PlannerAssignmentRow {
  return {
    id: row.id,
    vehicleId: row.vehicleId,
    plannerId: row.plannerId,
    validFrom: row.validFrom,
    validTo: row.validTo,
    source: row.source,
    transferId: row.transferId,
    actorId: row.actorId,
    endedById: row.endedById,
    endReason: row.endReason,
    endTransferId: row.endTransferId,
    planner: person(row.planner),
    actor: row.actor ? person(row.actor) : null,
    endedBy: row.endedBy ? person(row.endedBy) : null,
    transfer: row.transfer ? request(row.transfer) : null,
    endTransfer: row.endTransfer ? request(row.endTransfer) : null,
  };
}
