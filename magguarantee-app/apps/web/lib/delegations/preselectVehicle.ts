// UWAGI #3 (2026-10-22) — the carrier dashboard's «Zgłoś wyjazd» CTA
// (<GuaranteeStatusRow>) deep-links to `/carrier/delegations/new?vehicleId=<id>`.
// This is the pure decision behind that preselect: given the raw URL value and
// the carrier's (active-only) fleet, return the tractor id to put into the
// form's `vehicleId`, or `null` to leave the field alone.
//
// Stage A (docs/14 §7.9.22 C, 2026-11-13): a tractor that «czeka na
// przypisanie» (`awaitingAssignment`) is never preselected — its option is
// disabled; the page shows a neutral note instead
// (`unavailableDeepLinkVehicle`, `carrierVehiclePicker.ts`). Since docs/14
// §19.13.2 (2026-11-20) the same holds for a tractor that «czeka na
// uzupełnienie danych» (`departureBlocked`, docs/37 decision 7).
//
// Extracted from the page so it is unit-testable: vitest here is node-only
// with no React plugin (see vitest.config.ts).

/**
 * Raw `searchParams[key]` as Next.js hands it to a page — a repeated key
 * (`?vehicleId=a&vehicleId=b`) arrives as an array.
 */
export type SearchParamValue = string | string[] | null | undefined;

/** A repeated key resolves to its first value, mirroring `URLSearchParams.get()`. */
export function firstSearchParam(param: SearchParamValue): string | null {
  const id = Array.isArray(param) ? param[0] : param;
  return id ? id : null;
}

/**
 * Returns `param` when it names a vehicle in `vehicles` that can get a wyjazd,
 * otherwise `null` (missing, empty, unknown — e.g. a deactivated tractor or a
 * stale link from another carrier's fleet — awaiting assignment, or waiting
 * for myfloat to complete its data). The caller ignores `null` silently: the
 * select keeps whatever the draft / defaults put there.
 */
export function pickPreselectedVehicleId(
  param: SearchParamValue,
  vehicles: ReadonlyArray<{ id: string; awaitingAssignment?: boolean; departureBlocked?: boolean }>,
): string | null {
  const id = firstSearchParam(param);
  if (!id) return null;
  const vehicle = vehicles.find((v) => v.id === id);
  return vehicle && vehicle.awaitingAssignment !== true && vehicle.departureBlocked !== true
    ? id
    : null;
}
