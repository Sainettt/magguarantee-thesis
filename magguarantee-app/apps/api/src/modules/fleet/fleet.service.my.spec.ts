// `GET /fleet/my` (carrier) — stage A «Machine without a planista and a team»
// (user decisions 3, 2026-11-13; docs/14 §7.9.22 C): every vehicle row
// carries `awaitingAssignment` (no planista OR no team; an inactive team does
// not count), and for such a row the carrier gets `dispatchTeam: null` — the
// payload must not tell him which of the two is missing.

import { ForbiddenException } from '@nestjs/common';

import type { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type { DriverRow, DriversRepository } from '../drivers/drivers.repository';
import type { TrailerRow, TrailersRepository } from '../trailers/trailers.repository';
import type { VehicleDelegationStatusRepository } from '../vehicles/vehicle-delegation-status.repository';
import type { VehicleRow, VehiclesRepository } from '../vehicles/vehicles.repository';
import { FleetService } from './fleet.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';

const NOW = new Date('2026-11-13T09:00:00.000Z');
const TEAM = { id: 't-1', name: '1.2.2', active: true, dispatchers: [] };
const PLANNER = { id: 'p-1', login: 'plan', name: 'Plan', team: null };

function makeVehicle(overrides: Partial<VehicleRow> = {}): VehicleRow {
  return {
    pendingFields: [],
    id: 'v-1',
    carrierId: 'c-1',
    plateNumber: 'WGM1234',
    active: true,
    notes: null,
    certificateL: true,
    euro: 'VI',
    fuelCard: false,
    fuelCardNumber: null,
    fuelCardExpiry: null,
    fuelCardPin: null,
    type: 'STD',
    gb: true,
    it: true,
    fr: false,
    agreement: null,
    rateDe: 0.5,
    rateUe: 0.5,
    rateExport: 0.5,
    rateImport: 0.5,
    ratesPlusTolls: false,
    wasteAllowed: false,
    wasteCountries: [],
    adr: false,
    adrClasses: [],
    gpsDevice: null,
    sideNumber: '117',
    lastDroveAt: null,
    plannerId: PLANNER.id,
    planner: PLANNER,
    dispatchTeamId: TEAM.id,
    dispatchTeam: TEAM,
    carrier: { id: 'c-1', login: 'pwz', name: 'Pwz' },
    opiekun: null,
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function newSvc(vehicles: VehicleRow[]): FleetService {
  const list = <T>(rows: T[]) => ({ list: jest.fn(async () => rows) });
  return new FleetService(
    { findIdByUserId: jest.fn(async (userId: string) => (userId === 'u-carrier' ? 'c-1' : null)) } as unknown as CarriersRepository,
    list(vehicles) as unknown as VehiclesRepository,
    list([]) as unknown as DriversRepository,
    list([]) as unknown as TrailersRepository,
    {} as CarrierReadinessService,
    {
      getByVehicleIds: jest.fn(async () => new Map()),
    } as unknown as VehicleDelegationStatusRepository,
  );
}

const CARRIER = makeAuthUser('przewoznik', { sub: 'u-carrier' });

describe('FleetService.getMyFleet — awaitingAssignment (stage A)', () => {
  it('an assigned vehicle: not awaiting, its team as is', async () => {
    const out = await newSvc([makeVehicle()]).getMyFleet(CARRIER);
    expect(out.vehicles[0]).toMatchObject({ awaitingAssignment: false, dispatchTeam: TEAM });
  });

  it('an INACTIVE team is still a team — not awaiting', async () => {
    const inactive = { ...TEAM, active: false };
    const out = await newSvc([makeVehicle({ dispatchTeam: inactive })]).getMyFleet(CARRIER);
    expect(out.vehicles[0]).toMatchObject({ awaitingAssignment: false, dispatchTeam: inactive });
  });

  it.each([
    ['no planista (team set)', { plannerId: null, planner: null }],
    ['no team', { dispatchTeamId: null, dispatchTeam: null }],
    ['neither', { plannerId: null, planner: null, dispatchTeamId: null, dispatchTeam: null }],
  ])('%s → awaiting, and the row does not reveal which (dispatchTeam null)', async (_label, row) => {
    const out = await newSvc([makeVehicle(row)]).getMyFleet(CARRIER);
    expect(out.vehicles[0]).toMatchObject({ awaitingAssignment: true, dispatchTeam: null });
    expect(out.vehicles[0]).not.toHaveProperty('plannerId');
    expect(out.vehicles[0]).not.toHaveProperty('planner');
  });

  it('only the carrier reaches it', async () => {
    await expect(newSvc([]).getMyFleet(makeAuthUser('opiekun', { sub: 'op-1' }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

// docs/36 decision 11 — the carrier never sees the «Do uzupełnienia» marks on
// `/fleet/my` (he is told to contact the opiekun instead).
describe('FleetService.getMyFleet — «Do uzupełnienia» hidden from the carrier', () => {
  it('every vehicle / driver / trailer row answers pendingFields: []', async () => {
    const list = <T>(rows: T[]) => ({ list: jest.fn(async () => rows) });
    const driver = {
      id: 'd-1',
      firstName: 'Jan',
      lastName: 'Kowalski',
      phone: '',
      active: true,
      licenseExpiry: null,
      languages: [],
      adrClasses: [],
      pendingFields: ['phone', 'languages'],
    } as unknown as DriverRow;
    const trailer = {
      id: 't-1',
      plateNumber: 'NA0001',
      active: true,
      trailerTypeId: 'tt-1',
      trailerType: { id: 'tt-1', name: 'STD', shortCode: null, active: true },
      sideClearance: 0,
      pendingFields: ['trailerTypeId', 'sideClearance'],
    } as unknown as TrailerRow;
    const svc = new FleetService(
      { findIdByUserId: jest.fn(async (userId: string) => (userId === 'u-carrier' ? 'c-1' : null)) } as unknown as CarriersRepository,
      list([makeVehicle({ pendingFields: ['certificateL', 'type', 'rateDe'] })]) as unknown as VehiclesRepository,
      list([driver]) as unknown as DriversRepository,
      list([trailer]) as unknown as TrailersRepository,
      {} as CarrierReadinessService,
      {
        getByVehicleIds: jest.fn(async () => new Map()),
      } as unknown as VehicleDelegationStatusRepository,
    );
    const out = await svc.getMyFleet(CARRIER);
    expect(out.vehicles.map((v) => v.pendingFields)).toEqual([[]]);
    expect(out.drivers.map((d) => d.pendingFields)).toEqual([[]]);
    expect(out.trailers.map((t) => t.pendingFields)).toEqual([[]]);
    // The rows themselves are still there — only the marks are blanked.
    expect(out.drivers[0]?.id).toBe('d-1');
    expect(out.trailers[0]?.id).toBe('t-1');
    // docs/37 decisions 7, 12 — the flag survives the blanking (computed from
    // the FULL marks, the rate key included); no key ever reaches the carrier.
    expect(out.vehicles.map((v) => v.departureBlocked)).toEqual([true]);
    expect(out.drivers.map((d) => d.departureBlocked)).toEqual([true]);
    expect(out.trailers.map((t) => t.departureBlocked)).toEqual([true]);
    // The slim row has no rate field, so the rate KEY is the only way «rateDe» could leak.
    expect(JSON.stringify(out)).not.toContain('rateDe');
  });

  it('departureBlocked: a rate key alone blocks too, a clean record does not (docs/37 decision 7)', async () => {
    const list = <T>(rows: T[]) => ({ list: jest.fn(async () => rows) });
    const svc = new FleetService(
      { findIdByUserId: jest.fn(async (userId: string) => (userId === 'u-carrier' ? 'c-1' : null)) } as unknown as CarriersRepository,
      list([
        makeVehicle({ id: 'v-rate', pendingFields: ['rateDe'] }),
        makeVehicle({ id: 'v-gps', pendingFields: ['gpsAgreementScan'] }),
        makeVehicle({ id: 'v-clean', pendingFields: [] }),
      ]) as unknown as VehiclesRepository,
      list([]) as unknown as DriversRepository,
      list([]) as unknown as TrailersRepository,
      {} as CarrierReadinessService,
      {
        getByVehicleIds: jest.fn(async () => new Map()),
      } as unknown as VehicleDelegationStatusRepository,
    );
    const out = await svc.getMyFleet(CARRIER);
    expect(out.vehicles.map((v) => [v.id, v.departureBlocked, v.pendingFields])).toEqual([
      ['v-rate', true, []],
      ['v-gps', true, []],
      ['v-clean', false, []],
    ]);
  });
});

// 2026-11-23 — «Certyfikat XL» three states: the carrier's own trailer row
// carries `certXlValid` («Jest, ważny» / «Jest, nieważny»; null under «Brak»).
describe('FleetService.getMyFleet — certXlValid reaches the carrier', () => {
  it.each([
    [true, true],
    [true, false],
    [false, null],
  ])('certXl %p / certXlValid %p are passed through', async (certXl, certXlValid) => {
    const list = <T>(rows: T[]) => ({ list: jest.fn(async () => rows) });
    const trailer = {
      id: 't-1',
      plateNumber: 'NA0001',
      active: true,
      trailerTypeId: 'tt-1',
      trailerType: { id: 'tt-1', name: 'STD', shortCode: null, active: true },
      sideClearance: 0,
      certXl,
      certXlValid,
      pendingFields: [],
    } as unknown as TrailerRow;
    const svc = new FleetService(
      { findIdByUserId: jest.fn(async (userId: string) => (userId === 'u-carrier' ? 'c-1' : null)) } as unknown as CarriersRepository,
      list([]) as unknown as VehiclesRepository,
      list([]) as unknown as DriversRepository,
      list([trailer]) as unknown as TrailersRepository,
      {} as CarrierReadinessService,
      { getByVehicleIds: jest.fn(async () => new Map()) } as unknown as VehicleDelegationStatusRepository,
    );
    const out = await svc.getMyFleet(CARRIER);
    expect(out.trailers[0]).toMatchObject({ certXl, certXlValid });
  });
});

// docs/39 §2 bug B (2026-11-24) — the carrier is resolved by `userId` (the
// JWT sub), not by scanning the first 200 rows of the newest-first carrier
// list: an old carrier on a prod with > 200 carriers keeps his fleet.
describe('FleetService.getMyFleet — carrier profile lookup (docs/39 §2)', () => {
  function svcWith(carrierIdForUser: string | null) {
    const findIdByUserId = jest.fn(async (userId: string) =>
      userId === 'u-carrier' ? carrierIdForUser : null,
    );
    // The first page of a > 200-carrier prod (newest first) — ours is not on
    // it. A lookup that still scanned `list` would answer «Brak profilu».
    const carriersList = jest.fn(async () =>
      Array.from({ length: 200 }, (_, i) => ({ id: `c-new-${i}`, userId: `u-new-${i}` })),
    );
    const vehiclesList = jest.fn(async () => [makeVehicle({ carrierId: 'c-old' })]);
    const driversList = jest.fn(async () => []);
    const trailersList = jest.fn(async () => []);
    const svc = new FleetService(
      { findIdByUserId, list: carriersList } as unknown as CarriersRepository,
      { list: vehiclesList } as unknown as VehiclesRepository,
      { list: driversList } as unknown as DriversRepository,
      { list: trailersList } as unknown as TrailersRepository,
      {} as CarrierReadinessService,
      { getByVehicleIds: jest.fn(async () => new Map()) } as unknown as VehicleDelegationStatusRepository,
    );
    return { svc, findIdByUserId, carriersList, vehiclesList, driversList, trailersList };
  }

  it('an old carrier (not on the first list page) resolves and gets his own fleet', async () => {
    const { svc, findIdByUserId, carriersList, vehiclesList, driversList, trailersList } =
      svcWith('c-old');
    const out = await svc.getMyFleet(CARRIER);
    expect(findIdByUserId).toHaveBeenCalledWith('u-carrier');
    expect(carriersList).not.toHaveBeenCalled();
    for (const list of [vehiclesList, driversList, trailersList]) {
      expect(list).toHaveBeenCalledWith(expect.objectContaining({ carrierId: 'c-old' }));
    }
    expect(out.vehicles).toHaveLength(1);
  });

  it('no live carrier for the user → 403 «Brak profilu przewoźnika», no fleet read', async () => {
    const { svc, vehiclesList } = svcWith(null);
    const err = await svc.getMyFleet(CARRIER).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).message).toBe('Brak profilu przewoźnika');
    expect(vehiclesList).not.toHaveBeenCalled();
  });
});
