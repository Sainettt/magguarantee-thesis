import { describe, expect, it } from 'vitest';
import type {
  VehicleKmBoardItemDto,
  VehicleKmCellDto,
} from '@magguarantee/shared';

import {
  arrangeKmRows,
  lowKmCount,
  lowKmTotals,
  NO_GROUP_KEY,
  parseKmGroupBy,
  parseKmSort,
  unexplainedLowKmCount,
  type KmBoardLayout,
} from './boardRows';

const WEEK = [
  '2026-11-02',
  '2026-11-03',
  '2026-11-04',
  '2026-11-05',
  '2026-11-06',
  '2026-11-07',
  '2026-11-08',
];

const EXPLANATION = {
  text: 'Czekał na załadunek',
  by: { id: '00000000-0000-4000-8000-0000000000aa', login: 'jnowak', name: 'Jan Nowak' },
  at: '2026-11-04T09:12:00.000Z',
};

/** Builds a row; `low` / `explained` = how many weekdays are low / explained. */
function row(
  plate: string,
  opts: {
    carrier?: { id: string; name: string | null } | null;
    plannerId?: string | null;
    planner?: string | null;
    low?: number;
    explained?: number;
    kmSum?: number;
  } = {},
): VehicleKmBoardItemDto {
  const low = opts.low ?? 0;
  const explained = opts.explained ?? 0;
  const cells: VehicleKmCellDto[] = WEEK.map((date, i) => ({
    date,
    state: i < 5 ? 'drove' : null,
    km: i < 5 ? (i < low ? 120 : 640) : null,
    notes: null,
    guaranteeDay: i < 5,
    lowKm: i < low,
    explanation: i < low && i < explained ? EXPLANATION : null,
  }));
  return {
    id: `id-${plate}`,
    plateNumber: plate,
    sideNumber: null,
    carrier: opts.carrier === undefined ? { id: 'c-a', name: 'Alfa' } : opts.carrier,
    opiekun: null,
    planner: opts.planner ?? null,
    plannerId: opts.plannerId ?? null,
    createdAt: '2026-01-01T00:00:00.000Z',
    cells,
    kmSum: opts.kmSum ?? 1000,
    motionStatus: 'w_ruchu',
    hasActiveDelegation: true,
    canExplain: false,
  };
}

const plates = (layout: KmBoardLayout): string[] =>
  layout.grouped
    ? layout.groups.flatMap((g) => g.items.map((i) => i.plateNumber))
    : layout.rows.map((i) => i.plateNumber);

describe('URL params', () => {
  it('parseKmGroupBy accepts the three values, else the board default', () => {
    expect(parseKmGroupBy('none', 'carrier')).toBe('none');
    expect(parseKmGroupBy('planista', 'none')).toBe('planista');
    expect(parseKmGroupBy('carrier', 'none')).toBe('carrier');
    expect(parseKmGroupBy(null, 'carrier')).toBe('carrier');
    expect(parseKmGroupBy('opiekun', 'none')).toBe('none');
  });

  it('parseKmSort only knows `low`', () => {
    expect(parseKmSort('low')).toBe('low');
    expect(parseKmSort(null)).toBe('default');
    expect(parseKmSort('km')).toBe('default');
  });
});

describe('low-km counts', () => {
  it('counts the api-marked cells per row, explained or not', () => {
    const r = row('A', { low: 3, explained: 1 });
    expect(lowKmCount(r)).toBe(3);
    expect(unexplainedLowKmCount(r)).toBe(2);
  });

  it('a cell without the classification (synthesised) is never low', () => {
    const r = row('A');
    r.cells[0] = { date: WEEK[0]!, state: 'drove', km: 0, notes: null };
    expect(lowKmCount(r)).toBe(0);
  });

  it('totals add up over the board (the «PONIŻEJ PROGU» tile)', () => {
    expect(
      lowKmTotals([
        row('A', { low: 2, explained: 2 }),
        row('B', { low: 3 }),
        row('C'),
      ]),
    ).toEqual({ low: 5, unexplained: 3 });
    expect(lowKmTotals([])).toEqual({ low: 0, unexplained: 0 });
  });
});

describe('arrangeKmRows — no grouping', () => {
  const items = [row('WGM3'), row('WGM1', { low: 1 }), row('WGM2', { low: 3 }), row('WGM0', { low: 1 })];

  it('default keeps the api order', () => {
    expect(plates(arrangeKmRows(items, 'none', 'default'))).toEqual([
      'WGM3',
      'WGM1',
      'WGM2',
      'WGM0',
    ]);
  });

  it('low sorts by days below the threshold ↓, then plate', () => {
    expect(plates(arrangeKmRows(items, 'none', 'low'))).toEqual([
      'WGM2',
      'WGM0',
      'WGM1',
      'WGM3',
    ]);
  });

  it('does not mutate the input', () => {
    arrangeKmRows(items, 'none', 'low');
    expect(items.map((i) => i.plateNumber)).toEqual(['WGM3', 'WGM1', 'WGM2', 'WGM0']);
  });
});

describe('arrangeKmRows — by carrier', () => {
  const beta = { id: 'c-b', name: 'Beta' };
  const alfa = { id: 'c-a', name: 'Alfa' };

  it('groups by carrier name (pl), rows by plate, with Σ km and low per block', () => {
    const layout = arrangeKmRows(
      [
        row('B2', { carrier: beta, kmSum: 100 }),
        row('A2', { carrier: alfa, low: 2, kmSum: 200 }),
        row('B1', { carrier: beta, low: 1, kmSum: 300 }),
        row('A1', { carrier: alfa, kmSum: 400 }),
      ],
      'carrier',
      'default',
    );
    expect(layout.grouped).toBe(true);
    if (!layout.grouped) return;
    expect(layout.groupBy).toBe('carrier');
    expect(layout.groups.map((g) => [g.name, g.kmSum, g.low])).toEqual([
      ['Alfa', 600, 2],
      ['Beta', 400, 1],
    ]);
    expect(plates(layout)).toEqual(['A1', 'A2', 'B1', 'B2']);
  });

  it('low orders blocks by their days below ↓ and rows inside by low ↓', () => {
    const layout = arrangeKmRows(
      [
        row('A1', { carrier: alfa, low: 1 }),
        row('B1', { carrier: beta, low: 1 }),
        row('B2', { carrier: beta, low: 2 }),
        row('A2', { carrier: alfa }),
      ],
      'carrier',
      'low',
    );
    expect(plates(layout)).toEqual(['B2', 'B1', 'A1', 'A2']);
  });

  it('collapses to a plain list with one carrier (§7.8.3), still sorted by `low`', () => {
    const items = [row('A2', { carrier: alfa }), row('A1', { carrier: alfa, low: 1 })];
    const layout = arrangeKmRows(items, 'carrier', 'default');
    expect(layout.grouped).toBe(false);
    expect(plates(layout)).toEqual(['A2', 'A1']);
    expect(plates(arrangeKmRows(items, 'carrier', 'low'))).toEqual(['A1', 'A2']);
  });
});

describe('arrangeKmRows — by planista', () => {
  const nowak = { plannerId: 'p-n', planner: 'Nowak' };
  const kowal = { plannerId: 'p-k', planner: 'Kowalski' };

  it('groups by planner name, «Bez planisty» always last', () => {
    const layout = arrangeKmRows(
      [
        row('X1'),
        row('N1', nowak),
        row('K1', kowal),
        row('N0', nowak),
      ],
      'planista',
      'default',
    );
    expect(layout.grouped).toBe(true);
    if (!layout.grouped) return;
    expect(layout.groups.map((g) => [g.key, g.id, g.name])).toEqual([
      ['p-k', 'p-k', 'Kowalski'],
      ['p-n', 'p-n', 'Nowak'],
      [NO_GROUP_KEY, null, null],
    ]);
    expect(plates(layout)).toEqual(['K1', 'N0', 'N1', 'X1']);
  });

  it('low ranks planners by days below ↓; «Bez planisty» stays last', () => {
    const layout = arrangeKmRows(
      [
        row('X1', { low: 5 }),
        row('N1', { ...nowak, low: 3 }),
        row('K1', { ...kowal, low: 1 }),
      ],
      'planista',
      'low',
    );
    if (!layout.grouped) throw new Error('expected groups');
    expect(layout.groups.map((g) => [g.name, g.low])).toEqual([
      ['Nowak', 3],
      ['Kowalski', 1],
      [null, 5],
    ]);
  });

  it('a tie on days below falls back to the name', () => {
    const layout = arrangeKmRows(
      [row('N1', { ...nowak, low: 2 }), row('K1', { ...kowal, low: 2 })],
      'planista',
      'low',
    );
    if (!layout.grouped) throw new Error('expected groups');
    expect(layout.groups.map((g) => g.name)).toEqual(['Kowalski', 'Nowak']);
  });

  it('one planner plus vehicles without one are two blocks', () => {
    const layout = arrangeKmRows([row('N1', nowak), row('X1')], 'planista', 'default');
    expect(layout.grouped).toBe(true);
  });

  it('every vehicle with the same planner collapses to a plain list', () => {
    const layout = arrangeKmRows([row('N1', nowak), row('N2', nowak)], 'planista', 'default');
    expect(layout.grouped).toBe(false);
  });

  it('takes the name from any row of the block', () => {
    const layout = arrangeKmRows(
      [
        row('N1', { plannerId: 'p-n', planner: null }),
        row('N2', nowak),
        row('X1'),
      ],
      'planista',
      'default',
    );
    if (!layout.grouped) throw new Error('expected groups');
    expect(layout.groups[0]!.name).toBe('Nowak');
  });
});
