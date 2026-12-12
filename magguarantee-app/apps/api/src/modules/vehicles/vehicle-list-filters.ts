import type { KontrolaVehicleFlags } from '@magguarantee/shared';

/**
 * The Kontrola drill-down filters of `GET /vehicles` (docs/31 §4.2;
 * `VehicleFiltersSchema.inRoute` / `.gps` / `.agreement`), each `undefined`
 * when absent.
 */
export interface KontrolaListFilters {
  inRoute?: boolean;
  gps?: boolean;
  agreement?: boolean;
}

/** `true` when at least one Kontrola drill-down filter is present. */
export function hasKontrolaListFilters(f: KontrolaListFilters): boolean {
  return f.inRoute !== undefined || f.gps !== undefined || f.agreement !== undefined;
}

/**
 * Does a vehicle with these A1 / A2 / A3 flags pass the filters? The flags come
 * from the shared `kontrolaVehicleFlags` — the very function the Kontrola
 * counters use — so `?gps=0` lists exactly the vehicles a cell counts as
 * «without GPS».
 */
export function matchesKontrolaListFilters(
  flags: KontrolaVehicleFlags,
  f: KontrolaListFilters,
): boolean {
  return (
    (f.inRoute === undefined || flags.inRoute === f.inRoute) &&
    (f.gps === undefined || flags.gps === f.gps) &&
    (f.agreement === undefined || flags.porozumienie === f.agreement)
  );
}
