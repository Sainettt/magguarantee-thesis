// docs/14 §26.7 (docs/41 §6.1 п. 7) — the country options: the caller's label
// kept, the code searchable («DE» and «niemcy» both find Niemcy; «BY» finds
// Białoruś), a hidden keyword only when the label does not contain the code.

import { describe, expect, it } from 'vitest';

import { filterSearchSelectOptions, searchSelectOptionMatches } from '@/components/ui/searchSelectModel';

import { countryCodeKeywords, countryOption, countryOptions } from './countryOption';

describe('countryCodeKeywords', () => {
  it('the code when the label does not contain it', () => {
    expect(countryCodeKeywords('BY', 'Białoruś')).toEqual(['BY']);
    expect(countryCodeKeywords('PL', 'Polska')).toEqual(['PL']);
    expect(countryCodeKeywords('LUX', 'Luksemburg')).toEqual(['LUX']);
  });

  it('nothing when the label already carries it, or for a blank code', () => {
    expect(countryCodeKeywords('DE', 'Niemcy (DE)')).toEqual([]);
    expect(countryCodeKeywords('DE', 'DE — Niemcy')).toEqual([]);
    expect(countryCodeKeywords('', 'Inne')).toEqual([]);
  });
});

describe('countryOption', () => {
  it('value = the code, label as given', () => {
    expect(countryOption({ code: 'DE', label: 'Niemcy (DE)' })).toEqual({ value: 'DE', label: 'Niemcy (DE)' });
    expect(countryOption({ code: 'UA', label: 'Ukraina' })).toEqual({
      value: 'UA',
      label: 'Ukraina',
      keywords: ['UA'],
    });
  });

  it('«DE» and «niemcy» find Niemcy; «by» finds Białoruś; «bialorus» too', () => {
    const de = countryOption({ code: 'DE', label: 'Niemcy (DE)' });
    expect(searchSelectOptionMatches(de, 'DE')).toBe(true);
    expect(searchSelectOptionMatches(de, 'niemcy')).toBe(true);
    const by = countryOption({ code: 'BY', label: 'Białoruś' });
    expect(searchSelectOptionMatches(by, 'BY')).toBe(true);
    expect(searchSelectOptionMatches(by, 'bialorus')).toBe(true);
    expect(searchSelectOptionMatches(by, 'UA')).toBe(false);
  });

  it('countryOptions keeps the order', () => {
    const options = countryOptions([
      { code: 'PL', label: 'Polska' },
      { code: 'DE', label: 'Niemcy (DE)' },
      { code: 'PT', label: 'Portugalia' },
    ]);
    expect(options.map((o) => o.value)).toEqual(['PL', 'DE', 'PT']);
    expect(filterSearchSelectOptions(options, 'p').map((o) => o.value)).toEqual(['PL', 'PT']);
    expect(filterSearchSelectOptions(options, 'pl').map((o) => o.value)).toEqual(['PL']);
  });
});
