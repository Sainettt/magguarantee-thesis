// «Tryb uzupełniania danych» in the four create forms and the mark-tolerant
// edits (docs/37 §4.4–4.7, docs/14 §19.12.3–19.12.4). Pure —
// `fillMode.test.ts` runs every rule against the REAL shared schemas.
//
// CREATE (`fillMode` = create AND the mode is on, `useCreateFillMode`):
//   - the resolver is the shared relaxed schema the api parses
//     (`Create*FillMode*Schema`) — no second copy of the rules in the web:
//     every key of `FILL_MODE_OPTIONAL_KEYS` may stay empty, a given value is
//     validated in full, the identity minimum and «data under a checkbox» stay;
//   - `createFieldRequired` — the `*` of a field: strict → as today; in the
//     mode → only keys OUTSIDE `FILL_MODE_OPTIONAL_KEYS`;
//   - `fillModePreviewKeys` — the preview badges and the footer count:
//     `pendingKeysOnCreate` (shared, the api's own call) over the form values
//     with every blank read as «not given», plus the file categories that the
//     save will carry. Exactly what the api will write.
//
// EDIT (docs/37 §4.7 — by the MARK, never by the mode):
//   - `vehicleEditFormSchemaFor` — with `countries` marked, the edit validates
//     with the create rules MINUS «min. 2 z 3: GB / IT / FR» (shared
//     `refineFillModeVehicle`); without it — the unchanged
//     `VehicleEditFormSchema`;
//   - `fileSlotTolerated` — a file slot under a checkbox (XL certificate,
//     świadectwo ADR) is not required while its non-field mark stands.

import {
  CreateCarrierFillModeObjectSchema,
  CreateDriverFillModeSchema,
  CreateTrailerFillModeSchema,
  CreateVehicleFillModeSchema,
  CreateVehicleObjectSchema,
  FILL_MODE_OPTIONAL_KEYS,
  VehicleEditFormSchema,
  isFillModeOptionalKey,
  pendingKeysOnCreate,
  refineFillModeVehicle,
  type DocumentCategoryOf,
  type FillModeCreateContexts,
  type FillModeCreateInputs,
  type PendingEntity,
  type PendingKey,
  type PendingStateKey,
} from '@magguarantee/shared';
import { z } from 'zod';

import {
  carrierFormPassword,
  carrierFormRegistryDetailsRefine,
} from '@/lib/carriers/carrierForm';

import { isEmptyFormValue } from './pendingFields';

// ─── Create: resolver schemas ────────────────────────────

/**
 * The carrier create in the mode — the relaxed object the api parses, with
 * `.passthrough()` for the form-only keys (`_vatCountry` / `_vatNumber`,
 * `active`), which the dialog strips before the call. The strict create's
 * kabotaż ⇒ date refine moved to the file part (docs/37 §9). An empty
 * temporary password is «not given» (the api generates one) — as in the
 * strict create (`carrierFormPassword`, docs/14 §19.12.9 W15). The foreign
 * register keeps its rule in the mode (docs/40 §6.1 p. 5): with
 * «Zagraniczny» the country and the register line are required, exactly as
 * the api's `CreateCarrierFillModeSchema` refines — via the form variant of
 * the refine (`carrierFormRegistryDetailsRefine`, which judges what the
 * request will carry).
 */
export const carrierFillModeFormSchema = CreateCarrierFillModeObjectSchema.extend({
  password: carrierFormPassword(CreateCarrierFillModeObjectSchema.shape.password),
  registryCountry: z.string().nullable().optional(),
  registryDetails: z.string().nullable().optional(),
})
  .passthrough()
  .superRefine(carrierFormRegistryDetailsRefine);

/** The vehicle / trailer / driver creates in the mode — the api's schemas as they are. */
export const vehicleFillModeFormSchema = CreateVehicleFillModeSchema;
export const trailerFillModeFormSchema = CreateTrailerFillModeSchema;
export const driverFillModeFormSchema = CreateDriverFillModeSchema;

/** The keys whose strict-time errors go when the mode turns on (§19.12.5). */
export function fillModeRelaxedKeys<E extends PendingEntity>(entity: E): readonly string[] {
  return FILL_MODE_OPTIONAL_KEYS[entity];
}

/**
 * The `*` of a create-form field: always in a strict form; in the mode only
 * outside `FILL_MODE_OPTIONAL_KEYS` (the identity minimum of decision 2 and
 * the «data under a checkbox» of decision 3).
 */
export function createFieldRequired(
  entity: PendingEntity,
  key: string,
  fillMode: boolean,
): boolean {
  return !fillMode || !isFillModeOptionalKey(entity, key);
}

// ─── Create: the preview marks (D6, D7) ──────────────────

/**
 * Form values as `pendingKeysOnCreate` reads the parsed DTO: every blank
 * (`isEmptyFormValue` — `''`, whitespace, `null`, `NaN`, `[]`) is «not given»,
 * as the relaxed schema's preprocess makes it. `false` and `0` stay answers.
 */
export function fillModeCreateInput(
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    out[key] = isEmptyFormValue(value) ? undefined : value;
  }
  return out;
}

/**
 * The marks a fill-mode create of `entity` will get — `pendingKeysOnCreate`
 * over the form values (`fillModeCreateInput`) and the categories of the file
 * parts the save carries. Field keys in `PENDABLE_FIELDS` order, then the
 * non-field keys. The preview badges and the footer count read this list.
 */
export function fillModePreviewKeys<E extends PendingEntity>(
  entity: E,
  values: Readonly<Record<string, unknown>>,
  fileCategories: readonly DocumentCategoryOf<E>[] = [],
): PendingKey<E>[] {
  const input = fillModeCreateInput(values);
  // The carrier's placeholder e-mail is built from the login — a string even
  // while the field is still empty.
  if (entity === 'carrier') input.login = typeof values.login === 'string' ? values.login : '';
  // `stdTrailerTypeId` only shapes a placeholder, never the marks.
  const ctx = { fileCategories, stdTrailerTypeId: null };
  return pendingKeysOnCreate(
    entity,
    input as unknown as FillModeCreateInputs[E],
    ctx as unknown as FillModeCreateContexts[E],
  ).pendingFields;
}

// ─── Edit: tolerance by the mark (docs/37 §4.7) ──────────

/**
 * The vehicle edit while the record carries `countries`: the create rules
 * without «min. 2 z 3: GB / IT / FR» — `.strip()` like `VehicleEditFormSchema`,
 * the fuel-card / porozumienie / waste / ADR refines kept.
 */
export const vehicleEditCountriesMarkedSchema =
  CreateVehicleObjectSchema.strip().superRefine(refineFillModeVehicle);

/** The vehicle edit's schema for the record's marks (`pendingKeysOf`). */
export function vehicleEditFormSchemaFor(
  pending: readonly string[],
): typeof VehicleEditFormSchema | typeof vehicleEditCountriesMarkedSchema {
  return pending.includes('countries') ? vehicleEditCountriesMarkedSchema : VehicleEditFormSchema;
}

/** The file marks whose slot an edit lets go empty while the mark stands. */
export type FileSlotMark = PendingStateKey<'trailer'> | PendingStateKey<'driver'>;

/**
 * An edit's file slot under a checkbox (`certXlFile`, `adrCertificateFile`):
 * not required while its mark stands — the record was created without the
 * file, and the api skips the check for it (docs/37 §4.7).
 */
export function fileSlotTolerated(pending: readonly string[], mark: FileSlotMark): boolean {
  return pending.includes(mark);
}

/** How many of GB / IT / FR are ticked — the `countries` mark holds below 2. */
export function countriesTicked(values: {
  gb?: boolean | null;
  it?: boolean | null;
  fr?: boolean | null;
}): number {
  return [values.gb, values.it, values.fr].filter((v) => v === true).length;
}

/** «min. 2 z 3» of the vehicle (`CreateVehicleSchema`, `stalePendingKeys`). */
export const MIN_COUNTRIES = 2;
