// docs/14 §20.3–§20.6, docs/31 §4.1 (2026-11-04) — the display rules of the
// Kontrola numbers: floored percentages, «—» without a denominator, the tones
// of A4–A6, the planista chips, the local search and the sort values.

import { describe, expect, it } from 'vitest';
import type {
  KontrolaComparisonRow,
  KontrolaPersonRef,
  KontrolaRatio,
  KontrolaWatchdog,
} from '@magguarantee/shared';

import { sortRows } from '@/components/ui/dataTableSort';

import {
  comparisonSortDescFirst,
  comparisonSortValue,
  isWeekFilled,
  isWeekPartial,
  matchesKontrolaSearch,
  plannerChipsFromRows,
  ponizejTone,
  porPostojTone,
  porPostojUrgency,
  postojTone,
  ratioAlarm,
  ratioPercent,
  weekShortLabel,
} from './metrics';
import { COMPARISON_SORT_KEYS } from './url';

const ratio = (count: number, total: number, alarm = false): KontrolaRatio => ({
  count,
  total,
  ratio: total > 0 ? count / total : null,
  alarm,
});

describe('ratioPercent — floor, never round (docs/31 §4.1)', () => {
  it('69,6 % is «69», 99,6 % is «99»', () => {
    expect(ratioPercent(ratio(696, 1000))).toBe(69);
    expect(ratioPercent(ratio(996, 1000))).toBe(99);
  });

  it('exact integers stay exact (no 28.999… from 0.29 · 100)', () => {
    expect(ratioPercent(ratio(29, 100))).toBe(29);
    expect(ratioPercent(ratio(7, 10))).toBe(70);
    expect(ratioPercent(ratio(57, 100))).toBe(57);
    expect(ratioPercent(ratio(50, 50))).toBe(100);
    expect(ratioPercent(ratio(0, 3))).toBe(0);
  });

  it('denominator 0 → null («—»)', () => {
    expect(ratioPercent(ratio(0, 0))).toBeNull();
  });
});

describe('ratioAlarm — the api flag, never without a denominator', () => {
  it('passes the api decision through', () => {
    expect(ratioAlarm(ratio(32, 50, true))).toBe(true);
    expect(ratioAlarm(ratio(40, 50, false))).toBe(false);
  });

  it('total 0 is never an alarm', () => {
    expect(ratioAlarm({ count: 0, total: 0, ratio: null, alarm: true })).toBe(false);
  });
});

describe('tones of A4 / A5 / A6 (§20.5 «Тоны в норме»)', () => {
  it('A4 — orange when anything stands', () => {
    expect(postojTone(0)).toBe('neutral');
    expect(postojTone(9)).toBe('warning');
  });

  it('A5 — red with a violated row, else orange, else neutral', () => {
    expect(porPostojTone({ count: 3, violated: 1 })).toBe('danger');
    expect(porPostojTone({ count: 3, violated: 0 })).toBe('warning');
    expect(porPostojTone({ count: 0, violated: 0 })).toBe('neutral');
  });

  it('A6 — orange when > 0, neutral for 0 and for an unfilled week', () => {
    expect(ponizejTone(7, true)).toBe('warning');
    expect(ponizejTone(0, true)).toBe('neutral');
    expect(ponizejTone(7, false)).toBe('neutral');
  });
});

describe('the A6 week', () => {
  const week = { end: '2026-11-08' };
  it('no mark yet → not filled («—», a note)', () => {
    expect(isWeekFilled({ kmFilledThrough: null })).toBe(false);
    expect(isWeekPartial({ ...week, kmFilledThrough: null })).toBe(false);
  });

  it('filled through a day before Sunday → partial', () => {
    expect(isWeekFilled({ kmFilledThrough: '2026-11-03' })).toBe(true);
    expect(isWeekPartial({ ...week, kmFilledThrough: '2026-11-03' })).toBe(true);
    expect(isWeekPartial({ ...week, kmFilledThrough: '2026-11-08' })).toBe(false);
  });

  it('«2026-W45» → «W45»', () => {
    expect(weekShortLabel('2026-W45')).toBe('W45');
    expect(weekShortLabel('W45')).toBe('W45');
  });
});

const NOWAK: KontrolaPersonRef = { id: 'p-nowak', name: 'Nowak' };
const KOWALSKI: KontrolaPersonRef = { id: 'p-kowalski', name: 'Kowalski' };

describe('plannerChipsFromRows', () => {
  it('groups by planista, most rows first, «Bez planisty» last', () => {
    const rows = [
      { planner: NOWAK },
      { planner: null },
      { planner: KOWALSKI },
      { planner: NOWAK },
      { planner: null },
      { planner: null },
      { planner: KOWALSKI },
      { planner: NOWAK },
    ];
    expect(plannerChipsFromRows(rows)).toEqual([
      { value: 'p-nowak', name: 'Nowak', count: 3 },
      { value: 'p-kowalski', name: 'Kowalski', count: 2 },
      { value: 'none', name: null, count: 3 },
    ]);
  });

  it('ties by name; no rows → no chips', () => {
    expect(
      plannerChipsFromRows([{ planner: NOWAK }, { planner: KOWALSKI }]).map((c) => c.name),
    ).toEqual(['Kowalski', 'Nowak']);
    expect(plannerChipsFromRows([])).toEqual([]);
  });
});

describe('matchesKontrolaSearch', () => {
  const row = {
    plateNumber: 'WGM1234',
    sideNumber: '7',
    carrier: { name: 'Trans-Pol Sp. z o.o.', login: 'transpol' },
  };

  it.each(['', '  ', 'wgm', '1234', '7', 'trans-pol', 'TRANSPOL'])('%j matches', (q) => {
    expect(matchesKontrolaSearch(row, q)).toBe(true);
  });

  it('a miss', () => {
    expect(matchesKontrolaSearch(row, 'kargo')).toBe(false);
  });

  it('works for comparison rows (no plate)', () => {
    expect(matchesKontrolaSearch({ carrier: row.carrier }, 'trans')).toBe(true);
    expect(matchesKontrolaSearch({ carrier: row.carrier }, 'wgm')).toBe(false);
  });
});

describe('porPostojUrgency — compareByUrgency semantics', () => {
  const w = (state: KontrolaWatchdog['state'], daysLeft: number | null) => ({
    watchdog: { state, daysLeft, deadlineAt: daysLeft === null ? null : '2026-11-10' },
  });

  it('violated (most overdue first) → counting by days left → others; no counter last', () => {
    const rows = [
      { id: 'counting-5', ...w('counting', 5) },
      { id: 'none', ...w('inactive', null) },
      { id: 'violated-1', ...w('violated', -1) },
      { id: 'counting-1', ...w('counting', 1) },
      { id: 'violated-4', ...w('violated', -4) },
    ];
    const cols = [{ id: 'left', sortable: true, sortValue: porPostojUrgency }];
    expect(sortRows(rows, cols, { id: 'left', dir: 'asc' }).map((r) => r.id)).toEqual([
      'violated-4',
      'violated-1',
      'counting-1',
      'counting-5',
      'none',
    ]);
    expect(sortRows(rows, cols, { id: 'left', dir: 'desc' }).map((r) => r.id).at(-1)).toBe('none');
  });
});

const metrics = (vehicles: number): Omit<KontrolaComparisonRow, 'carrier' | 'opiekun'> => ({
  vehicles,
  obsadzenie: ratio(Math.floor(vehicles / 2), vehicles),
  gps: ratio(vehicles, vehicles),
  porozumienie: ratio(0, vehicles),
  postoj: { count: vehicles > 0 ? 1 : 0 },
  porPostoj: { count: 0, violated: 0 },
  ponizej: { days: vehicles, unexplained: 0 },
});

describe('comparisonSortValue', () => {
  const empty: KontrolaComparisonRow = {
    ...metrics(0),
    carrier: { id: 'c0', login: 'empty', name: 'Empty' },
    opiekun: null,
  };
  const full: KontrolaComparisonRow = {
    ...metrics(4),
    carrier: { id: 'c1', login: 'full', name: 'Full' },
    opiekun: { id: 'o1', name: 'Opiekun' },
  };

  it('a carrier without vehicles has no metric values (sorts last both ways)', () => {
    for (const key of ['obsadzenie', 'gps', 'porozumienie', 'ponizej', 'porPostoj', 'postoj'] as const) {
      expect(comparisonSortValue(key, empty)).toBeNull();
    }
    expect(comparisonSortValue('nazwa', empty)).toBe('Empty');
    expect(comparisonSortValue('auta', empty)).toBe(0);
    expect(comparisonSortValue('opiekun', empty)).toBeNull();
  });

  it('shares sort by the raw ratio, counts by the count', () => {
    expect(comparisonSortValue('obsadzenie', full)).toBe(0.5);
    expect(comparisonSortValue('gps', full)).toBe(1);
    expect(comparisonSortValue('porozumienie', full)).toBe(0);
    expect(comparisonSortValue('ponizej', full)).toBe(4);
    expect(comparisonSortValue('postoj', full)).toBe(1);
    expect(comparisonSortValue('opiekun', full)).toBe('Opiekun');
  });

  it('problem counts start descending, shares ascending', () => {
    const desc = COMPARISON_SORT_KEYS.filter(comparisonSortDescFirst);
    expect(desc).toEqual(['auta', 'ponizej', 'porPostoj', 'postoj']);
  });
});
