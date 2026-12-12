// lib/zod-locale.ts on the REAL message bundles. Focus: the stage-13
// `numberDecimals` mapping (docs/14, note after §20.9.4) — both issue shapes
// `numberDecimalsLimit` recognises, the ICU plural in both locales, and that
// nothing else is swallowed by it. Plus a sanity pass over the number-range
// and required messages the trailer `sideClearance` field also relies on.
//
// The map is passed per parse (`safeParse(v, { errorMap })`) — no global
// `z.setErrorMap`, so tests cannot leak into each other.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  z,
  ZodIssueCode,
  type ZodErrorMap,
  type ZodIssueOptionalMessage,
  type ZodTypeAny,
} from 'zod';

import { createZodErrorMap, numberDecimalsLimit } from './zod-locale';

function mapFor(locale: 'pl' | 'en'): ZodErrorMap {
  const file = fileURLToPath(new URL(`../messages/${locale}.json`, import.meta.url));
  const t = createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    namespace: 'validation.zod',
    onError: (error) => {
      throw error;
    },
  });
  return createZodErrorMap((key, values) => t(key, values));
}

/** The single issue message of a failing parse. */
function messageOf(schema: ZodTypeAny, value: unknown, errorMap: ZodErrorMap): string {
  const r = schema.safeParse(value, { errorMap });
  if (r.success) throw new Error(`expected ${String(value)} to fail`);
  expect(r.error.issues).toHaveLength(1);
  return r.error.issues[0]!.message;
}

/** Decimals rule as a custom check — `params.decimals`, no `message`. */
function customDecimals(decimals: number): ZodTypeAny {
  return z.number().superRefine((v, ctx) => {
    if (Math.round(v * 10 ** decimals) / 10 ** decimals !== v) {
      ctx.addIssue({ code: ZodIssueCode.custom, params: { decimals } });
    }
  });
}

describe('numberDecimalsLimit', () => {
  const notMultipleOf = (multipleOf: number | bigint): ZodIssueOptionalMessage => ({
    code: ZodIssueCode.not_multiple_of,
    multipleOf,
    path: [],
  });
  const custom = (params?: Record<string, unknown>): ZodIssueOptionalMessage => ({
    code: ZodIssueCode.custom,
    params,
    path: [],
  });

  it.each([
    [0.1, 1],
    [0.01, 2],
    [0.001, 3],
  ])('multipleOf(%s) → %s places', (step, n) => {
    expect(numberDecimalsLimit(notMultipleOf(step))).toBe(n);
  });

  it.each([5, 1, 0.25, 0.05, 0.02])('multipleOf(%s) is not a decimals rule', (step) => {
    expect(numberDecimalsLimit(notMultipleOf(step))).toBeNull();
  });

  it('a bigint step is not a decimals rule', () => {
    expect(numberDecimalsLimit(notMultipleOf(BigInt(1)))).toBeNull();
  });

  it('custom issue with params.decimals', () => {
    expect(numberDecimalsLimit(custom({ decimals: 2 }))).toBe(2);
    expect(numberDecimalsLimit(custom({ code: 'ANY', decimals: 1 }))).toBe(1);
  });

  it.each([
    ['no params', undefined],
    ['other params', { code: 'DOCUMENT_EXPIRY_REQUIRED' }],
    ['decimals 0', { decimals: 0 }],
    ['decimals 1.5', { decimals: 1.5 }],
    ['decimals as string', { decimals: '2' }],
  ])('custom issue with %s → null', (_label, params) => {
    expect(numberDecimalsLimit(custom(params))).toBeNull();
  });

  it('other issue codes → null', () => {
    expect(
      numberDecimalsLimit({
        code: ZodIssueCode.too_big,
        maximum: 5,
        inclusive: true,
        type: 'number',
        path: [],
      }),
    ).toBeNull();
  });
});

describe('createZodErrorMap — numberDecimals (docs/14 stage 13)', () => {
  const pl = mapFor('pl');
  const en = mapFor('en');
  const twoPlaces = z.number().multipleOf(0.01);

  it('multipleOf(0.01): PL / EN text', () => {
    expect(messageOf(twoPlaces, 2.555, pl)).toBe('Maksymalnie 2 miejsca po przecinku');
    expect(messageOf(twoPlaces, 2.555, en)).toBe('At most 2 decimal places');
  });

  it('multipleOf(0.1): singular', () => {
    const onePlace = z.number().multipleOf(0.1);
    expect(messageOf(onePlace, 1.25, pl)).toBe('Maksymalnie 1 miejsce po przecinku');
    expect(messageOf(onePlace, 1.25, en)).toBe('At most 1 decimal place');
  });

  it('custom check with params.decimals: same text', () => {
    expect(messageOf(customDecimals(2), 2.555, pl)).toBe('Maksymalnie 2 miejsca po przecinku');
    expect(messageOf(customDecimals(2), 2.555, en)).toBe('At most 2 decimal places');
  });

  it('PL plural forms: few / many', () => {
    expect(messageOf(customDecimals(3), 1.0001, pl)).toBe('Maksymalnie 3 miejsca po przecinku');
    expect(messageOf(customDecimals(5), 1.000001, pl)).toBe('Maksymalnie 5 miejsc po przecinku');
    expect(messageOf(customDecimals(5), 1.000001, en)).toBe('At most 5 decimal places');
  });

  it('accepts values within the limit', () => {
    for (const v of [0, 2.7, 0.07, 4.99, 5]) {
      expect(twoPlaces.safeParse(v, { errorMap: pl }).success).toBe(true);
      expect(customDecimals(2).safeParse(v, { errorMap: pl }).success).toBe(true);
    }
  });

  it('a custom check with its own message keeps it', () => {
    const own = z.number().refine(() => false, { message: 'własny tekst', params: { decimals: 2 } });
    expect(messageOf(own, 1, pl)).toBe('własny tekst');
  });

  it('a custom issue without params.decimals is not numberDecimals', () => {
    const plain = z.number().superRefine((_v, ctx) => {
      ctx.addIssue({ code: ZodIssueCode.custom });
    });
    expect(messageOf(plain, 1, pl)).not.toContain('po przecinku');
  });

  it('a non-decimal multipleOf is not numberDecimals', () => {
    expect(messageOf(z.number().multipleOf(5), 7, pl)).not.toContain('po przecinku');
  });
});

describe('createZodErrorMap — the other messages of a 0–5 metre field', () => {
  const pl = mapFor('pl');
  const en = mapFor('en');
  const metres = z.number().min(0).max(5);

  it('above max / below min', () => {
    expect(messageOf(metres, 5.01, pl)).toBe('Wartość nie może być większa niż 5');
    expect(messageOf(metres, -1, pl)).toBe('Wartość nie może być mniejsza niż 0');
    expect(messageOf(metres, 5.01, en)).toBe('Value must be at most 5');
    expect(messageOf(metres, -1, en)).toBe('Value must be at least 0');
  });

  it('empty → required', () => {
    expect(messageOf(metres, undefined, pl)).toBe('Uzupełnij pole');
    expect(messageOf(metres, undefined, en)).toBe('Please fill in this field');
  });
});
