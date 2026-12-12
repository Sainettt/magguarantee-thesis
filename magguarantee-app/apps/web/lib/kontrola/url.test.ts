// docs/14 §20.3 «Общие правила» (docs/31, 2026-11-04) — the URL state of
// `/employee/opieka/kontrola` and the api query derived from it.

import { describe, expect, it } from 'vitest';
import { KontrolaQuerySchema, type KontrolaFilterOptions } from '@magguarantee/shared';

import {
  COMPARISON_SORT_KEYS,
  DEFAULT_COMPARISON_SORT,
  KONTROLA_ANCHOR,
  comparisonSortHref,
  dropUnknownKontrolaFilters,
  formatComparisonSort,
  hasKontrolaUrlFilters,
  kontrolaApiQuery,
  kontrolaHref,
  parseComparisonSort,
  parseKontrolaUrl,
  resolveWeekStart,
} from './url';

const CARRIER = '11111111-1111-4111-8111-111111111111';
const PLANISTA = '22222222-2222-4222-8222-222222222222';
const OPIEKUN = '33333333-3333-4333-8333-333333333333';
const CURRENT = '2026-W45';

const parse = (qs: string) => parseKontrolaUrl(new URLSearchParams(qs), CURRENT);

describe('parseKontrolaUrl', () => {
  it('empty → no filters, current week, default sort', () => {
    expect(parse('')).toEqual({
      carrier: null,
      planista: null,
      opiekun: null,
      week: null,
      sort: DEFAULT_COMPARISON_SORT,
    });
  });

  it('reads every param', () => {
    expect(
      parse(`carrier=${CARRIER}&planista=${PLANISTA}&opiekun=${OPIEKUN}&week=2026-W44&sort=-gps`),
    ).toEqual({
      carrier: CARRIER,
      planista: PLANISTA,
      opiekun: OPIEKUN,
      week: '2026-W44',
      sort: { id: 'gps', dir: 'desc' },
    });
  });

  it('`none` is the «Bez planisty» / «Bez opiekuna» bucket; not for carrier', () => {
    const s = parse('planista=none&opiekun=none&carrier=none');
    expect(s.planista).toBe('none');
    expect(s.opiekun).toBe('none');
    expect(s.carrier).toBeNull();
  });

  it('garbage degrades to «no filter» instead of a 400 from the strict api', () => {
    const s = parse('carrier=abc&planista=1&opiekun=x&week=2026-W60&sort=bogus');
    expect(s).toEqual(parse(''));
  });

  it('an explicit current week folds into null (one cache key with the strip)', () => {
    expect(parse(`week=${CURRENT}`).week).toBeNull();
  });
});

describe('comparison sort', () => {
  it('parses asc / desc and falls back to obsadzenie ↑', () => {
    expect(parseComparisonSort('porPostoj')).toEqual({ id: 'porPostoj', dir: 'asc' });
    expect(parseComparisonSort('-postoj')).toEqual({ id: 'postoj', dir: 'desc' });
    expect(parseComparisonSort(null)).toEqual({ id: 'obsadzenie', dir: 'asc' });
    expect(parseComparisonSort('-')).toEqual({ id: 'obsadzenie', dir: 'asc' });
  });

  it('formats; the default is omitted', () => {
    expect(formatComparisonSort({ id: 'obsadzenie', dir: 'asc' })).toBeNull();
    expect(formatComparisonSort({ id: 'obsadzenie', dir: 'desc' })).toBe('-obsadzenie');
    expect(formatComparisonSort({ id: 'nazwa', dir: 'asc' })).toBe('nazwa');
    expect(formatComparisonSort({ id: 'unknown', dir: 'asc' })).toBeNull();
  });

  it('every key round-trips', () => {
    for (const key of COMPARISON_SORT_KEYS) {
      for (const dir of ['asc', 'desc'] as const) {
        const raw = formatComparisonSort({ id: key, dir });
        expect(parseComparisonSort(raw)).toEqual({ id: key, dir });
      }
    }
  });
});

describe('kontrolaApiQuery', () => {
  const full = parse(
    `carrier=${CARRIER}&planista=none&opiekun=${OPIEKUN}&week=2026-W44&sort=-gps`,
  );

  it('admin: all four filters, never `sort` — and the strict schema accepts it', () => {
    const q = kontrolaApiQuery(full, { isAdmin: true });
    expect(q).toEqual({ carrier: CARRIER, planista: 'none', opiekun: OPIEKUN, week: '2026-W44' });
    expect(KontrolaQuerySchema.safeParse(q).success).toBe(true);
  });

  it('opiekun: no `opiekun` (it would be a 403)', () => {
    expect(kontrolaApiQuery(full, { isAdmin: false })).toEqual({
      carrier: CARRIER,
      planista: 'none',
      week: '2026-W44',
    });
  });

  it('no filters → {} (the strip / tab-dot query)', () => {
    expect(kontrolaApiQuery(parse(''), { isAdmin: true })).toEqual({});
  });
});

describe('links', () => {
  it('kontrolaHref — query string + anchor, defaults omitted', () => {
    expect(kontrolaHref()).toBe('/employee/opieka/kontrola');
    expect(kontrolaHref({}, KONTROLA_ANCHOR.postoj)).toBe(
      '/employee/opieka/kontrola#kontrola-postoj',
    );
    expect(
      kontrolaHref({ carrier: CARRIER, week: '2026-W44', sort: { id: 'gps', dir: 'desc' } }),
    ).toBe(`/employee/opieka/kontrola?carrier=${CARRIER}&week=2026-W44&sort=-gps`);
  });

  it('comparisonSortHref — the strip / tile link names the sort even when it is the default', () => {
    expect(comparisonSortHref({}, 'obsadzenie')).toBe(
      '/employee/opieka/kontrola?sort=obsadzenie#kontrola-porownanie',
    );
    expect(comparisonSortHref({ planista: PLANISTA, sort: { id: 'nazwa', dir: 'desc' } }, 'gps')).toBe(
      `/employee/opieka/kontrola?planista=${PLANISTA}&sort=gps#kontrola-porownanie`,
    );
  });

  it('hasKontrolaUrlFilters — week and sort are not filters', () => {
    expect(hasKontrolaUrlFilters(parse('week=2026-W44&sort=-gps'))).toBe(false);
    expect(hasKontrolaUrlFilters(parse('planista=none'))).toBe(true);
  });
});

describe('dropUnknownKontrolaFilters', () => {
  const FOREIGN = '44444444-4444-4444-8444-444444444444';
  const OPTIONS: KontrolaFilterOptions = {
    carriers: [{ id: CARRIER, login: 'transpol', name: 'Trans-Pol' }],
    planisci: [{ id: PLANISTA, name: 'Anna Nowak' }],
    opiekunowie: [{ id: OPIEKUN, name: 'Jan Kowalski' }],
  };

  it('every value among the options → unchanged, nothing dropped', () => {
    const s = parse(`carrier=${CARRIER}&planista=${PLANISTA}&opiekun=${OPIEKUN}&week=2026-W44`);
    const out = dropUnknownKontrolaFilters(s, OPTIONS);
    expect(out.dropped).toEqual([]);
    expect(out.state).toBe(s);
  });

  it('a foreign carrier / planista / opiekun is dropped; week and sort stay', () => {
    const s = parse(
      `carrier=${FOREIGN}&planista=${FOREIGN}&opiekun=${FOREIGN}&week=2026-W44&sort=-gps`,
    );
    const out = dropUnknownKontrolaFilters(s, OPTIONS);
    expect(out.dropped).toEqual(['carrier', 'planista', 'opiekun']);
    expect(out.state).toEqual({ ...s, carrier: null, planista: null, opiekun: null });
    expect(kontrolaApiQuery(out.state, { isAdmin: true })).toEqual({ week: '2026-W44' });
  });

  it('only the unknown one goes', () => {
    const out = dropUnknownKontrolaFilters(
      parse(`carrier=${FOREIGN}&planista=${PLANISTA}`),
      OPTIONS,
    );
    expect(out.dropped).toEqual(['carrier']);
    expect(out.state.planista).toBe(PLANISTA);
  });

  it('`none` («Bez planisty» / «Bez opiekuna») is always kept', () => {
    const out = dropUnknownKontrolaFilters(parse('planista=none&opiekun=none'), {
      carriers: [],
      planisci: [],
      opiekunowie: [],
    });
    expect(out.dropped).toEqual([]);
    expect(out.state.planista).toBe('none');
    expect(out.state.opiekun).toBe('none');
  });

  it('an opiekun answer (`opiekunowie: null`) drops a stale `?opiekun=` id', () => {
    const out = dropUnknownKontrolaFilters(parse(`opiekun=${OPIEKUN}`), {
      ...OPTIONS,
      opiekunowie: null,
    });
    expect(out.dropped).toEqual(['opiekun']);
  });
});

describe('resolveWeekStart', () => {
  const TODAY = '2026-11-05'; // Thursday of 2026-W45

  it('the URL week wins over the stale data of the previous key', () => {
    expect(
      resolveWeekStart({ urlWeek: '2026-W43', dataWeekStart: '2026-10-26', today: TODAY }),
    ).toBe('2026-10-19');
  });

  it('no URL week → the data week', () => {
    expect(resolveWeekStart({ urlWeek: null, dataWeekStart: '2026-11-02', today: TODAY })).toBe(
      '2026-11-02',
    );
  });

  it('neither → the Monday of today', () => {
    expect(resolveWeekStart({ urlWeek: null, dataWeekStart: undefined, today: TODAY })).toBe(
      '2026-11-02',
    );
    expect(resolveWeekStart({ urlWeek: null, dataWeekStart: null, today: '2026-11-08' })).toBe(
      '2026-11-02',
    );
  });

  it('a malformed URL week is ignored', () => {
    expect(resolveWeekStart({ urlWeek: '2026-W60', dataWeekStart: null, today: TODAY })).toBe(
      '2026-11-02',
    );
  });
});
