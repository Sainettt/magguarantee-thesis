// «Do uzupełnienia» in the four edit forms (docs/36 §3.1 p. 11–12, decisions 9
// and 15; docs/14 §19.10.2). Pure — `pendingFields.test.ts` pins every rule,
// the stand-ins against the real shared schemas.
//
// A key in the record's `pendingFields` holds an import placeholder (`''`, `0`,
// `false`, `STD`, `OTHER`, `brak+…@myfloat.invalid`) — or, since decision 15,
// an empty column that the create form requires (the four vehicle rates, the
// driver's licence expiry: `NULL` + the key). The edit form:
//   1. SEEDS it truly empty — never the placeholder (`seedPendingEmpty`);
//   2. lets the save go through while it is still empty — partial saves,
//      decision 9 (`tolerateEmptyKeys` around the form's resolver);
//   3. OMITS it from the body while empty, and SENDS it as soon as the user
//      picked or typed anything — even a value equal to the placeholder
//      (`false`, `STD`, `0`, `OTHER`; a rate of `0`): the api clears a flag /
//      enum / FK / rate mark on the mere presence of a valid value (shared
//      `clearedPendingKeys`).
//
// None of the forms diffs its body against the stored record (only the GPS
// number is), so (3) is exactly «what the resolver hands to onSubmit»: the
// wrapper drops the still-empty tolerated keys from its output, everything
// else reaches the body as before.
//
// ONLY a marked key may stay empty (decision 15): a record without marks — one
// created through the forms — validates exactly like the create, whatever its
// columns hold (a rate or a licence expiry that is `NULL` without its key is
// «wymagane» like any other field). The one exception is the carrier's
// placeholder e-mail (`carrierEditTolerated`), which only the import writes.
//
// Two catalogues since 2026-11-19 (docs/37 §4.5, docs/14 §19.12.4): the FIELD
// keys (`PENDABLE_FIELDS` — seeded empty, tolerated, cleared by a value) and
// the NON-FIELD keys (`PENDING_STATE_KEYS` — a missing file under a checkbox,
// «< 2 of GB / IT / FR»; no form value, dropped by the api on the record's
// state). `pendingKeysOf` reads both — every badge, title, anchor and «has
// marks» test; `pendingFieldKeysOf` only the first — what an edit seeds empty
// and lets through empty.

import type { FieldValues, Resolver, ResolverSuccess } from 'react-hook-form';
import {
  PENDABLE_FIELDS,
  isPendableField,
  isPendingKey,
  isPlaceholderEmail,
  type PendingEntity,
} from '@magguarantee/shared';

function catalogued(
  pendingFields: readonly string[] | null | undefined,
  known: (key: string) => boolean,
): string[] {
  const out: string[] = [];
  for (const key of pendingFields ?? []) {
    if (known(key) && !out.includes(key)) out.push(key);
  }
  return out;
}

/**
 * The record's pending keys that its entity catalogues — a field key
 * (`PENDABLE_FIELDS`) or a non-field one (`PENDING_STATE_KEYS`), in the
 * record's order, duplicates dropped. A DB value may hold anything; an unknown
 * key has nothing to show it on.
 */
export function pendingKeysOf(
  entity: PendingEntity,
  pendingFields: readonly string[] | null | undefined,
): string[] {
  return catalogued(pendingFields, (key) => isPendingKey(entity, key));
}

/**
 * Only the FIELD keys of the record's marks (`PENDABLE_FIELDS`) — the ones an
 * edit form seeds empty and tolerates empty (a non-field key has no value).
 */
export function pendingFieldKeysOf(
  entity: PendingEntity,
  pendingFields: readonly string[] | null | undefined,
): string[] {
  return catalogued(pendingFields, (key) => isPendableField(entity, key));
}

/**
 * «No answer» in a form control: `undefined` / `null`, a blank string, `NaN`
 * (a cleared number input), an empty list. `false`, `0` and `'OTHER'` ARE
 * answers.
 */
export function isEmptyFormValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (typeof value === 'number') return Number.isNaN(value);
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * The edit seed with every key of `keys` replaced by its EMPTY form value from
 * `empties` (`''` for a text input / select, `[]` for a multi-select,
 * `undefined` otherwise — a number input, the Tak / Nie group). A key without
 * an entry in `empties` (a non-field mark) is left alone — it has no field.
 */
export function seedPendingEmpty<T extends Record<string, unknown>>(
  seed: T,
  keys: readonly string[],
  empties: Readonly<Record<string, unknown>>,
): T {
  if (keys.length === 0) return seed;
  const out: Record<string, unknown> = { ...seed };
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(empties, key)) out[key] = empties[key];
  }
  return out as T;
}

/**
 * The «Do uzupełnienia» badge of a form field is on while its key is still in
 * `pendingFields` AND the control is empty — it goes out as soon as the user
 * fills it (before «Zapisz») and comes back when he clears it (§19.10.1).
 */
export function pendingBadgeShown(
  pending: readonly string[],
  key: string,
  value: unknown,
): boolean {
  return pending.includes(key) && isEmptyFormValue(value);
}

/** The keys of `tolerated` whose value in `values` is still empty. */
export function emptyToleratedKeys(
  values: Readonly<Record<string, unknown>>,
  tolerated: readonly string[],
): string[] {
  return tolerated.filter((key) => isEmptyFormValue(values[key]));
}

function omitKeys<T extends FieldValues>(values: T, keys: readonly string[]): T {
  const out: Record<string, unknown> = { ...values };
  for (const key of keys) delete out[key];
  return out as T;
}

/**
 * Wraps a form resolver so that the keys of `tolerated` may stay empty:
 *  - before validation, each still-empty tolerated key takes its stand-in from
 *    `standIns` (a value the schema accepts — for a key the schema REQUIRES)
 *    or is dropped (for a key the schema already treats as optional);
 *  - after a successful validation those keys are removed from the output, so
 *    the submit handler never sees them and they never reach the body.
 * A filled tolerated key is validated and passed on like any other field.
 * With nothing tolerated (create, a record without marks) the base resolver
 * runs untouched.
 */
export function tolerateEmptyKeys<T extends FieldValues>(
  base: Resolver<T>,
  tolerated: readonly string[],
  standIns: Readonly<Record<string, unknown>> = {},
): Resolver<T> {
  if (tolerated.length === 0) return base;
  return async (values, context, options) => {
    const emptied = emptyToleratedKeys(values, tolerated);
    if (emptied.length === 0) return base(values, context, options);
    const filled: Record<string, unknown> = { ...values };
    for (const key of emptied) {
      if (Object.prototype.hasOwnProperty.call(standIns, key)) filled[key] = standIns[key];
      else delete filled[key];
    }
    const result = await base(filled as T, context, options);
    if (Object.keys(result.errors).length > 0) return result;
    const success: ResolverSuccess<T> = {
      values: omitKeys(result.values as T, emptied),
      errors: {},
    };
    return success;
  };
}

// ─── Per-entity form shapes ──────────────────────────────

/**
 * The EMPTY form value of each pendable key in its edit form (§19.10.2): a text
 * input / select / date input holds `''`, the driver's languages `[]`, a number
 * input (the rates, `insuranceValue`, `sideClearance`) `undefined`, and the
 * «Certyfikat L» Tak / Nie group `null`.
 *
 * Why `null` for Tak / Nie: it is a `<Controller>`, and react-hook-form's
 * `useWatch` falls back to the value it saw when the control MOUNTED whenever
 * the form value is `undefined` (`get(values, name, mountDefault)`). The
 * control mounts with the dialog, before the open's `reset` — so on the first
 * open after a page load (defaults: `false`), or after editing an unmarked
 * vehicle, a marked «Certyfikat L» showed «Nie» while the form held no answer.
 * `null` is a value, not a miss, so no fallback; `isEmptyFormValue` still
 * reads it as «no answer».
 */
export const PENDING_FORM_EMPTY: {
  readonly [E in PendingEntity]: Readonly<Record<(typeof PENDABLE_FIELDS)[E][number], unknown>>;
} = {
  carrier: {
    email: '',
    ordersEmail: '',
    nip: '',
    contactPerson: '',
    phone: '',
    accountEur: '',
    companyAddress: '',
    insuranceValue: undefined,
  },
  vehicle: {
    certificateL: null,
    type: '',
    rateDe: undefined,
    rateUe: undefined,
    rateExport: undefined,
    rateImport: undefined,
  },
  trailer: { trailerTypeId: '', sideClearance: undefined },
  driver: {
    phone: '',
    idDocumentNumber: '',
    nationality: '',
    languages: [],
    licenseExpiry: '',
  },
};

/**
 * Stand-ins for the marked keys the edit RESOLVER requires (the vehicle and
 * driver edits validate with the create rules) — never sent (dropped from the
 * output). The carrier and trailer edits validate with the partial update
 * schemas, which already take an absent key, so they need none.
 */
export const VEHICLE_EDIT_STAND_INS: Readonly<Record<string, unknown>> = {
  certificateL: false,
  type: 'STD',
  rateDe: 0,
  rateUe: 0,
  rateExport: 0,
  rateImport: 0,
};

export const DRIVER_EDIT_STAND_INS: Readonly<Record<string, unknown>> = {
  phone: '-',
  idDocumentNumber: '-',
  nationality: 'OTHER',
  languages: ['OTHER'],
  licenseExpiry: '2000-01-01',
};

/**
 * What the carrier edit form tolerates empty: its pending keys plus an e-mail
 * that holds a placeholder address (seeded `''` — never shown, never sent
 * back; the update schema has no empty-string coercion on `email`). The vehicle,
 * trailer and driver edits tolerate their pending field keys only
 * (`pendingFieldKeysOf`).
 */
export function carrierEditTolerated(carrier: {
  pendingFields?: readonly string[] | null;
  email?: string | null;
  ordersEmail?: string | null;
}): string[] {
  const out = pendingFieldKeysOf('carrier', carrier.pendingFields);
  for (const key of ['email', 'ordersEmail'] as const) {
    if (isPlaceholderEmail(carrier[key]) && !out.includes(key)) out.push(key);
  }
  return out;
}
