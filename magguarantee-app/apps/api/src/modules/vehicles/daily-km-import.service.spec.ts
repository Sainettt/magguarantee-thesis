// DailyKmImportService (docs/34 stage 4) over an in-memory board: the whole
// preview / import pipeline on synthetic Frame reports — parse, match, «w
// wyjeździe», the §4 rules, re-import, manual conflicts with and without
// «Nadpisz», lastDroveAt, the audit metadata, the lock-before-read order.

import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';

import { businessTodayIso, type FrameImportBody } from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit/audit-context';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { GpsDevicesRepository } from '../gps-devices/gps-devices.repository';
import type { DailyKmImportRepository, LastDayImport } from './daily-km-import.repository';
import type { CellValue, DayCell, FleetVehicle, MountedDevice } from './daily-km-import.rules';
import { DailyKmImportService, type FrameImportUpload } from './daily-km-import.service';
import {
  FIXTURE_DAY,
  fixturePeriod,
  frameReportXlsx,
  type FrameFixtureRow,
} from './frame-report/testing/xlsx-fixture';
import type { VehicleDelegationStatusRepository } from './vehicle-delegation-status.repository';

const IMPORTER = makeAuthUser('weryfikator', { sub: 'u-wer', name: 'Wera Testowa' });

const V = {
  a: 'aaaaaaaa-0000-4000-8000-000000000001',
  b: 'aaaaaaaa-0000-4000-8000-000000000002',
  c: 'aaaaaaaa-0000-4000-8000-000000000003',
  d: 'aaaaaaaa-0000-4000-8000-000000000004',
  off: 'aaaaaaaa-0000-4000-8000-000000000005',
  plate: 'aaaaaaaa-0000-4000-8000-000000000006',
};

const FLEET: FleetVehicle[] = [
  { id: V.a, plateNumber: 'TST1001', sideNumber: '117', active: true, deleted: false, carrier: { id: 'car-1', name: 'Trans Test' } },
  { id: V.b, plateNumber: 'TST1002', sideNumber: null, active: true, deleted: false, carrier: null },
  { id: V.c, plateNumber: 'TST1003', sideNumber: '204', active: true, deleted: false, carrier: null },
  { id: V.d, plateNumber: 'TST1004', sideNumber: null, active: true, deleted: false, carrier: null },
  { id: V.off, plateNumber: 'TST1005', sideNumber: null, active: false, deleted: false, carrier: null },
  { id: V.plate, plateNumber: 'PY 9999X', sideNumber: null, active: true, deleted: false, carrier: null },
];

const DEVICES: MountedDevice[] = [
  { number: 'MOB901', vehicleId: V.a },
  { number: 'MOB902', vehicleId: V.b },
  { number: 'MOB903', vehicleId: V.c },
  { number: 'MOB904', vehicleId: V.d },
  { number: 'MOB905', vehicleId: V.off },
];

/** In-memory `vehicle_daily_km` of ONE day + `lastDroveAt`, with the repository's contract. */
class FakeBoard {
  readonly cells = new Map<string, DayCell>();
  readonly lastDroveAt = new Map<string, Date | null>();
  readonly calls: string[] = [];
  /** Vehicles a "concurrent manual edit" inserted first — the import's INSERT skips them. */
  readonly raceInserted = new Set<string>();
  last: LastDayImport | null = null;
  private seq = 0;

  seed(vehicleId: string, source: DayCell['source'], value: CellValue): void {
    this.cells.set(vehicleId, { id: `cell-${vehicleId}`, vehicleId, source, ...value });
  }

  readonly repo = {
    lockDay: jest.fn(async (date: string) => {
      this.calls.push(`lock ${date}`);
    }),
    listFleet: jest.fn(async () => FLEET),
    listCellsForDay: jest.fn(async (ids: readonly string[], date: string, lock: boolean) => {
      this.calls.push(`cells ${date} lock=${lock}`);
      return [...this.cells.values()].filter((c) => ids.includes(c.vehicleId));
    }),
    insertCells: jest.fn(async (cells: ReadonlyArray<CellValue & { vehicleId: string }>, _day: Date, by: string) => {
      const inserted = new Set<string>();
      for (const c of cells) {
        if (this.raceInserted.has(c.vehicleId)) continue;
        this.seq += 1;
        this.cells.set(c.vehicleId, { id: `new-${this.seq}`, vehicleId: c.vehicleId, state: c.state, km: c.km, source: 'gps_import' });
        inserted.add(c.vehicleId);
      }
      this.calls.push(`insert by ${by}`);
      return inserted;
    }),
    updateCells: jest.fn(async (cells: ReadonlyArray<CellValue & { id: string }>, by: string) => {
      const updated = new Set<string>();
      for (const c of cells) {
        const row = [...this.cells.values()].find((r) => r.id === c.id);
        if (!row) continue;
        this.cells.set(row.vehicleId, { ...row, state: c.state, km: c.km, source: 'gps_import' });
        updated.add(row.vehicleId);
      }
      this.calls.push(`update by ${by}`);
      return updated;
    }),
    bumpLastDroveAt: jest.fn(async (ids: readonly string[], day: Date) => {
      let n = 0;
      for (const id of ids) {
        const cur = this.lastDroveAt.get(id) ?? null;
        if (cur === null || cur < day) {
          this.lastDroveAt.set(id, day);
          n += 1;
        }
      }
      return n;
    }),
    findLastImport: jest.fn(async (_date: string) => this.last),
  };
}

function setup(opts: { onTrip?: string[] } = {}) {
  const board = new FakeBoard();
  const devices = { listMountedNumbers: jest.fn(async () => DEVICES) };
  const trips = { vehicleIdsOnTripOnDay: jest.fn(async (_ids: readonly string[], _day: Date) => new Set(opts.onTrip ?? [])) };
  const service = new DailyKmImportService(
    board.repo as unknown as DailyKmImportRepository,
    devices as unknown as GpsDevicesRepository,
    trips as unknown as VehicleDelegationStatusRepository,
  );
  return { board, devices, trips, service };
}

function upload(rows: readonly FrameFixtureRow[], period?: string): FrameImportUpload {
  return { originalname: 'raport_eksploatacji_pojazdow.xlsx', buffer: frameReportXlsx({ rows, period }) };
}

const NO_OVERWRITE: FrameImportBody = { overwriteVehicleIds: [] };

async function audited<T>(fn: () => Promise<T>): Promise<{ result: T; store: AuditContextStore }> {
  const store: AuditContextStore = { actor: 'system', ipAddress: null };
  const result = await AuditContext.run(store, fn);
  return { result, store };
}

function codeOf(err: unknown): unknown {
  return ((err as UnprocessableEntityException).getResponse() as { extensions?: { code?: unknown } }).extensions
    ?.code;
}

// The §4 file: one row per case.
const REPORT: FrameFixtureRow[] = [
  { number: 'MOB901', km: 632.7 }, // a: km > 0, in a trip
  { number: 'mob 902', km: 410.2 }, // b: km > 0, NOT in a trip → outsideTrip
  { number: 'MOB903', km: 0 }, // c: 0, in a trip → drove 0
  { number: 'MOB904', km: 0 }, // d: 0, no trip → idle
  { number: 'PY9999X', km: '---' }, // plate fallback, no data
  { number: 'MOB905', km: 300 }, // disabled vehicle → skipped
  { number: 'MOB999', km: 12 }, // unknown → not found
];

describe('DailyKmImportService.preview', () => {
  it('returns the day, the seven counters and one row per matched vehicle, reading nothing locked', async () => {
    const { board, service, trips } = setup({ onTrip: [V.a, V.c] });
    const preview = await service.preview(upload(REPORT));

    expect(preview.date).toBe(FIXTURE_DAY);
    expect(preview.fileRows).toBe(7);
    expect(preview.alreadyImported).toBeNull();
    expect(preview.summary).toEqual({ km: 2, zeroKm: 1, idle: 1, noData: 1, notFound: 1, skipped: 1, conflicts: 0 });
    expect(preview.rows.map((r) => [r.vehicle.id, r.write, r.outsideTrip, r.matchedByPlate])).toEqual([
      [V.a, { state: 'drove', km: 632.7 }, false, false],
      [V.b, { state: 'drove', km: 410.2 }, true, false],
      [V.c, { state: 'drove', km: 0 }, false, false],
      [V.d, { state: 'idle', km: null }, false, false],
      [V.plate, null, false, true],
    ]);
    expect(preview.rows[0]?.vehicle).toEqual({
      id: V.a,
      plateNumber: 'TST1001',
      sideNumber: '117',
      carrier: { id: 'car-1', name: 'Trans Test' },
    });
    expect(preview.unmatched).toEqual([{ number: 'MOB999', km: 12, reason: 'notFound' }]);
    expect(preview.skipped).toEqual([
      { vehicle: expect.objectContaining({ id: V.off }), number: 'MOB905', km: 300, reason: 'inactive' },
    ]);

    expect(trips.vehicleIdsOnTripOnDay).toHaveBeenCalledWith(
      [V.a, V.b, V.c, V.d, V.plate],
      new Date(`${FIXTURE_DAY}T00:00:00.000Z`),
    );
    expect(board.calls).toEqual([`cells ${FIXTURE_DAY} lock=false`]);
    expect(board.repo.lockDay).not.toHaveBeenCalled();
    expect(board.repo.insertCells).not.toHaveBeenCalled();
  });

  it('shows the current cell, unchanged and conflicts, and the previous import', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    board.seed(V.a, 'manual', { state: 'drove', km: 580 });
    board.seed(V.c, 'manual', { state: 'drove', km: 0 });
    board.seed(V.d, 'gps_import', { state: 'drove', km: 5 });
    board.last = { at: new Date('2026-11-06T14:12:00.000Z'), by: { id: 'u-anna', name: 'Anna Testowa' } };

    const preview = await service.preview(upload(REPORT));
    const byVehicle = new Map(preview.rows.map((r) => [r.vehicle.id, r]));
    expect(byVehicle.get(V.a)).toMatchObject({
      current: { state: 'drove', km: 580, source: 'manual' },
      conflict: true,
      unchanged: false,
    });
    expect(byVehicle.get(V.c)).toMatchObject({ unchanged: true, conflict: false });
    expect(byVehicle.get(V.d)).toMatchObject({ current: { source: 'gps_import' }, conflict: false, unchanged: false });
    expect(preview.summary.conflicts).toBe(1);
    expect(preview.alreadyImported).toEqual({
      at: '2026-11-06T14:12:00.000Z',
      by: { id: 'u-anna', name: 'Anna Testowa' },
    });
  });

  it('refuses a missing file (400) and the 422 cases before touching the database', async () => {
    const { board, service } = setup();
    await expect(service.preview(undefined)).rejects.toBeInstanceOf(BadRequestException);

    const today = businessTodayIso();
    const cases: Array<[FrameImportUpload, string]> = [
      [{ originalname: 'x.xlsx', buffer: Buffer.from('not a zip') }, 'FRAME_IMPORT_NOT_XLSX'],
      [upload(REPORT, fixturePeriod('2026-11-02', '2026-11-08')), 'FRAME_IMPORT_MULTI_DAY'],
      [upload(REPORT, fixturePeriod(today)), 'FRAME_IMPORT_NOT_PAST'],
      [upload([{ number: 'MOB901', km: '---' }]), 'FRAME_IMPORT_NO_DATA'],
    ];
    for (const [file, code] of cases) {
      const err = await service.preview(file).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(codeOf(err)).toBe(code);
    }
    expect(board.repo.listFleet).not.toHaveBeenCalled();
  });
});

describe('DailyKmImportService.import', () => {
  it('locks the day before reading, reads the cells FOR UPDATE, writes in batches as the importer', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    const { result } = await audited(() => service.import(IMPORTER, upload(REPORT), NO_OVERWRITE));

    expect(result).toEqual({ date: FIXTURE_DAY, written: 4, skipped: 1, conflictsKept: 0 });
    expect(board.calls).toEqual([
      `lock ${FIXTURE_DAY}`,
      `cells ${FIXTURE_DAY} lock=true`,
      'insert by u-wer',
      'update by u-wer',
    ]);
    expect(board.repo.insertCells).toHaveBeenCalledTimes(1);
    expect(board.repo.updateCells).toHaveBeenCalledTimes(1);
    expect([...board.cells.values()].map((c) => [c.vehicleId, c.state, c.km, c.source])).toEqual([
      [V.a, 'drove', 632.7, 'gps_import'],
      [V.b, 'drove', 410.2, 'gps_import'],
      [V.c, 'drove', 0, 'gps_import'],
      [V.d, 'idle', null, 'gps_import'],
    ]);
  });

  it('lastDroveAt: only drove km > 0 vehicles, one call, never backwards', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    board.lastDroveAt.set(V.a, new Date('2026-11-07T00:00:00.000Z')); // later than the report day
    board.lastDroveAt.set(V.b, new Date('2026-11-01T00:00:00.000Z'));

    await audited(() => service.import(IMPORTER, upload(REPORT), NO_OVERWRITE));

    const day = new Date(`${FIXTURE_DAY}T00:00:00.000Z`);
    expect(board.repo.bumpLastDroveAt).toHaveBeenCalledTimes(1);
    expect(board.repo.bumpLastDroveAt).toHaveBeenCalledWith([V.a, V.b], day);
    expect(board.lastDroveAt.get(V.a)).toEqual(new Date('2026-11-07T00:00:00.000Z'));
    expect(board.lastDroveAt.get(V.b)).toEqual(day);
    expect(board.lastDroveAt.has(V.c)).toBe(false); // drove 0
    expect(board.lastDroveAt.has(V.d)).toBe(false); // idle
  });

  it('re-import of the same day overwrites gps_import cells without asking; same values are not rewritten', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    await audited(() => service.import(IMPORTER, upload(REPORT), NO_OVERWRITE));
    board.repo.insertCells.mockClear();
    board.repo.updateCells.mockClear();

    const corrected = REPORT.map((r) => (r.number === 'MOB901' ? { ...r, km: 640.1 } : r));
    const { result } = await audited(() => service.import(IMPORTER, upload(corrected), NO_OVERWRITE));

    expect(result).toEqual({ date: FIXTURE_DAY, written: 1, skipped: 1, conflictsKept: 0 });
    expect(board.repo.insertCells).toHaveBeenCalledWith([], expect.any(Date), 'u-wer');
    expect(board.repo.updateCells).toHaveBeenCalledWith(
      [{ id: board.cells.get(V.a)?.id, state: 'drove', km: 640.1 }],
      'u-wer',
    );
    expect(board.cells.get(V.a)?.km).toBe(640.1);
  });

  it('manual conflict WITHOUT «Nadpisz»: kept and counted', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    board.seed(V.a, 'manual', { state: 'drove', km: 580 });

    const { result } = await audited(() => service.import(IMPORTER, upload(REPORT), NO_OVERWRITE));

    expect(result).toMatchObject({ written: 3, conflictsKept: 1 });
    expect(board.cells.get(V.a)).toMatchObject({ km: 580, source: 'manual' });
  });

  it('manual conflict WITH «Nadpisz»: overwritten, becomes gps_import', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    board.seed(V.a, 'manual', { state: 'drove', km: 580 });

    const { result } = await audited(() =>
      service.import(IMPORTER, upload(REPORT), { overwriteVehicleIds: [V.a, V.off] }),
    );

    expect(result).toMatchObject({ written: 4, conflictsKept: 0, skipped: 1 });
    expect(board.cells.get(V.a)).toMatchObject({ km: 632.7, source: 'gps_import' });
    // A disabled vehicle in the list changes nothing — it is still skipped.
    expect(board.cells.has(V.off)).toBe(false);
  });

  it('a manual cell with the same value stays manual (unchanged, not rewritten)', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    board.seed(V.a, 'manual', { state: 'drove', km: 632.7 });

    const { result } = await audited(() => service.import(IMPORTER, upload(REPORT), NO_OVERWRITE));

    expect(result.written).toBe(3);
    expect(board.cells.get(V.a)?.source).toBe('manual');
  });

  it('«---» rows and unmatched rows never write; «---» leaves an existing cell alone', async () => {
    const { board, service } = setup();
    board.seed(V.plate, 'manual', { state: 'drove', km: 77 });
    await audited(() => service.import(IMPORTER, upload(REPORT), NO_OVERWRITE));
    expect(board.cells.get(V.plate)).toMatchObject({ km: 77, source: 'manual' });
  });

  it('a cell inserted concurrently by hand is not counted, not audited, not bumped', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    board.raceInserted.add(V.a);

    const { result, store } = await audited(() => service.import(IMPORTER, upload(REPORT), NO_OVERWRITE));

    expect(result.written).toBe(3);
    expect(board.repo.bumpLastDroveAt).toHaveBeenCalledWith([V.b], expect.any(Date));
    const changes = (store.metadata?.changes ?? []) as Array<{ vehicleId: string }>;
    expect(changes.map((c) => c.vehicleId)).not.toContain(V.a);
  });

  it('one audit metadata block: date, file name, counters and the change list (before → after)', async () => {
    const { board, service } = setup({ onTrip: [V.a, V.c] });
    board.seed(V.d, 'gps_import', { state: 'drove', km: 5 });
    board.seed(V.a, 'manual', { state: 'drove', km: 580 });

    const file = upload(REPORT);
    file.originalname = 'raport\r\n2026-11-05.xlsx';
    const { store } = await audited(() => service.import(IMPORTER, file, NO_OVERWRITE));

    expect(store.metadata).toMatchObject({
      date: FIXTURE_DAY,
      fileName: 'raport__2026-11-05.xlsx',
      counters: {
        fileRows: 7,
        km: 2,
        zeroKm: 1,
        idle: 1,
        noData: 1,
        notFound: 1,
        skipped: 1,
        conflicts: 1,
        written: 3,
        created: 2,
        updated: 1,
        unchanged: 0,
        conflictsKept: 1,
        conflictsOverwritten: 0,
      },
    });
    expect(store.metadata?.changes).toEqual([
      { vehicleId: V.b, plateNumber: 'TST1002', sideNumber: null, before: null, after: { state: 'drove', km: 410.2 } },
      { vehicleId: V.c, plateNumber: 'TST1003', sideNumber: '204', before: null, after: { state: 'drove', km: 0 } },
      {
        vehicleId: V.d,
        plateNumber: 'TST1004',
        sideNumber: null,
        before: { state: 'drove', km: 5, source: 'gps_import' },
        after: { state: 'idle', km: null },
      },
    ]);
  });

  it('a non-past day is refused before the lock (nothing written, nothing locked)', async () => {
    const { board, service } = setup();
    const err = await service
      .import(IMPORTER, upload(REPORT, fixturePeriod(businessTodayIso())), NO_OVERWRITE)
      .catch((e: unknown) => e);
    expect(codeOf(err)).toBe('FRAME_IMPORT_NOT_PAST');
    expect(board.repo.lockDay).not.toHaveBeenCalled();
    expect(board.repo.insertCells).not.toHaveBeenCalled();
  });

  it('a not-a-Frame workbook is refused (422 FRAME_IMPORT_NOT_FRAME)', async () => {
    const { service } = setup();
    const file: FrameImportUpload = {
      originalname: 'x.xlsx',
      buffer: frameReportXlsx({ rows: REPORT, numberHeader: 'Kierowca' }),
    };
    const err = await service.import(IMPORTER, file, NO_OVERWRITE).catch((e: unknown) => e);
    expect(codeOf(err)).toBe('FRAME_IMPORT_NOT_FRAME');
  });
});
