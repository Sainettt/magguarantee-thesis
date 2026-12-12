// Stage 14 (docs/31 follow-up, 2026-11-05) — trailer «Boczny prześwit
// ładunkowy» in METRES: `sideClearance` (was `sideClearanceCm`, cm). Create:
// required, 0 … 5.00, at most 2 decimals; PATCH: same rule, optional; the
// response schemas take any number (older rows may exceed 5 m). The decimals
// rule is a tolerance check (`refineMaxDecimals`), not `.multipleOf()`.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  CreateTrailerSchema,
  TRAILER_SIDE_CLEARANCE_DECIMALS,
  TRAILER_SIDE_CLEARANCE_MAX_M,
  TrailerDtoSchema,
  TrailerListItemSchema,
  UpdateTrailerObjectSchema,
  UpdateTrailerSchema,
  hasAtMostDecimals,
  refineMaxDecimals,
  trailerCountsRefine,
} from '../src';

const UUID = '7d1f9a54-2a4e-4b39-8a3c-4ce1a3f1b001';

function create(sideClearance: unknown): ReturnType<typeof CreateTrailerSchema.safeParse> {
  return CreateTrailerSchema.safeParse({
    carrierId: UUID,
    plateNumber: 'NA 0001',
    trailerTypeId: UUID,
    sideClearance,
  });
}

/** The issues of a failed parse, reduced to what the web error map reads. */
function issuesOf(result: { success: boolean; error?: z.ZodError }): Array<Record<string, unknown>> {
  expect(result.success).toBe(false);
  return (result.error?.issues ?? []).map((i) => ({ ...i }));
}

/** Every cent value 0.00 … `max`, built from integers (no accumulated float drift). */
function everyCent(max: number): number[] {
  const out: number[] = [];
  for (let c = 0; c <= Math.round(max * 100); c += 1) out.push(c / 100);
  return out;
}

describe('hasAtMostDecimals', () => {
  it.each([0, 1, 2.7, 2.7, 0.29, 1.1, 4.35, 0.07, 0.1 + 0.2, 1.15, 5, 12.5, 999_999.99])(
    'takes %p as ≤ 2 decimals (binary-float noise is not a third decimal)',
    (v) => {
      expect(hasAtMostDecimals(v, 2)).toBe(true);
    },
  );

  it('takes every cent from 0.00 to 5.00', () => {
    expect(everyCent(5).filter((v) => !hasAtMostDecimals(v, 2))).toEqual([]);
  });

  it.each([2.705, 4.999, 0.001, 0.005, 2.7000001, 1 / 3])('refuses %p (a real third decimal)', (v) => {
    expect(hasAtMostDecimals(v, 2)).toBe(false);
  });

  it('honours the place count', () => {
    expect(hasAtMostDecimals(2.705, 3)).toBe(true);
    expect(hasAtMostDecimals(2.7, 0)).toBe(false);
    expect(hasAtMostDecimals(3, 0)).toBe(true);
  });
});

describe('refineMaxDecimals — the issue shape (web lib/zod-locale.ts maps it)', () => {
  it('is Zod `not_multiple_of`, `multipleOf: 10^-places`, no custom message', () => {
    const schema = z.number().superRefine(refineMaxDecimals(2));
    const [issue] = issuesOf(schema.safeParse(2.705));
    expect(issue).toEqual({
      code: 'not_multiple_of',
      multipleOf: 0.01,
      path: [],
      // Zod's default map — what the api puts on the wire (400).
      message: 'Number must be a multiple of 0.01',
    });
  });

  it('a global error map renders it (the issue carries no message of its own)', () => {
    const schema = z.number().superRefine(refineMaxDecimals(2));
    const result = schema.safeParse(2.705, {
      errorMap: (issue, ctx) =>
        issue.code === z.ZodIssueCode.not_multiple_of
          ? { message: `decimals:${String(issue.multipleOf)}` }
          : { message: ctx.defaultError },
    });
    expect(issuesOf(result)[0]?.message).toBe('decimals:0.01');
  });

  it('3 places → multipleOf 0.001', () => {
    const schema = z.number().superRefine(refineMaxDecimals(3));
    expect(issuesOf(schema.safeParse(1.0005))[0]).toMatchObject({ multipleOf: 0.001 });
    expect(schema.safeParse(1.005).success).toBe(true);
  });

  it('leaves non-finite values to the base schema (one issue, not two)', () => {
    const schema = z.number().max(5).superRefine(refineMaxDecimals(2));
    expect(issuesOf(schema.safeParse(Number.POSITIVE_INFINITY)).map((i) => i.code)).toEqual(['too_big']);
  });
});

describe('CreateTrailerSchema — sideClearance (metres)', () => {
  it('limits are 5.00 m and 2 decimals', () => {
    expect(TRAILER_SIDE_CLEARANCE_MAX_M).toBe(5);
    expect(TRAILER_SIDE_CLEARANCE_DECIMALS).toBe(2);
  });

  it.each([2.7, 2.70, 5, 5.0, 0, 0.6, 0.29, 4.35])('accepts %p', (v) => {
    const result = create(v);
    expect(result.success).toBe(true);
    expect(result.success && result.data.sideClearance).toBe(v);
  });

  it('accepts every cent from 0.00 to 5.00', () => {
    expect(everyCent(5).filter((v) => !create(v).success)).toEqual([]);
  });

  it('5.01 → too_big, maximum 5', () => {
    expect(issuesOf(create(5.01))).toEqual([
      expect.objectContaining({ code: 'too_big', maximum: 5, type: 'number', path: ['sideClearance'] }),
    ]);
  });

  it('2.705 → not_multiple_of 0.01 (decimals), nothing else', () => {
    expect(issuesOf(create(2.705))).toEqual([
      expect.objectContaining({ code: 'not_multiple_of', multipleOf: 0.01, path: ['sideClearance'] }),
    ]);
  });

  it('-0.01 → too_small, minimum 0', () => {
    expect(issuesOf(create(-0.01))).toEqual([
      expect.objectContaining({ code: 'too_small', minimum: 0, type: 'number', path: ['sideClearance'] }),
    ]);
  });

  it('5.015 → both too_big and not_multiple_of', () => {
    expect(issuesOf(create(5.015)).map((i) => i.code)).toEqual(['too_big', 'not_multiple_of']);
  });

  it.each([
    [undefined, 'missing'],
    [null, 'null'],
    ['2.70', 'a string (JSON clients send a number; multipart is coerced by the api)'],
    [Number.NaN, 'NaN'],
  ])('refuses %p (%s) as invalid_type', (v, _why) => {
    expect(issuesOf(create(v))).toEqual([
      expect.objectContaining({ code: 'invalid_type', path: ['sideClearance'] }),
    ]);
  });

  it('the old `sideClearanceCm` key is gone — strict schema refuses it', () => {
    const result = CreateTrailerSchema.safeParse({
      carrierId: UUID,
      plateNumber: 'NA 0001',
      trailerTypeId: UUID,
      sideClearanceCm: 270,
    });
    const codes = issuesOf(result).map((i) => i.code);
    expect(codes).toContain('unrecognized_keys');
    expect(codes).toContain('invalid_type'); // sideClearance itself is missing
  });
});

describe('UpdateTrailerSchema — sideClearance (metres)', () => {
  it('may be omitted: a PATCH without it passes whatever the stored value is', () => {
    expect(UpdateTrailerSchema.safeParse({ notes: 'inna notatka' }).success).toBe(true);
    expect(UpdateTrailerSchema.safeParse({}).success).toBe(true);
  });

  it('the web edit-form variant (passthrough + trailerCountsRefine) too', () => {
    const editForm = UpdateTrailerObjectSchema.passthrough().superRefine(trailerCountsRefine);
    expect(editForm.safeParse({ plateNumber: 'NA 0002' }).success).toBe(true);
    expect(issuesOf(editForm.safeParse({ sideClearance: 2.705 }))).toEqual([
      expect.objectContaining({ code: 'not_multiple_of', multipleOf: 0.01, path: ['sideClearance'] }),
    ]);
  });

  it.each([2.7, 5, 0])('accepts %p', (v) => {
    expect(UpdateTrailerSchema.safeParse({ sideClearance: v }).success).toBe(true);
  });

  it.each([
    [5.01, 'too_big'],
    [6, 'too_big'],
    [2.705, 'not_multiple_of'],
    [-0.01, 'too_small'],
    [null, 'invalid_type'],
  ])('refuses %p (%s) when sent', (v, code) => {
    expect(issuesOf(UpdateTrailerSchema.safeParse({ sideClearance: v })).map((i) => i.code)).toEqual([code]);
  });

  it('the old `sideClearanceCm` key is refused', () => {
    expect(issuesOf(UpdateTrailerSchema.safeParse({ sideClearanceCm: 60 })).map((i) => i.code)).toEqual([
      'unrecognized_keys',
    ]);
  });
});

describe('response schemas — sideClearance is a plain number (no int, no max)', () => {
  it.each([
    ['TrailerDtoSchema', TrailerDtoSchema.shape.sideClearance],
    ['TrailerListItemSchema', TrailerListItemSchema.shape.sideClearance],
  ])('%s takes 2.7, 0, 6 and 12.5 (older rows above the 5 m form limit)', (_name, field) => {
    for (const v of [2.7, 0, 6, 12.5]) expect(field.safeParse(v).success).toBe(true);
  });

  it('neither schema has a `sideClearanceCm` field any more', () => {
    expect('sideClearanceCm' in TrailerDtoSchema.shape).toBe(false);
    expect('sideClearanceCm' in TrailerListItemSchema.shape).toBe(false);
  });
});
