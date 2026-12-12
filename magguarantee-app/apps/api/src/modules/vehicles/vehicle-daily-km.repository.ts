import { Injectable } from '@nestjs/common';

import {
  VehicleDayState,
  VehicleStatusSource,
  type Prisma,
} from '@magguarantee/database';
import type { BoardDay } from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';

/**
 * Flat row shape for a single `VehicleDailyKm` entry, with the (optional)
 * `notedBy` user mini-reference resolved. `gps` rows (future Frame API) have a
 * null `notedBy`; `manual` and `gps_import` rows carry the user. `km` is null
 * for `idle` rows — and a plain JS number otherwise: the column is
 * DECIMAL(7,1) (fractional, docs/34), converted ONCE here
 * ({@link kmToNumber}), so services, mappers and audit snapshots never see a
 * Prisma `Decimal` (or its string JSON form).
 *
 * `explanation` / `explainedBy` / `explainedAt` — the planista's explanation
 * of the day (docs/31 §5.3), all null when none. `explainedBy` is null also
 * when the author was hard-deleted (FK `ON DELETE SET NULL`).
 */
export interface VehicleDailyKmRow {
  id: string;
  vehicleId: string;
  date: Date;
  km: number | null;
  state: VehicleDayState;
  source: VehicleStatusSource;
  notedById: string | null;
  notedBy: { id: string; name: string | null } | null;
  notes: string | null;
  explanation: string | null;
  explainedBy: { id: string; login: string; name: string | null } | null;
  explainedAt: Date | null;
  updatedAt: Date;
}

/** The three explanation columns, written and cleared together. */
export interface DailyKmExplanationWrite {
  text: string;
  byId: string;
  at: Date;
}

/**
 * Repository for the per-(vehicle, day) `VehicleDailyKm` upsert table
 * (`vehicle_daily_km`, `@@unique([vehicleId, date])`).
 *
 * Phase 7 REWORK (2026-06-12 #3): the weryfikator records each vehicle's daily
 * km. The table is NOT append-only — one row per (vehicle, day), written via
 * UPSERT (re-stamping a day overwrites the previous mark). It is not
 * soft-deleted, so no `deletedAt` filtering applies here.
 *
 * All reads/writes go through `prisma.tx` so an upsert that happens inside an
 * `@Audit`-opened interactive transaction (the daily-km PUT) enrols in that
 * same transaction and commits atomically with the audit row (and the mirrored
 * `Vehicle.lastDroveAt` bump for `drove`).
 */
@Injectable()
export class VehicleDailyKmRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * UPSERTs a single (vehicleId, date) mark. `source='manual'` always here;
   * GPS ingestion (future) lands elsewhere. On conflict the existing row's
   * `km` / `state` / `source` / `notedById` / `notes` are overwritten so a
   * re-stamp reflects the latest decision. `km` (a JS number, at most one
   * decimal — validated upstream) is written to the DECIMAL(7,1) column as is;
   * the returned row is the stored value read back.
   *
   * NEVER writes `explanation` / `explainedById` / `explainedAt` — neither on
   * create nor on update (docs/31 §5.3): the planista's explanation survives
   * the weryfikator's km / state edit. Only {@link setExplanation} writes them.
   */
  async upsert(data: {
    vehicleId: string;
    date: Date;
    km: number | null;
    state: VehicleDayState;
    source: VehicleStatusSource;
    notedById: string | null;
    notes: string | null;
  }): Promise<VehicleDailyKmRow> {
    const row = await this.prisma.tx.vehicleDailyKm.upsert({
      where: {
        vehicleId_date: { vehicleId: data.vehicleId, date: data.date },
      },
      create: {
        vehicleId: data.vehicleId,
        date: data.date,
        km: data.km,
        state: data.state,
        source: data.source,
        notedById: data.notedById,
        notes: data.notes,
      },
      update: {
        km: data.km,
        state: data.state,
        source: data.source,
        notedById: data.notedById,
        notes: data.notes,
      },
      include: this.includeShape(),
    });
    return this.flatten(row);
  }

  /**
   * Reads the single (vehicleId, date) mark, or `null` when the cell is «not
   * checked» (no row). Goes through `prisma.tx` so a read taken inside an
   * `@Audit`-opened interactive transaction (e.g. the pre-delete snapshot in
   * `clearDailyKm`) sees the same uncommitted state the subsequent mutation
   * acts on. Returns the flat `VehicleDailyKmRow` shape used everywhere else.
   */
  async findByVehicleDate(
    vehicleId: string,
    date: Date,
  ): Promise<VehicleDailyKmRow | null> {
    const row = await this.prisma.tx.vehicleDailyKm.findUnique({
      where: { vehicleId_date: { vehicleId, date } },
      include: this.includeShape(),
    });
    return row ? this.flatten(row) : null;
  }

  /**
   * Writes (or, with `null`, clears) the explanation of an EXISTING
   * (vehicleId, date) row — the three columns together (docs/31 §5.3). Touches
   * nothing else (not `km` / `state` / `notes` / `notedById`). Returns the
   * updated row, or `null` when there is no row for the day (the service turns
   * that into 422 `DAILY_KM_NOT_RECORDED`). `updateMany` + re-read so a row
   * that vanished meanwhile is a clean `null`, never a Prisma P2025. Goes
   * through `prisma.tx` — atomic with the route's `@Audit` row.
   */
  async setExplanation(
    vehicleId: string,
    date: Date,
    value: DailyKmExplanationWrite | null,
  ): Promise<VehicleDailyKmRow | null> {
    const { count } = await this.prisma.tx.vehicleDailyKm.updateMany({
      where: { vehicleId, date },
      data: {
        explanation: value?.text ?? null,
        explainedById: value?.byId ?? null,
        explainedAt: value?.at ?? null,
      },
    });
    if (count === 0) return null;
    return this.findByVehicleDate(vehicleId, date);
  }

  /**
   * Clears ONE (vehicleId, date) mark so the cell returns to «not checked»
   * (row absence). Uses `deleteMany` (not `delete`) so clearing an already-
   * absent cell is IDEMPOTENT — it returns `count: 0` without throwing
   * `P2025`, never a 404. Goes through `prisma.tx` so the delete enrols in the
   * `@Audit`-opened interactive transaction and commits atomically with the
   * audit row. Returns the number of rows removed (0 or 1).
   */
  async deleteByVehicleDate(vehicleId: string, date: Date): Promise<number> {
    const { count } = await this.prisma.tx.vehicleDailyKm.deleteMany({
      where: { vehicleId, date },
    });
    return count;
  }

  /**
   * Per-vehicle history (newest-first) bounded by an optional `[from, to)`
   * date window. Both bounds are half-open at the upper end so a `to` of the
   * same day is inclusive when the caller passes `to + 1 day` (the service
   * does); when `to` is omitted the upper bound is open.
   */
  async listByVehicle(
    vehicleId: string,
    from: Date | null,
    toExclusive: Date | null,
  ): Promise<VehicleDailyKmRow[]> {
    const dateFilter: Record<string, Date> = {};
    if (from) dateFilter.gte = from;
    if (toExclusive) dateFilter.lt = toExclusive;
    const rows = await this.prisma.tx.vehicleDailyKm.findMany({
      where: {
        vehicleId,
        ...(Object.keys(dateFilter).length > 0 ? { date: dateFilter } : {}),
      },
      include: this.includeShape(),
      orderBy: { date: 'desc' },
    });
    return rows.map((r) => this.flatten(r));
  }

  /**
   * Every daily-km row for a SET of vehicles within `[weekStart, weekEnd)`
   * (half-open). ONE query for the whole board — no N+1. Ordered by
   * `(vehicleId, date)` so the board builder can group cheaply. `notes` and
   * `state`/`km` are projected for cell rendering.
   */
  async listForWeek(
    vehicleIds: string[],
    weekStart: Date,
    weekEndExclusive: Date,
  ): Promise<VehicleDailyKmRow[]> {
    if (vehicleIds.length === 0) return [];
    const rows = await this.prisma.tx.vehicleDailyKm.findMany({
      where: {
        vehicleId: { in: vehicleIds },
        date: { gte: weekStart, lt: weekEndExclusive },
      },
      include: this.includeShape(),
      orderBy: [{ vehicleId: 'asc' }, { date: 'asc' }],
    });
    return rows.map((r) => this.flatten(r));
  }

  /**
   * Vehicle ids that have at least one `drove` row within `[weekStart, weekEnd)`
   * — the «only vehicles that actually drove» filter for the km-report. ONE
   * `groupBy` round-trip. Short-circuits on an empty candidate set.
   */
  async vehicleIdsWithDroveInWeek(
    vehicleIds: string[],
    weekStart: Date,
    weekEndExclusive: Date,
  ): Promise<Set<string>> {
    if (vehicleIds.length === 0) return new Set();
    const groups = await this.prisma.tx.vehicleDailyKm.groupBy({
      by: ['vehicleId'],
      where: {
        vehicleId: { in: vehicleIds },
        state: VehicleDayState.drove,
        date: { gte: weekStart, lt: weekEndExclusive },
      },
    });
    return new Set(groups.map((g) => g.vehicleId));
  }

  /**
   * `Σ km` over `drove` rows for ONE vehicle within `[from, toExclusive)`.
   * Returns 0 when no drove rows exist. Backs the claims' `verifierMileage`
   * (the board total over the weryfikator's actual window) and the legacy
   * bare-vehicle preview fallback. Summed by Postgres on NUMERIC (exact, one
   * decimal) and converted once — no float drift to round away.
   */
  async sumDroveKm(
    vehicleId: string,
    from: Date,
    toExclusive: Date,
  ): Promise<number> {
    const agg = await this.prisma.tx.vehicleDailyKm.aggregate({
      where: {
        vehicleId,
        state: VehicleDayState.drove,
        date: { gte: from, lt: toExclusive },
      },
      _sum: { km: true },
    });
    return kmToNumber(agg._sum.km) ?? 0;
  }

  /**
   * Every mark (`drove` AND `idle`) of ONE vehicle within `[from, toExclusive)`,
   * ascending, in the flat `BoardDay` shape the claim settlement consumes
   * (`settleClaim` in `@magguarantee/shared`). A mixed-period wniosek is paid on
   * these rows, and a day WITHOUT a row is a gap the settlement reports — so
   * `idle` rows must come back too (they are filled days with 0 km).
   *
   * `date` is a `@db.Date` column (UTC midnight), hence the plain ISO slice.
   * Goes through `prisma.tx` so a read inside the verification / decision
   * transaction sees the same snapshot the write acts on.
   */
  async listBoardDays(
    vehicleId: string,
    from: Date,
    toExclusive: Date,
  ): Promise<BoardDay[]> {
    const rows = await this.prisma.tx.vehicleDailyKm.findMany({
      where: { vehicleId, date: { gte: from, lt: toExclusive } },
      select: { date: true, state: true, km: true },
      orderBy: { date: 'asc' },
    });
    return rows.map((r) => ({
      date: r.date.toISOString().slice(0, 10),
      state: r.state,
      km: kmToNumber(r.km),
    }));
  }

  // ── helpers ──────────────────────────────────────────────

  private includeShape() {
    return {
      notedBy: { select: { id: true, name: true } },
      explainedBy: { select: { id: true, login: true, name: true } },
    } as const;
  }

  private flatten(row: DailyKmPrismaShape): VehicleDailyKmRow {
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      date: row.date,
      km: kmToNumber(row.km),
      state: row.state,
      source: row.source,
      notedById: row.notedById,
      notedBy: row.notedBy
        ? { id: row.notedBy.id, name: row.notedBy.name }
        : null,
      notes: row.notes,
      explanation: row.explanation,
      explainedBy: row.explainedBy
        ? {
            id: row.explainedBy.id,
            login: row.explainedBy.login,
            name: row.explainedBy.name,
          }
        : null,
      explainedAt: row.explainedAt,
      updatedAt: row.updatedAt,
    };
  }
}

/**
 * `vehicle_daily_km.km` as Prisma hands it out — a `Decimal` (DECIMAL(7,1),
 * docs/34) — or a plain number from a spec's fake client.
 */
export type DailyKmColumn = Prisma.Decimal | number | null;

/**
 * The ONE `Decimal → number` conversion of the daily-km column (docs/34 §7).
 * `Number(x)` rather than `x.toNumber()`, so spec fakes returning plain numbers
 * keep working. DECIMAL(7,1) holds at most 7 significant digits, so the
 * double is the stored value to the last digit and prints back the same
 * (`632.7`, `800`) — no Decimal string ever reaches a DTO or an audit row.
 */
export function kmToNumber(km: DailyKmColumn): number | null {
  return km === null ? null : Number(km);
}

interface DailyKmPrismaShape {
  id: string;
  vehicleId: string;
  date: Date;
  km: DailyKmColumn;
  state: VehicleDayState;
  source: VehicleStatusSource;
  notedById: string | null;
  notedBy?: { id: string; name: string | null } | null;
  notes: string | null;
  explanation: string | null;
  explainedBy?: { id: string; login: string; name: string | null } | null;
  explainedAt: Date | null;
  updatedAt: Date;
}
