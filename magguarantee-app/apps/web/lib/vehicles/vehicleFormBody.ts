// The vehicle form's validated values → the request body (`VehicleFormDialog`).
// Pure, so the body of every §7.9.22 A state is unit-tested down to the
// multipart parts (`vehicleAssignmentForm.test.ts`).

import type { VehiclePlannerFieldMode } from './vehicleAssignmentForm';

const NUMERIC_FIELDS: readonly string[] = ['rateDe', 'rateUe', 'rateExport', 'rateImport'];

/**
 * The ids whose `null` is a VALUE («Bez planisty / zespołu (na razie)»,
 * §7.9.22 A) — kept in the body (an empty multipart part) instead of dropped
 * like every other blank. Mirror of the api's `NULLABLE_ID_FIELDS`.
 */
export const VEHICLE_NULLABLE_ID_FIELDS: readonly string[] = ['plannerId', 'dispatchTeamId'];

/**
 * Drops blank values (`''`, `undefined`, `null`) — the api reads an absent
 * key as «not given» —, keeps arrays, coerces the rates to numbers. EXCEPT a
 * `null` planista / team: that one is sent (`VEHICLE_NULLABLE_ID_FIELDS`).
 */
export function cleanVehicleFormValues(values: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if (Array.isArray(v)) {
      out[k] = v;
      continue;
    }
    if (v === null && VEHICLE_NULLABLE_ID_FIELDS.includes(k)) {
      out[k] = null;
      continue;
    }
    if (v === '' || v === undefined || v === null) continue;
    if (NUMERIC_FIELDS.includes(k)) {
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isFinite(n)) continue;
      out[k] = n;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * The PATCH body from the cleaned values: never `carrierId` (not editable),
 * never `gpsDeviceNumber` (the caller re-adds it only when it changed), and
 * `plannerId` ONLY for the first assignment of a vehicle without a planista
 * (A6, a picked id) — on a vehicle with one the api answers 422
 * `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER` (docs/29 R1), so it is dropped
 * here too, belt and braces over the form's resolver.
 */
export function vehicleEditBody(
  cleaned: Record<string, unknown>,
  plannerMode: VehiclePlannerFieldMode,
): Record<string, unknown> {
  const {
    carrierId: _carrierId,
    plannerId,
    gpsDeviceNumber: _gpsDeviceNumber,
    ...rest
  } = cleaned;
  void _carrierId;
  void _gpsDeviceNumber;
  const body: Record<string, unknown> = { ...rest };
  if (plannerMode === 'firstAssign' && typeof plannerId === 'string' && plannerId !== '') {
    body.plannerId = plannerId;
  }
  return body;
}
