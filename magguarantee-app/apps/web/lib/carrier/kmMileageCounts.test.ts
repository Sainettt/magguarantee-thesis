// docs/14 §27.11 (docs/42 stage 6) — the carrier's «Z przebiegiem» tile equals
// the rows «Tylko z przebiegiem» leaves; «Bez przebiegu» is the rest.

import type { VehicleKmBoardItemDto } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import { isDrivingRow } from '@/lib/km/boardRows';

import { kmMileageCounts } from './kmMileageCounts';

type Row = Pick<VehicleKmBoardItemDto, 'cells'>;
type CellState = VehicleKmBoardItemDto['cells'][number]['state'];

const row = (...states: CellState[]): Row =>
  ({ cells: states.map((state) => ({ state })) }) as unknown as Row;

describe('kmMileageCounts', () => {
  const rows = [
    row('drove', 'idle'),
    row('idle', 'idle'),
    row('drove'),
    row(),
  ];

  it('one day with mileage is enough; the rest is «Bez przebiegu»', () => {
    expect(kmMileageCounts(rows)).toEqual({ withKm: 2, noKm: 2 });
  });

  it('«Z przebiegiem» = the rows the «Tylko z przebiegiem» filter leaves', () => {
    expect(kmMileageCounts(rows).withKm).toBe(rows.filter(isDrivingRow).length);
  });

  it('the two tiles add up to «Ciągniki»', () => {
    const c = kmMileageCounts(rows);
    expect(c.withKm + c.noKm).toBe(rows.length);
  });

  it('an empty week is zero and zero', () => {
    expect(kmMileageCounts([])).toEqual({ withKm: 0, noKm: 0 });
  });
});
