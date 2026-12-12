// Phase 3 — Delegations DTO contracts.
//
// Source of truth for `/api/v1/delegations/*` per docs/13-api-design.md
// and the `Delegation` model in packages/database/prisma/schema.prisma:433+.
//
// Delegations are vehicle outings: carrier registers (zgloszony), weryfikator
// flips to `w_trasie` and finally `zjechal`. Either party can move it to
// `anulowany` per the documented role rules — carrier may cancel only
// their own `zgloszony` rows, weryfikator may cancel anything.
//
// Required-fields contract (db migration
// `20260518113943_delegation_required_fields_and_date_only`):
//   - `driverId`, `trailerId`, `plannedReturnAt`, `returnCountry`,
//     `returnPostalCode` are NOT NULL in the DB. The legacy
//     `delegation_returned_complete` CHECK has been dropped — completeness at
//     `zjechal` is now enforced by the api layer (status guard on
//     `actualReturnAt`), and all return-planning fields are required at
//     submit time per the 2026-05 product decision.
//   - `plannedReturnAt` is `@db.Date` (date-only) — driver commits to a day,
//     not a timestamp.

import { z } from 'zod';

import {
  EU_VAT_COUNTRY_CODES,
  isValidPostalCode,
} from '../constants';
import { businessDateIso } from '../domain/business-date';
import {
  BooleanQueryParamSchema,
  IsoDateSchema,
  IsoDateTimeSchema,
  UuidSchema,
  emptyStringToUndefined,
} from './common';
import { VehicleDispatchTeamSchema } from './teams';

// ─── Enum mirror (Prisma DelegationStatus) ───────────────

// Phase 7 REWORK (2026-06-20 #4, docs/20 §0″) — `gotowy` re-introduced as the
// eksport-owned step between carrier-`zgloszony` and weryfikator-`w_trasie`.
export const DelegationStatusSchema = z.enum([
  'zgloszony',
  'gotowy',
  'w_trasie',
  'zjechal',
  'anulowany',
]);
export type DelegationStatus = z.infer<typeof DelegationStatusSchema>;

// ─── Enum mirror (Prisma DelegationCancelReason) ─────────

/**
 * Why a wyjazd is `anulowany` (`Delegation.cancelReason`, docs/33 §4.1, §5) —
 * mirror of the Prisma `enum DelegationCancelReason`; keep in lockstep with
 * schema.prisma.
 *   - `manual`     — a person cancelled it (carrier or staff; also the backfill
 *                    value of every row cancelled before docs/33);
 *   - `auto_stale` — the stale-`zgloszony` cron (`isStaleZgloszony`). Only
 *                    these rows can be restored («Przywróć»); the value stays
 *                    on the row as history after a restore (decision 18).
 */
export const DelegationCancelReasonSchema = z.enum(['manual', 'auto_stale']);
export type DelegationCancelReason = z.infer<
  typeof DelegationCancelReasonSchema
>;

// ─── Field primitives ────────────────────────────────────

/**
 * EU country code — VIES dialect (Greece = `EL`, not `GR`). Sourced from
 * `EU_VAT_COUNTRY_CODES` so the enum stays in lockstep with the carrier VAT
 * country list and the per-country postal rules.
 */
const CountrySchema = z.enum(EU_VAT_COUNTRY_CODES);

// Postal length is bounded by the DB CHECK (`<= 16`); per-country format
// validation happens cross-field via `.superRefine` on the object so we can
// look up the matching rule in `EU_POSTAL_CODES`.
const PostalLengthSchema = z.string().min(1).max(16);

// ─── Submit (carrier) ────────────────────────────────────

/**
 * POST /delegations — body shape per docs/13-api-design.md§Delegations.
 *
 * Notes:
 * - `carrierId` is **derived from the JWT** — never accepted in the body.
 * - `vehicleId` / `trailerId` / `driverId` ownership is enforced by
 *   `CarrierOwnershipGuard` + service-level checks.
 * - All return-planning fields are required (driver/trailer/return triple).
 * - `plannedReturnAt` is date-only (`YYYY-MM-DD`) per the `@db.Date` column.
 */
export const SubmitDelegationSchema = z
  .object({
    vehicleId: UuidSchema,
    trailerId: UuidSchema,
    driverId: UuidSchema,

    departureAt: IsoDateTimeSchema,
    /** REQUIRED — Delegation.departureCountry is NOT NULL. */
    departureCountry: CountrySchema,
    /** REQUIRED — Delegation.departurePostalCode is NOT NULL. */
    departurePostalCode: PostalLengthSchema,

    /**
     * Date-only (`YYYY-MM-DD`) — matches the `@db.Date` column. Driver
     * commits to a day, not a timestamp.
     */
    plannedReturnAt: IsoDateSchema,
    returnCountry: CountrySchema,
    returnPostalCode: PostalLengthSchema,

    /** Free-form note (e.g. cargo type, route hints). */
    comment: emptyStringToUndefined(z.string().max(2_000).optional()),
  })
  .strict()
  .superRefine((obj, ctx) => {
    if (!isValidPostalCode(obj.departureCountry, obj.departurePostalCode)) {
      ctx.addIssue({
        path: ['departurePostalCode'],
        code: z.ZodIssueCode.custom,
        message: `Nieprawidłowy format kodu pocztowego dla ${obj.departureCountry}`,
      });
    }
    if (!isValidPostalCode(obj.returnCountry, obj.returnPostalCode)) {
      ctx.addIssue({
        path: ['returnPostalCode'],
        code: z.ZodIssueCode.custom,
        message: `Nieprawidłowy format kodu pocztowego dla ${obj.returnCountry}`,
      });
    }
    // Date-level comparison — the planned return is date-only, so "same day"
    // is allowed even if the departure is at 23:50. `departureAt` is a TRUE UTC
    // instant (the form posts `new Date(datetimeLocal).toISOString()`), so the
    // day is its WARSAW calendar date (docs/19 #16, UWAGI #30) — a raw ISO
    // slice would be the UTC day, one day early for a departure declared at
    // 00:00–00:59 CET / 00:00–01:59 CEST, and would accept a planned return
    // dated the day BEFORE the departure.
    const departureDay = businessDateIso(new Date(obj.departureAt));
    if (obj.plannedReturnAt < departureDay) {
      ctx.addIssue({
        path: ['plannedReturnAt'],
        code: z.ZodIssueCode.custom,
        message: 'plannedReturnAt must be on or after departureAt',
      });
    }
  });
export type SubmitDelegationDto = z.infer<typeof SubmitDelegationSchema>;

// ─── Cancel ──────────────────────────────────────────────

/**
 * POST /delegations/:id/cancel — `reason` is optional but encouraged so
 * the audit log captures *why* the delegation was killed.
 */
export const CancelDelegationSchema = z
  .object({
    reason: emptyStringToUndefined(z.string().max(2_000).optional()),
  })
  .strict();
export type CancelDelegationDto = z.infer<typeof CancelDelegationSchema>;

// ─── Status transitions (Phase 7 REWORK 2026-06-20 #4) ───
//
// The delegation lifecycle is operational again (docs/20 §0″). Three POST
// transition endpoints carry these bodies:
//   - `POST /delegations/:id/ready`      — eksport|admin (`zgloszony↔gotowy`)
//   - `POST /delegations/:id/in-transit` — weryfikator|admin (`gotowy→w_trasie`)
//   - `POST /delegations/:id/returned`   — weryfikator|admin (`w_trasie→zjechal`)
// The state-machine (`delegation-state-machine.ts`) is the authority on edge
// legality; these schemas only validate the request payloads.

/**
 * POST /delegations/:id/ready — eksport (or admin) flips an outing
 * `zgloszony → gotowy` after a SpedTrans zlecenie is in place. The same
 * endpoint supports the rollback `gotowy → zgloszony` (allowed only while the
 * outing has not yet left, i.e. not `w_trasie`) via `rollback: true`.
 *
 * `note` is an optional free-form annotation appended to the outing notes for
 * the audit trail.
 *
 * `spedOrderNumber` ("Nr zlecenia ze spedu") is MANDATORY on the FORWARD flip
 * (`zgloszony → gotowy`): the eksport may only mark an outing `gotowy` once the
 * SpedTrans zlecenie exists, so the number is required and stored on the
 * delegation (`Delegation.spedOrderNumber`). On rollback (`rollback: true`) it
 * is NOT required — the field is ignored and the stored value is cleared
 * server-side, so re-advancing forces a fresh number. The cross-field rule is
 * enforced by the `.superRefine` below (a bare `.optional()` on the shape can't
 * express "required only when `!rollback`").
 */
export const MarkReadySchema = z
  .object({
    /**
     * `false` (default) → `zgloszony → gotowy`.
     * `true`            → rollback `gotowy → zgloszony` (pre-`w_trasie` only).
     */
    rollback: z.boolean().optional().default(false),
    note: emptyStringToUndefined(z.string().max(2_000).optional()),
    /**
     * "Nr zlecenia ze spedu" — the SpedTrans order number. REQUIRED on the
     * forward flip (see `.superRefine`), IGNORED on rollback. Trimmed; 1–64
     * chars. Optional at the shape level so the rollback path (which omits it)
     * still validates; the conditional requirement lives in `.superRefine`.
     */
    spedOrderNumber: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    // Forward flip (`zgloszony → gotowy`) requires the sped order number. On
    // rollback (`gotowy → zgloszony`) it is not required — the value is cleared
    // server-side so re-advancing must supply a fresh number.
    if (!val.rollback && !val.spedOrderNumber) {
      ctx.addIssue({
        path: ['spedOrderNumber'],
        code: z.ZodIssueCode.custom,
        message: 'Nr zlecenia ze spedu jest wymagany przy oznaczaniu jako gotowy.',
      });
    }
  });
export type MarkReadyDto = z.infer<typeof MarkReadySchema>;

/**
 * POST /delegations/:id/in-transit — weryfikator (or admin) marks an outing
 * `gotowy → w_trasie`.
 *
 * `actualDepartureAt` is a **full ISO datetime** (`YYYY-MM-DDTHH:mm:ssZ`) — the
 * exact MOMENT the vehicle actually started driving. The weryfikator captures
 * both the day AND the time on this transition: the linked wniosek's `dateStart`
 * derives from the DAY, and its `timeFrom` from the wall-clock `HH:mm` (the
 * carrier no longer types a time window). The service validates it — not in the
 * future (`<= now`, datetime granularity), not before the reported `departureAt`
 * DAY (`>= startOfBusinessDayUtc(departureAt)` — its Warsaw day, docs/19 #16 —
 * so an earlier same-day start is allowed).
 * `note` is an optional free-form annotation; the service stamps `verifiedBy/At`.
 */
export const MarkInTransitSchema = z
  .object({
    actualDepartureAt: IsoDateTimeSchema,
    note: emptyStringToUndefined(z.string().max(2_000).optional()),
  })
  .strict();
export type MarkInTransitDto = z.infer<typeof MarkInTransitSchema>;

/**
 * POST /delegations/:id/returned — weryfikator (or admin) marks an outing
 * `w_trasie → zjechal`. `actualReturnAt` is a **full ISO datetime**
 * (`YYYY-MM-DDTHH:mm:ssZ`) — the exact MOMENT the vehicle returned. The
 * weryfikator captures both the day AND the time: the linked wniosek's `dateEnd`
 * derives from the DAY and its `timeTo` from the wall-clock `HH:mm`. The service
 * validates it — not in the future (`<= now`) and not before the actual
 * departure (`>= actualDepartureAt`; you cannot return before you left) — then
 * writes it into `Delegation.actualReturnAt`, advances `Vehicle.lastDroveAt`,
 * and auto-recalculates any linked wniosek — all in one transaction.
 */
export const MarkReturnedSchema = z
  .object({
    actualReturnAt: IsoDateTimeSchema,
    note: emptyStringToUndefined(z.string().max(2_000).optional()),
  })
  .strict();
export type MarkReturnedDto = z.infer<typeof MarkReturnedSchema>;

// ─── Eligibility (carrier readiness) ─────────────────────

/**
 * Stable, machine-readable code surfaced in the `extensions.code` field of the
 * 422 problem-details envelope when a carrier fails the readiness check on
 * `POST /delegations`. The frontend pattern-matches on this code to render a
 * generic "skontaktuj się ze swoim opiekunem" banner — the carrier gets NO
 * breakdown of which item is missing (product decision: the detail lives only
 * on the opiekun side, see `OpiekunCarrierStats.attentionReasons`).
 *
 * «Not ready» = an incomplete active fleet (`incompleteFleet`) OR, since
 * docs/36 (decisions 1, 12), the carrier's OWN «braki danych» (`pendingData`):
 * its own `pendingFields` or a missing mandatory company document. Both answer
 * this one code; `GET /delegations/eligibility` answers `canCreate: false` for
 * both. Since docs/37 decision 7 (2026-11-20) a mark on a vehicle / trailer /
 * driver no longer makes the CARRIER not ready — it blocks only that record
 * ({@link DELEGATION_RECORD_UNAVAILABLE_CODE}).
 */
export const CARRIER_NOT_READY_CODE = 'CARRIER_NOT_READY' as const;

/**
 * The record kinds of a wyjazd that {@link DELEGATION_RECORD_UNAVAILABLE_CODE}
 * can name, in this order.
 */
export const DelegationRecordKindSchema = z.enum(['vehicle', 'trailer', 'driver']);
export type DelegationRecordKind = z.infer<typeof DelegationRecordKindSchema>;

/**
 * 422 code (docs/37 §5.2 decisions 7, 12 — 2026-11-20) — `POST /delegations`
 * picked a vehicle, trailer and / or driver that holds a «Do uzupełnienia»
 * mark (ANY key of its full `pendingFields` — field, rate or non-field key;
 * shared `blocksDeparture`). Only that record is unavailable; the carrier is
 * ready (that is `CARRIER_NOT_READY`) and may pick another one.
 *
 * `extensions: { code, kinds }` — `kinds`: EVERY failing record of the
 * request at once, in `vehicle` → `trailer` → `driver` order
 * ({@link DelegationRecordKind}), so the web marks all affected pickers in one
 * round-trip. `detail` = the neutral {@link DELEGATION_RECORD_UNAVAILABLE_MESSAGE}:
 * no field is ever named (docs/36 decision 11 stays — the carrier learns THAT a
 * record waits for data, not WHICH). The carrier sees the same state ahead of
 * time as `departureBlocked` on `/fleet/my` items and on the vehicle / trailer
 * / driver DTOs. Checked after the ownership / active / assignment gates of
 * the three records and before the ≤ 1-active-wyjazd 409. Not raised by «W
 * trasie» or «Przywróć» — a trip already planned goes (decision 11).
 */
export const DELEGATION_RECORD_UNAVAILABLE_CODE = 'DELEGATION_RECORD_UNAVAILABLE' as const;

/** The neutral `detail` of {@link DELEGATION_RECORD_UNAVAILABLE_CODE}; the web localises by code + `kinds`. */
export const DELEGATION_RECORD_UNAVAILABLE_MESSAGE =
  'Wybrany ciągnik / naczepa / kierowca czeka na uzupełnienie danych w myfloat. ' +
  'Wybierz inny lub skontaktuj się z opiekunem.';

/**
 * 422 code (2026-11-13, stage A «Machine without a planista and a team») —
 * `POST /delegations` for a vehicle that has no planista (`plannerId`) OR no
 * team (`dispatchTeamId`): such a vehicle «czeka na przypisanie w myfloat»
 * (`isVehicleAwaitingAssignment`; an INACTIVE team does not block). Checked
 * right after the owned / active vehicle check, before the trailer / driver
 * and the ≤ 1-active-wyjazd 409. NOT `CARRIER_NOT_READY` — the carrier is
 * ready, one vehicle is not: the web shows the message on the «Ciągnik» field
 * (docs/14 §7.9.22 C), not the block screen.
 *
 * The carrier's `detail` is the NEUTRAL {@link VEHICLE_AWAITING_ASSIGNMENT_MESSAGE}
 * — no «planista» / «zespół», which of the two is missing is not disclosed
 * (a deliberate exception to «block reasons are not shown to the carrier»;
 * the api logs the gap). The same code answers the admin's «Przywróć»
 * (`POST /delegations/:id/restore`) for such a vehicle — there the `detail`
 * names the reason (staff).
 */
export const VEHICLE_AWAITING_ASSIGNMENT_CODE = 'VEHICLE_AWAITING_ASSIGNMENT' as const;

/** The carrier-facing `detail` of {@link VEHICLE_AWAITING_ASSIGNMENT_CODE} (user decision 3, 2026-11-13). */
export const VEHICLE_AWAITING_ASSIGNMENT_MESSAGE =
  'Ciągnik czeka na przypisanie w myfloat — wyjazd będzie można zgłosić po przypisaniu. ' +
  'Skontaktuj się z opiekunem.';

/**
 * Stable, machine-readable code surfaced in the `extensions.code` field of the
 * 422 problem-details envelope when a carrier attempts to register a delegation
 * on `POST /delegations` whose `departureAt` is in the past (full-timestamp
 * granularity, with a small grace window — see `DEPARTURE_PAST_GRACE_MS`). The
 * frontend pattern-matches on this code to surface an inline field error on the
 * `departureAt` control. The rule is environment-dependent (bypassable via the
 * `ALLOW_PAST_DEPARTURE` env flag for tests / e2e) and lives in the service
 * only — NOT in the time-independent `SubmitDelegationSchema`.
 */
export const DEPARTURE_IN_PAST_CODE = 'DEPARTURE_IN_PAST' as const;

/**
 * Stable, machine-readable code surfaced in the `extensions.code` field of the
 * 422 problem-details envelope when the weryfikator marks an outing `w_trasie`
 * (`POST /delegations/:id/in-transit`) with an `actualDepartureAt` that is in
 * the FUTURE (`> now`, full DATETIME granularity now that the field carries a
 * time). `actualDepartureAt` is the actual start of the guarantee period, so a
 * future start is nonsensical. Distinct from `DEPARTURE_BEFORE_REPORTED_CODE`
 * (the not-before-`departureAt` check).
 */
export const DEPARTURE_DATE_FUTURE_CODE = 'DEPARTURE_DATE_FUTURE' as const;

/**
 * Stable, machine-readable code surfaced in the `extensions.code` field of the
 * 422 problem-details envelope when the weryfikator marks an outing `w_trasie`
 * (`POST /delegations/:id/in-transit`) with an `actualDepartureAt` EARLIER than
 * the carrier-reported `departureAt` DAY (compared at Warsaw-day granularity —
 * `actualDepartureAt >= startOfBusinessDayUtc(departureAt)`, docs/19 #16 — so an
 * earlier same-day start IS allowed). A hard constraint: the actual start of driving cannot
 * predate the reported departure day. Distinct from `DEPARTURE_DATE_FUTURE_CODE`
 * (the not-in-the-future check).
 */
export const DEPARTURE_BEFORE_REPORTED_CODE =
  'DEPARTURE_BEFORE_REPORTED' as const;

/**
 * Stable, machine-readable code surfaced in the `extensions.code` field of the
 * 422 problem-details envelope when the weryfikator marks an outing `zjechal`
 * (`POST /delegations/:id/returned`) with an `actualReturnAt` that is in the
 * FUTURE (`> now`, full DATETIME granularity). A vehicle cannot have returned at
 * a moment that has not happened yet. Sibling of `DEPARTURE_DATE_FUTURE_CODE` on
 * the return side.
 */
export const RETURN_DATE_FUTURE_CODE = 'RETURN_DATE_FUTURE' as const;

/**
 * Stable, machine-readable code surfaced in the `extensions.code` field of the
 * 422 problem-details envelope when the weryfikator marks an outing `zjechal`
 * (`POST /delegations/:id/returned`) with an `actualReturnAt` EARLIER than the
 * outing's `actualDepartureAt` (full DATETIME granularity — you cannot return
 * before you left). Falls back to the reported `departureAt` when no actual
 * departure was captured (legacy). Sibling of `DEPARTURE_BEFORE_REPORTED_CODE`
 * on the return side.
 */
export const RETURN_BEFORE_DEPARTURE_CODE =
  'RETURN_BEFORE_DEPARTURE' as const;

/**
 * Stable, machine-readable code surfaced in the `extensions.code` field of the
 * 422 problem-details envelope when a carrier attempts to preview/submit a
 * wniosek against a delegation whose vehicle is NOT «na porozumieniu»: since
 * docs/33 (§4.7, decision 9) the shared `isAgreementEffective` — the flag
 * `Vehicle.agreement === true` (`false` / `null` fail) PLUS a live approved
 * porozumienie scan (an expired approved scan counts). Since 2026-11-18 judged
 * AT DEPARTURE: the `w_trasie` snapshot `Delegation.agreementEffectiveAtDeparture`,
 * strictly (like GPS); only a trip without a snapshot (`NULL`) is judged now.
 * The gate lives in the
 * shared claims delegation-resolution seam
 * (`ClaimsService._resolveDelegationContext`), so it covers BOTH the preview
 * and the submit paths with a single check; it is the first of the three
 * docs/33 §4.8 gates (porozumienie → GPS → 48 h). The frontend pattern-matches
 * on this code to render the «Wyjazd bez porozumienia — bez gwarancji» block
 * screen (copy about the TRIP at departure, not the vehicle today) — same
 * single-code envelope shape as `CARRIER_NOT_READY_CODE` /
 * `DEPARTURE_IN_PAST_CODE` (NOT the multi-rule `violations[]` array).
 */
export const VEHICLE_NOT_GUARANTEED = 'VEHICLE_NOT_GUARANTEED' as const;

/**
 * 422 code — the carrier declared a loading date EARLIER than the departure it
 * reported when it registered the outing (REWORK 2026-07-30, when the carrier
 * took the period/times/mileage back into its own hands).
 *
 * The floor is the DECLARED `Delegation.departureAt`, not the weryfikator's
 * `actualDepartureAt`: the carrier may legitimately have left later than
 * planned, and the weryfikator's figure comes from a different external system
 * — but nobody can have left before they said they would. Same single-code
 * envelope shape as `VEHICLE_NOT_GUARANTEED`; the web form additionally sets
 * the date input's `min` so this rarely reaches the api.
 */
export const CLAIM_DATE_BEFORE_DEPARTURE = 'CLAIM_DATE_BEFORE_DEPARTURE' as const;

/**
 * 422 code — wniosek gate (docs/33 §4.6, §4.8; porozumienie §3.5): the wyjazd
 * has no GPS snapshot from the moment it went `w_trasie`
 * (`Delegation.gpsDeviceNumberAtDeparture IS NULL` — no registry device was
 * mounted in the tractor then). Device only, no umowa GPS (decisions 11, 24).
 * Thrown by `ClaimsService._resolveDelegationContext`, so preview and submit
 * share it; checked after `VEHICLE_NOT_GUARANTEED`, before
 * {@link DELEGATION_LATE_NOTICE}. Same single-code `extensions` envelope as
 * `VEHICLE_NOT_GUARANTEED`.
 */
export const DELEGATION_NO_GPS_AT_DEPARTURE =
  'DELEGATION_NO_GPS_AT_DEPARTURE' as const;

/**
 * 422 code — wniosek gate (docs/33 §4.5, §4.8; porozumienie §3.4): the wyjazd
 * was reported less than `delegation_min_notice_hours` (48 h) before its
 * planned departure — the `Delegation.lateNotice` snapshot taken at creation
 * (`isLateNotice`, decision 21). Creating such a wyjazd is allowed (the form
 * only warns); a wniosek for it is not. Same seam and envelope as
 * {@link DELEGATION_NO_GPS_AT_DEPARTURE}, checked right after it.
 */
export const DELEGATION_LATE_NOTICE = 'DELEGATION_LATE_NOTICE' as const;

/**
 * Why a finished wyjazd cannot back a wniosek — the FIRST failing wniosek gate
 * in the docs/33 §4.8 order: porozumienie → GPS → 48 h. The values ARE the 422
 * codes of those gates, so the carrier picker («Bez gwarancji» group, docs/14
 * §22.5) and the 422 block screen share one mapping and the web never
 * re-derives the rules. Carried as `DelegationDto.claimIneligibleReason` on
 * `GET /delegations?claimable=true` (carrier) only.
 */
export const DelegationClaimIneligibleReasonSchema = z.enum([
  VEHICLE_NOT_GUARANTEED,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  DELEGATION_LATE_NOTICE,
]);
export type DelegationClaimIneligibleReason = z.infer<
  typeof DelegationClaimIneligibleReasonSchema
>;

/**
 * 422 code — `POST /delegations/:id/restore` («Przywróć», docs/33 §4.2) refused
 * because the wyjazd is not restorable: it is not `anulowany`, or it was
 * cancelled by a person (`cancelReason !== 'auto_stale'`), or it was already
 * restored once (`restoredAt` set). Only an auto-cancelled, never-restored
 * wyjazd goes back to `zgloszony`. A vehicle that already has another active
 * wyjazd is the usual 409 of the ≤ 1-active rule, not this code.
 */
export const DELEGATION_NOT_RESTORABLE_CODE =
  'DELEGATION_NOT_RESTORABLE' as const;

/**
 * 422 code — `POST /delegations/:id/restore` refused because the vehicle is
 * switched off or deleted (docs/33 decision 20 — the same refusal as creating
 * a wyjazd for it). Separate from {@link DELEGATION_NOT_RESTORABLE_CODE}: here
 * the wyjazd is restorable, the vehicle is the obstacle.
 */
export const DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE =
  'DELEGATION_RESTORE_VEHICLE_INACTIVE' as const;

/**
 * Grace window (milliseconds) for the past-departure rule. A `departureAt` up to
 * this far before "now" is still accepted, so a carrier who picks the current
 * moment and submits a little later (form fill-in time) is not rejected. The
 * guard rejects only when `departureAt < now - DEPARTURE_PAST_GRACE_MS`. BOTH
 * layers read this single constant — the api guard (`_assertDepartureNotInPast`)
 * and the web form (the pre-submit check + the `min` hint) — so the window can
 * never drift between client and server.
 */
export const DEPARTURE_PAST_GRACE_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Response for `GET /delegations/eligibility` (carrier role). `canCreate`
 * mirrors the same readiness computation that hard-blocks `POST /delegations`
 * (`CARRIER_NOT_READY` — carrier-level only: complete active fleet, no own
 * marks, no missing company document). A marked vehicle / trailer / driver
 * does not flip it (docs/37 decision 7) — that record is flagged
 * `departureBlocked` on `/fleet/my` instead. No breakdown is exposed to the
 * carrier by design; the carrier portal uses it only to enable/disable the
 * new-delegation CTA.
 *
 * `minNoticeHours` (docs/33 §4.5, 2026-11-06) — the CURRENT AppConfig
 * `delegation_min_notice_hours` (default 48): the new-wyjazd form warns with
 * this number when the chosen departure is closer than that, and the carrier
 * texts print it as `{hours}` (docs/14 §22.4, U14). The wyjazd itself stores
 * its own snapshot (`DelegationDto.lateNotice`), which a later change of the
 * threshold does not rewrite.
 */
export const DelegationEligibilityResponseSchema = z
  .object({
    canCreate: z.boolean(),
    minNoticeHours: z.number().int().nonnegative(),
  })
  .strict();
export type DelegationEligibilityResponse = z.infer<
  typeof DelegationEligibilityResponseSchema
>;

// ─── Filters ─────────────────────────────────────────────

export const DelegationFiltersSchema = z
  .object({
    status: DelegationStatusSchema.optional(),
    carrierId: UuidSchema.optional(),
    vehicleId: UuidSchema.optional(),
    driverId: UuidSchema.optional(),
    /** ISO datetime — match delegations whose `departureAt` ≥ from. */
    from: IsoDateTimeSchema.optional(),
    /** ISO datetime — match delegations whose `departureAt` ≤ to. */
    to: IsoDateTimeSchema.optional(),
    /**
     * Free-text search. Staff roles: one substring over countries, driver,
     * plate, side number and the carrier's name / login. The carrier
     * (docs/42 stage 2, docs/14 §27.6): split on whitespace, every word must
     * hit the plate, the side number or the driver name (case-insensitive, any
     * order, no diacritic folding); the carrier's list is also ordered by
     * `departureAt desc`.
     */
    q: z.string().min(1).max(64).optional(),
    /**
     * Phase 7 — eksport/weryfikator history toggle. These two roles see the
     * ACTIVE board by default (`status IN {zgloszony, w_trasie}`); flipping
     * `includeHistory=true` widens the result to all statuses (incl. `zjechal`
     * / `anulowany`). Coerced from the query string (`"true"`/`"false"`).
     *
     * Scope note: this flag is ONLY consulted inside the eksport/weryfikator
     * branch of `DelegationsService._scopeListFilters`. For every other role
     * (carrier / planista / dyspozytor / admin / opiekun) it is a no-op — those
     * panels continue to return all statuses unconditionally, so this cannot
     * regress their lists. See the service for the exact mechanism.
     */
    includeHistory: BooleanQueryParamSchema.optional(),
    /**
     * Phase 7 REWORK (2026-06-20 #4) — carrier «claimable wyjazdy» picker. When
     * `true`, narrows the carrier's list to outings that can back a NEW wniosek:
     * status === `zjechal` AND no claim linked yet. A wniosek can only be filed
     * for a RETURNED outing (its period + times + mileage are only final once the
     * weryfikator has captured the actual departure/return datetimes), so
     * `w_trasie` outings are NO LONGER claimable. The carrier `claims/new` form
     * fetches `GET /delegations?claimable=true` to populate the wyjazd selector.
     * Coerced from the query string. A no-op for non-carrier roles (the scope
     * branch only honours it for `przewoznik`).
     *
     * docs/33 (2026-11-06): the list still holds EVERY such outing; each item
     * carries `claimIneligibleReason` — the first failing wniosek gate
     * (porozumienie → GPS → 48 h) or `null` — so the picker shows the blocked
     * ones disabled in the «Bez gwarancji» group (docs/14 §22.5).
     */
    claimable: BooleanQueryParamSchema.optional(),
    /**
     * docs/33 decision 26 (2026-11-06) — narrows to wyjazdy with this
     * `Delegation.cancelReason` (`manual` | `auto_stale`). A plain column
     * match that ANDs with every other filter and with the caller's scope, so
     * it is harmless for any role. The value stays on a row after «Przywróć»
     * (decision 18): `?cancelReason=auto_stale` alone also returns restored
     * (`zgloszony`) wyjazdy — the admin's «to restore» list is
     * `?status=anulowany&cancelReason=auto_stale`.
     */
    cancelReason: DelegationCancelReasonSchema.optional(),
    cursor: UuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type DelegationFilters = z.infer<typeof DelegationFiltersSchema>;

// ─── Mini-references ─────────────────────────────────────

// Declared BEFORE VehicleMiniSchema — it is referenced there (`planner`), and
// `const` initialisers evaluate top-to-bottom at module load (TDZ).
const UserMiniSchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string().nullable(),
});

const VehicleMiniSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
  /**
   * 2026-11-05 (docs/32) — `Vehicle.sideNumber` («numer boczny», the company's
   * own name for the truck), read LIVE; `null` when unset. The PRIMARY label of
   * the tractor (`formatVehicleLabel`), the plate stays visible beside it.
   * Identity only → NON-SENSITIVE, every role that reads the delegation —
   * the carrier included (D5) — gets it.
   */
  sideNumber: z.string().nullable(),
  /**
   * "Porozumienie" — the raw flag `Vehicle.agreement` (`Boolean?`), so it is
   * NULLABLE here. NON-SENSITIVE (it is NOT a rate) → safe to surface to the
   * carrier. Only HALF of «na porozumieniu»: since docs/33 the wniosek gate is
   * `isAgreementEffective` (flag + approved live scan), so the claims picker
   * reads `DelegationDto.claimIneligibleReason`, not this flag.
   */
  agreement: z.boolean().nullable(),
  /**
   * docs/33 §4.6 (2026-11-06) — a registry GPS device is mounted in the
   * vehicle NOW (`gps_devices`: this `vehicleId`, `uzywany`, not deleted),
   * read live. Every role: the «W trasie» dialog warns «Ciągnik bez GPS» when
   * `false` (docs/14 §22.4). Not the snapshot the wniosek gate checks — that
   * is `DelegationDto.hasGpsAtDeparture`.
   */
  hasGpsDevice: z.boolean(),
  /**
   * The number of that live device — internal roles only (decision 17, docs/14
   * U6): `null` for the carrier, and `null` when `hasGpsDevice` is false. The
   * weryfikator dialog prints «Urządzenie GPS: {number}».
   */
  gpsDeviceNumber: z.string().nullable(),
  /**
   * The vehicle's four negotiated km-guarantee rates (EUR/km), mirrored LIVE
   * from `Vehicle.{rateDe,rateUe,rateExport,rateImport}` (Prisma `Decimal?`,
   * surfaced here as `number | null`). Same four fields the full `VehicleDto`
   * carries (see `packages/shared/src/schemas/vehicles.ts`). They power the
   * «Stawki» block in `DelegationDetailModal` (rendered between «Trasa» and
   * «Pojazd i kierowca»).
   *
   * SENSITIVE — commercial data. Unlike `dispatchTeam` / `planner` (pure
   * identity), rates are scrubbed to `null` SERVER-SIDE for the `dyspozytor`
   * role (the only delegation-reading role excluded from rates — see
   * docs/14-design-system.md §6.4.2 / §6.15; planista joined the rates-visible
   * group on 2026-06-26). Every other role that can read a delegation (admin,
   * planista, przewoznik, eksport, weryfikator, opiekun) receives the real
   * values; a carrier only ever reads its OWN delegations → its own vehicle's
   * rates, consistent with §6.15. This is deliberately STRONGER than the
   * UI-only exclusion on `VehicleDto` — here the wire payload matches
   * visibility, so there is no IDOR leak. A field is ALSO `null` when the
   * vehicle simply has no negotiated rate for that lane.
   */
  rateDe: z.number().nullable(),
  rateUe: z.number().nullable(),
  rateExport: z.number().nullable(),
  rateImport: z.number().nullable(),
  /**
   * «+ opłaty drogowe» (2026-11-05) — the vehicle's ONE flag for all four
   * rates above (road tolls charged on top), mirrored LIVE from
   * `Vehicle.ratesPlusTolls`. Same sensitivity as the rates: scrubbed to
   * `null` together with them for the `dyspozytor` role. The «Stawki» strip
   * shows a «+ opłaty drogowe» note only when this is `true`.
   */
  ratesPlusTolls: z.boolean().nullable(),
  /**
   * Phase 11 Шаг D (additive) — the vehicle's CURRENT dispatch team, resolved
   * LIVE from `Vehicle.dispatchTeam` (NOT a snapshot). Identical shape to the
   * one surfaced by `VehicleDto` / `VehicleListItem` (reuses the shared
   * `VehicleDispatchTeamSchema`). Identity only — NON-SENSITIVE (not a rate),
   * safe for every role that already sees the delegation. `null` when the
   * vehicle is not assigned to any team. Powers the «ZESPÓŁ PROWADZĄCY» block
   * in `DelegationDetailModal`.
   */
  dispatchTeam: VehicleDispatchTeamSchema.nullable(),
  /**
   * The vehicle's CURRENT planista (`Vehicle.planner`, read live), same
   * UserMini shape as `reportedBy`/`readyBy`. NOT the planista of this trip —
   * that is the snapshot `DelegationDto.planner` (docs/29 R5). The two differ
   * after a transfer, e.g. a `w_trasie` trip the previous planista finishes
   * (R6); the modal then adds «Ciągnik prowadzi obecnie: …» (docs/14 §17.8).
   * Identity only (not a rate) → NON-SENSITIVE. `null` when the vehicle has no
   * planista.
   */
  planner: UserMiniSchema.nullable(),
});

const TrailerMiniSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
});

const DriverMiniSchema = z.object({
  id: UuidSchema,
  firstName: z.string(),
  lastName: z.string(),
});

const CarrierMiniSchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string().nullable(),
});

// ─── Response DTO ────────────────────────────────────────

export const DelegationDtoSchema = z.object({
  id: UuidSchema,

  vehicleId: UuidSchema,
  vehicle: VehicleMiniSchema.nullable(),
  // NOT NULL post-migration.
  trailerId: UuidSchema,
  trailer: TrailerMiniSchema.nullable(),
  driverId: UuidSchema,
  driver: DriverMiniSchema.nullable(),

  carrierId: UuidSchema,
  carrier: CarrierMiniSchema.nullable(),
  /**
   * docs/39 §4.10 (stage 1, 2026-11-24) — the wyjazd's carrier is in the
   * archive (`Carrier.deletedAt` set); the web shows the «Archiwum» badge on
   * the list row and in the card. The wyjazd stays in every list (decision 7).
   * Optional in the schema only so older fixtures parse — the api always
   * sends it.
   */
  carrierArchived: z.boolean().optional(),

  /**
   * Planista of THIS trip's period — a snapshot (docs/29 R5), not a live read
   * of the vehicle: stamped from `Vehicle.plannerId` when the trip is
   * registered and moved to the new planista by an approved transfer only
   * while the trip is still `zgloszony` / `gotowy` (R6). It drives the
   * planista scope of the delegation list/card, «ZESPÓŁ PROWADZĄCY», the
   * Chat message and the wniosek mail recipients. `null` only for legacy rows
   * of a vehicle that had no planista. The vehicle's current planista is
   * `vehicle.planner`.
   */
  plannerId: UuidSchema.nullable(),
  planner: UserMiniSchema.nullable(),

  driverNameSnapshot: z.string().nullable(),
  driverPhoneSnapshot: z.string().nullable(),

  departureAt: IsoDateTimeSchema,
  departureCountry: z.string(),
  departurePostalCode: z.string(),

  // All return-planning fields NOT NULL post-migration.
  plannedReturnAt: IsoDateSchema,
  returnCountry: z.string(),
  returnPostalCode: z.string(),

  status: DelegationStatusSchema,
  /**
   * Actual start of the guarantee period — the exact MOMENT the vehicle really
   * started driving, captured by the weryfikator (as a full datetime) on the
   * `gotowy → w_trasie` transition (`POST /delegations/:id/in-transit`). `null`
   * until the outing goes `w_trasie`. The linked wniosek's `dateStart` derives
   * from its DAY and `timeFrom` from its wall-clock `HH:mm`.
   */
  actualDepartureAt: IsoDateTimeSchema.nullable(),
  /**
   * Actual moment the vehicle returned — captured by the weryfikator (as a full
   * datetime) on the `w_trasie → zjechal` transition
   * (`POST /delegations/:id/returned`). `null` until the outing goes `zjechal`.
   * The linked wniosek's `dateEnd` derives from its DAY and `timeTo` from its
   * wall-clock `HH:mm`.
   */
  actualReturnAt: IsoDateTimeSchema.nullable(),

  reportedById: UuidSchema.nullable(),
  reportedBy: UserMiniSchema.nullable(),
  reportedAt: IsoDateTimeSchema,
  verifiedById: UuidSchema.nullable(),
  verifiedBy: UserMiniSchema.nullable(),
  verifiedAt: IsoDateTimeSchema.nullable(),
  // Eksport who marked the outing `gotowy`. Shown in the modal as the
  // "zweryfikowany" actor (the export coordinator readying the load IS the
  // verification step in myfloat).
  readyById: UuidSchema.nullable(),
  readyBy: UserMiniSchema.nullable(),
  readyAt: IsoDateTimeSchema.nullable(),
  /**
   * "Nr zlecenia ze spedu" — the SpedTrans order number captured by the eksport
   * on the `zgloszony → gotowy` flip (`POST /delegations/:id/ready`). `null`
   * until the outing is readied; cleared back to `null` on rollback so a
   * re-advance must supply a fresh number. Sibling of the `readyBy*` fields.
   */
  spedOrderNumber: z.string().nullable(),

  notes: z.string().nullable(),

  /**
   * Phase 7 REWORK (2026-06-20 #4) — id of the wniosek filed against this outing
   * (`@unique` FK on the Claim side), or `null` when none. Lets the carrier
   * panel mark outings that already have a claim and drives the «claimable»
   * picker (those with `claimId === null` in {`w_trasie`, `zjechal`}).
   */
  claimId: UuidSchema.nullable(),
  /**
   * docs/42 stage 2 (docs/14 §27.6) — the `nrZgl` of that wniosek, or `null`
   * when none: the carrier's «Wniosek» column links to the wniosek by number.
   * Every role. Optional on the schema (filled by every current response).
   */
  claimNrZgl: z.string().nullable().optional(),
  /**
   * docs/42 stage 2 (docs/14 §27.6, P5a) — «Powrót opóźniony»: the wyjazd is
   * still `w_trasie` and the Warsaw business day is already AFTER
   * `plannedReturnAt` (the plan day itself is not late; the next Warsaw
   * midnight is — shared `isPastBusinessDay`). `false` for every other
   * status. Computed by the server at read time for every role; the web never
   * compares the dates itself. Optional on the schema (filled by every
   * current response).
   */
  returnOverdue: z.boolean().optional(),

  // ── docs/33 — porozumienie time rules (2026-11-06; docs/14 §22.11) ──

  /**
   * Why the wyjazd is `anulowany` — `manual` (a person) or `auto_stale` (the
   * stale-`zgloszony` cron, docs/33 §4.1); `null` while not cancelled. Kept
   * after «Przywróć» as history (decision 18), so a restored row is
   * `zgloszony` with a `cancelReason`. Every role.
   */
  cancelReason: DelegationCancelReasonSchema.nullable(),
  /** When it was cancelled (true UTC); `null` while not cancelled. */
  cancelledAt: IsoDateTimeSchema.nullable(),
  /**
   * Who cancelled it — `null` for the system (`auto_stale`) and for `manual`
   * rows cancelled before docs/33 (unknown actor, decision 19).
   */
  cancelledBy: UserMiniSchema.nullable(),
  /** «Przywróć» stamp (admin, docs/33 §4.2) — true UTC; `null` = never restored. */
  restoredAt: IsoDateTimeSchema.nullable(),
  restoredBy: UserMiniSchema.nullable(),
  /**
   * Snapshot taken at creation (decision 21): reported less than AppConfig
   * `delegation_min_notice_hours` before `departureAt` (`isLateNotice`). `true`
   * ⇒ no wniosek (422 `DELEGATION_LATE_NOTICE`). Every role, the carrier
   * included (chip «< 48 h», docs/14 §22.1).
   */
  lateNotice: z.boolean(),
  /**
   * A registry GPS device was mounted in the tractor when the wyjazd went
   * `w_trasie` (snapshot `gpsDeviceNumberAtDeparture IS NOT NULL`, docs/33
   * §4.6). Always `false` before `w_trasie` — read it with the status (chip
   * «Bez GPS» only on `w_trasie` / `zjechal`). `false` on a departed wyjazd ⇒
   * no wniosek (422 `DELEGATION_NO_GPS_AT_DEPARTURE`). Every role.
   */
  hasGpsAtDeparture: z.boolean(),
  /**
   * The device number of that snapshot — internal roles only (decision 17;
   * `null` for the carrier). «GPS {number}» in the card (docs/14 §22.2).
   */
  gpsDeviceNumberAtDeparture: z.string().nullable(),
  /**
   * Break before the departure (porozumienie §3.3, docs/33 §4.4) — snapshots
   * written at `w_trasie`, date-only `YYYY-MM-DD`: the anchor (last `zjechał`
   * of the vehicle, else the effective agreement-since) and the last day of
   * the break (anchor + env `GUARANTEE_DEADLINE_WORKING_DAYS` Polish working
   * days). Both `null` without an anchor, on every wyjazd that departed before
   * docs/33, and ALWAYS for the carrier (decision 17 — wire = visibility).
   */
  breakAnchorAt: IsoDateSchema.nullable(),
  breakDeadlineAt: IsoDateSchema.nullable(),
  /**
   * Ready-made «Po terminie przerwy» flag (docs/33 decision 14, chip docs/14
   * §22.1): a Polish working day lies after `breakDeadlineAt` up to and
   * including the wall-clock day of `actualDepartureAt` (decision 28, shared
   * `isPastBreakDeadline`). `null` without a snapshot / actual departure, and
   * always for the carrier. The web never compares the dates itself.
   */
  pastBreakDeadline: z.boolean().nullable(),
  /**
   * The same rule for the PLANNED day (the Warsaw day of `departureAt`) — picks
   * the card text «Zgłoszony w terminie…» vs «Zgłoszony na {planned} — po
   * terminie…» (docs/14 §22.2). `null` without a snapshot, and always for the
   * carrier.
   */
  plannedPastBreakDeadline: z.boolean().nullable(),
  /**
   * The first failing wniosek gate of a finished wyjazd, or `null` when a
   * wniosek can be filed (docs/33 §4.8). Carrier lists only:
   * - every item of `GET /delegations?claimable=true` (the new-wniosek picker,
   *   docs/14 §22.5);
   * - since docs/42 stage 2 (docs/14 §27.6), the carrier's normal
   *   `GET /delegations` on every `zjechal` wyjazd with `claimId === null`
   *   (the «Złóż wniosek» / «Nie można złożyć wniosku» cell).
   * Absent from every other item and response (staff lists, `GET /:id`,
   * mutations).
   */
  claimIneligibleReason: DelegationClaimIneligibleReasonSchema.nullable().optional(),

  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type DelegationDto = z.infer<typeof DelegationDtoSchema>;
