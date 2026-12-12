import {
  hasApprovedGpsContract,
  type GpsDeviceDto,
  type GpsDeviceRef,
  type MountableVehicleDto,
} from '@magguarantee/shared';

import type { GpsDeviceRow, MountableVehicleRow } from './gps-devices.repository';

/** Registry row → `GpsDeviceDto` (docs/13 «GPS devices»). */
export function toGpsDeviceDto(row: GpsDeviceRow): GpsDeviceDto {
  return {
    id: row.id,
    number: row.number,
    gpsId: row.gpsId,
    status: row.status,
    notes: row.notes,
    vehicle: row.vehicle
      ? {
          id: row.vehicle.id,
          plateNumber: row.vehicle.plateNumber,
          sideNumber: row.vehicle.sideNumber,
          active: row.vehicle.active,
          carrier: row.vehicle.carrier,
        }
      : null,
    hasApprovedGpsContract: row.vehicle ? hasApprovedGpsContract(row.vehicle.gpsScans) : false,
    statusChangedAt: row.statusChangedAt.toISOString(),
    statusChangedBy: row.statusChangedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Mount-dialog row → `MountableVehicleDto`. */
export function toMountableVehicleDto(row: MountableVehicleRow): MountableVehicleDto {
  return {
    id: row.id,
    plateNumber: row.plateNumber,
    sideNumber: row.sideNumber,
    carrier: row.carrier,
    hasApprovedGpsContract: hasApprovedGpsContract(row.gpsScans),
  };
}

/** The `{ id, number, gpsId, status }` reference of a row (error `extensions`, audit metadata). */
export function toGpsDeviceRef(
  row: Pick<GpsDeviceRow, 'id' | 'number' | 'gpsId' | 'status'>,
): GpsDeviceRef {
  return { id: row.id, number: row.number, gpsId: row.gpsId, status: row.status };
}
