// «Umowa GPS» of the vehicle form (docs/14 §19.10.5, docs/36 user decision 14
// of 2026-11-18) — a client mirror of the api's required-attachment rule
// (`VehiclesService._gpsScanRequiredOnUpdate`, docs/13 Vehicles). Pure, so
// `vehicleGpsScan.test.ts` pins every state.
//
//   create — a device number ⇒ the scan is required (unchanged);
//   edit   — required ONLY when
//     (a) the save links a DIFFERENT device than the mounted one
//         (`gpsDeviceNumberPatch` gives a non-empty number; re-sending the
//         mounted number is no change, taking the device off never needs it),
//     or
//     (b) the device stays and the save removes an APPROVED stored umowa
//         (a replacement in the same save — a surviving approved one or a new
//         file — satisfies it; removing a pending / rejected one is free).
//   When required, the api counts only approved stored files that survive the
//   save plus the new uploads — a pending stored file does not satisfy it.
//   Edit with an unchanged device and no approved umowa (a registry mount, the
//   carrier import) — the slot is optional and a soft hint says the vehicle
//   does not count towards «Ciągniki z GPS».
//
// «Tryb uzupełniania danych» (docs/37 §4.5, docs/14 §19.12.3–19.12.4):
//   create in the mode (`fillMode`) — the scan is never required: a device
//     without it is the `gpsAgreementScan` mark (the preview badge says so);
//   edit of a vehicle carrying `gpsAgreementScan` (`marked`) — the rule above
//     is unchanged (a NEW device still needs its umowa), but the soft hint is
//     gone: the solid badge on the slot replaces it (D10).

import type { DocumentStatus } from '@magguarantee/shared';

import type { FileUploadItem } from '@/components/ui/FileUpload';
import { hasAnyFile, hasNewFile } from '@/components/forms/fileWithExpiryState';
import { gpsDeviceNumberPatch } from '@/lib/gps/deviceInput';

export interface GpsScanInput {
  isEdit: boolean;
  /** The mounted device's number (`vehicle.gpsDevice?.number`), `null` without one. */
  storedNumber: string | null;
  /** The form's «Numer urządzenia GPS». */
  formNumber: string | null | undefined;
  /** The vehicle's stored umowa GPS files (edit), with their review status. */
  storedScans: readonly { id: string; status: DocumentStatus }[];
  /** What the «Umowa GPS» slot holds now. */
  slot: readonly FileUploadItem[];
  /** Create while «Tryb uzupełniania danych» is on — a missing scan is a mark. */
  fillMode?: boolean;
  /** Edit of a vehicle with the `gpsAgreementScan` mark — its badge replaces the hint. */
  marked?: boolean;
}

export interface GpsScanState {
  /** The slot is rendered — a device number is in the form. */
  shown: boolean;
  /** The `*` on the slot and the submit check. */
  required: boolean;
  /** Required and not satisfied — the submit stops on the slot. */
  missing: boolean;
  /** Edit, optional slot, no approved umowa — the soft «Brak zatwierdzonej umowy» line. */
  hint: boolean;
}

export function gpsScanState(input: GpsScanInput): GpsScanState {
  const deviceAfter = (input.formNumber ?? '').trim() !== '';
  if (!input.isEdit) {
    const required = deviceAfter && input.fillMode !== true;
    return {
      shown: deviceAfter,
      required,
      missing: required && !hasAnyFile(input.slot),
      hint: false,
    };
  }
  const patch = gpsDeviceNumberPatch(input.storedNumber, input.formNumber);
  const linksNewDevice = typeof patch === 'string' && patch !== '';
  const kept = new Set(
    input.slot.flatMap((item) => (item.kind === 'existing' ? [item.id] : [])),
  );
  const approved = input.storedScans.filter((scan) => scan.status === 'approved');
  const removesApproved = approved.some((scan) => !kept.has(scan.id));
  const required = linksNewDevice || (deviceAfter && removesApproved);
  const satisfied = approved.some((scan) => kept.has(scan.id)) || hasNewFile(input.slot);
  return {
    shown: deviceAfter,
    required,
    missing: required && !satisfied,
    hint: deviceAfter && !required && !satisfied && input.marked !== true,
  };
}
