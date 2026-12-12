'use client';

// `useCarrierFleet` — the three per-carrier fleet lists (docs/14 §19.11.2,
// stage 5 of §19.11.13): Ciągniki, Naczepy, Kierowcy of ONE carrier, as
// `GET /{vehicles,trailers,drivers}?carrierId=…&limit=100`.
//
// One hook for every surface that shows them, so the cache is shared: the
// opiekun drill-down (`OpiekunCarrierDetailView` tabs), the «Flota» strip of
// the carrier card (`CarrierFleetStrip`, mounted in stage 7) and the fleet
// dialog (stage 6). The keys are the ones the opieka page has always used —
// `[...VEHICLES_KEY, 'list', { carrierId, limit: 100 }]` and so on — so a page
// that already loaded them opens the next surface without a new request, and
// every `VEHICLES_KEY` / `TRAILERS_KEY` / `DRIVERS_KEY` invalidation (mutations,
// live updates, docs/35) refreshes them all.
//
// Each list runs only with a carrier id, the host's `enabled` (the card: while
// open) AND the viewer's `<type>.read` (§19.11.9). Without the right there is
// no request (it would be a 403) and no button / tab. While `/auth/me` is still
// loading the right is unknown: the list waits for it and reports `isLoading`,
// so a host's skeleton does not flash an empty state in between.
//
// The pure part (keys, query functions, the gate, the derived counts) is
// exported for `useCarrierFleet.test.ts`.

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { DriverDto, TrailerDto, VehicleDto } from '@magguarantee/shared';

import { listDrivers } from '@/lib/api/drivers';
import type { Paginated } from '@/lib/api/query';
import { listTrailers } from '@/lib/api/trailers';
import { listVehicles } from '@/lib/api/vehicles';
import type { Permission } from '@/lib/auth/permissions';

import { useAuth } from './useAuth';
import { useCan } from './useCan';
import { DRIVERS_KEY } from './useDrivers';
import { TRAILERS_KEY } from './useTrailers';
import { VEHICLES_KEY } from './useVehicles';

/** The fleet types in the order of the strip and the dialog tabs (§19.11.2). */
export const CARRIER_FLEET_TYPES = ['vehicles', 'trailers', 'drivers'] as const;
export type CarrierFleetType = (typeof CARRIER_FLEET_TYPES)[number];

/** Page size of a per-carrier list; more rows → `overflow` («100+»). */
export const CARRIER_FLEET_LIMIT = 100;

/** The row type of each list. */
export interface CarrierFleetItems {
  vehicles: VehicleDto;
  trailers: TrailerDto;
  drivers: DriverDto;
}

/** The right that shows a type and lets its list run (§19.11.9). */
export const CARRIER_FLEET_READ = {
  vehicles: 'vehicles.read',
  trailers: 'trailers.read',
  drivers: 'drivers.read',
} as const satisfies Record<CarrierFleetType, Permission>;

const BASE_KEY = {
  vehicles: VEHICLES_KEY,
  trailers: TRAILERS_KEY,
  drivers: DRIVERS_KEY,
} as const satisfies Record<CarrierFleetType, readonly string[]>;

/**
 * The list key — unchanged from the opieka page: the resource key, `'list'`,
 * then the filters object `{ carrierId, limit }` exactly as `listX` receives
 * it (so `useVehicles({ carrierId, limit: 100 })` hits the same entry).
 */
export function carrierFleetListKey(type: CarrierFleetType, carrierId: string | undefined) {
  return [...BASE_KEY[type], 'list', { carrierId, limit: CARRIER_FLEET_LIMIT }] as const;
}

const FETCH_LIST: {
  [K in CarrierFleetType]: (carrierId: string | undefined) => Promise<Paginated<CarrierFleetItems[K]>>;
} = {
  vehicles: (carrierId) => listVehicles({ carrierId, limit: CARRIER_FLEET_LIMIT }),
  trailers: (carrierId) => listTrailers({ carrierId, limit: CARRIER_FLEET_LIMIT }),
  drivers: (carrierId) => listDrivers({ carrierId, limit: CARRIER_FLEET_LIMIT }),
};

/** `queryKey` + `queryFn` of one list (no `enabled` — the hook adds the gates). */
export function carrierFleetListQuery<K extends CarrierFleetType>(type: K, carrierId: string | undefined) {
  return {
    queryKey: carrierFleetListKey(type, carrierId),
    queryFn: () => FETCH_LIST[type](carrierId),
  };
}

/** One type of the fleet, as the strip, the tabs and the dialog read it. */
export interface CarrierFleetList<T> {
  /** The viewer holds `<type>.read`. `false` → no request, no button / tab. */
  canRead: boolean;
  /** The list query — `isError` / `error` / `refetch` for the host's states. */
  query: UseQueryResult<Paginated<T>, Error>;
  /**
   * The first page is on its way: `query.isLoading`, or the request waits only
   * for the viewer's rights (`/auth/me`) — use this, not `query.isLoading`, for
   * a skeleton.
   */
  isLoading: boolean;
  /** Rows of the list — `[]` until it loads. */
  items: T[];
  /** `items.length` — the number on the strip button / tab. */
  total: number;
  /** More rows than the page (`nextCursor !== null`) → «100+». */
  overflow: boolean;
}

export type CarrierFleet = { [K in CarrierFleetType]: CarrierFleetList<CarrierFleetItems[K]> };

const NO_ITEMS: never[] = [];

/** What the hook derives from a query — pure, for the test. */
export function carrierFleetCounts<T>(data: Paginated<T> | undefined): Pick<CarrierFleetList<T>, 'items' | 'total' | 'overflow'> {
  const items = data?.items ?? NO_ITEMS;
  return { items, total: items.length, overflow: data != null && data.nextCursor !== null };
}

/**
 * Whether a list may run: a carrier id, the host's `enabled`, the right. Also
 * whether it is only waiting for the right to be known (`/auth/me` loading —
 * `useCan` answers `false` until then).
 */
export function carrierFleetGate(input: {
  carrierId: string | undefined;
  enabled: boolean;
  canRead: boolean;
  rightsLoading: boolean;
}): { run: boolean; waitingForRights: boolean } {
  const wanted = input.enabled && Boolean(input.carrierId);
  return {
    run: wanted && input.canRead,
    waitingForRights: wanted && !input.canRead && input.rightsLoading,
  };
}

function useCarrierFleetList<K extends CarrierFleetType>(
  type: K,
  carrierId: string | undefined,
  enabled: boolean,
  rightsLoading: boolean,
): CarrierFleetList<CarrierFleetItems[K]> {
  const canRead = useCan(CARRIER_FLEET_READ[type]);
  const gate = carrierFleetGate({ carrierId, enabled, canRead, rightsLoading });
  const query = useQuery({
    ...carrierFleetListQuery(type, carrierId),
    enabled: gate.run,
  });
  return {
    canRead,
    query,
    isLoading: query.isLoading || gate.waitingForRights,
    ...carrierFleetCounts(query.data),
  };
}

/**
 * The three lists of one carrier. `enabled` (default `true`) is the host's own
 * gate — the carrier card passes `open`. A missing `carrierId` never runs a
 * list (an undefined filter would widen it to every record the viewer sees).
 */
export function useCarrierFleet(
  carrierId: string | null | undefined,
  opts: { enabled?: boolean } = {},
): CarrierFleet {
  const id = carrierId ?? undefined;
  const enabled = opts.enabled ?? true;
  const rightsLoading = useAuth().isLoading;
  return {
    vehicles: useCarrierFleetList('vehicles', id, enabled, rightsLoading),
    trailers: useCarrierFleetList('trailers', id, enabled, rightsLoading),
    drivers: useCarrierFleetList('drivers', id, enabled, rightsLoading),
  };
}
