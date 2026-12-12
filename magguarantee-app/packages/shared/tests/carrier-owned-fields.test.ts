// docs/38 — «Pola przewoźnika»: the catalogue of fields only the carrier fills
// in (trailer mats; admin may correct them), the carrier route's body schema
// and the «Uzupełnij maty» hint. Decisions 4 (checked ⇒ the shared securing
// rule `trailerCountsRefine`, the same verdict as a staff PATCH — its minimum
// is the belki / pasy / maty session's business, so no number is pinned
// here), 6 (`false` is an answer, only `null` is «not filled») and §4.5
// (unchecked ⇒ count dropped).

import { describe, expect, it } from 'vitest';

import {
  CARRIER_OWNED_FIELDS,
  CreateTrailerObjectSchema,
  TrailerDtoSchema,
  UpdateTrailerCarrierFieldsObjectSchema,
  UpdateTrailerCarrierFieldsSchema,
  UpdateTrailerObjectSchema,
  UpdateTrailerSchema,
  carrierOwnedKeysIn,
  trailerMatsUnfilled,
  withoutCarrierOwnedFields,
} from '../src';

describe('CARRIER_OWNED_FIELDS', () => {
  it('is trailer mats only (docs/38 §1)', () => {
    expect(CARRIER_OWNED_FIELDS).toEqual({ trailer: ['mats', 'matsCount'] });
  });

  it('the carrier route body is exactly the trailer catalogue', () => {
    expect(Object.keys(UpdateTrailerCarrierFieldsObjectSchema.shape)).toEqual([
      ...CARRIER_OWNED_FIELDS.trailer,
    ]);
  });

  it('every key stays in the staff create / update schemas (admin sends them) and in the DTO', () => {
    for (const key of CARRIER_OWNED_FIELDS.trailer) {
      expect(Object.keys(CreateTrailerObjectSchema.shape)).toContain(key);
      expect(Object.keys(UpdateTrailerObjectSchema.shape)).toContain(key);
      expect(Object.keys(TrailerDtoSchema.shape)).toContain(key);
    }
  });
});

describe('carrierOwnedKeysIn', () => {
  it('lists the sent keys in catalogue order', () => {
    expect(carrierOwnedKeysIn('trailer', { matsCount: 4, plateNumber: 'X', mats: true })).toEqual([
      'mats',
      'matsCount',
    ]);
  });

  it('null, false and 0 are values — they count as sent', () => {
    expect(carrierOwnedKeysIn('trailer', { mats: null })).toEqual(['mats']);
    expect(carrierOwnedKeysIn('trailer', { mats: false, matsCount: 0 })).toEqual(['mats', 'matsCount']);
  });

  it('an absent or undefined key is not sent', () => {
    expect(carrierOwnedKeysIn('trailer', {})).toEqual([]);
    expect(carrierOwnedKeysIn('trailer', { mats: undefined, belts: true, beltsCount: 3 })).toEqual([]);
  });
});

describe('withoutCarrierOwnedFields', () => {
  it('drops only the carrier-owned keys and leaves the input alone', () => {
    const body = { plateNumber: 'NA 1', mats: false, matsCount: null, belts: true, beltsCount: 3 };
    expect(withoutCarrierOwnedFields('trailer', body)).toEqual({
      plateNumber: 'NA 1',
      belts: true,
      beltsCount: 3,
    });
    expect(body).toHaveProperty('mats', false);
  });
});

describe('UpdateTrailerCarrierFieldsSchema', () => {
  const parse = (body: unknown) => UpdateTrailerCarrierFieldsSchema.safeParse(body);

  it('checked with a count the rule takes → both columns', () => {
    expect(parse({ mats: true, matsCount: 3 })).toEqual({
      success: true,
      data: { mats: true, matsCount: 3 },
    });
    expect(parse({ mats: true, matsCount: 12 }).data).toEqual({ mats: true, matsCount: 12 });
  });

  it('the count rule is the shared one — the same verdict as a staff PATCH of the same mats', () => {
    for (const matsCount of [0, 1, 2, 3, 4, null]) {
      const staff = UpdateTrailerSchema.safeParse({ mats: true, matsCount }).success;
      expect({ matsCount, ok: parse({ mats: true, matsCount }).success }).toEqual({ matsCount, ok: staff });
    }
  });

  it('«Nie» is an answer: unchecked → count null', () => {
    expect(parse({ mats: false }).data).toEqual({ mats: false, matsCount: null });
  });

  it('unchecked drops a count that was sent anyway', () => {
    expect(parse({ mats: false, matsCount: 7 }).data).toEqual({ mats: false, matsCount: null });
  });

  it('checked without a count → matsCount issue', () => {
    const r = parse({ mats: true });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path)).toEqual([['matsCount']]);
    expect(parse({ mats: true, matsCount: null }).success).toBe(false);
  });

  it('checked with 0 mats → matsCount issue (0 means: uncheck)', () => {
    const r = parse({ mats: true, matsCount: 0 });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path)).toEqual([['matsCount']]);
  });

  it('mats is required and must be a boolean — null («not filled» again) is no answer', () => {
    expect(parse({}).success).toBe(false);
    expect(parse({ matsCount: 4 }).success).toBe(false);
    expect(parse({ mats: null }).success).toBe(false);
    expect(parse({ mats: 'true' }).success).toBe(false);
  });

  it('the count is a non-negative integer', () => {
    expect(parse({ mats: true, matsCount: 3.5 }).success).toBe(false);
    expect(parse({ mats: true, matsCount: -3 }).success).toBe(false);
  });

  it('any other trailer field is refused (strict) — the route is not a general trailer edit', () => {
    for (const extra of [
      { belts: true, beltsCount: 3 },
      { plateNumber: 'NA 1' },
      { notes: 'x' },
      { active: false },
      { pendingFields: [] },
    ]) {
      const r = parse({ mats: false, ...extra });
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.code).toBe('unrecognized_keys');
    }
  });
});

describe('trailerMatsUnfilled («Uzupełnij maty», docs/38 decision 6)', () => {
  it('null or absent mats → the hint', () => {
    expect(trailerMatsUnfilled({ mats: null })).toBe(true);
    expect(trailerMatsUnfilled({})).toBe(true);
  });

  it('an answer — «Tak» or «Nie» — ends it', () => {
    expect(trailerMatsUnfilled({ mats: true })).toBe(false);
    expect(trailerMatsUnfilled({ mats: false })).toBe(false);
  });
});
