// docs/33 decisions 26 / 32 — the admin «Wyjazdy» status filter: URL ⇄ select
// value ⇄ api query. «Anulowane automatycznie» is
// `status=anulowany&cancelReason=auto_stale` (restored wyjazdy keep
// `cancelReason`, so `cancelReason` alone would also list them).

import { describe, expect, it } from 'vitest';
import { DelegationFiltersSchema } from '@magguarantee/shared';

import {
  AUTO_CANCELLED_FILTER,
  adminDelegationStatusQuery,
  parseAdminDelegationStatusFilter,
  withAdminDelegationStatusFilter,
} from './adminStatusFilter';

const params = (qs: string) => new URLSearchParams(qs);

describe('adminDelegationStatusQuery — select value → api filter', () => {
  it('«Anulowane automatycznie» → status=anulowany & cancelReason=auto_stale', () => {
    expect(adminDelegationStatusQuery(AUTO_CANCELLED_FILTER)).toEqual({
      status: 'anulowany',
      cancelReason: 'auto_stale',
    });
  });

  it('a plain status → status only', () => {
    expect(adminDelegationStatusQuery('anulowany')).toEqual({ status: 'anulowany' });
    expect(adminDelegationStatusQuery('zgloszony')).toEqual({ status: 'zgloszony' });
  });

  it('all statuses → nothing', () => {
    expect(adminDelegationStatusQuery('')).toEqual({});
  });

  it('the result passes the strict api filter schema', () => {
    const parsed = DelegationFiltersSchema.safeParse({
      limit: 50,
      ...adminDelegationStatusQuery(AUTO_CANCELLED_FILTER),
    });
    expect(parsed.success).toBe(true);
  });
});

describe('parseAdminDelegationStatusFilter — URL → select value', () => {
  it('reads the auto-cancel pair', () => {
    expect(
      parseAdminDelegationStatusFilter(params('status=anulowany&cancelReason=auto_stale')),
    ).toBe(AUTO_CANCELLED_FILTER);
  });

  it('reads a plain status', () => {
    expect(parseAdminDelegationStatusFilter(params('status=w_trasie'))).toBe('w_trasie');
    expect(
      parseAdminDelegationStatusFilter(params('status=anulowany&cancelReason=manual')),
    ).toBe('anulowany');
  });

  it('degrades to «all» on missing or hand-edited values', () => {
    expect(parseAdminDelegationStatusFilter(params(''))).toBe('');
    expect(parseAdminDelegationStatusFilter(params('status=nope'))).toBe('');
    // cancelReason alone is not a filter of this screen
    expect(parseAdminDelegationStatusFilter(params('cancelReason=auto_stale'))).toBe('');
  });
});

describe('withAdminDelegationStatusFilter — select value → URL', () => {
  it('writes the pair and keeps unrelated params', () => {
    const next = withAdminDelegationStatusFilter('foo=1', AUTO_CANCELLED_FILTER);
    expect(next.get('status')).toBe('anulowany');
    expect(next.get('cancelReason')).toBe('auto_stale');
    expect(next.get('foo')).toBe('1');
  });

  it('switching to a plain status drops cancelReason', () => {
    const next = withAdminDelegationStatusFilter(
      'status=anulowany&cancelReason=auto_stale',
      'zjechal',
    );
    expect(next.toString()).toBe('status=zjechal');
  });

  it('«all statuses» clears both', () => {
    expect(
      withAdminDelegationStatusFilter('status=anulowany&cancelReason=auto_stale', '').toString(),
    ).toBe('');
  });

  it('round-trips', () => {
    for (const value of ['', 'zgloszony', 'anulowany', AUTO_CANCELLED_FILTER] as const) {
      expect(
        parseAdminDelegationStatusFilter(withAdminDelegationStatusFilter('', value)),
      ).toBe(value);
    }
  });
});
