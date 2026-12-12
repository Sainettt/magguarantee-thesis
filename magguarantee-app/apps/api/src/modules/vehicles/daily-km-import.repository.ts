import { Injectable } from '@nestjs/common';

import { Prisma, VehicleStatusSource } from '@magguarantee/database';
import { VehicleDayStateSchema, VehicleStatusSourceSchema } from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';
import { DAILY_KM_IMPORT_AUDIT, DAILY_KM_IMPORT_LOCK_PREFIX } from './daily-km-import.constants';
import type { CellValue, DayCell, FleetVehicle } from './daily-km-import.rules';
import { kmToNumber, type DailyKmColumn } from './vehicle-daily-km.repository';

/** Who imported the day last, and when (docs/34 decision 8). */
export interface LastDayImport {
  at: Date;
  by: { id: string; name: string | null } | null;
}

const FLEET_SELECT = {
  id: true,
  plateNumber: true,
  sideNumber: true,
  active: true,
  deletedAt: true,
  carrier: { select: { id: true, user: { select: { name: true } } } },
} as const;

const PERSON_SELECT = { select: { id: true, login: true, name: true } } as const;

interface RawDayCell {
  id: string;
  vehicleId: string;
  state: string;
  km: DailyKmColumn;
  source: string;
}

/**
 * DB access of the Frame import (docs/34 §5, §7). Everything runs on
 * `prisma.tx`: in `POST …/import` that is the `@Audit` interactive transaction,
 * so the day lock, the row locks, the writes and the audit row commit together;
 * in the preview (not audited) it is the root client.
 *
 * Batched — a fixed number of statements per import, whatever the row count:
 * fleet, cells of the day, one INSERT, one UPDATE, one `lastDroveAt` UPDATE.
 * The planista's explanation columns and the weryfikator's `notes` are never
 * written here.
 */
@Injectable()
export class DailyKmImportRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Transaction-scoped advisory lock of the report day (released on commit /
   * rollback). Blocks while another import of the same day is running. Only
   * meaningful inside a transaction — the import route always has one.
   */
  async lockDay(dateIso: string): Promise<void> {
    const key = `${DAILY_KM_IMPORT_LOCK_PREFIX}${dateIso}`;
    await this.prisma.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  /**
   * Every vehicle, soft-deleted ones included — the plate fallback tells
   * «deleted» from «not found». Two reads: the live fleet (the soft-delete
   * extension adds `deletedAt: null`) and the soft-deleted rows (an explicit
   * `deletedAt` filter, which the extension leaves alone) — live rows first.
   * Written while the `INCLUDE_SOFT_DELETED` flag did not work on reads
   * (fixed 2026-11-09, docs/19 §17); kept as is. A few hundred rows: id,
   * plate, side number, flags, carrier.
   */
  async listFleet(): Promise<FleetVehicle[]> {
    const live = await this.prisma.tx.vehicle.findMany({ select: FLEET_SELECT });
    const deleted = await this.prisma.tx.vehicle.findMany({
      where: { deletedAt: { not: null } },
      select: FLEET_SELECT,
    });
    return [...live, ...deleted].map((r) => ({
      id: r.id,
      plateNumber: r.plateNumber,
      sideNumber: r.sideNumber,
      active: r.active,
      deleted: r.deletedAt !== null,
      carrier: r.carrier ? { id: r.carrier.id, name: r.carrier.user?.name ?? null } : null,
    }));
  }

  /**
   * The existing cells of `dateIso` for these vehicles, one query. With
   * `lockRows` the rows are `SELECT … FOR UPDATE`-locked, so a concurrent
   * manual edit / clear of one of them waits for the import to commit and the
   * values the import decided on cannot change under it. `date` is passed as
   * text and cast (`@db.Date`, no time-zone conversion).
   */
  async listCellsForDay(
    vehicleIds: readonly string[],
    dateIso: string,
    lockRows: boolean,
  ): Promise<DayCell[]> {
    if (vehicleIds.length === 0) return [];
    const rows = await this.prisma.tx.$queryRaw<RawDayCell[]>`
      SELECT "id", "vehicleId", "state"::text AS "state", "km", "source"::text AS "source"
        FROM "vehicle_daily_km"
       WHERE "date" = ${dateIso}::date
         AND "vehicleId" = ANY(${[...vehicleIds]}::uuid[])
      ${lockRows ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
    return rows.map((r) => ({
      id: r.id,
      vehicleId: r.vehicleId,
      state: VehicleDayStateSchema.parse(r.state),
      km: kmToNumber(r.km),
      source: VehicleStatusSourceSchema.parse(r.source),
    }));
  }

  /**
   * New cells, one `INSERT … ON CONFLICT DO NOTHING RETURNING` (Prisma
   * `createManyAndReturn` + `skipDuplicates`): `source = gps_import`,
   * `notedById` = the importer. Returns the vehicles actually inserted — a
   * cell a manual edit created meanwhile (a row the import could not lock
   * because it did not exist yet) is left as the person wrote it.
   */
  async insertCells(
    cells: ReadonlyArray<CellValue & { vehicleId: string }>,
    day: Date,
    notedById: string,
  ): Promise<Set<string>> {
    if (cells.length === 0) return new Set();
    const created = await this.prisma.tx.vehicleDailyKm.createManyAndReturn({
      data: cells.map((c) => ({
        vehicleId: c.vehicleId,
        date: day,
        state: c.state,
        km: c.km,
        source: VehicleStatusSource.gps_import,
        notedById,
      })),
      skipDuplicates: true,
      select: { vehicleId: true },
    });
    return new Set(created.map((r) => r.vehicleId));
  }

  /**
   * Overwrites existing cells (by id) in ONE `UPDATE … FROM unnest(…)`: `km`,
   * `state`, `source = gps_import`, `notedById`, `updatedAt` (UTC, like
   * Prisma's `@updatedAt`). `notes` and the explanation columns are kept.
   * km goes as text (`632.7`) and is cast to the DECIMAL(7,1) column — no
   * float on the way. Returns the vehicles of the rows updated.
   */
  async updateCells(
    cells: ReadonlyArray<CellValue & { id: string }>,
    notedById: string,
  ): Promise<Set<string>> {
    if (cells.length === 0) return new Set();
    const ids = cells.map((c) => c.id);
    const kms = cells.map((c) => (c.km === null ? null : c.km.toFixed(1)));
    const states = cells.map((c) => c.state);
    const rows = await this.prisma.tx.$queryRaw<Array<{ vehicleId: string }>>`
      UPDATE "vehicle_daily_km" AS d
         SET "km" = u."km"::numeric,
             "state" = u."state"::"VehicleDayState",
             "source" = 'gps_import'::"VehicleStatusSource",
             "notedById" = ${notedById}::uuid,
             "updatedAt" = (now() AT TIME ZONE 'UTC')
        FROM unnest(${ids}::uuid[], ${kms}::text[], ${states}::text[]) AS u("id", "km", "state")
       WHERE d."id" = u."id"
      RETURNING d."vehicleId"`;
    return new Set(rows.map((r) => r.vehicleId));
  }

  /**
   * `lastDroveAt = day` for these vehicles where it is empty or earlier — one
   * UPDATE, never moves it backwards (decision 17, docs/19 #11).
   */
  async bumpLastDroveAt(vehicleIds: readonly string[], day: Date): Promise<number> {
    if (vehicleIds.length === 0) return 0;
    const { count } = await this.prisma.tx.vehicle.updateMany({
      where: {
        id: { in: [...vehicleIds] },
        OR: [{ lastDroveAt: null }, { lastDroveAt: { lt: day } }],
      },
      data: { lastDroveAt: day },
    });
    return count;
  }

  /**
   * The last import of the day: the newest `vehicle.importDailyKm` audit row
   * with targetKey = the date (index `(targetType, targetKey)`); without one,
   * the newest `gps_import` cell of the day. `null` = never imported.
   */
  async findLastImport(dateIso: string): Promise<LastDayImport | null> {
    const audit = await this.prisma.tx.auditLog.findFirst({
      where: {
        action: DAILY_KM_IMPORT_AUDIT.action,
        targetType: DAILY_KM_IMPORT_AUDIT.targetType,
        targetKey: dateIso,
      },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, user: PERSON_SELECT },
    });
    if (audit) return { at: audit.createdAt, by: person(audit.user) };
    const cell = await this.prisma.tx.vehicleDailyKm.findFirst({
      where: {
        date: new Date(`${dateIso}T00:00:00.000Z`),
        source: VehicleStatusSource.gps_import,
      },
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true, notedBy: PERSON_SELECT },
    });
    return cell ? { at: cell.updatedAt, by: person(cell.notedBy) } : null;
  }
}

function person(
  user: { id: string; login: string; name: string | null } | null,
): LastDayImport['by'] {
  return user ? { id: user.id, name: user.name ?? user.login } : null;
}
