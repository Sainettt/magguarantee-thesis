// «Flota» of the carrier portal in the address bar (docs/14 §27.10, §27.15.2,
// docs/42 stage 3): `?tab=` (the in-page tab), `?q=` (the «Ciągniki» search)
// and `?vehicle={id}` (the tractor card, §6.1 п. 16), plus the «Ciągniki»
// search rule itself — §25.3 over the plate and the side number, on the
// client (the list is already whole, `limit: 200`).
//
// `?vehicle=` follows the `?open=` of the trip lists (`lib/delegations/
// openParam.ts`) without sharing its code: a malformed id or one the list
// does not hold is dropped silently; there is no single read — the carrier's
// whole fleet is on the page.
//
// Pure, framework-free, unit-tested (`fleetUrl.test.ts`).

import { UuidSchema } from '@magguarantee/shared';

import { matchesSearch, searchHaystack } from '@/lib/search/searchText';

// ─── `?tab=` ─────────────────────────────────────────────────────────────

export const FLEET_TAB_PARAM = 'tab';

/** The in-page tabs, in their order; also the values of `?tab=`. */
export const FLEET_TABS = ['vehicles', 'drivers', 'trailers'] as const;
export type FleetTab = (typeof FLEET_TABS)[number];

/** `?tab=` → a tab; anything else (missing, unknown) → «Ciągniki». */
export function parseFleetTab(raw: string | null | undefined): FleetTab {
  return (FLEET_TABS as readonly string[]).includes(raw ?? '') ? (raw as FleetTab) : 'vehicles';
}

/** The `?tab=` value of a tab — the default «Ciągniki» leaves the address. */
export function fleetTabParam(tab: FleetTab): string | null {
  return tab === 'vehicles' ? null : tab;
}

// ─── `?q=` — the «Ciągniki» search (§25.3) ──────────────────────────────

export const FLEET_SEARCH_PARAM = 'q';

/** The parts of a tractor the search reads. */
export interface FleetVehicleSearchSource {
  plateNumber: string;
  sideNumber: string | null;
}

/**
 * Whether a tractor stays in the «Ciągniki» table: a blank query keeps every
 * one; otherwise every word of the query is found in the plate or the side
 * number — case and diacritics ignored, words in any order, the run-together
 * twin of each («WGM 1234» by «wgm1234»).
 */
export function fleetVehicleMatches(vehicle: FleetVehicleSearchSource, query: string): boolean {
  return matchesSearch(searchHaystack([vehicle.plateNumber, vehicle.sideNumber]), query);
}

/** The tractors left by the search, in the list order; a blank query hands the list back. */
export function filterFleetVehicles<T extends FleetVehicleSearchSource>(
  vehicles: T[],
  query: string,
): T[] {
  if (query.trim() === '') return vehicles;
  return vehicles.filter((v) => fleetVehicleMatches(v, query));
}

// ─── `?vehicle={id}` — the tractor card ─────────────────────────────────

export const FLEET_VEHICLE_PARAM = 'vehicle';

/** The tractor id to open, or `null` — missing, blank or not a UUID. */
export function parseVehicleParam(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  return UuidSchema.safeParse(value).success ? value : null;
}

export type VehicleParamResolution<T> =
  | { kind: 'none' } // no parameter
  | { kind: 'drop' } // malformed, or the loaded fleet has no such tractor: remove it
  | { kind: 'wait' } // the fleet is still loading (or failed — a retry may bring it)
  | { kind: 'open'; target: T };

/** What to do with `?vehicle=` right now — the card shows the list's current row. */
export function resolveVehicleParam<T extends { id: string }>(input: {
  raw: string | null;
  items: readonly T[] | undefined;
}): VehicleParamResolution<T> {
  const { raw, items } = input;
  if (raw === null) return { kind: 'none' };
  const id = parseVehicleParam(raw);
  if (id === null) return { kind: 'drop' };
  if (items === undefined) return { kind: 'wait' };
  const target = items.find((v) => v.id === id);
  return target ? { kind: 'open', target } : { kind: 'drop' };
}
