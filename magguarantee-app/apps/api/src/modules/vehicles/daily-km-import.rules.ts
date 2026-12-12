import {
  normalizeFleetNumber,
  type FrameImportSkippedReason,
  type FrameImportSummary,
  type FrameImportUnmatchedReason,
  type VehicleDayState,
  type VehicleStatusSourceValue,
} from '@magguarantee/shared';

import type { FrameReportRow } from './frame-report/frame-report.parser';

// «Importuj z Frame» — the pure decisions (docs/34 §2, §4, decisions 2, 4, 5,
// 13–17). No IO: the service feeds in the report rows, the live mounted
// devices, the fleet, the «w wyjeździe» set and the current cells of the day.

/** A vehicle as matching needs it — live AND soft-deleted ones (for the `deleted` reason). */
export interface FleetVehicle {
  id: string;
  plateNumber: string;
  sideNumber: string | null;
  active: boolean;
  /** Soft-deleted (`deletedAt` set). */
  deleted: boolean;
  carrier: { id: string; name: string | null } | null;
}

/** A live registry device `uzywany` in a vehicle. */
export interface MountedDevice {
  number: string;
  vehicleId: string;
}

/** A cell value as the import writes it. */
export interface CellValue {
  state: VehicleDayState;
  /** `drove` → `0 … 999 999.9`; `idle` → `null`. */
  km: number | null;
}

/** An existing `vehicle_daily_km` row of the report day. */
export interface DayCell extends CellValue {
  id: string;
  vehicleId: string;
  source: VehicleStatusSourceValue;
}

export interface MatchedRow {
  row: FrameReportRow;
  vehicle: FleetVehicle;
  matchedByPlate: boolean;
}
export interface UnmatchedRow {
  row: FrameReportRow;
  reason: FrameImportUnmatchedReason;
}
export interface SkippedRow {
  row: FrameReportRow;
  vehicle: FleetVehicle;
  reason: FrameImportSkippedReason;
}
export interface RowMatches {
  matched: MatchedRow[];
  unmatched: UnmatchedRow[];
  skipped: SkippedRow[];
}

/** One matched row with the §4 decision (the preview row; `import` writes from it). */
export interface PlannedRow {
  vehicle: FleetVehicle;
  number: string;
  matchedByPlate: boolean;
  fileKm: number | null;
  /** What the import writes; `null` for «---». */
  write: CellValue | null;
  current: DayCell | null;
  /** `current` already equals `write` — nothing to write. */
  unchanged: boolean;
  /** A `manual` cell with another value — written only with «Nadpisz». */
  conflict: boolean;
  /** km > 0 without a trip that day — written, flagged (decision 5). */
  outsideTrip: boolean;
}

/** One cell the import writes. `before` — the row it overwrites, `null` for a new row. */
export interface CellWrite {
  vehicle: FleetVehicle;
  value: CellValue;
  before: DayCell | null;
}

export interface ImportWrites {
  creates: CellWrite[];
  updates: Array<CellWrite & { before: DayCell }>;
  unchanged: number;
  conflictsKept: number;
  conflictsOverwritten: number;
}

type Resolution =
  | { kind: 'hit'; vehicle: FleetVehicle; byPlate: boolean }
  | { kind: 'miss'; reason: FrameImportUnmatchedReason };

/**
 * Report rows → vehicles (decisions 2, 14). By the number of a live mounted
 * device first, then by the plate of a live vehicle — both compared without
 * case and spaces ({@link normalizeFleetNumber}). Then:
 *  - no match / several devices or live plates / only a deleted vehicle →
 *    `unmatched` (`notFound` / `ambiguous` / `deleted`);
 *  - several report rows on ONE vehicle → all of them `skipped`
 *    (`duplicate`) — there is no telling which km is right;
 *  - a disabled vehicle (`active = false`) → `skipped` (`inactive`).
 * A device belongs to the vehicle it is mounted in NOW (decision 14).
 * Order of the report is kept in every list.
 */
export function matchReportRows(
  rows: readonly FrameReportRow[],
  devices: readonly MountedDevice[],
  fleet: readonly FleetVehicle[],
): RowMatches {
  const resolve = resolver(devices, fleet);
  const resolved = rows.map((row) => ({ row, hit: resolve(row.number) }));
  const rowsPerVehicle = new Map<string, number>();
  for (const { hit } of resolved) {
    if (hit.kind === 'hit') {
      rowsPerVehicle.set(hit.vehicle.id, (rowsPerVehicle.get(hit.vehicle.id) ?? 0) + 1);
    }
  }
  const out: RowMatches = { matched: [], unmatched: [], skipped: [] };
  for (const { row, hit } of resolved) {
    if (hit.kind === 'miss') {
      out.unmatched.push({ row, reason: hit.reason });
    } else if ((rowsPerVehicle.get(hit.vehicle.id) ?? 0) > 1) {
      out.skipped.push({ row, vehicle: hit.vehicle, reason: 'duplicate' });
    } else if (!hit.vehicle.active) {
      out.skipped.push({ row, vehicle: hit.vehicle, reason: 'inactive' });
    } else {
      out.matched.push({ row, vehicle: hit.vehicle, matchedByPlate: hit.byPlate });
    }
  }
  return out;
}

function resolver(
  devices: readonly MountedDevice[],
  fleet: readonly FleetVehicle[],
): (number: string) => Resolution {
  const byId = new Map(fleet.map((v) => [v.id, v]));
  const byDevice = new Map<string, Set<string>>();
  for (const d of devices) {
    const key = normalizeFleetNumber(d.number);
    byDevice.set(key, (byDevice.get(key) ?? new Set<string>()).add(d.vehicleId));
  }
  const byPlate = new Map<string, FleetVehicle[]>();
  for (const v of fleet) {
    const key = normalizeFleetNumber(v.plateNumber);
    const same = byPlate.get(key);
    if (same) same.push(v);
    else byPlate.set(key, [v]);
  }

  return (number) => {
    const key = normalizeFleetNumber(number);
    if (key === '') return { kind: 'miss', reason: 'notFound' };
    const mounted = [...(byDevice.get(key) ?? [])];
    if (mounted.length > 1) return { kind: 'miss', reason: 'ambiguous' };
    if (mounted.length === 1) {
      const vehicle = byId.get(mounted[0] ?? '');
      return vehicle && !vehicle.deleted
        ? { kind: 'hit', vehicle, byPlate: false }
        : { kind: 'miss', reason: 'deleted' };
    }
    const plates = byPlate.get(key) ?? [];
    const live = plates.filter((v) => !v.deleted);
    if (live.length > 1) return { kind: 'miss', reason: 'ambiguous' };
    const [only] = live;
    if (only) return { kind: 'hit', vehicle: only, byPlate: true };
    return { kind: 'miss', reason: plates.length > 0 ? 'deleted' : 'notFound' };
  };
}

/**
 * The docs/34 §4 table for one matched row:
 *
 *   file   | w wyjeździe | write
 *   km > 0 | yes         | drove, km
 *   km > 0 | no          | drove, km + `outsideTrip` (decision 5)
 *   0      | yes         | drove, 0
 *   0      | no          | idle
 *   «---»  | —           | nothing (decision 16)
 *
 * Against the existing cell (decisions 4, 13): the same value (state and km
 * to 0.1) → `unchanged`, whatever its source; a different `manual` value →
 * `conflict` (written only with «Nadpisz»); a `gps_import` / `gps` value →
 * overwritten.
 */
export function planImportRow(
  match: MatchedRow,
  onTrip: boolean,
  current: DayCell | null,
): PlannedRow {
  const fileKm = match.row.km;
  const write = cellFromReport(fileKm, onTrip);
  const unchanged = write !== null && current !== null && sameCell(current, write);
  const conflict = write !== null && current !== null && !unchanged && current.source === 'manual';
  return {
    vehicle: match.vehicle,
    number: match.row.number,
    matchedByPlate: match.matchedByPlate,
    fileKm,
    write,
    current,
    unchanged,
    conflict,
    outsideTrip: fileKm !== null && fileKm > 0 && !onTrip,
  };
}

function cellFromReport(km: number | null, onTrip: boolean): CellValue | null {
  if (km === null) return null;
  if (km > 0) return { state: 'drove', km };
  return onTrip ? { state: 'drove', km: 0 } : { state: 'idle', km: null };
}

function sameCell(a: CellValue, b: CellValue): boolean {
  if (a.state !== b.state) return false;
  if (a.km === null || b.km === null) return a.km === b.km;
  return Math.round(a.km * 10) === Math.round(b.km * 10);
}

/**
 * The seven counters (docs/34 §4): matched rows split by the file value —
 * km > 0 / 0 on a trip / 0 without one / «---» — plus the conflicts among
 * them, the unmatched and the skipped rows.
 */
export function summarizeImport(
  rows: readonly PlannedRow[],
  unmatched: number,
  skipped: number,
): FrameImportSummary {
  const summary: FrameImportSummary = {
    km: 0,
    zeroKm: 0,
    idle: 0,
    noData: 0,
    notFound: unmatched,
    skipped,
    conflicts: 0,
  };
  for (const row of rows) {
    if (row.write === null) summary.noData += 1;
    else if (row.write.state === 'idle') summary.idle += 1;
    else if ((row.write.km ?? 0) > 0) summary.km += 1;
    else summary.zeroKm += 1;
    if (row.conflict) summary.conflicts += 1;
  }
  return summary;
}

/**
 * What `import` writes: every row with a value that is not `unchanged`; a
 * `conflict` only when its vehicle is in `overwrite` (decision 4 — the
 * client's «Nadpisz»; ids of non-conflicts are irrelevant). A row without a
 * cell → create, else → update of that row.
 */
export function selectWrites(
  rows: readonly PlannedRow[],
  overwrite: ReadonlySet<string>,
): ImportWrites {
  const out: ImportWrites = {
    creates: [],
    updates: [],
    unchanged: 0,
    conflictsKept: 0,
    conflictsOverwritten: 0,
  };
  for (const row of rows) {
    if (row.write === null) continue;
    if (row.unchanged) {
      out.unchanged += 1;
      continue;
    }
    if (row.conflict) {
      if (!overwrite.has(row.vehicle.id)) {
        out.conflictsKept += 1;
        continue;
      }
      out.conflictsOverwritten += 1;
    }
    if (row.current === null) out.creates.push({ vehicle: row.vehicle, value: row.write, before: null });
    else out.updates.push({ vehicle: row.vehicle, value: row.write, before: row.current });
  }
  return out;
}

/** Vehicles whose written value advances «ostatnio jeździło»: `drove` with km > 0 (decision 17). */
export function droveVehicleIds(writes: readonly CellWrite[]): string[] {
  return writes
    .filter((w) => w.value.state === 'drove' && (w.value.km ?? 0) > 0)
    .map((w) => w.vehicle.id);
}
