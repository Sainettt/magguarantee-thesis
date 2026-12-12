// docs/14 §13.4 + the stage-13 note after §20.9.4 (2026-11-05) — trailer
// «Boczny prześwit ładunkowy» in METRES (`sideClearance`, was
// `sideClearanceCm`), on the REAL message bundles and the REAL shared schemas:
//   - the label key moved (`trailers.fields.sideClearance`, PL/EN verbatim),
//     the old `sideClearanceCm` key is gone in both locales;
//   - `validation.zod.numberDecimals` exists in both locales;
//   - shared's create / patch rules (0 … 5, ≤ 2 decimals, required on create)
//     surface through the web error map as numberMin / numberMax /
//     numberDecimals / required — i.e. the issue shape shared emits is the one
//     `lib/zod-locale.ts` localises (not Zod's English default);
//   - the response schemas take values above 5 m (older rows, shown as is).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { ZodErrorMap, ZodTypeAny } from 'zod';
import {
  CreateTrailerSchema,
  TrailerDtoSchema,
  TrailerListItemSchema,
  UpdateTrailerSchema,
} from '@magguarantee/shared';

import { createZodErrorMap } from '@/lib/zod-locale';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function lookup(messages: Messages, key: string): unknown {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function errorMapFor(locale: 'pl' | 'en'): ZodErrorMap {
  const t = createTranslator({
    locale,
    messages: load(locale) as AbstractIntlMessages,
    namespace: 'validation.zod',
    onError: (error) => {
      throw error;
    },
  });
  return createZodErrorMap((key, values) => t(key, values));
}

const LABEL: Readonly<Record<'pl' | 'en', string>> = {
  pl: 'Boczny prześwit ład. (m)',
  en: 'Side load clearance (m)',
};

describe.each(['pl', 'en'] as const)('%s bundle — sideClearance (stage 13)', (locale) => {
  const messages = load(locale);

  it('label key is `trailers.fields.sideClearance`, verbatim docs/14', () => {
    expect(lookup(messages, 'trailers.fields.sideClearance')).toBe(LABEL[locale]);
  });

  it('the centimetre key is gone', () => {
    expect(lookup(messages, 'trailers.fields.sideClearanceCm')).toBeUndefined();
  });

  it('has `validation.zod.numberDecimals`', () => {
    expect(typeof lookup(messages, 'validation.zod.numberDecimals')).toBe('string');
  });
});

/** Messages of the issues on `sideClearance` (empty when it is valid). */
function sideClearanceMessages(
  schema: ZodTypeAny,
  body: Record<string, unknown>,
  errorMap: ZodErrorMap,
): string[] {
  const r = schema.safeParse(body, { errorMap });
  if (r.success) return [];
  return r.error.issues
    .filter((issue) => issue.path[0] === 'sideClearance')
    .map((issue) => issue.message);
}

describe('shared sideClearance rules through the web error map (PL)', () => {
  const pl = errorMapFor('pl');
  const base = {
    carrierId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    plateNumber: 'WGM12345',
    trailerTypeId: '9b2c1e7a-6d4f-4c8e-a1b3-5f0e2d7c9a14',
  };
  const create = (sideClearance?: unknown) =>
    sideClearanceMessages(
      CreateTrailerSchema,
      sideClearance === undefined ? base : { ...base, sideClearance },
      pl,
    );
  const patch = (body: Record<string, unknown>) =>
    sideClearanceMessages(UpdateTrailerSchema, body, pl);

  it.each([0, 0.07, 0.29, 2.7, 2.75, 4.99, 5])('create accepts %s m', (v) => {
    expect(create(v)).toEqual([]);
  });

  it('create — the base body itself is valid with a value', () => {
    expect(CreateTrailerSchema.safeParse({ ...base, sideClearance: 2.7 }).success).toBe(true);
  });

  it('create — missing → required', () => {
    expect(create()).toEqual(['Uzupełnij pole']);
  });

  it('create — above 5 → numberMax', () => {
    expect(create(5.01)).toEqual(['Wartość nie może być większa niż 5']);
  });

  it('create — negative → numberMin', () => {
    expect(create(-0.01)).toEqual(['Wartość nie może być mniejsza niż 0']);
  });

  it('create — 3 decimals → numberDecimals (localised, not Zod’s English default)', () => {
    expect(create(2.555)).toEqual(['Maksymalnie 2 miejsca po przecinku']);
  });

  it('create — the old `sideClearanceCm` key is refused (strict, no alias)', () => {
    const r = CreateTrailerSchema.safeParse({ ...base, sideClearance: 2.7, sideClearanceCm: 270 });
    expect(r.success).toBe(false);
  });

  it('patch — omitted is fine; same rules when sent', () => {
    expect(patch({})).toEqual([]);
    expect(patch({ sideClearance: 2.7 })).toEqual([]);
    expect(patch({ sideClearance: 2.555 })).toEqual(['Maksymalnie 2 miejsca po przecinku']);
    expect(patch({ sideClearance: 12.5 })).toEqual(['Wartość nie może być większa niż 5']);
  });

  it('EN text of the decimals rule', () => {
    const en = errorMapFor('en');
    expect(sideClearanceMessages(UpdateTrailerSchema, { sideClearance: 2.555 }, en)).toEqual([
      'At most 2 decimal places',
    ]);
  });

  it('responses take older rows above 5 m (displayed as is)', () => {
    expect(TrailerDtoSchema.shape.sideClearance.safeParse(12.5).success).toBe(true);
    expect(TrailerListItemSchema.shape.sideClearance.safeParse(12.5).success).toBe(true);
  });
});
