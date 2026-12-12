// The address-bar side of the carrier lists «Wyjazdy» and «Wnioski» (docs/14
// §27.6, §27.7.2, §27.15.2, docs/42 stage 3): which parameters each list
// reads, how a raw `?…` value becomes a filter (unknown values are ignored as
// «Wszystkie»), what the api gets, and the «Wstecz» link of a claim that
// brings the list back with its filters (the §25.12 precedent of «Moja
// opieka»: the list's own parameters ride along on the detail URL).
//
// Pure, framework-free, unit-tested (`listUrl.test.ts`).

import {
  ClaimStatusSchema,
  DelegationStatusSchema,
  UuidSchema,
  type ClaimFilters,
  type ClaimListSort,
  type ClaimStatus,
  type DelegationFilters,
  type DelegationStatus,
} from '@magguarantee/shared';

import { parseIsoDay, warsawDayEndIso, warsawDayStartIso } from './periodPresets';

/** A `URLSearchParams` / `ReadonlyURLSearchParams` — anything with `get`. */
export interface ParamSource {
  get(name: string): string | null;
}

/** Page size of both lists (`useInfiniteQuery`, §27.15.1). */
export const CARRIER_LIST_PAGE_SIZE = 50;

/** The search term reaches the address and the api from this many characters (§27.6). */
export const CARRIER_LIST_SEARCH_MIN_CHARS = 2;

/** …and this long after the last keystroke (§27.6). */
export const CARRIER_LIST_SEARCH_DEBOUNCE_MS = 300;

/**
 * The `?q=` value of a typed term: trimmed, or `null` (no parameter) when it
 * is shorter than `min` characters after trimming.
 */
export function searchTermParam(
  term: string,
  min: number = CARRIER_LIST_SEARCH_MIN_CHARS,
): string | null {
  const trimmed = term.trim();
  return trimmed.length >= Math.max(min, 1) ? trimmed : null;
}

function parseSearch(params: ParamSource): string {
  return searchTermParam(params.get('q') ?? '') ?? '';
}

// ─── «Wyjazdy» (`/carrier/delegations`) ──────────────────────────────────

/** The filter parameters of «Wyjazdy»; `open` (the card, §22.7) is not a filter. */
export const CARRIER_DELEGATIONS_FILTER_PARAMS = ['q', 'status', 'from', 'to'] as const;

export interface CarrierDelegationsListFilters {
  /** The search term as it reached the address (≥ 2 characters) or `''`. */
  q: string;
  status: DelegationStatus | '';
  /** `YYYY-MM-DD` of the departure, `''` = open. */
  from: string;
  to: string;
}

export function parseCarrierDelegationsFilters(params: ParamSource): CarrierDelegationsListFilters {
  const status = DelegationStatusSchema.safeParse(params.get('status'));
  return {
    q: parseSearch(params),
    status: status.success ? status.data : '',
    from: parseIsoDay(params.get('from')),
    to: parseIsoDay(params.get('to')),
  };
}

/**
 * `GET /delegations` of the carrier list, without the cursor (owned by the
 * infinite query). The days become Europe/Warsaw bounds of the departure
 * (`IsoDateTime`): `from` — the first instant of the day, `to` — the last.
 */
export function carrierDelegationsQuery(
  f: CarrierDelegationsListFilters,
): Omit<DelegationFilters, 'cursor'> {
  const from = warsawDayStartIso(f.from);
  const to = warsawDayEndIso(f.to);
  return {
    limit: CARRIER_LIST_PAGE_SIZE,
    ...(f.status ? { status: f.status } : {}),
    ...(f.q ? { q: f.q } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

export function hasCarrierDelegationsFilters(f: CarrierDelegationsListFilters): boolean {
  return Boolean(f.q || f.status || f.from || f.to);
}

// ─── «Wnioski» (`/carrier/claims`) ───────────────────────────────────────

/** The parameters of «Wnioski», in the order they are written back. */
export const CARRIER_CLAIMS_PARAMS = ['q', 'status', 'vehicle', 'from', 'to', 'sort'] as const;

/** The filters among them — `sort` orders, it does not narrow. */
export const CARRIER_CLAIMS_FILTER_PARAMS = ['q', 'status', 'vehicle', 'from', 'to'] as const;

export interface CarrierClaimsListFilters {
  q: string;
  status: ClaimStatus | '';
  /** The tractor id, `''` = every tractor. */
  vehicle: string;
  /** `YYYY-MM-DD` of the claim period (`dateStart ≥ from`, `dateEnd ≤ to`). */
  from: string;
  to: string;
  sort: ClaimListSort;
}

export function parseCarrierClaimsFilters(params: ParamSource): CarrierClaimsListFilters {
  const status = ClaimStatusSchema.safeParse(params.get('status'));
  const vehicle = params.get('vehicle');
  return {
    q: parseSearch(params),
    status: status.success ? status.data : '',
    vehicle: vehicle && UuidSchema.safeParse(vehicle).success ? vehicle : '',
    from: parseIsoDay(params.get('from')),
    to: parseIsoDay(params.get('to')),
    sort: params.get('sort') === 'oldest' ? 'oldest' : 'newest',
  };
}

/** `?sort=` of a pick — the default «Najnowsze» leaves the address. */
export function claimsSortParam(sort: ClaimListSort): string | null {
  return sort === 'oldest' ? 'oldest' : null;
}

/**
 * `GET /claims` of the carrier list, without the cursor. The days go as they
 * are (`IsoDate`); «Najnowsze» is the api default and is not sent.
 */
export function carrierClaimsQuery(f: CarrierClaimsListFilters): Omit<ClaimFilters, 'cursor'> {
  return {
    limit: CARRIER_LIST_PAGE_SIZE,
    ...(f.q ? { q: f.q } : {}),
    ...(f.status ? { status: f.status } : {}),
    ...(f.vehicle ? { vehicleId: f.vehicle } : {}),
    ...(f.from ? { from: f.from } : {}),
    ...(f.to ? { to: f.to } : {}),
    ...(f.sort === 'oldest' ? { sort: 'oldest' as const } : {}),
  };
}

export function hasCarrierClaimsFilters(f: CarrierClaimsListFilters): boolean {
  return Boolean(f.q || f.status || f.vehicle || f.from || f.to);
}

/** The patch of «Wyczyść filtry»: every filter out, the other parameters kept. */
export function clearFiltersPatch(keys: readonly string[]): Record<string, null> {
  return Object.fromEntries(keys.map((key) => [key, null]));
}

// ─── Claim detail ↔ list (§27.7.3, the §25.12 precedent) ────────────────

export const CARRIER_CLAIMS_PATH = '/carrier/claims';

/**
 * Only the «Wnioski» parameters of `search` (with or without «?»), non-empty,
 * in a fixed order — `''` or `?…`. Whatever else a URL carries stays behind.
 */
export function carrierClaimsListSearch(search: string): string {
  const source = new URLSearchParams(search);
  const out = new URLSearchParams();
  for (const key of CARRIER_CLAIMS_PARAMS) {
    const value = source.get(key);
    if (value != null && value.trim() !== '') out.set(key, value);
  }
  const qs = out.toString();
  return qs === '' ? '' : `?${qs}`;
}

/**
 * A claim's detail page carrying the list's filters (`nrZgl` like
 * «GWA/001/09/26» is one encoded path segment, as everywhere).
 */
export function carrierClaimDetailHref(nrZgl: string, listSearch = ''): string {
  return `${CARRIER_CLAIMS_PATH}/${encodeURIComponent(nrZgl)}${carrierClaimsListSearch(listSearch)}`;
}

/**
 * «Wstecz» of the detail: the list with the filters the detail was opened
 * with (its own query string); without them, the plain list.
 */
export function carrierClaimsListHref(detailSearch = ''): string {
  return `${CARRIER_CLAIMS_PATH}${carrierClaimsListSearch(detailSearch)}`;
}
