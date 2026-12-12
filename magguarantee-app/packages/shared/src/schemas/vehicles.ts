// Wave 3 — Vehicles DTO contracts.
//
// Source of truth for `/api/v1/vehicles/*` per docs/13-api-design.md#vehicles
// and docs/04-data-model.md (Vehicle invariants: composite (carrierId, plateNumber)
// uniqueness; plannerId → role=planista; dispatchTeamId → Team (Phase 11 — the
// legacy single `dispatcherId → role=dyspozytor` FK was replaced by a Team).
//
// ── Attachments (porozumienie / umowa GPS) ───────────────
// Vehicle documents (porozumienie/agreement scan, umowa GPS) are scanned files
// stored in MinIO and tracked via `VehicleAttachment` rows. The Vehicle
// create/edit modal is therefore a `multipart/form-data` endpoint — files
// arrive as separate parts, not in the JSON body. As a result the conditional
// "attachment required" rule (gps-when-device) CANNOT be expressed in the body
// Zod schema below (Zod only sees the scalar fields). It is enforced at the
// service layer instead — see `VehiclesService` and the rules documented under
// docs/13-api-design.md#vehicles. The schemas here validate ONLY the non-file
// form fields.
//
// Vehicle documents have NO expiry date since 2026-11-12
// (`DOCUMENT_EXPIRY_RULE.vehicle` — both `none`): the `gpsExpiresAt` /
// `agreementExpiresAt` parts are gone from the contract. (The api still drops
// them silently before these strict schemas — browser tabs opened before the
// release keep sending them.)
//
// Kabotaż was removed from the vehicle 2026-10-29 (docs/30 §3 row 6): no
// `cabotageDe` / `cabotageFr` flags, no `cabotage_de_insurance` category —
// kabotaż DE is a carrier flag + company document now (`carriers.ts`).

import { z } from 'zod';

import { DAILY_KM_MAX, isDailyKmTenths } from '../domain/daily-km';
import { DOCUMENT_CATEGORIES } from '../domain/document-expiry';
import {
  BooleanQueryParamSchema,
  AdrClassSchema,
  FlagQueryParamSchema,
  IsoDateSchema,
  IsoDateTimeSchema,
  UuidSchema,
  emptyStringToUndefined,
} from './common';
import { documentFileFields } from './documents';
import {
  GpsDeviceRefSchema,
  VehicleGpsDeviceNumberCreateSchema,
  VehicleGpsDeviceNumberUpdateSchema,
} from './gps-devices';
import { PlannerTeamSchema, VehicleDispatchTeamSchema } from './teams';

// ─── Field primitives ────────────────────────────────────

const PlateSchema = z.string().min(2).max(16);

/**
 * EURO emission norm. Restricted to a SINGLE value `VI` — EURO III/IV were
 * dropped 2026-05 and V was dropped 2026-07 (DB `enum EuroNorm` now `{ VI }`).
 * myfloat only admits EURO VI trucks to the km-guarantee program. Create
 * defaults to `VI`.
 */
export const EuroNormSchema = z.enum(['VI']);
export type EuroNorm = z.infer<typeof EuroNormSchema>;

/**
 * Countries where a vehicle may haul waste (`Vehicle.wasteCountries`, array).
 * Mirror of the Prisma `enum WasteCountry` (the shared package cannot import
 * the database package — keep this list in lockstep with schema.prisma).
 * `LUX`/`GB` avoid ambiguous 2-letter reuse; the rest are ISO-ish shortcodes.
 */
export const WasteCountrySchema = z.enum([
  'DE',
  'NL',
  'AT',
  'BE',
  'LUX',
  'FR',
  'GB',
  'IT',
  'CZ',
  'PL',
]);
export type WasteCountry = z.infer<typeof WasteCountrySchema>;

const VehicleTypeSchema = z.enum(['MEGA', 'STD', 'COIL']);

/**
 * Delegation-driven vehicle lifecycle status — the READ-TIME classification of
 * a LIVE vehicle (there is no stored status column). Zod mirror of the pure
 * `VehicleLifecycleStatus` union in `@magguarantee/shared`'s
 * `domain/vehicle-status.ts` (keep the two in lockstep):
 *
 *   - `wylaczona`    — `Vehicle.active=false` (manual deactivation, clock off).
 *   - `aktywna`      — active AND a non-terminal delegation
 *                      (zgloszony/gotowy/w_trasie) exists.
 *   - `bez_wyjazdu`  — active, no active delegation and no zjechał yet: the
 *                      first wyjazd has not been completed, no idle clock.
 *   - `stojaca`      — active, no active delegation, idle 0–14 calendar days.
 *   - `nieaktywna`   — …idle 15–28 calendar days.
 *   - `do_usuniecia` — …idle ≥29 calendar days (overdue for removal review).
 *
 * Days are CALENDAR days (Europe/Warsaw) from the anchor
 * `max(actualReturnAt over zjechał)` — never from `Vehicle.createdAt`
 * (2026-11-12: the clock starts at the first return). The return anchor is a
 * Warsaw wall-clock LABELLED UTC (docs/19 #16) and is reduced by its raw date
 * part (`startOfWallClockDayUtc`, UWAGI #26, 2026-10-27). Reused by both the
 * full `VehicleDto` and the slim fleet list items (per-row badge).
 */
export const VehicleLifecycleStatusSchema = z.enum([
  'wylaczona',
  'aktywna',
  'bez_wyjazdu',
  'stojaca',
  'nieaktywna',
  'do_usuniecia',
]);

const vehicleAttributeFields = {
  /**
   * The vehicle's first planista, set directly in the create form (docs/29
   * R7). Service-side: an ACTIVE `planista`; the api opens the `create` row of
   * the planista journal in the same insert.
   *
   * Revised 2026-11-13 (stage A «Machine without a planista and a team»):
   * OPTIONAL and NULLABLE — `null` (or absent) = «na razie brak», who will
   * plan the vehicle is not known yet; no journal row is written then. Such a
   * vehicle gets its FIRST planista later, once, in the edit form
   * (`PATCH /vehicles/:id` with `plannerId` while the vehicle has none —
   * journal row `assign`); every later change goes through a transfer
   * request. While the vehicle has no planista or no team, no wyjazd can be
   * reported for it (`VEHICLE_AWAITING_ASSIGNMENT_CODE`).
   *
   * Form note: `''` is NOT a value here (invalid uuid) — the web form reads it
   * as «no answer yet» (`plannerChoiceRequired`, docs/14 §7.9.22 A). In the
   * multipart body an EMPTY part is decoded to `null` by the api.
   */
  plannerId: UuidSchema.nullable().optional(),
  /**
   * Phase 11 — the dispatch TEAM this vehicle is assigned to (replaces the
   * legacy single `dispatcherId`).
   *
   * T2 (2026-11-13) — the team FOLLOWS the planista (`domain/vehicle-team.ts`):
   * when `plannerId`'s team is active the api stores THAT team and ignores
   * this value (the form sends the planista's team, shown locked — docs/14
   * §7.9.20 A, Z2); only without a planista or for a planista without an
   * active team is it the manual choice, which must reference an ACTIVE
   * `Team` (422 otherwise).
   *
   * Revised 2026-11-13 (stage A): the manual choice is OPTIONAL and NULLABLE
   * — `null` (or absent) = «Bez zespołu (na razie)». `''` is not a value
   * (same form note as `plannerId`).
   */
  dispatchTeamId: UuidSchema.nullable().optional(),
  notes: emptyStringToUndefined(z.string().max(2_000).optional()),
  /**
   * REQUIRED — Vehicle.certificateL is NOT NULL.
   * Converted from enum L1/L2/L3 to Boolean in
   * 20260515130307_vehicle_certificate_l_to_boolean.
   */
  certificateL: z.boolean(),
  /** Vehicle.euro is NOT NULL; the sole admitted value is `VI` (defaults to VI). */
  euro: EuroNormSchema.optional().default('VI'),
  fuelCard: z.boolean().optional().default(false),
  /**
   * Fuel-card detail fields. Populated only when `fuelCard=true`
   * (cross-field-enforced by `vehicleFuelCardRefine` + the service). Nullable/
   * optional so an omitted / empty part parses; the service normalises them to
   * null when `fuelCard=false`.
   *  - number — EXACTLY 16 digits
   *  - expiry — ISO date (`YYYY-MM-DD`, `@db.Date`)
   *  - pin    — 4–6 digits
   */
  fuelCardNumber: emptyStringToUndefined(
    z.string().regex(/^\d{16}$/, 'fuelCardNumber musi mieć dokładnie 16 cyfr').optional(),
  ),
  fuelCardExpiry: emptyStringToUndefined(IsoDateSchema.optional()),
  fuelCardPin: emptyStringToUndefined(
    z.string().regex(/^\d{4,6}$/, 'fuelCardPin musi mieć 4–6 cyfr').optional(),
  ),
  /** REQUIRED — Vehicle.type is NOT NULL since phase3_blocks. */
  type: VehicleTypeSchema,
  gb: z.boolean().optional(),
  it: z.boolean().optional(),
  fr: z.boolean().optional(),
  /** Porozumienie flag. The porozumienie scan (when present) is tracked as a
   *  `VehicleAttachment` (category=agreement) — SOFT, never save-blocking. */
  agreement: z.boolean().optional(),
  // EUR/km rates are required at vehicle creation — admin must enter all four
  // before the carrier can submit a claim against this truck. Zero is a valid
  // value ("free haulage" / promotional rate) and remains accepted; the
  // missing-rate guard kicks in only when the field is left blank.
  rateDe: z.number().nonnegative(),
  rateUe: z.number().nonnegative(),
  rateExport: z.number().nonnegative(),
  rateImport: z.number().nonnegative(),
  /** «+ opłaty drogowe» — ONE flag for all four rates (road tolls charged on
   *  top of the rate). Informational only. Omitted ⇒ false (DB default). */
  ratesPlusTolls: z.boolean().optional(),
  wasteAllowed: z.boolean().optional(),
  /** Typed enum array (was free-text). `wasteAllowed=true ⇒ ≥1` (refine). */
  wasteCountries: z.array(WasteCountrySchema).max(64).optional(),
  /**
   * ADR cargo permit flag. `adr=true ⇒ adrClasses ≥1` (refine + service). The
   * ADR certificate scan (świadectwo ADR) lives on the Driver as a
   * `DriverAttachment` (2026-05-29); the vehicle keeps only this checkbox.
   */
  adr: z.boolean().optional(),
  /** ADR top-level classes ("1".."9"). Meaningful only when `adr=true`. */
  adrClasses: z.array(AdrClassSchema).max(9).optional(),
  /**
   * The number of the GPS device (docs/31 §3 п. 19, stage 10) — OPTIONAL.
   * Trim-only normalisation, ≤ 32, never the `'UNKNOWN'` placeholder
   * (`GpsDeviceNumberSchema`); blank = no device. The api links it to the
   * registry «Urządzenia GPS»: a known `wolny` device is mounted, an unknown
   * number creates a device `uzywany`; a device mounted elsewhere or in
   * `serwis` is 409 (`GPS_DEVICE_MOUNTED_ELSEWHERE` / `GPS_DEVICE_IN_SERVICE`).
   * A device on the vehicle requires an approved, live `gps` VehicleAttachment
   * (umowa GPS scan) — service-side. The stage-10 alias of the old vehicle
   * column is gone since stage 12: `.strict()` answers it with 400
   * `unrecognized_keys`.
   */
  gpsDeviceNumber: VehicleGpsDeviceNumberCreateSchema,
  sideNumber: emptyStringToUndefined(z.string().max(16).optional()),
};

// ─── Cross-field refinements (shared by create + update) ──

/**
 * `fuelCard=true ⇒ fuelCardNumber + fuelCardExpiry + fuelCardPin` all present.
 * Applied to both create and update object schemas; the service additionally
 * asserts the post-patch effective state (Zod can't see a partial PATCH).
 */
export const vehicleFuelCardRefine = (
  d: {
    fuelCard?: boolean;
    fuelCardNumber?: string | null;
    fuelCardExpiry?: string | null;
    fuelCardPin?: string | null;
  },
  ctx: z.RefinementCtx,
): void => {
  if (d.fuelCard !== true) return;
  const missing = (v: string | null | undefined): boolean =>
    v === undefined || v === null || v === '';
  if (missing(d.fuelCardNumber)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'fuelCardNumber wymagany gdy fuelCard=true',
      path: ['fuelCardNumber'],
    });
  }
  if (missing(d.fuelCardExpiry)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'fuelCardExpiry wymagany gdy fuelCard=true',
      path: ['fuelCardExpiry'],
    });
  }
  if (missing(d.fuelCardPin)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'fuelCardPin wymagany gdy fuelCard=true',
      path: ['fuelCardPin'],
    });
  }
};

/** Shared message for the HARD `fuelCard ⇒ agreement` rule — kept in lockstep
 *  with the service's `CROSS_FIELD_MESSAGES.fuelCardAgreement`. */
const FUEL_CARD_AGREEMENT_MESSAGE =
  'Karta paliwowa wymaga zaznaczenia porozumienia';

/**
 * HARD cross-field rule: `fuelCard=true ⇒ agreement=true`. A vehicle carrying a
 * fuel card MUST also have the porozumienie FLAG set — no exceptions,
 * save-blocking (422). Issued on `path: ['fuelCard']` (the field the operator
 * toggled to trigger it). `agreement` is `Boolean?` — NULL is treated as false.
 *
 * This is the CREATE variant: an absent/null `agreement` is treated as false
 * (create fills the whole object), so `fuelCard=true` with `agreement` omitted
 * correctly fails. On UPDATE the object is partial and this convention does NOT
 * hold — the update superRefine uses a both-present guard (as the GB / IT / FR
 * rule did until 2026-11-19) so a partial PATCH `{fuelCard:true}` on a vehicle whose stored
 * `agreement=true` parses cleanly; the authoritative post-patch check lives in
 * the service (`_crossFieldViolations` over `_effectiveState`), which covers the
 * stored-agreement edge exactly.
 *
 * This is the HARD gate on the FLAG only. It is UNRELATED to the derived, SOFT
 * `fuelCardBlocked` badge (missing porozumienie SCAN) — that stays untouched; a
 * missing scan never blocks a save.
 */
export const vehicleFuelCardAgreementRefine = (
  d: { fuelCard?: boolean; agreement?: boolean | null },
  ctx: z.RefinementCtx,
): void => {
  if (d.fuelCard === true && d.agreement !== true) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: FUEL_CARD_AGREEMENT_MESSAGE,
      path: ['fuelCard'],
    });
  }
};

/** `wasteAllowed=true ⇒ wasteCountries ≥1`; `adr=true ⇒ adrClasses ≥1`. */
export const vehicleWasteAdrRefine = (
  d: {
    wasteAllowed?: boolean;
    wasteCountries?: string[];
    adr?: boolean;
    adrClasses?: string[];
  },
  ctx: z.RefinementCtx,
): void => {
  if (d.wasteAllowed === true && (d.wasteCountries?.length ?? 0) < 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'wasteCountries wymaga min. 1 kraju gdy wasteAllowed=true',
      path: ['wasteCountries'],
    });
  }
  if (d.adr === true && (d.adrClasses?.length ?? 0) < 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'adrClasses wymaga min. 1 klasy gdy adr=true',
      path: ['adrClasses'],
    });
  }
};

/** Counts the explicitly-`true` UK/IT/FR access flags. */
const countUkItFr = (
  gb?: boolean | null,
  it?: boolean | null,
  fr?: boolean | null,
): number => [gb, it, fr].filter((v) => v === true).length;

// ─── Create ──────────────────────────────────────────────

/** Underlying ZodObject — exported so web/zodResolver can compose it. */
export const CreateVehicleObjectSchema = z
  .object({
    carrierId: UuidSchema,
    plateNumber: PlateSchema,
    active: z.boolean().optional(),
    ...vehicleAttributeFields,
  })
  .strict();

/**
 * The cross-field rules of a COMPLETE vehicle body (create semantics: an
 * absent flag counts as `false`). Shared by {@link CreateVehicleSchema} and the
 * web edit form's {@link VehicleEditFormSchema}, so both validate identically.
 */
function refineCompleteVehicle(
  d: Parameters<typeof vehicleFuelCardRefine>[0] &
    Parameters<typeof vehicleFuelCardAgreementRefine>[0] &
    Parameters<typeof vehicleWasteAdrRefine>[0] & {
      gb?: boolean;
      it?: boolean;
      fr?: boolean;
    },
  ctx: z.RefinementCtx,
): void {
  vehicleFuelCardRefine(d, ctx);
  vehicleFuelCardAgreementRefine(d, ctx);
  vehicleWasteAdrRefine(d, ctx);
  // min 2 of {gb, it, fr} — enforced at create (undefined counts as false).
  if (countUkItFr(d.gb, d.it, d.fr) < 2) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Wymagane min. 2 z 3 dostępów: gb / it / fr',
      path: ['gb'],
    });
  }
}

export const CreateVehicleSchema = CreateVehicleObjectSchema.superRefine(
  refineCompleteVehicle,
);
export type CreateVehicleDto = z.infer<typeof CreateVehicleSchema>;

/**
 * WEB-ONLY resolver of the vehicle EDIT form (docs/29 R1, docs/14 §17.2.2,
 * §7.9.22 A). The edit form holds the full vehicle (it is diffed into the
 * PATCH body by the caller), so it validates with the create rules.
 *
 * `plannerId` (revised 2026-11-13): optional / nullable, like on create. The
 * form registers it ONLY for a vehicle WITHOUT a planista (A6 — the first
 * assignment; `null` = still «Bez planisty») and sends it only when a planista
 * is chosen. A vehicle WITH a planista (A5) does not register it: its planista
 * changes only through a transfer request, and a PATCH carrying the key is
 * refused (422 `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER`). Which of the two
 * the vehicle is — the schema cannot know; the api decides on the stored row.
 * `dispatchTeamId` — optional / nullable (`null` = «Bez zespołu»).
 *
 * `.strip()` instead of `.strict()`: a stray form key is DROPPED from the
 * output rather than failing the form with a root-level issue no field can
 * display. Not an api request schema — the api validates `PATCH` with
 * {@link UpdateVehicleSchema}.
 */
export const VehicleEditFormSchema = CreateVehicleObjectSchema.strip().superRefine(
  refineCompleteVehicle,
);
export type VehicleEditFormValues = z.infer<typeof VehicleEditFormSchema>;

// ─── Update ──────────────────────────────────────────────

/**
 * 422 — `PATCH /vehicles/:id` carried `plannerId` for a vehicle that ALREADY
 * has a planista. Nobody changes a vehicle's planista directly — not an
 * opiekun, not an admin, not a lider (docs/29 R1): it moves only through an
 * approved transfer request (`POST /vehicles/:id/planner-transfers`). The
 * field is refused, never silently dropped, so a stale client learns why its
 * edit did nothing. `plannerId: null` on such a vehicle is refused the same
 * way — the planista is taken off only by `POST /vehicles/:id/planner/unassign`
 * (stage B, 2026-11-13: admin or his lider, with a reason).
 *
 * Revised 2026-11-13: a vehicle WITHOUT a planista (never had one, or his was
 * removed) takes one through the same PATCH (journal row `assign`); only then
 * is the key accepted.
 * Raised by the api service (it needs the stored row), not by the schema.
 */
export const VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER =
  'VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER' as const;

/** Human fallback for {@link VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER} — the web localises by code. */
export const VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER_MESSAGE =
  'Planistę pojazdu zmienia się tylko wnioskiem o przekazanie.';

/**
 * 409 — the first-planista PATCH lost a race: between reading the vehicle and
 * the conditional write (`WHERE "plannerId" IS NULL`) someone else gave it a
 * planista. Nothing of the PATCH is written; the client re-reads the vehicle
 * (it now shows the planista, locked — docs/14 §17.2.2).
 */
export const VEHICLE_PLANNER_ALREADY_ASSIGNED = 'VEHICLE_PLANNER_ALREADY_ASSIGNED' as const;

/** Human fallback for {@link VEHICLE_PLANNER_ALREADY_ASSIGNED} — the web localises by code. */
export const VEHICLE_PLANNER_ALREADY_ASSIGNED_MESSAGE =
  'Pojazd otrzymał w międzyczasie planistę — odśwież dane pojazdu.';

/**
 * Underlying ZodObject — exported so web/zodResolver can compose it.
 *
 * `plannerId` (revised 2026-11-13, stage A) — optional, nullable. The api
 * accepts a uuid ONLY as the FIRST planista of a vehicle that has none
 * (`Vehicle.plannerId IS NULL`; an active `planista`, else 422 like on
 * create; a lost race → 409 {@link VEHICLE_PLANNER_ALREADY_ASSIGNED}); `null`
 * on such a vehicle is a no-op. On a vehicle WITH a planista any value — a
 * uuid, the same one, `null` — is 422
 * {@link VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER} (docs/29 R1).
 */
export const UpdateVehicleObjectSchema = z
  .object({
    plateNumber: PlateSchema.optional(),
    active: z.boolean().optional(),
    /** The first planista of a vehicle without one — see the schema doc. */
    plannerId: UuidSchema.nullable().optional(),
    /** Phase 11 — reassign the dispatch Team. Omit = leave unchanged.
     *  T2 (2026-11-13): IGNORED when the vehicle's planista has an active team
     *  — the api keeps (and re-aligns on every save) the planista's team; a
     *  manual reassignment only without a planista or for a planista without
     *  one (422 for a missing or inactive team, as before).
     *  Revised 2026-11-13 (stage A): `null` clears the team in that manual
     *  mode («Bez zespołu»); with a planista's active team it is ignored too. */
    dispatchTeamId: UuidSchema.nullable().optional(),
    notes: emptyStringToUndefined(z.string().max(2_000).nullable().optional()),
    // The following fields are NOT NULL since phase3_blocks. PATCH accepts an
    // update (omit means "do not touch") but cannot null them.
    certificateL: z.boolean().optional(),
    euro: EuroNormSchema.optional(),
    type: VehicleTypeSchema.optional(),
    rateDe: z.number().nonnegative().optional(),
    rateUe: z.number().nonnegative().optional(),
    rateExport: z.number().nonnegative().optional(),
    rateImport: z.number().nonnegative().optional(),
    ratesPlusTolls: z.boolean().optional(),
    fuelCard: z.boolean().optional(),
    /** Fuel-card detail — nullable (clearable) on update; service also clears
     *  all three when fuelCard=false. */
    fuelCardNumber: emptyStringToUndefined(
      z
        .string()
        .regex(/^\d{16}$/, 'fuelCardNumber musi mieć dokładnie 16 cyfr')
        .nullable()
        .optional(),
    ),
    fuelCardExpiry: emptyStringToUndefined(IsoDateSchema.nullable().optional()),
    fuelCardPin: emptyStringToUndefined(
      z
        .string()
        .regex(/^\d{4,6}$/, 'fuelCardPin musi mieć 4–6 cyfr')
        .nullable()
        .optional(),
    ),
    gb: z.boolean().nullable().optional(),
    it: z.boolean().nullable().optional(),
    fr: z.boolean().nullable().optional(),
    agreement: z.boolean().nullable().optional(),
    wasteAllowed: z.boolean().optional(),
    wasteCountries: z.array(WasteCountrySchema).max(64).optional(),
    /** ADR cargo permit flag. `adr=true ⇒ adrClasses ≥1` (refine + service). */
    adr: z.boolean().optional(),
    adrClasses: z.array(AdrClassSchema).max(9).optional(),
    /**
     * The GPS device number (docs/31 stage 10): absent = unchanged; blank /
     * `null` = take the device off (it returns to `wolny`) — in multipart an
     * EMPTY `gpsDeviceNumber` part means "clear"; a number = link that device
     * (a known `wolny` one is mounted, an unknown number creates one `uzywany`,
     * the previous device returns to `wolny`; the same number = no-op). A
     * device mounted elsewhere / in `serwis` → 409. A vehicle that ends up
     * with a device needs an approved, live `gps` attachment (service-side).
     * The stage-10 alias of the old vehicle column is gone since stage 12
     * (400 `unrecognized_keys`).
     */
    gpsDeviceNumber: VehicleGpsDeviceNumberUpdateSchema,
    sideNumber: emptyStringToUndefined(
      z.string().max(16).nullable().optional(),
    ),
    /**
     * Attachment ids to soft-delete as part of this update (multipart field
     * `removeAttachmentIds`). New files arrive as separate file parts; this
     * list names existing attachments to remove. Web sends it as a JSON-
     * encoded string part — the controller coerces it before validation.
     * A non-empty list needs `carrier_documents.delete` (admin and the
     * carrier's opiekun — customer decision 2026-11-12, reverting 2026-11-04)
     * — otherwise 403 `ATTACHMENT_REMOVE_FORBIDDEN`, nothing written.
     */
    removeAttachmentIds: z.array(UuidSchema).max(64).optional(),
  })
  .strict();

/**
 * `PATCH /vehicles/:id` body as the api validates it.
 *
 * `plannerId` (revised 2026-11-13): a uuid or `null` passes the schema; a
 * malformed value is a plain 400. Whether the vehicle may take it — first
 * planista vs. 422 `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER` (docs/29 R1) —
 * is decided by the api on the stored row (until 2026-11-13 the schema
 * itself refused the key with that code).
 *
 * «Min. 2 z 3: GB / IT / FR» is NOT checked here since 2026-11-19 (docs/37
 * §4.7): the api checks it on the post-patch state (422), and skips it while
 * the vehicle carries the `countries` mark — a vehicle created in the
 * data-fill mode with fewer than 2 must stay saveable. A body could not know
 * the mark, so the rule left the schema. (The create schema and the web's
 * `VehicleEditFormSchema` keep it.)
 */
export const UpdateVehicleSchema = UpdateVehicleObjectSchema.superRefine(
  (d, ctx) => {
    vehicleFuelCardRefine(d, ctx);
    vehicleWasteAdrRefine(d, ctx);
    // HARD `fuelCard=true ⇒ agreement=true` — on PATCH only checkable when BOTH
    // fields are present in the payload (a both-present guard;
    // the edit form always sends both). `agreement` is nullable, so
    // "present but not true" is `false` OR explicit `null` (clearing the flag).
    // A partial PATCH that touches only `fuelCard` defers to the service's
    // authoritative post-patch effective state, which sees the stored
    // `agreement`. NOTE: this canNOT reuse `vehicleFuelCardAgreementRefine` —
    // that CREATE variant treats absent `agreement` as false and would
    // false-reject a valid `{fuelCard:true}` PATCH on an already-agreement=true
    // vehicle.
    if (
      d.fuelCard === true &&
      (d.agreement === false || d.agreement === null)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: FUEL_CARD_AGREEMENT_MESSAGE,
        path: ['fuelCard'],
      });
    }
    // min 2 of {gb, it, fr} — the api's post-patch check only (see above).
  },
);
export type UpdateVehicleDto = z.infer<typeof UpdateVehicleSchema>;

// ─── Filters ─────────────────────────────────────────────

export const VehicleFiltersSchema = z
  .object({
    carrierId: UuidSchema.optional(),
    plannerId: UuidSchema.optional(),
    /** Phase 11 — filter by dispatch Team (replaces `dispatcherId`). */
    dispatchTeamId: UuidSchema.optional(),
    active: BooleanQueryParamSchema.optional(),
    /**
     * Vehicle-status rework — narrow to ONE lifecycle bucket (the KPI-tile
     * drill-down: «Aktywne» / «Stojące» / «Długo stojące» / «Do usunięcia» /
     * «Wyłączone» link into the list pre-filtered).
     *
     * NOT a stored column: `wylaczona` maps straight onto `active=false`, but
     * the four idle-clock states are DERIVED at read time from the delegation
     * state + the idle anchor (see {@link VehicleLifecycleStatusSchema}), so the
     * service classifies the scoped set in memory before paging. Combining it
     * with a contradictory `active` (e.g. `active=true` + `wylaczona`) is a
     * legal query that simply matches nothing.
     */
    lifecycleStatus: VehicleLifecycleStatusSchema.optional(),
    /**
     * Kontrola drill-down (docs/31 §4.2; docs/14 §20.1, §20.3): the comparison
     * cells A1 / A2 / A3 link to the vehicle list with one of these. `1` / `0`
     * (or `true` / `false`):
     *   - `inRoute`   — the vehicle has a `w_trasie` outing (A1 «Obsadzenie»);
     *   - `gps`       — «z GPS»: a mounted registry device, with or without an
     *                   approved umowa GPS since 2026-11-20 (A2, shared
     *                   `isGpsEffective`; docs/37 decision 8);
     *   - `agreement` — «na porozumieniu»: flag + approved porozumienie scan
     *                   (A3, shared `isAgreementEffective`).
     * Same predicates as the Kontrola counters (`kontrolaVehicleFlags`), and
     * any of them narrows the list to the Kontrola denominator «włączone»
     * (active vehicle of a live, aktywny carrier) — so a cell `n / total` and
     * its `=1` / `=0` lists always hold `n` / `total − n` rows. Derived, like
     * `lifecycleStatus`: classified in memory over the scoped set, then paged.
     */
    inRoute: FlagQueryParamSchema.optional(),
    gps: FlagQueryParamSchema.optional(),
    agreement: FlagQueryParamSchema.optional(),
    /** Case-insensitive substring of the plate OR the side number (docs/32). */
    q: z.string().min(1).max(64).optional(),
    cursor: UuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type VehicleFilters = z.infer<typeof VehicleFiltersSchema>;

// ─── Daily km (Phase 7 REWORK #3 — weryfikator km-board) ──
//
// REWORK 2026-06-12 #3 (docs/20-phase-7-eksport-weryfikator.md §0′): the
// former per-vehicle route-status board («w trasie» / «zjechał») is absorbed
// by a DAILY km list. The `weryfikator` role records, per (vehicle, day),
// either `drove` (w trasie, km >= 0 — `0` = no load given, myfloat's fault,
// the guarantee pays) or `idle` («nie jeździ», the carrier's fault, km null)
// (docs/31 §2, 2026-11-04). No row for a day = «not checked» (`nieznany`).
// This is the source of truth for claim mileage (`Σ VehicleDailyKm.km` over
// the period).
//
// Storage is a single row per (vehicleId, date) — `@@unique([vehicleId, date])`
// — written via UPSERT, so re-stamping a day overwrites the previous mark
// (NOT append-only, unlike the removed route-status log).
//
// The `@magguarantee/shared` package is intentionally dependency-free (zod
// only) and cannot import the database package, so the DB enums
// `VehicleDayState { drove, idle }` and `VehicleStatusSource { manual, gps,
// gps_import }` are mirrored here as Zod enums — same convention as
// `DelegationStatusSchema`. Keep these lists in lockstep with
// packages/database/prisma/schema.prisma.
//
// km is FRACTIONAL since docs/34 (decisions 3, 10, 2026-11-09): one decimal
// (`632.7`, DECIMAL(7,1)), max 999 999.9 — `domain/daily-km.ts`.

/**
 * Per-day vehicle state a weryfikator/admin may set (mirror of the Prisma
 * `VehicleDayState` enum). `drove` ⇒ the truck was w trasie (`km >= 0`
 * required; `0` = myfloat gave no load — docs/31, 2026-11-04); `idle` ⇒
 * «nie jeździ», the carrier's fault (`km` must be null). The «not checked»
 * state is the ABSENCE of a row, not an enum value, so it is deliberately
 * absent here.
 */
export const VehicleDayStateSchema = z.enum(['drove', 'idle']);
export type VehicleDayState = z.infer<typeof VehicleDayStateSchema>;

/**
 * Origin of a daily-km row (mirror of the Prisma `VehicleStatusSource` enum):
 *  - `manual` — stamped by a weryfikator/admin (`notedBy` = who);
 *  - `gps_import` — written by the «Importuj z Frame» file import on the km
 *    board (docs/34 decision 11; `notedBy` = who imported);
 *  - `gps` — reserved for the future Frame API feed (no associated user).
 * The PUT endpoint always records `manual`; `source` appears only on the read
 * DTOs (history row, board cell — the web's «Źródło: …», docs/34 decision 23).
 */
export const VehicleStatusSourceSchema = z.enum(['manual', 'gps', 'gps_import']);
export type VehicleStatusSourceValue = z.infer<typeof VehicleStatusSourceSchema>;

/**
 * Derived per-vehicle motion status for the km-board / km-report header — the
 * two stored states plus `nieznany` («not checked in the period»). Computed at
 * read time from the LATEST-by-date row in the period (`drove` ⇒ `w_ruchu`,
 * `idle` ⇒ `nie_jezdzi`, no row ⇒ `nieznany`) and NOT persisted. Use
 * `deriveVehicleMotionStatus(...)` to compute it consistently.
 */
export const VehicleMotionStatusSchema = z.enum([
  'w_ruchu',
  'nie_jezdzi',
  'nieznany',
]);
export type VehicleMotionStatus = z.infer<typeof VehicleMotionStatusSchema>;

/**
 * Derives a vehicle's read-time motion status from the LATEST-by-date daily-km
 * state in the period. `null` (no row in the period) ⇒ `nieznany`. Shared by
 * the api board/report builders and the web header so both compute it
 * identically (per docs/20 §0′ «Производный статус»).
 */
export function deriveVehicleMotionStatus(
  latestState: VehicleDayState | null,
): VehicleMotionStatus {
  if (latestState === 'drove') return 'w_ruchu';
  if (latestState === 'idle') return 'nie_jezdzi';
  return 'nieznany';
}

/**
 * PUT /vehicles/:id/daily-km — body for a weryfikator/admin to UPSERT one
 * (vehicle, day) mark. Invariants (also re-checked server-side so a bypassed
 * pipe still 422s rather than violating the DB CHECK `vehicle_daily_km_state_km`):
 *  - `state='drove'` ⇒ `km` required and `>= 0` (`0` = w trasie without a
 *    load, myfloat's fault — docs/31 §5.1, 2026-11-04; before it was `> 0`).
 *  - `state='idle'`  ⇒ `km` must be absent/null (the vehicle stood).
 *  - `km` is fractional (docs/34 decisions 3, 10): `0 … 999 999.9`
 *    (`DAILY_KM_MAX` — DECIMAL(7,1); above it Postgres overflows → 500) with
 *    at most ONE decimal place (`km_one_decimal`; `isDailyKmTenths`, float
 *    tolerant — not `multipleOf(0.1)`, which refuses a computed `0.1 + 0.2`).
 * `.strict()` rejects stray fields. The server records `source='manual'`,
 * `notedById=caller`; when `state='drove'` with `km > 0` it bumps
 * `Vehicle.lastDroveAt = max(lastDroveAt, date)` in the same transaction — a
 * `drove 0` day is not «ostatnio jeździło». The planista's explanation of the
 * day (`PUT …/daily-km/:date/explanation`) is never touched by this upsert.
 */
export const SetVehicleDailyKmSchema = z
  .object({
    date: IsoDateSchema,
    state: VehicleDayStateSchema,
    km: z
      .number()
      .nonnegative()
      .max(DAILY_KM_MAX)
      .refine(isDailyKmTenths, { message: 'km_one_decimal' })
      .optional(),
    notes: emptyStringToUndefined(z.string().max(2_000).optional()),
  })
  .strict()
  .refine((d) => d.state !== 'drove' || d.km !== undefined, {
    message: 'km_required_when_drove',
    path: ['km'],
  })
  .refine((d) => d.state !== 'idle' || d.km === undefined, {
    message: 'km_forbidden_when_idle',
    path: ['km'],
  });
export type SetVehicleDailyKmDto = z.infer<typeof SetVehicleDailyKmSchema>;

/**
 * Query for `GET /vehicles/:id/daily-km` — the per-vehicle history modal. Both
 * bounds are date-only (`YYYY-MM-DD`) and optional; when omitted the api
 * returns the full history. `from <= to` when both present.
 */
export const VehicleDailyKmHistoryQuerySchema = z
  .object({
    from: IsoDateSchema.optional(),
    to: IsoDateSchema.optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: 'date_order',
    path: ['to'],
  });
export type VehicleDailyKmHistoryQuery = z.infer<
  typeof VehicleDailyKmHistoryQuerySchema
>;

/**
 * Query for `DELETE /vehicles/:id/daily-km` — clears ONE (vehicle, day) mark so
 * the cell returns to «not checked» (row absence). The day to clear is a
 * required date-only (`YYYY-MM-DD`) query param, matching the GET history
 * query style. `.strict()` rejects stray fields. The delete is idempotent:
 * clearing an already-absent cell still succeeds (204), so no `to`/`from`
 * window applies — exactly one day is targeted.
 */
export const DeleteVehicleDailyKmQuerySchema = z
  .object({
    date: IsoDateSchema,
  })
  .strict();
export type DeleteVehicleDailyKmQuery = z.infer<
  typeof DeleteVehicleDailyKmQuerySchema
>;

// ─── Daily km — planista's explanation (docs/31 §5.3, 2026-11-04) ───

/** Max length of an explanation after trimming (the dialog's `{n} / {max}` counter). */
export const DAILY_KM_EXPLANATION_MAX_LENGTH = 500;

/**
 * `PUT /vehicles/:id/daily-km/:date/explanation` — the planista's (his lider's,
 * an admin's) explanation of a day. `text` is trimmed; an EMPTY string clears
 * the explanation (all three columns back to NULL — «Usuń wyjaśnienie»).
 * `.strict()` rejects stray fields. Separate from the weryfikator's `notes`.
 */
export const SetDailyKmExplanationSchema = z
  .object({
    text: z.string().trim().max(DAILY_KM_EXPLANATION_MAX_LENGTH),
  })
  .strict();
export type SetDailyKmExplanationDto = z.infer<typeof SetDailyKmExplanationSchema>;

/**
 * 422 — `PUT /vehicles/:id/daily-km/:date/explanation` for a (vehicle, day)
 * without a daily-km row: there is nothing to explain until the weryfikator
 * has recorded the day (any state). Carried as `extensions.code`.
 */
export const DAILY_KM_NOT_RECORDED = 'DAILY_KM_NOT_RECORDED' as const;

/** Human fallback for {@link DAILY_KM_NOT_RECORDED} — the web localises by code. */
export const DAILY_KM_NOT_RECORDED_MESSAGE =
  'Ten dzień nie ma jeszcze wpisu przebiegu — nie ma czego wyjaśniać.';

/**
 * 403 — the caller holds `km.explain` but the vehicle is outside his scope:
 * a planista who is neither the vehicle's current planista nor the lider of
 * that planista (docs/31 §5.3). Carried as `extensions.code`.
 */
export const DAILY_KM_EXPLAIN_FORBIDDEN = 'DAILY_KM_EXPLAIN_FORBIDDEN' as const;

/** Human fallback for {@link DAILY_KM_EXPLAIN_FORBIDDEN} — the web localises by code. */
export const DAILY_KM_EXPLAIN_FORBIDDEN_MESSAGE =
  'Wyjaśnienie może dodać planista pojazdu, jego lider lub administrator.';

/**
 * Query for the weekly km-board / km-report. Accepts EITHER an ISO week
 * (`YYYY-Www`, e.g. `2026-W24`) OR a `from` Monday (`YYYY-MM-DD`). When both
 * are absent the api defaults to the current ISO week. `.strict()` rejects
 * stray fields; the week is always resolved to a Monday-anchored 7-day window
 * server-side (see `resolveWeekWindow` in the km-board service).
 */
const IsoWeekSchema = z
  .string()
  .regex(/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/, 'expected ISO week YYYY-Www');
export const KmBoardQuerySchema = z
  .object({
    week: IsoWeekSchema.optional(),
    from: IsoDateSchema.optional(),
  })
  .strict();
export type KmBoardQuery = z.infer<typeof KmBoardQuerySchema>;

// ─── Daily km — response DTOs ────────────────────────────

const DailyKmNotedBySchema = z
  .object({
    id: UuidSchema,
    name: z.string().nullable(),
  })
  .nullable();

/**
 * The planista's explanation of a day (docs/31 §5.3). `by` is null when the
 * author's user row was hard-deleted (FK `ON DELETE SET NULL` — the text
 * outlives him); `at` is when it was last written.
 */
export const DailyKmExplanationDtoSchema = z.object({
  text: z.string(),
  by: z
    .object({
      id: UuidSchema,
      login: z.string(),
      name: z.string().nullable(),
    })
    .nullable(),
  at: IsoDateTimeSchema,
});
export type DailyKmExplanationDto = z.infer<typeof DailyKmExplanationDtoSchema>;

/**
 * One stored daily-km mark — used by `PUT /vehicles/:id/daily-km` (the saved
 * row), `PUT /vehicles/:id/daily-km/:date/explanation` (the explained row) and
 * `GET /vehicles/:id/daily-km` (history, newest-first). `km` is null for
 * `idle` rows and fractional otherwise (one decimal, docs/34). `notedBy` is
 * who recorded the row — the weryfikator / admin (`manual`) or the importer
 * (`gps_import`); null for `gps` rows (no user) and ALWAYS null for a carrier
 * caller (staff identity is internal, docs/34 decision 23).
 *
 * Classification (docs/31 §5.2, 2026-11-04), computed on read:
 *  - `guaranteeDay` — the day is paid by the guarantee (`isGuaranteeDay`:
 *    Mon–Fri of a `kmPerDay > 0` week, Saturday of a `kmPerSaturday > 0`
 *    week, never an EU-ban day or a Sunday);
 *  - `lowKm` — `drove`, `km < AppConfig.km_low_threshold` and `guaranteeDay`;
 *  - `explanation` — the planista's explanation, or null.
 * For a CARRIER caller (`przewoznik`, own vehicle) `lowKm` is always `false`
 * and `explanation` always `null`: the blame classification is internal
 * (docs/31 §3). `guaranteeDay` is sent to everyone.
 */
export const VehicleDailyKmDtoSchema = z.object({
  id: UuidSchema,
  vehicleId: UuidSchema,
  date: IsoDateSchema,
  state: VehicleDayStateSchema,
  km: z.number().nullable(),
  source: VehicleStatusSourceSchema,
  notedBy: DailyKmNotedBySchema,
  notes: z.string().nullable(),
  updatedAt: IsoDateTimeSchema,
  guaranteeDay: z.boolean(),
  lowKm: z.boolean(),
  explanation: DailyKmExplanationDtoSchema.nullable(),
});
export type VehicleDailyKmDto = z.infer<typeof VehicleDailyKmDtoSchema>;

/**
 * One day-cell on the weekly km-board — the mark for a (vehicle, day) or the
 * absence of one (`state=null` ⇒ «not checked»). Keyed to a `date` within the
 * resolved 7-day window.
 *
 * `guaranteeDay` / `lowKm` / `explanation` — the same classification as on
 * {@link VehicleDailyKmDtoSchema} (docs/31 §5.2; carrier: `lowKm` false,
 * `explanation` null). The api ALWAYS sends all three (every cell, empty days
 * included); they are optional in the type only so a client-synthesised cell
 * (an empty calendar day, an optimistic patch before the refetch) need not
 * invent a classification — read an absent value as `false` / `null`.
 *
 * `km` — fractional, one decimal (docs/34 decisions 3, 10).
 *
 * `source` / `notedBy` / `updatedAt` (docs/34 decision 23, 2026-11-09) — where
 * the row came from, who wrote it and when: the web's «Źródło: GPS (import) ·
 * kto · kiedy» in the cell tooltip and editor. All three `null` on a cell
 * without a row. `notedBy` is null for a `gps` row (no user) and ALWAYS null
 * for a carrier caller (staff identity is internal); `source` / `updatedAt`
 * go to everyone. Optional in the type for the same client-synthesised-cell
 * reason as the classification; the api always sends them.
 */
export const VehicleKmCellDtoSchema = z.object({
  date: IsoDateSchema,
  state: VehicleDayStateSchema.nullable(),
  km: z.number().nullable(),
  notes: z.string().nullable(),
  guaranteeDay: z.boolean().optional(),
  lowKm: z.boolean().optional(),
  explanation: DailyKmExplanationDtoSchema.nullable().optional(),
  source: VehicleStatusSourceSchema.nullable().optional(),
  notedBy: DailyKmNotedBySchema.optional(),
  updatedAt: IsoDateTimeSchema.nullable().optional(),
});
export type VehicleKmCellDto = z.infer<typeof VehicleKmCellDtoSchema>;

/**
 * One row of the weekly km-board / km-report — `GET /vehicles/km-board` and
 * `GET /vehicles/km-report`. A vehicle plus its 7 day-cells, the period km
 * sum, and the derived motion status. Identity columns mirror the former
 * route board (carrier + opiekun + planner + sideNumber + plateNumber).
 *
 *  - `carrier` — the carrier itself (`vehicle.carrier`, `{ id, name }` where
 *    `name` is `carrier.user.name`).
 *  - `opiekun` — the carrier's opiekun (`vehicle.carrier.opiekun`, a `User`).
 *  - `cells` — 7 entries, one per day of the resolved Monday-anchored window,
 *    in chronological order.
 *  - `kmSum` — `Σ km` over `drove` cells in the window, rounded to 0.1
 *    (fractional km, docs/34). A past Sunday without a row adds nothing.
 *  - `motionStatus` — derived from the latest-by-date cell (`w_ruchu` /
 *    `nie_jezdzi` / `nieznany`).
 *  - `planner` / `plannerId` — the vehicle's CURRENT planista: display name
 *    and id (docs/31 §5.2 — the board groups by planista on the id; `null`
 *    = no planista, the «Bez planisty» group).
 *  - `hasActiveDelegation` — the vehicle has a non-terminal outing
 *    (`zgloszony` / `gotowy` / `w_trasie`) NOW — the `drove 0` editor hint
 *    (docs/31 §5.1).
 *  - `canExplain` — the caller may write the planista's explanation on this
 *    vehicle's days (`PUT …/daily-km/:date/explanation`): holds `km.explain`
 *    and is an admin, the vehicle's planista or that planista's lider. The
 *    web does not compute leadership (docs/14 §20.13). Always `false` for a
 *    carrier.
 */
export const VehicleKmBoardItemDtoSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
  sideNumber: z.string().nullable(),
  carrier: z
    .object({ id: UuidSchema, name: z.string().nullable() })
    .nullable(),
  opiekun: z
    .object({ id: UuidSchema, name: z.string().nullable() })
    .nullable(),
  planner: z.string().nullable(),
  plannerId: UuidSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  cells: z.array(VehicleKmCellDtoSchema),
  kmSum: z.number().nonnegative(),
  motionStatus: VehicleMotionStatusSchema,
  hasActiveDelegation: z.boolean(),
  canExplain: z.boolean(),
});
export type VehicleKmBoardItemDto = z.infer<typeof VehicleKmBoardItemDtoSchema>;

/**
 * Envelope for the weekly km-board / km-report — the resolved Monday-anchored
 * window plus the per-vehicle rows. `weekStart` / `weekEnd` are date-only.
 * `kmLowThreshold` — `AppConfig.km_low_threshold` the `lowKm` marks were
 * computed with (docs/31 §4.4; shown as text «< 500 km»); `null` for a
 * carrier, who gets no low-km classification.
 */
export const VehicleKmBoardDtoSchema = z.object({
  weekStart: IsoDateSchema,
  weekEnd: IsoDateSchema,
  kmLowThreshold: z.number().int().nullable(),
  items: z.array(VehicleKmBoardItemDtoSchema),
});
export type VehicleKmBoardDto = z.infer<typeof VehicleKmBoardDtoSchema>;

// ─── Attachments ─────────────────────────────────────────

/**
 * Category of a Vehicle attachment, mirroring the DB
 * `enum VehicleAttachmentCategory`:
 *  - `gps`       — umowa GPS scan (required when a GPS device is mounted)
 *  - `agreement` — porozumienie scan (SOFT — never save-blocking; gates the
 *                  derived fuel-card BLOCKED state)
 * Neither has an expiry date (`DOCUMENT_EXPIRY_RULE.vehicle` — both `none`
 * since 2026-11-12; `required` from 2026-10-29).
 *
 * `cabotage_de_insurance` was removed 2026-10-29 — kabotaż DE insurance is a
 * COMPANY document now (`CarrierAttachmentCategory`, docs/30 §3 row 6).
 * `contract` (the legacy scanned "umowa") was removed 2026-07 — the umowa
 * concept no longer exists; porozumienie (category `agreement`) is the only
 * vehicle agreement document. `cabotage_fr` / `cabotage_de` were removed
 * 2026-07. `adr` was removed 2026-05-29 — the ADR cert scan moved to the
 * Driver (świadectwo ADR) as a `DriverAttachment`.
 */
export const VehicleAttachmentCategorySchema = z.enum(
  DOCUMENT_CATEGORIES.vehicle,
);
export type VehicleAttachmentCategory = z.infer<
  typeof VehicleAttachmentCategorySchema
>;

/**
 * `POST /carriers/:id/vehicles/:vehicleId/attachments` body — the `category`
 * text part next to the single `file` part (docs/30 §3 row 10: upload into a
 * vehicle from the carrier «Dokumenty» tab). No `expiresAt`: vehicle documents
 * have no expiry since 2026-11-12 (`DOCUMENT_EXPIRY_RULE.vehicle` — both
 * `none`). The schema is strict; the api drops a legacy `expiresAt` part
 * before it (browser tabs opened before the release still send one).
 */
export const UploadVehicleAttachmentSchema = z
  .object({
    category: VehicleAttachmentCategorySchema,
  })
  .strict();
export type UploadVehicleAttachmentDto = z.infer<
  typeof UploadVehicleAttachmentSchema
>;

/**
 * Public attachment DTO. NOTE: `storageKey` is deliberately omitted — it is
 * an internal MinIO object key and never leaves the API. Clients download
 * bytes via `GET /vehicles/:id/attachments/:attachmentId/download`.
 * Lifecycle fields (`expiresAt`, `status`, …) — see `documentFileFields`.
 */
export const VehicleAttachmentDtoSchema = z.object({
  id: UuidSchema,
  vehicleId: UuidSchema,
  category: VehicleAttachmentCategorySchema,
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  uploadedById: UuidSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  ...documentFileFields,
});
export type VehicleAttachmentDto = z.infer<typeof VehicleAttachmentDtoSchema>;

// ─── Response DTO ────────────────────────────────────────

export const VehicleDtoSchema = z.object({
  id: UuidSchema,
  carrierId: UuidSchema,
  plateNumber: z.string(),
  active: z.boolean(),
  notes: z.string().nullable(),
  certificateL: z.boolean(),
  euro: EuroNormSchema,
  fuelCard: z.boolean(),
  /** Fuel-card detail — populated only when `fuelCard=true`, else null. */
  fuelCardNumber: z.string().nullable(),
  fuelCardExpiry: IsoDateSchema.nullable(),
  fuelCardPin: z.string().nullable(),
  type: VehicleTypeSchema,
  gb: z.boolean().nullable(),
  it: z.boolean().nullable(),
  fr: z.boolean().nullable(),
  agreement: z.boolean().nullable(),
  rateDe: z.number().nullable(),
  rateUe: z.number().nullable(),
  rateExport: z.number().nullable(),
  rateImport: z.number().nullable(),
  /** «+ opłaty drogowe» for all four rates. Commercial data like the rates:
   *  `null` ONLY when the viewer lacks `vehicles.rates.read` (scrubbed
   *  together with the rates); otherwise the stored boolean. */
  ratesPlusTolls: z.boolean().nullable(),
  wasteAllowed: z.boolean(),
  wasteCountries: z.array(WasteCountrySchema),
  /** Default false in DB — always present on the wire. `adr=true ⇒ adrClasses ≥1`. */
  adr: z.boolean(),
  /** ADR top-level classes ("1".."9"). Empty unless `adr=true`. */
  adrClasses: z.array(AdrClassSchema),
  /**
   * The GPS device mounted in the vehicle (registry «Urządzenia GPS», docs/31
   * stage 10); `null` = none. The device number is `gpsDevice.number` — the
   * derived copy of the old vehicle column was dropped in stage 12.
   */
  gpsDevice: GpsDeviceRefSchema.nullable(),
  sideNumber: z.string().nullable(),
  lastDroveAt: IsoDateTimeSchema.nullable(),
  /**
   * DERIVED server-side (never stored) — the delegation-driven lifecycle
   * status computed at read time from `active` + active-delegation existence +
   * the idle anchor. See {@link VehicleLifecycleStatusSchema}.
   */
  lifecycleStatus: VehicleLifecycleStatusSchema,
  /**
   * DERIVED — calendar days (Europe/Warsaw) since the idle anchor
   * (`max(actualReturnAt over zjechał) ?? createdAt`). `null` when no idle clock
   * runs (status `wylaczona` or `aktywna`).
   */
  daysSinceReturn: z.number().int().nullable(),
  /**
   * The CURRENT planista (docs/29 §2 p.5) — changed only by an approved
   * transfer request, set in the edit form while the vehicle has none (stage
   * A, 2026-11-13) and removed by `POST /vehicles/:id/planner/unassign`
   * (stage B, 2026-11-13). Vehicle-level screens read it live (U7); a
   * delegation carries its own snapshot (`DelegationDto.planner`). `null` = no
   * planista yet; staff get it as is. For a CARRIER viewer of a vehicle
   * {@link VehicleDtoSchema awaitingAssignment} both `planner*` and
   * `dispatchTeam*` are `null` — the reason is not disclosed to him.
   */
  plannerId: UuidSchema.nullable(),
  planner: z
    .object({
      id: UuidSchema,
      login: z.string(),
      name: z.string().nullable(),
      /**
       * The planista's team — the RAW membership (`team_members`,
       * kind=planista), `{ id, name, active }`, active or not; `null` = in no
       * team (T3, 2026-11-13). Reported even for a deactivated / soft-deleted
       * planista, whom `/lookups/planisci` does not list — so the vehicle form
       * can tell Z2 from Z4 on such a vehicle (docs/14 §7.9.20 A). Reduce it
       * with `effectivePlannerTeam` (an inactive team = «bez zespołu»).
       */
      team: PlannerTeamSchema.nullable(),
    })
    .nullable(),
  /** Phase 11 — the dispatch Team FK (replaces `dispatcherId`). */
  dispatchTeamId: UuidSchema.nullable(),
  /**
   * Phase 11 — the dispatch Team with its dispatcher roster (replaces the
   * single `dispatcher`). NON-SENSITIVE — no rates. `null` when unassigned.
   */
  dispatchTeam: VehicleDispatchTeamSchema.nullable(),
  carrier: z
    .object({
      id: UuidSchema,
      login: z.string(),
      name: z.string().nullable(),
    })
    .nullable(),
  /**
   * The carrier's opiekun (`Carrier.opiekun`, a `User`), resolved via
   * `vehicle.carrier.opiekun`. Non-sensitive; additive — never narrows
   * authorization. `null` when no carrier/opiekun is resolvable.
   */
  opiekun: z
    .object({ id: UuidSchema, login: z.string(), name: z.string().nullable() })
    .nullable(),
  /** Non-deleted gps / agreement attachments for this vehicle (any status). */
  attachments: z.array(VehicleAttachmentDtoSchema),
  /**
   * DERIVED server-side (never stored). `true` when the fuel card is present
   * but blocked — `fuelCard=true` AND (`agreement!==true` OR no approved, live
   * `agreement` attachment / porozumienie scan).
   */
  fuelCardBlocked: z.boolean(),
  /**
   * DERIVED server-side (never stored). `true` when `agreement=true` but there
   * is no approved, live `agreement` attachment (porozumienie scan missing —
   * SOFT, never save-blocking). A pending scan does not count.
   */
  agreementScanMissing: z.boolean(),
  /**
   * DERIVED server-side (never stored), 2026-11-13 stage A — «czeka na
   * przypisanie»: the vehicle has no planista OR no team
   * (`isVehicleAwaitingAssignment`; an INACTIVE team does not count). No
   * wyjazd can be reported for it (`POST /delegations` → 422
   * `VEHICLE_AWAITING_ASSIGNMENT`). Sent to every viewer; the carrier reads
   * ONLY this flag (which of the two is missing is not disclosed to him —
   * see `plannerId`), staff read `planner` / `dispatchTeam` themselves.
   */
  awaitingAssignment: z.boolean(),
  /**
   * Keys of this vehicle's fields the import left without real data («Do
   * uzupełnienia», docs/36 §2; domain `PENDABLE_FIELDS.vehicle`): a
   * placeholder (`certificateL`, `type`) or a rate left `null` (`rateDe` /
   * `rateUe` / `rateExport` / `rateImport`, decision 15). Empty = complete.
   * Read-only — no create / update schema carries it; the api drops a key when
   * a real value is saved (`clearedPendingKeys`). The rate keys are pricing: a
   * viewer without `vehicles.rates.read` (whose rates are `null`) never gets
   * them (`withoutRatePendingKeys`). `.default([])` keeps a response without
   * the field parseable.
   */
  pendingFields: z.array(z.string()).default([]),
  /**
   * DERIVED server-side (never stored), docs/37 decision 7 (2026-11-20) — the
   * vehicle holds ANY «Do uzupełnienia» mark (shared `blocksDeparture` over
   * the FULL `pendingFields`, rate and non-field keys included): no NEW wyjazd
   * can take it (`POST /delegations` → 422 `DELEGATION_RECORD_UNAVAILABLE`,
   * `kinds` ∋ `vehicle`); the carrier's other vehicles still go. Sent to
   * every viewer: the carrier reads ONLY this flag («Czeka na uzupełnienie
   * danych w myfloat», decision 12) — his `pendingFields` stays `[]` (docs/36
   * decision 11), so he never learns which data is missing.
   */
  departureBlocked: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type VehicleDto = z.infer<typeof VehicleDtoSchema>;
