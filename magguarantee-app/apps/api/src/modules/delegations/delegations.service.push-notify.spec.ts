/**
 * The Web Push hooks of `DelegationsService` (docs/35 §4.4, decisions 3, 19, 20, 35).
 *
 *  - `add()` → `notifyAnnounced(id)` (eksport);
 *  - forward `markReady()` → `notifyReady(id, readyAt)` (weryfikator); a
 *    rollback pushes nothing (the «Przywróć» case lives in the restore spec);
 *  - the push leg runs even when the mail collaborators are absent — it is not
 *    behind `_notifyWyjazd`'s `if (!this.mailService || !this.prisma) return`;
 *  - fire-and-forget: a rejecting, a throwing or a never-settling notifier
 *    neither breaks nor delays the request.
 */
import { Logger } from '@nestjs/common';

import type { SubmitDelegationDto } from '@magguarantee/shared';

import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { PushNotifierService } from '../push/push-notifier.service';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import type { DelegationRow, DelegationsRepository } from './delegations.repository';
import { DelegationsService } from './delegations.service';

const CARRIER_ID = 'carrier-1';
const CARRIER_USER = 'user-1';
const VEHICLE_ID = 'veh-1';
const DELEGATION_ID = 'deleg-1';

function row(overrides: Partial<DelegationRow> = {}): DelegationRow {
  return {
    id: DELEGATION_ID,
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
    driverNameSnapshot: 'Jan Kowalski',
    driverPhoneSnapshot: null,
    departureAt: new Date('2026-06-01T08:00:00.000Z'),
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: new Date('2026-06-05T00:00:00.000Z'),
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status: 'zgloszony',
    actualDepartureAt: null,
    actualReturnAt: null,
    reportedById: CARRIER_USER,
    reportedBy: null,
    reportedAt: new Date('2026-05-29T00:00:00.000Z'),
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
    createdAt: new Date('2026-05-29T00:00:00.000Z'),
    updatedAt: new Date('2026-05-29T00:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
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

type NotifierImpl = 'resolve' | 'reject' | 'throw' | 'hang';

function notifier(impl: NotifierImpl) {
  const behave = async (): Promise<void> => {
    if (impl === 'reject') throw new Error('redis down');
    if (impl === 'hang') return new Promise<void>(() => undefined);
  };
  const sync = (): Promise<void> => {
    throw new Error('sync boom');
  };
  const notifyAnnounced = jest.fn(impl === 'throw' ? sync : behave);
  const notifyReady = jest.fn(impl === 'throw' ? sync : behave);
  return {
    push: { notifyAnnounced, notifyReady } as unknown as PushNotifierService,
    notifyAnnounced,
    notifyReady,
  };
}

/**
 * Only what add() / markReady() touch. NO mail service, NO prisma: the push
 * leg must not depend on them.
 */
function build(impl: NotifierImpl = 'resolve', current: DelegationRow = row()) {
  const create = jest.fn(async (data: Record<string, unknown>) => row({ ...(data as Partial<DelegationRow>) }));
  const update = jest.fn(async (id: string, data: Partial<DelegationRow>) => ({ ...current, ...data, id }));
  const delegations = {
    create,
    update,
    findById: jest.fn(async () => current),
    findActiveByVehicle: jest.fn(async () => null),
    findActiveByTrailer: jest.fn(async () => null),
    findActiveByDriver: jest.fn(async () => null),
    findAppConfigValues: jest.fn(async () => new Map<string, string>()),
  } as unknown as DelegationsRepository;
  const carriers = {
    findIdByUserId: jest.fn(async (userId: string) => (userId === CARRIER_USER ? CARRIER_ID : null)),
  } as unknown as CarriersRepository;
  const vehicles = {
    findById: jest.fn(async () => ({ id: VEHICLE_ID, carrierId: CARRIER_ID, plateNumber: 'PL123', active: true, pendingFields: [] })),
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
    findById: jest.fn(async () => ({ id: 'trl-1', carrierId: CARRIER_ID, plateNumber: 'TR1', active: true, pendingFields: [] })),
  } as unknown as TrailersRepository;
  const readiness = {
    forCarrier: jest.fn(async () => ({
      hasVehicle: true,
      hasTrailer: true,
      hasDriver: true,
      incompleteFleet: false,
      pendingData: false,
      pendingFleet: false,
      ready: true,
    })),
  } as unknown as CarrierReadinessService;
  const n = notifier(impl);
  const service = new DelegationsService(
    delegations,
    carriers,
    vehicles,
    drivers,
    trailers,
    readiness,
    undefined, // claimsService
    undefined, // mailService — absent on purpose
    undefined, // prisma — absent on purpose
    undefined, // configService — keeps the past-departure guard bypassed
    undefined, // guaranteeWatchdog
    undefined, // chat
    undefined, // notices
    n.push,
  );
  return { service, update, ...n };
}

const carrierUser: AuthUser = makeAuthUser('przewoznik', { sub: CARRIER_USER, login: 'pwz' });
const eksport: AuthUser = makeAuthUser('eksport', { sub: 'u-eks' });

/** Lets the fire-and-forget continuation settle. */
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('DelegationsService.add — Web Push to eksport', () => {
  it('enqueues the announced fan-out for the new wyjazd — with no mail service and no prisma wired', async () => {
    const h = build();

    const out = await h.service.add(carrierUser, submitDto());
    await flush();

    expect(out.id).toBe(DELEGATION_ID);
    expect(h.notifyAnnounced).toHaveBeenCalledTimes(1);
    expect(h.notifyAnnounced).toHaveBeenCalledWith(DELEGATION_ID);
    expect(h.notifyReady).not.toHaveBeenCalled();
  });

  it.each<NotifierImpl>(['reject', 'throw'])('a notifier that fails (%s) never breaks add(); one WARN', async (impl) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = build(impl);

    await expect(h.service.add(carrierUser, submitDto())).resolves.toMatchObject({ id: DELEGATION_ID });
    await flush();

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'push wyjazd enqueue failed (non-fatal)', event: 'announced', delegationId: DELEGATION_ID }),
    );
  });

  it('a notifier that never settles does not delay add() (not awaited)', async () => {
    const h = build('hang');
    await expect(h.service.add(carrierUser, submitDto())).resolves.toMatchObject({ id: DELEGATION_ID });
  });
});

describe('DelegationsService.markReady — Web Push to weryfikator', () => {
  it('forward flip → notifyReady(id, readyAt) with the readyAt just written', async () => {
    const h = build();

    await h.service.markReady(eksport, DELEGATION_ID, { rollback: false, spedOrderNumber: 'SPED-1' });
    await flush();

    const written = h.update.mock.calls[0]?.[1] as Partial<DelegationRow>;
    expect(written.readyAt).toBeInstanceOf(Date);
    expect(h.notifyReady).toHaveBeenCalledTimes(1);
    expect(h.notifyReady).toHaveBeenCalledWith(DELEGATION_ID, written.readyAt);
    expect(h.notifyAnnounced).not.toHaveBeenCalled();
  });

  it('rollback (gotowy → zgloszony) pushes nothing', async () => {
    const h = build('resolve', row({ status: 'gotowy', readyAt: new Date('2026-05-30T10:00:00.000Z') }));

    await h.service.markReady(eksport, DELEGATION_ID, { rollback: true });
    await flush();

    expect(h.notifyReady).not.toHaveBeenCalled();
    expect(h.notifyAnnounced).not.toHaveBeenCalled();
  });

  it.each<NotifierImpl>(['reject', 'throw', 'hang'])('a notifier that %ss never breaks or delays markReady()', async (impl) => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = build(impl);

    await expect(
      h.service.markReady(eksport, DELEGATION_ID, { rollback: false, spedOrderNumber: 'SPED-1' }),
    ).resolves.toMatchObject({ status: 'gotowy' });
  });
});
