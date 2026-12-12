// Km INPUT parsing (docs/34 decision 10, docs/14 §23.2 V3). Framework-free so
// the rules are unit-tested in node (`kmInput.test.ts`).
//
// The km field is a TEXT input (`inputMode="decimal"`), never `type="number"`:
// browsers disagree on whether `632,7` is a number. What the user may type:
//   • a comma or a dot as the decimal separator (`632,7`, `632.7`);
//   • spaces — any whitespace incl. the no-break spaces `Intl` pl-PL groups
//     with (U+00A0, U+202F) — are ignored (`1 234,5`);
//   • at most ONE decimal place (DECIMAL(7,1) — the shared Zod refuses more:
//     `km_one_decimal`);
//   • 0 … `max` (the daily-km column holds 999 999,9; the wniosek's mileage
//     field passes its own schema max).
// Errors, in the order the field reports them: empty → `empty`, anything that
// is not digits with an optional single separator (letters, a minus, `1e3`,
// two separators) → `format`, more than one decimal → `decimals`, above `max`
// → `max`.

import { DAILY_KM_MAX } from '@magguarantee/shared';

export type KmInputError = 'empty' | 'format' | 'decimals' | 'max';

export type KmInputParse =
  | { ok: true; value: number }
  | { ok: false; error: KmInputError };

/** Digits, then optionally ONE separator (already `.`) and digits. */
const KM_SHAPE = /^(\d+)(?:\.(\d+))?$/;

/** Digits followed by a lone trailing separator — a value still being typed. */
const KM_INCOMPLETE = /^\d+[.,]$/;

/** `\s` covers U+00A0 / U+202F (the pl-PL grouping spaces) as well. */
const SPACES = /\s/g;

/** Parse a typed km value. `max` defaults to the daily-km maximum. */
export function parseKmInput(
  raw: string,
  opts: { max?: number } = {},
): KmInputParse {
  const max = opts.max ?? DAILY_KM_MAX;
  const text = raw.replace(SPACES, '').replace(/,/g, '.');
  if (text === '') return { ok: false, error: 'empty' };
  const match = KM_SHAPE.exec(text);
  if (!match) return { ok: false, error: 'format' };
  if ((match[2]?.length ?? 0) > 1) return { ok: false, error: 'decimals' };
  const value = Number(text);
  if (!Number.isFinite(value) || value > max) return { ok: false, error: 'max' };
  return { ok: true, value };
}

/**
 * The value a typed text stands for: the number, `undefined` when empty, `NaN`
 * when the text is not a valid km (the form then knows the field is invalid —
 * `NaN` is never sent: `include()` drops non-finite numbers and the claim
 * resolver refuses it).
 */
export function kmInputValue(
  raw: string,
  opts: { max?: number } = {},
): number | undefined {
  const parsed = parseKmInput(raw, opts);
  if (parsed.ok) return parsed.value;
  return parsed.error === 'empty' ? undefined : Number.NaN;
}

/** Equality of two field values, `NaN` equal to `NaN` (both «invalid»). */
export function sameKmValue(
  a: number | undefined,
  b: number | undefined,
): boolean {
  return Object.is(a, b) || (a === b);
}

const PL_KM_INPUT = new Intl.NumberFormat('pl-PL', {
  minimumFractionDigits: 0,
  // Two, not one: a legacy wniosek mileage (`Decimal(10,2)`) must not be
  // rounded silently when it seeds the field — the field then reports
  // «Maksymalnie jedna cyfra po przecinku» once touched. Daily km never carry
  // a second decimal, so for them this prints exactly one at most.
  maximumFractionDigits: 2,
  useGrouping: false,
});

/**
 * The normalised text of a km value inside the field — Polish comma, NO
 * grouping (`632,7`, `1234,5`, `0`). `''` for an empty / invalid value.
 */
export function formatKmInput(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '';
  return PL_KM_INPUT.format(value);
}

/**
 * Which error the field shows NOW (`null` = none):
 *  - `empty` — only for a required field, and only once touched (blur / save);
 *  - a lone trailing separator (`632,`) is a value still being typed — quiet
 *    until the field is touched;
 *  - every other error is definitive (typing more cannot fix a letter, a second
 *    decimal or a value above the maximum) and shows immediately.
 */
export function kmInputVisibleError(
  raw: string,
  parsed: KmInputParse,
  opts: { touched: boolean; required: boolean },
): KmInputError | null {
  if (parsed.ok) return null;
  if (parsed.error === 'empty') {
    return opts.required && opts.touched ? 'empty' : null;
  }
  if (
    !opts.touched &&
    parsed.error === 'format' &&
    KM_INCOMPLETE.test(raw.replace(SPACES, ''))
  ) {
    return null;
  }
  return parsed.error;
}
