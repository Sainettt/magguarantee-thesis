// Fractional daily km + the default-idle Sunday display rule
// (`src/domain/daily-km.ts`, docs/34 decisions 3, 7, 10, 21; 2026-11-09).

import { describe, expect, it } from 'vitest';

import {
  DAILY_KM_MAX,
  isDailyKmTenths,
  isDefaultIdleSunday,
  isValidDailyKm,
  roundKm,
} from '../src/domain/daily-km';

describe('isDailyKmTenths — at most one decimal place', () => {
  it.each([0, 1, 540, 632.7, 0.1, 0.3, 0.1 + 0.2, 999_999.9, 1_000_000])('%d ⇒ true', (km) => {
    expect(isDailyKmTenths(km)).toBe(true);
  });

  it.each([0.05, 632.75, 1.01, 0.123, Number.NaN, Number.POSITIVE_INFINITY])('%d ⇒ false', (km) => {
    expect(isDailyKmTenths(km)).toBe(false);
  });

  it('tolerates the float noise of a COMPUTED one-decimal value ((0.1 + 0.2) × 10 is not an integer)', () => {
    expect(Number.isInteger((0.1 + 0.2) * 10)).toBe(false);
    expect(isDailyKmTenths(0.1 + 0.2)).toBe(true);
    expect(isDailyKmTenths(632.7 - 0.1 + 0.1)).toBe(true);
  });

  it('accepts every tenth of 0 … 2000 km', () => {
    const refused: number[] = [];
    for (let tenths = 0; tenths <= 20_000; tenths += 1) {
      if (!isDailyKmTenths(tenths / 10)) refused.push(tenths / 10);
    }
    expect(refused).toEqual([]);
  });
});

describe('isValidDailyKm — the stored range', () => {
  it('accepts 0 … 999 999.9 with one decimal', () => {
    expect(isValidDailyKm(0)).toBe(true);
    expect(isValidDailyKm(0.1)).toBe(true);
    expect(isValidDailyKm(632.7)).toBe(true);
    expect(isValidDailyKm(DAILY_KM_MAX)).toBe(true);
  });

  it('refuses negatives, overflow and a second decimal', () => {
    expect(isValidDailyKm(-0.1)).toBe(false);
    expect(isValidDailyKm(1_000_000)).toBe(false);
    expect(isValidDailyKm(999_999.95)).toBe(false);
    expect(isValidDailyKm(12.34)).toBe(false);
  });
});

describe('roundKm — sums on the 0.1 grid', () => {
  it('removes float drift', () => {
    expect(roundKm(0.1 + 0.2)).toBe(0.3);
    expect(roundKm(300.1 + 200.2)).toBe(500.3);
    expect(roundKm(632.7 + 518.4 + 701.3)).toBe(1_852.4);
  });

  it('is the identity on whole numbers (bit-identical integer era)', () => {
    for (const n of [0, 1, 540, 2_700, 999_999, 12_345_678]) {
      expect(Object.is(roundKm(n), n)).toBe(true);
    }
  });

  it('passes non-finite values through', () => {
    expect(roundKm(Number.NaN)).toBeNaN();
    expect(roundKm(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('isDefaultIdleSunday — «nie jeździ (domyślnie)»', () => {
  // 2026-11-08 is a Sunday; 2026-11-09 a Monday.
  const TODAY = '2026-11-10';

  it('a past Sunday without a row ⇒ true', () => {
    expect(isDefaultIdleSunday('2026-11-08', TODAY, false)).toBe(true);
    expect(isDefaultIdleSunday('2026-01-04', TODAY, false)).toBe(true);
  });

  it('a row always wins', () => {
    expect(isDefaultIdleSunday('2026-11-08', TODAY, true)).toBe(false);
  });

  it("today's and future Sundays stay as usual", () => {
    expect(isDefaultIdleSunday('2026-11-08', '2026-11-08', false)).toBe(false); // today
    expect(isDefaultIdleSunday('2026-11-15', TODAY, false)).toBe(false); // future
  });

  it('the day after the Sunday already shows it', () => {
    expect(isDefaultIdleSunday('2026-11-08', '2026-11-09', false)).toBe(true);
  });

  it('any other weekday ⇒ false', () => {
    for (const date of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07']) {
      expect(isDefaultIdleSunday(date, TODAY, false)).toBe(false);
    }
  });

  it('malformed dates ⇒ false (never a silent default)', () => {
    expect(isDefaultIdleSunday('2026-11-8', TODAY, false)).toBe(false);
    expect(isDefaultIdleSunday('2026-02-30', TODAY, false)).toBe(false);
    expect(isDefaultIdleSunday('2026-11-08', 'today', false)).toBe(false);
  });
});
