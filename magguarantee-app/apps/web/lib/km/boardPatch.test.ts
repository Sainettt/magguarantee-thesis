// Optimistic board patches (docs/14 §7.7.4) with fractional km (docs/34
// decision 10): the row Σ is re-summed to 0,1, the classification survives,
// the source becomes «wpisane ręcznie», a cleared day loses its source.

import { describe, expect, it } from 'vitest';
import type {
  SetVehicleDailyKmDto,
  VehicleKmBoardDto,
  VehicleKmCellDto,
} from '@magguarantee/shared';

import { clearedCell, patchBoardCell, savedCell } from './boardPatch';

const WEEK = [
  '2026-11-02',
  '2026-11-03',
  '2026-11-04',
  '2026-11-05',
  '2026-11-06',
  '2026-11-07',
  '2026-11-08',
];
const NOW = '2026-11-09T08:00:00.000Z';
const EXPLANATION = {
  text: 'Czekał na załadunek',
  by: { id: '00000000-0000-4000-8000-0000000000aa', login: 'jnowak', name: 'Jan Nowak' },
  at: '2026-11-04T09:12:00.000Z',
};

function board(kms: readonly (number | null)[]): VehicleKmBoardDto {
  const cells: VehicleKmCellDto[] = WEEK.map((date, i) => {
    const km = kms[i];
    return km == null
      ? { date, state: null, km: null, notes: null, guaranteeDay: i < 5, lowKm: false }
      : {
          date,
          state: 'drove',
          km,
          notes: null,
          guaranteeDay: i < 5,
          lowKm: false,
          source: 'gps_import',
          notedBy: { id: '00000000-0000-4000-8000-0000000000bb', name: 'Anna Nowak' },
          updatedAt: '2026-11-06T15:12:00.000Z',
        };
  });
  const item = {
    id: 'v-1',
    plateNumber: 'WGM1234',
    sideNumber: '117',
    carrier: null,
    opiekun: null,
    planner: null,
    plannerId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    cells,
    kmSum: 0,
    motionStatus: 'w_ruchu' as const,
    hasActiveDelegation: true,
    canExplain: false,
  };
  return {
    weekStart: WEEK[0]!,
    weekEnd: WEEK[6]!,
    kmLowThreshold: 500,
    items: [item, { ...item, id: 'v-2', kmSum: 777 }],
  };
}

const save = (body: Omit<SetVehicleDailyKmDto, 'date'>, date: string) =>
  (cell: VehicleKmCellDto) =>
    savedCell(cell, { date, ...body } as SetVehicleDailyKmDto, 500, NOW);

describe('patchBoardCell — the row Σ', () => {
  it('re-sums the fractional row to 0,1 (no float drift)', () => {
    const next = patchBoardCell(
      board([0.1, 0.2, null, null, null, null, null]),
      'v-1',
      WEEK[2]!,
      save({ state: 'drove', km: 300.1 }, WEEK[2]!),
    );
    expect(next.items[0]!.kmSum).toBe(300.4);
  });

  it('whole numbers stay exact', () => {
    const next = patchBoardCell(
      board([640, 120, null, null, null, null, null]),
      'v-1',
      WEEK[2]!,
      save({ state: 'drove', km: 500 }, WEEK[2]!),
    );
    expect(next.items[0]!.kmSum).toBe(1260);
  });

  it('an idle day and an empty Sunday add nothing', () => {
    const next = patchBoardCell(
      board([632.7, null, null, null, null, null, null]),
      'v-1',
      WEEK[5]!,
      save({ state: 'idle' }, WEEK[5]!),
    );
    expect(next.items[0]!.kmSum).toBe(632.7);
    expect(next.items[0]!.cells[6]!.state).toBeNull();
  });

  it('a Sunday saved from its default look counts from then on', () => {
    const next = patchBoardCell(
      board([100, null, null, null, null, null, null]),
      'v-1',
      WEEK[6]!,
      save({ state: 'drove', km: 412.3 }, WEEK[6]!),
    );
    expect(next.items[0]!.kmSum).toBe(512.3);
  });

  it('clearing a day re-sums without it', () => {
    const next = patchBoardCell(
      board([632.7, 0.2, null, null, null, null, null]),
      'v-1',
      WEEK[1]!,
      clearedCell,
    );
    expect(next.items[0]!.kmSum).toBe(632.7);
  });

  it('other vehicles are untouched', () => {
    const before = board([1, null, null, null, null, null, null]);
    const next = patchBoardCell(before, 'v-1', WEEK[0]!, clearedCell);
    expect(next.items[1]).toBe(before.items[1]);
  });
});

describe('savedCell — the optimistic upsert', () => {
  const base: VehicleKmCellDto = {
    date: WEEK[2]!,
    state: 'drove',
    km: 640,
    notes: 'stara',
    guaranteeDay: true,
    lowKm: false,
    explanation: EXPLANATION,
    source: 'gps_import',
    notedBy: { id: '00000000-0000-4000-8000-0000000000bb', name: 'Anna Nowak' },
    updatedAt: '2026-11-06T15:12:00.000Z',
  };

  it('becomes a manual entry (author unknown until the refetch)', () => {
    const cell = savedCell(base, { date: base.date, state: 'drove', km: 632.7 }, 500, NOW);
    expect(cell).toMatchObject({
      state: 'drove',
      km: 632.7,
      notes: null,
      source: 'manual',
      notedBy: null,
      updatedAt: NOW,
    });
  });

  it('keeps the explanation and the guarantee day; re-derives «poniżej progu»', () => {
    const low = savedCell(base, { date: base.date, state: 'drove', km: 499.9 }, 500, NOW);
    expect(low.lowKm).toBe(true);
    expect(low.explanation).toBe(EXPLANATION);
    expect(low.guaranteeDay).toBe(true);
    const ok = savedCell(base, { date: base.date, state: 'drove', km: 500 }, 500, NOW);
    expect(ok.lowKm).toBe(false);
    const unknownThreshold = savedCell(base, { date: base.date, state: 'drove', km: 1 }, null, NOW);
    expect(unknownThreshold.lowKm).toBe(false);
  });

  it('idle drops the km', () => {
    const cell = savedCell(base, { date: base.date, state: 'idle', notes: 'stał' }, 500, NOW);
    expect(cell).toMatchObject({ state: 'idle', km: null, notes: 'stał', lowKm: false });
  });
});

describe('clearedCell', () => {
  it('back to «not checked»: no km, no notes, no explanation, no source', () => {
    const cell = clearedCell({
      date: WEEK[0]!,
      state: 'drove',
      km: 120,
      notes: 'x',
      guaranteeDay: true,
      lowKm: true,
      explanation: EXPLANATION,
      source: 'manual',
      notedBy: { id: '00000000-0000-4000-8000-0000000000bb', name: 'Anna Nowak' },
      updatedAt: NOW,
    });
    expect(cell).toEqual({
      date: WEEK[0],
      state: null,
      km: null,
      notes: null,
      guaranteeDay: true,
      lowKm: false,
      explanation: null,
      source: null,
      notedBy: null,
      updatedAt: null,
    });
  });
});
