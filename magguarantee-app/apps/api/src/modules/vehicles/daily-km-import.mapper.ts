import type {
  FrameImportCurrentCell,
  FrameImportPreviewDto,
  FrameImportRow,
  FrameImportVehicle,
} from '@magguarantee/shared';

import { DAILY_KM_IMPORT_FILE_NAME_MAX } from './daily-km-import.constants';
import type { LastDayImport } from './daily-km-import.repository';
import {
  summarizeImport,
  type CellWrite,
  type DayCell,
  type FleetVehicle,
  type ImportWrites,
  type PlannedRow,
  type SkippedRow,
  type UnmatchedRow,
} from './daily-km-import.rules';

/** Everything the service computed for one report — the preview and the import both start here. */
export interface ImportPlan {
  date: string;
  fileRows: number;
  rows: PlannedRow[];
  unmatched: UnmatchedRow[];
  skipped: SkippedRow[];
}

/** `POST /vehicles/daily-km/import/preview` body (shared `FrameImportPreviewSchema`). */
export function toPreviewDto(plan: ImportPlan, last: LastDayImport | null): FrameImportPreviewDto {
  return {
    date: plan.date,
    fileRows: plan.fileRows,
    alreadyImported: last ? { at: last.at.toISOString(), by: last.by } : null,
    summary: summarizeImport(plan.rows, plan.unmatched.length, plan.skipped.length),
    rows: plan.rows.map(toRowDto),
    unmatched: plan.unmatched.map((u) => ({ number: u.row.number, km: u.row.km, reason: u.reason })),
    skipped: plan.skipped.map((s) => ({
      vehicle: toVehicleDto(s.vehicle),
      number: s.row.number,
      km: s.row.km,
      reason: s.reason,
    })),
  };
}

function toRowDto(row: PlannedRow): FrameImportRow {
  return {
    vehicle: toVehicleDto(row.vehicle),
    number: row.number,
    matchedByPlate: row.matchedByPlate,
    fileKm: row.fileKm,
    write: row.write ? { state: row.write.state, km: row.write.km } : null,
    current: row.current ? toCurrentDto(row.current) : null,
    unchanged: row.unchanged,
    conflict: row.conflict,
    outsideTrip: row.outsideTrip,
  };
}

function toVehicleDto(v: FleetVehicle): FrameImportVehicle {
  return { id: v.id, plateNumber: v.plateNumber, sideNumber: v.sideNumber, carrier: v.carrier };
}

function toCurrentDto(cell: DayCell): FrameImportCurrentCell {
  return { state: cell.state, km: cell.km, source: cell.source };
}

/**
 * The business part of the `vehicle.importDailyKm` audit row (decision 22):
 * the day, the file name, the counters and every written cell
 * (vehicle, before → after). Merged into `audit_log.metadata` by the
 * interceptor; one row per import, none per cell.
 */
export function importAuditMetadata(args: {
  plan: ImportPlan;
  writes: ImportWrites;
  applied: readonly CellWrite[];
  fileName: string;
}): Record<string, unknown> {
  const { plan, writes, applied } = args;
  return {
    date: plan.date,
    fileName: sanitizeFileName(args.fileName),
    counters: {
      fileRows: plan.fileRows,
      ...summarizeImport(plan.rows, plan.unmatched.length, plan.skipped.length),
      written: applied.length,
      created: applied.filter((w) => w.before === null).length,
      updated: applied.filter((w) => w.before !== null).length,
      unchanged: writes.unchanged,
      conflictsKept: writes.conflictsKept,
      conflictsOverwritten: writes.conflictsOverwritten,
    },
    changes: applied.map((w) => ({
      vehicleId: w.vehicle.id,
      plateNumber: w.vehicle.plateNumber,
      sideNumber: w.vehicle.sideNumber,
      before: w.before ? toCurrentDto(w.before) : null,
      after: { state: w.value.state, km: w.value.km },
    })),
  };
}

/** The client's file name as display text only: no control characters, bounded. */
function sanitizeFileName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, '_').slice(0, DAILY_KM_IMPORT_FILE_NAME_MAX);
}
