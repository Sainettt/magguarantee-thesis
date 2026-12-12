// docs/14 §19.18.3 — «Kraj rejestru»: the 39 countries (no PL / RU / BY / EL),
// labels from `Intl.DisplayNames` in the UI language, sorted per locale, a
// saved code outside the list kept; §19.18.4 — the D4 line.

import { CarrierRegistryCountrySchema } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import {
  REGISTRY_COUNTRIES,
  formatRegistryForeign,
  isListedRegistryCountry,
  registryCountryName,
  registryCountryOptions,
} from './registryCountries';

describe('REGISTRY_COUNTRIES', () => {
  it('39 distinct ISO 3166-1 codes the api accepts', () => {
    expect(REGISTRY_COUNTRIES).toHaveLength(39);
    expect(new Set(REGISTRY_COUNTRIES).size).toBe(39);
    for (const code of REGISTRY_COUNTRIES) {
      expect(CarrierRegistryCountrySchema.safeParse(code).success, code).toBe(true);
    }
  });

  it('EU-26 + CH, IS, LI, NO + GB + UA, MD + AL, BA, ME, MK, RS + TR', () => {
    expect([...REGISTRY_COUNTRIES].sort()).toEqual(
      [
        'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU',
        'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
        'CH', 'IS', 'LI', 'NO', 'GB', 'UA', 'MD', 'AL', 'BA', 'ME', 'MK', 'RS', 'TR',
      ].sort(),
    );
  });

  it('no PL (a Polish firm is CEIDG / KRS), no RU / BY, no VIES «EL», no XK', () => {
    for (const code of ['PL', 'RU', 'BY', 'EL', 'XK', 'AD', 'MC', 'SM', 'VA']) {
      expect(isListedRegistryCountry(code), code).toBe(false);
    }
    // Greece is the ISO `GR`, which Intl names (the VIES `EL` it would not).
    expect(isListedRegistryCountry('GR')).toBe(true);
    expect(registryCountryName('GR', 'pl')).toBe('Grecja');
  });

  it.each(['pl', 'en'] as const)('every code has a real name in %s', (locale) => {
    for (const code of REGISTRY_COUNTRIES) {
      expect(registryCountryName(code, locale), code).not.toBe(code);
    }
  });
});

describe('registryCountryOptions', () => {
  it('«Niemcy (DE)» in PL, «Germany (DE)» in EN', () => {
    const label = (locale: string) =>
      registryCountryOptions(locale).find((o) => o.code === 'DE')?.label;
    expect(label('pl')).toBe('Niemcy (DE)');
    expect(label('en')).toBe('Germany (DE)');
  });

  it.each(['pl', 'en'] as const)('sorted by the %s name', (locale) => {
    const options = registryCountryOptions(locale);
    expect(options).toHaveLength(39);
    const names = options.map((o) => registryCountryName(o.code, locale));
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, locale)));
  });

  it('PL and EN orders differ (sorted at render, per locale)', () => {
    const codes = (locale: string) => registryCountryOptions(locale).map((o) => o.code);
    expect(codes('pl')).not.toEqual(codes('en'));
    // «Niemcy» sorts after «Holandia» in PL; «Germany» before «Netherlands» in EN.
    expect(codes('pl').indexOf('DE')).toBeGreaterThan(codes('pl').indexOf('NL'));
    expect(codes('en').indexOf('DE')).toBeLessThan(codes('en').indexOf('NL'));
  });

  it('a saved code outside the list is kept — first, same label shape', () => {
    const options = registryCountryOptions('pl', 'US');
    expect(options).toHaveLength(40);
    expect(options[0]).toEqual({ code: 'US', label: 'Stany Zjednoczone (US)' });
  });

  it('a listed or empty saved code adds nothing', () => {
    expect(registryCountryOptions('pl', 'DE')).toHaveLength(39);
    expect(registryCountryOptions('pl', '')).toHaveLength(39);
    expect(registryCountryOptions('pl', null)).toHaveLength(39);
  });
});

describe('formatRegistryForeign (D4)', () => {
  const details = 'HRB 19445, Amtsgericht Frankfurt (Oder)';

  it('«{country} · {line}», the country in the UI language', () => {
    expect(formatRegistryForeign('DE', details, 'pl')).toBe(
      'Niemcy · HRB 19445, Amtsgericht Frankfurt (Oder)',
    );
    expect(formatRegistryForeign('DE', details, 'en')).toBe(
      'Germany · HRB 19445, Amtsgericht Frankfurt (Oder)',
    );
  });

  it('a code outside the list still gets its name; one part missing → the other alone', () => {
    expect(formatRegistryForeign('US', 'EIN 12-3456789', 'en')).toBe('United States · EIN 12-3456789');
    expect(formatRegistryForeign(null, details, 'pl')).toBe(details);
    expect(formatRegistryForeign('DE', null, 'pl')).toBe('Niemcy');
    expect(formatRegistryForeign(null, '   ', 'pl')).toBe('');
    expect(formatRegistryForeign(undefined, undefined, 'pl')).toBe('');
  });
});
