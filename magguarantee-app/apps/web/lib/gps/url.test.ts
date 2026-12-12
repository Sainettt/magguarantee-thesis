import { describe, expect, it } from 'vitest';

import {
  GPS_QUERY_MAX,
  gpsRegistryHref,
  gpsRegistrySearch,
  normalizeGpsQuery,
  parseGpsRegistryUrl,
  parseGpsStatusParam,
  toggleGpsStatus,
} from './url';

const params = (qs: string) => new URLSearchParams(qs);

describe('parseGpsRegistryUrl', () => {
  it('reads a known status and a trimmed search', () => {
    expect(parseGpsRegistryUrl(params('status=wolny&q=%20%204412%20553%20'))).toEqual({
      status: 'wolny',
      q: '4412 553',
    });
  });

  it('ignores an unknown status and an empty search', () => {
    expect(parseGpsRegistryUrl(params('status=do_zablokowania&q=%20'))).toEqual({
      status: null,
      q: '',
    });
    expect(parseGpsRegistryUrl(params(''))).toEqual({ status: null, q: '' });
  });

  it('caps the search at the api limit', () => {
    const long = 'x'.repeat(GPS_QUERY_MAX + 10);
    expect(normalizeGpsQuery(long)).toHaveLength(GPS_QUERY_MAX);
  });

  it.each(['uzywany', 'wolny', 'serwis'] as const)('accepts %s', (s) => {
    expect(parseGpsStatusParam(s)).toBe(s);
  });

  it('is case-sensitive like the api enum', () => {
    expect(parseGpsStatusParam('Wolny')).toBeNull();
  });
});

describe('gpsRegistrySearch / gpsRegistryHref', () => {
  it('drops empty filters and keeps a fixed order', () => {
    expect(gpsRegistrySearch({ q: '4412 553 101', status: 'uzywany' })).toBe(
      'status=uzywany&q=4412+553+101',
    );
    expect(gpsRegistrySearch({ status: null, q: '  ' })).toBe('');
  });

  it('builds the links into the registry', () => {
    expect(gpsRegistryHref()).toBe('/employee/gps');
    expect(gpsRegistryHref({ status: 'wolny' })).toBe('/employee/gps?status=wolny');
    expect(gpsRegistryHref({ q: '4412 553 101' })).toBe('/employee/gps?q=4412+553+101');
  });

  it('round-trips through the parser', () => {
    const state = { status: 'serwis' as const, q: 'nie łapie GSM' };
    expect(parseGpsRegistryUrl(params(gpsRegistrySearch(state)))).toEqual(state);
  });
});

describe('toggleGpsStatus', () => {
  it('sets, clears on a second press, and «Wszystkie» always clears', () => {
    expect(toggleGpsStatus(null, 'wolny')).toBe('wolny');
    expect(toggleGpsStatus('wolny', 'wolny')).toBeNull();
    expect(toggleGpsStatus('wolny', 'serwis')).toBe('serwis');
    expect(toggleGpsStatus('serwis', null)).toBeNull();
    expect(toggleGpsStatus(null, null)).toBeNull();
  });
});
