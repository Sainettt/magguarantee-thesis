// «Do uzupełnienia» — fields the import left without real data (docs/36 §2,
// §3.1, decision 15).
//
// The import of the real myfloat carriers lists a field's key in the record's
// `pendingFields String[]` (Carrier / Vehicle / Trailer / Driver) when it has
// no data for it. A pending key means one of two things (decision 15,
// 2026-11-18):
//   - a NOT NULL column holding a neutral placeholder (`''`, `0`, `false`,
//     `STD`, `OTHER`, `brak+<login>@myfloat.invalid`) — the value itself
//     means nothing: a `Boolean` or an enum has no «empty» value
//     (`certificateL = false` is an ordinary answer), so the marker lives ONLY
//     in `pendingFields` (docs/36 §3.1 p. 9);
//   - a column the DB allows NULL but the create form requires
//     (`Driver.licenseExpiry`, the four `Vehicle.rate*`), left `NULL`.
// Either way a partial save may leave the field empty while its key is
// pending (decision 9); records created through the API keep the full create
// validation.
//
// Since 2026-11-19 (docs/37 §4.5) a record created in the data-fill mode may
// also carry keys WITHOUT a field of their own («a file under a checkbox is
// missing», «fewer than 2 of GB / IT / FR») — a second catalogue next to the
// field one; such a key is dropped by the record's state, not by a value.
//
// This file is the shared contract of that marker:
//   - `PENDABLE_FIELDS` — which FIELD keys may be pending, per entity (keys
//     only; the UI labels go through next-intl);
//   - `PENDING_STATE_KEYS` — the non-field keys (docs/37 §4.5);
//     `PENDING_KEYS` / `isPendingKey` — both catalogues, for display / counting;
//   - `clearedPendingKeys` — which FIELD keys stay pending after a save (§3.1
//     p. 11); it never drops a non-field key;
//   - `stalePendingKeys` — which non-field keys stay pending in the record's
//     state after a save (docs/37 §4.6); it never drops a field key;
//   - `AUTO_ADDED_PENDING_STATE_KEYS` / `syncPendingStateKeys` — the file
//     marks the api also ADDS when a state change opens their condition
//     (docs/37 decisions 9, 13: registry mount, deleting the last approved
//     file); `countries` is never added;
//   - `blocksDeparture` — a record with any mark cannot be taken into a NEW
//     wyjazd (docs/37 decision 7: the record, not its carrier);
//   - `VEHICLE_RATE_PENDABLE_FIELDS` / `withoutRatePendingKeys` — the pricing
//     keys a viewer without the rates may not see (decision 15);
//   - the placeholder e-mail (`brak+<login>@myfloat.invalid`, §3.1 p. 10, 13).
//
// Pure TypeScript — no Zod, Nest, Next or Prisma.

import { dayNumberFromIso } from './civil-date';
import {
  effectiveDocument,
  type DocumentCategoryOf,
  type DocumentFileLike,
} from './document-expiry';
import { isGpsEffective, type GpsDeviceLike } from './gps-effective';

// ─── Catalogue ───────────────────────────────────────────

/** The four record kinds that carry `pendingFields`. */
export const PENDING_ENTITIES = ['carrier', 'vehicle', 'trailer', 'driver'] as const;
export type PendingEntity = (typeof PENDING_ENTITIES)[number];

/**
 * Keys that the import may mark as pending, per entity (docs/36 §3.1 p. 10,
 * decision 15). Two kinds of key:
 *  - a NOT NULL column without data — the import writes a placeholder
 *    (`''` / `0` / `false` / `STD` / `OTHER` / a placeholder e-mail);
 *  - a nullable column that the create form requires — the import leaves it
 *    `NULL` (`vehicle.rateDe` / `rateUe` / `rateExport` / `rateImport`,
 *    `driver.licenseExpiry`; decision 15).
 * Any other nullable column (GB / IT / FR, …) is never pending — it is not
 * required anywhere. `carrier.email` is the carrier's `User.email` (unique —
 * hence a per-login placeholder), stored in `Carrier.pendingFields`.
 */
export const PENDABLE_FIELDS = {
  carrier: [
    'email',
    'ordersEmail',
    'nip',
    'contactPerson',
    'phone',
    'accountEur',
    'companyAddress',
    'insuranceValue',
  ],
  vehicle: ['certificateL', 'type', 'rateDe', 'rateUe', 'rateExport', 'rateImport'],
  trailer: ['trailerTypeId', 'sideClearance'],
  driver: ['phone', 'idDocumentNumber', 'nationality', 'languages', 'licenseExpiry'],
} as const satisfies Record<PendingEntity, readonly string[]>;

/** A pendable key of entity `E`. */
export type PendableField<E extends PendingEntity> = (typeof PENDABLE_FIELDS)[E][number];
export type CarrierPendableField = PendableField<'carrier'>;
export type VehiclePendableField = PendableField<'vehicle'>;
export type TrailerPendableField = PendableField<'trailer'>;
export type DriverPendableField = PendableField<'driver'>;

/** `true` when `key` is in the catalogue of `entity` (a DB value may hold anything). */
export function isPendableField<E extends PendingEntity>(
  entity: E,
  key: string,
): key is PendableField<E> {
  return (PENDABLE_FIELDS[entity] as readonly string[]).includes(key);
}

// ─── Non-field keys (docs/37 §4.5) ───────────────────────

/**
 * Pending keys WITHOUT a field of their own (docs/37 §4.5, decision 3) — the
 * second catalogue; {@link PENDABLE_FIELDS} stays the catalogue of FIELD keys
 * (what the edit forms seed empty, tolerate and clear by a value). A create in
 * the data-fill mode writes them (`pendingKeysOnCreate`), so does the carrier
 * import; since 2026-11-20 the api also adds the FILE marks of
 * {@link AUTO_ADDED_PENDING_STATE_KEYS} when a state change opens their
 * condition ({@link syncPendingStateKeys}). Each one stays while a condition
 * on the record's STATE holds and is dropped by {@link stalePendingKeys} when
 * it no longer does — never by a saved value ({@link clearedPendingKeys} keeps
 * them):
 *  - vehicle `gpsAgreementScan` — a GPS device is mounted (`isGpsEffective`)
 *    and no approved, live umowa GPS (attachment `gps`) exists;
 *  - vehicle `countries` — fewer than 2 of GB / IT / FR are `true`;
 *  - trailer `certXlFile` — `certXl` is on and no approved, live XL
 *    certificate (`cert_xl`) exists;
 *  - driver `adrCertificateFile` — `adr` is on and no approved, live
 *    świadectwo ADR (`adr`) exists.
 * The carrier has none: its missing company files (OCP, CEIDG / KRS, kabotaż
 * DE) already show and block as `missingDocuments` / `registry_unset`.
 */
export const PENDING_STATE_KEYS = {
  carrier: [],
  vehicle: ['gpsAgreementScan', 'countries'],
  trailer: ['certXlFile'],
  driver: ['adrCertificateFile'],
} as const satisfies Record<PendingEntity, readonly string[]>;

/** A non-field pending key of entity `E` (`never` for the carrier). */
export type PendingStateKey<E extends PendingEntity> = (typeof PENDING_STATE_KEYS)[E][number];

/** `true` when `key` is a non-field pending key of `entity`. */
export function isPendingStateKey<E extends PendingEntity>(
  entity: E,
  key: string,
): key is PendingStateKey<E> {
  return (PENDING_STATE_KEYS[entity] as readonly string[]).includes(key);
}

/**
 * The file marks of {@link PENDING_STATE_KEYS} → the attachment category
 * (`DOCUMENT_CATEGORIES`) whose approved, live file drops the mark: umowa GPS
 * `gps`, certyfikat XL `cert_xl`, świadectwo ADR `adr`. `countries` has no file.
 */
export const PENDING_FILE_KEY_CATEGORIES = {
  vehicle: { gpsAgreementScan: 'gps' },
  trailer: { certXlFile: 'cert_xl' },
  driver: { adrCertificateFile: 'adr' },
} as const satisfies {
  readonly vehicle: Readonly<Partial<Record<PendingStateKey<'vehicle'>, DocumentCategoryOf<'vehicle'>>>>;
  readonly trailer: Readonly<Record<PendingStateKey<'trailer'>, DocumentCategoryOf<'trailer'>>>;
  readonly driver: Readonly<Record<PendingStateKey<'driver'>, DocumentCategoryOf<'driver'>>>;
};

/**
 * The non-field marks the api ADDS on its own when a state change opens their
 * condition (docs/37 §5.2 decisions 9, 13) — {@link syncPendingStateKeys}:
 *  - vehicle `gpsAgreementScan` — a device mounted from the registry
 *    «Urządzenia GPS» without an approved umowa GPS, or the last approved
 *    umowa deleted while the device stays;
 *  - trailer `certXlFile` / driver `adrCertificateFile` — the last approved
 *    certificate deleted while the checkbox stays.
 * `countries` is NEVER added: no path can leave fewer than 2 of GB / IT / FR
 * without the mark (a PATCH with < 2 of 3 is refused while it is absent).
 */
export const AUTO_ADDED_PENDING_STATE_KEYS = {
  carrier: [],
  vehicle: ['gpsAgreementScan'],
  trailer: ['certXlFile'],
  driver: ['adrCertificateFile'],
} as const satisfies { readonly [E in PendingEntity]: readonly PendingStateKey<E>[] };

/**
 * Every key that may be pending, per entity — {@link PENDABLE_FIELDS} then
 * {@link PENDING_STATE_KEYS}. For display and counting («Do uzupełnienia»
 * badges, «Braki danych»); a form field is only a {@link PENDABLE_FIELDS} key.
 */
export const PENDING_KEYS = {
  carrier: [...PENDABLE_FIELDS.carrier, ...PENDING_STATE_KEYS.carrier],
  vehicle: [...PENDABLE_FIELDS.vehicle, ...PENDING_STATE_KEYS.vehicle],
  trailer: [...PENDABLE_FIELDS.trailer, ...PENDING_STATE_KEYS.trailer],
  driver: [...PENDABLE_FIELDS.driver, ...PENDING_STATE_KEYS.driver],
} as const satisfies Record<PendingEntity, readonly string[]>;

/** Any pending key of entity `E` — a field key or a non-field one. */
export type PendingKey<E extends PendingEntity> = PendableField<E> | PendingStateKey<E>;

/** `true` when `key` is in either catalogue of `entity` (a DB value may hold anything). */
export function isPendingKey<E extends PendingEntity>(
  entity: E,
  key: string,
): key is PendingKey<E> {
  return (PENDING_KEYS[entity] as readonly string[]).includes(key);
}

// ─── Pricing keys ────────────────────────────────────────

/**
 * The vehicle keys that are pricing — the four EUR/km rates (decision 15).
 * A rate is commercial data (docs/14 §6.4.2): a viewer without
 * `vehicles.rates.read` (the dyspozytor) gets `null` for the rate values, so he
 * must not learn from `pendingFields` either that a rate is missing; the api
 * drops these keys from the marks it sends him (`withoutRatePendingKeys`).
 */
export const VEHICLE_RATE_PENDABLE_FIELDS = [
  'rateDe',
  'rateUe',
  'rateExport',
  'rateImport',
] as const satisfies readonly VehiclePendableField[];

const RATE_KEYS: ReadonlySet<string> = new Set<string>(VEHICLE_RATE_PENDABLE_FIELDS);

/** `true` for a vehicle pricing key (`rateDe` / `rateUe` / `rateExport` / `rateImport`). */
export function isRatePendingKey(key: string): boolean {
  return RATE_KEYS.has(key);
}

/**
 * A vehicle's `pendingFields` without the pricing keys
 * ({@link VEHICLE_RATE_PENDABLE_FIELDS}), order kept — what a viewer without
 * the rates may see. Always a new array; the input is not mutated.
 */
export function withoutRatePendingKeys(keys: readonly string[]): string[] {
  return keys.filter((key) => !RATE_KEYS.has(key));
}

// ─── Placeholder e-mail ──────────────────────────────────

/**
 * Domain of the placeholder e-mails — `.invalid` is reserved by RFC 2606 /
 * RFC 6761 and never resolves, so nothing can ever be delivered there.
 */
export const PLACEHOLDER_EMAIL_DOMAIN = 'myfloat.invalid';

const PLACEHOLDER_EMAIL_SUFFIX = `@${PLACEHOLDER_EMAIL_DOMAIN}`;

/**
 * The placeholder of `User.email` / `Carrier.ordersEmail` for a carrier login:
 * `brak+<login>@myfloat.invalid`, login lower-cased. `User.email` is unique,
 * so the placeholder must contain the login (docs/36 §7).
 *
 * The login charset is `[a-zA-Z0-9._-]`. A login ending with `.` or holding
 * `..` gives an address that `z.string().email()` refuses (such logins do not
 * occur in the import list; nothing is rewritten here).
 */
export function placeholderEmailFor(login: string): string {
  return `brak+${login.toLowerCase()}${PLACEHOLDER_EMAIL_SUFFIX}`;
}

/**
 * `true` for any address at `@myfloat.invalid` (case-insensitive, surrounding
 * whitespace ignored). Mailers that write to `Carrier.ordersEmail` skip such
 * addresses (docs/36 §3.1 p. 13); the carrier create / update schemas refuse
 * them; a placeholder never clears the `email` / `ordersEmail` mark.
 */
export function isPlaceholderEmail(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false;
  return value.trim().toLowerCase().endsWith(PLACEHOLDER_EMAIL_SUFFIX);
}

// ─── Clearing the mark ───────────────────────────────────

/**
 * How a saved value is recognised as real data (docs/36 §3.1 p. 11). `null`
 * and `undefined` never clear — whatever the rule:
 *  - `text`          — a string that is non-empty after trim;
 *  - `email`         — `text` that is not a placeholder e-mail;
 *  - `present`       — any value (not `undefined` / `null`): booleans, enums,
 *                      FKs and numbers whose valid values look exactly like the
 *                      placeholder (`certificateL = false`, `sideClearance = 0`,
 *                      `type = 'STD'`, `nationality = 'OTHER'`);
 *  - `positiveNumber` — a finite number > 0 (`insuranceValue`, placeholder 0);
 *  - `nonNegativeNumber` — a finite number ≥ 0 (the four vehicle rates, left
 *                      `NULL` by the import; `0` is a valid rate — decision 15);
 *  - `isoDate`       — a real calendar date `YYYY-MM-DD` (`licenseExpiry`,
 *                      left `NULL` by the import — decision 15);
 *  - `nonEmptyArray` — an array with ≥ 1 element (`languages`, placeholder []).
 */
type ClearRule =
  | 'text'
  | 'email'
  | 'present'
  | 'positiveNumber'
  | 'nonNegativeNumber'
  | 'isoDate'
  | 'nonEmptyArray';

const CLEAR_RULE: { readonly [E in PendingEntity]: Readonly<Record<PendableField<E>, ClearRule>> } =
  {
    carrier: {
      email: 'email',
      ordersEmail: 'email',
      nip: 'text',
      contactPerson: 'text',
      phone: 'text',
      accountEur: 'text',
      companyAddress: 'text',
      insuranceValue: 'positiveNumber',
    },
    vehicle: {
      certificateL: 'present',
      type: 'present',
      rateDe: 'nonNegativeNumber',
      rateUe: 'nonNegativeNumber',
      rateExport: 'nonNegativeNumber',
      rateImport: 'nonNegativeNumber',
    },
    trailer: { trailerTypeId: 'present', sideClearance: 'present' },
    driver: {
      phone: 'text',
      idDocumentNumber: 'text',
      nationality: 'present',
      languages: 'nonEmptyArray',
      licenseExpiry: 'isoDate',
    },
  };

function satisfiesRule(rule: ClearRule, value: unknown): boolean {
  switch (rule) {
    case 'text':
      return typeof value === 'string' && value.trim() !== '';
    case 'email':
      return typeof value === 'string' && value.trim() !== '' && !isPlaceholderEmail(value);
    case 'present':
      return value !== undefined && value !== null;
    case 'positiveNumber':
      return typeof value === 'number' && Number.isFinite(value) && value > 0;
    case 'nonNegativeNumber':
      return typeof value === 'number' && Number.isFinite(value) && value >= 0;
    case 'isoDate':
      return typeof value === 'string' && dayNumberFromIso(value) !== null;
    case 'nonEmptyArray':
      return Array.isArray(value) && value.length > 0;
  }
}

/**
 * `true` when `value` is real data for the FIELD key `key` of `entity` — the
 * rule that drops the mark on a save (see `ClearRule`) and, in the data-fill
 * mode, the rule that leaves a create without the mark (`pendingKeysOnCreate`).
 * `false` for a key outside {@link PENDABLE_FIELDS} (a non-field key has no
 * value) and for `null` / `undefined`.
 */
export function isRealPendingValue(
  entity: PendingEntity,
  key: string,
  value: unknown,
): boolean {
  const rules: Readonly<Record<string, ClearRule>> = CLEAR_RULE[entity];
  const rule = isPendableField(entity, key) ? rules[key] : undefined;
  return rule !== undefined && satisfiesRule(rule, value);
}

/**
 * The NEW `pendingFields` of a record after a save — the keys that STAY
 * pending. A catalogued FIELD key leaves the list when the PARSED request DTO
 * (after Zod, any update path incl. multipart) holds a real value for it, per
 * the entity's rule ({@link isRealPendingValue}). Every other key is kept as it
 * is — a non-field key ({@link PENDING_STATE_KEYS}: only
 * {@link stalePendingKeys} drops it) and anything outside both catalogues
 * (tolerant of whatever the DB holds). Order is preserved and duplicates are
 * dropped. Pure; the caller decides whether to write.
 */
export function clearedPendingKeys(
  entity: PendingEntity,
  current: readonly string[],
  dto: Readonly<Record<string, unknown>>,
): string[] {
  const kept: string[] = [];
  for (const key of current) {
    if (kept.includes(key)) continue;
    if (isRealPendingValue(entity, key, dto[key])) continue;
    kept.push(key);
  }
  return kept;
}

// ─── Clearing a non-field mark (docs/37 §4.6) ────────────

/**
 * One attachment as the state rules read it — rows of ANY category of the
 * entity may be passed (only the mark's category is looked at), the same shape
 * as `AgreementScanLike`. Only an approved, live (not soft-deleted) file
 * counts (`effectiveDocument`); expired or not does not matter. A `pending`
 * upload (a carrier's, waiting in «Weryfikacja dokumentów») does NOT drop the
 * mark; its approval does.
 */
export interface PendingStateAttachment<E extends PendingEntity> extends DocumentFileLike {
  category: DocumentCategoryOf<E>;
}

/** The carrier has no non-field key — its state is empty (`{}`). */
export type CarrierPendingState = Readonly<Record<never, never>>;

/**
 * The vehicle as {@link stalePendingKeys} reads it — the row AFTER the save,
 * as the api loads it for the response (`gpsDevice` relation, the three
 * columns, the attachments; extra properties are fine).
 */
export interface VehiclePendingState {
  /** `Vehicle.gpsDevice` — the registry device; mounted = status `uzywany`. `null` = none. */
  gpsDevice: GpsDeviceLike | null;
  gb: boolean | null;
  it: boolean | null;
  fr: boolean | null;
  attachments: ReadonlyArray<PendingStateAttachment<'vehicle'>>;
}

/** The trailer as {@link stalePendingKeys} reads it (after the save). */
export interface TrailerPendingState {
  /** `Trailer.certXl` — `Boolean?`, NULL counts as off. */
  certXl: boolean | null;
  attachments: ReadonlyArray<PendingStateAttachment<'trailer'>>;
}

/** The driver as {@link stalePendingKeys} reads it (after the save). */
export interface DriverPendingState {
  adr: boolean;
  attachments: ReadonlyArray<PendingStateAttachment<'driver'>>;
}

/** The state input of {@link stalePendingKeys}, per entity. */
export interface PendingStateOf {
  carrier: CarrierPendingState;
  vehicle: VehiclePendingState;
  trailer: TrailerPendingState;
  driver: DriverPendingState;
}

/** The vehicle create rule «min. 2 z 3 dostępów: gb / it / fr» (`CreateVehicleSchema`). */
const MIN_GB_IT_FR_ACCESS = 2;

function hasApprovedFile<E extends PendingEntity>(
  attachments: ReadonlyArray<PendingStateAttachment<E>>,
  category: DocumentCategoryOf<E>,
): boolean {
  return effectiveDocument(attachments.filter((a) => a.category === category)) !== null;
}

/** Per non-field key: `true` while its condition HOLDS (the mark stays). */
const STATE_RULE: {
  readonly [E in PendingEntity]: Readonly<
    Record<PendingStateKey<E>, (state: PendingStateOf[E]) => boolean>
  >;
} = {
  carrier: {},
  vehicle: {
    gpsAgreementScan: (s) =>
      isGpsEffective(s) &&
      !hasApprovedFile(s.attachments, PENDING_FILE_KEY_CATEGORIES.vehicle.gpsAgreementScan),
    countries: (s) =>
      [s.gb, s.it, s.fr].filter((v) => v === true).length < MIN_GB_IT_FR_ACCESS,
  },
  trailer: {
    certXlFile: (s) =>
      s.certXl === true &&
      !hasApprovedFile(s.attachments, PENDING_FILE_KEY_CATEGORIES.trailer.certXlFile),
  },
  driver: {
    adrCertificateFile: (s) =>
      s.adr === true &&
      !hasApprovedFile(s.attachments, PENDING_FILE_KEY_CATEGORIES.driver.adrCertificateFile),
  },
};

/**
 * The non-field keys of `entity` whose condition holds in `state`, in
 * {@link PENDING_STATE_KEYS} order — what a create in the data-fill mode marks
 * (`pendingKeysOnCreate` builds the state from the request).
 */
export function heldPendingStateKeys<E extends PendingEntity>(
  entity: E,
  state: PendingStateOf[E],
): PendingStateKey<E>[] {
  const rules = STATE_RULE[entity];
  const keys: readonly PendingStateKey<E>[] = PENDING_STATE_KEYS[entity];
  return keys.filter((key) => rules[key](state));
}

/**
 * The NEW `pendingFields` of a record whose state may have changed — the keys
 * that STAY pending (the same contract as {@link clearedPendingKeys}, so the two
 * chain: `stalePendingKeys(e, clearedPendingKeys(e, current, dto), state)`).
 * Only REMOVES: a non-field key ({@link PENDING_STATE_KEYS}) leaves the list
 * once its condition no longer holds in `state` — the device is off / the
 * checkbox is off / an approved, live file of the category exists /
 * 2 of GB / IT / FR are on (docs/37 §4.6). A key whose condition holds but is
 * NOT in `current` is not added here — the paths that may add one call
 * {@link syncPendingStateKeys} instead. Field keys and unknown keys are kept as
 * they are. Order is preserved, duplicates are dropped. Pure; the caller
 * decides whether to write.
 *
 * `state` is the record AFTER the save, on every path that can change it:
 * PATCH (JSON and multipart), attachment upload, approval in «Weryfikacja
 * dokumentów», taking the GPS device off.
 */
export function stalePendingKeys<E extends PendingEntity>(
  entity: E,
  current: readonly string[],
  state: PendingStateOf[E],
): string[] {
  const held: readonly string[] = heldPendingStateKeys(entity, state);
  const kept: string[] = [];
  for (const key of current) {
    if (kept.includes(key)) continue;
    if (isPendingStateKey(entity, key) && !held.includes(key)) continue;
    kept.push(key);
  }
  return kept;
}

/**
 * {@link stalePendingKeys} plus the ADDING half (docs/37 §5.2 decisions 9,
 * 13): every key of {@link AUTO_ADDED_PENDING_STATE_KEYS} whose condition holds
 * in `state` and is missing from `current` is appended (in
 * {@link PENDING_STATE_KEYS} order), then the stale non-field keys are dropped.
 * `countries` is never added (only dropped). Pure; the caller decides whether
 * to write.
 *
 * Only the paths that can OPEN a file mark's condition call it: mounting a
 * device from the registry «Urządzenia GPS» (`gpsAgreementScan`) and deleting
 * an attachment (`DELETE /{vehicles|trailers|drivers}/:id/attachments/…` — the
 * last approved umowa GPS / certyfikat XL / świadectwo ADR while the device /
 * checkbox stays). Every other path keeps the drop-only {@link stalePendingKeys}.
 */
export function syncPendingStateKeys<E extends PendingEntity>(
  entity: E,
  current: readonly string[],
  state: PendingStateOf[E],
): string[] {
  const auto: readonly string[] = AUTO_ADDED_PENDING_STATE_KEYS[entity];
  const added = heldPendingStateKeys(entity, state).filter(
    (key) => auto.includes(key) && !current.includes(key),
  );
  return stalePendingKeys(entity, [...current, ...added], state);
}

// ─── Departure gate (docs/37 decision 7) ─────────────────

/**
 * `true` when a vehicle / trailer / driver cannot be taken into a NEW wyjazd:
 * it holds ANY «Do uzupełnienia» mark — a field key, a rate key or a non-field
 * key (docs/37 §5.2 decision 7). Only that record is blocked — the carrier's
 * other records still go (the carrier as a whole is blocked only by its own
 * marks and missing company documents, `CARRIER_NOT_READY`). Pass the FULL
 * `pendingFields` — before any per-viewer stripping (rate keys, the
 * carrier's `[]`). A planned trip whose record got a mark later is not
 * stopped by it (decision 11); its wniosek is (docs/36 decision 10).
 */
export function blocksDeparture(pendingFields: readonly string[]): boolean {
  return pendingFields.length > 0;
}
