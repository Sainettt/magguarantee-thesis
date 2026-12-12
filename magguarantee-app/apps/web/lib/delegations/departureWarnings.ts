// docs/33 §4.5 / §4.6, docs/14 §22.4 — the two NON-blocking warnings of the
// trip forms: «zgłoszenie < {hours} h przed wyjazdem» and «Ciągnik bez GPS».
// Neither stops the submit; the api snapshots both facts itself (`lateNotice`
// at creation, `gpsDeviceNumberAtDeparture` at «W trasie»).
//
// Framework-free so the 48 h boundary and the GPS states are unit-tested
// (`departureWarnings.test.ts`).

import { isLateNotice } from '@magguarantee/shared';

/**
 * The carrier's new-wyjazd form: the chosen departure is closer than
 * `minNoticeHours` to `nowMs`. The SAME shared rule the api snapshots
 * (`isLateNotice`): exactly the threshold is NOT late. `departure` is the
 * form value (ISO or the raw `datetime-local` string); an empty or unparsable
 * value never warns.
 */
export function isDepartureLateNotice(
  departure: string | null | undefined,
  nowMs: number,
  minNoticeHours: number,
): boolean {
  if (!departure) return false;
  const departureMs = Date.parse(departure);
  if (!Number.isFinite(departureMs) || !Number.isFinite(nowMs)) return false;
  return isLateNotice(new Date(nowMs), new Date(departureMs), minNoticeHours);
}

/**
 * The carrier's new-wyjazd form: the chosen tractor has no registry GPS device
 * (`/fleet/my` → `vehicles[].gpsDevice === null`). Nothing chosen, or a fleet
 * that does not know the id → no warning.
 */
export function fleetVehicleLacksGps(
  vehicles: ReadonlyArray<{ id: string; gpsDevice: unknown }>,
  vehicleId: string | null | undefined,
): boolean {
  if (!vehicleId) return false;
  const vehicle = vehicles.find((v) => v.id === vehicleId);
  return vehicle !== undefined && vehicle.gpsDevice == null;
}

/** What the «Oznacz jako w trasie» dialog says about GPS (§22.4). */
export type InTransitGpsState =
  | { kind: 'missing' }
  | { kind: 'device'; number: string }
  | { kind: 'unknown' };

/**
 * The weryfikator «W trasie» dialog reads the LIVE device of the delegation's
 * vehicle mini (`hasGpsDevice` + `gpsDeviceNumber`, internal roles get the
 * number). No vehicle → `unknown` (say nothing); a device without a number in
 * the payload → `unknown` too (nothing to print, nothing to warn about).
 */
export function inTransitGpsState(
  vehicle:
    | { hasGpsDevice: boolean; gpsDeviceNumber: string | null }
    | null
    | undefined,
): InTransitGpsState {
  if (!vehicle) return { kind: 'unknown' };
  if (!vehicle.hasGpsDevice) return { kind: 'missing' };
  const number = vehicle.gpsDeviceNumber?.trim();
  return number ? { kind: 'device', number } : { kind: 'unknown' };
}

/** The localised GPS block of the «W trasie» dialog (built from {@link InTransitGpsState}). */
export type InTransitGpsNotice =
  | { kind: 'missing'; text: string; hint: string }
  | { kind: 'device'; text: string };
