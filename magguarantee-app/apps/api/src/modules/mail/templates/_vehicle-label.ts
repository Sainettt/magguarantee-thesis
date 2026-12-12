/**
 * The tractor of a CLAIM mail, named by the ONE shared helper
 * `formatVehicleLabel` («WGM1234 · 117» — plate first since 2026-11-19; the
 * plate alone without a side number — docs/32, docs/22 §7.2). The claim mails
 * carry the plate SNAPSHOT (`vehiclePlate`, the legal value) and the vehicle's
 * LIVE side number (`vehicleSideNumber`) under their own prop names; this
 * adapter only maps those names onto the helper's input — it does not format
 * anything itself.
 *
 * `vehicleSideNumber` is optional on every props type so a job queued before
 * the field existed still renders (plate only).
 */
import { formatVehicleLabel } from '@magguarantee/shared';

/** The vehicle fields of a claim mail's props. */
export interface ClaimMailVehicle {
  /** The claim's plate snapshot (`Claim.vehiclePlateSnapshot`). */
  vehiclePlate: string;
  /** `Vehicle.sideNumber`, live; `null` / absent when unset or the vehicle is gone. */
  vehicleSideNumber?: string | null;
}

/** «WGM1234 · 117» — or «WGM1234» without a side number. */
export function claimVehicleLabel(v: ClaimMailVehicle): string {
  return formatVehicleLabel({
    plateNumber: v.vehiclePlate,
    sideNumber: v.vehicleSideNumber,
  });
}
