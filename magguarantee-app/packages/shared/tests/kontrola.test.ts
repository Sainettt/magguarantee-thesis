// docs/31 §4.1–§4.3 — the pure Kontrola aggregator behind GET /opiekun/kontrola:
// the «włączone» denominator and its exclusions (п. 3, 23), A1 strictly
// `w_trasie` (п. 2), A2 / A3 predicates (п. 4, 18, 26), A4 on the lifecycle
// clock (п. 5–6), A5 ⊆ A4 ∩ A3 with the watchdog per row (п. 7), A6 with the
// km-board classification (п. 8, 10), the raw-ratio alarm (the 69.6 % edge),
// zero denominators, the planista rating with «Bez planisty» (п. 13), the
// opiekun vs admin view (п. 15) and the default orderings (п. 16).

import { describe, expect, it, vi } from 'vitest';

import { KONTROLA_DEFAULTS, KONTROLA_FILTER_NONE } from '../src/constants/kontrola';
import type { AgreementScanLike } from '../src/domain/agreement-effective';
import { guaranteeDaysOf } from '../src/domain/guarantee-day';
import {
  computeKontrola,
  kontrolaRatio,
  kontrolaVehicleFlags,
  kontrolaWeekWindow,
  type KontrolaCarrierInput,
  type KontrolaDayInput,
  type KontrolaInput,
  type KontrolaVehicleInput,
} from '../src/domain/kontrola';
import type { KontrolaWatchdog } from '../src/schemas/kontrola';
import * as barrel from '../src';

// Wednesday 2026-11-04 (Warsaw calendar date, UTC midnight); ISO week 2026-W45
// = Mon 02.11 … Sun 08.11.
const TODAY = new Date('2026-11-04T00:00:00.000Z');
const WEEK = kontrolaWeekWindow('2026-W45')!;
const DAY_MS = 86_400_000;

const P_NOWAK = { id: 'p-nowak', name: 'Nowak' };
const P_KOWALSKI = { id: 'p-kowalski', name: 'Kowalski' };
const O_ANNA = { id: 'o-anna', name: 'Anna' };
const O_BOGDAN = { id: 'o-bogdan', name: 'Bogdan' };

const daysAgo = (n: number): Date => new Date(TODAY.getTime() - n * DAY_MS);

function carrier(id: string, overrides: Partial<KontrolaCarrierInput> = {}): KontrolaCarrierInput {
  return { id, login: id, name: `Carrier ${id}`, active: true, deleted: false, opiekun: O_ANNA, ...overrides };
}

const approved = (category: 'gps' | 'agreement'): AgreementScanLike => ({
  category,
  status: 'approved',
  expiresAt: '2027-12-31',
  deletedAt: null,
});

function vehicle(id: string, carrierId: string, overrides: Partial<KontrolaVehicleInput> = {}): KontrolaVehicleInput {
  return {
    id,
    carrierId,
    plateNumber: id.toUpperCase(),
    sideNumber: null,
    active: true,
    deleted: false,
    planner: P_NOWAK,
    agreement: null,
    gpsDevice: null,
    attachments: [],
    hasActiveDelegation: false,
    inRoute: false,
    lastReturnAt: null,
    ...overrides,
  };
}

/** In route (a `w_trasie` outing). */
const onRoute = { hasActiveDelegation: true, inRoute: true } as const;
/** «na porozumieniu». */
const onAgreement = { agreement: true, attachments: [approved('agreement')] };
/** «z GPS». */
const withGps = { gpsDevice: { status: 'uzywany' as const }, attachments: [approved('gps')] };

function day(vehicleId: string, date: string, km: number | null, overrides: Partial<KontrolaDayInput> = {}): KontrolaDayInput {
  return { vehicleId, date, state: km === null ? 'idle' : 'drove', km, explanation: null, ...overrides };
}

const EXPLAINED = {
  text: 'Czekał na załadunek',
  by: { id: P_NOWAK.id, login: 'nowak', name: 'Nowak' },
  at: '2026-11-04T09:00:00.000Z',
};

const counting = (daysLeft: number): KontrolaWatchdog => ({ state: 'counting', deadlineAt: '2026-11-20', daysLeft });

function input(overrides: Partial<KontrolaInput<KontrolaVehicleInput>> = {}): KontrolaInput<KontrolaVehicleInput> {
  return {
    today: TODAY,
    thresholds: { ...KONTROLA_DEFAULTS },
    week: {
      key: WEEK.key,
      start: WEEK.start,
      end: WEEK.end,
      isCurrent: true,
      kmFilledThrough: '2026-11-03',
    },
    carriers: [],
    vehicles: [],
    days: [],
    // No `weekly_limits` row → fallback: Mon–Fri yes, Saturday / Sunday no.
    guaranteeDays: guaranteeDaysOf(WEEK.dates, {}),
    watchdogOf: () => counting(5),
    filters: {},
    withOpiekun: false,
    ...overrides,
  };
}

describe('kontrolaWeekWindow', () => {
  it('2026-W45 → Mon 02.11 … Sun 08.11, seven dates', () => {
    expect(WEEK).toEqual({
      isoYear: 2026,
      isoWeek: 45,
      key: '2026-W45',
      start: '2026-11-02',
      end: '2026-11-08',
      dates: ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08'],
    });
  });

  it('a week across the year end (2026-W53) and invalid keys', () => {
    expect(kontrolaWeekWindow('2026-W53')).toMatchObject({ start: '2026-12-28', end: '2027-01-03' });
    expect(kontrolaWeekWindow('2027-W53')).toBeNull();
    expect(kontrolaWeekWindow('2026-W5')).toBeNull();
  });
});

describe('kontrolaRatio — raw ratio, exact threshold comparison (docs/14 §20.6)', () => {
  it('69.6 % against 70 % alarms (it must never render as «70 %» without alarm)', () => {
    const r = kontrolaRatio(16, 23, 70);
    expect(r.ratio).toBeCloseTo(0.6957, 4);
    expect(Math.floor(r.ratio! * 100)).toBe(69);
    expect(r.alarm).toBe(true);
  });

  it('exactly the threshold does not alarm (strictly below)', () => {
    expect(kontrolaRatio(7, 10, 70).alarm).toBe(false);
    expect(kontrolaRatio(29, 100, 29).alarm).toBe(false); // 0.29 * 100 in floats is 28.999…
    expect(kontrolaRatio(28, 100, 29).alarm).toBe(true);
  });

  it('99.6 % against 100 % alarms', () => {
    expect(kontrolaRatio(249, 250, 100)).toMatchObject({ ratio: 0.996, alarm: true });
    expect(kontrolaRatio(250, 250, 100)).toMatchObject({ ratio: 1, alarm: false });
  });

  it('zero denominator → ratio null, no alarm', () => {
    expect(kontrolaRatio(0, 0, 70)).toEqual({ count: 0, total: 0, ratio: null, alarm: false });
  });

  it('no threshold (A3) never alarms', () => {
    expect(kontrolaRatio(0, 10, null).alarm).toBe(false);
  });
});

describe('kontrolaVehicleFlags', () => {
  it('reads A1 from the w_trasie flag, A2 / A3 from the shared predicates', () => {
    expect(kontrolaVehicleFlags({ ...vehicle('v', 'c'), ...onRoute })).toEqual({
      inRoute: true,
      gps: false,
      porozumienie: false,
    });
    expect(
      kontrolaVehicleFlags({
        ...vehicle('v', 'c'),
        agreement: true,
        gpsDevice: { status: 'uzywany' },
        attachments: [approved('gps'), approved('agreement')],
      }),
    ).toEqual({ inRoute: false, gps: true, porozumienie: true });
  });

  it('A2 (and so `GET /vehicles?gps=`) reads the device only — no umowa needed (docs/37 decision 8)', () => {
    expect(
      kontrolaVehicleFlags({ ...vehicle('v', 'c'), gpsDevice: { status: 'uzywany' }, attachments: [] }).gps,
    ).toBe(true);
    expect(
      kontrolaVehicleFlags({ ...vehicle('v', 'c'), gpsDevice: { status: 'serwis' }, attachments: [approved('gps')] })
        .gps,
    ).toBe(false);
  });

  it('is exported from the package barrel', () => {
    expect(barrel.computeKontrola).toBe(computeKontrola);
    expect(barrel.kontrolaVehicleFlags).toBe(kontrolaVehicleFlags);
  });
});

describe('computeKontrola — denominator and exclusions (docs/31 §2, §3 п. 3, 23)', () => {
  const carriers = [
    carrier('c1'),
    carrier('c-off', { active: false }),
    carrier('c-del', { deleted: true }),
  ];
  const vehicles = [
    vehicle('v1', 'c1', onRoute),
    vehicle('v2', 'c1', { lastReturnAt: daysAgo(30) }),
    vehicle('v-deact', 'c1', { active: false, lastReturnAt: daysAgo(40) }),
    vehicle('v-deleted', 'c1', { deleted: true, lastReturnAt: daysAgo(40) }),
    vehicle('v-off', 'c-off', { lastReturnAt: daysAgo(40), ...onAgreement }),
    vehicle('v-del', 'c-del', { lastReturnAt: daysAgo(40), ...onAgreement }),
    vehicle('v-foreign', 'c-not-in-scope', { lastReturnAt: daysAgo(40) }),
  ];
  const days = ['v1', 'v2', 'v-deact', 'v-deleted', 'v-off', 'v-del', 'v-foreign'].map((id) =>
    day(id, '2026-11-03', 100),
  );

  const out = computeKontrola(input({ carriers, vehicles, days }));

  it('counts only włączone vehicles of aktywny, live carriers in scope', () => {
    expect(out.totals.vehicles).toBe(2);
    expect(out.totals.obsadzenie).toEqual({ count: 1, total: 2, ratio: 0.5, alarm: true });
  });

  it('excludes the others from every list, A6 and the rating', () => {
    expect(out.lists.postoj.map((r) => r.vehicleId)).toEqual(['v2']);
    expect(out.lists.porPostoj).toEqual([]);
    expect(out.lists.ponizej.map((r) => r.vehicleId).sort()).toEqual(['v1', 'v2']);
    expect(out.rating).toEqual([{ planner: P_NOWAK, vehicles: 2, days: 2, unexplained: 2 }]);
  });

  it('the comparison and the carrier options list only the aktywny, live carriers', () => {
    expect(out.comparison.map((r) => r.carrier.id)).toEqual(['c1']);
    expect(out.filterOptions.carriers.map((c) => c.id)).toEqual(['c1']);
  });
});

describe('computeKontrola — A1 / A2 / A3', () => {
  it('A1 counts strictly w_trasie — zgłoszony / gotowy (an active outing without w_trasie) do not count', () => {
    const out = computeKontrola(
      input({
        carriers: [carrier('c1')],
        vehicles: [
          vehicle('v-route', 'c1', onRoute),
          vehicle('v-zgl', 'c1', { hasActiveDelegation: true, inRoute: false }),
          vehicle('v-idle', 'c1'),
        ],
      }),
    );
    expect(out.totals.obsadzenie).toMatchObject({ count: 1, total: 3 });
  });

  it('A2 alarms below gpsMinPct, A3 never alarms', () => {
    const out = computeKontrola(
      input({
        carriers: [carrier('c1')],
        vehicles: [vehicle('v1', 'c1', withGps), vehicle('v2', 'c1'), vehicle('v3', 'c1', onAgreement)],
      }),
    );
    expect(out.totals.gps).toMatchObject({ count: 1, total: 3, alarm: true });
    expect(out.totals.porozumienie).toMatchObject({ count: 1, total: 3, alarm: false });
  });

  it('A2 = a mounted device, umowa GPS or not (docs/37 decision 8); A3 needs the flag AND an approved scan', () => {
    const out = computeKontrola(
      input({
        carriers: [carrier('c1')],
        vehicles: [
          // A pending umowa GPS — the device alone counts since 2026-11-20.
          vehicle('v1', 'c1', {
            gpsDevice: { status: 'uzywany' },
            attachments: [{ ...approved('gps'), status: 'pending' }],
          }),
          // No umowa at all — counts too.
          vehicle('v5', 'c1', { gpsDevice: { status: 'uzywany' } }),
          // docs/31 stage 10 — an approved umowa without a mounted device is not «z GPS».
          vehicle('v4', 'c1', { attachments: [approved('gps')] }),
          vehicle('v2', 'c1', { agreement: true }),
          vehicle('v3', 'c1', { agreement: false, attachments: [approved('agreement')] }),
        ],
      }),
    );
    expect(out.totals.gps).toMatchObject({ count: 2, total: 5 });
    expect(out.totals.porozumienie.count).toBe(0);
  });

  it('the 69.6 % edge: 16 of 23 in route alarms against 70 %', () => {
    const vehicles = Array.from({ length: 23 }, (_, i) =>
      vehicle(`v${String(i).padStart(2, '0')}`, 'c1', i < 16 ? onRoute : {}),
    );
    const out = computeKontrola(input({ carriers: [carrier('c1')], vehicles }));
    expect(out.totals.obsadzenie.alarm).toBe(true);
    expect(Math.floor(out.totals.obsadzenie.ratio! * 100)).toBe(69);
    // Same fleet, threshold 69 → no alarm.
    const relaxed = computeKontrola(
      input({ carriers: [carrier('c1')], vehicles, thresholds: { ...KONTROLA_DEFAULTS, obsadzenieMinPct: 69 } }),
    );
    expect(relaxed.totals.obsadzenie.alarm).toBe(false);
  });

  it('zero denominator: ratios null, no alarm, the carrier row sorts last', () => {
    const out = computeKontrola(
      input({
        carriers: [carrier('c-empty', { name: 'Aaa' }), carrier('c1', { name: 'Zzz' })],
        vehicles: [vehicle('v1', 'c1', onRoute)],
      }),
    );
    expect(out.comparison.map((r) => r.carrier.id)).toEqual(['c1', 'c-empty']);
    const empty = out.comparison[1]!;
    expect(empty.vehicles).toBe(0);
    for (const ratio of [empty.obsadzenie, empty.gps, empty.porozumienie]) {
      expect(ratio).toEqual({ count: 0, total: 0, ratio: null, alarm: false });
    }
    const none = computeKontrola(input());
    expect(none.totals.obsadzenie).toEqual({ count: 0, total: 0, ratio: null, alarm: false });
    expect(none.totals.gps.alarm).toBe(false);
  });
});

describe('computeKontrola — A4 / A5 (postój, calendar days, docs/31 §3 п. 5–7)', () => {
  // postojDays = 7: idle 7 days is not «> 7», 8 days is.
  const vehicles = [
    vehicle('v-7', 'c1', { lastReturnAt: daysAgo(7) }),
    vehicle('v-8', 'c1', { lastReturnAt: daysAgo(8) }),
    // Returned 27.10 at 23:30 wall-clock → that calendar day → 8 days.
    vehicle('v-ret', 'c1', { lastReturnAt: new Date('2026-10-27T23:30:00.000Z') }),
    vehicle('v-old-route', 'c1', { lastReturnAt: daysAgo(100), ...onRoute }),
    vehicle('v-por-20', 'c1', { lastReturnAt: daysAgo(20), ...onAgreement }),
    vehicle('v-por-30', 'c1', { lastReturnAt: daysAgo(30), ...onAgreement }),
    vehicle('v-por-fresh', 'c1', { lastReturnAt: daysAgo(3), ...onAgreement }),
  ];
  const watchdogOf = vi.fn((v: KontrolaVehicleInput): KontrolaWatchdog =>
    v.id === 'v-por-20' ? { state: 'violated', deadlineAt: '2026-10-30', daysLeft: -3 } : counting(2),
  );
  const out = computeKontrola(input({ carriers: [carrier('c1')], vehicles, watchdogOf }));

  it('A4 = lifecycle daysSinceReturn > postojDays; an outing silences the clock', () => {
    expect(out.lists.postoj.map((r) => [r.vehicleId, r.daysSinceReturn])).toEqual([
      ['v-por-30', 30],
      ['v-por-20', 20],
      ['v-8', 8],
      ['v-ret', 8],
    ]);
    expect(out.totals.postoj.count).toBe(4);
  });

  it('A4 rows carry the anchor, its source and the lifecycle bucket', () => {
    const ret = out.lists.postoj.find((r) => r.vehicleId === 'v-ret')!;
    expect(ret).toMatchObject({ anchorAt: '2026-10-27', anchorSource: 'zjechal', lifecycleStatus: 'stojaca' });
    const old = out.lists.postoj.find((r) => r.vehicleId === 'v-por-30')!;
    expect(old).toMatchObject({ anchorSource: 'zjechal', lifecycleStatus: 'do_usuniecia', porozumienie: true });
    expect(out.lists.postoj.find((r) => r.vehicleId === 'v-8')!.porozumienie).toBe(false);
  });

  it('a truck without a zjechał yet is never «postój», even «na porozumieniu» (2026-11-12)', () => {
    const res = computeKontrola(
      input({
        carriers: [carrier('c1')],
        vehicles: [vehicle('v-new', 'c1'), vehicle('v-new-por', 'c1', onAgreement)],
        watchdogOf,
      }),
    );
    expect(res.lists.postoj).toEqual([]);
    expect(res.lists.porPostoj).toEqual([]);
    expect(res.totals.postoj.count).toBe(0);
    expect(res.totals.vehicles).toBe(2);
  });

  it('A5 ⊆ A4 ∩ A3, with the watchdog asked only for those rows', () => {
    const a4 = new Set(out.lists.postoj.map((r) => r.vehicleId));
    expect(out.lists.porPostoj.map((r) => r.vehicleId)).toEqual(['v-por-20', 'v-por-30']);
    for (const r of out.lists.porPostoj) {
      expect(a4.has(r.vehicleId)).toBe(true);
      expect(r.porozumienie).toBe(true);
    }
    expect(watchdogOf.mock.calls.map(([v]) => v.id).sort()).toEqual(['v-por-20', 'v-por-30']);
  });

  it('A5 rows carry the watchdog state; violated first; totals count the violated', () => {
    expect(out.lists.porPostoj[0]!.watchdog).toEqual({ state: 'violated', deadlineAt: '2026-10-30', daysLeft: -3 });
    expect(out.totals.porPostoj).toEqual({ count: 2, violated: 1 });
  });

  it('A5 urgency: counting by daysLeft ↑, rows without a counter last', () => {
    const res = computeKontrola(
      input({
        carriers: [carrier('c1')],
        vehicles: ['a', 'b', 'c'].map((id) => vehicle(id, 'c1', { lastReturnAt: daysAgo(20), ...onAgreement })),
        watchdogOf: (v) =>
          v.id === 'a'
            ? { state: 'inactive', deadlineAt: null, daysLeft: null }
            : v.id === 'b'
              ? counting(4)
              : counting(1),
      }),
    );
    expect(res.lists.porPostoj.map((r) => r.vehicleId)).toEqual(['c', 'b', 'a']);
  });

  it('postojDays comes from the thresholds', () => {
    const res = computeKontrola(
      input({
        carriers: [carrier('c1')],
        vehicles,
        watchdogOf,
        thresholds: { ...KONTROLA_DEFAULTS, postojDays: 20 },
      }),
    );
    expect(res.lists.postoj.map((r) => r.vehicleId)).toEqual(['v-por-30']);
  });
});

describe('computeKontrola — A6 «dni poniżej progu» (docs/31 §5.2)', () => {
  const vehicles = [vehicle('v1', 'c1'), vehicle('v2', 'c1', { planner: P_KOWALSKI })];
  const days = [
    day('v1', '2026-11-02', 0), // Mon, 0 km — low
    day('v1', '2026-11-03', 499, { explanation: EXPLAINED }), // Tue, low, explained
    day('v1', '2026-11-04', 500), // = threshold — not low
    day('v2', '2026-11-03', null), // idle — never low
    day('v2', '2026-11-07', 10), // Saturday without a Saturday guarantee
    day('v2', '2026-11-08', 10), // Sunday — never
    day('v2', '2026-10-30', 10), // outside the week
    day('v2', '2026-11-05', 120), // Thu — low
  ];
  const out = computeKontrola(input({ carriers: [carrier('c1')], vehicles, days }));

  it('counts drove < threshold on guarantee days of the week, km ↑', () => {
    expect(out.lists.ponizej.map((r) => [r.vehicleId, r.date, r.km])).toEqual([
      ['v1', '2026-11-02', 0],
      ['v2', '2026-11-05', 120],
      ['v1', '2026-11-03', 499],
    ]);
    expect(out.totals.ponizej).toEqual({ days: 3, unexplained: 2 });
    expect(out.lists.ponizej[2]!.explanation).toEqual(EXPLAINED);
  });

  it('a Saturday counts when the week has a Saturday guarantee', () => {
    const res = computeKontrola(
      input({
        carriers: [carrier('c1')],
        vehicles,
        days,
        guaranteeDays: guaranteeDaysOf(WEEK.dates, { '2026-W45': { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 300 } }),
      }),
    );
    expect(res.lists.ponizej.map((r) => r.date)).toContain('2026-11-07');
  });

  it('the threshold comes from the thresholds', () => {
    const res = computeKontrola(
      input({ carriers: [carrier('c1')], vehicles, days, thresholds: { ...KONTROLA_DEFAULTS, kmLowThreshold: 100 } }),
    );
    expect(res.lists.ponizej.map((r) => r.km)).toEqual([0]);
  });
});

describe('computeKontrola — planista rating (docs/31 §3 п. 13)', () => {
  const vehicles = [
    vehicle('v1', 'c1', { planner: P_NOWAK }),
    vehicle('v2', 'c1', { planner: P_NOWAK }),
    vehicle('v3', 'c2', { planner: P_KOWALSKI }),
    vehicle('v4', 'c2', { planner: null }),
    vehicle('v5', 'c2', { planner: null }),
  ];
  const days = [
    day('v1', '2026-11-02', 10),
    day('v3', '2026-11-02', 10),
    day('v3', '2026-11-03', 10),
    day('v3', '2026-11-04', 10, { explanation: EXPLAINED }),
    day('v4', '2026-11-02', 10),
    day('v4', '2026-11-03', 10),
    day('v5', '2026-11-03', 10),
    day('v5', '2026-11-04', 10),
    day('v5', '2026-11-05', 10),
  ];
  const out = computeKontrola(input({ carriers: [carrier('c1'), carrier('c2')], vehicles, days }));

  it('one row per planista, days ↓, «Bez planisty» last even with the most days', () => {
    expect(out.rating).toEqual([
      { planner: P_KOWALSKI, vehicles: 1, days: 3, unexplained: 2 },
      { planner: P_NOWAK, vehicles: 2, days: 1, unexplained: 1 },
      { planner: null, vehicles: 2, days: 5, unexplained: 5 },
    ]);
  });

  it('a planista with vehicles but no low days still has a row', () => {
    const res = computeKontrola(input({ carriers: [carrier('c1')], vehicles: [vehicle('v1', 'c1')] }));
    expect(res.rating).toEqual([{ planner: P_NOWAK, vehicles: 1, days: 0, unexplained: 0 }]);
  });

  it('no «Bez planisty» row when every vehicle has a planista', () => {
    expect(out.rating.filter((r) => r.planner === null)).toHaveLength(1);
    const res = computeKontrola(input({ carriers: [carrier('c1')], vehicles: vehicles.slice(0, 2), days }));
    expect(res.rating.some((r) => r.planner === null)).toBe(false);
  });
});

describe('computeKontrola — opiekun vs admin view, filters (docs/31 §3 п. 15)', () => {
  const carriers = [
    carrier('c1', { name: 'Kargo', opiekun: O_ANNA }),
    carrier('c2', { name: 'Trans-Pol', opiekun: O_BOGDAN }),
  ];
  const vehicles = [
    vehicle('v1', 'c1', { ...onRoute, planner: P_NOWAK }),
    vehicle('v2', 'c1', { planner: P_KOWALSKI }),
    vehicle('v3', 'c2', { planner: P_NOWAK }),
    vehicle('v4', 'c2', { planner: null }),
  ];

  it('opiekun view: no opiekun column, no opiekun options', () => {
    const out = computeKontrola(input({ carriers: [carriers[0]!], vehicles }));
    expect(out.comparison).toHaveLength(1);
    expect(out.comparison[0]).not.toHaveProperty('opiekun');
    expect(out.filterOptions.opiekunowie).toBeNull();
    expect(out.totals.vehicles).toBe(2);
  });

  it('admin view: opiekun per comparison row and the opiekun options', () => {
    const out = computeKontrola(input({ carriers, vehicles, withOpiekun: true }));
    expect(out.comparison.map((r) => [r.carrier.name, r.opiekun?.name])).toEqual([
      ['Trans-Pol', 'Bogdan'], // 0 % obsadzenie — worst first
      ['Kargo', 'Anna'], // 50 %
    ]);
    expect(out.filterOptions.opiekunowie).toEqual([O_ANNA, O_BOGDAN]);
    expect(out.totals.vehicles).toBe(4);
  });

  it('carrier filter narrows totals and comparison; the options stay unfiltered', () => {
    const out = computeKontrola(input({ carriers, vehicles, filters: { carrierId: 'c2' } }));
    expect(out.totals.vehicles).toBe(2);
    expect(out.comparison.map((r) => r.carrier.id)).toEqual(['c2']);
    expect(out.filterOptions.carriers.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(out.filterOptions.planisci).toEqual([P_KOWALSKI, P_NOWAK]);
  });

  it('opiekun filter (admin) narrows to his carriers', () => {
    const out = computeKontrola(
      input({ carriers, vehicles, withOpiekun: true, filters: { opiekun: O_BOGDAN.id } }),
    );
    expect(out.comparison.map((r) => r.carrier.id)).toEqual(['c2']);
    const none = computeKontrola(input({ carriers, vehicles, filters: { opiekun: KONTROLA_FILTER_NONE } }));
    expect(none.totals.vehicles).toBe(0);
    expect(none.comparison).toEqual([]);
  });

  it('planista filter narrows vehicles; the comparison keeps only carriers with his vehicles', () => {
    const out = computeKontrola(input({ carriers, vehicles, filters: { planista: P_KOWALSKI.id } }));
    expect(out.totals.vehicles).toBe(1);
    expect(out.comparison.map((r) => [r.carrier.id, r.vehicles])).toEqual([['c1', 1]]);
    expect(out.rating).toEqual([{ planner: P_KOWALSKI, vehicles: 1, days: 0, unexplained: 0 }]);
  });

  it('planista = none selects vehicles without a planista', () => {
    const out = computeKontrola(input({ carriers, vehicles, filters: { planista: KONTROLA_FILTER_NONE } }));
    expect(out.totals.vehicles).toBe(1);
    expect(out.rating).toEqual([{ planner: null, vehicles: 1, days: 0, unexplained: 0 }]);
  });

  it('per-carrier metrics add up to the totals', () => {
    const out = computeKontrola(input({ carriers, vehicles }));
    const sum = (pick: (r: (typeof out.comparison)[number]) => number) =>
      out.comparison.reduce((n, r) => n + pick(r), 0);
    expect(sum((r) => r.vehicles)).toBe(out.totals.vehicles);
    expect(sum((r) => r.obsadzenie.count)).toBe(out.totals.obsadzenie.count);
  });
});

describe('computeKontrola — envelope', () => {
  it('passes the thresholds, the week and freeGpsDevices (null by default) through', () => {
    const out = computeKontrola(input({ thresholds: { ...KONTROLA_DEFAULTS, kmLowThreshold: 450 } }));
    expect(out.thresholds.kmLowThreshold).toBe(450);
    expect(out.week).toMatchObject({ key: '2026-W45', kmFilledThrough: '2026-11-03', isCurrent: true });
    expect(out.freeGpsDevices).toBeNull();
    // docs/31 stage 10 — the registry count is passed through as is (not narrowed by the view).
    expect(computeKontrola(input({ freeGpsDevices: 3 })).freeGpsDevices).toBe(3);
    expect(computeKontrola(input({ freeGpsDevices: 0, filters: { carrierId: 'nope' } })).freeGpsDevices).toBe(0);
    expect(out.lists).toEqual({ ponizej: [], porPostoj: [], postoj: [] });
  });
});
