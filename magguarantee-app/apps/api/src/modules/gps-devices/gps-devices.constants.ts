import type { AuditTargetType } from '@magguarantee/shared';

/**
 * Audit identity of the registry «Urządzenia GPS» (docs/31 §6.2; docs/13
 * «GPS devices»). Every mutating route is `@Audit` with target type
 * `GpsDevice` and target key = the device id (for `create` — the id of the
 * answer). The vehicle form's implicit device changes are recorded on the
 * vehicle's own audit row (`metadata.gpsDevice`).
 *
 * `update` (`PATCH /gps-devices/:id` — ID «ID urządzenia» and / or note) was
 * `gpsDevice.updateNotes` until docs/31 stage 16 (2026-11-05; renamed before
 * any release — no stored rows carry the old name). Its `metadata.changes`
 * lists the fields that actually changed: `{ gpsId?: { before, after },
 * notes?: { before, after } }`.
 */
export const GPS_DEVICE_AUDIT = {
  targetType: 'GpsDevice' satisfies AuditTargetType,
  create: 'gpsDevice.create',
  update: 'gpsDevice.update',
  mount: 'gpsDevice.mount',
  unmount: 'gpsDevice.unmount',
  toService: 'gpsDevice.toService',
  toFree: 'gpsDevice.toFree',
  delete: 'gpsDevice.delete',
} as const;
