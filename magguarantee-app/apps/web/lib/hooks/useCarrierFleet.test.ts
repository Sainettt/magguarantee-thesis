// docs/14 §19.11.2 (stage 5 of §19.11.13) — `useCarrierFleet`: the three
// per-carrier lists under the keys the opieka page has always used, so the
// carrier card's «Flota» strip, the fleet dialog and the opieka tabs share one
// cache entry per list.
//
// No DOM / React renderer in the web tests (vitest.config.ts): the pure part
// (keys, query functions, gate, counts) runs here against a real QueryClient;
// the `sources` block pins the hook's wiring and that the opieka page now goes
// through it with unchanged keys.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { QueryClient, hashKey } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listDrivers } from '@/lib/api/drivers';
import { listTrailers } from '@/lib/api/trailers';
import { listVehicles } from '@/lib/api/vehicles';

import {
  CARRIER_FLEET_LIMIT,
  CARRIER_FLEET_READ,
  CARRIER_FLEET_TYPES,
  carrierFleetCounts,
  carrierFleetGate,
  carrierFleetListKey,
  carrierFleetListQuery,
} from './useCarrierFleet';
import { DRIVERS_KEY } from './useDrivers';
import { TRAILERS_KEY } from './useTrailers';
import { VEHICLES_KEY } from './useVehicles';

const page = <T>(items: T[], nextCursor: string | null = null) => ({ items, nextCursor });

vi.mock('@/lib/api/vehicles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/vehicles')>()),
  listVehicles: vi.fn(async () => page([{ id: 'v1' }])),
}));
vi.mock('@/lib/api/trailers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/trailers')>()),
  listTrailers: vi.fn(async () => page([{ id: 't1' }, { id: 't2' }])),
}));
vi.mock('@/lib/api/drivers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/drivers')>()),
  listDrivers: vi.fn(async () => page([], 'cursor')),
}));

const CARRIER = 'carrier-1';

// The keys exactly as `OpiekunCarrierDetailView` built them before stage 5.
const OPIEKA_KEYS = {
  vehicles: (carrierId: string | undefined) => [...VEHICLES_KEY, 'list', { carrierId, limit: 100 }],
  trailers: (carrierId: string | undefined) => [...TRAILERS_KEY, 'list', { carrierId, limit: 100 }],
  drivers: (carrierId: string | undefined) => [...DRIVERS_KEY, 'list', { carrierId, limit: 100 }],
} as const;

const LIST_FN = { vehicles: listVehicles, trailers: listTrailers, drivers: listDrivers } as const;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('types, order, rights', () => {
  it('Ciągniki · Naczepy · Kierowcy (§19.11.2)', () => {
    expect(CARRIER_FLEET_TYPES).toEqual(['vehicles', 'trailers', 'drivers']);
  });

  it('each type is read with its own right (§19.11.9)', () => {
    expect(CARRIER_FLEET_READ).toEqual({
      vehicles: 'vehicles.read',
      trailers: 'trailers.read',
      drivers: 'drivers.read',
    });
  });

  it('the page is 100', () => {
    expect(CARRIER_FLEET_LIMIT).toBe(100);
  });
});

describe('carrierFleetListKey — the opieka keys, unchanged', () => {
  it.each(CARRIER_FLEET_TYPES)('%s: deep-equal and hash-equal to the old key', (type) => {
    for (const carrierId of [CARRIER, undefined]) {
      const key = carrierFleetListKey(type, carrierId);
      expect(key).toEqual(OPIEKA_KEYS[type](carrierId));
      expect(hashKey(key)).toBe(hashKey(OPIEKA_KEYS[type](carrierId)));
    }
  });

  it('the same entry as `useVehicles({ carrierId, limit: 100 })` (filter order does not matter)', () => {
    expect(hashKey(carrierFleetListKey('vehicles', CARRIER))).toBe(
      hashKey([...VEHICLES_KEY, 'list', { limit: 100, carrierId: CARRIER }]),
    );
  });

  it('types and carriers never share an entry', () => {
    const hashes = CARRIER_FLEET_TYPES.flatMap((type) => [
      hashKey(carrierFleetListKey(type, CARRIER)),
      hashKey(carrierFleetListKey(type, 'carrier-2')),
    ]);
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

describe('carrierFleetListQuery — the opieka query functions', () => {
  it.each(CARRIER_FLEET_TYPES)('%s: lists with { carrierId, limit: 100 }', async (type) => {
    await carrierFleetListQuery(type, CARRIER).queryFn();
    expect(LIST_FN[type]).toHaveBeenCalledTimes(1);
    expect(LIST_FN[type]).toHaveBeenCalledWith({ carrierId: CARRIER, limit: 100 });
    for (const other of CARRIER_FLEET_TYPES.filter((t) => t !== type)) {
      expect(LIST_FN[other]).not.toHaveBeenCalled();
    }
  });

  it('one cache: what the hook loads is what the opieka key reads, and resource invalidation reaches it', async () => {
    const qc = new QueryClient();
    for (const type of CARRIER_FLEET_TYPES) await qc.fetchQuery(carrierFleetListQuery(type, CARRIER));
    expect(qc.getQueryData(OPIEKA_KEYS.vehicles(CARRIER))).toEqual(page([{ id: 'v1' }]));
    expect(qc.getQueryData(OPIEKA_KEYS.trailers(CARRIER))).toEqual(page([{ id: 't1' }, { id: 't2' }]));
    expect(qc.getQueryData(OPIEKA_KEYS.drivers(CARRIER))).toEqual(page([], 'cursor'));

    // A second surface asking for the same list is served from the cache.
    await qc.ensureQueryData(carrierFleetListQuery('vehicles', CARRIER));
    expect(listVehicles).toHaveBeenCalledTimes(1);

    // Mutations / live updates invalidate by resource key (`VEHICLES_KEY` …).
    await qc.invalidateQueries({ queryKey: TRAILERS_KEY, refetchType: 'none' });
    expect(qc.getQueryState(carrierFleetListKey('trailers', CARRIER))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(carrierFleetListKey('vehicles', CARRIER))?.isInvalidated).toBe(false);
  });
});

describe('carrierFleetCounts — items, total, overflow', () => {
  it('no data yet: [] / 0 / no overflow', () => {
    expect(carrierFleetCounts(undefined)).toEqual({ items: [], total: 0, overflow: false });
  });

  it('total = items.length; overflow only with a next cursor', () => {
    expect(carrierFleetCounts(page(['a', 'b', 'c']))).toEqual({
      items: ['a', 'b', 'c'],
      total: 3,
      overflow: false,
    });
    expect(carrierFleetCounts(page(['a'], 'next'))).toMatchObject({ total: 1, overflow: true });
    expect(carrierFleetCounts(page([]))).toMatchObject({ total: 0, overflow: false });
  });

  it('the rows are the page items themselves; "no data" is one stable empty array', () => {
    const data = page(['a']);
    expect(carrierFleetCounts(data).items).toBe(data.items);
    expect(carrierFleetCounts(undefined).items).toBe(carrierFleetCounts(undefined).items);
  });
});

describe('carrierFleetGate — carrier id × host enabled × right', () => {
  const base = { carrierId: CARRIER, enabled: true, canRead: true, rightsLoading: false };

  it('runs with all three', () => {
    expect(carrierFleetGate(base)).toEqual({ run: true, waitingForRights: false });
  });

  it('never without a carrier id (an undefined filter would widen the list)', () => {
    expect(carrierFleetGate({ ...base, carrierId: undefined })).toEqual({ run: false, waitingForRights: false });
    expect(carrierFleetGate({ ...base, carrierId: '' })).toEqual({ run: false, waitingForRights: false });
    expect(
      carrierFleetGate({ ...base, carrierId: undefined, canRead: false, rightsLoading: true }),
    ).toEqual({ run: false, waitingForRights: false });
  });

  it('never while the host keeps it off (the card closed)', () => {
    expect(carrierFleetGate({ ...base, enabled: false })).toEqual({ run: false, waitingForRights: false });
    expect(
      carrierFleetGate({ ...base, enabled: false, canRead: false, rightsLoading: true }),
    ).toEqual({ run: false, waitingForRights: false });
  });

  it('never without the right — and that is final once /auth/me is in', () => {
    expect(carrierFleetGate({ ...base, canRead: false })).toEqual({ run: false, waitingForRights: false });
  });

  it('while /auth/me loads: no request yet, but the host shows loading', () => {
    expect(carrierFleetGate({ ...base, canRead: false, rightsLoading: true })).toEqual({
      run: false,
      waitingForRights: true,
    });
  });
});

// The hook and the opieka page cannot be rendered here — pin their wiring.
describe('sources', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  const HOOK = './useCarrierFleet.ts';
  const OPIEKA = '../../app/(employee)/employee/opieka/carriers/[login]/OpiekunCarrierDetailView.tsx';

  it('the key builds the old shape from the resource keys', () => {
    expect(read(HOOK)).toContain(
      "return [...BASE_KEY[type], 'list', { carrierId, limit: CARRIER_FLEET_LIMIT }] as const;",
    );
    expect(read(HOOK)).toMatch(
      /const BASE_KEY = \{\s*vehicles: VEHICLES_KEY,\s*trailers: TRAILERS_KEY,\s*drivers: DRIVERS_KEY,\s*\}/,
    );
  });

  it('each list: its right, the shared key + fn, the gate, rights-aware loading', () => {
    const src = read(HOOK);
    expect(src).toContain('const canRead = useCan(CARRIER_FLEET_READ[type]);');
    expect(src).toContain('const gate = carrierFleetGate({ carrierId, enabled, canRead, rightsLoading });');
    expect(src).toMatch(
      /useQuery\(\{\s*\.\.\.carrierFleetListQuery\(type, carrierId\),\s*enabled: gate\.run,\s*\}\)/,
    );
    expect(src).toContain('isLoading: query.isLoading || gate.waitingForRights,');
    expect(src).toContain('...carrierFleetCounts(query.data),');
  });

  it('the three lists in strip order; a null id is normalised to undefined (the old key)', () => {
    const src = read(HOOK);
    expect(src).toContain('const id = carrierId ?? undefined;');
    expect(src).toMatch(
      /vehicles: useCarrierFleetList\('vehicles', id, enabled, rightsLoading\),\s*trailers: useCarrierFleetList\('trailers', id, enabled, rightsLoading\),\s*drivers: useCarrierFleetList\('drivers', id, enabled, rightsLoading\),/,
    );
  });

  it('opieka: the lists come from useCarrierFleet(carrierId), no own list queries', () => {
    const src = read(OPIEKA);
    expect(src).toContain("import { useCarrierFleet } from '@/lib/hooks/useCarrierFleet';");
    expect(src).toContain('const carrierId = carrierStub?.carrierId;');
    expect(src).toContain('const fleet = useCarrierFleet(carrierId);');
    expect(src).not.toMatch(/\buseQuery\b/);
    expect(src).not.toMatch(/\blist(Vehicles|Trailers|Drivers)\b/);
    // The resource keys are no list keys here: since 2026-11-23 they are only
    // the edit relay's `resourceKey` (its refresh after a «Do uzupełnienia» save).
    const code = src.replace(/^import[^;]*;$/gm, '').replace(/\/\/.*$/gm, '');
    for (const key of ['VEHICLES_KEY', 'TRAILERS_KEY', 'DRIVERS_KEY']) {
      expect(code.match(new RegExp(`\\b${key}\\b`, 'g'))).toHaveLength(1);
      expect(code).toContain(`resourceKey: ${key},`);
    }
  });

  it.each(['vehicles', 'drivers', 'trailers'])('opieka %s tab: rows, loading and error from the hook', (type) => {
    const table = { vehicles: 'VehiclesTable', drivers: 'DriversTable', trailers: 'TrailersTable' }[type];
    expect(read(OPIEKA)).toMatch(
      new RegExp(
        `<${table}\\s+rows=\\{fleet\\.${type}\\.items\\}\\s+isLoading=\\{fleet\\.${type}\\.isLoading\\}\\s+` +
          `\\{\\.\\.\\.queryErrorProps\\(fleet\\.${type}\\.query\\)\\}`,
      ),
    );
  });

  it('opieka: the Kontrola deep link still reads the vehicles list (now the hook query)', () => {
    const src = read(OPIEKA);
    expect(src).toContain('const vehiclesQ = fleet.vehicles.query;');
    expect(src).toContain('vehiclesQ.data?.items.find((v) => v.id === deepLinkVehicleId)');
    expect(src).toContain('deepLinkActive && vehiclesQ.data !== undefined && listedDeepLinkVehicle === null');
  });

  it('opieka: «Wyjazdy» keeps its own carrier-id gate', () => {
    expect(read(OPIEKA)).toContain('const delegationsQ = useDelegations({ carrierId, limit: 100 }, { enabled });');
  });
});
