// docs/14 §26.7 (docs/41 §4.2) — the common client-side search rule. The
// `normalizeSearch` block is the former `normalizeFleetSearch` test of
// `carrierFleetDialogModel.test.ts`, moved unchanged.

import { describe, expect, it } from 'vitest';

import {
  DIGIT_QUERY,
  digitQueryMatches,
  gluedTwin,
  matchesSearch,
  normalizeSearch,
  searchHaystack,
} from './searchText';

describe('normalizeSearch — the former normalizeFleetSearch', () => {
  it('normalization', () => {
    expect(normalizeSearch('Zielińska')).toBe('zielinska');
    expect(normalizeSearch('ŁÓDŹ żółć')).toBe('lodz zolc');
    expect(normalizeSearch('  WGM   1234A ')).toBe('wgm 1234a');
    expect(normalizeSearch('')).toBe('');
  });

  it('every Polish letter folds to its base letter, both cases', () => {
    expect(normalizeSearch('ĄĆĘŁŃÓŚŹŻ ąćęłńóśźż')).toBe('acelnoszz acelnoszz');
    expect(normalizeSearch('Łukasz')).toBe('lukasz');
  });

  it('tabs and new lines are spaces; the result is idempotent', () => {
    expect(normalizeSearch('a\tb\nc')).toBe('a b c');
    for (const text of ['Trans-Pol Sp. z o.o.', '  ŁÓDŹ  ', 'GDA 12345', 'Niemcy (DE)']) {
      expect(normalizeSearch(normalizeSearch(text))).toBe(normalizeSearch(text));
    }
  });
});

describe('gluedTwin — everything that is not a letter or a digit dropped', () => {
  it('hyphens, dots, spaces, quotes and brackets go; letters (any script) and digits stay', () => {
    expect(gluedTwin('trans-pol sp. z o.o.')).toBe('transpolspzoo');
    expect(gluedTwin('gda 12345')).toBe('gda12345');
    expect(gluedTwin('„auto-mix” (pl)')).toBe('automixpl');
    expect(gluedTwin('україна 7')).toBe('україна7');
    expect(gluedTwin(' -./ ')).toBe('');
  });
});

describe('searchHaystack — normalized texts and their glued twins', () => {
  it('each text normalized, followed by its twin when it differs', () => {
    expect(searchHaystack(['Trans-Pol Sp. z o.o.', 'trans-pol'])).toEqual([
      'trans-pol sp. z o.o.',
      'transpolspzoo',
      'trans-pol',
      'transpol',
    ]);
  });

  it('blank / null / undefined texts take no part; repeats are dropped', () => {
    expect(searchHaystack([null, undefined, '', '   ', 'Anna', 'ANNA', 'anna'])).toEqual(['anna']);
    expect(searchHaystack(['---'])).toEqual(['---']);
    expect(searchHaystack([])).toEqual([]);
  });
});

describe('matchesSearch — every word is a substring of some text', () => {
  const hay = (...texts: string[]) => searchHaystack(texts);

  it('an empty or blank query matches everything (even an empty haystack)', () => {
    expect(matchesSearch([], '')).toBe(true);
    expect(matchesSearch([], '   ')).toBe(true);
    expect(matchesSearch(hay('x'), '')).toBe(true);
  });

  it('case and diacritics do not matter, both ways', () => {
    expect(matchesSearch(hay('Łukasz Zieliński'), 'lukasz')).toBe(true);
    expect(matchesSearch(hay('Lukasz Zielinski'), 'Łukasz')).toBe(true);
    expect(matchesSearch(hay('Kraków'), 'KRAKOW')).toBe(true);
    expect(matchesSearch(hay('Łódź'), 'lodz')).toBe(true);
  });

  it('words in any order, in different texts', () => {
    const h = hay('Anna Kowalski', 'a.kowalski');
    expect(matchesSearch(h, 'kowalski anna')).toBe(true);
    expect(matchesSearch(h, 'anna kowalski')).toBe(true);
    expect(matchesSearch(hay('Kowalski Trans', '5631234567'), 'kowalski 563')).toBe(true);
    expect(matchesSearch(h, 'anna nowak')).toBe(false);
  });

  it('partial words; the glued twin finds names without their punctuation', () => {
    expect(matchesSearch(hay('Trans-Pol Sp. z o.o.'), 'transpol')).toBe(true);
    expect(matchesSearch(hay('Trans-Pol Sp. z o.o.'), 'spzoo')).toBe(true);
    expect(matchesSearch(hay('GDA 12345'), 'gda123')).toBe(true);
    expect(matchesSearch(hay('GDA 12345'), 'gda 123')).toBe(true);
    expect(matchesSearch(hay('GDA 12345'), '2345')).toBe(true);
  });

  it('no fuzzy path: letters scattered over a word do not match («pl» ≠ «Polska»)', () => {
    expect(matchesSearch(hay('Polska'), 'pl')).toBe(false);
    expect(matchesSearch(hay('Polska'), 'pol')).toBe(true);
    expect(matchesSearch(hay('Niemcy'), 'nmc')).toBe(false);
  });

  it('a code in the label is found: «DE» and «niemcy» find «Niemcy (DE)»', () => {
    expect(matchesSearch(hay('Niemcy (DE)'), 'DE')).toBe(true);
    expect(matchesSearch(hay('Niemcy (DE)'), 'niemcy')).toBe(true);
    expect(matchesSearch(hay('Niemcy (DE)'), 'de niem')).toBe(true);
  });
});

describe('digitQueryMatches — the digit path (NIP, phone)', () => {
  const NIP = '1234563218';

  it('«PL», spaces, hyphens, dots, slashes, «+» and brackets around the digits', () => {
    for (const q of ['1234563218', 'PL1234563218', 'pl 123 456', '123-456-32-18', 'PL 123-456-32-18', '123.456', '(123) 456', '+123']) {
      expect(digitQueryMatches(NIP, q)).toBe(true);
    }
  });

  it('digits must be a contiguous substring of the stored digits', () => {
    expect(digitQueryMatches(NIP, '563218')).toBe(true);
    expect(digitQueryMatches(NIP, '999')).toBe(false);
    expect(digitQueryMatches(NIP, '1234 3218')).toBe(false);
  });

  it('a query with letters (other than a leading «PL») is not a digit query', () => {
    expect(digitQueryMatches(NIP, 'nip 123')).toBe(false);
    expect(digitQueryMatches(NIP, '123a')).toBe(false);
    expect(digitQueryMatches(NIP, '123 pl')).toBe(false);
  });

  it('no digits in the query, or nothing to compare against → false', () => {
    expect(digitQueryMatches(NIP, '')).toBe(false);
    expect(digitQueryMatches(NIP, 'pl')).toBe(false);
    expect(digitQueryMatches(NIP, ' - . / ')).toBe(false);
    expect(digitQueryMatches(null, '123')).toBe(false);
    expect(digitQueryMatches(undefined, '123')).toBe(false);
    expect(digitQueryMatches('', '123')).toBe(false);
  });

  it('a caller may narrow the pattern (the «Moja opieka» NIP query has no «+»)', () => {
    const narrow = /^(pl)?[\d\s\-./]+$/;
    expect(digitQueryMatches(NIP, '+123', narrow)).toBe(false);
    expect(digitQueryMatches(NIP, 'PL 123', narrow)).toBe(true);
  });

  it('DIGIT_QUERY is the §26.7 pattern, tested on a normalized query', () => {
    expect(DIGIT_QUERY.source).toBe('^(pl)?[\\d\\s\\-./+()]+$');
    expect(DIGIT_QUERY.flags).toBe('');
  });
});
