// docs/14 §19.12.1 / §19.12.2 — the mode every creator acts on (the api's
// answer + the lazy auto-off, D8: unknown or failed → off) and the banner's
// «hide for this session» token (D4).

import { describe, expect, it } from 'vitest';

import {
  DATA_FILL_MODE_BANNER_STORAGE_KEY,
  DATA_FILL_MODE_OFF,
  bannerDismissToken,
  dataFillModeView,
  isBannerDismissed,
} from './dataFillMode';

const TODAY = '2026-11-20';

describe('dataFillModeView — §19.12.1', () => {
  it('no answer yet (loading, no right) → off', () => {
    expect(dataFillModeView(undefined, false, TODAY)).toEqual(DATA_FILL_MODE_OFF);
  });

  it('a failed read → off, even over a stale «on» (D8)', () => {
    expect(dataFillModeView({ active: true, until: null }, true, TODAY)).toEqual(DATA_FILL_MODE_OFF);
  });

  it('the api says off → off', () => {
    expect(dataFillModeView({ active: false, until: null }, false, TODAY)).toEqual(DATA_FILL_MODE_OFF);
  });

  it('on without an end date → on, until null', () => {
    expect(dataFillModeView({ active: true, until: null }, false, TODAY)).toEqual({
      active: true,
      until: null,
    });
  });

  it('on until a later day / today (inclusive) → on, with the date', () => {
    expect(dataFillModeView({ active: true, until: '2026-11-30' }, false, TODAY)).toEqual({
      active: true,
      until: '2026-11-30',
    });
    expect(dataFillModeView({ active: true, until: TODAY }, false, TODAY).active).toBe(true);
  });

  it('the lazy auto-off: a tab left open past `until` stops on its own', () => {
    // The api answered «on» yesterday; today in Warsaw is past the end day.
    expect(dataFillModeView({ active: true, until: '2026-11-19' }, false, TODAY)).toEqual(
      DATA_FILL_MODE_OFF,
    );
  });

  it('a malformed date fails closed (the strict forms are the safe side)', () => {
    expect(dataFillModeView({ active: true, until: '2026-13-40' }, false, TODAY).active).toBe(false);
  });
});

describe('the banner «×» — §19.12.2, D4', () => {
  it('the token is the date it was hidden for, `none` without one', () => {
    expect(bannerDismissToken('2026-11-30')).toBe('2026-11-30');
    expect(bannerDismissToken(null)).toBe('none');
  });

  it('hidden only while the stored token is the CURRENT date', () => {
    expect(isBannerDismissed('2026-11-30', '2026-11-30')).toBe(true);
    expect(isBannerDismissed('none', null)).toBe(true);
    // Another date → shown again; never hidden → shown.
    expect(isBannerDismissed('2026-11-30', '2026-12-15')).toBe(false);
    expect(isBannerDismissed('none', '2026-11-30')).toBe(false);
    expect(isBannerDismissed('2026-11-30', null)).toBe(false);
    expect(isBannerDismissed(null, null)).toBe(false);
  });

  it('the storage key of §19.12.2', () => {
    expect(DATA_FILL_MODE_BANNER_STORAGE_KEY).toBe('magguarantee.dataFillModeBanner');
  });
});
