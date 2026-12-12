import { Injectable } from '@nestjs/common';

import { DelegationStatus as PrismaDelegationStatus } from '@magguarantee/database';
import type { ActiveDelegationTiming } from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';
// REUSE the watchdog's active-delegation set — the SAME "≤1 active outing per
// vehicle" statuses ({zgloszony, gotowy, w_trasie}) the delegations module and
// the guarantee watchdog use — and its pick of THE active outing. Importing
// them keeps the semantics in ONE place; do not fork the list. See
// guarantee-watchdog.repository.ts for the canonical declaration.
import {
  ACTIVE_DELEGATION_STATUSES,
  pickWatchdogDelegation,
} from '../guarantee-watchdog/guarantee-watchdog.repository';

/** One calendar day — the `day` arguments below are UTC midnights. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Per-vehicle delegation state the lifecycle classifier needs:
 *  - `hasActiveDelegation` — a non-terminal delegation (zgloszony/gotowy/
 *    w_trasie, non-soft-deleted) exists → the vehicle is `aktywna`
 *    («Z wyjazdem»). Read by the lifecycle status, the km board, the fleet
 *    aggregates and the removal alert — ANY active outing counts there
 *    (docs/33 decision 15).
 *  - `activeDelegation` — that same outing as the Guarantee Watchdog reads it
 *    (status + PLANNED `departureAt`, a true-UTC instant), `null` exactly when
 *    `hasActiveDelegation` is false. Only the watchdog rule uses it (Kontrola
 *    A5 → `GuaranteeWatchdogService.computeLiveState`, docs/33 §4.3): a
 *    `zgloszony` / `gotowy` planned after the deadline does not silence it.
 *  - `lastReturnAt` — `max(actualReturnAt)` over its zjechał, non-deleted
 *    delegations → the ONLY idle-clock anchor (`null` when it never returned
 *    → `bez_wyjazdu`, no clock — 2026-11-12). NOT a true instant:
 *    `actualReturnAt` is a Warsaw wall-clock LABELLED UTC (docs/19 #16) whose
 *    calendar date is its raw UTC date part — shared
 *    `computeVehicleLifecycleStatus` reduces it with `startOfWallClockDayUtc`,
 *    not the Warsaw `startOfBusinessDayUtc` (UWAGI #26).
 */
export interface VehicleDelegationStatus {
  hasActiveDelegation: boolean;
  activeDelegation: ActiveDelegationTiming | null;
  lastReturnAt: Date | null;
}

/**
 * Batched delegation-status lookup for the vehicle lifecycle classifier — one
 * fetch for a whole page/aggregate of vehicles, NO N+1. Shared by both the
 * vehicles service (`list` batch / `getById` single) and the fleet aggregates
 * (opiekun / dyspozytor / planista).
 *
 * Mirrors `GuaranteeWatchdogRepository`'s two grouped reads
 * (`_latestZjechalReturnByVehicle` + the active-delegation existence check) but
 * generalises them to an arbitrary id set and folds both into ONE result map.
 *
 * Runs on `this.prisma.tx`: for the GET paths there is no ambient audit tx, so
 * `tx` is the root client; on the mutation paths (create/update/deactivate) it
 * enrols in the same transaction the audit interceptor opened, reading a
 * consistent snapshot.
 *
 * FUTURE (anti-abuse): once same-`(carrierId, plateNumber)` re-add is permitted
 * (the planned "no re-add for 3 months after admin deletion" rule), both the
 * active-delegation and last-return lookups here must span the soft-deleted
 * TOMBSTONE predecessors of the same
 * `(carrierId, plateNumber)` so a delete+recreate cannot reset the idle clock.
 * Today the DB `@@unique([carrierId, plateNumber])` blocks recreate, so a
 * row-level anchor (this vehicle id only, `deletedAt: null` delegations) is
 * observably equivalent.
 */
@Injectable()
export class VehicleDelegationStatusRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Resolves `{ hasActiveDelegation, activeDelegation, lastReturnAt }` for
   * every id in `vehicleIds`. Every requested id is present in the returned
   * map (absent delegations → `{ false, null, null }`). An empty input returns
   * an empty map with no query (Postgres rejects `IN ()`). Two queries.
   */
  async getByVehicleIds(
    vehicleIds: string[],
  ): Promise<Map<string, VehicleDelegationStatus>> {
    const map = new Map<string, VehicleDelegationStatus>();
    if (vehicleIds.length === 0) return map;
    const ids = [...new Set(vehicleIds)];

    const [active, lastReturns] = await Promise.all([
      this._activeDelegationByVehicle(ids),
      this._latestZjechalReturnByVehicle(ids),
    ]);

    for (const id of ids) {
      const outing = active.get(id) ?? null;
      map.set(id, {
        hasActiveDelegation: outing !== null,
        activeDelegation: outing,
        lastReturnAt: lastReturns.get(id) ?? null,
      });
    }
    return map;
  }

  /**
   * THE active (non-terminal, non-deleted) outing per vehicle — status +
   * planned `departureAt` — one query for the whole id set. Several rows of
   * one vehicle (anomalous: ≤ 1 active is an app-level invariant) collapse to
   * the watchdog's pick (`pickWatchdogDelegation`). Vehicles without one are
   * absent from the map.
   */
  private async _activeDelegationByVehicle(
    vehicleIds: string[],
  ): Promise<Map<string, ActiveDelegationTiming>> {
    const rows = await this.prisma.tx.delegation.findMany({
      where: {
        vehicleId: { in: vehicleIds },
        status: { in: [...ACTIVE_DELEGATION_STATUSES] },
        deletedAt: null,
      },
      select: { id: true, vehicleId: true, status: true, departureAt: true },
    });
    const byVehicle = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = byVehicle.get(r.vehicleId) ?? [];
      list.push(r);
      byVehicle.set(r.vehicleId, list);
    }
    const map = new Map<string, ActiveDelegationTiming>();
    for (const [vehicleId, list] of byVehicle) {
      const pick = pickWatchdogDelegation(list);
      if (pick !== null) {
        map.set(vehicleId, { status: pick.status, departureAt: pick.departureAt });
      }
    }
    return map;
  }

  /**
   * Set of vehicle ids holding ≥1 active (non-terminal, non-deleted)
   * delegation — one query for the whole id set, no N+1. Also read on its own
   * by the km-board / km-report (`hasActiveDelegation`, the `drove 0` editor
   * hint — docs/31 §5.1), which needs no last-return anchor. An empty input
   * returns an empty set with no query (Postgres rejects `IN ()`).
   */
  async vehicleIdsWithActiveDelegation(
    vehicleIds: readonly string[],
  ): Promise<Set<string>> {
    if (vehicleIds.length === 0) return new Set();
    const rows = await this.prisma.tx.delegation.findMany({
      where: {
        vehicleId: { in: [...vehicleIds] },
        status: { in: [...ACTIVE_DELEGATION_STATUSES] },
        deletedAt: null,
      },
      select: { vehicleId: true },
      distinct: ['vehicleId'],
    });
    return new Set(rows.map((r) => r.vehicleId));
  }

  /**
   * Set of vehicle ids holding a `w_trasie` (non-deleted) delegation — «auto w
   * trasie», strictly that status (docs/31 §3 п. 2: `zgloszony` / `gotowy` do
   * not count). The ONE read behind Kontrola A1 «Obsadzenie»
   * (`GET /opiekun/kontrola`) and the `GET /vehicles?inRoute=` drill-down, so a
   * comparison cell and its vehicle list agree. One query for the whole id set;
   * an empty input returns an empty set with no query.
   */
  async vehicleIdsInRoute(vehicleIds: readonly string[]): Promise<Set<string>> {
    if (vehicleIds.length === 0) return new Set();
    const rows = await this.prisma.tx.delegation.findMany({
      where: {
        vehicleId: { in: [...new Set(vehicleIds)] },
        status: PrismaDelegationStatus.w_trasie,
        deletedAt: null,
      },
      select: { vehicleId: true },
      distinct: ['vehicleId'],
    });
    return new Set(rows.map((r) => r.vehicleId));
  }

  /**
   * Vehicles «w wyjeździe» on day `day` (docs/34 §2, decisions 6, 15) — the
   * «0 km → drove 0 / idle» and «jeździ poza wyjazdem» rule of the Frame
   * import. A live delegation in status `w_trasie` or `zjechal` (never
   * `zgloszony` / `gotowy` / `anulowany`) whose ACTUAL departure is on or
   * before `day` and whose actual return is on or after it — or, still
   * `w_trasie`, has no return yet. Departure and return days count
   * (inclusive).
   *
   * `day` is the calendar day at 00:00Z. `actualDepartureAt` /
   * `actualReturnAt` are Warsaw wall-clock LABELLED UTC (docs/19 #16), so
   * their calendar day is the raw UTC date part and the comparison with
   * `[day, day + 1)` needs no zone conversion. A delegation without an actual
   * departure never counts. One query for the whole id set; empty → no query.
   */
  async vehicleIdsOnTripOnDay(
    vehicleIds: readonly string[],
    day: Date,
  ): Promise<Set<string>> {
    if (vehicleIds.length === 0) return new Set();
    const nextDay = new Date(day.getTime() + DAY_MS);
    const rows = await this.prisma.tx.delegation.findMany({
      where: {
        vehicleId: { in: [...new Set(vehicleIds)] },
        deletedAt: null,
        status: { in: [PrismaDelegationStatus.w_trasie, PrismaDelegationStatus.zjechal] },
        actualDepartureAt: { lt: nextDay },
        OR: [
          { actualReturnAt: { gte: day } },
          { actualReturnAt: null, status: PrismaDelegationStatus.w_trasie },
        ],
      },
      select: { vehicleId: true },
      distinct: ['vehicleId'],
    });
    return new Set(rows.map((r) => r.vehicleId));
  }

  /**
   * `max(actualReturnAt)` per vehicle over its zjechał, non-deleted delegations
   * — one grouped query for the whole id set (same shape as the watchdog's
   * `_latestZjechalReturnByVehicle`). Vehicles that never returned are simply
   * absent from the result map.
   *
   * Values are returned RAW: a Warsaw wall-clock labelled UTC (docs/19 #16)
   * whose calendar date is its raw date part. Do not reduce them here — shared
   * `computeVehicleLifecycleStatus` does it with `startOfWallClockDayUtc`.
   */
  private async _latestZjechalReturnByVehicle(
    vehicleIds: string[],
  ): Promise<Map<string, Date>> {
    const groups = await this.prisma.tx.delegation.groupBy({
      by: ['vehicleId'],
      where: {
        vehicleId: { in: vehicleIds },
        status: PrismaDelegationStatus.zjechal,
        deletedAt: null,
        actualReturnAt: { not: null },
      },
      _max: { actualReturnAt: true },
    });
    const map = new Map<string, Date>();
    for (const g of groups) {
      if (g._max.actualReturnAt) map.set(g.vehicleId, g._max.actualReturnAt);
    }
    return map;
  }
}
