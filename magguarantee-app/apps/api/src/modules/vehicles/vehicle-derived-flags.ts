import {
  isAgreementEffective,
  isVehicleAwaitingAssignment,
  type AgreementScanLike,
  type VehicleAssignmentLike,
} from '@magguarantee/shared';

/**
 * The two server-DERIVED vehicle flags (never stored). Both are read off the
 * shared predicate «na porozumieniu» (`isAgreementEffective`: `agreement=true`
 * AND an approved, live porozumienie scan — docs/31 §2, §4.5), so the rule
 * lives in ONE place. Kept in ONE helper so `VehiclesService.toDto` and
 * `FleetService.toVehicleListItem` can't drift.
 *
 * Only `approved` files count (docs/30 §3 row 3): a porozumienie scan a
 * carrier uploaded and nobody verified yet does not unblock the fuel card. An
 * approved but expired scan still counts (docs/31 §3 п. 26).
 */
export interface VehicleDerivedFlags {
  /**
   * `true` when the fuel card is present but blocked — `fuelCard=true` AND the
   * vehicle is not «na porozumieniu» (`agreement!==true` OR no approved, live
   * `agreement` attachment).
   */
  fuelCardBlocked: boolean;
  /**
   * `true` when `agreement=true` but the vehicle is not «na porozumieniu» — the
   * negation of the shared predicate under the flag (porozumienie scan
   * missing). SOFT — never save-blocking.
   */
  agreementScanMissing: boolean;
}

/**
 * Minimal row shape needed to derive the flags. Both `VehicleRow` (vehicles
 * repository) and the fleet list rows satisfy this. `attachments` are expected
 * to be LIVE rows already (the repository `includeShape` applies the
 * soft-delete `deletedAt: null` filter on the nested read); the predicate also
 * honours `deletedAt` when a row carries it. The status filter is the
 * predicate's.
 */
export interface VehicleDerivedFlagsInput {
  agreement: boolean | null;
  fuelCard: boolean;
  attachments: ReadonlyArray<AgreementScanLike>;
}

/**
 * Computes `fuelCardBlocked` + `agreementScanMissing` from the live vehicle
 * row. The single source of truth for both flags (do NOT inline the logic
 * elsewhere).
 */
export function computeVehicleDerivedFlags(
  row: VehicleDerivedFlagsInput,
): VehicleDerivedFlags {
  const onAgreement = isAgreementEffective(row);
  const agreementScanMissing = row.agreement === true && !onAgreement;
  const fuelCardBlocked = row.fuelCard === true && !onAgreement;
  return { fuelCardBlocked, agreementScanMissing };
}

/**
 * The third derived flag (2026-11-13, stage A «Machine without a planista and
 * a team»): `awaitingAssignment` — no planista OR no team (shared
 * `isVehicleAwaitingAssignment`; an inactive team does not count). A sibling
 * of {@link computeVehicleDerivedFlags}, not part of it, because it reads two
 * other columns; both DTO mappers (`VehiclesService.toDto`,
 * `FleetService.toVehicleListItem`) spread both helpers, so they cannot drift.
 */
export function computeVehicleAssignmentFlag(
  row: VehicleAssignmentLike,
): { awaitingAssignment: boolean } {
  return { awaitingAssignment: isVehicleAwaitingAssignment(row) };
}

