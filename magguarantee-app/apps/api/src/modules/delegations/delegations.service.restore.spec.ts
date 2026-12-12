// docs/33 stage 4 — «Przywróć» (`DelegationsService.restore`, §4.2,
// decisions 3, 13, 18, 20):
//   - only `anulowany` + `auto_stale` + never restored → else 422
//     DELEGATION_NOT_RESTORABLE (checked first, before any other read);
//   - vehicle off / deleted, carrier deleted / inactive → 422
//     DELEGATION_RESTORE_VEHICLE_INACTIVE;
//   - (stage A, 2026-11-13) a vehicle without a planista or a team → 422
//     VEHICLE_AWAITING_ASSIGNMENT naming the gap (the caller is staff);
//   - another active wyjazd on the vehicle → 409 (the create-time rule);
//   - the conditional update matching nothing (double click / race) → 422
//     DELEGATION_NOT_RESTORABLE, nothing else happens;
//   - writes the stamp + the vehicle's CURRENT planista, keeps the cancel
//     stamp and the dates; audit `before`; watchdog hook + notice afterwards.
//
// Fixtures are zone-independent (true-UTC instants only); the suite runs green
// under TZ=UTC and TZ=Europe/Warsaw.

import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

import {
  DELEGATION_NOT_RESTORABLE_CODE,
  DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE,
  VEHICLE_AWAITING_ASSIGNMENT_CODE,
} from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit/audit-context';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type { DelegationNoticesService } from '../delegation-notices/delegation-notices.service';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { GuaranteeWatchdogService } from '../guarantee-watchdog/guarantee-watchdog.service';
import type { PushNotifierService } from '../push/push-notifier.service';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import type {
  DelegationRow,
  DelegationsRepository,
  RestoreDelegationData,
  RestoreVehicleState,
} from './delegations.repository';
import { DelegationsService } from './delegations.service';

const NOW = new Date('2026-11-10T09:30:00.000Z');
const CANCELLED_AT = new Date('2026-11-10T05:55:00.000Z');
const DEPARTURE = new Date('2026-11-05T23:30:00.000Z'); // Fri 06.11 00:30 Warsaw
const REPORTED = new Date('2026-11-02T08:00:00.000Z');
const ADMIN = makeAuthUser('admin', { sub: 'admin-1' });

const OLD_PLANNER = { id: 'planner-old', login: 'pold', name: 'Piotr Stary' };
const NEW_PLANNER = { id: 'planner-new', login: 'pnew', name: 'Nina Nowa' };

function makeRow(overrides: Partial<DelegationRow> = {}): DelegationRow {
  return {
    id: 'deleg-1',
    vehicleId: 'veh-1',
    vehicle: {
      id: 'veh-1',
      plateNumber: 'WGM1234',
      sideNumber: '117',
      agreement: true,
      agreementScans: [],
      gpsDeviceNumber: null,
      rateDe: null,
      rateUe: null,
      rateExport: null,
      rateImport: null,
      ratesPlusTolls: false,
      plannerId: NEW_PLANNER.id,
      dispatchTeamId: null,
      dispatchTeam: null,
      planner: NEW_PLANNER,
    },
    plannerId: OLD_PLANNER.id,
    planner: OLD_PLANNER,
    trailerId: 'trl-1',
    trailer: null,
    driverId: 'drv-1',
    driver: null,
    carrierId: 'carrier-1',
    carrier: { id: 'carrier-1', login: 'trans', name: 'Trans-Pol' },
    driverNameSnapshot: 'Jan Kowalski',
    driverPhoneSnapshot: null,
    departureAt: DEPARTURE,
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: new Date('2026-11-12T00:00:00.000Z'),
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status: 'anulowany',
    actualDepartureAt: null,
    actualReturnAt: null,
    reportedById: 'carrier-user',
    reportedBy: null,
    reportedAt: REPORTED,
    verifiedById: null,
    verifiedBy: null,
    verifiedAt: null,
    readyById: null,
    readyBy: null,
    readyAt: null,
    spedOrderNumber: null,
    notes: null,
    claimId: null,
    cancelledAt: CANCELLED_AT,
    cancelledById: null,
    cancelledBy: null,
    cancelReason: 'auto_stale',
    restoredAt: null,
    restoredById: null,
    restoredBy: null,
    gpsDeviceNumberAtDeparture: null,
    agreementEffectiveAtDeparture: null,
    carrierDocsCompleteAtDeparture: null,
    breakAnchorAt: null,
    breakDeadlineAt: null,
    lateNotice: true,
    createdAt: REPORTED,
    updatedAt: CANCELLED_AT,
    deletedAt: null,
    ...overrides,
  };
}

const USABLE: RestoreVehicleState = {
  vehicle: { active: true, plannerId: NEW_PLANNER.id, dispatchTeamId: 'team-1' },
  carrierInactive: false,
};

interface BuildOptions {
  row?: DelegationRow | null;
  vehicleState?: RestoreVehicleState;
  activeConflict?: DelegationRow | null;
  trailerConflict?: DelegationRow | null;
  driverConflict?: DelegationRow | null;
  /** What the conditional update reports (default: it matched). */
  restored?: boolean;
  hookImpl?: () => Promise<void>;
}

function build(opts: BuildOptions = {}) {
  let current: DelegationRow | null = opts.row === undefined ? makeRow() : opts.row;
  const findById = jest.fn(async () => current);
  const findRestoreVehicleState = jest.fn(async () => opts.vehicleState ?? USABLE);
  const findActiveByVehicle = jest.fn(async () => opts.activeConflict ?? null);
  const findActiveByTrailer = jest.fn(async () => opts.trailerConflict ?? null);
  const findActiveByDriver = jest.fn(async () => opts.driverConflict ?? null);
  const restoreAutoCancelled = jest.fn(async (_id: string, data: RestoreDelegationData) => {
    if (opts.restored === false || !current) return false;
    // Simulate the row after the conditional update: only these four columns move.
    current = {
      ...current,
      status: 'zgloszony',
      restoredAt: data.restoredAt,
      restoredById: data.restoredById,
      restoredBy: { id: data.restoredById, login: 'admin', name: 'Admin' },
      plannerId: data.plannerId,
      planner: data.plannerId === NEW_PLANNER.id ? NEW_PLANNER : null,
    };
    return true;
  });
  const delegations = {
    findById,
    findRestoreVehicleState,
    findActiveByVehicle,
    findActiveByTrailer,
    findActiveByDriver,
    restoreAutoCancelled,
  } as unknown as DelegationsRepository;

  const onDelegationCreated = jest.fn(opts.hookImpl ?? (async () => undefined));
  const watchdog = { onDelegationCreated } as unknown as GuaranteeWatchdogService;
  const sendRestored = jest.fn(async () => ({ mailsSent: 3, mailsFailed: 0, recipientsSkipped: 0 }));
  const notices = { sendRestored } as unknown as DelegationNoticesService;
  // docs/35 decision 19 — «Przywróć» pushes nothing; the fake records any attempt.
  const pushAnnounced = jest.fn(async () => undefined);
  const pushReady = jest.fn(async () => undefined);
  const push = { notifyAnnounced: pushAnnounced, notifyReady: pushReady } as unknown as PushNotifierService;

  const service = new DelegationsService(
    delegations,
    {} as CarriersRepository,
    {} as VehiclesRepository,
    {} as DriversRepository,
    {} as TrailersRepository,
    {} as CarrierReadinessService,
    undefined,
    undefined,
    undefined,
    undefined,
    watchdog,
    undefined,
    notices,
    push,
  );
  return {
    service,
    pushAnnounced,
    pushReady,
    findById,
    findRestoreVehicleState,
    findActiveByVehicle,
    findActiveByTrailer,
    findActiveByDriver,
    restoreAutoCancelled,
    onDelegationCreated,
    sendRestored,
  };
}

/** Runs `fn` inside an audit context (as the interceptor would) and returns the store. */
async function audited<T>(fn: () => Promise<T>): Promise<{ result: T; store: AuditContextStore }> {
  const store: AuditContextStore = { actor: { userId: ADMIN.sub, userRole: 'admin' }, ipAddress: null };
  const result = await AuditContext.run(store, fn);
  return { result, store };
}

function codeOf(err: unknown): unknown {
  if (!(err instanceof UnprocessableEntityException)) return undefined;
  const body = err.getResponse() as { extensions?: { code?: unknown } };
  return body.extensions?.code;
}

async function expect422(promise: Promise<unknown>, code: string): Promise<void> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(UnprocessableEntityException);
  expect(codeOf(err)).toBe(code);
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(NOW);
});
afterEach(() => {
  jest.useRealTimers();
});

describe('DelegationsService.restore — happy path', () => {
  it('writes the stamp with the caller and the vehicle CURRENT planista', async () => {
    const h = build();
    await h.service.restore(ADMIN, 'deleg-1');
    expect(h.restoreAutoCancelled).toHaveBeenCalledTimes(1);
    expect(h.restoreAutoCancelled).toHaveBeenCalledWith('deleg-1', {
      restoredAt: NOW,
      restoredById: 'admin-1',
      plannerId: NEW_PLANNER.id,
    });
  });

  it('returns the GET-shaped DTO: zgloszony, restore stamp, cancel stamp kept, dates and lateNotice untouched', async () => {
    const h = build();
    const dto = await h.service.restore(ADMIN, 'deleg-1');
    expect(dto).toMatchObject({
      id: 'deleg-1',
      status: 'zgloszony',
      restoredAt: NOW.toISOString(),
      restoredBy: { id: 'admin-1' },
      cancelReason: 'auto_stale',
      cancelledAt: CANCELLED_AT.toISOString(),
      cancelledBy: null,
      departureAt: DEPARTURE.toISOString(),
      reportedAt: REPORTED.toISOString(),
      lateNotice: true,
      plannerId: NEW_PLANNER.id,
      planner: NEW_PLANNER,
    });
  });

  it('an INACTIVE team does not block (only a missing one does — stage A)', async () => {
    // The state carries the team id only; whether the team is active is not read.
    const h = build({
      vehicleState: {
        vehicle: { active: true, plannerId: NEW_PLANNER.id, dispatchTeamId: 'team-off' },
        carrierInactive: false,
      },
    });
    await expect(h.service.restore(ADMIN, 'deleg-1')).resolves.toMatchObject({ status: 'zgloszony' });
  });

  // docs/37 §5.2 decision 11 — «Przywróć» checks neither the carrier readiness
  // nor the records' «Do uzupełnienia» marks: the restore vehicle state carries
  // no marks, and readiness / the fleet repositories are `{}` in this harness
  // (any read of them would throw).
  it('restores without any readiness / marks gate (a planned trip goes)', async () => {
    const h = build();
    await expect(h.service.restore(ADMIN, 'deleg-1')).resolves.toMatchObject({ status: 'zgloszony' });
    expect(h.restoreAutoCancelled).toHaveBeenCalledTimes(1);
  });

  it('the same planista stays (no transfer since the cancel)', async () => {
    const h = build({ row: makeRow({ plannerId: NEW_PLANNER.id, planner: NEW_PLANNER }) });
    await h.service.restore(ADMIN, 'deleg-1');
    expect(h.restoreAutoCancelled.mock.calls[0]?.[1].plannerId).toBe(NEW_PLANNER.id);
  });

  it('stashes the audit `before`: anulowany, never restored, the OLD planista', async () => {
    const h = build();
    const { store } = await audited(() => h.service.restore(ADMIN, 'deleg-1'));
    expect(store.before).toEqual({ status: 'anulowany', restoredAt: null, plannerId: OLD_PLANNER.id });
  });

  it('checks the vehicle on the active-trip rule (≤ 1 active per vehicle)', async () => {
    const h = build();
    await h.service.restore(ADMIN, 'deleg-1');
    expect(h.findActiveByVehicle).toHaveBeenCalledWith('veh-1', ['zgloszony', 'gotowy', 'w_trasie']);
  });

  it.each([
    ['trailer', { trailerConflict: makeRow({ status: 'w_trasie' }) }, /Ta naczepa jest już w aktywnym wyjeździe/],
    ['driver', { driverConflict: makeRow({ status: 'w_trasie' }) }, /Ten kierowca jest już w aktywnym wyjeździe/],
  ])('409 when the %s is already on another active trip, nothing restored', async (_l, opts, text) => {
    const h = build(opts);
    await expect(h.service.restore(ADMIN, 'deleg-1')).rejects.toThrow(text);
    expect(h.restoreAutoCancelled).not.toHaveBeenCalled();
  });
});

describe('DelegationsService.restore — side effects', () => {
  it('calls the watchdog resolve-hook with (vehicleId, delegationId, departureAt)', async () => {
    const h = build();
    await h.service.restore(ADMIN, 'deleg-1');
    expect(h.onDelegationCreated).toHaveBeenCalledWith('veh-1', 'deleg-1', DEPARTURE);
  });

  it('sends no Web Push — «Przywróć» is a rare manual action (docs/35 decision 19)', async () => {
    const h = build();
    await h.service.restore(ADMIN, 'deleg-1');
    // Fake timers are on — flush microtasks instead of waiting for setImmediate.
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(h.pushAnnounced).not.toHaveBeenCalled();
    expect(h.pushReady).not.toHaveBeenCalled();
  });

  it('a failing hook never breaks the response', async () => {
    const h = build({ hookImpl: async () => Promise.reject(new Error('redis down')) });
    await expect(h.service.restore(ADMIN, 'deleg-1')).resolves.toMatchObject({ status: 'zgloszony' });
  });

  it('sends the notice for the restored wyjazd, triggered by the admin', async () => {
    const h = build();
    await h.service.restore(ADMIN, 'deleg-1');
    expect(h.sendRestored).toHaveBeenCalledTimes(1);
    expect(h.sendRestored).toHaveBeenCalledWith(
      {
        delegationId: 'deleg-1',
        carrierId: 'carrier-1',
        plannerId: NEW_PLANNER.id,
        plateNumber: 'WGM1234',
        sideNumber: '117',
        carrierName: 'Trans-Pol',
        departureAt: DEPARTURE,
        departureCountry: 'PL',
        departurePostalCode: '00-001',
        driverName: 'Jan Kowalski',
        cancelledAt: CANCELLED_AT,
        restoredAt: NOW,
        plannerName: NEW_PLANNER.name,
      },
      'admin-1',
    );
  });
});

describe('DelegationsService.restore — refusals', () => {
  it('404 when the wyjazd does not exist (or is deleted)', async () => {
    const h = build({ row: null });
    await expect(h.service.restore(ADMIN, 'deleg-x')).rejects.toBeInstanceOf(NotFoundException);
    expect(h.restoreAutoCancelled).not.toHaveBeenCalled();
  });

  it.each([
    ['a manual cancel', { cancelReason: 'manual' as const }],
    ['a cancel of unknown reason', { cancelReason: null }],
    ['an already restored wyjazd (zgloszony)', { status: 'zgloszony' as const, restoredAt: NOW }],
    ['a second restore of an anulowany row', { restoredAt: CANCELLED_AT }],
    ['a live zgloszony', { status: 'zgloszony' as const, cancelReason: null, cancelledAt: null }],
    ['a gotowy', { status: 'gotowy' as const, cancelReason: null, cancelledAt: null }],
    ['a zjechal', { status: 'zjechal' as const, cancelReason: null, cancelledAt: null }],
  ])('422 DELEGATION_NOT_RESTORABLE for %s — checked first, nothing else read', async (_label, overrides) => {
    const h = build({ row: makeRow(overrides) });
    await expect422(h.service.restore(ADMIN, 'deleg-1'), DELEGATION_NOT_RESTORABLE_CODE);
    expect(h.findRestoreVehicleState).not.toHaveBeenCalled();
    expect(h.findActiveByVehicle).not.toHaveBeenCalled();
    expect(h.restoreAutoCancelled).not.toHaveBeenCalled();
    expect(h.onDelegationCreated).not.toHaveBeenCalled();
    expect(h.sendRestored).not.toHaveBeenCalled();
  });

  it.each([
    ['the vehicle is soft-deleted', { vehicle: null, carrierInactive: false }],
    ['the vehicle is switched off', { vehicle: { active: false, plannerId: NEW_PLANNER.id, dispatchTeamId: 'team-1' }, carrierInactive: false }],
    ['the carrier is deleted / inactive', { vehicle: { active: true, plannerId: NEW_PLANNER.id, dispatchTeamId: 'team-1' }, carrierInactive: true }],
    ['the vehicle is off AND has no planista (inactive wins — checked first)', { vehicle: { active: false, plannerId: null, dispatchTeamId: null }, carrierInactive: false }],
  ] as const)('422 DELEGATION_RESTORE_VEHICLE_INACTIVE when %s', async (_label, vehicleState) => {
    const h = build({ vehicleState });
    await expect422(h.service.restore(ADMIN, 'deleg-1'), DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE);
    expect(h.findActiveByVehicle).not.toHaveBeenCalled();
    expect(h.restoreAutoCancelled).not.toHaveBeenCalled();
    expect(h.sendRestored).not.toHaveBeenCalled();
  });

  it.each([
    ['no planista', { plannerId: null, dispatchTeamId: 'team-1' }, ['planner'], 'nie ma planisty.'],
    ['no team', { plannerId: NEW_PLANNER.id, dispatchTeamId: null }, ['team'], 'nie ma zespołu.'],
    ['neither', { plannerId: null, dispatchTeamId: null }, ['planner', 'team'], 'nie ma planisty ani zespołu.'],
  ] as const)(
    'stage A — 422 VEHICLE_AWAITING_ASSIGNMENT when the vehicle has %s; the staff message names it; before the 409',
    async (_label, ids, missing, text) => {
      const conflict = makeRow({ id: 'deleg-2', status: 'zgloszony', cancelReason: null, cancelledAt: null });
      const h = build({
        vehicleState: { vehicle: { active: true, ...ids }, carrierInactive: false },
        activeConflict: conflict,
      });
      const err = await h.service.restore(ADMIN, 'deleg-1').then(
        () => null,
        (e: unknown) => e,
      );
      expect(codeOf(err)).toBe(VEHICLE_AWAITING_ASSIGNMENT_CODE);
      const body = (err as UnprocessableEntityException).getResponse() as {
        message: string;
        extensions: { missing: string[] };
      };
      expect(body.message).toContain(text);
      expect(body.extensions.missing).toEqual(missing);
      expect(h.findActiveByVehicle).not.toHaveBeenCalled();
      expect(h.restoreAutoCancelled).not.toHaveBeenCalled();
      expect(h.onDelegationCreated).not.toHaveBeenCalled();
      expect(h.sendRestored).not.toHaveBeenCalled();
    },
  );

  it('409 when the vehicle already has another active wyjazd (the create-time message)', async () => {
    const conflict = makeRow({ id: 'deleg-2', status: 'zgloszony', cancelReason: null, cancelledAt: null });
    const h = build({ activeConflict: conflict });
    const err = await h.service.restore(ADMIN, 'deleg-1').then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toContain('aktywnego wyjazdu');
    expect(h.restoreAutoCancelled).not.toHaveBeenCalled();
    expect(h.onDelegationCreated).not.toHaveBeenCalled();
    expect(h.sendRestored).not.toHaveBeenCalled();
  });

  it('race — the conditional update matched nothing → 422 DELEGATION_NOT_RESTORABLE, no hook, no mail', async () => {
    const h = build({ restored: false });
    await expect422(h.service.restore(ADMIN, 'deleg-1'), DELEGATION_NOT_RESTORABLE_CODE);
    expect(h.restoreAutoCancelled).toHaveBeenCalledTimes(1);
    expect(h.onDelegationCreated).not.toHaveBeenCalled();
    expect(h.sendRestored).not.toHaveBeenCalled();
  });

  it('double restore — the second call is refused and writes nothing', async () => {
    const h = build();
    await h.service.restore(ADMIN, 'deleg-1');
    await expect422(h.service.restore(ADMIN, 'deleg-1'), DELEGATION_NOT_RESTORABLE_CODE);
    expect(h.restoreAutoCancelled).toHaveBeenCalledTimes(1);
    expect(h.sendRestored).toHaveBeenCalledTimes(1);
    expect(h.onDelegationCreated).toHaveBeenCalledTimes(1);
  });
});
