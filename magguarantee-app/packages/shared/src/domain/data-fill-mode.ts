// «Tryb uzupełniania danych» — the data-fill mode (docs/37, 2026-11-19).
//
// While an admin keeps the mode on (Ustawienia, optional end date «do dnia»),
// the four create forms — carrier, vehicle, trailer, driver — accept a record
// with its required data / files left empty: the api writes the import's
// neutral placeholder into the NOT NULL columns (docs/36 §3.1 p. 10) and the
// key into `pendingFields` («Do uzupełnienia»), and everything docs/36 built
// takes over (badges, «Braki danych», the delegation / claim blocks, clearing
// on save). Turning the mode off returns the forms to the strict validation.
//
// This file is the pure part of that contract:
//   - `FILL_MODE_OPTIONAL_KEYS` — the ONE list of the keys a create may leave
//     empty in the mode (api and web share it; the relaxed Zod schemas in
//     `schemas/data-fill-mode.ts` are built from it);
//   - `pendingKeysOnCreate` — the keys a fill-mode create marks and the
//     placeholders that make its DTO DB-ready;
//   - `isDataFillModeActive` / `dataFillModeStatus` — the lazy auto-off
//     (docs/37 §4.1: no cron, the end date is inclusive, Europe/Warsaw).
//
// Pure TypeScript — no Zod, Nest, Next or Prisma; no clock reads (the caller
// passes «today»).

import { dayNumberFromIso } from './civil-date';
import type { DocumentCategoryOf } from './document-expiry';
import {
  PENDABLE_FIELDS,
  heldPendingStateKeys,
  isRealPendingValue,
  placeholderEmailFor,
  type CarrierPendableField,
  type DriverPendableField,
  type PendableField,
  type PendingEntity,
  type PendingKey,
  type PendingStateAttachment,
  type PendingStateOf,
  type TrailerPendableField,
  type VehiclePendableField,
} from './pending-fields';

// ─── Optional keys of a fill-mode create ─────────────────

/**
 * The keys a create may leave empty while the data-fill mode is active
 * (docs/37 §4.4) — every value-pendable key of the entity
 * ({@link PENDABLE_FIELDS}) plus, on the carrier, `registryKind` (an unset
 * registry already shows and blocks as `registry_unset`; the foreign
 * register's `registryCountry` / `registryDetails` are deliberately NOT here —
 * a chosen `foreign` kind requires both in the mode too, docs/40 §6.1 p. 5) and
 * `insuranceExpiresAt` (the date of the OCP file part — the api still requires
 * it whenever that file is sent, and refuses it without the file).
 *
 * Everything else stays as in the strict create: the identity minimum of
 * decision 2 (carrier `login` / `name` / `opiekunId`; vehicle and trailer
 * `carrierId` / `plateNumber`; driver `firstName` / `lastName`, `carrierId` as
 * today — optional in Zod, required by the service for staff) and every
 * «data under a checkbox» rule of decision 3. Missing FILES are not keys here:
 * file parts live outside Zod (the api decides on them).
 */
export const FILL_MODE_OPTIONAL_KEYS = {
  carrier: [...PENDABLE_FIELDS.carrier, 'registryKind', 'insuranceExpiresAt'],
  vehicle: [...PENDABLE_FIELDS.vehicle],
  trailer: [...PENDABLE_FIELDS.trailer],
  driver: [...PENDABLE_FIELDS.driver],
} as const satisfies Record<PendingEntity, readonly string[]>;

/** A key of entity `E` that a fill-mode create may leave empty. */
export type FillModeOptionalKey<E extends PendingEntity> =
  (typeof FILL_MODE_OPTIONAL_KEYS)[E][number];

/** `true` when a fill-mode create of `entity` may leave `key` empty. */
export function isFillModeOptionalKey<E extends PendingEntity>(
  entity: E,
  key: string,
): key is FillModeOptionalKey<E> {
  return (FILL_MODE_OPTIONAL_KEYS[entity] as readonly string[]).includes(key);
}

// ─── Marks and placeholders of a fill-mode create ────────

/**
 * What {@link pendingKeysOnCreate} reads from the PARSED relaxed create DTO
 * (`CreateCarrierFillModeSchema` & co.; the DTO itself fits — extra keys are
 * fine). Pendable keys are read as `unknown`: absent / blank means «left empty».
 */
export interface FillModeCreateInputs {
  carrier: { login: string } & Partial<Record<CarrierPendableField, unknown>>;
  vehicle: {
    /** The device number (blank already turned into `undefined` by Zod). */
    gpsDeviceNumber?: string | null | undefined;
    gb?: boolean | null | undefined;
    it?: boolean | null | undefined;
    fr?: boolean | null | undefined;
  } & Partial<Record<VehiclePendableField, unknown>>;
  trailer: { certXl?: boolean | null | undefined } & Partial<Record<TrailerPendableField, unknown>>;
  driver: { adr?: boolean | null | undefined } & Partial<Record<DriverPendableField, unknown>>;
}

/** The request around the DTO, per entity. */
export interface FillModeCreateContexts {
  carrier: FillModeFileContext<'carrier'>;
  vehicle: FillModeFileContext<'vehicle'>;
  trailer: FillModeFileContext<'trailer'> & {
    /**
     * Id of the trailer type `STD` (by name) — the placeholder of an empty
     * `trailerTypeId` (docs/36 §3.1 p. 10, docs/37 §4.8). Read only when the
     * DTO has no `trailerTypeId`; `null` = no such type, and the placeholder is
     * then `null` too — the api answers 422 (not a 500 on the NOT NULL FK).
     */
    stdTrailerTypeId: string | null;
  };
  driver: FillModeFileContext<'driver'>;
}

/** @see FillModeCreateContexts */
export interface FillModeFileContext<E extends PendingEntity> {
  /**
   * Categories of the file parts the create request carries (any order,
   * duplicates fine). They count as approved — only staff create records, and
   * a staff upload is approved at once (`documentStatusForUploader`).
   */
  fileCategories: readonly DocumentCategoryOf<E>[];
}

/**
 * The placeholder of each value-pendable key — docs/36 §3.1 p. 10, the table
 * the import writes (`tools/carrier-import/lib/records.js`): `''` texts, the
 * per-login e-mail, `0`, `false`, `STD`, `OTHER`, `[]`; the four vehicle
 * rates and the driver's `licenseExpiry` stay `NULL` (decision 15).
 */
export interface FillModePlaceholders {
  carrier: Partial<{
    email: string;
    ordersEmail: string;
    nip: '';
    contactPerson: '';
    phone: '';
    accountEur: '';
    companyAddress: '';
    insuranceValue: 0;
  }>;
  vehicle: Partial<{
    certificateL: false;
    type: 'STD';
    rateDe: null;
    rateUe: null;
    rateExport: null;
    rateImport: null;
  }>;
  trailer: Partial<{ trailerTypeId: string | null; sideClearance: 0 }>;
  driver: Partial<{
    phone: '';
    idDocumentNumber: '';
    nationality: 'OTHER';
    languages: [];
    licenseExpiry: null;
  }>;
}

/** Result of {@link pendingKeysOnCreate}. */
export interface FillModeCreatePlan<E extends PendingEntity> {
  /**
   * The new record's `pendingFields`: the value keys left empty (in
   * {@link PENDABLE_FIELDS} order), then the non-field keys whose condition
   * holds (in `PENDING_STATE_KEYS` order). Empty = a complete record.
   */
  pendingFields: PendingKey<E>[];
  /**
   * One entry per value key in `pendingFields` — merge it OVER the DTO
   * (`{ ...dto, ...placeholders }`) to get the DB-ready values; a blank
   * value the DTO still holds (`'  '`) is overwritten.
   */
  placeholders: FillModePlaceholders[E];
}

/** The value type of placeholder `K` of entity `E` (`never` for a key without one). */
type PlaceholderOf<E extends PendingEntity, K> = Required<FillModePlaceholders[E]>[K &
  keyof FillModePlaceholders[E]];

/** One placeholder per pendable key — a key without an entry, or of the wrong type, fails to compile. */
type PlaceholderTable = {
  readonly [E in PendingEntity]: {
    readonly [K in PendableField<E>]-?: (
      dto: FillModeCreateInputs[E],
      ctx: FillModeCreateContexts[E],
    ) => PlaceholderOf<E, K>;
  };
};

const PLACEHOLDER: PlaceholderTable = {
  carrier: {
    email: (dto) => placeholderEmailFor(dto.login),
    ordersEmail: (dto) => placeholderEmailFor(dto.login),
    nip: () => '',
    contactPerson: () => '',
    phone: () => '',
    accountEur: () => '',
    companyAddress: () => '',
    insuranceValue: () => 0,
  },
  vehicle: {
    certificateL: () => false,
    type: () => 'STD',
    rateDe: () => null,
    rateUe: () => null,
    rateExport: () => null,
    rateImport: () => null,
  },
  trailer: {
    trailerTypeId: (_dto, ctx) => ctx.stdTrailerTypeId,
    sideClearance: () => 0,
  },
  driver: {
    phone: () => '',
    idDocumentNumber: () => '',
    nationality: () => 'OTHER',
    languages: () => [],
    licenseExpiry: () => null,
  },
};

/** The request's files as approved, live attachments (the state of a new record). */
function requestFiles<E extends PendingEntity>(
  ctx: FillModeFileContext<E>,
): PendingStateAttachment<E>[] {
  return ctx.fileCategories.map((category) => ({
    category,
    status: 'approved',
    expiresAt: null,
    deletedAt: null,
  }));
}

/** The state of the record a create WOULD write — the input of the non-field rules. */
const CREATE_STATE: {
  readonly [E in PendingEntity]: (
    dto: FillModeCreateInputs[E],
    ctx: FillModeCreateContexts[E],
  ) => PendingStateOf[E];
} = {
  carrier: () => ({}),
  vehicle: (dto, ctx) => ({
    // A device number on create = the api mounts that device (or fails 409).
    gpsDevice: dto.gpsDeviceNumber ? { status: 'uzywany' } : null,
    gb: dto.gb ?? null,
    it: dto.it ?? null,
    fr: dto.fr ?? null,
    attachments: requestFiles(ctx),
  }),
  trailer: (dto, ctx) => ({ certXl: dto.certXl ?? null, attachments: requestFiles(ctx) }),
  driver: (dto, ctx) => ({ adr: dto.adr === true, attachments: requestFiles(ctx) }),
};

/**
 * The marks of a create in the data-fill mode (docs/37 §4.4–4.5) — for the
 * PARSED relaxed DTO and the request's file parts:
 *  - a value-pendable key whose DTO value is not real data (the clearing rule
 *    `isRealPendingValue`: absent, blank text, an empty list, …) is marked and
 *    gets its placeholder;
 *  - a non-field key is marked when its condition holds for the record as
 *    created (device without a `gps` file part, `certXl` without `cert_xl`,
 *    `adr` without `adr`, fewer than 2 of GB / IT / FR) — the same rule
 *    `stalePendingKeys` later drops it by, so a fresh mark is never stale.
 * A strict-valid DTO gets no mark and no placeholder. Pure.
 */
export function pendingKeysOnCreate<E extends PendingEntity>(
  entity: E,
  dto: FillModeCreateInputs[E],
  ctx: FillModeCreateContexts[E],
): FillModeCreatePlan<E> {
  const values: Readonly<Record<string, unknown>> = dto;
  const table = PLACEHOLDER[entity];
  const fieldKeys: readonly PendableField<E>[] = PENDABLE_FIELDS[entity];
  const pendingFields: PendingKey<E>[] = [];
  const placeholders: Partial<Record<PendableField<E>, unknown>> = {};
  for (const key of fieldKeys) {
    if (isRealPendingValue(entity, key, values[key])) continue;
    pendingFields.push(key);
    placeholders[key] = table[key](dto, ctx);
  }
  pendingFields.push(...heldPendingStateKeys(entity, CREATE_STATE[entity](dto, ctx)));
  return { pendingFields, placeholders: placeholders as FillModePlaceholders[E] };
}

/**
 * A fill-mode create DTO `T` with every value-pendable key DEFINED: the DTO's
 * own value or the placeholder (`''`, the per-login e-mail, `0`, `false`,
 * `STD`, `OTHER`, `[]`; `null` for the vehicle rates and `licenseExpiry`; the
 * STD type id or `null` for `trailerTypeId`). Every other key keeps its type.
 */
export type FillModeCreateValues<E extends PendingEntity, T> = Omit<T, PendableField<E>> & {
  [K in PendableField<E> & keyof T]-?: Exclude<T[K], undefined> | PlaceholderOf<E, K>;
};

/**
 * {@link pendingKeysOnCreate} plus the merge: the DB-ready `values` (the DTO
 * with the placeholders over it) and the record's `pendingFields`. What the
 * api's four fill-mode creates call. Pure.
 */
export function fillModeCreate<E extends PendingEntity, T extends FillModeCreateInputs[E]>(
  entity: E,
  dto: T,
  ctx: FillModeCreateContexts[E],
): { values: FillModeCreateValues<E, T>; pendingFields: PendingKey<E>[] } {
  const plan = pendingKeysOnCreate(entity, dto, ctx);
  // Sound by construction: the plan holds a placeholder for EVERY pendable key
  // whose DTO value is not real data — `undefined` included — so after the
  // merge no pendable key is left undefined.
  const merged: Readonly<Record<string, unknown>> = { ...dto, ...plan.placeholders };
  return {
    values: merged as FillModeCreateValues<E, T>,
    pendingFields: plan.pendingFields,
  };
}

// ─── Is the mode on? (docs/37 §4.1) ──────────────────────

/**
 * The stored switch — `AppConfig` rows `data_fill_mode_enabled` /
 * `data_fill_mode_until` (`DATA_FILL_MODE_CONFIG_KEYS`), parsed by the api: no
 * row = disabled; `until` = `YYYY-MM-DD` or `null` (no end date).
 */
export interface DataFillModeConfig {
  enabled: boolean;
  until: string | null;
}

/**
 * `true` while the data-fill mode is in force on `todayIso` (`YYYY-MM-DD`, the
 * business day in Europe/Warsaw — `businessTodayIso()`): enabled AND (no end
 * date OR `todayIso <= until`, the end day INCLUSIVE). The auto-off is lazy —
 * nothing is written when the date passes. Fails closed: a malformed `until`
 * or `todayIso` reads as inactive (the strict validation is the safe side).
 */
export function isDataFillModeActive(config: DataFillModeConfig, todayIso: string): boolean {
  if (!config.enabled) return false;
  if (config.until === null) return true;
  const until = dayNumberFromIso(config.until);
  const today = dayNumberFromIso(todayIso);
  return until !== null && today !== null && today <= until;
}

/**
 * The status every creator reads (`GET /data-fill-mode` →
 * `DataFillModeStatusDto`): `active` per {@link isDataFillModeActive}; `until`
 * the inclusive end day while active, `null` when inactive or open-ended.
 */
export function dataFillModeStatus(
  config: DataFillModeConfig,
  todayIso: string,
): { active: boolean; until: string | null } {
  const active = isDataFillModeActive(config, todayIso);
  return { active, until: active ? config.until : null };
}
