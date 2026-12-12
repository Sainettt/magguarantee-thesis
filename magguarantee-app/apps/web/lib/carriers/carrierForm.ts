// Values and resolvers of <CarrierFormDialog> (create + edit; also step 1 of
// the onboarding wizard). Pure — `carrierForm.test.ts` pins the create rules.
//
// The form carries fields that are not part of the strict wire DTOs (`login` /
// `password` in edit, the VAT split helpers), so both
// resolvers are `.passthrough()` variants and the dialog strips the extras
// before the call. `CreateCarrierSchema` itself is a REFINED schema (kabotaż ⇒
// its date) and cannot be `.passthrough()`-ed, hence the object schema + the
// exported refine (docs/30 §6 «Этап 3»).
//
// The foreign register (docs/40, docs/14 §19.18.2): «Kraj rejestru» and «Nazwa
// i numer rejestru» stay in the form while the staff member clicks between the
// kinds (back on «Zagraniczny» — the typed values are still there), but go to
// the api ONLY with `registryKind = 'foreign'` (`registryDetailsWire`). So the
// three form schemas (strict, data-fill mode, edit) hold both fields LOOSE and
// run `carrierFormRegistryDetailsRefine`: the shared
// `carrierRegistryDetailsRefine` over exactly what the request will carry, plus
// the shared field schemas (ISO-2 ≠ PL, 1–200 after the trim). Both fields are
// required with «Zagraniczny» in the data-fill mode too (docs/40 §6.1 p. 5).

import type { FieldError, FieldErrors, FieldValues, Resolver } from 'react-hook-form';
import { z } from 'zod';
import {
  CARRIER_REGISTRY_DETAIL_FIELDS,
  CARRIER_REGISTRY_DETAILS_MAX,
  CarrierRegistryCountrySchema,
  CarrierRegistryDetailsSchema,
  CreateCarrierObjectSchema,
  UpdateCarrierSchema,
  carrierCabotageExpiryRefine,
  carrierRegistryDetailsRefine,
  type CarrierRegistryDetailField,
  type CarrierRegistryKind,
  type CreateCarrierDto,
} from '@magguarantee/shared';

/**
 * «Hasło tymczasowe» of the create form: an EMPTY input (`''`) is «not given»
 * — the api generates the password (`CreateCarrierObjectSchema`: `password`
 * optional, docs/14 §19.12.9 W15); a typed value keeps the shared rule (10–128
 * characters). Before 2026-11-20 the form held `''` and the strict create
 * refused it with «min. 10», though the hint promised a generated one.
 */
export function carrierFormPassword<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess((value) => (value === '' ? undefined : value), schema);
}

// ─── Foreign register: what is sent, what is wrong ───────

/** The foreign-register fields as any form holds them (`''` until picked / typed). */
interface RegistryDetailsValues {
  registryKind?: unknown;
  registryCountry?: unknown;
  registryDetails?: unknown;
}

/** The two parts the request carries — never with another kind. */
export type RegistryDetailsWire = Partial<Record<CarrierRegistryDetailField, string>>;

const textOf = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

/**
 * What the request carries of the foreign register: with `registryKind =
 * 'foreign'` the trimmed, non-blank `registryCountry` / `registryDetails`;
 * with any other kind (or none) NOTHING — leaving «Zagraniczny» sends neither
 * key and the api clears both columns (docs/40 §4).
 */
export function registryDetailsWire(values: RegistryDetailsValues): RegistryDetailsWire {
  if (values.registryKind !== 'foreign') return {};
  const out: RegistryDetailsWire = {};
  const country = textOf(values.registryCountry);
  const details = textOf(values.registryDetails);
  if (country !== undefined) out.registryCountry = country;
  if (details !== undefined) out.registryDetails = details;
  return out;
}

/**
 * The request body with the foreign-register parts by {@link registryDetailsWire}:
 * whatever the form held is dropped and only the wire values go back in.
 */
export function withRegistryDetailsWire(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  for (const field of CARRIER_REGISTRY_DETAIL_FIELDS) delete out[field];
  return { ...out, ...registryDetailsWire(body) };
}

/** Why a foreign-register field is refused — picks the text under it (§19.18.2). */
export type RegistryDetailsIssue = 'required' | 'invalid' | 'tooLong';

/**
 * The client check of the two fields, by the shared rules over the wire
 * values: only with «Zagraniczny»; a blank (or whitespace) value → `required`,
 * a country the api would refuse → `invalid`, a line over 200 → `tooLong`.
 */
export function registryDetailsFormIssues(
  values: RegistryDetailsValues,
): Partial<Record<CarrierRegistryDetailField, RegistryDetailsIssue>> {
  if (values.registryKind !== 'foreign') return {};
  const wire = registryDetailsWire(values);
  const out: Partial<Record<CarrierRegistryDetailField, RegistryDetailsIssue>> = {};
  if (wire.registryCountry === undefined) out.registryCountry = 'required';
  else if (!CarrierRegistryCountrySchema.safeParse(wire.registryCountry).success) {
    out.registryCountry = 'invalid';
  }
  if (wire.registryDetails === undefined) out.registryDetails = 'required';
  else if (!CarrierRegistryDetailsSchema.safeParse(wire.registryDetails).success) {
    out.registryDetails = 'tooLong';
  }
  return out;
}

/**
 * The refine of the three form schemas: the shared `carrierRegistryDetailsRefine`
 * over the values the request will carry (`REQUIRED` issues with `params.code`,
 * at the field's path — `NOT_ALLOWED` cannot arise, the wire has nothing with
 * another kind), plus the format of a given value.
 */
export function carrierFormRegistryDetailsRefine(
  values: RegistryDetailsValues,
  ctx: z.RefinementCtx,
): void {
  const foreign = values.registryKind === 'foreign';
  carrierRegistryDetailsRefine(
    { registryKind: foreign ? 'foreign' : null, ...registryDetailsWire(values) },
    ctx,
  );
  const issues = registryDetailsFormIssues(values);
  if (issues.registryCountry === 'invalid') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['registryCountry'],
      message: 'invalid register country',
    });
  }
  if (issues.registryDetails === 'tooLong') {
    ctx.addIssue({
      code: z.ZodIssueCode.too_big,
      path: ['registryDetails'],
      maximum: CARRIER_REGISTRY_DETAILS_MAX,
      type: 'string',
      inclusive: true,
      message: 'register line too long',
    });
  }
}

/**
 * Zod skips an object's refine while a field of it is of the wrong TYPE (an
 * empty «Wartość OCP» is `undefined`, not a number) — so the resolver adds the
 * foreign-register errors itself when the schema did not get to them, and the
 * staff member sees every gap at once. Same rule (`registryDetailsFormIssues`),
 * same error types (`custom` / `too_big`) as the schema's.
 */
export function withRegistryDetailsCheck<T extends FieldValues>(base: Resolver<T>): Resolver<T> {
  return async (values, context, options) => {
    const result = await base(values, context, options);
    const issues = registryDetailsFormIssues(values);
    const known = result.errors as Record<string, FieldError | undefined>;
    const added = CARRIER_REGISTRY_DETAIL_FIELDS.filter(
      (field) => issues[field] !== undefined && known[field] === undefined,
    );
    if (added.length === 0) return result;
    const errors: Record<string, FieldError | undefined> = { ...known };
    for (const field of added) {
      errors[field] = { type: issues[field] === 'tooLong' ? 'too_big' : 'custom' };
    }
    return { values: {}, errors: errors as FieldErrors<T> };
  };
}

/** The two fields in a form schema's shape: any text, judged by the refine. */
const registryDetailsFormShape = {
  registryCountry: z.string().nullable().optional(),
  registryDetails: z.string().nullable().optional(),
};

// ─── Resolver schemas ────────────────────────────────────

/** Create: everything mandatory, incl. `registryKind` and the OCP date — the password not. */
export const carrierCreateFormSchema = CreateCarrierObjectSchema.extend({
  password: carrierFormPassword(CreateCarrierObjectSchema.shape.password),
  ...registryDetailsFormShape,
})
  .passthrough()
  .superRefine((values, ctx) => {
    carrierCabotageExpiryRefine(values, ctx);
    carrierFormRegistryDetailsRefine(values, ctx);
  });

/** Edit: every field optional (PATCH semantics); the foreign register by the chosen kind. */
export const carrierEditFormSchema = UpdateCarrierSchema.extend(registryDetailsFormShape)
  .passthrough()
  .superRefine(carrierFormRegistryDetailsRefine);

/**
 * One values shape for both modes. Widened for the form only:
 *  - `insuranceValue` may be `undefined` so the number input starts blank;
 *  - `registryKind` may be `''` (nothing pre-selected on create; an old
 *    carrier without a kind on edit);
 *  - `registryCountry` / `registryDetails` are `''` until picked / typed, and
 *    kept while another kind is chosen (never sent then);
 *  - the two dates are `''` until the file of their slot is picked;
 *  - `_vatCountry` / `_vatNumber` never reach the api (composed into `vatId`).
 */
export type CarrierFormValues = Omit<
  CreateCarrierDto,
  | 'insuranceValue'
  | 'registryKind'
  | 'registryCountry'
  | 'registryDetails'
  | 'cabotageDe'
  | 'insuranceExpiresAt'
  | 'cabotageDeExpiresAt'
> & {
  insuranceValue?: number;
  registryKind?: CarrierRegistryKind | '';
  registryCountry?: string;
  registryDetails?: string;
  cabotageDe?: boolean;
  insuranceExpiresAt?: string;
  cabotageDeExpiresAt?: string;
  _vatCountry?: string;
  _vatNumber?: string;
};

/** The date parts of the document slots — they ride their file, never a draft. */
export const CARRIER_FORM_DATE_FIELDS = ['insuranceExpiresAt', 'cabotageDeExpiresAt'] as const;
