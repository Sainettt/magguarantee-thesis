// The three pickers of the carrier's new-wyjazd form — «Ciągnik», «Kierowca»,
// «Naczepa» — when some records cannot be taken into a NEW wyjazd:
//   - docs/14 §7.9.22 C (stage A, 2026-11-13): a tractor «czeka na
//     przypisanie» (`/fleet/my` → `awaitingAssignment`: no planista or no team
//     at myfloat; which of the two is never disclosed to the carrier);
//   - docs/14 §19.13.2 (docs/37 §5.2 decision 7, 2026-11-20): a tractor,
//     trailer or driver «czeka na uzupełnienie danych w myfloat»
//     (`departureBlocked`: it holds a «Do uzupełnienia» mark; which data is
//     missing is never disclosed either — docs/36 decision 11).
// Every picker:
//   - lists such records LAST, as disabled `<SearchSelect>` rows with the
//     reason as their second line (docs/41 stage 5b; the native select had
//     `<option disabled>` with the reason in the option text);
//     `departureBlocked` wins the one reason slot over `awaitingAssignment`
//     (BR1);
//   - a hint under the field per reason, by the reasons shown;
//   - a kind with ≥ 1 record and none available → a block screen instead of
//     the form (`delegationFormScreen`, BR3);
//   - a `?vehicleId=` deep link to an unavailable tractor is not preselected, a
//     neutral note names it instead; a draft / a live re-read holding an
//     unavailable record clears it / errors on it (BR5).
// Pure, so the order, the states and the screen choice are unit-tested.

import type { DelegationRecordKind } from '@magguarantee/shared';

import { firstSearchParam, type SearchParamValue } from './preselectVehicle';

/** Why a record is listed but not selectable — `blocked` beats `awaiting` (BR1). */
export type PickerUnavailableReason = 'blocked' | 'awaiting';

export interface PickerRecordLike {
  id: string;
  /** «Do uzupełnienia» on the record (docs/37 decision 7). */
  departureBlocked: boolean;
  /** Tractors only — no planista / team at myfloat (§7.9.22). */
  awaitingAssignment?: boolean;
}

/** `null` = the record can be picked. */
export function recordUnavailableReason(
  record: PickerRecordLike,
): PickerUnavailableReason | null {
  if (record.departureBlocked) return 'blocked';
  if (record.awaitingAssignment === true) return 'awaiting';
  return null;
}

export interface CarrierRecordPickerOption<R extends PickerRecordLike> {
  record: R;
  /** `null` = selectable; otherwise listed as a disabled row with this reason. */
  reason: PickerUnavailableReason | null;
}

export interface CarrierRecordPicker<R extends PickerRecordLike> {
  /** Selectable records first (fleet order kept), unavailable ones last (fleet order kept). */
  options: CarrierRecordPickerOption<R>[];
  /** A row reads «czeka na uzupełnienie danych» → `someUnavailableHint`. */
  someBlocked: boolean;
  /** A row reads «czeka na przypisanie» → `someAwaitingHint` (tractors). */
  someAwaiting: boolean;
  /** ≥ 1 record and none selectable → this kind sends the form to a block screen. */
  noneAvailable: boolean;
}

export function carrierRecordPicker<R extends PickerRecordLike>(
  records: readonly R[],
): CarrierRecordPicker<R> {
  const withReason = records.map((record) => ({
    record,
    reason: recordUnavailableReason(record),
  }));
  const available = withReason.filter((o) => o.reason === null);
  const unavailable = withReason.filter((o) => o.reason !== null);
  return {
    options: [...available, ...unavailable],
    someBlocked: unavailable.some((o) => o.reason === 'blocked'),
    someAwaiting: unavailable.some((o) => o.reason === 'awaiting'),
    noneAvailable: records.length > 0 && available.length === 0,
  };
}

// ─── Which screen replaces the form (BR3, §19.13.2 «Приоритет экранов») ─────

/** The three record kinds, in the block screen's order (ciągnik → naczepa → kierowca). */
export const RECORD_KINDS: readonly DelegationRecordKind[] = ['vehicle', 'trailer', 'driver'];

export interface CarrierFleetLike {
  vehicles: readonly PickerRecordLike[];
  trailers: readonly PickerRecordLike[];
  drivers: readonly PickerRecordLike[];
}

const FLEET_LIST: Record<DelegationRecordKind, keyof CarrierFleetLike> = {
  vehicle: 'vehicles',
  trailer: 'trailers',
  driver: 'drivers',
};

export type DelegationFormScreen =
  /** `CARRIER_NOT_READY` (eligibility or a 422) — the existing generic block. */
  | { screen: 'notReady' }
  /** §7.9.22 C — only tractors are missing and every one merely awaits assignment. */
  | { screen: 'awaiting' }
  /** §19.13.2 — «Nie można teraz zgłosić wyjazdu»: `kinds` without a selectable record. */
  | { screen: 'unavailable'; kinds: DelegationRecordKind[]; assignment: boolean }
  | { screen: 'form' };

/**
 * `CARRIER_NOT_READY` > «Ciągniki czekają na przypisanie» > «Nie można teraz
 * zgłosić wyjazdu» > the form. A kind without records at all is not «none
 * available» here — that is an incomplete fleet, the readiness block's case.
 * `assignment` (the `{assignment}` of the message): tractors are among the
 * kinds and at least one tractor awaits assignment.
 */
export function delegationFormScreen(input: {
  carrierNotReady: boolean;
  fleet: CarrierFleetLike;
}): DelegationFormScreen {
  if (input.carrierNotReady) return { screen: 'notReady' };
  const kinds = RECORD_KINDS.filter(
    (kind) => carrierRecordPicker(input.fleet[FLEET_LIST[kind]]).noneAvailable,
  );
  if (kinds.length === 0) return { screen: 'form' };
  const vehicles = input.fleet.vehicles;
  if (
    kinds.length === 1 &&
    kinds[0] === 'vehicle' &&
    vehicles.every((v) => !v.departureBlocked)
  ) {
    return { screen: 'awaiting' };
  }
  return {
    screen: 'unavailable',
    kinds,
    assignment: kinds.includes('vehicle') && vehicles.some((v) => v.awaitingAssignment === true),
  };
}

// ─── Deep link, draft, live re-read ──────────────────────────────────────────

/**
 * The tractor a `?vehicleId=` deep link names when it cannot be picked (the
 * page shows the neutral note for it, `FileClock` for `blocked`, `Clock` for
 * `awaiting`); `null` otherwise — no param, an unknown id, or a selectable
 * tractor (that one is preselected).
 */
export function unavailableDeepLinkVehicle<V extends PickerRecordLike>(
  param: SearchParamValue,
  vehicles: readonly V[],
): { vehicle: V; reason: PickerUnavailableReason } | null {
  const id = firstSearchParam(param);
  if (!id) return null;
  const vehicle = vehicles.find((v) => v.id === id);
  if (!vehicle) return null;
  const reason = recordUnavailableReason(vehicle);
  return reason ? { vehicle, reason } : null;
}

/**
 * The form's current id (e.g. restored from a draft) names a record of the
 * fleet that cannot be picked by now — the page clears that field once the
 * fleet loads, so a select never starts on a disabled option.
 */
export function isUnavailableRecordId(
  id: string | null | undefined,
  records: readonly PickerRecordLike[],
): boolean {
  if (!id) return false;
  const record = records.find((r) => r.id === id);
  return record !== undefined && recordUnavailableReason(record) !== null;
}

/** The form field of each record kind. */
export type DelegationRecordField = 'vehicleId' | 'trailerId' | 'driverId';

export const RECORD_FIELD: Readonly<Record<DelegationRecordKind, DelegationRecordField>> = {
  vehicle: 'vehicleId',
  trailer: 'trailerId',
  driver: 'driverId',
};

/** The order the three selects stand in the form: Ciągnik → Kierowca → Naczepa. */
export const FORM_FIELD_ORDER: readonly DelegationRecordKind[] = ['vehicle', 'driver', 'trailer'];

export interface UnavailableSelection {
  kind: DelegationRecordKind;
  field: DelegationRecordField;
  reason: PickerUnavailableReason;
}

/**
 * The selected records that cannot be picked (any more) — in FORM order, so
 * the first one is the one to focus (BR5 / BR6). An empty value or an id that
 * is not in the fleet is not this function's business.
 */
export function unavailableSelections(
  values: Readonly<Record<DelegationRecordField, string | null | undefined>>,
  fleet: CarrierFleetLike,
): UnavailableSelection[] {
  const out: UnavailableSelection[] = [];
  for (const kind of FORM_FIELD_ORDER) {
    const field = RECORD_FIELD[kind];
    const id = values[field];
    if (!id) continue;
    const record = fleet[FLEET_LIST[kind]].find((r) => r.id === id);
    const reason = record ? recordUnavailableReason(record) : null;
    if (reason) out.push({ kind, field, reason });
  }
  return out;
}

/** The first of `kinds` in FORM order — the field a 422 focuses (BR6). */
export function firstKindInFormOrder(
  kinds: readonly DelegationRecordKind[],
): DelegationRecordKind | null {
  return FORM_FIELD_ORDER.find((kind) => kinds.includes(kind)) ?? null;
}
