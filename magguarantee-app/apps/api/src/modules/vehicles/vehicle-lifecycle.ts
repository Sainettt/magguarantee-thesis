import {
  computeVehicleLifecycleStatus,
  type VehicleLifecycleStatus,
} from '@magguarantee/shared';

import type { VehicleDelegationStatus } from './vehicle-delegation-status.repository';

/**
 * The two DERIVED lifecycle fields surfaced on the vehicle DTOs / fleet items.
 * `status` is the read-time classification; `daysSinceReturn` is the calendar
 * days since the idle anchor — the raw date part of the wall-clock-labelled
 * `lastReturnAt` (docs/19 #16; UWAGI #26, 2026-10-27) — or `null` when no idle
 * clock runs (`wylaczona` / `aktywna` / `bez_wyjazdu`). Since 2026-11-12 the
 * clock starts at the first zjechał, never at `Vehicle.createdAt`.
 */
export interface VehicleLifecycleInfo {
  status: VehicleLifecycleStatus;
  daysSinceReturn: number | null;
}

/**
 * Empty delegation state — a vehicle with no active delegation and no recorded
 * zjechał return. Used for freshly created vehicles (no delegations can exist
 * yet) and as the fallback when the batched lookup is unavailable; an active
 * vehicle with it classifies as `bez_wyjazdu`.
 */
export const EMPTY_DELEGATION_STATUS: VehicleDelegationStatus = {
  hasActiveDelegation: false,
  activeDelegation: null,
  lastReturnAt: null,
};

/**
 * Thin adapter around the pure `computeVehicleLifecycleStatus` (shared domain):
 * feeds a vehicle row's `active` switch plus its resolved delegation state and
 * a pre-computed `today`, and projects the result down to the DTO fields.
 * Shared by the vehicles service and the fleet aggregates so both classify
 * identically.
 */
export function computeVehicleLifecycle(
  vehicle: { active: boolean },
  delegation: VehicleDelegationStatus,
  today: Date,
): VehicleLifecycleInfo {
  const res = computeVehicleLifecycleStatus({
    today,
    active: vehicle.active,
    hasActiveDelegation: delegation.hasActiveDelegation,
    lastReturnAt: delegation.lastReturnAt,
  });
  return { status: res.status, daysSinceReturn: res.daysSinceReturn };
}
