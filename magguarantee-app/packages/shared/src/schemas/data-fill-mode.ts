// «Tryb uzupełniania danych» — HTTP wire contracts (docs/37, 2026-11-19).
//
//   - GET /settings/data-fill-mode — `DataFillModeSettingsDto` (admin, `limits.manage`)
//   - PUT /settings/data-fill-mode — `UpdateDataFillModeSchema` → `DataFillModeSettingsDto`
//   - GET /data-fill-mode          — `DataFillModeStatusDto` (`carriers.write` or `fleet.write`)
//   - the RELAXED create bodies of POST /carriers, /vehicles, /trailers, /drivers
//     that the api parses instead of the strict ones while the mode is active.
//
// The relaxed creates are DERIVED from the strict ones (which do not change):
// the same `.strict()` object with every key of `FILL_MODE_OPTIONAL_KEYS`
// optional — absent or empty (`''`, whitespace, `null`, `NaN`, `[]`) reads as
// «not given»; a value that IS given is validated exactly like in the strict
// schema (NIP format, OCP ≥ 250 000, no placeholder e-mail, side clearance
// 0–5 m, …). The «data under a checkbox» refines stay (docs/37 decision 3):
// fuel card ⇒ number / expiry / PIN and porozumienie, waste ⇒ ≥ 1 country,
// ADR ⇒ ≥ 1 class, belts / mats / beams ⇒ count ≥ 1 (3 is the target, shown as
// a shortfall, since 2026-11-20 — same as strict), sliding roof ⇒ edscha,
// certyfikat XL «Jest» ⇒ ważny / nieważny (2026-11-23), carrier foreign
// register ⇒ country + name and number (2026-11-25, docs/40 §6.1 p. 5).
// Dropped: the vehicle «min. 2 z 3: GB / IT / FR» (now the `countries` mark)
// and the carrier `cabotageDe ⇒ cabotageDeExpiresAt` (that date belongs to the
// kabotaż file part, which the mode lets go — the api requires the date with
// the file and refuses it without one, like the OCP date). The api decides
// which schema applies from its own snapshot of the mode; the client never
// sends the mode, and `pendingFields` stays refused by every body.

import { z } from 'zod';

import { FILL_MODE_OPTIONAL_KEYS } from '../domain/data-fill-mode';
import { CreateCarrierObjectSchema, carrierRegistryDetailsRefine } from './carriers';
import { IsoDateSchema } from './common';
import { CreateDriverObjectSchema, driverAdrRefine } from './drivers';
import { KontrolaSettingsChangeSchema } from './kontrola';
import { CreateTrailerObjectSchema, trailerCreateRefine } from './trailers';
import {
  CreateVehicleObjectSchema,
  vehicleFuelCardAgreementRefine,
  vehicleFuelCardRefine,
  vehicleWasteAdrRefine,
} from './vehicles';

// ─── Relaxing a strict create field ──────────────────────

/**
 * «Not given» in a fill-mode create: `undefined` / `null`, a blank string (an
 * empty multipart part or form input, whitespace only), `NaN` (a cleared
 * number input), an empty list (a multi-select with nothing picked). `false`
 * and `0` ARE values.
 */
function isBlankInput(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (typeof value === 'number') return Number.isNaN(value);
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** A strict create field made optional: blank → `undefined`, anything else → the strict rule. */
type FillModeOptional<T extends z.ZodTypeAny> = z.ZodEffects<
  z.ZodOptional<T>,
  z.output<z.ZodOptional<T>>,
  unknown
>;

function fillModeOptional<T extends z.ZodTypeAny>(schema: T): FillModeOptional<T> {
  return z.preprocess((value) => (isBlankInput(value) ? undefined : value), schema.optional());
}

/** The shape patch that relaxes `keys` of a strict create shape. */
function relaxedShape<S extends z.ZodRawShape, K extends keyof S & string>(
  shape: S,
  keys: readonly K[],
): { [P in K]: FillModeOptional<S[P]> } {
  const patch: Partial<{ [P in K]: FillModeOptional<S[P]> }> = {};
  for (const key of keys) {
    // `K extends keyof S`, so the field exists; the index signature of
    // `ZodRawShape` (+ `noUncheckedIndexedAccess`) widens it to `| undefined`.
    const field = shape[key] as S[K];
    patch[key] = fillModeOptional<S[K]>(field);
  }
  return patch as { [P in K]: FillModeOptional<S[P]> };
}

// ─── Carrier ─────────────────────────────────────────────

/**
 * `POST /carriers` while the data-fill mode is active — `CreateCarrierObjectSchema`
 * with `FILL_MODE_OPTIONAL_KEYS.carrier` optional (the eight pendable keys,
 * `registryKind`, `insuranceExpiresAt`). Kept: `login`, `name`, `opiekunId`
 * (decision 2) and the rest as in strict. A given `email` / `ordersEmail` that
 * is a placeholder is refused as before; an empty one becomes
 * `brak+<login>@myfloat.invalid` + the mark (`pendingKeysOnCreate`).
 */
export const CreateCarrierFillModeObjectSchema = CreateCarrierObjectSchema.extend(
  relaxedShape(CreateCarrierObjectSchema.shape, FILL_MODE_OPTIONAL_KEYS.carrier),
);

/**
 * What the api parses: the object + `carrierRegistryDetailsRefine` — the
 * foreign register's `registryCountry` / `registryDetails` are NOT optional
 * keys (docs/40 §6.1 p. 5): with `registryKind = 'foreign'` both are required
 * in the mode too, without a kind neither may be sent. The strict
 * `carrierCabotageExpiryRefine` is a FILE-date rule and moves to the api (see
 * the header).
 */
export const CreateCarrierFillModeSchema =
  CreateCarrierFillModeObjectSchema.superRefine(carrierRegistryDetailsRefine);
export type CreateCarrierFillModeDto = z.infer<typeof CreateCarrierFillModeSchema>;

// ─── Vehicle ─────────────────────────────────────────────

/**
 * `POST /vehicles` in the mode — `CreateVehicleObjectSchema` with
 * `certificateL`, `type` and the four rates optional. Kept: `carrierId`,
 * `plateNumber` (decision 2). A device number without the `gps` file part
 * and fewer than 2 of GB / IT / FR become marks (`gpsAgreementScan`,
 * `countries`), not errors.
 */
export const CreateVehicleFillModeObjectSchema = CreateVehicleObjectSchema.extend(
  relaxedShape(CreateVehicleObjectSchema.shape, FILL_MODE_OPTIONAL_KEYS.vehicle),
);

/**
 * The cross-field rules of a fill-mode vehicle — the strict ones minus
 * «min. 2 z 3: GB / IT / FR». Exported so a form can bolt it onto its own
 * variant (`CreateVehicleFillModeObjectSchema.passthrough()`).
 */
export function refineFillModeVehicle(
  d: Parameters<typeof vehicleFuelCardRefine>[0] &
    Parameters<typeof vehicleFuelCardAgreementRefine>[0] &
    Parameters<typeof vehicleWasteAdrRefine>[0],
  ctx: z.RefinementCtx,
): void {
  vehicleFuelCardRefine(d, ctx);
  vehicleFuelCardAgreementRefine(d, ctx);
  vehicleWasteAdrRefine(d, ctx);
}

export const CreateVehicleFillModeSchema =
  CreateVehicleFillModeObjectSchema.superRefine(refineFillModeVehicle);
export type CreateVehicleFillModeDto = z.infer<typeof CreateVehicleFillModeSchema>;

// ─── Trailer ─────────────────────────────────────────────

/**
 * `POST /trailers` in the mode — `CreateTrailerObjectSchema` with
 * `trailerTypeId` and `sideClearance` optional (an empty type becomes the
 * `STD` type + mark). Kept: `carrierId`, `plateNumber`, and
 * `trailerCreateRefine` (the counts / edscha rule and, since 2026-11-23, the
 * «Certyfikat XL» pair: `certXl` may stay unanswered — absent, stored `null`,
 * `certXlValid` `null` — but `certXl: true` still needs `certXlValid`).
 * `certXl` without the `cert_xl` file part becomes the `certXlFile` mark.
 */
export const CreateTrailerFillModeObjectSchema = CreateTrailerObjectSchema.extend(
  relaxedShape(CreateTrailerObjectSchema.shape, FILL_MODE_OPTIONAL_KEYS.trailer),
);

export const CreateTrailerFillModeSchema =
  CreateTrailerFillModeObjectSchema.superRefine(trailerCreateRefine);
export type CreateTrailerFillModeDto = z.infer<typeof CreateTrailerFillModeSchema>;

/**
 * 422 — a fill-mode `POST /trailers` without `trailerTypeId`, while the
 * catalogue has no ACTIVE trailer type named `STD` (the placeholder type,
 * docs/36 §3.1 p. 10, docs/37 §4.8). Nothing is written. `extensions.field`
 * = `trailerTypeId` — the web shows `trailers.errors.stdTypeMissing` under
 * «Typ naczepy» (docs/14 §19.12.5).
 */
export const TRAILER_STD_TYPE_MISSING = 'TRAILER_STD_TYPE_MISSING' as const;

/** Human fallback for {@link TRAILER_STD_TYPE_MISSING} — the web localises by code. */
export const TRAILER_STD_TYPE_MISSING_MESSAGE =
  'Brak typu naczepy „STD” w katalogu. Wybierz typ naczepy albo poproś administratora o dodanie typu STD.';

/** The name of the placeholder trailer type (`TrailerType.name`, unique). */
export const TRAILER_PLACEHOLDER_TYPE_NAME = 'STD' as const;

// ─── Driver ──────────────────────────────────────────────

/**
 * `POST /drivers` in the mode — `CreateDriverObjectSchema` with `phone`,
 * `idDocumentNumber`, `nationality`, `languages` and `licenseExpiry` optional.
 * Kept: `firstName`, `lastName` (decision 2; `carrierId` as in strict —
 * optional in Zod, the service requires it from staff) and `driverAdrRefine`.
 * `adr` without the `adr` file part becomes the `adrCertificateFile` mark.
 */
export const CreateDriverFillModeObjectSchema = CreateDriverObjectSchema.extend(
  relaxedShape(CreateDriverObjectSchema.shape, FILL_MODE_OPTIONAL_KEYS.driver),
);

export const CreateDriverFillModeSchema =
  CreateDriverFillModeObjectSchema.superRefine(driverAdrRefine);
export type CreateDriverFillModeDto = z.infer<typeof CreateDriverFillModeSchema>;

// ─── Settings — GET / PUT /settings/data-fill-mode ───────

/** 400 message — an end date sent with the mode switched off. */
export const DATA_FILL_MODE_UNTIL_REQUIRES_ENABLED_MESSAGE =
  'Data «do dnia» tylko przy włączonym trybie.';

/**
 * 422 — `PUT /settings/data-fill-mode` with `until` before today (Europe/Warsaw;
 * today itself is fine — the end day is inclusive). Raised by the api (it
 * knows «today»), carried as `extensions.code`.
 */
export const DATA_FILL_MODE_UNTIL_IN_PAST = 'DATA_FILL_MODE_UNTIL_IN_PAST' as const;

/** Human fallback for {@link DATA_FILL_MODE_UNTIL_IN_PAST} — the web localises by code. */
export const DATA_FILL_MODE_UNTIL_IN_PAST_MESSAGE = 'Data «do dnia» nie może być w przeszłości.';

/**
 * Body of `PUT /settings/data-fill-mode` — a full replace of the switch:
 * `enabled` and `until` (`YYYY-MM-DD`, the last day, inclusive — or `null` =
 * no end date; an empty form value `''` reads as `null`). With
 * `enabled: false` the date must be `null` (switching off clears it, docs/37
 * §4.2) — a plain 400 otherwise. A date in the past is the api's 422
 * {@link DATA_FILL_MODE_UNTIL_IN_PAST}. Audited `settings.updateDataFillMode`.
 */
export const UpdateDataFillModeSchema = z
  .object({
    enabled: z.boolean(),
    until: z.preprocess((value) => (value === '' ? null : value), IsoDateSchema.nullable()),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (!d.enabled && d.until !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['until'],
        message: DATA_FILL_MODE_UNTIL_REQUIRES_ENABLED_MESSAGE,
      });
    }
  });
export type UpdateDataFillModeDto = z.infer<typeof UpdateDataFillModeSchema>;

/**
 * Response of `GET` and `PUT /settings/data-fill-mode`: the stored switch
 * (`enabled`, `until`), whether it is in force today (`active` —
 * `isDataFillModeActive`; `enabled` with a past `until` is `active: false`,
 * «wygasł»), and the last change from the audit log (`null` = never changed
 * through the API; same shape as the Kontrola section).
 */
export const DataFillModeSettingsDtoSchema = z.object({
  enabled: z.boolean(),
  until: IsoDateSchema.nullable(),
  active: z.boolean(),
  lastChange: KontrolaSettingsChangeSchema.nullable(),
});
export type DataFillModeSettingsDto = z.infer<typeof DataFillModeSettingsDtoSchema>;

// ─── Status — GET /data-fill-mode ────────────────────────

/**
 * Response of `GET /data-fill-mode` — what the create forms and the banner
 * read (`dataFillModeStatus`): `active` today, and `until` = the inclusive end
 * day while active (`null` when inactive or without an end date). Not in
 * `/auth/me` — it would go stale (docs/37 §4.2).
 */
export const DataFillModeStatusDtoSchema = z.object({
  active: z.boolean(),
  until: IsoDateSchema.nullable(),
});
export type DataFillModeStatusDto = z.infer<typeof DataFillModeStatusDtoSchema>;
