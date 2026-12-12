// Wire contract of the staff verification hint `boardIdleDays`
// («Przewoźnik nie jeździł N dni», docs/31 §5.6, 2026-11-04), Zod level:
//
//  • `ClaimBoardIdleDaysSchema` — non-negative integer counts, ISO dates;
//  • optional AND nullable on `PreviewClaimResponseSchema` and `ClaimDtoSchema`
//    (absent for a carrier / outside the staff reads, `null` = unknowable).

import { describe, expect, it } from 'vitest';

import {
  ClaimBoardIdleDaysSchema,
  ClaimDtoSchema,
  PreviewClaimResponseSchema,
} from '../src/schemas/claims';

const HINT = {
  count: 3,
  dates: ['2026-11-02', '2026-11-05', '2026-11-07'],
  weekdayCount: 2,
  suggestedHours: 48,
};

describe('ClaimBoardIdleDaysSchema', () => {
  it('accepts the hint and the empty value', () => {
    expect(ClaimBoardIdleDaysSchema.safeParse(HINT).success).toBe(true);
    expect(
      ClaimBoardIdleDaysSchema.safeParse({
        count: 0,
        dates: [],
        weekdayCount: 0,
        suggestedHours: 0,
      }).success,
    ).toBe(true);
  });

  it('rejects negative / fractional counts and non-ISO dates', () => {
    expect(ClaimBoardIdleDaysSchema.safeParse({ ...HINT, count: -1 }).success).toBe(false);
    expect(ClaimBoardIdleDaysSchema.safeParse({ ...HINT, weekdayCount: 1.5 }).success).toBe(false);
    expect(ClaimBoardIdleDaysSchema.safeParse({ ...HINT, suggestedHours: -24 }).success).toBe(false);
    expect(ClaimBoardIdleDaysSchema.safeParse({ ...HINT, dates: ['02.11.2026'] }).success).toBe(false);
  });
});

describe('boardIdleDays on the staff responses', () => {
  const field = PreviewClaimResponseSchema.shape.boardIdleDays;
  const detailField = ClaimDtoSchema.shape.boardIdleDays;

  it('is optional (carrier responses omit it) and nullable (unknowable) on the preview', () => {
    expect(field.safeParse(undefined).success).toBe(true);
    expect(field.safeParse(null).success).toBe(true);
    expect(field.safeParse(HINT).success).toBe(true);
  });

  it('is optional and nullable on the claim detail', () => {
    expect(detailField.safeParse(undefined).success).toBe(true);
    expect(detailField.safeParse(null).success).toBe(true);
    expect(detailField.safeParse(HINT).success).toBe(true);
  });
});
