// The decimal km field (docs/34 decision 10, docs/14 §23.2 / §23.8): what the
// user may type, how it is normalised, which error the field shows when.

import { describe, expect, it } from 'vitest';
import { DAILY_KM_MAX, SetVehicleDailyKmSchema } from '@magguarantee/shared';

import {
  formatKmInput,
  kmInputValue,
  kmInputVisibleError,
  parseKmInput,
  sameKmValue,
} from './kmInput';

describe('parseKmInput — accepted (docs/14 §23.8 list)', () => {
  it.each([
    ['632,7', 632.7],
    ['632.7', 632.7],
    ['632', 632],
    ['1 234,5', 1234.5],
    ['0,0', 0],
    ['0', 0],
    ['  540 ', 540],
    ['999999,9', 999_999.9],
    ['999 999,9', 999_999.9],
    ['0632', 632],
  ])('%j → %d', (raw, value) => {
    expect(parseKmInput(raw)).toEqual({ ok: true, value });
  });

  it('ignores the no-break spaces Intl pl-PL groups with (U+00A0, U+202F)', () => {
    expect(parseKmInput('12 500,5')).toEqual({ ok: true, value: 12_500.5 });
    expect(parseKmInput('12 500')).toEqual({ ok: true, value: 12_500 });
  });

  it('accepts what the shared Zod accepts for every value it parses', () => {
    for (const raw of ['632,7', '0,1', '0', '999 999,9', '12,3']) {
      const parsed = parseKmInput(raw);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const body = { date: '2026-11-05', state: 'drove' as const, km: parsed.value };
      expect(SetVehicleDailyKmSchema.safeParse(body).success).toBe(true);
    }
  });
});

describe('parseKmInput — errors in the field order', () => {
  it('empty / whitespace only → empty', () => {
    expect(parseKmInput('')).toEqual({ ok: false, error: 'empty' });
    expect(parseKmInput('   ')).toEqual({ ok: false, error: 'empty' });
  });

  it.each(['-1', '1e3', 'abc', '12a', '1,2,3', '1.2,3', '632,', '.5', ',5', '+5', '1 2 3,4,5'])(
    '%j → format',
    (raw) => {
      expect(parseKmInput(raw)).toEqual({ ok: false, error: 'format' });
    },
  );

  it('more than one decimal → decimals (`1,25`, `632.70`)', () => {
    expect(parseKmInput('1,25')).toEqual({ ok: false, error: 'decimals' });
    expect(parseKmInput('632.70')).toEqual({ ok: false, error: 'decimals' });
  });

  it('above the daily-km maximum → max (`1000000`, `999999,95` is decimals first)', () => {
    expect(parseKmInput('1000000')).toEqual({ ok: false, error: 'max' });
    expect(parseKmInput('1 000 000,0')).toEqual({ ok: false, error: 'max' });
    expect(parseKmInput('999999,95')).toEqual({ ok: false, error: 'decimals' });
    expect(DAILY_KM_MAX).toBe(999_999.9);
  });

  it('a custom max (the wniosek mileage field) moves the bound', () => {
    expect(parseKmInput('1000000', { max: 9_999_999 })).toEqual({ ok: true, value: 1_000_000 });
    expect(parseKmInput('10000000', { max: 9_999_999 })).toEqual({ ok: false, error: 'max' });
  });

  it('an absurdly long digit string is «max», not a crash', () => {
    expect(parseKmInput('9'.repeat(400))).toEqual({ ok: false, error: 'max' });
  });
});

describe('kmInputValue / sameKmValue', () => {
  it('number / undefined (empty) / NaN (invalid)', () => {
    expect(kmInputValue('632,7')).toBe(632.7);
    expect(kmInputValue('')).toBeUndefined();
    expect(kmInputValue('abc')).toBeNaN();
    expect(kmInputValue('1,25')).toBeNaN();
  });

  it('treats NaN as equal to NaN, and nothing else as NaN', () => {
    expect(sameKmValue(Number.NaN, Number.NaN)).toBe(true);
    expect(sameKmValue(undefined, undefined)).toBe(true);
    expect(sameKmValue(632.7, 632.7)).toBe(true);
    expect(sameKmValue(0, -0)).toBe(true);
    expect(sameKmValue(undefined, 0)).toBe(false);
    expect(sameKmValue(Number.NaN, undefined)).toBe(false);
    expect(sameKmValue(632, 632.7)).toBe(false);
  });
});

describe('formatKmInput — the normalised text after blur', () => {
  it('Polish comma, no grouping, no «,0»', () => {
    expect(formatKmInput(632.7)).toBe('632,7');
    expect(formatKmInput(632)).toBe('632');
    expect(formatKmInput(0)).toBe('0');
    expect(formatKmInput(1234.5)).toBe('1234,5');
    expect(formatKmInput(12_500)).toBe('12500');
    expect(formatKmInput(999_999.9)).toBe('999999,9');
  });

  it('round-trips through the parser', () => {
    for (const v of [0, 0.1, 632.7, 1234.5, 12_500, 999_999.9]) {
      expect(parseKmInput(formatKmInput(v))).toEqual({ ok: true, value: v });
    }
  });

  it('keeps a legacy second decimal (wniosek mileage) instead of rounding it', () => {
    expect(formatKmInput(1234.56)).toBe('1234,56');
  });

  it('empty for null / undefined / NaN', () => {
    expect(formatKmInput(null)).toBe('');
    expect(formatKmInput(undefined)).toBe('');
    expect(formatKmInput(Number.NaN)).toBe('');
  });
});

describe('kmInputVisibleError — when the field shows its error', () => {
  const show = (raw: string, touched: boolean, required = true) =>
    kmInputVisibleError(raw, parseKmInput(raw), { touched, required });

  it('nothing for a valid value', () => {
    expect(show('632,7', true)).toBeNull();
  });

  it('empty: only on a required field, only once touched', () => {
    expect(show('', false)).toBeNull();
    expect(show('', true)).toBe('empty');
    expect(show('', true, false)).toBeNull();
  });

  it('a lone trailing separator is a value being typed — quiet until touched', () => {
    expect(show('632,', false)).toBeNull();
    expect(show('632.', false)).toBeNull();
    expect(show('632,', true)).toBe('format');
  });

  it('definitive errors show at once (letter, second decimal, above max)', () => {
    expect(show('63a', false)).toBe('format');
    expect(show('-1', false)).toBe('format');
    expect(show('632,75', false)).toBe('decimals');
    expect(show('1000000', false)).toBe('max');
  });
});
