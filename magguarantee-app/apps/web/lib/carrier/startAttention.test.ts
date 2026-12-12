// docs/14 §27.5.1 (docs/42 stage 5) — «Wymaga uwagi» of the carrier «Start»:
// which items and when, their order, the actions (the Porozumienie row's rule
// for items 2 / 4, the blocked carrier, item 1 before / after «Moja firma»),
// the caps with «+ {count} więcej», the header badge, and the dates.

import { DELEGATION_NO_GPS_AT_DEPARTURE, type GuaranteeComplianceItem } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import {
  buildStartAttention,
  claimableTripSpan,
  fleetPendingHref,
  START_ATTENTION_CAP,
  type StartAttention,
  type StartAttentionItem,
  type StartAttentionSources,
  type StartClaimableFacts,
  type StartInTransitFacts,
} from './startAttention';
import { dayMonthOfDate, dayMonthOfInstant } from './startDates';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function watchdog(
  n: number,
  over: Partial<GuaranteeComplianceItem> = {},
): GuaranteeComplianceItem {
  return {
    vehicleId: uuid(n),
    plateNumber: `WGM${1000 + n}`,
    sideNumber: String(100 + n),
    anchorAt: '2026-11-20',
    anchorSource: 'zjechal',
    deadlineAt: '2026-12-08',
    daysLeft: -3,
    state: 'violated',
    openEpisode: null,
    lateDelegation: null,
    ...over,
  };
}

const violated = (n: number, daysLeft = -3, deadlineAt = '2026-12-08') =>
  watchdog(n, { state: 'violated', daysLeft, deadlineAt });
const dueSoon = (n: number, daysLeft = 2, deadlineAt = '2026-12-13') =>
  watchdog(n, { state: 'counting', daysLeft, deadlineAt });

function trip(n: number, over: Partial<StartInTransitFacts> = {}): StartInTransitFacts {
  return {
    id: uuid(500 + n),
    vehicle: { plateNumber: `WGM${2000 + n}`, sideNumber: null },
    plannedReturnAt: '2026-12-06',
    returnOverdue: true,
    ...over,
  };
}

function returned(n: number, over: Partial<StartClaimableFacts> = {}): StartClaimableFacts {
  return {
    id: uuid(900 + n),
    vehicle: { plateNumber: `WGM${3000 + n}`, sideNumber: '9' },
    claimId: null,
    claimIneligibleReason: null,
    departureAt: '2026-12-01T07:00:00.000Z',
    actualDepartureAt: '2026-12-01T08:00:00.000Z',
    actualReturnAt: '2026-12-05T18:30:00.000Z',
    plannedReturnAt: '2026-12-06',
    ...over,
  };
}

function sources(over: Partial<StartAttentionSources> = {}): StartAttentionSources {
  return {
    carrier: { pendingFields: [], pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 } },
    compliance: [],
    fleetVehicles: [],
    inTransit: [],
    claimable: [],
    documents: null,
    ...over,
  };
}

const READY = { companyReady: true };
const NOT_READY = { companyReady: false };

const items = (a: StartAttention): StartAttentionItem[] =>
  a.rows.flatMap((r) => (r.type === 'item' ? [r.item] : []));
const kinds = (a: StartAttention) => a.rows.map((r) => (r.type === 'item' ? r.item.kind : `more:${r.kind}`));

describe('startAttention — nothing to do', () => {
  it('no items, no badge (the calm line)', () => {
    const a = buildStartAttention(sources(), NOT_READY);
    expect(a).toEqual({ rows: [], total: 0, badgeTone: null });
  });

  it('calm states are not items: ok_active, counting with room, inactive, an on-time trip', () => {
    const a = buildStartAttention(
      sources({
        compliance: [
          watchdog(1, { state: 'ok_active', daysLeft: null, deadlineAt: null }),
          watchdog(2, { state: 'counting', daysLeft: 4 }),
          watchdog(3, { state: 'inactive', daysLeft: null, deadlineAt: null }),
        ],
        inTransit: [trip(1, { returnOverdue: false }), trip(2, { returnOverdue: undefined })],
        documents: { expired: 0, expiring: 0 },
      }),
      READY,
    );
    expect(a.total).toBe(0);
  });
});

describe('startAttention — the §27.5.1 order', () => {
  it('company · violated · late return · due soon · claimable · fleet · expired docs · expiring docs', () => {
    // Item 1 and item 5 exclude each other (a blocked carrier gets no item 5) —
    // the order of item 1 is checked separately below.
    const a = buildStartAttention(
      sources({
        carrier: { pendingFields: [], pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 } },
        compliance: [dueSoon(2), violated(1)],
        inTransit: [trip(1)],
        claimable: [returned(1)],
        documents: { expired: 1, expiring: 2 },
      }),
      READY,
    );
    expect(kinds(a)).toEqual([
      'violated',
      'returnOverdue',
      'dueSoon',
      'claimable',
      'fleetPending',
      'docsExpired',
      'docsExpiring',
    ]);
  });

  it('item 1 comes first', () => {
    const a = buildStartAttention(
      sources({
        carrier: { pendingFields: ['nip'], pendingFleet: { vehicles: 0, trailers: 2, drivers: 0 } },
        compliance: [violated(1)],
      }),
      READY,
    );
    expect(kinds(a)).toEqual(['companyPending', 'violated', 'fleetPending']);
  });
});

describe('startAttention — item 1, the company waits for myfloat', () => {
  const blocked = sources({
    carrier: { pendingFields: ['accountEur'], pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 } },
  });

  it('before «Moja firma» exists (stage 7): the text, no button', () => {
    const [item] = items(buildStartAttention(blocked, NOT_READY));
    expect(item).toMatchObject({ kind: 'companyPending', tone: 'warning', action: null });
  });

  it('once «Moja firma» exists: «Zobacz» → /carrier/company', () => {
    const [item] = items(buildStartAttention(blocked, READY));
    expect(item?.action).toEqual({ kind: 'view', href: '/carrier/company' });
  });

  it('no pending fields — no item 1', () => {
    expect(kinds(buildStartAttention(sources(), READY))).not.toContain('companyPending');
  });
});

describe('startAttention — items 2 and 4, the porozumienie deadline', () => {
  it('worst first (compareByUrgency), the tone, the deadline «DD.MM», the plate-first label', () => {
    const a = buildStartAttention(
      sources({
        compliance: [violated(1, -1, '2026-12-10'), violated(2, -5, '2026-12-06'), dueSoon(3, 3), dueSoon(4, 0, '2026-12-11')],
      }),
      READY,
    );
    const rows = items(a);
    expect(rows.map((i) => i.id)).toEqual([
      `violated:${uuid(2)}`,
      `violated:${uuid(1)}`,
      `dueSoon:${uuid(4)}`,
      `dueSoon:${uuid(3)}`,
    ]);
    expect(rows[0]).toMatchObject({ kind: 'violated', tone: 'danger', vehicle: 'WGM1002 · 102', date: '06.12' });
    expect(rows[2]).toMatchObject({ kind: 'dueSoon', tone: 'warning', date: '11.12' });
  });

  it('«Zgłoś wyjazd» → the new-trip form with the tractor', () => {
    const [item] = items(buildStartAttention(sources({ compliance: [violated(7)] }), READY));
    expect(item?.action).toEqual({
      kind: 'reportTrip',
      href: `/carrier/delegations/new?vehicleId=${uuid(7)}`,
    });
  });

  it('the Porozumienie rule: an earlier report, «czeka na przypisanie», «czeka na uzupełnienie» → «Zobacz»', () => {
    const late = watchdog(1, {
      state: 'counting',
      daysLeft: 1,
      lateDelegation: { id: uuid(70), status: 'zgloszony', departureDate: '2026-12-20' },
    });
    const a = buildStartAttention(
      sources({
        compliance: [late, violated(2), violated(3), violated(4)],
        fleetVehicles: [
          { id: uuid(2), awaitingAssignment: true, departureBlocked: false },
          { id: uuid(3), awaitingAssignment: false, departureBlocked: true },
          { id: uuid(4), awaitingAssignment: false, departureBlocked: false },
        ],
      }),
      READY,
    );
    const actionOf = (id: string) => items(a).find((i) => i.id.endsWith(id))?.action;
    const porozumienie = { kind: 'view', href: '/carrier/porozumienie' };
    expect(actionOf(uuid(1))).toEqual(porozumienie);
    expect(actionOf(uuid(2))).toEqual(porozumienie);
    expect(actionOf(uuid(3))).toEqual(porozumienie);
    expect(actionOf(uuid(4))?.kind).toBe('reportTrip');
  });

  it('the fleet unknown (failed read): rows keep «Zgłoś wyjazd»', () => {
    const [item] = items(
      buildStartAttention(sources({ compliance: [violated(1)], fleetVehicles: undefined }), READY),
    );
    expect(item?.action?.kind).toBe('reportTrip');
  });

  it('a blocked carrier: every watchdog action is «Zobacz» → Porozumienie', () => {
    const a = buildStartAttention(
      sources({
        carrier: { pendingFields: ['nip'], pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 } },
        compliance: [violated(1), dueSoon(2)],
      }),
      READY,
    );
    for (const item of items(a).filter((i) => i.kind !== 'companyPending')) {
      expect(item.action).toEqual({ kind: 'view', href: '/carrier/porozumienie' });
    }
  });
});

describe('startAttention — item 3, the late return', () => {
  it('only `returnOverdue`, the longest overdue first, «Zobacz» → the trip card', () => {
    const a = buildStartAttention(
      sources({
        inTransit: [
          trip(1, { plannedReturnAt: '2026-12-08' }),
          trip(2, { returnOverdue: false }),
          trip(3, { plannedReturnAt: '2026-12-03' }),
        ],
      }),
      READY,
    );
    const rows = items(a);
    expect(rows.map((i) => i.id)).toEqual([`returnOverdue:${uuid(503)}`, `returnOverdue:${uuid(501)}`]);
    expect(rows[0]).toMatchObject({
      kind: 'returnOverdue',
      tone: 'warning',
      vehicle: 'WGM2003',
      date: '03.12',
      action: { kind: 'view', href: `/carrier/delegations?open=${uuid(503)}` },
    });
  });

  it('a trip without a tractor reads «—»', () => {
    const [item] = items(buildStartAttention(sources({ inTransit: [trip(1, { vehicle: null })] }), READY));
    expect(item).toMatchObject({ vehicle: '—' });
  });
});

describe('startAttention — item 5, a returned trip without a claim', () => {
  it('only covered trips without a claim; «Złóż wniosek» → the form with the trip', () => {
    const a = buildStartAttention(
      sources({
        claimable: [
          returned(1),
          returned(2, { claimIneligibleReason: DELEGATION_NO_GPS_AT_DEPARTURE }),
          returned(3, { claimId: uuid(999) }),
        ],
      }),
      READY,
    );
    const rows = items(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'claimable',
      tone: 'muted',
      vehicle: 'WGM3001 · 9',
      from: '01.12',
      to: '05.12',
      action: { kind: 'fileClaim', href: `/carrier/claims/new?delegation=${uuid(901)}` },
    });
  });

  it('hidden while the carrier is blocked', () => {
    const a = buildStartAttention(
      sources({
        carrier: { pendingFields: ['nip'], pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 } },
        claimable: [returned(1)],
      }),
      NOT_READY,
    );
    expect(kinds(a)).toEqual(['companyPending']);
  });

  it('the span: the actual days (wall-clock UTC, unshifted), the plan as a fallback', () => {
    expect(
      claimableTripSpan(returned(1, { actualDepartureAt: '2026-12-01T23:30:00.000Z', actualReturnAt: '2026-12-05T23:30:00.000Z' })),
    ).toEqual({ from: '01.12', to: '05.12' });
    const legacy = returned(2, {
      departureAt: '2026-11-28T12:00:00.000Z',
      actualDepartureAt: null,
      actualReturnAt: null,
      plannedReturnAt: '2026-12-04',
    });
    expect(claimableTripSpan(legacy)).toEqual({ from: dayMonthOfInstant(legacy.departureAt), to: '04.12' });
    expect(claimableTripSpan(legacy).from).toBe('28.11');
  });
});

describe('startAttention — item 6, the fleet waits for myfloat', () => {
  it('one row with the total, to the first «Flota» tab that has marks', () => {
    const a = buildStartAttention(
      sources({ carrier: { pendingFields: [], pendingFleet: { vehicles: 0, trailers: 2, drivers: 1 } } }),
      READY,
    );
    expect(items(a)).toEqual([
      {
        kind: 'fleetPending',
        id: 'fleetPending',
        tone: 'warning',
        count: 3,
        action: { kind: 'view', href: '/carrier/fleet?tab=drivers' },
      },
    ]);
  });

  it('the tab order is Ciągniki · Kierowcy · Naczepy; «Ciągniki» is the bare path', () => {
    expect(fleetPendingHref({ vehicles: 1, trailers: 1, drivers: 1 })).toBe('/carrier/fleet');
    expect(fleetPendingHref({ vehicles: 0, trailers: 1, drivers: 1 })).toBe('/carrier/fleet?tab=drivers');
    expect(fleetPendingHref({ vehicles: 0, trailers: 4, drivers: 0 })).toBe('/carrier/fleet?tab=trailers');
  });
});

describe('startAttention — item 7, documents (with the right only)', () => {
  it('expired and expiring are two rows, expired first, both → Dokumenty', () => {
    const a = buildStartAttention(sources({ documents: { expired: 2, expiring: 1 } }), READY);
    expect(items(a)).toEqual([
      { kind: 'docsExpired', id: 'docsExpired', tone: 'warning', count: 2, action: { kind: 'view', href: '/carrier/dokumenty' } },
      { kind: 'docsExpiring', id: 'docsExpiring', tone: 'warning', count: 1, action: { kind: 'view', href: '/carrier/dokumenty' } },
    ]);
  });

  it('only one of the two when the other is 0; nothing without the right (`null`)', () => {
    expect(kinds(buildStartAttention(sources({ documents: { expired: 0, expiring: 3 } }), READY))).toEqual([
      'docsExpiring',
    ]);
    expect(kinds(buildStartAttention(sources({ documents: { expired: 1, expiring: 0 } }), READY))).toEqual([
      'docsExpired',
    ]);
    expect(buildStartAttention(sources({ documents: null }), READY).total).toBe(0);
  });
});

describe('startAttention — caps and «+ {count} więcej»', () => {
  it(`at most ${START_ATTENTION_CAP} of a kind, then a row to the full list`, () => {
    const a = buildStartAttention(
      sources({
        compliance: [violated(1), violated(2), violated(3), violated(4), violated(5), dueSoon(6), dueSoon(7), dueSoon(8), dueSoon(9)],
        inTransit: [trip(1), trip(2), trip(3), trip(4)],
        claimable: [returned(1), returned(2), returned(3), returned(4), returned(5), returned(6)],
      }),
      READY,
    );
    expect(kinds(a)).toEqual([
      'violated',
      'violated',
      'violated',
      'more:violated',
      'returnOverdue',
      'returnOverdue',
      'returnOverdue',
      'more:returnOverdue',
      'dueSoon',
      'dueSoon',
      'dueSoon',
      'more:dueSoon',
      'claimable',
      'claimable',
      'claimable',
      'more:claimable',
    ]);
    const more = a.rows.flatMap((r) => (r.type === 'more' ? [[r.kind, r.count, r.href]] : []));
    expect(more).toEqual([
      ['violated', 2, '/carrier/porozumienie'],
      ['returnOverdue', 1, '/carrier/delegations?status=w_trasie'],
      ['dueSoon', 1, '/carrier/porozumienie'],
      ['claimable', 3, '/carrier/delegations?status=zjechal'],
    ]);
    // The badge counts every item, not the rows on screen.
    expect(a.total).toBe(5 + 4 + 4 + 6);
  });

  it('exactly three — no «więcej» row', () => {
    const a = buildStartAttention(sources({ compliance: [violated(1), violated(2), violated(3)] }), READY);
    expect(kinds(a)).toEqual(['violated', 'violated', 'violated']);
  });
});

describe('startAttention — the header badge', () => {
  it('`danger` with any violated tractor, else `warning`', () => {
    expect(buildStartAttention(sources({ compliance: [violated(1), dueSoon(2)] }), READY)).toMatchObject({
      total: 2,
      badgeTone: 'danger',
    });
    expect(
      buildStartAttention(sources({ compliance: [dueSoon(2)], claimable: [returned(1)] }), READY),
    ).toMatchObject({ total: 2, badgeTone: 'warning' });
    expect(
      buildStartAttention(
        sources({ carrier: { pendingFields: ['nip'], pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 } } }),
        NOT_READY,
      ),
    ).toMatchObject({ total: 1, badgeTone: 'warning' });
  });
});

describe('startDates', () => {
  it('a calendar day or a wall-clock UTC value: the raw date part', () => {
    expect(dayMonthOfDate('2026-12-06')).toBe('06.12');
    expect(dayMonthOfDate('2026-12-31T23:30:00.000Z')).toBe('31.12');
  });

  it('a true instant: the local day (midday — the same in every zone)', () => {
    expect(dayMonthOfInstant('2026-12-02T12:00:00.000Z')).toBe('02.12');
  });
});
