// docs/31 §3 п. 27, docs/14 §20.10 — the admin «Ustawienia» body
// (`UpdateKontrolaSettingsSchema`: integers, 1–100 % / 1–60 dni / 1–2000 km)
// and the `GET /opiekun/kontrola` query (`KontrolaQuerySchema`).

import { describe, expect, it } from 'vitest';

import { KONTROLA_RANGES } from '../src/constants/kontrola';
import {
  KontrolaQuerySchema,
  UpdateKontrolaSettingsSchema,
} from '../src/schemas/kontrola';

const VALID = { obsadzenieMinPct: 70, gpsMinPct: 100, postojDays: 7, kmLowThreshold: 500 };
const UUID = '0b0e6c43-6f1e-4d55-9d3c-2a7c3b6d9a11';

describe('KONTROLA_RANGES (final ranges of «Ustawienia»)', () => {
  it('1–100 %, 1–100 %, 1–60 dni, 1–2000 km', () => {
    expect(KONTROLA_RANGES).toEqual({
      obsadzenieMinPct: { min: 1, max: 100 },
      gpsMinPct: { min: 1, max: 100 },
      postojDays: { min: 1, max: 60 },
      kmLowThreshold: { min: 1, max: 2000 },
    });
  });
});

describe('UpdateKontrolaSettingsSchema', () => {
  it('accepts the defaults and the range bounds', () => {
    expect(UpdateKontrolaSettingsSchema.parse(VALID)).toEqual(VALID);
    for (const [field, { min, max }] of Object.entries(KONTROLA_RANGES)) {
      expect(UpdateKontrolaSettingsSchema.safeParse({ ...VALID, [field]: min }).success).toBe(true);
      expect(UpdateKontrolaSettingsSchema.safeParse({ ...VALID, [field]: max }).success).toBe(true);
    }
  });

  it.each(Object.entries(KONTROLA_RANGES))('%s outside its range → «Wartość od … do …»', (field, { min, max }) => {
    for (const value of [min - 1, max + 1]) {
      const res = UpdateKontrolaSettingsSchema.safeParse({ ...VALID, [field]: value });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]).toMatchObject({ path: [field], message: `Wartość od ${min} do ${max}` });
      }
    }
  });

  it('accepts numeric strings (form inputs)', () => {
    expect(UpdateKontrolaSettingsSchema.parse({ ...VALID, postojDays: ' 10 ' }).postojDays).toBe(10);
  });

  it.each([
    [{ ...VALID, kmLowThreshold: 450.5 }, 'a fraction'],
    [{ ...VALID, kmLowThreshold: '12.5' }, 'a fractional string'],
    [{ ...VALID, kmLowThreshold: 'abc' }, 'not a number'],
    [{ ...VALID, kmLowThreshold: '' }, 'empty string'],
    [{ ...VALID, kmLowThreshold: null }, 'null'],
    [{ ...VALID, kmLowThreshold: true }, 'a boolean'],
  ])('rejects %j (%s) with «Podaj liczbę całkowitą»', (body, _why) => {
    const res = UpdateKontrolaSettingsSchema.safeParse(body);
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error.issues[0]!.message).toBe('Podaj liczbę całkowitą');
  });

  it('requires all four fields and rejects unknown keys', () => {
    const { gpsMinPct: _gps, ...missing } = VALID;
    expect(UpdateKontrolaSettingsSchema.safeParse(missing).success).toBe(false);
    expect(UpdateKontrolaSettingsSchema.safeParse({ ...VALID, extra: 1 }).success).toBe(false);
  });
});

describe('KontrolaQuerySchema', () => {
  it('everything is optional', () => {
    expect(KontrolaQuerySchema.parse({})).toEqual({});
  });

  it('accepts ids, `none` for planista / opiekun, a valid ISO week', () => {
    expect(
      KontrolaQuerySchema.parse({ carrier: UUID, planista: 'none', opiekun: UUID, week: '2026-W45' }),
    ).toEqual({ carrier: UUID, planista: 'none', opiekun: UUID, week: '2026-W45' });
  });

  it.each([
    [{ carrier: 'none' }, 'carrier has no «none»'],
    [{ planista: 'nowak' }, 'not a uuid'],
    [{ week: '2027-W53' }, 'a week 2027 does not have'],
    [{ week: '2026-W5' }, 'one-digit week'],
    [{ sort: 'obsadzenie' }, 'web-local params are not part of the API (strict)'],
  ])('rejects %j (%s)', (query, _why) => {
    expect(KontrolaQuerySchema.safeParse(query).success).toBe(false);
  });
});
