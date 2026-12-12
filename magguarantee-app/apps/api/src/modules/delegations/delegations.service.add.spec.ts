import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  CARRIER_NOT_READY_CODE,
  DELEGATION_RECORD_UNAVAILABLE_CODE,
  DELEGATION_RECORD_UNAVAILABLE_MESSAGE,
  VEHICLE_AWAITING_ASSIGNMENT_CODE,
  VEHICLE_AWAITING_ASSIGNMENT_MESSAGE,
  type DelegationStatus,
  type SubmitDelegationDto,
} from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import {
  CarrierReadinessService,
  type CarrierReadiness,
} from '../carriers/carrier-readiness.service';
import { CarriersRepository } from '../carriers/carriers.repository';
import { DriversRepository } from '../drivers/drivers.repository';
import type { GuaranteeWatchdogService } from '../guarantee-watchdog/guarantee-watchdog.service';
import { TrailersRepository } from '../trailers/trailers.repository';
import { VehiclesRepository } from '../vehicles/vehicles.repository';
import {
  DelegationsRepository,
  type DelegationRow,
} from './delegations.repository';
import { DelegationsService } from './delegations.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';

const CARRIER_ID = 'carrier-1';
const CARRIER_USER = 'user-1';
const VEHICLE_ID = 'veh-1';
const VEHICLE_PLANNER = 'plan-1';
const VEHICLE_TEAM = 'team-1';

function authCarrier(): AuthUser {
  return makeAuthUser('przewoznik', {
    sub: CARRIER_USER,
    login: 'pwz',
    email: 'pwz@example.com',
    name: 'Carrier',
    mustChangePassword: false,
  });
}

function submitDto(): SubmitDelegationDto {
  return {
    vehicleId: VEHICLE_ID,
    trailerId: 'trl-1',
    driverId: 'drv-1',
    departureAt: '2026-06-01T08:00:00.000Z',
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: '2026-06-05',
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    comment: undefined,
  } as SubmitDelegationDto;
}

function readyState(): CarrierReadiness {
  return {
    hasVehicle: true,
    hasTrailer: true,
    hasDriver: true,
    incompleteFleet: false,
    pendingData: false,
    pendingFleet: false,
    ready: true,
  };
}

/**
 * Minimal active-delegation row for the conflict lookup. Only the fields the
 * guard reads (`status`, `departureAt`) need realistic values; the rest are
 * filled so the shape type-checks as a `DelegationRow`.
 */
function activeRow(
  status: DelegationStatus,
  departureAt = new Date('2026-05-20T07:00:00.000Z'),
): DelegationRow {
  return {
    id: 'deleg-active',
    vehicleId: VEHICLE_ID,
    vehicle: null,
    plannerId: null,
    planner: null,
    trailerId: 'trl-1',
    trailer: null,
    driverId: 'drv-1',
    driver: null,
    carrierId: CARRIER_ID,
    carrier: null,
    driverNameSnapshot: null,
    driverPhoneSnapshot: null,
    departureAt,
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: new Date('2026-05-25T00:00:00.000Z'),
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status,
    actualDepartureAt: null,
    actualReturnAt: null,
    reportedById: CARRIER_USER,
    reportedBy: null,
    reportedAt: new Date('2026-05-19T00:00:00.000Z'),
    verifiedById: null,
    verifiedBy: null,
    verifiedAt: null,
    readyById: null,
    readyBy: null,
    readyAt: null,
    spedOrderNumber: null,
    notes: null,
    claimId: null,
    cancelledAt: null,
    cancelledById: null,
    cancelledBy: null,
    cancelReason: null,
    restoredAt: null,
    restoredById: null,
    restoredBy: null,
    gpsDeviceNumberAtDeparture: null,
    agreementEffectiveAtDeparture: null,
    carrierDocsCompleteAtDeparture: null,
    breakAnchorAt: null,
    breakDeadlineAt: null,
    lateNotice: false,
    createdAt: new Date('2026-05-19T00:00:00.000Z'),
    updatedAt: new Date('2026-05-19T00:00:00.000Z'),
    deletedAt: null,
  };
}

/**
 * Builds a DelegationsService whose delegations-repo `findActiveByVehicle`
 * returns `conflict` (the existing active outing, or `null` when the vehicle is
 * free). `create` records the persisted row so the "no row on 409" assertion
 * can be made. Mirrors the positional-fake convention in
 * `delegations.service.spec.ts`.
 */
function makeService(
  conflict: DelegationRow | null,
  guaranteeWatchdog?: GuaranteeWatchdogService,
  opts: {
    vehicle?: Record<string, unknown>;
    trailer?: Record<string, unknown>;
    driver?: Record<string, unknown>;
    readiness?: Partial<CarrierReadiness>;
    /** What `findIdByUserId(CARRIER_USER)` resolves to; omitted = CARRIER_ID. */
    carrierId?: string | null;
    /** Active outing that already holds the submitted trailer / driver. */
    trailerConflict?: DelegationRow;
    driverConflict?: DelegationRow;
  } = {},
) {
  const createSpy = jest.fn(async (data: Record<string, unknown>) => ({
    id: 'deleg-new',
    ...data,
    vehicle: null,
    trailer: null,
    driver: null,
    carrier: null,
    reportedBy: null,
    verifiedBy: null,
    verifiedById: null,
    verifiedAt: null,
    readyById: null,
    readyBy: null,
    readyAt: null,
    actualDepartureAt: null,
    actualReturnAt: null,
    status: 'zgloszony',
    reportedAt: new Date('2026-05-29T00:00:00.000Z'),
    createdAt: new Date('2026-05-29T00:00:00.000Z'),
    updatedAt: new Date('2026-05-29T00:00:00.000Z'),
    deletedAt: null,
  }));

  const findActiveSpy = jest.fn(
    async (vehicleId: string): Promise<DelegationRow | null> =>
      conflict && conflict.vehicleId === vehicleId ? conflict : null,
  );

  const findActiveTrailerSpy = jest.fn(
    async (trailerId: string): Promise<DelegationRow | null> =>
      opts.trailerConflict?.trailerId === trailerId ? opts.trailerConflict : null,
  );
  const findActiveDriverSpy = jest.fn(
    async (driverId: string): Promise<DelegationRow | null> =>
      opts.driverConflict?.driverId === driverId ? opts.driverConflict : null,
  );

  const delegations = {
    create: createSpy,
    findActiveByVehicle: findActiveSpy,
    findActiveByTrailer: findActiveTrailerSpy,
    findActiveByDriver: findActiveDriverSpy,
    // docs/33 §4.5 — no AppConfig rows → the shared 48 h default.
    findAppConfigValues: jest.fn(async () => new Map<string, string>()),
  } as unknown as DelegationsRepository;

  // «My carrier» is resolved by `userId`, never by scanning `list`. The `list`
  // spy stands for the first page of a prod with > 200 carriers (newest first,
  // ours not on it) — a lookup that still consulted it would miss the carrier.
  const carrierId = opts.carrierId === undefined ? CARRIER_ID : opts.carrierId;
  const carriersFindIdByUserId = jest.fn(async (userId: string) =>
    userId === CARRIER_USER ? carrierId : null,
  );
  const carriersList = jest.fn(async () =>
    Array.from({ length: 200 }, (_, i) => ({ id: `carrier-new-${i}`, userId: `user-new-${i}` })),
  );
  const carriers = {
    findIdByUserId: carriersFindIdByUserId,
    list: carriersList,
  } as unknown as CarriersRepository;

  const vehicles = {
    findById: jest.fn(async () => ({
      id: VEHICLE_ID,
      carrierId: CARRIER_ID,
      plateNumber: 'PL123',
      active: true,
      // docs/29 — the vehicle's current planista, stamped onto the new trip.
      plannerId: VEHICLE_PLANNER,
      // Stage A (2026-11-13) — a wyjazd needs a planista AND a team.
      dispatchTeamId: VEHICLE_TEAM,
      pendingFields: [],
      ...opts.vehicle,
    })),
  } as unknown as VehiclesRepository;

  const drivers = {
    findById: jest.fn(async () => ({
      id: 'drv-1',
      carrierId: CARRIER_ID,
      firstName: 'Jan',
      lastName: 'Kowalski',
      phone: '111',
      active: true,
      pendingFields: [],
      ...opts.driver,
    })),
  } as unknown as DriversRepository;

  const trailerFindById = jest.fn(async () => ({
    id: 'trl-1',
    carrierId: CARRIER_ID,
    plateNumber: 'TR1',
    active: true,
    pendingFields: [],
    ...opts.trailer,
  }));
  const trailers = {
    findById: trailerFindById,
  } as unknown as TrailersRepository;

  const readinessSvc = {
    forCarrier: jest.fn(async () => ({ ...readyState(), ...opts.readiness })),
  } as unknown as CarrierReadinessService;

  const service = new DelegationsService(
    delegations,
    carriers,
    vehicles,
    drivers,
    trailers,
    readinessSvc,
    undefined,
    undefined,
    undefined,
    undefined,
    guaranteeWatchdog,
  );
  return {
    service,
    createSpy,
    findActiveSpy,
    findActiveTrailerSpy,
    findActiveDriverSpy,
    trailerFindById,
    carriersFindIdByUserId,
    carriersList,
  };
}

/** Asserts the promise rejects with a 409 ConflictException naming the outing. */
async function expectActiveTripConflict(promise: Promise<unknown>) {
  await expect(promise).rejects.toBeInstanceOf(ConflictException);
  try {
    await promise;
    throw new Error('expected to throw');
  } catch (err) {
    expect(err).toBeInstanceOf(ConflictException);
    const status = (err as ConflictException).getStatus();
    expect(status).toBe(409);
    const message = (err as ConflictException).message;
    // Message NAMES the conflicting outing (departure date + active-trip copy).
    expect(message).toMatch(/aktywnego wyjazdu/i);
    expect(message).toMatch(/z dnia/i);
    expect(message).toMatch(/status:/i);
  }
}

describe('DelegationsService.add — ≤1 active delegation per vehicle (CREATE guard)', () => {
  it.each<DelegationStatus>(['zgloszony', 'gotowy', 'w_trasie'])(
    'blocks (409) when the vehicle already has a %s delegation, no row created',
    async (status) => {
      const { service, createSpy } = makeService(activeRow(status));
      await expectActiveTripConflict(service.add(authCarrier(), submitDto()));
      expect(createSpy).not.toHaveBeenCalled();
    },
  );

  it('409 message carries the PL status label and the departure date', async () => {
    const { service } = makeService(
      activeRow('w_trasie', new Date('2026-05-20T07:00:00.000Z')),
    );
    try {
      await service.add(authCarrier(), submitDto());
      throw new Error('expected to throw');
    } catch (err) {
      const message = (err as ConflictException).message;
      expect(message).toContain('w trasie'); // human PL label, not `w_trasie`
      expect(message).toContain('20.05.2026'); // departure date (Europe/Warsaw)
      expect(message).not.toContain('w_trasie'); // raw enum must not leak
    }
  });

  it.each<DelegationStatus>(['zjechal', 'anulowany'])(
    'allows when the only existing delegation is terminal (%s)',
    async (status) => {
      // Terminal rows are outside the active set, so the repo returns null.
      // Model that by passing `null` (the repo would not surface a terminal row).
      const terminal = activeRow(status);
      const { service, createSpy, findActiveSpy } = makeService(null);
      // sanity: the fake's conflict input was terminal but the guard only sees
      // what `findActiveByVehicle` returns (null for terminal).
      expect(terminal.status).toBe(status);
      const out = await service.add(authCarrier(), submitDto());
      expect(out.id).toBe('deleg-new');
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(findActiveSpy).toHaveBeenCalledWith(
        VEHICLE_ID,
        expect.arrayContaining(['zgloszony', 'gotowy', 'w_trasie']),
      );
    },
  );

  it('allows when the only existing delegation is soft-deleted (deletedAt set)', async () => {
    // A soft-deleted row is excluded by `findActiveByVehicle` (deletedAt: null
    // filter), so the repo returns null even though a row exists in the table.
    const { service, createSpy } = makeService(null);
    const out = await service.add(authCarrier(), submitDto());
    expect(out.id).toBe('deleg-new');
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('allows when the vehicle has no prior delegation', async () => {
    const { service, createSpy } = makeService(null);
    const out = await service.add(authCarrier(), submitDto());
    expect(out.id).toBe('deleg-new');
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('(sanity) a DIFFERENT vehicle’s active delegation does NOT block', async () => {
    // The conflict row is for another vehicle, so the repo (keyed by vehicleId)
    // returns null for this submit's vehicle.
    const otherVehicleActive = activeRow('w_trasie');
    otherVehicleActive.vehicleId = 'veh-OTHER';
    const { service, createSpy, findActiveSpy } =
      makeService(otherVehicleActive);
    const out = await service.add(authCarrier(), submitDto());
    expect(out.id).toBe('deleg-new');
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(findActiveSpy).toHaveBeenCalledWith(VEHICLE_ID, expect.anything());
  });
});

/** An active outing of ANOTHER tractor that holds the same trailer / driver. */
function otherTractorRow(status: DelegationStatus): DelegationRow {
  const row = activeRow(status, new Date('2026-05-28T07:00:00.000Z'));
  row.id = 'deleg-other-tractor';
  row.vehicleId = 'veh-OTHER';
  row.vehicle = { plateNumber: 'WX 99999' } as DelegationRow['vehicle'];
  return row;
}

describe('DelegationsService.add — trailer / driver already on an active trip', () => {
  it.each<DelegationStatus>(['zgloszony', 'gotowy', 'w_trasie'])(
    'blocks (409) when the trailer is on a %s outing of another tractor, no row created',
    async (status) => {
      const { service, createSpy } = makeService(null, undefined, {
        trailerConflict: otherTractorRow(status),
      });
      const promise = service.add(authCarrier(), submitDto());
      await expect(promise).rejects.toBeInstanceOf(ConflictException);
      await expect(promise).rejects.toThrow(/Ta naczepa jest już w aktywnym wyjeździe/);
      expect(createSpy).not.toHaveBeenCalled();
    },
  );

  it.each<DelegationStatus>(['zgloszony', 'gotowy', 'w_trasie'])(
    'blocks (409) when the driver is on a %s outing of another tractor, no row created',
    async (status) => {
      const { service, createSpy } = makeService(null, undefined, {
        driverConflict: otherTractorRow(status),
      });
      const promise = service.add(authCarrier(), submitDto());
      await expect(promise).rejects.toBeInstanceOf(ConflictException);
      await expect(promise).rejects.toThrow(/Ten kierowca jest już w aktywnym wyjeździe/);
      expect(createSpy).not.toHaveBeenCalled();
    },
  );

  it('409 names the blocking outing: tractor, departure date and PL status', async () => {
    const { service } = makeService(null, undefined, { trailerConflict: otherTractorRow('w_trasie') });
    await expect(service.add(authCarrier(), submitDto())).rejects.toThrow(
      'ciągnik WX 99999, z dnia 28.05.2026, status: w trasie',
    );
  });

  it('looks the trailer and the driver up by the submitted ids, in the active set', async () => {
    const { service, findActiveTrailerSpy, findActiveDriverSpy } = makeService(null);
    await service.add(authCarrier(), submitDto());
    const active = expect.arrayContaining(['zgloszony', 'gotowy', 'w_trasie']);
    expect(findActiveTrailerSpy).toHaveBeenCalledWith('trl-1', active);
    expect(findActiveDriverSpy).toHaveBeenCalledWith('drv-1', active);
  });

  it('allows when trailer and driver are only on terminal / other outings', async () => {
    // The repo filters by status and id, so a terminal outing or one with a
    // different trailer / driver comes back as null.
    const otherTrailer = otherTractorRow('w_trasie');
    otherTrailer.trailerId = 'trl-OTHER';
    otherTrailer.driverId = 'drv-OTHER';
    const { service, createSpy } = makeService(null, undefined, {
      trailerConflict: otherTrailer,
      driverConflict: otherTrailer,
    });
    const out = await service.add(authCarrier(), submitDto());
    expect(out.id).toBe('deleg-new');
    expect(createSpy).toHaveBeenCalledTimes(1);
  });
});

describe('DelegationsService.add — planista snapshot (docs/29 §3.3)', () => {
  it("stamps Delegation.plannerId = the vehicle's current planista and returns it", async () => {
    const { service, createSpy } = makeService(null);
    const out = await service.add(authCarrier(), submitDto());
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ vehicleId: VEHICLE_ID, plannerId: VEHICLE_PLANNER }),
    );
    expect(out.plannerId).toBe(VEHICLE_PLANNER);
  });
});

describe('DelegationsService.add — Guarantee Watchdog hook (docs/33 §4.3)', () => {
  it('hands the hook the vehicle, the new wyjazd and its PLANNED departure (true UTC, as stored)', async () => {
    const onDelegationCreated = jest.fn(async () => undefined);
    const { service } = makeService(null, {
      onDelegationCreated,
    } as unknown as GuaranteeWatchdogService);

    await service.add(authCarrier(), submitDto());

    expect(onDelegationCreated).toHaveBeenCalledWith(
      VEHICLE_ID,
      'deleg-new',
      new Date('2026-06-01T08:00:00.000Z'),
    );
  });

  it('a rejected hook never breaks add()', async () => {
    const onDelegationCreated = jest.fn(async () => {
      throw new Error('watchdog down');
    });
    const { service } = makeService(null, {
      onDelegationCreated,
    } as unknown as GuaranteeWatchdogService);

    await expect(service.add(authCarrier(), submitDto())).resolves.toMatchObject({
      id: 'deleg-new',
    });
  });
});

// Stage A «Machine without a planista and a team» (user decisions 2, 3 —
// 2026-11-13): a wyjazd needs a vehicle with BOTH a planista and a team.
describe('DelegationsService.add — vehicle awaiting assignment (stage A)', () => {
  async function refusal(promise: Promise<unknown>) {
    const err = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    return (err as UnprocessableEntityException).getResponse() as {
      message: string;
      extensions: Record<string, unknown>;
    };
  }

  it.each([
    ['no planista', { plannerId: null }],
    ['no team', { dispatchTeamId: null }],
    ['neither', { plannerId: null, dispatchTeamId: null }],
  ])('%s → 422 VEHICLE_AWAITING_ASSIGNMENT, nothing written', async (_label, vehicle) => {
    const { service, createSpy } = makeService(null, undefined, { vehicle });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.extensions).toEqual({ code: VEHICLE_AWAITING_ASSIGNMENT_CODE });
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('the carrier text is the same neutral one in every case — no «planista» / «zespół»', async () => {
    const texts: string[] = [];
    for (const vehicle of [{ plannerId: null }, { dispatchTeamId: null }]) {
      const { service } = makeService(null, undefined, { vehicle });
      texts.push((await refusal(service.add(authCarrier(), submitDto()))).message);
    }
    expect(texts).toEqual([VEHICLE_AWAITING_ASSIGNMENT_MESSAGE, VEHICLE_AWAITING_ASSIGNMENT_MESSAGE]);
    expect(VEHICLE_AWAITING_ASSIGNMENT_MESSAGE).not.toMatch(/planist|zesp/i);
  });

  it('an INACTIVE team does not block — only a missing one does', async () => {
    const { service, createSpy } = makeService(null, undefined, {
      vehicle: { dispatchTeam: { id: VEHICLE_TEAM, name: '1.2.2', active: false, dispatchers: [] } },
    });
    await expect(service.add(authCarrier(), submitDto())).resolves.toMatchObject({ id: 'deleg-new' });
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ plannerId: VEHICLE_PLANNER }));
  });

  it('order: after the carrier readiness gate (CARRIER_NOT_READY wins)', async () => {
    const { service } = makeService(null, undefined, {
      vehicle: { plannerId: null },
      readiness: { ready: false, hasDriver: false },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.extensions).toEqual({ code: CARRIER_NOT_READY_CODE });
  });

  it('order: after the owned / active vehicle check («Pojazd jest nieaktywny» wins)', async () => {
    const { service } = makeService(null, undefined, { vehicle: { plannerId: null, active: false } });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.message).toBe('Pojazd jest nieaktywny');
  });

  it('order: before the trailer / driver checks and the ≤ 1-active-wyjazd 409', async () => {
    const { service, findActiveSpy, trailerFindById } = makeService(activeRow('zgloszony'), undefined, {
      vehicle: { dispatchTeamId: null },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.extensions).toEqual({ code: VEHICLE_AWAITING_ASSIGNMENT_CODE });
    expect(trailerFindById).not.toHaveBeenCalled();
    expect(findActiveSpy).not.toHaveBeenCalled();
  });
});

// docs/37 §5.2 decisions 7, 11, 12 (2026-11-20) — a «Do uzupełnienia» mark on
// a vehicle / trailer / driver blocks ONLY that record for a new wyjazd; the
// carrier stays ready.
describe('DelegationsService.add — per-record block (docs/37 decision 7)', () => {
  async function refusal(promise: Promise<unknown>) {
    const err = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    return (err as UnprocessableEntityException).getResponse() as {
      message: string;
      extensions: Record<string, unknown>;
    };
  }

  it.each([
    ['vehicle', { vehicle: { pendingFields: ['type'] } }, ['vehicle']],
    ['trailer', { trailer: { pendingFields: ['sideClearance'] } }, ['trailer']],
    ['driver', { driver: { pendingFields: ['phone'] } }, ['driver']],
    [
      'vehicle + driver',
      { vehicle: { pendingFields: ['type'] }, driver: { pendingFields: ['licenseExpiry'] } },
      ['vehicle', 'driver'],
    ],
    [
      'all three',
      {
        vehicle: { pendingFields: ['certificateL'] },
        trailer: { pendingFields: ['certXlFile'] },
        driver: { pendingFields: ['adrCertificateFile'] },
      },
      ['vehicle', 'trailer', 'driver'],
    ],
  ] as const)(
    'a marked %s → 422 DELEGATION_RECORD_UNAVAILABLE with every failing kind, nothing written',
    async (_label, opts, kinds) => {
      const { service, createSpy, findActiveSpy } = makeService(null, undefined, opts);
      const body = await refusal(service.add(authCarrier(), submitDto()));
      expect(body.extensions).toEqual({ code: DELEGATION_RECORD_UNAVAILABLE_CODE, kinds });
      expect(createSpy).not.toHaveBeenCalled();
      expect(findActiveSpy).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a non-field key (gpsAgreementScan)', ['gpsAgreementScan']],
    ['a non-field key (countries)', ['countries']],
    ['a rate key the carrier never sees (rateDe)', ['rateDe']],
    ['an unknown key (any key counts)', ['legacyKey']],
  ])('%s blocks the vehicle too', async (_label, pendingFields) => {
    const { service, createSpy } = makeService(null, undefined, { vehicle: { pendingFields } });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.extensions).toEqual({ code: DELEGATION_RECORD_UNAVAILABLE_CODE, kinds: ['vehicle'] });
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('the text is neutral — it never names a field (docs/36 decision 11)', async () => {
    const { service } = makeService(null, undefined, {
      vehicle: { pendingFields: ['rateDe', 'gpsAgreementScan'] },
      driver: { pendingFields: ['idDocumentNumber'] },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.message).toBe(DELEGATION_RECORD_UNAVAILABLE_MESSAGE);
    expect(body.message).toMatch(/czeka na uzupełnienie danych w myfloat/);
    expect(JSON.stringify(body)).not.toMatch(/rateDe|gpsAgreementScan|idDocumentNumber/);
  });

  it('a carrier with marks ONLY in the fleet is ready: clean records depart', async () => {
    const { service, createSpy } = makeService(null, undefined, {
      readiness: { pendingFleet: true, ready: true },
    });
    await expect(service.add(authCarrier(), submitDto())).resolves.toMatchObject({ id: 'deleg-new' });
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('order: the carrier readiness wins (CARRIER_NOT_READY for its own marks)', async () => {
    const { service } = makeService(null, undefined, {
      vehicle: { pendingFields: ['type'] },
      readiness: { pendingData: true, ready: false },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.extensions).toEqual({ code: CARRIER_NOT_READY_CODE });
  });

  it('order: VEHICLE_AWAITING_ASSIGNMENT wins over a marked vehicle', async () => {
    const { service } = makeService(null, undefined, {
      vehicle: { pendingFields: ['type'], plannerId: null },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.extensions).toEqual({ code: VEHICLE_AWAITING_ASSIGNMENT_CODE });
  });

  it('order: the trailer / driver ownership checks win («Kierowca jest nieaktywny»)', async () => {
    const { service } = makeService(null, undefined, {
      vehicle: { pendingFields: ['type'] },
      driver: { active: false },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.message).toBe('Kierowca jest nieaktywny');
  });

  it('order: before the ≤ 1-active-wyjazd 409', async () => {
    const { service, findActiveSpy } = makeService(activeRow('zgloszony'), undefined, {
      trailer: { pendingFields: ['trailerTypeId'] },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.extensions).toEqual({ code: DELEGATION_RECORD_UNAVAILABLE_CODE, kinds: ['trailer'] });
    expect(findActiveSpy).not.toHaveBeenCalled();
  });
});

// docs/39 §2 bug A (2026-11-24) — the trailer gets the same owned + active gate
// as the vehicle («Pojazd jest nieaktywny») and the driver («Kierowca jest
// nieaktywny»): a switched-off trailer cannot go into a new wyjazd.
describe('DelegationsService.add — owned / active trailer (docs/39 §2)', () => {
  async function refusal(promise: Promise<unknown>) {
    const err = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getStatus()).toBe(422);
    return (err as UnprocessableEntityException).getResponse() as { message: string };
  }

  it('an inactive trailer → 422 «Naczepa jest nieaktywna», nothing written', async () => {
    const { service, createSpy, findActiveSpy } = makeService(null, undefined, {
      trailer: { active: false },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.message).toBe('Naczepa jest nieaktywna');
    expect(createSpy).not.toHaveBeenCalled();
    expect(findActiveSpy).not.toHaveBeenCalled();
  });

  it("another carrier's trailer → 422 «Nieprawidłowa naczepa» (ownership before activity)", async () => {
    const { service, createSpy } = makeService(null, undefined, {
      trailer: { carrierId: 'carrier-OTHER', active: false },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.message).toBe('Nieprawidłowa naczepa');
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('order: an inactive trailer wins over a «Do uzupełnienia» mark on it', async () => {
    const { service } = makeService(null, undefined, {
      trailer: { active: false, pendingFields: ['trailerTypeId'] },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.message).toBe('Naczepa jest nieaktywna');
  });

  it('order: after the vehicle check («Pojazd jest nieaktywny» wins)', async () => {
    const { service } = makeService(null, undefined, {
      vehicle: { active: false },
      trailer: { active: false },
    });
    const body = await refusal(service.add(authCarrier(), submitDto()));
    expect(body.message).toBe('Pojazd jest nieaktywny');
  });

  it('an active trailer of the carrier departs', async () => {
    const { service, createSpy } = makeService(null);
    await expect(service.add(authCarrier(), submitDto())).resolves.toMatchObject({ id: 'deleg-new' });
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ trailerId: 'trl-1' }));
  });
});

// docs/39 §2 bug B (2026-11-24) — «my carrier» comes from `findIdByUserId`
// (the JWT sub), not from the first 200 rows of the newest-first carrier list.
describe('DelegationsService.add — carrier profile lookup (docs/39 §2)', () => {
  it('resolves the carrier by userId even when it is not on the first page of the list', async () => {
    const { service, createSpy, carriersFindIdByUserId, carriersList } = makeService(null);
    await expect(service.add(authCarrier(), submitDto())).resolves.toMatchObject({ id: 'deleg-new' });
    expect(carriersFindIdByUserId).toHaveBeenCalledWith(CARRIER_USER);
    expect(carriersList).not.toHaveBeenCalled();
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ carrierId: CARRIER_ID }));
  });

  it('no live carrier for the user → 403 «Brak profilu przewoźnika», nothing written', async () => {
    const { service, createSpy } = makeService(null, undefined, { carrierId: null });
    const err = await service.add(authCarrier(), submitDto()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).message).toBe('Brak profilu przewoźnika');
    expect(createSpy).not.toHaveBeenCalled();
  });
});
