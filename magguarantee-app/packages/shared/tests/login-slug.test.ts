// Driver `firstname.lastname` login slug — moved from the api to shared so the
// carrier import reuses it (docs/36 decision 15).

import { describe, expect, it } from 'vitest';

import { buildLoginSlug } from '../src/domain/login-slug';
import * as shared from '../src/index';

describe('buildLoginSlug', () => {
  it('lowercases and joins first.last', () => {
    expect(buildLoginSlug('Jan', 'Kowalski')).toBe('jan.kowalski');
  });

  it('strips Polish diacritics (NFD path)', () => {
    expect(buildLoginSlug('Łukasz', 'Żółć')).toBe('lukasz.zolc');
  });

  it('strips ł / Ł explicitly', () => {
    expect(buildLoginSlug('Wojciech', 'Łazarek')).toBe('wojciech.lazarek');
  });

  it('replaces spaces inside names with dot', () => {
    expect(buildLoginSlug('Anna Maria', 'Nowak')).toBe('anna.maria.nowak');
  });

  it('replaces non-ASCII non-letter chars with hyphen and trims', () => {
    expect(buildLoginSlug('John', 'O Brien')).toBe('john.o.brien');
  });

  it('falls back to "driver" when both names empty', () => {
    expect(buildLoginSlug('', '')).toBe('driver');
  });

  it('does not produce double-dot for empty middle', () => {
    expect(buildLoginSlug('Jan', 'Kowalski')).not.toMatch(/\.\./);
  });

  it('trims surrounding whitespace of each name', () => {
    expect(buildLoginSlug('  Jan ', ' Kowalski  ')).toBe('jan.kowalski');
  });

  it('one empty name leaves no dangling dot', () => {
    expect(buildLoginSlug('Jan', '')).toBe('jan');
    expect(buildLoginSlug('', 'Kowalski')).toBe('kowalski');
  });

  it('keeps hyphenated names and collapses symbol runs to one hyphen', () => {
    expect(buildLoginSlug('Anna', 'Nowak-Kowalska')).toBe('anna.nowak-kowalska');
    expect(buildLoginSlug('Jan', "O'Neil")).toBe('jan.o-neil');
    expect(buildLoginSlug('Jan', 'Kowal&&Syn')).toBe('jan.kowal-syn');
  });

  it('keeps digits', () => {
    expect(buildLoginSlug('Jan2', 'Kowalski')).toBe('jan2.kowalski');
  });

  it('nothing ASCII left → "driver"', () => {
    expect(buildLoginSlug('Иван', 'Петров')).toBe('driver');
  });

  it('is exported from the package root (the import uses it)', () => {
    expect(shared.buildLoginSlug).toBe(buildLoginSlug);
  });
});
