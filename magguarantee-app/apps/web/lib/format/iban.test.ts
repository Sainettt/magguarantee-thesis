// docs/14 §27.12 (docs/42 stage 7) — «Konto EUR» on «Moja firma»: the IBAN in
// groups of four, whatever spacing it was stored with.

import { describe, expect, it } from 'vitest';

import { formatIban } from './iban';

describe('formatIban', () => {
  it('groups a compact IBAN by four', () => {
    expect(formatIban('PL61109010140000071219812874')).toBe('PL61 1090 1014 0000 0712 1981 2874');
    expect(formatIban('DE89370400440532013000')).toBe('DE89 3704 0044 0532 0130 00');
  });

  it('re-groups any stored spacing and upper-cases the letters', () => {
    expect(formatIban('  pl61 10901014 0000 0712 1981 2874 ')).toBe(
      'PL61 1090 1014 0000 0712 1981 2874',
    );
    expect(formatIban('PL61 1090\t1014')).toBe('PL61 1090 1014');
  });

  it('no trailing space on a length divisible by four', () => {
    expect(formatIban('ABCD1234')).toBe('ABCD 1234');
    expect(formatIban('AB')).toBe('AB');
  });

  it('a value that is not letters and digits stays as typed (trimmed)', () => {
    expect(formatIban(' PL61-1090-1014 ')).toBe('PL61-1090-1014');
    expect(formatIban('brak')).toBe('BRAK');
  });

  it('blank → empty', () => {
    expect(formatIban('')).toBe('');
    expect(formatIban('   ')).toBe('');
    expect(formatIban(null)).toBe('');
    expect(formatIban(undefined)).toBe('');
  });
});
