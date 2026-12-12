// Shared contract for the `/employee/vehicles` list filters that travel in the
// URL — the KPI-tile drill-down (docs/14 §15).
//
// The vehicles page treats the query string as the SOURCE OF TRUTH for the two
// deep-linkable filters (status + carrier), so a tile link, a pick in a filter
// `<SearchSelect>` and the back button all end up in the same state. `q` (search)
// deliberately stays component-local: typing must not push history entries.
//
// Keeping the param names + the parser here means the producers (KPI tiles on
// «Moja opieka», the per-carrier card stats, the Kontrola comparison cells)
// and the consumer (the vehicles page) can never drift on spelling.
//
// docs/31 (2026-11-04, docs/14 §20.1) — three more URL filters, the drill-down
// of the Kontrola comparison cells A1 / A2 / A3: `?inRoute=0|1` (a `w_trasie`
// outing), `?gps=0|1` («auto z GPS»), `?agreement=0|1` («na porozumieniu»).
// They travel to `GET /vehicles` as the same flags (the api classifies with the
// Kontrola predicates and narrows to the «włączone» vehicles), so a cell
// `n / total` and its `=0` list always agree.

import {
  VehicleLifecycleStatusSchema,
  type VehicleLifecycleStatus,
} from '@magguarantee/shared';

/** `?status=` — one `VehicleLifecycleStatus`; anything else is ignored. */
export const VEHICLE_STATUS_PARAM = 'status';

/** `?carrier=` — a carrier id (the same value the carrier filter holds). */
export const VEHICLE_CARRIER_PARAM = 'carrier';

/** `?inRoute=` — `1` has a `w_trasie` outing, `0` has none (A1 «Obsadzenie»). */
export const VEHICLE_IN_ROUTE_PARAM = 'inRoute';

/** `?gps=` — `1` «auto z GPS», `0` without (A2). */
export const VEHICLE_GPS_PARAM = 'gps';

/** `?agreement=` — `1` «na porozumieniu», `0` not (A3). */
export const VEHICLE_AGREEMENT_PARAM = 'agreement';

/** The three Kontrola flag filters, in the order their chips are shown. */
export const VEHICLE_FLAG_PARAMS = [
  VEHICLE_IN_ROUTE_PARAM,
  VEHICLE_GPS_PARAM,
  VEHICLE_AGREEMENT_PARAM,
] as const;
export type VehicleFlagParam = (typeof VEHICLE_FLAG_PARAMS)[number];

/** The parsed flag filters (`null` = not filtered). */
export type VehicleFlagFilters = Record<VehicleFlagParam, boolean | null>;

/**
 * The six buckets, in the order the status filter lists them — the KPI-tile
 * ramp order with `bez_wyjazdu` right after `aktywna` (2026-11-12; it has no
 * tile of its own, only the badge and this option), then the tile-less
 * `wylaczona`.
 */
export const VEHICLE_STATUS_OPTIONS: readonly VehicleLifecycleStatus[] = [
  'aktywna',
  'bez_wyjazdu',
  'stojaca',
  'nieaktywna',
  'do_usuniecia',
  'wylaczona',
];

/**
 * Narrows a raw `?status=` value to a known lifecycle status. An unknown /
 * missing value yields `null` (= no status filter) rather than an error — a
 * hand-edited URL should degrade to the unfiltered list, not blow up the page.
 */
export function parseVehicleStatusParam(
  raw: string | null | undefined,
): VehicleLifecycleStatus | null {
  const parsed = VehicleLifecycleStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Narrows a raw flag value (`?inRoute=` / `?gps=` / `?agreement=`): exactly
 * `'1'` → `true`, `'0'` → `false`, anything else (missing, `true`, `yes`, …)
 * → `null` = not filtered. Strict on purpose: the producers only ever write
 * `0` / `1`, and a hand-edited URL degrades to the unfiltered list.
 */
export function parseVehicleFlagParam(
  raw: string | null | undefined,
): boolean | null {
  if (raw === '1') return true;
  if (raw === '0') return false;
  return null;
}

/** All three flag filters from a `URLSearchParams`-like reader. */
export function parseVehicleFlagFilters(params: {
  get(name: string): string | null;
}): VehicleFlagFilters {
  return {
    inRoute: parseVehicleFlagParam(params.get(VEHICLE_IN_ROUTE_PARAM)),
    gps: parseVehicleFlagParam(params.get(VEHICLE_GPS_PARAM)),
    agreement: parseVehicleFlagParam(params.get(VEHICLE_AGREEMENT_PARAM)),
  };
}

/** `true` / `false` → the URL value `'1'` / `'0'`. */
function flagValue(flag: boolean): string {
  return flag ? '1' : '0';
}

/**
 * Builds a link into the vehicles list pre-filtered by status, carrier and/or
 * the Kontrola flags. Empty options produce the bare list path (no dangling
 * `?`). `null` / `undefined` flags are omitted; `false` is written as `0`.
 */
export function vehiclesListHref(options: {
  status?: VehicleLifecycleStatus | null;
  carrierId?: string | null;
  inRoute?: boolean | null;
  gps?: boolean | null;
  agreement?: boolean | null;
}): string {
  const params = new URLSearchParams();
  if (options.status) params.set(VEHICLE_STATUS_PARAM, options.status);
  if (options.carrierId) params.set(VEHICLE_CARRIER_PARAM, options.carrierId);
  if (options.inRoute != null) {
    params.set(VEHICLE_IN_ROUTE_PARAM, flagValue(options.inRoute));
  }
  if (options.gps != null) params.set(VEHICLE_GPS_PARAM, flagValue(options.gps));
  if (options.agreement != null) {
    params.set(VEHICLE_AGREEMENT_PARAM, flagValue(options.agreement));
  }
  const qs = params.toString();
  return qs ? `/employee/vehicles?${qs}` : '/employee/vehicles';
}
