import { UnprocessableEntityException } from '@nestjs/common';

import { CARRIER_NOT_READY_CODE, type SubmitDelegationDto } from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import {
  CarrierReadinessService,
  type CarrierReadiness,
} from '../carriers/carrier-readiness.service';
import { CarriersRepository } from '../carriers/carriers.repository';
import { DriversRepository } from '../drivers/drivers.repository';
import { TrailersRepository } from '../trailers/trailers.repository';
import { VehiclesRepository } from '../vehicles/vehicles.repository';
import { DelegationsRepository } from './delegations.repository';
import { DelegationsService } from './delegations.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';

const CARRIER_ID = 'carrier-1';
const CARRIER_USER = 'user-1';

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
    vehicleId: 'veh-1',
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

function readyState(overrides: Partial<CarrierReadiness> = {}): CarrierReadiness {
  return {
    hasVehicle: true,
    hasTrailer: true,
    hasDriver: true,
    incompleteFleet: false,
    pendingData: false,
    pendingFleet: false,
    ready: true,
    ...overrides,
  };
}

// Two "not ready" causes: an incomplete fleet (ADR removed 2026-07) and, since
// docs/36, the carrier's own «braki danych» (`pendingData`) with a complete
// fleet. Fleet marks alone (`pendingFleet`) leave it ready (docs/37 decision 7).
function notReadyState(): CarrierReadiness {
  return readyState({ hasTrailer: false, incompleteFleet: true, ready: false });
}

function pendingDataState(): CarrierReadiness {
  return readyState({ pendingData: true, ready: false });
}

/**
 * Builds a DelegationsService with stubbed collaborators. `readiness` returns
 * the supplied `CarrierReadiness`; the create spy records whether a row was
 * persisted so the "no row created on 422" assertion can be made.
 */
function makeService(readiness: CarrierReadiness) {
  const createSpy = jest.fn(async (data: Record<string, unknown>) => ({
    id: 'deleg-1',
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
    actualReturnAt: null,
    status: 'zgloszony',
    reportedAt: new Date('2026-05-29T00:00:00.000Z'),
    createdAt: new Date('2026-05-29T00:00:00.000Z'),
    updatedAt: new Date('2026-05-29T00:00:00.000Z'),
    deletedAt: null,
  }));

  const delegations = {
    create: createSpy,
    // CREATE-time "≤1 active per vehicle" guard lookup — these readiness tests
    // use a vehicle with no active outing, so the conflict lookup returns null
    // (the guard short-circuits and create proceeds).
    findActiveByVehicle: jest.fn(async () => null),
    findActiveByTrailer: jest.fn(async () => null),
    findActiveByDriver: jest.fn(async () => null),
    // docs/33 §4.5 — no AppConfig rows → the shared 48 h default.
    findAppConfigValues: jest.fn(async () => new Map<string, string>()),
  } as unknown as DelegationsRepository;

  const carriers = {
    // `_requireCarrierProfile` resolves the carrier by `userId` (JWT sub).
    findIdByUserId: jest.fn(async (userId: string) => (userId === CARRIER_USER ? CARRIER_ID : null)),
  } as unknown as CarriersRepository;

  const vehicles = {
    findById: jest.fn(async () => ({
      id: 'veh-1',
      carrierId: CARRIER_ID,
      plateNumber: 'PL123',
      active: true,
      pendingFields: [],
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
    })),
  } as unknown as DriversRepository;

  const trailers = {
    findById: jest.fn(async () => ({
      id: 'trl-1',
      carrierId: CARRIER_ID,
      plateNumber: 'TR1',
      active: true,
      pendingFields: [],
    })),
  } as unknown as TrailersRepository;

  const readinessSvc = {
    forCarrier: jest.fn(async () => readiness),
  } as unknown as CarrierReadinessService;

  const service = new DelegationsService(
    delegations,
    carriers,
    vehicles,
    drivers,
    trailers,
    readinessSvc,
  );
  return { service, createSpy, readinessSvc };
}

async function expectCarrierNotReady(promise: Promise<unknown>) {
  await expect(promise).rejects.toBeInstanceOf(UnprocessableEntityException);
  try {
    await promise;
    throw new Error('expected to throw');
  } catch (err) {
    const body = (err as UnprocessableEntityException).getResponse() as {
      extensions?: { code?: string };
    };
    expect(body.extensions?.code).toBe(CARRIER_NOT_READY_CODE);
  }
}

describe('DelegationsService.add — carrier-readiness hard block', () => {
  it('(a) incomplete fleet → 422 CARRIER_NOT_READY, no row created', async () => {
    const { service, createSpy } = makeService(notReadyState());
    await expectCarrierNotReady(service.add(authCarrier(), submitDto()));
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('(a2) braki danych with a full fleet → the same 422 CARRIER_NOT_READY, no row (docs/36 decision 1)', async () => {
    const { service, createSpy } = makeService(pendingDataState());
    await expectCarrierNotReady(service.add(authCarrier(), submitDto()));
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('(a3) the braki-danych 422 names no field either (docs/36 decision 11)', async () => {
    const { service } = makeService(pendingDataState());
    const err = await service.add(authCarrier(), submitDto()).catch((e: unknown) => e);
    const body = (err as UnprocessableEntityException).getResponse() as Record<string, unknown>;
    expect(body).toEqual({
      message: 'Nie można zarejestrować wyjazdu — skontaktuj się ze swoim opiekunem.',
      extensions: { code: CARRIER_NOT_READY_CODE },
    });
  });

  it('(b) full fleet → succeeds', async () => {
    const { service, createSpy } = makeService(readyState());
    const out = await service.add(authCarrier(), submitDto());
    expect(out.id).toBe('deleg-1');
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('readiness is checked BEFORE any persistence (create never runs on 422)', async () => {
    const { service, createSpy, readinessSvc } = makeService(notReadyState());
    await expectCarrierNotReady(service.add(authCarrier(), submitDto()));
    expect(readinessSvc.forCarrier).toHaveBeenCalledWith(CARRIER_ID);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('the 422 detail does not leak which item is missing (generic message)', async () => {
    const { service } = makeService(notReadyState());
    try {
      await service.add(authCarrier(), submitDto());
      throw new Error('expected to throw');
    } catch (err) {
      const body = (err as UnprocessableEntityException).getResponse() as {
        message?: string;
        violations?: string[];
      };
      expect(body.message).not.toMatch(/naczep|kierowc|pojazd/i);
      // No per-item violations array — generic only.
      expect(body.violations).toBeUndefined();
    }
  });
});

describe('DelegationsService.eligibility — carrier portal flag', () => {
  it('canCreate=true when ready (+ the 48 h threshold, docs/33 §4.5)', async () => {
    const { service } = makeService(readyState());
    await expect(service.eligibility(authCarrier())).resolves.toEqual({
      canCreate: true,
      minNoticeHours: 48,
    });
  });

  it('canCreate=false on braki danych too, with no reason (docs/36 decision 11)', async () => {
    const { service } = makeService(pendingDataState());
    await expect(service.eligibility(authCarrier())).resolves.toEqual({
      canCreate: false,
      minNoticeHours: 48,
    });
  });

  it('canCreate=true when only the fleet has marks — carrier-level only (docs/37 decision 7)', async () => {
    const { service } = makeService(readyState({ pendingFleet: true }));
    await expect(service.eligibility(authCarrier())).resolves.toEqual({
      canCreate: true,
      minNoticeHours: 48,
    });
  });

  it('canCreate=false when not ready (no breakdown exposed)', async () => {
    const { service } = makeService(notReadyState());
    const out = await service.eligibility(authCarrier());
    expect(out).toEqual({ canCreate: false, minNoticeHours: 48 });
    // The eligibility response carries the boolean and the notice threshold —
    // no readiness reasons.
    expect(Object.keys(out)).toEqual(['canCreate', 'minNoticeHours']);
  });
});
