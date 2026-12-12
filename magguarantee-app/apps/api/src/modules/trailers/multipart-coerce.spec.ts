// Multipart coercion of the trailer form + the Zod pipe behind it — the same
// two steps as `parseMultipartBody` in trailers.controller.ts. Stage 14
// (2026-11-05): `sideClearance` in METRES (was `sideClearanceCm`, cm), a
// decimal part like `innerLength`; 0 … 5.00, at most 2 decimals. Every
// sideClearance violation is a SHAPE error → 400, never the 422 of a
// business-rule refine. 2026-11-23: `certXlValid` + the dropped legacy
// `certXlExpiresAt` part (the «Certyfikat XL» pair rule IS a 422 refine).

import { BadRequestException, HttpException, UnprocessableEntityException } from '@nestjs/common';
import type { z } from 'zod';

import {
  CreateTrailerSchema,
  TRAILER_CERT_XL_VALID_NOT_ALLOWED,
  TRAILER_CERT_XL_VALID_REQUIRED,
  UpdateTrailerSchema,
} from '@magguarantee/shared';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { coerceTrailerMultipartBody } from './multipart-coerce';

const UUID = '7d1f9a54-2a4e-4b39-8a3c-4ce1a3f1b001';

/** `parseMultipartBody` of the controller: coerce, then the Zod pipe. */
function parse<S extends z.ZodTypeAny>(schema: S, raw: Record<string, unknown>): z.infer<S> {
  return new ZodValidationPipe<z.infer<S>>(schema).transform(coerceTrailerMultipartBody(raw), {
    type: 'body',
  });
}

function createParts(sideClearance: string): Record<string, unknown> {
  return { carrierId: UUID, plateNumber: 'NA 0001', trailerTypeId: UUID, sideClearance };
}

/** Asserts a 400 and returns the issue codes on the wire. */
function badRequestCodes(fn: () => unknown): string[] {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(BadRequestException);
  const body = (caught as HttpException).getResponse() as { issues?: Array<{ path: string; code: string }> };
  return (body.issues ?? []).map((i) => `${i.path}:${i.code}`);
}

describe('coerceTrailerMultipartBody', () => {
  it('parses sideClearance as a decimal number, like innerLength', () => {
    expect(
      coerceTrailerMultipartBody({ sideClearance: '2.70', innerLength: '13.60', beltsCount: '4', notes: 'x' }),
    ).toEqual({ sideClearance: 2.7, innerLength: 13.6, beltsCount: 4, notes: 'x' });
  });

  it('an empty sideClearance part is "not sent"', () => {
    expect(coerceTrailerMultipartBody({ sideClearance: '' })).toEqual({});
  });

  it('a non-numeric part (incl. a comma decimal) is a 400', () => {
    expect(() => coerceTrailerMultipartBody({ sideClearance: 'abc' })).toThrow(BadRequestException);
    expect(() => coerceTrailerMultipartBody({ sideClearance: '2,70' })).toThrow(BadRequestException);
  });

  it('the old sideClearanceCm part is no longer coerced (passes through as a string)', () => {
    expect(coerceTrailerMultipartBody({ sideClearanceCm: '270' })).toEqual({ sideClearanceCm: '270' });
  });
});

describe('POST /trailers body — sideClearance (coerce + ZodValidationPipe)', () => {
  it.each([
    ['2.70', 2.7],
    ['5.00', 5],
    ['0', 0],
    ['0.6', 0.6],
  ])('accepts %s → %p', (part, value) => {
    expect(parse(CreateTrailerSchema, createParts(part)).sideClearance).toBe(value);
  });

  it.each([
    ['5.01', 'sideClearance:too_big'],
    ['2.705', 'sideClearance:not_multiple_of'],
    ['-0.01', 'sideClearance:too_small'],
  ])('refuses %s with a 400 (%s)', (part, issue) => {
    expect(badRequestCodes(() => parse(CreateTrailerSchema, createParts(part)))).toEqual([issue]);
  });

  it('sideClearance is required', () => {
    expect(
      badRequestCodes(() =>
        parse(CreateTrailerSchema, { carrierId: UUID, plateNumber: 'NA 0001', trailerTypeId: UUID }),
      ),
    ).toEqual(['sideClearance:invalid_type']);
  });

  it('the old sideClearanceCm part is refused (strict schema), even next to sideClearance', () => {
    expect(
      badRequestCodes(() =>
        parse(CreateTrailerSchema, { ...createParts('2.70'), sideClearanceCm: '270' }),
      ),
    ).toEqual([':unrecognized_keys']);
  });
});

describe('PATCH /trailers/:id body — sideClearance (coerce + ZodValidationPipe)', () => {
  it('a PATCH without sideClearance passes (a stored value above 5 m does not block it)', () => {
    expect(parse(UpdateTrailerSchema, { notes: 'nowa notatka' })).toEqual({ notes: 'nowa notatka' });
  });

  it.each([
    ['2.70', 2.7],
    ['5.00', 5],
  ])('accepts %s → %p', (part, value) => {
    expect(parse(UpdateTrailerSchema, { sideClearance: part }).sideClearance).toBe(value);
  });

  it.each([
    ['5.01', 'sideClearance:too_big'],
    ['6.00', 'sideClearance:too_big'],
    ['2.705', 'sideClearance:not_multiple_of'],
    ['-0.01', 'sideClearance:too_small'],
  ])('refuses %s with a 400 (%s)', (part, issue) => {
    expect(badRequestCodes(() => parse(UpdateTrailerSchema, { sideClearance: part }))).toEqual([issue]);
  });
});

// 2026-11-23 — «Certyfikat XL» three states: `certXlValid` is a boolean part
// like `certXl`; the certificate file has no expiry, so a stale tab's
// `certXlExpiresAt` part is dropped before the strict schema (never 400/422).
describe('«Certyfikat XL» parts (2026-11-23)', () => {
  /** Asserts a 422 and returns its `extensions.code`. */
  function unprocessableCode(fn: () => unknown): unknown {
    let caught: unknown;
    try {
      fn();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(UnprocessableEntityException);
    return ((caught as HttpException).getResponse() as { extensions?: { code?: unknown } }).extensions?.code;
  }

  it('parses certXlValid like certXl', () => {
    expect(coerceTrailerMultipartBody({ certXl: 'true', certXlValid: 'false' })).toEqual({
      certXl: true,
      certXlValid: false,
    });
    expect(coerceTrailerMultipartBody({ certXl: 'true', certXlValid: 'true' })).toEqual({
      certXl: true,
      certXlValid: true,
    });
  });

  it('an empty certXlValid part is "not sent"', () => {
    expect(coerceTrailerMultipartBody({ certXl: 'false', certXlValid: '' })).toEqual({ certXl: false });
  });

  it('a non-boolean certXlValid part is a 400', () => {
    expect(() => coerceTrailerMultipartBody({ certXlValid: 'tak' })).toThrow(BadRequestException);
  });

  it.each([
    ['a valid date', '2027-06-30'],
    ['a malformed date', '30.06.2027'],
    ['an empty part', ''],
  ])('drops a legacy certXlExpiresAt part (%s)', (_label, value) => {
    expect(coerceTrailerMultipartBody({ certXl: 'true', certXlValid: 'true', certXlExpiresAt: value })).toEqual({
      certXl: true,
      certXlValid: true,
    });
  });

  it('POST: «Jest, nieważny» with a legacy date part parses; the DTO has no certXlExpiresAt', () => {
    const dto = parse(CreateTrailerSchema, {
      ...createParts('2.70'),
      certXl: 'true',
      certXlValid: 'false',
      certXlExpiresAt: '2027-06-30',
    });
    expect(dto).toMatchObject({ certXl: true, certXlValid: false });
    expect(dto).not.toHaveProperty('certXlExpiresAt');
  });

  it('POST: «Jest» without certXlValid → 422 TRAILER_CERT_XL_VALID_REQUIRED', () => {
    expect(
      unprocessableCode(() => parse(CreateTrailerSchema, { ...createParts('2.70'), certXl: 'true' })),
    ).toBe(TRAILER_CERT_XL_VALID_REQUIRED);
  });

  it('POST: «Brak» with certXlValid → 422 TRAILER_CERT_XL_VALID_NOT_ALLOWED', () => {
    expect(
      unprocessableCode(() =>
        parse(CreateTrailerSchema, { ...createParts('2.70'), certXl: 'false', certXlValid: 'true' }),
      ),
    ).toBe(TRAILER_CERT_XL_VALID_NOT_ALLOWED);
  });

  it('PATCH: certXlValid alone parses (the service merges it with the stored row)', () => {
    expect(parse(UpdateTrailerSchema, { certXlValid: 'false', certXlExpiresAt: '2027-06-30' })).toEqual({
      certXlValid: false,
    });
  });
});
