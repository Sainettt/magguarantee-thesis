import { describe, expect, it } from 'vitest';

import { withUrlParams } from './urlParams';

describe('withUrlParams — the next query string (§27.15.2)', () => {
  it('sets, replaces and keeps the other parameters in place', () => {
    expect(withUrlParams('?status=zjechal&open=x', { q: 'wgm' })).toBe(
      '?status=zjechal&open=x&q=wgm',
    );
    expect(withUrlParams('status=zjechal&q=old', { q: 'new' })).toBe('?status=zjechal&q=new');
  });

  it('drops empty values — null, undefined, blank', () => {
    expect(withUrlParams('?q=wgm&status=zjechal', { q: null })).toBe('?status=zjechal');
    expect(withUrlParams('?q=wgm', { q: undefined })).toBe('');
    expect(withUrlParams('?q=wgm', { q: '   ' })).toBe('');
    expect(withUrlParams('', { status: '' })).toBe('');
  });

  it('several keys at once (the «Wyczyść filtry» patch)', () => {
    expect(
      withUrlParams('?q=ab&status=w_trasie&from=2026-12-01&to=2026-12-31&open=id', {
        q: null,
        status: null,
        from: null,
        to: null,
      }),
    ).toBe('?open=id');
  });

  it('encodes values (a claim number with slashes, spaces)', () => {
    expect(withUrlParams('', { q: 'GWA/001 09' })).toBe('?q=GWA%2F001+09');
    expect(new URLSearchParams(withUrlParams('', { q: 'GWA/001 09' })).get('q')).toBe('GWA/001 09');
  });
});
