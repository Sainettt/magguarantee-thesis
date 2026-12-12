// URL state of the registry «Urządzenia GPS» (`/employee/gps`, docs/14 §20.9.2;
// docs/31 stage 11, 2026-11-05).
//
// The query string is the source of truth for the two filters, so the counter
// toggles, the status `<SearchSelect>`, the search box and the links INTO the page
// all describe one view:
//   • `?status=uzywany|wolny|serwis` — one status (the Kontrola A2 footer links
//     `?status=wolny`); anything else is ignored;
//   • `?q=` — the search (number, plate / side number, carrier, note — the
//     api's `q`); the vehicle details «Pokaż w rejestrze» and the vehicle-form
//     conflict link `?q={number}`.
// The page writes both with `router.replace` (a refinement, not a new
// destination). Producers build their links with `gpsRegistryHref`, so the
// spelling can never drift.

import { GpsDeviceStatusSchema, type GpsDeviceStatus } from '@magguarantee/shared';

export const GPS_REGISTRY_PATH = '/employee/gps';

export const GPS_STATUS_PARAM = 'status';
export const GPS_QUERY_PARAM = 'q';

/** The api's `q` limit (`GpsDeviceListQuerySchema`). */
export const GPS_QUERY_MAX = 64;

/** The three statuses in the order the counters, the status picker and the sort use. */
export const GPS_STATUS_ORDER: readonly GpsDeviceStatus[] = ['uzywany', 'wolny', 'serwis'];

export interface GpsRegistryUrlState {
  status: GpsDeviceStatus | null;
  /** Trimmed search; `''` = none. */
  q: string;
}

/** The read side of `URLSearchParams` (next/navigation's `ReadonlyURLSearchParams` fits). */
export interface SearchParamsLike {
  get(name: string): string | null;
}

export function parseGpsStatusParam(raw: string | null | undefined): GpsDeviceStatus | null {
  const parsed = GpsDeviceStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Normalises a search for the URL / the api: trimmed, at most {@link GPS_QUERY_MAX}. */
export function normalizeGpsQuery(raw: string | null | undefined): string {
  return (raw ?? '').trim().slice(0, GPS_QUERY_MAX);
}

export function parseGpsRegistryUrl(params: SearchParamsLike): GpsRegistryUrlState {
  return {
    status: parseGpsStatusParam(params.get(GPS_STATUS_PARAM)),
    q: normalizeGpsQuery(params.get(GPS_QUERY_PARAM)),
  };
}

/** `status=…&q=…` (no leading `?`; empty filters dropped; fixed order). */
export function gpsRegistrySearch(state: Partial<GpsRegistryUrlState>): string {
  const out = new URLSearchParams();
  if (state.status) out.set(GPS_STATUS_PARAM, state.status);
  const q = normalizeGpsQuery(state.q);
  if (q) out.set(GPS_QUERY_PARAM, q);
  return out.toString();
}

/** A link into the registry with these filters. */
export function gpsRegistryHref(state: Partial<GpsRegistryUrlState> = {}): string {
  const qs = gpsRegistrySearch(state);
  return qs ? `${GPS_REGISTRY_PATH}?${qs}` : GPS_REGISTRY_PATH;
}

/**
 * The counter toggle (§20.9.2): pressing a status sets it, pressing the
 * active one again — or «Wszystkie» (`null`) — clears the filter.
 */
export function toggleGpsStatus(
  current: GpsDeviceStatus | null,
  pressed: GpsDeviceStatus | null,
): GpsDeviceStatus | null {
  if (pressed === null) return null;
  return current === pressed ? null : pressed;
}
