// docs/14 §20.10 (docs/31 §3 п. 27, 2026-11-04) — the admin «Ustawienia» form
// helpers: string inputs through the SHARED schema, and the message kind of a
// field error picked by the Zod issue code.

import { describe, expect, it } from 'vitest';
import {
  KONTROLA_DEFAULTS,
  KONTROLA_RANGES,
  UpdateKontrolaSettingsSchema,
} from '@magguarantee/shared';

import {
  KONTROLA_SETTINGS_FIELDS,
  KONTROLA_SETTINGS_UNIT,
  settingsErrorKind,
  settingsFormValues,
  settingsPayload,
  settingsRange,
} from './kontrolaSettings';

const VALID = settingsFormValues(KONTROLA_DEFAULTS);

/** The issue code the resolver would report for `field` with `raw`. */
function issueCode(field: (typeof KONTROLA_SETTINGS_FIELDS)[number], raw: string): string | undefined {
  const parsed = UpdateKontrolaSettingsSchema.safeParse({ ...VALID, [field]: raw });
  if (parsed.success) return undefined;
  return parsed.error.issues.find((i) => i.path[0] === field)?.code;
}

describe('fields', () => {
  it('the four thresholds, in the order of §20.10', () => {
    expect(KONTROLA_SETTINGS_FIELDS).toEqual([
      'obsadzenieMinPct',
      'gpsMinPct',
      'postojDays',
      'kmLowThreshold',
    ]);
  });

  it('units', () => {
    expect(KONTROLA_SETTINGS_UNIT).toEqual({
      obsadzenieMinPct: 'pct',
      gpsMinPct: 'pct',
      postojDays: 'days',
      kmLowThreshold: 'km',
    });
  });

  it('ranges come from the shared constants', () => {
    for (const field of KONTROLA_SETTINGS_FIELDS) {
      expect(settingsRange(field)).toEqual(KONTROLA_RANGES[field]);
    }
  });
});

describe('settingsFormValues / settingsPayload', () => {
  it('saved values → strings → the typed PUT body', () => {
    expect(VALID).toEqual({
      obsadzenieMinPct: String(KONTROLA_DEFAULTS.obsadzenieMinPct),
      gpsMinPct: String(KONTROLA_DEFAULTS.gpsMinPct),
      postojDays: String(KONTROLA_DEFAULTS.postojDays),
      kmLowThreshold: String(KONTROLA_DEFAULTS.kmLowThreshold),
    });
    expect(settingsPayload(VALID)).toEqual({ ...KONTROLA_DEFAULTS });
  });

  it('trims numeric strings like the api does', () => {
    expect(settingsPayload({ ...VALID, postojDays: ' 10 ' })?.postojDays).toBe(10);
  });

  it('invalid → null', () => {
    expect(settingsPayload({ ...VALID, kmLowThreshold: '' })).toBeNull();
    expect(settingsPayload({ ...VALID, gpsMinPct: '101' })).toBeNull();
  });
});

describe('settingsErrorKind — by the Zod issue code', () => {
  it('out of range → «Wartość od {min} do {max}»', () => {
    const { min, max } = KONTROLA_RANGES.postojDays;
    expect(settingsErrorKind(issueCode('postojDays', String(min - 1)))).toBe('range');
    expect(settingsErrorKind(issueCode('postojDays', String(max + 1)))).toBe('range');
  });

  it.each(['', 'abc', '7.5', '1,5'])('%j → «Podaj liczbę całkowitą»', (raw) => {
    const code = issueCode('kmLowThreshold', raw);
    expect(code).toBeDefined();
    expect(settingsErrorKind(code)).toBe('integer');
  });

  it('an unknown / missing type falls back to the integer message', () => {
    expect(settingsErrorKind(undefined)).toBe('integer');
    expect(settingsErrorKind('custom')).toBe('integer');
  });
});
