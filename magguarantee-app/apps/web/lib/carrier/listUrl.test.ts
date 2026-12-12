import { describe, expect, it } from 'vitest';

import {
  CARRIER_CLAIMS_FILTER_PARAMS,
  CARRIER_DELEGATIONS_FILTER_PARAMS,
  carrierClaimDetailHref,
  carrierClaimsListHref,
  carrierClaimsListSearch,
  carrierClaimsQuery,
  carrierDelegationsQuery,
  claimsSortParam,
  clearFiltersPatch,
  hasCarrierClaimsFilters,
  hasCarrierDelegationsFilters,
  parseCarrierClaimsFilters,
  parseCarrierDelegationsFilters,
  searchTermParam,
} from './listUrl';

const VEHICLE = '11111111-1111-4111-8111-111111111111';
const params = (search: string) => new URLSearchParams(search);

describe('searchTermParam — `?q=` from 2 characters (§27.6)', () => {
  it('trims and drops short / blank terms', () => {
    expect(searchTermParam('  wgm ')).toBe('wgm');
    expect(searchTermParam('ab')).toBe('ab');
    expect(searchTermParam('a')).toBeNull();
    expect(searchTermParam(' a ')).toBeNull();
    expect(searchTermParam('   ')).toBeNull();
  });

  it('a lower minimum for client-side searches', () => {
    expect(searchTermParam('a', 1)).toBe('a');
    expect(searchTermParam('  ', 1)).toBeNull();
  });
});

describe('«Wyjazdy» — the URL filters', () => {
  it('reads every filter', () => {
    expect(
      parseCarrierDelegationsFilters(
        params('q=WGM+12&status=w_trasie&from=2026-12-01&to=2026-12-31&open=x'),
      ),
    ).toEqual({ q: 'WGM 12', status: 'w_trasie', from: '2026-12-01', to: '2026-12-31' });
  });

  it('ignores unknown and malformed values (as «Wszystkie»)', () => {
    expect(
      parseCarrierDelegationsFilters(params('q=a&status=xyz&from=2026-02-30&to=jutro')),
    ).toEqual({ q: '', status: '', from: '', to: '' });
    expect(parseCarrierDelegationsFilters(params(''))).toEqual({ q: '', status: '', from: '', to: '' });
  });

  it('the api query: Warsaw day bounds, nothing empty, no cursor', () => {
    expect(
      carrierDelegationsQuery({ q: 'kowalski', status: 'zjechal', from: '2026-12-01', to: '2026-12-31' }),
    ).toEqual({
      limit: 50,
      status: 'zjechal',
      q: 'kowalski',
      from: '2026-11-30T23:00:00.000Z',
      to: '2026-12-31T22:59:59.999Z',
    });
    expect(carrierDelegationsQuery({ q: '', status: '', from: '', to: '' })).toEqual({ limit: 50 });
    expect(carrierDelegationsQuery({ q: '', status: '', from: '', to: '2026-07-31' })).toEqual({
      limit: 50,
      to: '2026-07-31T21:59:59.999Z',
    });
  });

  it('a filter is active while any of the four is set', () => {
    expect(hasCarrierDelegationsFilters({ q: '', status: '', from: '', to: '' })).toBe(false);
    expect(hasCarrierDelegationsFilters({ q: 'ab', status: '', from: '', to: '' })).toBe(true);
    expect(hasCarrierDelegationsFilters({ q: '', status: '', from: '', to: '2026-12-31' })).toBe(true);
  });

  it('«Wyczyść filtry» removes the filters, keeps `open`', () => {
    expect(clearFiltersPatch(CARRIER_DELEGATIONS_FILTER_PARAMS)).toEqual({
      q: null,
      status: null,
      from: null,
      to: null,
    });
  });
});

describe('«Wnioski» — the URL filters and sort', () => {
  it('reads every parameter', () => {
    expect(
      parseCarrierClaimsFilters(
        params(
          `q=GWA%2F001&status=OCZEKUJE_NA_AUTORYZACJE&vehicle=${VEHICLE}&from=2026-10-01&to=2026-12-31&sort=oldest`,
        ),
      ),
    ).toEqual({
      q: 'GWA/001',
      status: 'OCZEKUJE_NA_AUTORYZACJE',
      vehicle: VEHICLE,
      from: '2026-10-01',
      to: '2026-12-31',
      sort: 'oldest',
    });
  });

  it('unknown values fall back: status / vehicle «Wszystkie», sort «Najnowsze»', () => {
    expect(
      parseCarrierClaimsFilters(params('status=PAID&vehicle=wgm1234&sort=cheapest&from=x')),
    ).toEqual({ q: '', status: '', vehicle: '', from: '', to: '', sort: 'newest' });
  });

  it('the api query: dates as they are, «Najnowsze» not sent', () => {
    expect(
      carrierClaimsQuery({
        q: 'wgm',
        status: 'ZAAKCEPTOWANO',
        vehicle: VEHICLE,
        from: '2026-10-01',
        to: '2026-12-31',
        sort: 'oldest',
      }),
    ).toEqual({
      limit: 50,
      q: 'wgm',
      status: 'ZAAKCEPTOWANO',
      vehicleId: VEHICLE,
      from: '2026-10-01',
      to: '2026-12-31',
      sort: 'oldest',
    });
    expect(
      carrierClaimsQuery({ q: '', status: '', vehicle: '', from: '', to: '', sort: 'newest' }),
    ).toEqual({ limit: 50 });
  });

  it('sort is not a filter; «Najnowsze» leaves the address', () => {
    const none = { q: '', status: '', vehicle: '', from: '', to: '', sort: 'oldest' } as const;
    expect(hasCarrierClaimsFilters(none)).toBe(false);
    expect(hasCarrierClaimsFilters({ ...none, vehicle: VEHICLE })).toBe(true);
    expect(claimsSortParam('newest')).toBeNull();
    expect(claimsSortParam('oldest')).toBe('oldest');
    expect(clearFiltersPatch(CARRIER_CLAIMS_FILTER_PARAMS)).not.toHaveProperty('sort');
  });
});

describe('claim detail ↔ list — «Wstecz» keeps the filters (§27.7.3, §25.12)', () => {
  it('the detail href carries only the list parameters, in a fixed order', () => {
    expect(
      carrierClaimDetailHref('GWA/001/09/26', `sort=oldest&status=ZAAKCEPTOWANO&foo=1&q=&vehicle=${VEHICLE}`),
    ).toBe(`/carrier/claims/GWA%2F001%2F09%2F26?status=ZAAKCEPTOWANO&vehicle=${VEHICLE}&sort=oldest`);
  });

  it('without filters the hrefs are the plain ones', () => {
    expect(carrierClaimDetailHref('GWA/001/09/26')).toBe('/carrier/claims/GWA%2F001%2F09%2F26');
    expect(carrierClaimsListHref('')).toBe('/carrier/claims');
    expect(carrierClaimsListHref('?unrelated=1')).toBe('/carrier/claims');
  });

  it('«Wstecz» reads the detail’s own query string back into the list', () => {
    const detail = carrierClaimDetailHref('GWA/002/12/26', '?q=wgm+12&from=2026-12-01&to=2026-12-31');
    const search = detail.slice(detail.indexOf('?'));
    expect(carrierClaimsListHref(search)).toBe('/carrier/claims?q=wgm+12&from=2026-12-01&to=2026-12-31');
    expect(parseCarrierClaimsFilters(new URLSearchParams(carrierClaimsListSearch(search)))).toMatchObject({
      q: 'wgm 12',
      from: '2026-12-01',
      to: '2026-12-31',
    });
  });
});
