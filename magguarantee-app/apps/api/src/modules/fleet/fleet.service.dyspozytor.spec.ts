import { ForbiddenException } from '@nestjs/common';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import { CarriersRepository } from '../carriers/carriers.repository';
import { DriversRepository, type DriverRow } from '../drivers/drivers.repository';
import { TrailersRepository, type TrailerRow } from '../trailers/trailers.repository';
import {
  VehicleDelegationStatusRepository,
  type VehicleDelegationStatus,
} from '../vehicles/vehicle-delegation-status.repository';
import {
  VehiclesRepository,
  type VehicleListFilters,
  type VehicleRow,
} from '../vehicles/vehicles.repository';
import { FleetService } from './fleet.service';
import { makeAuthUser, withoutPermission } from '../../common/testing/make-auth-user';

// Anchor "now" — the delegation-driven lifecycle classifier measures CALENDAR
// days (Europe/Warsaw) from the idle anchor to this Warsaw "today"
// (2026-05-27). Vehicles are placed into buckets via a controlled
// delegation-status stub (`hasActiveDelegation` / `lastReturnAt`).
const NOW = new Date('2026-05-27T12:00:00.000Z');

/** `YYYY-MM-DD` → UTC-midnight Date (date-only convention for `lastReturnAt`). */
function U(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y as number, (m as number) - 1, d as number));
}

/** Empty dyspozytor/planista KPI strip (new delegation-driven shape). */
const ZERO_STATS = {
  liczbaAut: 0,
  aktywne: 0,
  bezWyjazdu: 0,
  stojace: 0,
  nieaktywne: 0,
  doUsuniecia: 0,
  wylaczone: 0,
  liczbaKierowcow: 0,
  liczbaNaczep: 0,
};

function makeAuth(
  role: AuthUser['role'],
  sub = 'dys-self',
  teamIds: readonly string[] = ['team-1'],
): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: 'actor',
    email: 'actor@example.com',
    name: 'Actor',
    mustChangePassword: false,
    teamIds,
  });
}

function makeVehicle(overrides: Partial<VehicleRow> = {}): VehicleRow {
  return {
    pendingFields: [],
    id: 'v-1',
    carrierId: 'c-1',
    plateNumber: 'PL0001',
    active: true,
    notes: null,
    certificateL: false,
    euro: 'VI',
    fuelCard: false,
    fuelCardNumber: null,
    fuelCardExpiry: null,
    fuelCardPin: null,
    type: 'STD',
    gb: null,
    it: null,
    fr: null,
    agreement: null,
    rateDe: null,
    rateUe: null,
    rateExport: null,
    rateImport: null,
    ratesPlusTolls: false,
    wasteAllowed: false,
    wasteCountries: [],
    adr: false,
    adrClasses: [],
    gpsDevice: { id: 'gps-default', number: 'TRK-DEFAULT', gpsId: null, status: 'uzywany' },
    sideNumber: null,
    lastDroveAt: null,
    plannerId: 'plan-1',
    planner: { id: 'plan-1', login: 'plan', name: 'Planner One', team: null },
    dispatchTeamId: 'team-1',
    dispatchTeam: {
      id: 'team-1',
      name: 'Zespół 1.1.13',
      active: true,
      dispatchers: [{ id: 'dys-self', login: 'dys', name: 'Dispatcher One' }],
    },
    carrier: { id: 'c-1', login: 'pwz1', name: 'Pwz One' },
    opiekun: null,
    attachments: [],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

function makeDriver(overrides: Partial<DriverRow> = {}): DriverRow {
  return {
    pendingFields: [],
    id: 'd-1',
    carrierId: 'c-1',
    loginSlug: 'jan-kowalski',
    firstName: 'Jan',
    lastName: 'Kowalski',
    phone: '111',
    phone2: null,
    email: null,
    idDocumentNumber: 'ABC123',
    licenseExpiry: null,
    notes: null,
    active: true,
    adr: false,
    nationality: 'PL',
    languages: ['PL'],
    adrClasses: [],
    carrier: { id: 'c-1', login: 'pwz1', name: 'Pwz One' },
    attachments: [],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

function makeTrailer(overrides: Partial<TrailerRow> = {}): TrailerRow {
  return {
    pendingFields: [],
    id: 't-1',
    carrierId: 'c-1',
    plateNumber: 'TR0001',
    active: true,
    trailerTypeId: 'tt-1',
    trailerType: { id: 'tt-1', name: 'Plandeka', shortCode: 'PL', active: true },
    belts: null,
    beltsCount: null,
    mats: null,
    matsCount: null,
    beams: null,
    beamsCount: null,
    innerLength: null,
    innerWidth: null,
    innerHeight: null,
    capacity: null,
    sideClearance: 0.6,
    liftingRoof: false,
    slidingRoof: false,
    edscha: null,
    palletBox: false,
    certXl: null,
    certXlValid: null,
    multilock: null,
    notes: null,
    carrier: { id: 'c-1', login: 'pwz1', name: 'Pwz One' },
    attachments: [],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

function stubVehiclesRepo(
  seed: VehicleRow[],
  captured?: { value?: VehicleListFilters },
): VehiclesRepository {
  return {
    list: jest.fn(async (filters: VehicleListFilters) => {
      if (captured) captured.value = filters;
      const teamIds = filters.dispatchTeamIds;
      if (teamIds !== undefined) {
        return seed.filter((v) => v.dispatchTeamId !== null && teamIds.includes(v.dispatchTeamId));
      }
      return [...seed];
    }),
  } as unknown as VehiclesRepository;
}

function stubDriversRepo(
  seed: DriverRow[],
  captured?: { value?: { carrierIds?: string[] } },
): DriversRepository {
  return {
    list: jest.fn(async (filters: { carrierIds?: string[] }) => {
      if (captured) captured.value = filters;
      if (filters.carrierIds) {
        return seed.filter((d) => filters.carrierIds!.includes(d.carrierId));
      }
      return [...seed];
    }),
  } as unknown as DriversRepository;
}

function stubTrailersRepo(
  seed: TrailerRow[],
  captured?: { value?: { carrierIds?: string[] } },
): TrailersRepository {
  return {
    list: jest.fn(async (filters: { carrierIds?: string[] }) => {
      if (captured) captured.value = filters;
      if (filters.carrierIds) {
        return seed.filter((t) => filters.carrierIds!.includes(t.carrierId));
      }
      return [...seed];
    }),
  } as unknown as TrailersRepository;
}

function noop<T>(): T {
  return {} as unknown as T;
}

/**
 * Delegation-status stub — returns `{ hasActiveDelegation, lastReturnAt }` per
 * vehicle id from a per-id config (default: no active delegation, never
 * returned). Drives the delegation-driven lifecycle classification.
 */
function stubDelegationStatusRepo(
  config: Record<string, Partial<VehicleDelegationStatus>> = {},
): VehicleDelegationStatusRepository {
  return {
    getByVehicleIds: jest.fn(async (ids: string[]) => {
      const map = new Map<string, VehicleDelegationStatus>();
      for (const id of ids) {
        const c = config[id];
        map.set(id, {
          hasActiveDelegation: c?.hasActiveDelegation ?? false,
          activeDelegation: c?.activeDelegation ?? null,
          lastReturnAt: c?.lastReturnAt ?? null,
        });
      }
      return map;
    }),
  } as unknown as VehicleDelegationStatusRepository;
}

function newSvc(opts: {
  vehicles: VehicleRow[];
  drivers?: DriverRow[];
  trailers?: TrailerRow[];
  delegation?: Record<string, Partial<VehicleDelegationStatus>>;
  capturedVehicles?: { value?: VehicleListFilters };
  capturedDrivers?: { value?: { carrierIds?: string[] } };
}) {
  return new FleetService(
    noop<CarriersRepository>(),
    stubVehiclesRepo(opts.vehicles, opts.capturedVehicles),
    stubDriversRepo(opts.drivers ?? [], opts.capturedDrivers),
    stubTrailersRepo(opts.trailers ?? []),
    noop<CarrierReadinessService>(),
    stubDelegationStatusRepo(opts.delegation ?? {}),
  );
}

beforeAll(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});
afterAll(() => {
  jest.useRealTimers();
});

describe('FleetService.getDyspozytorFleet — role gating', () => {
  it.each([
    'przewoznik',
    'opiekun',
    'planista',
    'eksport',
    'weryfikator',
    'pracownik',
  ] as const)('rejects role=%s with 403', async (role) => {
    const svc = newSvc({ vehicles: [] });
    await expect(
      svc.getDyspozytorFleet(makeAuth(role)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('is decided by panel.dyspozytor, not by the role: a dyspozytor without it gets 403', async () => {
    const svc = newSvc({ vehicles: [] });
    await expect(
      svc.getDyspozytorFleet(withoutPermission(makeAuth('dyspozytor'), 'panel.dyspozytor')),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('FleetService.getDyspozytorFleet — team scoping (Phase 11, T3)', () => {
  it('forwards dispatchTeamIds=user.teamIds and returns only the team vehicles', async () => {
    const captured: { value?: VehicleListFilters } = {};
    const svc = newSvc({
      vehicles: [
        makeVehicle({ id: 'v-mine', dispatchTeamId: 'team-1', carrierId: 'c-1' }),
        makeVehicle({ id: 'v-other', dispatchTeamId: 'team-2', carrierId: 'c-2' }),
      ],
      drivers: [
        makeDriver({ id: 'd-1', carrierId: 'c-1' }),
        makeDriver({ id: 'd-2', carrierId: 'c-2' }),
      ],
      capturedVehicles: captured,
    });
    const out = await svc.getDyspozytorFleet(
      makeAuth('dyspozytor', 'dys-self', ['team-1']),
    );
    expect(captured.value?.dispatchTeamIds).toEqual(['team-1']);
    expect(captured.value?.dispatchTeamId).toBeUndefined();
    expect(out.vehicles.map((v) => v.id)).toEqual(['v-mine']);
    expect(out.drivers.map((d) => d.id)).toEqual(['d-1']);
  });

  it('a dyspozytor in TWO teams sees the vehicles (and carriers) of both', async () => {
    const captured: { value?: VehicleListFilters } = {};
    const svc = newSvc({
      vehicles: [
        makeVehicle({ id: 'v-a', dispatchTeamId: 'team-1', carrierId: 'c-1' }),
        makeVehicle({ id: 'v-b', dispatchTeamId: 'team-2', carrierId: 'c-2' }),
        makeVehicle({ id: 'v-c', dispatchTeamId: 'team-3', carrierId: 'c-3' }),
        makeVehicle({ id: 'v-none', dispatchTeamId: null, carrierId: 'c-3' }),
      ],
      drivers: [
        makeDriver({ id: 'd-1', carrierId: 'c-1' }),
        makeDriver({ id: 'd-2', carrierId: 'c-2' }),
        makeDriver({ id: 'd-3', carrierId: 'c-3' }),
      ],
      capturedVehicles: captured,
    });
    const out = await svc.getDyspozytorFleet(
      makeAuth('dyspozytor', 'dys-self', ['team-1', 'team-2']),
    );
    expect(captured.value?.dispatchTeamIds).toEqual(['team-1', 'team-2']);
    expect(out.vehicles.map((v) => v.id).sort()).toEqual(['v-a', 'v-b']);
    expect(out.drivers.map((d) => d.id).sort()).toEqual(['d-1', 'd-2']);
    expect(out.stats.liczbaAut).toBe(2);
  });

  it('admin sees all vehicles (no dispatchTeamId scope)', async () => {
    const captured: { value?: VehicleListFilters } = {};
    const svc = newSvc({
      vehicles: [
        makeVehicle({ id: 'v-1', dispatchTeamId: 'team-a', carrierId: 'c-1' }),
        makeVehicle({ id: 'v-2', dispatchTeamId: 'team-b', carrierId: 'c-2' }),
      ],
      capturedVehicles: captured,
    });
    const out = await svc.getDyspozytorFleet(makeAuth('admin', 'admin-1'));
    expect(captured.value?.dispatchTeamId).toBeUndefined();
    expect(captured.value?.dispatchTeamIds).toBeUndefined();
    expect(out.vehicles).toHaveLength(2);
  });

  it('a dyspozytor with NO team gets an empty payload (no query, never "all")', async () => {
    const captured: { value?: VehicleListFilters } = {};
    const svc = newSvc({
      // Seed vehicles that WOULD be returned if the scope leaked to "all".
      vehicles: [
        makeVehicle({ id: 'v-x', dispatchTeamId: 'team-1', carrierId: 'c-1' }),
      ],
      drivers: [makeDriver({ id: 'd-1', carrierId: 'c-1' })],
      capturedVehicles: captured,
    });
    const out = await svc.getDyspozytorFleet(
      makeAuth('dyspozytor', 'dys-noteam', []),
    );
    expect(out.vehicles).toEqual([]);
    expect(out.drivers).toEqual([]);
    expect(out.trailers).toEqual([]);
    expect(out.stojaceList).toEqual([]);
    expect(out.stats).toEqual(ZERO_STATS);
    // Early return — no vehicle query was issued.
    expect(captured.value).toBeUndefined();
  });

  it('returns empty payload + zeroed stats when the team has no vehicles', async () => {
    const svc = newSvc({
      vehicles: [
        makeVehicle({ id: 'v-other', dispatchTeamId: 'team-other', carrierId: 'c-1' }),
      ],
      drivers: [makeDriver({ id: 'd-1', carrierId: 'c-1' })],
    });
    const out = await svc.getDyspozytorFleet(
      makeAuth('dyspozytor', 'dys-self', ['team-empty']),
    );
    expect(out.vehicles).toEqual([]);
    expect(out.drivers).toEqual([]);
    expect(out.trailers).toEqual([]);
    expect(out.stojaceList).toEqual([]);
    expect(out.stats).toEqual(ZERO_STATS);
  });
});

describe('FleetService.getDyspozytorFleet — stats buckets (delegation-driven)', () => {
  it('classifies every lifecycle bucket (aktywne/bezWyjazdu/stojace/nieaktywne/doUsuniecia/wylaczone)', async () => {
    const svc = newSvc({
      vehicles: [
        // aktywne: active + active delegation
        makeVehicle({ id: 'v-a1', active: true }),
        // bezWyjazdu: active, no delegation, never returned
        makeVehicle({ id: 'v-b1', active: true }),
        // stojace: active, no delegation, returned 10 days ago
        makeVehicle({ id: 'v-s1', active: true }),
        // nieaktywne: active, no delegation, returned 20 days ago
        makeVehicle({ id: 'v-i1', active: true }),
        // doUsuniecia: active, no delegation, returned 40 days ago
        makeVehicle({ id: 'v-d1', active: true }),
        // wylaczone: manually deactivated (delegation state irrelevant)
        makeVehicle({ id: 'v-w1', active: false }),
      ],
      delegation: {
        'v-a1': { hasActiveDelegation: true },
        'v-s1': { lastReturnAt: U('2026-05-17') }, // 10 days
        'v-i1': { lastReturnAt: U('2026-05-07') }, // 20 days
        'v-d1': { lastReturnAt: U('2026-04-17') }, // 40 days
      },
      drivers: [makeDriver({ id: 'd-1' }), makeDriver({ id: 'd-2' })],
      trailers: [makeTrailer({ id: 't-1' })],
    });
    const out = await svc.getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.stats).toEqual({
      liczbaAut: 6,
      aktywne: 1,
      bezWyjazdu: 1,
      stojace: 1,
      nieaktywne: 1,
      doUsuniecia: 1,
      wylaczone: 1,
      liczbaKierowcow: 2,
      liczbaNaczep: 1,
    });
    // Invariant: the six lifecycle buckets partition liczbaAut.
    expect(
      out.stats.aktywne +
        out.stats.bezWyjazdu +
        out.stats.stojace +
        out.stats.nieaktywne +
        out.stats.doUsuniecia +
        out.stats.wylaczone,
    ).toBe(out.stats.liczbaAut);
    // The never-returned truck is not «needs attention».
    expect(out.stojaceList.map((r) => r.status).sort()).toEqual(['do_usuniecia', 'nieaktywna']);
  });

  it('the 14→15-day boundary flips stojace→nieaktywne', async () => {
    const svc = newSvc({
      vehicles: [
        makeVehicle({ id: 'v-14', active: true }),
        makeVehicle({ id: 'v-15', active: true }),
      ],
      delegation: {
        'v-14': { lastReturnAt: U('2026-05-13') }, // exactly 14 days → stojace
        'v-15': { lastReturnAt: U('2026-05-12') }, // 15 days → nieaktywne
      },
    });
    const out = await svc.getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.stats.stojace).toBe(1);
    expect(out.stats.nieaktywne).toBe(1);
    expect(out.stats.doUsuniecia).toBe(0);
  });

  it('an active vehicle with an active delegation is aktywne, never in stojaceList', async () => {
    const svc = newSvc({
      vehicles: [makeVehicle({ id: 'v-busy', active: true })],
      delegation: { 'v-busy': { hasActiveDelegation: true } },
    });
    const out = await svc.getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.stats.aktywne).toBe(1);
    expect(out.stats.stojace).toBe(0);
    expect(out.stojaceList).toEqual([]);
  });

  // 2026-11-12 — the idle clock starts at the FIRST zjechał, never at
  // `createdAt`: a truck added long ago that never drove is bezWyjazdu.
  it('a never-returned vehicle created long ago is bezWyjazdu — not doUsuniecia, not in stojaceList', async () => {
    const svc = newSvc({
      // Default fixture createdAt = 2026-01-01 → ~146 days before NOW.
      vehicles: [makeVehicle({ id: 'v-new', active: true })],
    });
    const out = await svc.getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.stats).toEqual({ ...ZERO_STATS, liczbaAut: 1, bezWyjazdu: 1 });
    expect(out.stojaceList).toEqual([]);
    expect(out.vehicles[0]).toMatchObject({ lifecycleStatus: 'bez_wyjazdu', daysSinceReturn: null });
  });
});

describe('FleetService.getDyspozytorFleet — stojaceList shape', () => {
  it('surfaces nieaktywna/do_usuniecia vehicles with status + daysSinceReturn + side number', async () => {
    const svc = newSvc({
      vehicles: [
        makeVehicle({
          id: 'v-i1',
          active: true,
          plateNumber: 'PL-IDLE',
          sideNumber: '117',
          carrier: { id: 'c-1', login: 'pwz-idle', name: 'Pwz Idle' },
          planner: { id: 'plan-1', login: 'plan', name: 'Anna Planista', team: null },
        }),
      ],
      delegation: { 'v-i1': { lastReturnAt: U('2026-05-07') } }, // 20 days
    });
    const out = await svc.getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.stojaceList).toEqual([
      {
        plateNumber: 'PL-IDLE',
        // docs/32 — the side number rides beside the plate.
        sideNumber: '117',
        carrierLogin: 'pwz-idle',
        status: 'nieaktywna',
        daysSinceReturn: 20,
        plannerName: 'Anna Planista',
      },
    ]);
  });

  it('plannerName is null when no planner relation is loaded; do_usuniecia surfaces', async () => {
    const svc = newSvc({
      vehicles: [
        makeVehicle({
          id: 'v-d2',
          active: true,
          plannerId: null,
          planner: null,
        }),
      ],
      delegation: { 'v-d2': { lastReturnAt: U('2026-04-17') } }, // 40 days
    });
    const out = await svc.getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.stojaceList[0]?.plannerName).toBeNull();
    expect(out.stojaceList[0]?.status).toBe('do_usuniecia');
    expect(out.stojaceList[0]?.daysSinceReturn).toBe(40);
  });

  it('stojace (0–14d) and wylaczone vehicles never surface in stojaceList', async () => {
    const svc = newSvc({
      vehicles: [
        makeVehicle({ id: 'v-ok', active: true }),
        makeVehicle({ id: 'v-off', active: false }),
      ],
      delegation: {
        'v-ok': { lastReturnAt: U('2026-05-20') }, // 7 days → stojace
      },
    });
    const out = await svc.getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.stojaceList).toEqual([]);
    expect(out.stats.stojace).toBe(1);
    expect(out.stats.wylaczone).toBe(1);
  });
});

// docs/36 decision 15 — the four vehicle rates left NULL by the import are
// pendable, but they are pricing: the slim row never carries a rate, and the
// rate KEYS of `pendingFields` reach only a viewer with `vehicles.rates.read`.
describe('FleetService.getDyspozytorFleet — «Do uzupełnienia» marks without pricing', () => {
  const RATES = ['rateDe', 'rateUe', 'rateExport', 'rateImport'];

  function svcWithMarks() {
    return newSvc({
      vehicles: [
        makeVehicle({ id: 'v-1', pendingFields: ['certificateL', ...RATES] }),
        makeVehicle({ id: 'v-2', plateNumber: 'PL0002', pendingFields: [...RATES] }),
      ],
      drivers: [makeDriver({ id: 'd-1', pendingFields: ['phone', 'licenseExpiry'] })],
    });
  }

  it('the dyspozytor (no vehicles.rates.read) gets the vehicle marks without the rate keys', async () => {
    const out = await svcWithMarks().getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.vehicles.map((v) => v.pendingFields)).toEqual([['certificateL'], []]);
    // The slim row never carries a rate value for anyone (§6.4.2).
    expect(out.vehicles[0]).not.toHaveProperty('rateDe');
  });

  it('a driver licenseExpiry mark is not pricing — the dyspozytor keeps it', async () => {
    const out = await svcWithMarks().getDyspozytorFleet(makeAuth('dyspozytor', 'dys-self'));
    expect(out.drivers[0]?.pendingFields).toEqual(['phone', 'licenseExpiry']);
  });

  it('admin (vehicles.rates.read) keeps the rate keys', async () => {
    const out = await svcWithMarks().getDyspozytorFleet(makeAuth('admin', 'adm'));
    expect(out.vehicles.map((v) => v.pendingFields)).toEqual([['certificateL', ...RATES], RATES]);
  });

  it('decided by the capability: admin without vehicles.rates.read loses them too', async () => {
    const out = await svcWithMarks().getDyspozytorFleet(
      withoutPermission(makeAuth('admin', 'adm'), 'vehicles.rates.read'),
    );
    expect(out.vehicles.map((v) => v.pendingFields)).toEqual([['certificateL'], []]);
  });
});
