import { BadRequestException, Injectable } from '@nestjs/common';

import {
  businessTodayIso,
  FRAME_IMPORT_FILE_FIELD,
  type FrameImportBody,
  type FrameImportPreviewDto,
  type FrameImportResultDto,
} from '@magguarantee/shared';

import { AuditContext } from '../../common/audit';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { GpsDevicesRepository } from '../gps-devices/gps-devices.repository';
import { DailyKmImportRepository } from './daily-km-import.repository';
import { importAuditMetadata, toPreviewDto, type ImportPlan } from './daily-km-import.mapper';
import {
  droveVehicleIds,
  matchReportRows,
  planImportRow,
  selectWrites,
  type CellWrite,
  type ImportWrites,
} from './daily-km-import.rules';
import {
  assertReportImportable,
  parseFrameReport,
  type FrameReport,
} from './frame-report/frame-report.parser';
import { VehicleDelegationStatusRepository } from './vehicle-delegation-status.repository';

/** The uploaded report as multer hands it over (memory storage). */
export interface FrameImportUpload {
  originalname: string;
  buffer: Buffer;
}

/**
 * «Importuj z Frame» on the km board (docs/34 stage 4; docs/13 «Vehicle
 * daily-km»): the weryfikator's one-day Frame report → the day's cells.
 *
 * `preview` and `import` run the SAME pipeline on the uploaded file —
 * parse → match → «w wyjeździe» → §4 rules against the current cells — and
 * nothing is kept between them (decision 12): `import` trusts the client only
 * for which conflicting manual cells it may overwrite.
 *
 * `import` runs inside the `@Audit` interactive transaction (the route sets a
 * longer timeout): the per-day advisory lock first, then the cells of the day
 * read `FOR UPDATE`, one INSERT, one UPDATE, one `lastDroveAt` UPDATE, and
 * the single `vehicle.importDailyKm` audit row with the change list — all or
 * nothing.
 */
@Injectable()
export class DailyKmImportService {
  constructor(
    private readonly repo: DailyKmImportRepository,
    private readonly devices: GpsDevicesRepository,
    private readonly delegationStatus: VehicleDelegationStatusRepository,
  ) {}

  /** What `import` would write now. Reads only — nothing is stored, the file neither. */
  async preview(file: FrameImportUpload | undefined): Promise<FrameImportPreviewDto> {
    const report = this._readReport(file);
    const plan = await this._plan(report, false);
    const last = await this.repo.findLastImport(report.date);
    return toPreviewDto(plan, last);
  }

  /**
   * Re-computes the plan under the day lock and writes it: rows without a
   * value, `unchanged` rows and un-ticked conflicts are left alone. `written`
   * counts the cells actually created / overwritten.
   */
  async import(
    user: AuthUser,
    file: FrameImportUpload | undefined,
    body: FrameImportBody,
  ): Promise<FrameImportResultDto> {
    const report = this._readReport(file);
    await this.repo.lockDay(report.date);
    const plan = await this._plan(report, true);
    const writes = selectWrites(plan.rows, new Set(body.overwriteVehicleIds));
    const applied = await this._persist(user, report.date, writes);
    AuditContext.setMetadata(
      importAuditMetadata({ plan, writes, applied, fileName: file?.originalname ?? '' }),
    );
    return {
      date: report.date,
      written: applied.length,
      skipped: plan.skipped.length,
      conflictsKept: writes.conflictsKept,
    };
  }

  // ── internals ────────────────────────────────────────────

  /** 400 without a file; 422 FRAME_IMPORT_* for an unusable report, a non-past day or no data. */
  private _readReport(file: FrameImportUpload | undefined): FrameReport {
    if (!file || !Buffer.isBuffer(file.buffer)) {
      throw new BadRequestException(`Brak pliku raportu (pole „${FRAME_IMPORT_FILE_FIELD}”).`);
    }
    const report = parseFrameReport(file.buffer);
    assertReportImportable(report, businessTodayIso());
    return report;
  }

  /**
   * Match the rows, read who was «w wyjeździe» that day and the day's current
   * cells (row-locked for the import), apply the §4 rules. Sequential reads:
   * inside the interactive transaction they share one connection anyway.
   */
  private async _plan(report: FrameReport, lockRows: boolean): Promise<ImportPlan> {
    const devices = await this.devices.listMountedNumbers();
    const fleet = await this.repo.listFleet();
    const matches = matchReportRows(report.rows, devices, fleet);
    const ids = matches.matched.map((m) => m.vehicle.id);
    const onTrip = await this.delegationStatus.vehicleIdsOnTripOnDay(ids, dayOf(report.date));
    const cells = await this.repo.listCellsForDay(ids, report.date, lockRows);
    const byVehicle = new Map(cells.map((c) => [c.vehicleId, c]));
    return {
      date: report.date,
      fileRows: report.rows.length,
      rows: matches.matched.map((m) =>
        planImportRow(m, onTrip.has(m.vehicle.id), byVehicle.get(m.vehicle.id) ?? null),
      ),
      unmatched: matches.unmatched,
      skipped: matches.skipped,
    };
  }

  /** The batched writes; returns the cells really written (a concurrent manual insert wins). */
  private async _persist(
    user: AuthUser,
    dateIso: string,
    writes: ImportWrites,
  ): Promise<CellWrite[]> {
    const day = dayOf(dateIso);
    const inserted = await this.repo.insertCells(
      writes.creates.map((w) => ({ vehicleId: w.vehicle.id, ...w.value })),
      day,
      user.sub,
    );
    const updated = await this.repo.updateCells(
      writes.updates.map((w) => ({ id: w.before.id, ...w.value })),
      user.sub,
    );
    const applied = [
      ...writes.creates.filter((w) => inserted.has(w.vehicle.id)),
      ...writes.updates.filter((w) => updated.has(w.vehicle.id)),
    ];
    await this.repo.bumpLastDroveAt(droveVehicleIds(applied), day);
    return applied;
  }
}

/** `YYYY-MM-DD` → that day at 00:00Z (the `@db.Date` / wall-clock-day convention). */
function dayOf(dateIso: string): Date {
  return new Date(`${dateIso}T00:00:00.000Z`);
}
