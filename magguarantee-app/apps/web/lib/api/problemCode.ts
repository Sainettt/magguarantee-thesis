// Reading the RFC 7807 `extensions` bag off an api error.
//
// The api answers business-rule refusals with a stable machine code in
// `extensions.code` (and sometimes extra fields next to it, e.g. `fields` on
// USER_MANAGED_BY_MAGSPACE). The web localises by that code — never by the
// human `detail`, which is a Polish fallback for logs, not a contract.
//
// Older screens carry their own inline copy of this lookup
// (WeryfikatorDelegationsView, GoogleSignInButton, carrier/delegations/new);
// new code should use these helpers instead.

import {
  CARRIER_ALREADY_ARCHIVED,
  CARRIER_DATA_INCOMPLETE,
  CARRIER_HAS_OPEN_WORK,
  CARRIER_HAS_REFERENCES,
  CARRIER_LOGIN_ARCHIVED,
  CARRIER_NOT_ARCHIVED,
  CARRIER_OWNED_FIELD_FORBIDDEN,
  CarrierHistorySchema,
  CarrierOpenWorkSchema,
  type CarrierHistory,
  type CarrierOpenWork,
  DATA_FILL_MODE_UNTIL_IN_PAST,
  DELEGATION_NOT_RESTORABLE_CODE,
  DELEGATION_RECORD_UNAVAILABLE_CODE,
  TRAILER_STD_TYPE_MISSING,
  DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE,
  DelegationClaimIneligibleReasonSchema,
  DelegationRecordKindSchema,
  VEHICLE_AWAITING_ASSIGNMENT_CODE,
  VEHICLE_PLANNER_ALREADY_ASSIGNED,
  VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER,
  type DelegationRecordKind,
  type VehicleAssignmentGap,
} from '@magguarantee/shared';

import type { ClaimBlockCode } from '@/lib/claims/claimGate';

import { ApiResponseError } from './client';

/** The `extensions` object of an api error, or `undefined` for anything else. */
export function problemExtensions(
  err: unknown,
): Record<string, unknown> | undefined {
  if (!(err instanceof ApiResponseError)) return undefined;
  const extensions = err.data?.extensions;
  if (!extensions || typeof extensions !== 'object' || Array.isArray(extensions)) {
    return undefined;
  }
  return extensions as Record<string, unknown>;
}

/** `extensions.code` of an api error, if it is a string. */
export function problemCode(err: unknown): string | undefined {
  const code = problemExtensions(err)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** `extensions.fields` of an api error — the string entries only; `[]` if absent. */
export function problemFields(err: unknown): readonly string[] {
  const fields = problemExtensions(err)?.fields;
  return Array.isArray(fields)
    ? fields.filter((f): f is string => typeof f === 'string')
    : [];
}

// ─── «Przywróć» (docs/33 §4.2, docs/14 §22.3) ────────────────────────────────

/**
 * Why `POST /delegations/:id/restore` refused — each kind has its own text
 * inside the restore dialog (§22.3):
 *   - `active`             — 409 (no code): the tractor already has another
 *                            active wyjazd (the ≤ 1-active rule);
 *   - `vehicleInactive`    — 422 `DELEGATION_RESTORE_VEHICLE_INACTIVE`: the
 *                            tractor OR its carrier is disabled / deleted
 *                            (decision 32);
 *   - `awaitingAssignment` — 422 `VEHICLE_AWAITING_ASSIGNMENT` (stage A,
 *                            2026-11-13): the tractor has no planista or no
 *                            team; `extensions.missing` names which
 *                            ({@link restoreAssignmentGaps});
 *   - `stale`              — 422 `DELEGATION_NOT_RESTORABLE` (already
 *                            restored, cancelled by a person, or a lost race)
 *                            and 404 (the wyjazd is gone): the data changed
 *                            under the admin.
 * `null` — anything else (network, 5xx, …): the caller toasts.
 */
export type RestoreDelegationErrorKind =
  | 'active'
  | 'vehicleInactive'
  | 'awaitingAssignment'
  | 'stale';

export function restoreDelegationErrorKind(
  err: unknown,
): RestoreDelegationErrorKind | null {
  if (!(err instanceof ApiResponseError)) return null;
  if (err.status === 409) return 'active';
  if (err.status === 404) return 'stale';
  if (err.status !== 422) return null;
  const code = problemCode(err);
  if (code === DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE) return 'vehicleInactive';
  if (code === VEHICLE_AWAITING_ASSIGNMENT_CODE) return 'awaitingAssignment';
  if (code === DELEGATION_NOT_RESTORABLE_CODE) return 'stale';
  return null;
}

/**
 * `extensions.missing` of a `VEHICLE_AWAITING_ASSIGNMENT` refusal — what the
 * tractor lacks (`planner` / `team`, in the api's order). Only the admin's
 * «Przywróć» gets it; the carrier's `POST /delegations` never does (the reason
 * is not disclosed to him). Unknown entries are dropped; `[]` if absent.
 */
export function restoreAssignmentGaps(err: unknown): VehicleAssignmentGap[] {
  const missing = problemExtensions(err)?.missing;
  if (!Array.isArray(missing)) return [];
  return missing.filter(
    (gap): gap is VehicleAssignmentGap => gap === 'planner' || gap === 'team',
  );
}

// ─── «Czeka na przypisanie» (docs/14 §7.9.22, stage A 2026-11-13) ───────────

/**
 * `POST /delegations` refused the tractor: it has no planista or no team
 * (422 `VEHICLE_AWAITING_ASSIGNMENT`). The carrier's form puts the NEUTRAL
 * text on «Ciągnik» — never the `detail`, never which of the two is missing.
 */
export function isVehicleAwaitingAssignmentError(err: unknown): boolean {
  return (
    err instanceof ApiResponseError &&
    err.status === 422 &&
    problemCode(err) === VEHICLE_AWAITING_ASSIGNMENT_CODE
  );
}

// ─── «Czeka na uzupełnienie danych» (docs/14 §19.13.2, docs/37 decision 7) ──

/**
 * `POST /delegations` refused one or more of the picked records: each holds a
 * «Do uzupełnienia» mark (422 `DELEGATION_RECORD_UNAVAILABLE`). Only those
 * records are unavailable — the carrier may pick others; never the block
 * screen of `CARRIER_NOT_READY`.
 */
export function isDelegationRecordUnavailableError(err: unknown): boolean {
  return (
    err instanceof ApiResponseError &&
    err.status === 422 &&
    problemCode(err) === DELEGATION_RECORD_UNAVAILABLE_CODE
  );
}

/**
 * `extensions.kinds` of a {@link isDelegationRecordUnavailableError} refusal —
 * the known kinds only, deduplicated, in the api's canonical order (vehicle →
 * trailer → driver). `[]` when absent, empty or nothing but unknown values:
 * the form then re-reads the fleet and toasts instead of marking a field.
 */
export function delegationRecordUnavailableKinds(err: unknown): DelegationRecordKind[] {
  const kinds = problemExtensions(err)?.kinds;
  if (!Array.isArray(kinds)) return [];
  return DelegationRecordKindSchema.options.filter((kind) => kinds.includes(kind));
}

/**
 * The vehicle form's first-planista PATCH (§7.9.22 A6) met a vehicle that has
 * a planista by now: 409 `VEHICLE_PLANNER_ALREADY_ASSIGNED` (a lost race), or
 * 422 `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER` (the form's copy of the
 * vehicle was already stale). Either way nothing was written — the form
 * re-reads the vehicle, whose «Planista» then turns locked (§17.2.2).
 */
export function isVehiclePlannerAssignedMeanwhile(err: unknown): boolean {
  if (!(err instanceof ApiResponseError)) return false;
  const code = problemCode(err);
  return (
    (err.status === 409 && code === VEHICLE_PLANNER_ALREADY_ASSIGNED) ||
    (err.status === 422 && code === VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER)
  );
}

// ─── Wniosek guarantee gates (docs/33 §4.5–4.8, docs/14 §22.5) ───────────────

/**
 * Which block refused `POST /claims/preview` or `POST /claims` — the 422
 * `extensions.code` when it is one of the three guarantee gates (porozumienie
 * `VEHICLE_NOT_GUARANTEED` → GPS `DELEGATION_NO_GPS_AT_DEPARTURE` → 48 h
 * `DELEGATION_LATE_NOTICE`, checked by the api in that order; also the
 * picker's `claimIneligibleReason`) or `CARRIER_DATA_INCOMPLETE` (docs/36
 * decision 10 — «braki danych» of the carrier / this trip, checked BEFORE the
 * gates; never a picker reason). One mapping for the block screen and the
 * toast: `lib/claims/claimGate.ts`. `null` — any other error: the form falls
 * back to its usual handling.
 */
export function claimGateErrorCode(err: unknown): ClaimBlockCode | null {
  if (!(err instanceof ApiResponseError) || err.status !== 422) return null;
  const code = problemCode(err);
  if (code === CARRIER_DATA_INCOMPLETE) return CARRIER_DATA_INCOMPLETE;
  const parsed = DelegationClaimIneligibleReasonSchema.safeParse(code);
  return parsed.success ? parsed.data : null;
}

/**
 * `POST /claims/:nrZgl/reklamacja` refused for «braki danych» (docs/36
 * decision 10): 422 `CARRIER_DATA_INCOMPLETE`. The sheet shows its own block
 * state — without saying what is missing (decision 11).
 */
export function isCarrierDataIncomplete(err: unknown): boolean {
  return (
    err instanceof ApiResponseError &&
    err.status === 422 &&
    problemCode(err) === CARRIER_DATA_INCOMPLETE
  );
}

// ─── «Tryb uzupełniania danych» (docs/37, docs/14 §19.12) ───────────────────

/**
 * `PUT /settings/data-fill-mode` refused the end date: 422
 * `DATA_FILL_MODE_UNTIL_IN_PAST` (`extensions.field = 'until'`) — the day is
 * before today in Europe/Warsaw (the browser's clock may disagree with the
 * api's around midnight). The settings form shows `.untilPast` under «Do dnia».
 */
export function isDataFillModeUntilInPast(err: unknown): boolean {
  return (
    err instanceof ApiResponseError &&
    err.status === 422 &&
    problemCode(err) === DATA_FILL_MODE_UNTIL_IN_PAST
  );
}

/**
 * A fill-mode `POST /trailers` without a type, while the catalogue has no
 * active `STD` type (422 `TRAILER_STD_TYPE_MISSING`, `field: trailerTypeId`):
 * the trailer form puts `trailers.errors.stdTypeMissing` under «Typ naczepy».
 */
export function isTrailerStdTypeMissing(err: unknown): boolean {
  return (
    err instanceof ApiResponseError &&
    err.status === 422 &&
    problemCode(err) === TRAILER_STD_TYPE_MISSING
  );
}

/**
 * 403 `CARRIER_OWNED_FIELD_FORBIDDEN` (docs/38 §4.4): a trailer save carried
 * mats without `fleet.carrier_fields.write`. The form never sends them without
 * the right — this is a right revoked mid-session or a stale tab.
 */
export function isCarrierOwnedFieldForbidden(err: unknown): boolean {
  return (
    err instanceof ApiResponseError &&
    err.status === 403 &&
    problemCode(err) === CARRIER_OWNED_FIELD_FORBIDDEN
  );
}

// ─── Carrier archive (docs/39, docs/14 §19.17) ──────────────────────────────
//
// The api sends the code of these 409s both top-level (`code`) and in
// `extensions`, next to the lists / counts. The dialogs read the data from
// `extensions` only (parsed with the shared schemas); a body without it — an
// older api, a proxy that ate the envelope — falls back to the `message`.

/** The machine code of a 409: `extensions.code`, else the top-level `code`. */
function conflictCode(err: unknown): string | undefined {
  if (!(err instanceof ApiResponseError) || err.status !== 409) return undefined;
  const top = err.data?.code;
  return problemCode(err) ?? (typeof top === 'string' ? top : undefined);
}

/**
 * Why `POST /carriers/:id/archive` refused (§19.17.2):
 *   - `alreadyArchived` — 409 `CARRIER_ALREADY_ARCHIVED` (someone archived it meanwhile);
 *   - `openWork`        — 409 `CARRIER_HAS_OPEN_WORK`, and any other 409 of the
 *                         route (the only other one it has): the dialog's
 *                         «niezakończone sprawy» step, lists when
 *                         {@link carrierOpenWork} reads them, else the message.
 * `null` — anything else (403 / 404 / network / 5xx): the dialog toasts.
 */
export type ArchiveCarrierErrorKind = 'openWork' | 'alreadyArchived';

export function archiveCarrierErrorKind(err: unknown): ArchiveCarrierErrorKind | null {
  if (!(err instanceof ApiResponseError) || err.status !== 409) return null;
  return conflictCode(err) === CARRIER_ALREADY_ARCHIVED ? 'alreadyArchived' : 'openWork';
}

/** `extensions` of a 409 `CARRIER_HAS_OPEN_WORK`, or `null` when absent / unreadable. */
export function carrierOpenWork(err: unknown): CarrierOpenWork | null {
  if (conflictCode(err) !== CARRIER_HAS_OPEN_WORK) return null;
  const parsed = CarrierOpenWorkSchema.safeParse(problemExtensions(err));
  return parsed.success ? parsed.data : null;
}

/**
 * `POST /carriers/:id/restore` met a live carrier — 409 `CARRIER_NOT_ARCHIVED`
 * (the route's only 409, so one without a code counts too).
 */
export function isCarrierNotArchived(err: unknown): boolean {
  if (!(err instanceof ApiResponseError) || err.status !== 409) return false;
  const code = conflictCode(err);
  return code === undefined || code === CARRIER_NOT_ARCHIVED;
}

/**
 * `DELETE /carriers/:id/hard` refused: the carrier has history (409
 * `CARRIER_HAS_REFERENCES` — the route's only 409; before docs/39 stage 2 it
 * came without a code). The «historia» dialog of §19.17.3.
 */
export function isCarrierHistoryError(err: unknown): boolean {
  if (!(err instanceof ApiResponseError) || err.status !== 409) return false;
  const code = conflictCode(err);
  return code === undefined || code === CARRIER_HAS_REFERENCES;
}

/** `extensions` of a 409 `CARRIER_HAS_REFERENCES` (the counts), or `null` when absent / unreadable. */
export function carrierHistory(err: unknown): CarrierHistory | null {
  if (conflictCode(err) !== CARRIER_HAS_REFERENCES) return null;
  const parsed = CarrierHistorySchema.safeParse(problemExtensions(err));
  return parsed.success ? parsed.data : null;
}

/**
 * `POST /carriers` with the login of an ARCHIVED carrier (docs/39 §4.9): 409
 * `CARRIER_LOGIN_ARCHIVED`. The form puts its own text under «Login» (§19.17.7)
 * — never the api's message. A login of a live carrier keeps the plain 409.
 */
export function isCarrierLoginArchived(err: unknown): boolean {
  return conflictCode(err) === CARRIER_LOGIN_ARCHIVED;
}

/**
 * A refusal a create in the data-fill mode re-reads the mode on (§19.12.5):
 * 400 (the strict body schema — the api's snapshot was «off») or 422 (a
 * required file / a business rule). Anything else — network, 409, 5xx — is not
 * about the mode.
 */
export function isFillModeRecheckStatus(err: unknown): boolean {
  return err instanceof ApiResponseError && (err.status === 400 || err.status === 422);
}
