// docs/14 §27.5.2 (docs/42 stage 5) — «Teraz w trasie» of the carrier «Start»:
// one shared `w_trasie` read, up to five rows linking to the trip card, «Wszystkie
// w trasie ({count})» past five with «200+» when the api holds more, the
// driver fallback and the dates.

import { DelegationFiltersSchema } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import {
  inTransitView,
  START_IN_TRANSIT_FILTERS,
  START_IN_TRANSIT_ROWS,
  tripDriverName,
  type InTransitSource,
} from './startInTransit';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function trip(n: number, over: Partial<InTransitSource> = {}): InTransitSource {
  return {
    id: uuid(n),
    vehicle: { plateNumber: `WGM${1000 + n}`, sideNumber: String(n) },
    driver: { firstName: 'Jan', lastName: `Kowalski${n}` },
    driverNameSnapshot: null,
    departureAt: '2026-12-02T12:00:00.000Z',
    plannedReturnAt: '2026-12-06',
    returnOverdue: false,
    ...over,
  };
}

const trips = (count: number) => Array.from({ length: count }, (_, i) => trip(i + 1));

describe('startInTransit — the read', () => {
  it('`w_trasie`, up to 200 — a valid list query', () => {
    expect(START_IN_TRANSIT_FILTERS).toEqual({ status: 'w_trasie', limit: 200 });
    expect(DelegationFiltersSchema.parse({ ...START_IN_TRANSIT_FILTERS })).toEqual({
      status: 'w_trasie',
      limit: 200,
    });
  });
});

describe('startInTransit — rows', () => {
  it('one row per trip: the trip card, the driver, «DD.MM» dates, the late flag', () => {
    const view = inTransitView({
      items: [trip(1, { returnOverdue: true }), trip(2, { returnOverdue: undefined })],
      nextCursor: null,
    });
    expect(view.rows[0]).toEqual({
      id: uuid(1),
      href: `/carrier/delegations?open=${uuid(1)}`,
      vehicle: { plateNumber: 'WGM1001', sideNumber: '1' },
      driver: 'Jan Kowalski1',
      since: '02.12',
      planned: '06.12',
      plannedReturnAt: '2026-12-06',
      returnOverdue: true,
    });
    expect(view.rows[1]?.returnOverdue).toBe(false);
  });

  it('the driver: the live record, then the snapshot, then «—»', () => {
    expect(tripDriverName({ driver: { firstName: 'Anna', lastName: 'Nowak' }, driverNameSnapshot: 'X' })).toBe(
      'Anna Nowak',
    );
    expect(tripDriverName({ driver: null, driverNameSnapshot: 'Piotr Zieliński' })).toBe('Piotr Zieliński');
    expect(tripDriverName({ driver: null, driverNameSnapshot: null })).toBe('—');
  });
});

describe('startInTransit — five rows, then «Wszystkie w trasie»', () => {
  it('nothing on a trip: no rows, count 0, no link', () => {
    expect(inTransitView({ items: [], nextCursor: null })).toEqual({
      rows: [],
      count: 0,
      countLabel: '0',
      allHref: null,
    });
  });

  it(`up to ${START_IN_TRANSIT_ROWS}: all rows, no link`, () => {
    const view = inTransitView({ items: trips(5), nextCursor: null });
    expect(view.rows).toHaveLength(5);
    expect(view.countLabel).toBe('5');
    expect(view.allHref).toBeNull();
  });

  it('past five: five rows (in the api order) and the link with the full count', () => {
    const view = inTransitView({ items: trips(7), nextCursor: null });
    expect(view.rows.map((r) => r.id)).toEqual(trips(5).map((t) => t.id));
    expect(view.count).toBe(7);
    expect(view.countLabel).toBe('7');
    expect(view.allHref).toBe('/carrier/delegations?status=w_trasie');
  });

  it('the api holds more than the page: «200+»', () => {
    const view = inTransitView({ items: trips(200), nextCursor: uuid(9999) });
    expect(view.countLabel).toBe('200+');
    expect(view.allHref).toBe('/carrier/delegations?status=w_trasie');
  });
});
