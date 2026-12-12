// The pure decisions of «Importuj z Frame» (docs/34 §2, §4; decisions 2, 4,
// 5, 13–17): matching report rows to vehicles, the §4 table, the cell rules
// against what is already on the board, the counters and what gets written.

import {
  droveVehicleIds,
  matchReportRows,
  planImportRow,
  selectWrites,
  summarizeImport,
  type DayCell,
  type FleetVehicle,
  type MatchedRow,
  type MountedDevice,
  type PlannedRow,
} from './daily-km-import.rules';
import type { FrameReportRow } from './frame-report/frame-report.parser';

function vehicle(id: string, plateNumber: string, extra: Partial<FleetVehicle> = {}): FleetVehicle {
  return { id, plateNumber, sideNumber: null, active: true, deleted: false, carrier: null, ...extra };
}

let rowNo = 10;
function row(number: string, km: number | null): FrameReportRow {
  rowNo += 1;
  return { rowNumber: rowNo, number, km };
}

function cell(source: DayCell['source'], state: DayCell['state'], km: number | null, vehicleId = 'v1'): DayCell {
  return { id: `c-${vehicleId}`, vehicleId, state, km, source };
}

const FLEET = [
  vehicle('v1', 'TST1001'),
  vehicle('v2', 'TST 1002'),
  vehicle('v3', 'TST1003', { active: false }),
  vehicle('v4', 'TST1004', { deleted: true }),
  vehicle('v5', 'DUP1'),
  vehicle('v6', 'dup 1'),
  vehicle('v7', 'TST1007'),
  vehicle('v8', 'TST1008'),
];
const DEVICES: MountedDevice[] = [
  { number: 'MOB901', vehicleId: 'v1' },
  { number: 'mob 902', vehicleId: 'v2' },
  { number: 'MOB903', vehicleId: 'v3' },
  { number: 'MOB960', vehicleId: 'v7' },
  { number: 'MOB 960', vehicleId: 'v8' },
];

describe('matchReportRows (decisions 2, 14)', () => {
  it('by the number of a live mounted device, ignoring case and spaces', () => {
    const m = matchReportRows([row('MOB901', 1), row('MOB902', 2), row(' Mob 901 ', 3)], DEVICES, FLEET);
    // MOB901 twice → both rows are a duplicate of v1.
    expect(m.matched.map((x) => [x.row.number, x.vehicle.id, x.matchedByPlate])).toEqual([['MOB902', 'v2', false]]);
    expect(m.skipped.map((x) => [x.row.number, x.reason])).toEqual([
      ['MOB901', 'duplicate'],
      [' Mob 901 ', 'duplicate'],
    ]);
  });

  it('falls back to the plate of a live vehicle (matchedByPlate)', () => {
    const m = matchReportRows([row('tst1002', 5), row('TST 1001', 6)], [], FLEET);
    expect(m.matched.map((x) => [x.vehicle.id, x.matchedByPlate])).toEqual([
      ['v2', true],
      ['v1', true],
    ]);
  });

  it('the device wins over a plate', () => {
    const fleet = [...FLEET, vehicle('v10', 'MOB901')];
    const m = matchReportRows([row('MOB901', 1)], DEVICES, fleet);
    expect(m.matched[0]?.vehicle.id).toBe('v1');
  });

  it('unknown number → notFound; a blank number → notFound', () => {
    const m = matchReportRows([row('MOB999', 7), row('   ', 1)], DEVICES, FLEET);
    expect(m.unmatched.map((u) => u.reason)).toEqual(['notFound', 'notFound']);
    expect(m.unmatched[0]?.row.km).toBe(7);
  });

  it('several devices (number equal after normalising) → ambiguous', () => {
    const m = matchReportRows([row('MOB960', 1)], DEVICES, FLEET);
    expect(m.unmatched.map((u) => u.reason)).toEqual(['ambiguous']);
  });

  it('several live vehicles with the plate (two carriers) → ambiguous', () => {
    const m = matchReportRows([row('DUP1', 1)], [], FLEET);
    expect(m.unmatched.map((u) => u.reason)).toEqual(['ambiguous']);
  });

  it('only a soft-deleted vehicle has the plate → deleted; a live one next to it wins', () => {
    expect(matchReportRows([row('TST1004', 1)], [], FLEET).unmatched.map((u) => u.reason)).toEqual(['deleted']);
    const fleet = [...FLEET, vehicle('v9', 'TST1004')];
    expect(matchReportRows([row('TST1004', 1)], [], fleet).matched[0]?.vehicle.id).toBe('v9');
  });

  it('a device mounted in a deleted / unknown vehicle → deleted', () => {
    const devices = [{ number: 'MOB904', vehicleId: 'v4' }, { number: 'MOB905', vehicleId: 'gone' }];
    const m = matchReportRows([row('MOB904', 1), row('MOB905', 1)], devices, FLEET);
    expect(m.unmatched.map((u) => u.reason)).toEqual(['deleted', 'deleted']);
  });

  it('a disabled vehicle → skipped (inactive), with the vehicle', () => {
    const m = matchReportRows([row('MOB903', 12.5)], DEVICES, FLEET);
    expect(m.skipped).toEqual([{ row: expect.objectContaining({ km: 12.5 }), vehicle: FLEET[2], reason: 'inactive' }]);
    expect(m.matched).toEqual([]);
  });

  it('a device row and a plate row of the same truck → both skipped (duplicate)', () => {
    const m = matchReportRows([row('MOB902', 100), row('TST1002', 101)], DEVICES, FLEET);
    expect(m.skipped.map((s) => [s.vehicle.id, s.reason])).toEqual([
      ['v2', 'duplicate'],
      ['v2', 'duplicate'],
    ]);
  });
});

describe('planImportRow — the docs/34 §4 table', () => {
  const m = (km: number | null): MatchedRow => ({ row: row('MOB901', km), vehicle: FLEET[0]!, matchedByPlate: false });

  it('km > 0, in a trip → drove km', () => {
    const p = planImportRow(m(632.7), true, null);
    expect(p).toMatchObject({ write: { state: 'drove', km: 632.7 }, outsideTrip: false, conflict: false, unchanged: false });
  });

  it('km > 0, no trip → drove km + outsideTrip (still written)', () => {
    expect(planImportRow(m(410.2), false, null)).toMatchObject({
      write: { state: 'drove', km: 410.2 },
      outsideTrip: true,
    });
  });

  it('0, in a trip → drove 0 (myfloat fault)', () => {
    expect(planImportRow(m(0), true, null)).toMatchObject({ write: { state: 'drove', km: 0 }, outsideTrip: false });
  });

  it('0, no trip → idle', () => {
    expect(planImportRow(m(0), false, null)).toMatchObject({ write: { state: 'idle', km: null }, outsideTrip: false });
  });

  it('«---» → nothing, whatever the trip and the cell', () => {
    for (const onTrip of [true, false]) {
      expect(planImportRow(m(null), onTrip, cell('manual', 'drove', 5))).toMatchObject({
        write: null,
        fileKm: null,
        unchanged: false,
        conflict: false,
        outsideTrip: false,
      });
    }
  });

  it('fractional km are kept as they are (0.1 grid)', () => {
    expect(planImportRow(m(0.1), true, null).write).toEqual({ state: 'drove', km: 0.1 });
  });
});

describe('planImportRow — against the existing cell (decisions 4, 13)', () => {
  const m: MatchedRow = { row: row('MOB901', 632.7), vehicle: FLEET[0]!, matchedByPlate: true };

  it('empty cell → written, carries matchedByPlate', () => {
    expect(planImportRow(m, true, null)).toMatchObject({ current: null, unchanged: false, conflict: false, matchedByPlate: true });
  });

  it('gps_import with another value → overwritten without asking', () => {
    expect(planImportRow(m, true, cell('gps_import', 'drove', 500))).toMatchObject({ unchanged: false, conflict: false });
  });

  it('gps (future API) with another value → overwritten too', () => {
    expect(planImportRow(m, true, cell('gps', 'idle', null))).toMatchObject({ unchanged: false, conflict: false });
  });

  it('manual with the same value → unchanged («bez zmian»)', () => {
    expect(planImportRow(m, true, cell('manual', 'drove', 632.7))).toMatchObject({ unchanged: true, conflict: false });
  });

  it('gps_import with the same value → unchanged (a re-import changes nothing)', () => {
    expect(planImportRow(m, true, cell('gps_import', 'drove', 632.7))).toMatchObject({ unchanged: true });
  });

  it('manual with another km → conflict', () => {
    expect(planImportRow(m, true, cell('manual', 'drove', 580))).toMatchObject({ unchanged: false, conflict: true });
  });

  it('manual idle vs report drove 0 (in a trip) → conflict; manual drove 0 vs report idle → conflict', () => {
    const zero: MatchedRow = { ...m, row: row('MOB901', 0) };
    expect(planImportRow(zero, true, cell('manual', 'idle', null)).conflict).toBe(true);
    expect(planImportRow(zero, false, cell('manual', 'drove', 0)).conflict).toBe(true);
    expect(planImportRow(zero, false, cell('manual', 'idle', null)).unchanged).toBe(true);
  });

  it('km compared on the 0.1 grid', () => {
    expect(planImportRow(m, true, cell('manual', 'drove', 632.70000000001)).unchanged).toBe(true);
    expect(planImportRow(m, true, cell('manual', 'drove', 632.8)).conflict).toBe(true);
  });
});

describe('summarizeImport — the seven counters', () => {
  it('splits matched rows by the file value; conflicts are a subset', () => {
    const v = FLEET[0]!;
    const plan = (km: number | null, onTrip: boolean, current: DayCell | null = null): PlannedRow =>
      planImportRow({ row: row('X', km), vehicle: v, matchedByPlate: false }, onTrip, current);
    const rows = [
      plan(632.7, true),
      plan(12, false),
      plan(0, true),
      plan(0, false),
      plan(0, false, cell('manual', 'drove', 3)),
      plan(null, true),
    ];
    expect(summarizeImport(rows, 2, 1)).toEqual({
      km: 2,
      zeroKm: 1,
      idle: 2,
      noData: 1,
      notFound: 2,
      skipped: 1,
      conflicts: 1,
    });
  });
});

describe('selectWrites — what import writes (decision 4)', () => {
  const plan = (id: string, km: number | null, current: DayCell | null): PlannedRow =>
    planImportRow({ row: row(id, km), vehicle: vehicle(id, id), matchedByPlate: false }, true, current);

  const rows = [
    plan('new', 500, null),
    plan('gpsOld', 500, cell('gps_import', 'drove', 400, 'gpsOld')),
    plan('same', 500, cell('manual', 'drove', 500, 'same')),
    plan('conflictA', 500, cell('manual', 'drove', 450, 'conflictA')),
    plan('conflictB', 0, cell('manual', 'drove', 450, 'conflictB')),
    plan('dash', null, cell('manual', 'drove', 450, 'dash')),
  ];

  it('without «Nadpisz»: creates the empty, overwrites gps_import, keeps manual conflicts', () => {
    const w = selectWrites(rows, new Set());
    expect(w.creates.map((c) => c.vehicle.id)).toEqual(['new']);
    expect(w.updates.map((c) => [c.vehicle.id, c.before.id])).toEqual([['gpsOld', 'c-gpsOld']]);
    expect(w).toMatchObject({ unchanged: 1, conflictsKept: 2, conflictsOverwritten: 0 });
  });

  it('«Nadpisz» on one conflict: only that one is overwritten; unrelated ids are ignored', () => {
    const w = selectWrites(rows, new Set(['conflictB', 'new', 'same', 'nobody']));
    expect(w.updates.map((c) => c.vehicle.id)).toEqual(['gpsOld', 'conflictB']);
    expect(w.updates[1]?.value).toEqual({ state: 'drove', km: 0 });
    expect(w).toMatchObject({ unchanged: 1, conflictsKept: 1, conflictsOverwritten: 1 });
  });

  it('lastDroveAt moves only for drove km > 0 (not drove 0, not idle)', () => {
    const w = selectWrites(
      [plan('a', 10, null), plan('b', 0, null), { ...plan('c', 0, null), write: { state: 'idle', km: null } }],
      new Set(),
    );
    expect(droveVehicleIds(w.creates)).toEqual(['a']);
  });
});
