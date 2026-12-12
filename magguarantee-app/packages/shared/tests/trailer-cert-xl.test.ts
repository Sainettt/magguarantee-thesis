// «Certyfikat XL» naczepy — three states (owner decisions 2026-11-23, docs/14
// §19.15): the (`certXl`, `certXlValid`) pair rule, its 422 codes on the create
// bodies, the PATCH / response shapes, and the display state.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  CreateTrailerObjectSchema,
  CreateTrailerSchema,
  TRAILER_CERT_XL_VALID_NOT_ALLOWED,
  TRAILER_CERT_XL_VALID_NOT_ALLOWED_MESSAGE,
  TRAILER_CERT_XL_VALID_REQUIRED,
  TRAILER_CERT_XL_VALID_REQUIRED_MESSAGE,
  TrailerDtoSchema,
  TrailerListItemSchema,
  UpdateTrailerSchema,
  certXlValidProblem,
  trailerCertXlState,
  trailerCreateRefine,
} from '../src';

const UUID = '7d1f9a54-2a4e-4b39-8a3c-4ce1a3f1b001';
const BASE = { carrierId: UUID, plateNumber: 'NA 0001', trailerTypeId: UUID, sideClearance: 2.5 };

function issuesOf(r: { success: boolean; error?: z.ZodError }): Array<Record<string, unknown>> {
  expect(r.success).toBe(false);
  return (r.error?.issues ?? []).map((i) => ({ ...i }));
}

describe('certXlValidProblem', () => {
  it.each([
    [true, true, null],
    [true, false, null],
    [true, null, TRAILER_CERT_XL_VALID_REQUIRED],
    [true, undefined, TRAILER_CERT_XL_VALID_REQUIRED],
    [false, null, null],
    [false, undefined, null],
    [null, null, null],
    [undefined, undefined, null],
    [false, true, TRAILER_CERT_XL_VALID_NOT_ALLOWED],
    [false, false, TRAILER_CERT_XL_VALID_NOT_ALLOWED],
    [null, true, TRAILER_CERT_XL_VALID_NOT_ALLOWED],
    [undefined, false, TRAILER_CERT_XL_VALID_NOT_ALLOWED],
  ] as const)('certXl %p, certXlValid %p → %p', (certXl, certXlValid, expected) => {
    expect(certXlValidProblem(certXl, certXlValid)).toBe(expected);
  });
});

describe('CreateTrailerSchema — certXlValid', () => {
  it('«Brak»: certXl false / absent with certXlValid absent or null', () => {
    expect(CreateTrailerSchema.safeParse(BASE).success).toBe(true);
    expect(CreateTrailerSchema.safeParse({ ...BASE, certXl: false }).success).toBe(true);
    expect(CreateTrailerSchema.safeParse({ ...BASE, certXl: false, certXlValid: null }).success).toBe(true);
  });

  it('«Jest, ważny» / «Jest, nieważny» parse as sent', () => {
    expect(CreateTrailerSchema.parse({ ...BASE, certXl: true, certXlValid: true })).toMatchObject({
      certXl: true,
      certXlValid: true,
    });
    expect(CreateTrailerSchema.parse({ ...BASE, certXl: true, certXlValid: false })).toMatchObject({
      certXl: true,
      certXlValid: false,
    });
  });

  it.each([undefined, null])('certXl true with certXlValid %p → one business-rule issue (422 REQUIRED)', (certXlValid) => {
    const [issue] = issuesOf(CreateTrailerSchema.safeParse({ ...BASE, certXl: true, certXlValid }));
    expect(issue).toMatchObject({
      code: 'custom',
      path: ['certXlValid'],
      message: TRAILER_CERT_XL_VALID_REQUIRED_MESSAGE,
      params: { code: TRAILER_CERT_XL_VALID_REQUIRED },
    });
  });

  it.each([
    [false, true],
    [false, false],
    [undefined, true],
  ])('certXl %p with certXlValid %p → 422 NOT_ALLOWED', (certXl, certXlValid) => {
    const issues = issuesOf(CreateTrailerSchema.safeParse({ ...BASE, certXl, certXlValid }));
    expect(issues).toEqual([
      expect.objectContaining({
        path: ['certXlValid'],
        message: TRAILER_CERT_XL_VALID_NOT_ALLOWED_MESSAGE,
        params: { code: TRAILER_CERT_XL_VALID_NOT_ALLOWED },
      }),
    ]);
  });

  it('a non-boolean certXlValid is a plain shape error', () => {
    const issues = issuesOf(CreateTrailerSchema.safeParse({ ...BASE, certXl: true, certXlValid: 'true' }));
    expect(issues[0]).toMatchObject({ code: 'invalid_type', path: ['certXlValid'] });
  });

  it('the old certXlExpiresAt key is refused (strict)', () => {
    const issues = issuesOf(
      CreateTrailerSchema.safeParse({ ...BASE, certXl: true, certXlValid: true, certXlExpiresAt: '2027-01-01' }),
    );
    expect(issues).toEqual([expect.objectContaining({ code: 'unrecognized_keys', keys: ['certXlExpiresAt'] })]);
  });

  it('trailerCreateRefine composes onto a form variant (counts + certificate XL)', () => {
    const form = CreateTrailerObjectSchema.passthrough().superRefine(trailerCreateRefine);
    expect(form.safeParse({ ...BASE, _ui: 1, certXl: true, certXlValid: true }).success).toBe(true);
    const issues = issuesOf(form.safeParse({ ...BASE, belts: true, certXl: true }));
    expect(issues.map((i) => i.path)).toEqual([['beltsCount'], ['certXlValid']]);
  });
});

describe('UpdateTrailerSchema — certXlValid (the pair rule runs in the api, merged)', () => {
  it.each([{ certXlValid: true }, { certXlValid: false }, { certXlValid: null }, { certXl: true }, { certXl: false, certXlValid: true }])(
    'accepts %p as a shape (the merged row decides)',
    (body) => {
      expect(UpdateTrailerSchema.safeParse(body).success).toBe(true);
    },
  );

  it('the old certXlExpiresAt key is refused', () => {
    expect(UpdateTrailerSchema.safeParse({ certXlExpiresAt: '2027-01-01' }).success).toBe(false);
  });
});

describe('response schemas carry certXlValid (nullable)', () => {
  it.each([
    ['TrailerDtoSchema', TrailerDtoSchema.shape.certXlValid],
    ['TrailerListItemSchema', TrailerListItemSchema.shape.certXlValid],
  ])('%s', (_name, field) => {
    expect(field.safeParse(true).success).toBe(true);
    expect(field.safeParse(false).success).toBe(true);
    expect(field.safeParse(null).success).toBe(true);
    expect(field.safeParse(undefined).success).toBe(false);
  });
});

describe('trailerCertXlState', () => {
  it.each([
    [null, null, 'none'],
    [false, null, 'none'],
    [true, true, 'valid'],
    [true, false, 'invalid'],
    [true, null, 'present'],
  ] as const)('certXl %p, certXlValid %p → %s', (certXl, certXlValid, state) => {
    expect(trailerCertXlState({ certXl, certXlValid })).toBe(state);
  });
});
