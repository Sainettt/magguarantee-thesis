// Phase 7 REWORK (2026-06-20 #4) — delegation status transition unit tests.
//
// Covers:
//   - markReady (zgloszony→gotowy flip + rollback gotowy→zgloszony pre-w_trasie,
//     and the rollback-after-w_trasie 422),
//   - markInTransit (gotowy→w_trasie, stamps verifiedBy/At + the departure
//     document snapshots), and that zjechał / cancel never rewrite them,
//   - markReturned (w_trasie→zjechal: actualReturnAt, lastDroveAt = max(...),
//     and the claims auto-recalc call),
//   - cancel (admin any active; carrier own zgloszony unchanged).
//
// Style: hand-rolled fakes over `jest.fn`, mirroring `delegations.service.spec`.

import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  MarkReadySchema,
  type CancelDelegationDto,
  type MarkInTransitDto,
  type MarkReadyDto,
  type MarkReturnedDto,
} from '@magguarantee/shared';

import {
  AuditContext,
  type AuditContextStore,
} from '../../common/audit/audit-context';
import type { ClaimsService } from '../claims/claims.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import {
  DelegationsRepository,
  type DelegationRow,
  type DepartureSnapshotInputs,
} from './delegations.repository';
import {
  DelegationsService,
  MARK_READY_AUDIT_ACTIONS,
} from './delegations.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';

const VEHICLE_ID = 'veh-1';
const CARRIER_ID = 'carrier-1';
const CARRIER_USER = 'user-1';

function auth(role: AuthUser['role'], sub = `u-${role}`): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: role,
    email: `${role}@example.com`,
    name: role,
    mustChangePassword: false,
  });
}

function makeRow(overrides: Partial<DelegationRow> = {}): DelegationRow {
  return {
    id: 'deleg-1',
    vehicleId: VEHICLE_ID,
    vehicle: {
      id: VEHICLE_ID,
      plateNumber: 'PL123',
      sideNumber: null,
      // Porozumienie flag carried on the vehicle mini (claims guarantee gate);
      // transitions tests don't depend on it → `null` baseline.
      agreement: null,
      // Km-guarantee rates on the mini (Decimal→number). Non-null baseline so
      // the transitions tests exercise the real values passing through toDto;
      // the dedicated rates-scrub spec covers the dyspozytor nulling.
      rateDe: 1.1,
      rateUe: 1.2,
      rateExport: 1.3,
      rateImport: 1.4,
      ratesPlusTolls: false,
      agreementScans: [],
      gpsDeviceNumber: null,
      plannerId: null,
      dispatchTeamId: null,
      dispatchTeam: null,
      planner: null,
    },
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
    departureAt: new Date('2026-06-01T08:00:00.000Z'),
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: new Date('2026-06-05T00:00:00.000Z'),
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status: 'zgloszony',
    actualDepartureAt: null,
    actualReturnAt: null,
    reportedById: null,
    reportedBy: null,
    reportedAt: new Date('2026-05-31T08:00:00.000Z'),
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
    createdAt: new Date('2026-05-31T08:00:00.000Z'),
    updatedAt: new Date('2026-05-31T08:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

interface Built {
  service: DelegationsService;
  updateSpy: jest.Mock;
  vehicleUpdateSpy: jest.Mock;
  vehicleFindSpy: jest.Mock;
  recalcSpy: jest.Mock;
  recalcDepartureSpy: jest.Mock;
  snapshotInputsSpy: jest.Mock;
}

function build(opts: {
  row: DelegationRow;
  vehicleLastDroveAt?: Date | null;
}): Built {
  const updateSpy = jest.fn(
    async (id: string, data: Partial<DelegationRow>) => ({
      ...opts.row,
      ...data,
      id,
    }),
  );
  const findByIdSpy = jest.fn(async () => opts.row);
  // docs/33 §4.4, §4.6 + decision 2026-11-18 — markInTransit snapshot inputs:
  // no device, no anchor, on porozumienie, every company document (the
  // dedicated snapshot cases live in delegations.service.time-rules.spec).
  const snapshotInputsSpy = jest.fn(async (): Promise<DepartureSnapshotInputs> => ({
    gpsDeviceNumber: null,
    lastReturnAt: null,
    agreement: {
      agreement: true,
      attachments: [{ category: 'agreement', status: 'approved', expiresAt: null, deletedAt: null }],
    },
    carrierDocuments: {
      registryKind: 'ceidg',
      cabotageDe: false,
      files: [
        { category: 'insurance', status: 'approved', expiresAt: null, deletedAt: null },
        { category: 'ceidg', status: 'approved', expiresAt: null, deletedAt: null },
      ],
    },
  }));
  const delegations = {
    findById: findByIdSpy,
    update: updateSpy,
    findDepartureSnapshotInputs: snapshotInputsSpy,
  } as unknown as DelegationsRepository;

  const vehicleUpdateSpy = jest.fn(async () => ({}));
  const vehicleFindSpy = jest.fn(async () => ({
    id: VEHICLE_ID,
    lastDroveAt: opts.vehicleLastDroveAt ?? null,
  }));
  const vehicles = {
    findById: vehicleFindSpy,
    update: vehicleUpdateSpy,
  } as unknown as VehiclesRepository;

  const recalcSpy = jest.fn(async () => undefined);
  const recalcDepartureSpy = jest.fn(async () => undefined);
  const claimsService = {
    recalcFromDelegation: recalcSpy,
    recalcDepartureFromDelegation: recalcDepartureSpy,
  } as unknown as ClaimsService;

  const carriers = {
    findIdByUserId: jest.fn(async (userId: string) => (userId === CARRIER_USER ? CARRIER_ID : null)),
  } as unknown as CarriersRepository;

  const service = new DelegationsService(
    delegations,
    carriers,
    vehicles,
    {} as unknown as DriversRepository,
    {} as unknown as TrailersRepository,
    {} as unknown as CarrierReadinessService,
    claimsService,
  );
  return {
    service,
    updateSpy,
    vehicleUpdateSpy,
    vehicleFindSpy,
    recalcSpy,
    recalcDepartureSpy,
    snapshotInputsSpy,
  };
}

// ─── markReady ───────────────────────────────────────────────

describe('DelegationsService.markReady', () => {
  // Forward flip now carries the mandatory "Nr zlecenia ze spedu".
  const dto: MarkReadyDto = { rollback: false, spedOrderNumber: 'SPED-123' };

  it('flips zgloszony → gotowy', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'zgloszony' }) });
    const out = await service.markReady(auth('eksport'), 'deleg-1', dto);
    expect(out.status).toBe('gotowy');
    expect(updateSpy.mock.calls[0]![1]).toMatchObject({ status: 'gotowy' });
  });

  it('forward flip persists spedOrderNumber + stamps readyBy/At', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'zgloszony' }) });
    const out = await service.markReady(auth('eksport'), 'deleg-1', dto);
    const patch = updateSpy.mock.calls[0]![1];
    expect(patch.spedOrderNumber).toBe('SPED-123');
    expect(patch.readyById).toBe('u-eksport');
    expect(patch.readyAt).toBeInstanceOf(Date);
    // …and it round-trips onto the wire DTO.
    expect(out.spedOrderNumber).toBe('SPED-123');
  });

  it('rollback gotowy → zgloszony is allowed (pre-w_trasie)', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'gotowy' }) });
    const out = await service.markReady(auth('eksport'), 'deleg-1', {
      rollback: true,
    });
    expect(out.status).toBe('zgloszony');
    expect(updateSpy.mock.calls[0]![1]).toMatchObject({ status: 'zgloszony' });
  });

  it('rollback CLEARS spedOrderNumber (fresh number required to re-advance)', async () => {
    const { service, updateSpy } = build({
      row: makeRow({ status: 'gotowy', spedOrderNumber: 'SPED-OLD' }),
    });
    const out = await service.markReady(auth('eksport'), 'deleg-1', {
      rollback: true,
    });
    const patch = updateSpy.mock.calls[0]![1];
    expect(patch.spedOrderNumber).toBeNull();
    // …and it does NOT re-stamp readyBy on the rollback branch.
    expect(patch.readyById).toBeUndefined();
    expect(out.spedOrderNumber).toBeNull();
  });

  it('rollback after w_trasie is rejected (422) and writes nothing', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'w_trasie' }) });
    await expect(
      service.markReady(auth('eksport'), 'deleg-1', { rollback: true }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('flip from a non-zgloszony status is rejected (422)', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'w_trasie' }) });
    await expect(
      service.markReady(auth('eksport'), 'deleg-1', dto),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  // ── audit contribution (2026-08-14 logging audit, item 22) ──
  // The interceptor's store is simulated with `AuditContext.run`; the
  // decorator→interceptor half is covered in `audit-coverage.spec.ts`.

  async function inAuditContext(
    fn: () => Promise<unknown>,
  ): Promise<AuditContextStore> {
    const store: AuditContextStore = {
      actor: { userId: 'u-eksport', userRole: 'eksport' },
      ipAddress: null,
    };
    await AuditContext.run(store, async () => {
      await fn();
    });
    return store;
  }

  it('rollback renames the audit row to delegation.rollbackReady + before = gotowy', async () => {
    const readyAt = new Date('2026-06-01T06:00:00.000Z');
    const { service } = build({
      row: makeRow({
        status: 'gotowy',
        spedOrderNumber: 'SPED-OLD',
        readyById: 'u-eksport',
        readyAt,
      }),
    });
    const store = await inAuditContext(() =>
      service.markReady(auth('eksport'), 'deleg-1', { rollback: true }),
    );
    expect(store.action).toBe(MARK_READY_AUDIT_ACTIONS.rollback);
    expect(store.action).toBe('delegation.rollbackReady');
    expect(store.before).toEqual({
      status: 'gotowy',
      spedOrderNumber: 'SPED-OLD',
      readyById: 'u-eksport',
      readyAt: readyAt.toISOString(),
    });
  });

  it('forward flip keeps the decorator action (no override) + before = zgloszony', async () => {
    const { service } = build({ row: makeRow({ status: 'zgloszony' }) });
    const store = await inAuditContext(() =>
      service.markReady(auth('eksport'), 'deleg-1', dto),
    );
    expect(store.action).toBeUndefined();
    expect(store.before).toEqual({
      status: 'zgloszony',
      spedOrderNumber: null,
      readyById: null,
      readyAt: null,
    });
  });

  it('an illegal rollback leaves the audit context untouched (no row is written anyway)', async () => {
    const { service } = build({ row: makeRow({ status: 'w_trasie' }) });
    const store: AuditContextStore = {
      actor: { userId: 'u-eksport', userRole: 'eksport' },
      ipAddress: null,
    };
    await expect(
      AuditContext.run(store, () =>
        service.markReady(auth('eksport'), 'deleg-1', { rollback: true }),
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(store.action).toBeUndefined();
    expect(store.before).toBeUndefined();
  });
});

// ─── MarkReadySchema (Zod cross-field: sped order number) ─────

describe('MarkReadySchema — spedOrderNumber requirement', () => {
  it('rejects a forward flip WITHOUT spedOrderNumber (issue on spedOrderNumber)', () => {
    const res = MarkReadySchema.safeParse({ rollback: false });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues.some((i) => i.path[0] === 'spedOrderNumber')).toBe(
        true,
      );
    }
  });

  it('rejects a forward flip with a blank spedOrderNumber (trim → empty)', () => {
    const res = MarkReadySchema.safeParse({
      rollback: false,
      spedOrderNumber: '   ',
    });
    expect(res.success).toBe(false);
  });

  it('accepts a forward flip WITH a spedOrderNumber (and trims it)', () => {
    const res = MarkReadySchema.safeParse({
      rollback: false,
      spedOrderNumber: '  SPED-77 ',
    });
    expect(res.success).toBe(true);
    if (res.success) expect(res.data.spedOrderNumber).toBe('SPED-77');
  });

  it('accepts a rollback WITHOUT spedOrderNumber (not required on rollback)', () => {
    const res = MarkReadySchema.safeParse({ rollback: true });
    expect(res.success).toBe(true);
  });

  it('defaults rollback→false and thus still requires spedOrderNumber', () => {
    const res = MarkReadySchema.safeParse({});
    expect(res.success).toBe(false);
  });
});

// ─── markInTransit ───────────────────────────────────────────

describe('DelegationsService.markInTransit', () => {
  // The baseline row departs 2026-06-01; a valid actual-departure is on/after
  // that day and not in the future. `2026-06-03` is safely in the past relative
  // to the fixed test-clock era (the future check reads the real system clock,
  // so we keep the valid fixture well behind any plausible run date).
  const dto: MarkInTransitDto = { actualDepartureAt: '2026-06-03' };

  it('gotowy → w_trasie persists actualDepartureAt + stamps verifiedBy/At', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'gotowy' }) });
    const out = await service.markInTransit(auth('weryfikator'), 'deleg-1', dto);
    expect(out.status).toBe('w_trasie');
    const patch = updateSpy.mock.calls[0]![1];
    expect(patch.status).toBe('w_trasie');
    expect((patch.actualDepartureAt as Date).toISOString()).toBe(
      '2026-06-03T00:00:00.000Z',
    );
    expect(patch.verifiedById).toBe('u-weryfikator');
    expect(patch.verifiedAt).toBeInstanceOf(Date);
  });

  it('surfaces actualDepartureAt on the returned DTO', async () => {
    const { service } = build({ row: makeRow({ status: 'gotowy' }) });
    const out = await service.markInTransit(auth('weryfikator'), 'deleg-1', dto);
    expect(out.actualDepartureAt).toBe('2026-06-03T00:00:00.000Z');
  });

  // docs/37 §5.2 decision 11 — a planned trip departs even when one of its
  // records got a «Do uzupełnienia» mark after it was reported: no readiness /
  // marks gate here (readiness, trailers and drivers are `{}` in this harness —
  // any read of them would throw).
  it('a mark on the trip records does not stop «W trasie»', async () => {
    const { service, vehicleFindSpy, updateSpy } = build({ row: makeRow({ status: 'gotowy' }) });
    const marked = { id: VEHICLE_ID, lastDroveAt: null, pendingFields: ['gpsAgreementScan', 'type'] };
    vehicleFindSpy.mockResolvedValue(marked);
    const out = await service.markInTransit(auth('weryfikator'), 'deleg-1', dto);
    expect(out.status).toBe('w_trasie');
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('stores the FULL actualDepartureAt datetime verbatim (no midnight normalisation)', async () => {
    // The weryfikator now captures the exact moment — the wall-clock time must
    // survive (the linked wniosek derives `timeFrom` from it).
    const { service, updateSpy } = build({ row: makeRow({ status: 'gotowy' }) });
    const out = await service.markInTransit(auth('weryfikator'), 'deleg-1', {
      actualDepartureAt: '2026-06-03T14:20:00.000Z',
    });
    expect(out.status).toBe('w_trasie');
    const patch = updateSpy.mock.calls[0]![1];
    expect((patch.actualDepartureAt as Date).toISOString()).toBe(
      '2026-06-03T14:20:00.000Z',
    );
    // …and it round-trips onto the wire DTO with the time preserved.
    expect(out.actualDepartureAt).toBe('2026-06-03T14:20:00.000Z');
  });

  it('an actual-departure on the reported departure DAY is allowed (>= boundary)', async () => {
    // departureAt is 2026-06-01T08:00Z; a same-DAY actual departure (00:00Z)
    // must pass the not-before-departureAt gate (Warsaw-day granularity).
    const { service, updateSpy } = build({ row: makeRow({ status: 'gotowy' }) });
    const out = await service.markInTransit(auth('weryfikator'), 'deleg-1', {
      actualDepartureAt: '2026-06-01',
    });
    expect(out.status).toBe('w_trasie');
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects a FUTURE actual-departure (422, DEPARTURE_DATE_FUTURE) — writes nothing', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'gotowy' }) });
    let thrown: unknown;
    try {
      await service.markInTransit(auth('weryfikator'), 'deleg-1', {
        actualDepartureAt: '2999-01-01',
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(UnprocessableEntityException);
    expect((thrown as UnprocessableEntityException).getResponse()).toMatchObject(
      { extensions: { code: 'DEPARTURE_DATE_FUTURE' } },
    );
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('rejects an actual-departure BEFORE the reported departureAt (422, DEPARTURE_BEFORE_REPORTED) — writes nothing', async () => {
    // departureAt is 2026-06-01; 2026-05-31 is one day earlier → hard 422.
    const { service, updateSpy } = build({ row: makeRow({ status: 'gotowy' }) });
    let thrown: unknown;
    try {
      await service.markInTransit(auth('weryfikator'), 'deleg-1', {
        actualDepartureAt: '2026-05-31',
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(UnprocessableEntityException);
    expect((thrown as UnprocessableEntityException).getResponse()).toMatchObject(
      { extensions: { code: 'DEPARTURE_BEFORE_REPORTED' } },
    );
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('recalcs the linked wniosek with (delegationId, actualDepartureAt)', async () => {
    const { service, recalcDepartureSpy } = build({
      row: makeRow({ status: 'gotowy' }),
    });
    await service.markInTransit(auth('weryfikator'), 'deleg-1', dto);
    expect(recalcDepartureSpy).toHaveBeenCalledTimes(1);
    const [delegationId, actualDepartureAt] =
      recalcDepartureSpy.mock.calls[0]!;
    expect(delegationId).toBe('deleg-1');
    expect((actualDepartureAt as Date).toISOString()).toBe(
      '2026-06-03T00:00:00.000Z',
    );
  });

  it('does NOT bump Vehicle.lastDroveAt (that is the return-flow signal)', async () => {
    const { service, vehicleUpdateSpy } = build({
      row: makeRow({ status: 'gotowy' }),
      vehicleLastDroveAt: null,
    });
    await service.markInTransit(auth('weryfikator'), 'deleg-1', dto);
    expect(vehicleUpdateSpy).not.toHaveBeenCalled();
  });

  it('rejects in-transit from zgloszony (must go through gotowy) — 422', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'zgloszony' }) });
    await expect(
      service.markInTransit(auth('weryfikator'), 'deleg-1', dto),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('writes the document snapshots (true / false, never null) in the SAME update as the status', async () => {
    const { service, updateSpy, snapshotInputsSpy } = build({ row: makeRow({ status: 'gotowy' }) });
    await service.markInTransit(auth('weryfikator'), 'deleg-1', dto);
    expect(snapshotInputsSpy).toHaveBeenCalledWith(VEHICLE_ID, 'deleg-1');
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0]![1]).toMatchObject({
      status: 'w_trasie',
      agreementEffectiveAtDeparture: true,
      carrierDocsCompleteAtDeparture: true,
    });
  });
});

// ─── departure snapshots are never rewritten after w_trasie ──
//
// User decision 2026-11-18: `agreementEffectiveAtDeparture` /
// `carrierDocsCompleteAtDeparture` (like `gpsDeviceNumberAtDeparture`) are
// written by `markInTransit` only — zjechał and cancel neither read the
// snapshot inputs nor put the snapshot keys in their update.

describe('DelegationsService — departure snapshots after w_trasie', () => {
  const SNAPSHOT_KEYS = [
    'gpsDeviceNumberAtDeparture',
    'agreementEffectiveAtDeparture',
    'carrierDocsCompleteAtDeparture',
  ] as const;
  const departed = (): DelegationRow =>
    makeRow({
      status: 'w_trasie',
      actualDepartureAt: new Date('2026-06-02T08:00:00.000Z'),
      gpsDeviceNumberAtDeparture: 'GPS-1',
      // On porozumienie at departure, documents missing at departure.
      agreementEffectiveAtDeparture: true,
      carrierDocsCompleteAtDeparture: false,
    });

  function expectSnapshotUntouched(built: Built): void {
    expect(built.snapshotInputsSpy).not.toHaveBeenCalled();
    expect(built.updateSpy).toHaveBeenCalledTimes(1);
    const patch = built.updateSpy.mock.calls[0]![1] as Record<string, unknown>;
    for (const key of SNAPSHOT_KEYS) expect(patch).not.toHaveProperty(key);
  }

  it('w_trasie → zjechał keeps them', async () => {
    const built = build({ row: departed() });
    const out = await built.service.markReturned(auth('weryfikator'), 'deleg-1', {
      actualReturnAt: '2026-06-07',
    });
    expect(out.status).toBe('zjechal');
    expectSnapshotUntouched(built);
  });

  it('w_trasie → anulowany (admin) keeps them', async () => {
    const built = build({ row: departed() });
    await built.service.cancel(auth('admin'), 'deleg-1', {});
    expectSnapshotUntouched(built);
  });
});

// ─── markReturned ────────────────────────────────────────────

describe('DelegationsService.markReturned', () => {
  const dto: MarkReturnedDto = { actualReturnAt: '2026-06-07' };

  it('w_trasie → zjechal sets actualReturnAt + verifiedBy/At', async () => {
    const { service, updateSpy } = build({ row: makeRow({ status: 'w_trasie' }) });
    const out = await service.markReturned(auth('weryfikator'), 'deleg-1', dto);
    expect(out.status).toBe('zjechal');
    const patch = updateSpy.mock.calls[0]![1];
    expect(patch.status).toBe('zjechal');
    expect((patch.actualReturnAt as Date).toISOString()).toBe(
      '2026-06-07T00:00:00.000Z',
    );
    expect(patch.verifiedById).toBe('u-weryfikator');
  });

  it('stores the FULL actualReturnAt datetime verbatim (no midnight normalisation)', async () => {
    // The weryfikator captures the exact return moment — the wall-clock time
    // must survive (the linked wniosek derives `timeTo` from it).
    const { service, updateSpy } = build({ row: makeRow({ status: 'w_trasie' }) });
    const out = await service.markReturned(auth('weryfikator'), 'deleg-1', {
      actualReturnAt: '2026-06-07T16:45:00.000Z',
    });
    const patch = updateSpy.mock.calls[0]![1];
    expect((patch.actualReturnAt as Date).toISOString()).toBe(
      '2026-06-07T16:45:00.000Z',
    );
    expect(out.actualReturnAt).toBe('2026-06-07T16:45:00.000Z');
  });

  it('rejects a FUTURE actualReturnAt (422 RETURN_DATE_FUTURE) — writes nothing', async () => {
    const { service, updateSpy, recalcSpy } = build({
      row: makeRow({ status: 'w_trasie' }),
    });
    let thrown: unknown;
    try {
      await service.markReturned(auth('weryfikator'), 'deleg-1', {
        actualReturnAt: '2999-01-01T00:00:00.000Z',
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(UnprocessableEntityException);
    expect((thrown as UnprocessableEntityException).getResponse()).toMatchObject(
      { extensions: { code: 'RETURN_DATE_FUTURE' } },
    );
    expect(updateSpy).not.toHaveBeenCalled();
    expect(recalcSpy).not.toHaveBeenCalled();
  });

  it('rejects an actualReturnAt BEFORE the actual departure (422 RETURN_BEFORE_DEPARTURE) — writes nothing', async () => {
    // Outing left 2026-06-05T10:00; a return at 08:00 the same day is impossible.
    const { service, updateSpy, recalcSpy } = build({
      row: makeRow({
        status: 'w_trasie',
        actualDepartureAt: new Date('2026-06-05T10:00:00.000Z'),
      }),
    });
    let thrown: unknown;
    try {
      await service.markReturned(auth('weryfikator'), 'deleg-1', {
        actualReturnAt: '2026-06-05T08:00:00.000Z',
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(UnprocessableEntityException);
    expect((thrown as UnprocessableEntityException).getResponse()).toMatchObject(
      { extensions: { code: 'RETURN_BEFORE_DEPARTURE' } },
    );
    expect(updateSpy).not.toHaveBeenCalled();
    expect(recalcSpy).not.toHaveBeenCalled();
  });

  it('advances lastDroveAt to actualReturnAt when it is newer', async () => {
    const { service, vehicleUpdateSpy } = build({
      row: makeRow({ status: 'w_trasie' }),
      vehicleLastDroveAt: new Date('2026-06-01T00:00:00.000Z'),
    });
    await service.markReturned(auth('weryfikator'), 'deleg-1', dto);
    expect(vehicleUpdateSpy).toHaveBeenCalledTimes(1);
    expect(
      (vehicleUpdateSpy.mock.calls[0]![1].lastDroveAt as Date).toISOString(),
    ).toBe('2026-06-07T00:00:00.000Z');
  });

  it('does NOT move lastDroveAt backwards (max semantics)', async () => {
    const { service, vehicleUpdateSpy } = build({
      row: makeRow({ status: 'w_trasie' }),
      vehicleLastDroveAt: new Date('2026-06-20T00:00:00.000Z'),
    });
    await service.markReturned(auth('weryfikator'), 'deleg-1', dto);
    // 2026-06-07 < 2026-06-20 → no bump.
    expect(vehicleUpdateSpy).not.toHaveBeenCalled();
  });

  it('sets lastDroveAt when it was null', async () => {
    const { service, vehicleUpdateSpy } = build({
      row: makeRow({ status: 'w_trasie' }),
      vehicleLastDroveAt: null,
    });
    await service.markReturned(auth('weryfikator'), 'deleg-1', dto);
    expect(vehicleUpdateSpy).toHaveBeenCalledTimes(1);
  });

  it('calls the claims auto-recalc with (delegationId, actualReturnAt)', async () => {
    const { service, recalcSpy } = build({ row: makeRow({ status: 'w_trasie' }) });
    await service.markReturned(auth('weryfikator'), 'deleg-1', dto);
    expect(recalcSpy).toHaveBeenCalledTimes(1);
    const [delegationId, actualReturnAt] = recalcSpy.mock.calls[0]!;
    expect(delegationId).toBe('deleg-1');
    expect((actualReturnAt as Date).toISOString()).toBe(
      '2026-06-07T00:00:00.000Z',
    );
  });

  it('rejects returned from gotowy (must go through w_trasie) — 422', async () => {
    const { service, updateSpy, recalcSpy } = build({
      row: makeRow({ status: 'gotowy' }),
    });
    await expect(
      service.markReturned(auth('weryfikator'), 'deleg-1', dto),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(recalcSpy).not.toHaveBeenCalled();
  });
});

// ─── "not in the future" = Warsaw wall-clock now (UWAGI #1, 2026-10-22) ──────
//
// `actualDepartureAt` / `actualReturnAt` are Warsaw wall-clock LABELLED UTC (the
// weryfikator dialogs append `:00Z` to the typed wall-clock), so the guards must
// compare them with `businessWallClockUtc()`, not the real instant `Date.now()`
// — otherwise a wall-clock within the last 1 h (CET) / 2 h (CEST) is rejected as
// "in the future". The literal `2999-01-01` cases above never reach that
// boundary, so the clock is frozen here in both offsets.
//
// Only `Date` is faked: every timer / tick API stays real so the async service
// chain (awaited repository fakes) never stalls. A `jest.spyOn(Date, 'now')`
// would NOT be enough — the helper reads a no-arg `new Date()`.

/** Everything `jest.useFakeTimers` can fake EXCEPT `Date` (global type from @types/jest). */
const NON_DATE_FAKEABLE_APIS: FakeableAPI[] = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
];

/** Shift an ISO instant by whole minutes → ISO string (fixture helper). */
function plusMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

async function captureError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

function expect422(thrown: unknown, code: string): void {
  expect(thrown).toBeInstanceOf(UnprocessableEntityException);
  expect((thrown as UnprocessableEntityException).getResponse()).toMatchObject({
    extensions: { code },
  });
}

describe('DelegationsService — "now" bound is Warsaw wall-clock (UWAGI #1)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: NON_DATE_FAKEABLE_APIS });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe.each([
    {
      season: 'CEST (+02:00)',
      // 10:00 UTC = 12:00 Warsaw → wall-clock-labelled-UTC "now" = 12:00Z.
      realNow: '2026-07-15T10:00:00.000Z',
      warsawNowLabelledUtc: '2026-07-15T12:00:00.000Z',
      // Reported + captured actual departure days before "now", so neither
      // lower bound interferes with the upper-bound assertions.
      departureAt: '2026-07-10T06:00:00.000Z',
      actualDepartureAt: '2026-07-10T08:00:00.000Z',
    },
    {
      season: 'CET (+01:00)',
      // 10:00 UTC = 11:00 Warsaw → wall-clock-labelled-UTC "now" = 11:00Z.
      realNow: '2026-01-15T10:00:00.000Z',
      warsawNowLabelledUtc: '2026-01-15T11:00:00.000Z',
      departureAt: '2026-01-10T07:00:00.000Z',
      actualDepartureAt: '2026-01-10T08:00:00.000Z',
    },
  ])('clock frozen in $season', (c) => {
    beforeEach(() => {
      jest.setSystemTime(new Date(c.realNow));
    });

    // ── markInTransit ──

    it('markInTransit: Warsaw now − 30 min passes (it is AFTER the real UTC instant)', async () => {
      const { service, updateSpy } = build({
        row: makeRow({ status: 'gotowy', departureAt: new Date(c.departureAt) }),
      });
      const actual = plusMinutes(c.warsawNowLabelledUtc, -30);
      // Sanity: the fixture really sits in the buggy window (after real now)
      // and the no-arg `new Date()` is frozen.
      expect(new Date(actual).getTime()).toBeGreaterThan(Date.now());
      expect(new Date().toISOString()).toBe(c.realNow);

      const out = await service.markInTransit(auth('weryfikator'), 'deleg-1', {
        actualDepartureAt: actual,
      });

      expect(out.status).toBe('w_trasie');
      expect(
        (updateSpy.mock.calls[0]![1].actualDepartureAt as Date).toISOString(),
      ).toBe(actual);
    });

    it('markInTransit: Warsaw now + 30 min → 422 DEPARTURE_DATE_FUTURE — writes nothing', async () => {
      const { service, updateSpy } = build({
        row: makeRow({ status: 'gotowy', departureAt: new Date(c.departureAt) }),
      });
      const thrown = await captureError(() =>
        service.markInTransit(auth('weryfikator'), 'deleg-1', {
          actualDepartureAt: plusMinutes(c.warsawNowLabelledUtc, 30),
        }),
      );
      expect422(thrown, 'DEPARTURE_DATE_FUTURE');
      expect(updateSpy).not.toHaveBeenCalled();
    });

    // ── markReturned ──

    it('markReturned: Warsaw now − 30 min passes (it is AFTER the real UTC instant)', async () => {
      const { service, updateSpy } = build({
        row: makeRow({
          status: 'w_trasie',
          departureAt: new Date(c.departureAt),
          actualDepartureAt: new Date(c.actualDepartureAt),
        }),
      });
      const actual = plusMinutes(c.warsawNowLabelledUtc, -30);
      expect(new Date(actual).getTime()).toBeGreaterThan(Date.now());

      const out = await service.markReturned(auth('weryfikator'), 'deleg-1', {
        actualReturnAt: actual,
      });

      expect(out.status).toBe('zjechal');
      expect(
        (updateSpy.mock.calls[0]![1].actualReturnAt as Date).toISOString(),
      ).toBe(actual);
    });

    it('markReturned: Warsaw now + 30 min → 422 RETURN_DATE_FUTURE — writes nothing', async () => {
      const { service, updateSpy, recalcSpy } = build({
        row: makeRow({
          status: 'w_trasie',
          departureAt: new Date(c.departureAt),
          actualDepartureAt: new Date(c.actualDepartureAt),
        }),
      });
      const thrown = await captureError(() =>
        service.markReturned(auth('weryfikator'), 'deleg-1', {
          actualReturnAt: plusMinutes(c.warsawNowLabelledUtc, 30),
        }),
      );
      expect422(thrown, 'RETURN_DATE_FUTURE');
      expect(updateSpy).not.toHaveBeenCalled();
      expect(recalcSpy).not.toHaveBeenCalled();
    });
  });

  // ── lower bound: the reported departure DAY is the WARSAW calendar day ──
  //
  // `departureAt` is a TRUE UTC instant; `actualDepartureAt` is wall-clock
  // labelled UTC. The floor is the Warsaw calendar date of `departureAt` at
  // wall-clock midnight (`startOfBusinessDayUtc`). The former UTC-day
  // truncation put a reported departure between 00:00–01:59 CEST on the
  // PREVIOUS day, so the floor was a day too lenient.
  describe('markInTransit lower bound (reported 2026-07-15 00:30 CEST)', () => {
    // = 2026-07-15 00:30 Warsaw (CEST). UTC-day truncation would give 14 Jul.
    const departureAt = new Date('2026-07-14T22:30:00.000Z');

    beforeEach(() => {
      jest.setSystemTime(new Date('2026-07-20T10:00:00.000Z'));
    });

    it('rejects wall-clock 14 Jul 23:00 (previous Warsaw day) → 422 DEPARTURE_BEFORE_REPORTED', async () => {
      const { service, updateSpy } = build({
        row: makeRow({ status: 'gotowy', departureAt }),
      });
      const thrown = await captureError(() =>
        service.markInTransit(auth('weryfikator'), 'deleg-1', {
          actualDepartureAt: '2026-07-14T23:00:00.000Z',
        }),
      );
      expect422(thrown, 'DEPARTURE_BEFORE_REPORTED');
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('accepts wall-clock 15 Jul 00:10 (same Warsaw day, earlier than the reported 00:30)', async () => {
      const { service, updateSpy } = build({
        row: makeRow({ status: 'gotowy', departureAt }),
      });
      const out = await service.markInTransit(auth('weryfikator'), 'deleg-1', {
        actualDepartureAt: '2026-07-15T00:10:00.000Z',
      });
      expect(out.status).toBe('w_trasie');
      expect(updateSpy).toHaveBeenCalledTimes(1);
    });
  });
});

// ─── cancel ──────────────────────────────────────────────────

describe('DelegationsService.cancel — admin (Phase 7 REWORK)', () => {
  const dto: CancelDelegationDto = { reason: 'rejs sorvался' };

  it.each(['zgloszony', 'gotowy', 'w_trasie'] as const)(
    'admin anulates any active status (%s)',
    async (status) => {
      const { service, updateSpy } = build({ row: makeRow({ status }) });
      const out = await service.cancel(auth('admin'), 'deleg-1', dto);
      expect(out.status).toBe('anulowany');
      expect(updateSpy.mock.calls[0]![1]).toMatchObject({
        status: 'anulowany',
      });
    },
  );

  it.each(['zjechal', 'anulowany'] as const)(
    'admin cannot anulate a terminal status (%s) — 409',
    async (status) => {
      const { service, updateSpy } = build({ row: makeRow({ status }) });
      await expect(
        service.cancel(auth('admin'), 'deleg-1', dto),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(updateSpy).not.toHaveBeenCalled();
    },
  );
});

describe('DelegationsService.cancel — carrier (unchanged)', () => {
  const dto: CancelDelegationDto = {};

  it('carrier anulates their OWN zgloszony', async () => {
    const { service, updateSpy } = build({
      row: makeRow({ status: 'zgloszony', carrierId: CARRIER_ID }),
    });
    const out = await service.cancel(
      auth('przewoznik', CARRIER_USER),
      'deleg-1',
      dto,
    );
    expect(out.status).toBe('anulowany');
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it("carrier cannot cancel a non-zgloszony status (gotowy) — 409", async () => {
    const { service, updateSpy } = build({
      row: makeRow({ status: 'gotowy', carrierId: CARRIER_ID }),
    });
    await expect(
      service.cancel(auth('przewoznik', CARRIER_USER), 'deleg-1', dto),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("carrier cannot cancel another carrier's outing — 403", async () => {
    const { service, updateSpy } = build({
      row: makeRow({ status: 'zgloszony', carrierId: 'other-carrier' }),
    });
    await expect(
      service.cancel(auth('przewoznik', CARRIER_USER), 'deleg-1', dto),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(updateSpy).not.toHaveBeenCalled();
  });
});
