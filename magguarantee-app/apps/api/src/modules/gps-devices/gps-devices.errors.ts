import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
  type HttpException,
} from '@nestjs/common';

import {
  GPS_DEVICE_ERROR,
  GPS_DEVICE_ERROR_MESSAGES,
  type GpsDeviceErrorCode,
  type GpsDeviceRef,
} from '@magguarantee/shared';

import { isPrismaUniqueViolation } from '../../common/errors/prisma-error';

/**
 * The vehicle of a registry error's `extensions.vehicle`. `sideNumber` added
 * 2026-11-05 (docs/32; `null` when unset) so the web names the vehicle with
 * `formatVehicleLabel` — plate first, side number second (2026-11-19).
 */
export interface GpsErrorVehicleRef {
  id: string;
  plateNumber: string;
  sideNumber: string | null;
}

/** The device / vehicle context a registry error carries in `extensions`. */
export interface GpsErrorContext {
  device?: GpsDeviceRef;
  vehicle?: GpsErrorVehicleRef;
}

/** The `extensions.vehicle` of a vehicle row — only the identity fields. */
export function gpsErrorVehicleRef(v: GpsErrorVehicleRef): GpsErrorVehicleRef {
  return { id: v.id, plateNumber: v.plateNumber, sideNumber: v.sideNumber };
}

/**
 * Builds the RFC 7807 exception of a registry / device-link rule: the status
 * by code (409 conflicts, 422 for «not mounted» / «vehicle not mountable», 403
 * for «rename refused»), `extensions.code` (shared `GPS_DEVICE_ERROR`) plus the
 * device and vehicle the web needs for its field error («zamontowane w
 * pojeździe {vehicle label}»).
 */
export function gpsDeviceError(code: GpsDeviceErrorCode, ctx: GpsErrorContext = {}): HttpException {
  const body = {
    message: GPS_DEVICE_ERROR_MESSAGES[code],
    extensions: {
      code,
      ...(ctx.device ? { device: ctx.device } : {}),
      // Narrowed here, not trusted from the caller: the vehicle-form path hands
      // in a whole `VehicleRow` (rates, fuel-card PIN, …) — only the identity
      // may reach the wire.
      ...(ctx.vehicle ? { vehicle: gpsErrorVehicleRef(ctx.vehicle) } : {}),
    },
  };
  if (FORBIDDEN.has(code)) return new ForbiddenException(body);
  return UNPROCESSABLE.has(code)
    ? new UnprocessableEntityException(body)
    : new ConflictException(body);
}

const UNPROCESSABLE: ReadonlySet<GpsDeviceErrorCode> = new Set([
  GPS_DEVICE_ERROR.notMounted,
  GPS_DEVICE_ERROR.vehicleNotMountable,
]);

const FORBIDDEN: ReadonlySet<GpsDeviceErrorCode> = new Set([GPS_DEVICE_ERROR.renameForbidden]);

/**
 * The last line of defence for the three UNIQUE indexes of `gps_devices`
 * (P2002 `meta.target`: `["number"]` — the partial unique of a live number,
 * docs/31 stage 9, on create and on the admin rename; `["gpsId"]` — the
 * partial unique of a live ID, stage 15, the same on create and update;
 * `["vehicleId"]` — a second device on one
 * vehicle). The index names (`GpsDevice_live_number_key`,
 * `GpsDevice_live_gps_id_key`) are matched too, in case a target arrives as
 * the constraint name. The 409 carries the code only: the transaction is
 * aborted after a P2002, so the holder cannot be read. Returns the mapped
 * exception, or `null` for anything else (the caller rethrows).
 */
export function gpsUniqueViolation(
  err: unknown,
  ctx: { number?: string; vehicle?: GpsErrorVehicleRef } = {},
): HttpException | null {
  if (!isPrismaUniqueViolation(err)) return null;
  const target = err.meta?.target;
  const fields = Array.isArray(target) ? target : typeof target === 'string' ? [target] : [];
  if (fields.some((f) => f.includes('vehicleId'))) {
    return gpsDeviceError(GPS_DEVICE_ERROR.vehicleHasDevice, ctx.vehicle ? { vehicle: ctx.vehicle } : {});
  }
  if (fields.some((f) => f.includes('gpsId') || f.includes('gps_id'))) {
    return gpsDeviceError(GPS_DEVICE_ERROR.gpsIdTaken);
  }
  if (fields.some((f) => f.includes('number'))) {
    return gpsDeviceError(GPS_DEVICE_ERROR.numberTaken);
  }
  return null;
}
