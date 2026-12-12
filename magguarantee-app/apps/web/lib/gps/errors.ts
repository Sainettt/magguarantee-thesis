// Reading the api errors of the registry «Urządzenia GPS» and of the vehicle
// form's device link (docs/13 «GPS devices», shared `GPS_DEVICE_ERROR`;
// docs/14 §20.9; docs/31 stage 11, 2026-11-05).
//
// The api answers every registry rule with RFC 7807 + `extensions.code`; the
// 409s also carry `extensions.device { id, number, status }` and, where a
// vehicle is involved, `extensions.vehicle { id, plateNumber, sideNumber }`
// (the side number since 2026-11-05, docs/32 — read as `null` when an older
// api omits it). The web localises by CODE (never by the Polish `detail`):
//   • `gpsProblem(err)`        — the code + context, or `null` for anything else;
//   • `gpsProblemMessage(p)`   — the `gpsDevices.errors.*` key + ICU values;
//   • `isStaleRegistryError`   — the row on screen is out of date (a 409 / a
//                                «not mounted» 422 / a 404): the caller
//                                refetches the registry;
//   • `vehicleFormGpsConflict` — the vehicle form's view of the same errors:
//                                «mounted elsewhere» / «in service» are field
//                                errors naming the vehicle «WGM1234 · 117»
//                                (§20.9.3, `formatVehicleLabel`), the two
//                                races ask to save again.
//
// Stage 17 (docs/14, stage-13 note after §20.9.4) — the device ID «ID
// urządzenia»: `extensions.device` carries `gpsId` (read as `null` when an
// older api omits it); `GPS_DEVICE_GPS_ID_TAKEN` (registry create / edit) is a
// field error on «ID urządzenia» in `<GpsDeviceFormDialog>`, and
// `GPS_DEVICE_NUMBER_IS_GPS_ID` (vehicle form: the typed «number» is a live
// device's ID) is the combobox conflict `gpsId`. Both are about the INPUT, not
// a stale row — they never trigger the «list refreshed» path.
//
// Admin rename (owner decision 2026-11-06, docs/14 «Поправка 2026-11-06»
// before §20.10): `gpsRenameNumberErrorKey` — the three answers to a PATCH
// with `number` that belong on «Numer urządzenia» of «Edytuj» (a field error,
// never a toast).

import {
  GPS_DEVICE_ERROR,
  GpsDeviceStatusSchema,
  formatVehicleLabel,
  type GpsDeviceErrorCode,
  type GpsDeviceRef,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { problemCode, problemExtensions } from '@/lib/api/problemCode';

const CODES: ReadonlySet<string> = new Set(Object.values(GPS_DEVICE_ERROR));

export interface GpsProblem {
  code: GpsDeviceErrorCode;
  status: number;
  /** `extensions.device` (409s). */
  device: GpsDeviceRef | null;
  /** `extensions.vehicle` (409s that involve a vehicle). */
  vehicle: GpsProblemVehicle | null;
}

/** `extensions.vehicle` — `sideNumber` is `null` when unset or omitted by an older api. */
export interface GpsProblemVehicle {
  id: string;
  plateNumber: string;
  sideNumber: string | null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function readDevice(v: unknown): GpsDeviceRef | null {
  const r = asRecord(v);
  if (!r) return null;
  const status = GpsDeviceStatusSchema.safeParse(r.status);
  if (typeof r.id !== 'string' || typeof r.number !== 'string' || !status.success) return null;
  const gpsId = typeof r.gpsId === 'string' && r.gpsId !== '' ? r.gpsId : null;
  return { id: r.id, number: r.number, gpsId, status: status.data };
}

function readVehicle(v: unknown): GpsProblemVehicle | null {
  const r = asRecord(v);
  if (!r || typeof r.id !== 'string' || typeof r.plateNumber !== 'string') return null;
  const sideNumber = typeof r.sideNumber === 'string' ? r.sideNumber : null;
  return { id: r.id, plateNumber: r.plateNumber, sideNumber };
}

/** The registry problem of an api error, or `null` (another error / not an api error). */
export function gpsProblem(err: unknown): GpsProblem | null {
  const code = problemCode(err);
  if (!code || !CODES.has(code) || !(err instanceof ApiResponseError)) return null;
  const ext = problemExtensions(err) ?? {};
  return {
    code: code as GpsDeviceErrorCode,
    status: err.status,
    device: readDevice(ext.device),
    vehicle: readVehicle(ext.vehicle),
  };
}

/** A message key under `gpsDevices.errors` + its ICU values. */
export interface GpsMessage {
  key: string;
  values?: Record<string, string>;
}

/** The localised message of a registry problem (`gpsDevices.errors.*`). */
export function gpsProblemMessage(problem: GpsProblem): GpsMessage {
  if (problem.code === GPS_DEVICE_ERROR.mountedElsewhere) {
    return problem.vehicle
      ? { key: problem.code, values: { vehicle: formatVehicleLabel(problem.vehicle) } }
      : { key: `${problem.code}_UNKNOWN` };
  }
  return { key: problem.code };
}

/** The message of any registry mutation failure: a known code, a 404, or generic. */
export function gpsErrorMessage(err: unknown): GpsMessage {
  const problem = gpsProblem(err);
  if (problem) return gpsProblemMessage(problem);
  if (err instanceof ApiResponseError && err.status === 404) return { key: 'notFound' };
  return { key: 'generic' };
}

/** 409s about the typed value (a field error), not about a row out of date. */
const INPUT_CONFLICTS: ReadonlySet<string> = new Set([
  GPS_DEVICE_ERROR.gpsIdTaken,
  GPS_DEVICE_ERROR.numberIsGpsId,
]);

/**
 * The row the user acted on no longer matches the server (another opiekun
 * changed it, or it was deleted): every registry 409 except the two input
 * conflicts of the device ID (stage 17), the «not mounted» 422 and a 404. The caller refetches the registry so the row shows its real
 * state. A «vehicle not mountable» 422 is about the VEHICLE — the device row
 * is fine, the mountable list is refetched instead (the hooks invalidate both
 * on success anyway).
 */
export function isStaleRegistryError(err: unknown): boolean {
  if (!(err instanceof ApiResponseError)) return false;
  if (err.status === 404) return true;
  const problem = gpsProblem(err);
  if (!problem) return false;
  if (INPUT_CONFLICTS.has(problem.code)) return false;
  return problem.status === 409 || problem.code === GPS_DEVICE_ERROR.notMounted;
}

/** A key under `gpsDevices` for an error on «Numer urządzenia» of the admin rename. */
export type GpsRenameNumberErrorKey =
  | 'errors.GPS_DEVICE_NUMBER_TAKEN'
  | 'form.numberIsGpsId'
  | 'errors.GPS_DEVICE_RENAME_FORBIDDEN';

/**
 * The admin rename in «Edytuj» (`PATCH /gps-devices/:id` with `number`,
 * 2026-11-06): the server answers that go on «Numer urządzenia» — a field
 * error, focus there, the typed text stays — as a key under `gpsDevices`, or
 * `null` for anything else (the dialog's other paths: the ID field, a toast).
 *   • 409 `GPS_DEVICE_NUMBER_TAKEN`     → `errors.GPS_DEVICE_NUMBER_TAKEN`;
 *   • 409 `GPS_DEVICE_NUMBER_IS_GPS_ID` → `form.numberIsGpsId` — NOT the
 *     `errors.*` text of the same code, which is the vehicle form's «pick it
 *     from the list»;
 *   • 403 `GPS_DEVICE_RENAME_FORBIDDEN` (a stale session / a role change) →
 *     `errors.GPS_DEVICE_RENAME_FORBIDDEN`.
 * The race path (P2002, code only) maps the same.
 */
export function gpsRenameNumberErrorKey(err: unknown): GpsRenameNumberErrorKey | null {
  switch (gpsProblem(err)?.code) {
    case GPS_DEVICE_ERROR.numberTaken:
      return 'errors.GPS_DEVICE_NUMBER_TAKEN';
    case GPS_DEVICE_ERROR.numberIsGpsId:
      return 'form.numberIsGpsId';
    case GPS_DEVICE_ERROR.renameForbidden:
      return 'errors.GPS_DEVICE_RENAME_FORBIDDEN';
    default:
      return null;
  }
}

/** The vehicle form's reading of a device-link error (§20.9.3). */
export type VehicleFormGpsConflict =
  /** `vehicle` = the holder's one-line label («WGM1234 · 117»), `null` = unknown. */
  | { kind: 'mounted'; number: string | null; vehicle: string | null }
  | { kind: 'service'; number: string | null }
  /** `number` = the text that is an ID (the key the error sticks to), `device` = the holder's number. */
  | { kind: 'gpsId'; number: string | null; device: string | null }
  | { kind: 'race'; number: string | null };

/**
 * `GPS_DEVICE_MOUNTED_ELSEWHERE` / `GPS_DEVICE_IN_SERVICE` → the blocking field
 * errors of §20.9.3 (with the device number, so the error sticks to the value
 * that caused it); `GPS_DEVICE_NUMBER_IS_GPS_ID` → the blocking `gpsId`
 * conflict (stage 13: the typed text is the holder's ID — it sticks to that
 * text, and names the holder's number); `GPS_DEVICE_NUMBER_TAKEN` /
 * `GPS_DEVICE_VEHICLE_HAS_DEVICE` / `GPS_DEVICE_NOT_FREE` from the form are
 * races (the registry changed between the plan and the write) → «save again».
 * Anything else → `null`.
 *
 * `submitted` — the number the save sent: the key of last resort when the 409
 * carries no `extensions.device` (without a key the error could not stick to
 * the field and the refused save would look like nothing happened).
 */
export function vehicleFormGpsConflict(
  err: unknown,
  submitted?: string | null,
): VehicleFormGpsConflict | null {
  const problem = gpsProblem(err);
  if (!problem) return null;
  const fallback = submitted?.trim() || null;
  const number = problem.device?.number ?? fallback;
  switch (problem.code) {
    case GPS_DEVICE_ERROR.mountedElsewhere:
      return {
        kind: 'mounted',
        number,
        vehicle: problem.vehicle ? formatVehicleLabel(problem.vehicle) : null,
      };
    case GPS_DEVICE_ERROR.inService:
      return { kind: 'service', number };
    case GPS_DEVICE_ERROR.numberIsGpsId:
      return {
        kind: 'gpsId',
        number: problem.device?.gpsId ?? fallback,
        device: problem.device?.number ?? null,
      };
    case GPS_DEVICE_ERROR.numberTaken:
    case GPS_DEVICE_ERROR.vehicleHasDevice:
    case GPS_DEVICE_ERROR.notFree:
      return { kind: 'race', number };
    default:
      return null;
  }
}
