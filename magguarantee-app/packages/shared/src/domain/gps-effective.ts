// «Auto z GPS» — the ONE predicate for "this vehicle carries a GPS tracker"
// (docs/31 §3 п. 18; §4.1 A2; §6.2), in its form ON the device registry
// «Urządzenia GPS» (docs/31 stage 10, 2026-11-04).
//
// A vehicle is «z GPS» when a device from the registry is MOUNTED on it:
// `Vehicle.gpsDevice` exists and its status is `uzywany` (the DB keeps
// `uzywany ⇔ linked` with a CHECK; the status is checked here too so a caller
// that loaded a wider shape cannot count a free / in-service device).
//
// History:
//   - before the registry (stage 6) the device half read a free-text vehicle
//     column (`hasGpsDeviceNumber`). The stage-9 backfill created a device
//     exactly for the numbers `hasGpsDeviceNumber` accepts, so A2 did not jump
//     at the switch; the column was dropped in stage 12 (2026-11-05);
//   - until 2026-11-20 an approved, live umowa GPS scan was required too.
//     User decision 8 (docs/37 §5.2) dropped that half: a mounted device is
//     «z GPS» with or without the umowa. A missing umowa is expressed only by
//     the «Do uzupełnienia» mark `gpsAgreementScan` (docs/37 decisions 6, 9),
//     which blocks only that vehicle's departures (decision 7).
//
// Users: the Kontrola aggregate (A2, `computeKontrola`) and the
// `GET /vehicles?gps=` filter — so a comparison cell and its drill-down list
// always agree — and the `gpsAgreementScan` mark rule (`stalePendingKeys`).
// `hasApprovedGpsContract` is the registry's «umowa GPS» hint (mount dialog,
// docs/14 §20.9.2). The wniosek GPS gate does NOT read this predicate: it reads
// the device snapshot taken at departure (`gpsDeviceNumberAtDeparture`,
// docs/33 decisions 11, 24).
//
// Pure TypeScript: no Prisma, no Nest, no clock reads.

import type { AgreementScanLike } from './agreement-effective';
import {
  effectiveDocument,
  type DocumentCategoryOf,
} from './document-expiry';

/** The vehicle attachment category of the umowa GPS scan. */
export const GPS_SCAN_CATEGORY =
  'gps' as const satisfies DocumentCategoryOf<'vehicle'>;

/**
 * Placeholder device id of migration `20260617130000` (old dev rows without a
 * number). Not a device — the stage-9 backfill skips it, the DB refuses it as a
 * device number (CHECK `gps_device_number_not_placeholder`) and the vehicle
 * form / registry refuse it in Zod (`GpsDeviceNumberSchema`).
 */
export const GPS_DEVICE_PLACEHOLDER = 'UNKNOWN';

/**
 * Status of a registry device — mirror of the Prisma `enum GpsDeviceStatus`
 * (the shared package cannot import the database package; keep in lockstep
 * with schema.prisma and `GpsDeviceStatusSchema`).
 *   - `uzywany` — mounted in a vehicle (`vehicleId` set);
 *   - `wolny`   — free, working, ready to mount;
 *   - `serwis`  — in service / repair, cannot be mounted.
 */
export type GpsDeviceStatusValue = 'uzywany' | 'wolny' | 'serwis';

/** The part of a registry device the predicate reads. */
export interface GpsDeviceLike {
  status: GpsDeviceStatusValue;
}

/** Input of {@link isGpsEffective} — a wider vehicle shape is fine. */
export interface GpsEffectiveInput {
  /** The device linked to the vehicle (`Vehicle.gpsDevice`); `null` = none. */
  gpsDevice: GpsDeviceLike | null;
}

/**
 * `true` when a string is a real device number: not blank after `.trim()` and
 * not the {@link GPS_DEVICE_PLACEHOLDER}. The rule the stage-9 backfill used to
 * pick numbers out of the old vehicle column (dropped in stage 12), and the
 * last check of `GpsDeviceNumberSchema`.
 */
export function hasGpsDeviceNumber(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed !== '' && trimmed !== GPS_DEVICE_PLACEHOLDER;
}

/**
 * `true` when the attachments hold a live, approved umowa GPS scan (expired or
 * not) — the `hasApprovedGpsContract` flag of the registry rows (the mount
 * dialog's hint). Not part of {@link isGpsEffective} since 2026-11-20.
 */
export function hasApprovedGpsContract(
  attachments: ReadonlyArray<AgreementScanLike>,
): boolean {
  return (
    effectiveDocument(attachments.filter((a) => a.category === GPS_SCAN_CATEGORY)) !==
    null
  );
}

/**
 * `true` iff the vehicle is «z GPS»: a registry device is mounted on it
 * (`uzywany`). An umowa GPS is not required (docs/37 decision 8).
 */
export function isGpsEffective(input: GpsEffectiveInput): boolean {
  return input.gpsDevice !== null && input.gpsDevice.status === 'uzywany';
}
