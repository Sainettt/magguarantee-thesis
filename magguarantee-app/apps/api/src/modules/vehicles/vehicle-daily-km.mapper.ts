// Daily-km rows → wire DTOs, with the low-km classification of docs/31 §5.2
// (2026-11-04). Pure: the service resolves the inputs (rows, guarantee days,
// threshold, audience) and these functions only shape them.
//
// docs/34 (2026-11-09): km is fractional (the repository already turned the
// Decimal into a number); the week's `kmSum` is rounded to 0.1. Every cell
// carries the row's provenance — `source` / `notedBy` / `updatedAt` (decision
// 23, «Źródło: …» in the web tooltip / editor) — with `notedBy` withheld from a
// carrier like the rest of the internal fields.

import {
  deriveVehicleMotionStatus,
  isLowKmDay,
  roundKm,
  type DailyKmExplanationDto,
  type VehicleDailyKmDto,
  type VehicleKmBoardItemDto,
  type VehicleKmCellDto,
} from '@magguarantee/shared';

import type { VehicleDailyKmRow } from './vehicle-daily-km.repository';
import type { DailyKmAudience } from './vehicle-daily-km.rules';
import type { VehicleBoardRow } from './vehicles.repository';

/**
 * What a read needs to classify its days:
 *  - `audience` — `carrier` gets `lowKm: false` / `explanation: null` always;
 *  - `threshold` — `AppConfig.km_low_threshold`, `null` for a carrier (not read);
 *  - `guaranteeDays` — `date → isGuaranteeDay` for every date of the read.
 */
export interface DailyKmClassification {
  audience: DailyKmAudience;
  threshold: number | null;
  guaranteeDays: ReadonlyMap<string, boolean>;
}

/** The three classification fields of one (vehicle, day). */
export interface DayMarks {
  guaranteeDay: boolean;
  lowKm: boolean;
  explanation: DailyKmExplanationDto | null;
}

/** Per-row flags the board computes outside the day cells. */
export interface BoardItemFlags {
  hasActiveDelegation: boolean;
  canExplain: boolean;
}

/** UTC-midnight `@db.Date` → `YYYY-MM-DD`. */
export function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The stored explanation as a DTO, or `null` when the day has none. */
export function toExplanationDto(row: VehicleDailyKmRow): DailyKmExplanationDto | null {
  if (row.explanation === null) return null;
  return {
    text: row.explanation,
    by: row.explainedBy,
    // The three columns are written together; `updatedAt` only guards a row
    // edited by hand in SQL.
    at: (row.explainedAt ?? row.updatedAt).toISOString(),
  };
}

/** `guaranteeDay` / `lowKm` / `explanation` of `date` (row absent = «nie sprawdzono»). */
export function classifyDay(
  date: string,
  row: VehicleDailyKmRow | undefined,
  cls: DailyKmClassification,
): DayMarks {
  const guaranteeDay = cls.guaranteeDays.get(date) ?? false;
  if (cls.audience === 'carrier' || cls.threshold === null) {
    return { guaranteeDay, lowKm: false, explanation: null };
  }
  return {
    guaranteeDay,
    lowKm: isLowKmDay({
      state: row?.state ?? null,
      km: row?.km ?? null,
      guaranteeDay,
      threshold: cls.threshold,
    }),
    explanation: row ? toExplanationDto(row) : null,
  };
}

/**
 * Who recorded the row, as the audience may see it: the user for staff, always
 * `null` for a carrier — the weryfikator's / importer's identity is internal
 * (docs/34 decision 23; same audience split as `lowKm` / `explanation`).
 */
export function notedByFor(
  row: VehicleDailyKmRow,
  audience: DailyKmClassification['audience'],
): VehicleDailyKmDto['notedBy'] {
  return audience === 'carrier' ? null : row.notedBy;
}

/** One stored row — `PUT …/daily-km`, `PUT …/explanation`, `GET …/daily-km`. */
export function toDailyKmDto(
  row: VehicleDailyKmRow,
  cls: DailyKmClassification,
): VehicleDailyKmDto {
  const date = toIsoDate(row.date);
  return {
    id: row.id,
    vehicleId: row.vehicleId,
    date,
    state: row.state,
    km: row.km,
    source: row.source,
    notedBy: notedByFor(row, cls.audience),
    notes: row.notes,
    updatedAt: row.updatedAt.toISOString(),
    ...classifyDay(date, row, cls),
  };
}

/**
 * One board day-cell: the mark (or its absence — all `null`), the row's
 * provenance (docs/34 decision 23) and the docs/31 classification.
 */
function toCellDto(
  date: string,
  row: VehicleDailyKmRow | undefined,
  cls: DailyKmClassification,
): VehicleKmCellDto {
  return {
    date,
    state: row?.state ?? null,
    km: row?.km ?? null,
    notes: row?.notes ?? null,
    source: row?.source ?? null,
    notedBy: row ? notedByFor(row, cls.audience) : null,
    updatedAt: row ? row.updatedAt.toISOString() : null,
    ...classifyDay(date, row, cls),
  };
}

/**
 * One board / report row: the chronological day-cells of `dates` (the
 * Monday-anchored window), the period km sum (Σ over `drove` cells, rounded
 * to 0.1 — fractional km, docs/34), the derived motion status (latest-by-date
 * row) and the docs/31 fields. `rows` are the vehicle's marks inside the
 * window, ascending by date. A past Sunday without a row («nie jeździ
 * (domyślnie)», docs/34 decision 21) is a web display rule only — it adds
 * nothing here and does not touch `motionStatus`.
 */
export function buildBoardItem(
  v: VehicleBoardRow,
  rows: readonly VehicleDailyKmRow[],
  dates: readonly string[],
  cls: DailyKmClassification,
  flags: BoardItemFlags,
): VehicleKmBoardItemDto {
  const byDate = new Map<string, VehicleDailyKmRow>();
  for (const r of rows) byDate.set(toIsoDate(r.date), r);

  let kmSum = 0;
  const cells: VehicleKmCellDto[] = dates.map((date) => {
    const row = byDate.get(date);
    // Fractional km — keep the running sum on the 0.1 grid (no float drift).
    if (row && row.state === 'drove' && row.km !== null) kmSum = roundKm(kmSum + row.km);
    return toCellDto(date, row, cls);
  });

  const latest = rows.length > 0 ? rows[rows.length - 1]! : null;
  return {
    id: v.id,
    plateNumber: v.plateNumber,
    sideNumber: v.sideNumber,
    carrier: v.carrier,
    opiekun: v.opiekun,
    planner: v.plannerName,
    plannerId: v.plannerId,
    createdAt: v.createdAt.toISOString(),
    cells,
    kmSum,
    motionStatus: deriveVehicleMotionStatus(latest ? latest.state : null),
    hasActiveDelegation: flags.hasActiveDelegation,
    canExplain: flags.canExplain,
  };
}

/** Groups daily-km rows by `vehicleId`, preserving the repo's ascending date order. */
export function groupByVehicle(
  rows: readonly VehicleDailyKmRow[],
): Map<string, VehicleDailyKmRow[]> {
  const out = new Map<string, VehicleDailyKmRow[]>();
  for (const r of rows) {
    const list = out.get(r.vehicleId);
    if (list) list.push(r);
    else out.set(r.vehicleId, [r]);
  }
  return out;
}
