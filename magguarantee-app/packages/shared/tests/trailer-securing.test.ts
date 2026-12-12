// Pasy / maty / belki poprzeczne below 3 (customer decision 2026-11-19, user
// decisions 1–6 of 2026-11-20): a ticked box saves with 1 or 2 and the
// shortfall to 3 is shown; 0 or no count with the box ticked is still refused.
// Same rule for create, PATCH and the web edit form (the data-fill mode is in
// data-fill-mode-schema.test.ts).

import { describe, expect, it } from 'vitest';

import {
  CreateTrailerSchema,
  MIN_SECURING_COUNT,
  MIN_SECURING_COUNT_WHEN_CHECKED,
  TRAILER_SECURING_COUNT_KEY,
  TRAILER_SECURING_ITEMS,
  UpdateTrailerObjectSchema,
  UpdateTrailerSchema,
  securingShortfall,
  trailerCountsRefine,
  trailerSecuringShortfalls,
} from '../src';

const UUID = '7d1f9a54-2a4e-4b39-8a3c-4ce1a3f1b001';
const BASE = { carrierId: UUID, plateNumber: 'NA 0001', trailerTypeId: UUID, sideClearance: 2.7 };

const editForm = UpdateTrailerObjectSchema.passthrough().superRefine(trailerCountsRefine);

function paths(result: { success: boolean; error?: { issues: Array<{ path: Array<string | number> }> } }): string[] {
  return (result.error?.issues ?? []).map((i) => i.path.join('.'));
}

describe('constants', () => {
  it('target 3, a ticked box saves with ≥ 1', () => {
    expect(MIN_SECURING_COUNT).toBe(3);
    expect(MIN_SECURING_COUNT_WHEN_CHECKED).toBe(1);
  });

  it('three items, each with its count key', () => {
    expect(TRAILER_SECURING_ITEMS).toEqual(['belts', 'mats', 'beams']);
    expect(TRAILER_SECURING_COUNT_KEY).toEqual({ belts: 'beltsCount', mats: 'matsCount', beams: 'beamsCount' });
  });
});

describe.each(TRAILER_SECURING_ITEMS)('trailerCountsRefine — %s', (item) => {
  const countKey = TRAILER_SECURING_COUNT_KEY[item];

  it.each([1, 2, 3, 10])('ticked with %p saves (create, PATCH, edit form)', (n) => {
    const body = { [item]: true, [countKey]: n };
    expect(CreateTrailerSchema.safeParse({ ...BASE, ...body }).success).toBe(true);
    expect(UpdateTrailerSchema.safeParse(body).success).toBe(true);
    expect(editForm.safeParse(body).success).toBe(true);
  });

  it.each([
    [0, '≥1'],
    [null, 'wymagany'],
    [undefined, 'wymagany'],
  ])('ticked with %p is refused on the count (%s)', (n, msg) => {
    const body = { [item]: true, [countKey]: n };
    for (const r of [
      CreateTrailerSchema.safeParse({ ...BASE, ...body }),
      UpdateTrailerSchema.safeParse(body),
      editForm.safeParse(body),
    ]) {
      expect(paths(r)).toEqual([countKey]);
      expect(r.error?.issues[0]?.message).toContain(msg);
    }
  });

  it.each([false, null, undefined])('unticked (%p) takes any count, null or 0', (flag) => {
    for (const n of [null, 0, 2, undefined]) {
      expect(CreateTrailerSchema.safeParse({ ...BASE, [item]: flag ?? undefined, [countKey]: n }).success).toBe(true);
      expect(UpdateTrailerSchema.safeParse({ [item]: flag, [countKey]: n }).success).toBe(true);
    }
  });

  it('a negative or fractional count is still a type error, ticked or not', () => {
    expect([...new Set(paths(UpdateTrailerSchema.safeParse({ [item]: true, [countKey]: -1 })))]).toEqual([
      countKey,
    ]);
    expect(paths(UpdateTrailerSchema.safeParse({ [item]: false, [countKey]: 1.5 }))).toEqual([countKey]);
  });
});

describe('trailerCountsRefine — all three at once, edscha untouched', () => {
  it('reports each bad count once, in item order, then edscha', () => {
    const r = UpdateTrailerSchema.safeParse({
      belts: true,
      beltsCount: 0,
      mats: true,
      beams: true,
      beamsCount: 2,
      slidingRoof: true,
    });
    expect(paths(r)).toEqual(['beltsCount', 'matsCount', 'edscha']);
  });
});

describe('securingShortfall', () => {
  it.each([
    [true, 1, 2],
    [true, 2, 1],
    [true, 3, 0],
    [true, 7, 0],
    [true, 0, 3],
  ])('ticked, count %p → missing %p', (flag, count, missing) => {
    expect(securingShortfall(flag, count)).toBe(missing);
  });

  it.each([
    [false, 1],
    [null, 1],
    [undefined, 2],
    [true, null],
    [true, undefined],
    [true, Number.NaN],
  ])('flag %p, count %p → 0 (off, or count unknown)', (flag, count) => {
    expect(securingShortfall(flag, count)).toBe(0);
  });
});

describe('trailerSecuringShortfalls', () => {
  it('lists only ticked items below 3, in item order', () => {
    expect(
      trailerSecuringShortfalls({
        belts: true,
        beltsCount: 3,
        mats: true,
        matsCount: 1,
        beams: true,
        beamsCount: 2,
      }),
    ).toEqual([
      { item: 'mats', count: 1, missing: 2 },
      { item: 'beams', count: 2, missing: 1 },
    ]);
  });

  it('empty for a full, an unticked or an empty trailer', () => {
    expect(trailerSecuringShortfalls({ beams: true, beamsCount: 3 })).toEqual([]);
    expect(trailerSecuringShortfalls({ beams: false, beamsCount: 2 })).toEqual([]);
    expect(trailerSecuringShortfalls({ belts: null, beltsCount: null })).toEqual([]);
    expect(trailerSecuringShortfalls({})).toEqual([]);
  });
});
