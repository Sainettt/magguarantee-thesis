// docs/33 stage 3b — the delegations side of the porozumienie time rules:
//   - add(): `lateNotice` snapshot from the persisted `reportedAt` (§4.5, 21);
//   - cancel(): the manual cancel stamp, carrier and admin branches;
//   - markInTransit(): GPS + break snapshots in the status-flip update (§4.4,
//     §4.6), with night times (docs/33 §6, docs/19 #16), and the document
//     snapshots (porozumienie, carrier documents — decision 2026-11-18);
//   - toDto(): carrier vs internal visibility (decision 17);
//   - eligibility(): `minNoticeHours`;
//   - list(?claimable=true): `claimIneligibleReason` per item (§4.8).
//
// Fixtures are zone-independent; the suite must pass with the jest run under
// `TZ=UTC` and under `TZ=Europe/Warsaw` (jest sandboxes `process.env`, so the
// zone is set on the command line).

import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import {
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  DELEGATION_TIME_RULES_CONFIG_KEYS,
  VEHICLE_NOT_GUARANTEED,
  type DelegationFilters,
  type SubmitDelegationDto,
} from '@magguarantee/shared';

import type { Env } from '../../config/env.schema';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type { ClaimsService } from '../claims/claims.service';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import type {
  DelegationRow,
  DelegationsRepository,
  DepartureSnapshotInputs,
} from './delegations.repository';
import { DelegationsService, isReturnOverdue } from './delegations.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';

const CARRIER_ID = 'carrier-1';
const CARRIER_USER = 'user-carrier';
const VEHICLE_ID = 'veh-1';
const APPROVED_SCAN = {
  category: 'agreement',
  status: 'approved',
  expiresAt: null,
  deletedAt: null,
} as const;

function auth(role: AuthUser['role'], sub = `u-${role}`): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: role,
    email: `${role}@example.com`,
    name: role,
    mustChangePassword: false,
  });
}

function day(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

function makeRow(overrides: Partial<DelegationRow> = {}): DelegationRow {
  return {
    id: 'deleg-1',
    vehicleId: VEHICLE_ID,
    vehicle: {
      id: VEHICLE_ID,
      plateNumber: 'PL123',
      sideNumber: '117',
      agreement: true,
      agreementScans: [APPROVED_SCAN],
      gpsDeviceNumber: 'GPS-LIVE',
      rateDe: 1.1,
      rateUe: 1.2,
      rateExport: 1.3,
      rateImport: 1.4,
      ratesPlusTolls: false,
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
    departureAt: new Date('2026-11-17T08:00:00+01:00'),
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: day('2026-11-20'),
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status: 'gotowy',
    actualDepartureAt: null,
    actualReturnAt: null,
    reportedById: CARRIER_USER,
    reportedBy: null,
    reportedAt: new Date('2026-11-10T08:00:00Z'),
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
    createdAt: new Date('2026-11-10T08:00:00Z'),
    updatedAt: new Date('2026-11-10T08:00:00Z'),
    deletedAt: null,
    ...overrides,
  };
}

/** An approved, live company document of the carrier. */
function carrierDoc(category: 'insurance' | 'ceidg' | 'krs' | 'cabotage_de_insurance') {
  return { category, status: 'approved' as const, expiresAt: null, deletedAt: null };
}

/** The documents half of the inputs: on porozumienie, OCP + CEIDG approved. */
const DOCUMENTS_COMPLETE: Pick<DepartureSnapshotInputs, 'agreement' | 'carrierDocuments'> = {
  agreement: { agreement: true, attachments: [APPROVED_SCAN] },
  carrierDocuments: {
    registryKind: 'ceidg',
    cabotageDe: false,
    files: [carrierDoc('insurance'), carrierDoc('ceidg')],
  },
};

const NO_SNAPSHOT_INPUTS: DepartureSnapshotInputs = {
  gpsDeviceNumber: null,
  lastReturnAt: null,
  ...DOCUMENTS_COMPLETE,
};

interface BuildOptions {
  row?: DelegationRow;
  listRows?: DelegationRow[];
  config?: Map<string, string>;
  snapshotInputs?: DepartureSnapshotInputs;
  deadlineWorkingDays?: number;
}

function build(opts: BuildOptions = {}) {
  const row = opts.row ?? makeRow();
  const create = jest.fn(async (data: Record<string, unknown>) =>
    makeRow({
      id: 'deleg-new',
      status: 'zgloszony',
      departureAt: data.departureAt as Date,
      reportedAt: data.reportedAt as Date,
      lateNotice: data.lateNotice as boolean,
    }),
  );
  const update = jest.fn(async (id: string, data: Partial<DelegationRow>) => ({
    ...row,
    ...data,
    id,
  }));
  const findDepartureSnapshotInputs = jest.fn(async () => opts.snapshotInputs ?? NO_SNAPSHOT_INPUTS);
  const findAppConfigValues = jest.fn(async () => opts.config ?? new Map<string, string>());
  const delegations = {
    create,
    update,
    findById: jest.fn(async () => row),
    findActiveByVehicle: jest.fn(async () => null),
    findActiveByTrailer: jest.fn(async () => null),
    findActiveByDriver: jest.fn(async () => null),
    findAppConfigValues,
    findDepartureSnapshotInputs,
    list: jest.fn(async () => opts.listRows ?? [row]),
  } as unknown as DelegationsRepository;
  const carriers = {
    findIdByUserId: jest.fn(async (userId: string) => (userId === CARRIER_USER ? CARRIER_ID : null)),
  } as unknown as CarriersRepository;
  const vehicles = {
    findById: jest.fn(async () => ({
      id: VEHICLE_ID,
      carrierId: CARRIER_ID,
      plateNumber: 'PL123',
      active: true,
      // Stage A (2026-11-13): `add()` needs a planista AND a team.
      plannerId: 'plan-1',
      dispatchTeamId: 'team-1',
      lastDroveAt: null,
      pendingFields: [],
    })),
    update: jest.fn(async () => ({})),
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
    forCarrier: jest.fn(async () => ({ ready: true })),
  } as unknown as CarrierReadinessService;
  const claims = {
    recalcDepartureFromDelegation: jest.fn(async () => undefined),
  } as unknown as ClaimsService;
  const config =
    opts.deadlineWorkingDays === undefined
      ? undefined
      : ({
          get: (key: string) =>
            key === 'GUARANTEE_DEADLINE_WORKING_DAYS' ? opts.deadlineWorkingDays : undefined,
        } as unknown as ConfigService<Env, true>);
  const service = new DelegationsService(
    delegations,
    carriers,
    vehicles,
    drivers,
    trailers,
    readiness,
    claims,
    undefined,
    undefined,
    config,
  );
  return { service, create, update, findDepartureSnapshotInputs, findAppConfigValues };
}

// ─── add(): lateNotice ───────────────────────────────────

describe('DelegationsService.add — lateNotice snapshot (docs/33 §4.5)', () => {
  const NOW = new Date('2026-11-06T10:00:00.000Z');
  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  function dto(departureAt: string): SubmitDelegationDto {
    return {
      vehicleId: VEHICLE_ID,
      trailerId: 'trl-1',
      driverId: 'drv-1',
      departureAt,
      departureCountry: 'PL',
      departurePostalCode: '00-001',
      plannedReturnAt: '2026-11-20',
      returnCountry: 'PL',
      returnPostalCode: '00-001',
    } as SubmitDelegationDto;
  }

  it('72 h ahead → false; reportedAt is the persisted "now" and is passed explicitly', async () => {
    const { service, create, findAppConfigValues } = build();
    const out = await service.add(auth('przewoznik', CARRIER_USER), dto('2026-11-09T10:00:00.000Z'));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ reportedAt: NOW, lateNotice: false }),
    );
    expect(out.lateNotice).toBe(false);
    expect(findAppConfigValues).toHaveBeenCalledWith(
      expect.arrayContaining([DELEGATION_TIME_RULES_CONFIG_KEYS.minNoticeHours]),
    );
  });

  it('exactly 48 h ahead → NOT late (threshold inclusive)', async () => {
    const { service, create } = build();
    await service.add(auth('przewoznik', CARRIER_USER), dto('2026-11-08T10:00:00.000Z'));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ lateNotice: false }));
  });

  it('47 h 59 min ahead → late; the DTO carries it', async () => {
    const { service, create } = build();
    const out = await service.add(auth('przewoznik', CARRIER_USER), dto('2026-11-08T09:59:00.000Z'));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ lateNotice: true }));
    expect(out.lateNotice).toBe(true);
  });

  it('AppConfig row 24 → 30 h ahead is in time', async () => {
    const { service, create } = build({
      config: new Map([[DELEGATION_TIME_RULES_CONFIG_KEYS.minNoticeHours, '24']]),
    });
    await service.add(auth('przewoznik', CARRIER_USER), dto('2026-11-07T16:00:00.000Z'));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ lateNotice: false }));
  });

  it('AppConfig row missing → shared default 48 h: 30 h ahead is late', async () => {
    const { service, create } = build({ config: new Map() });
    await service.add(auth('przewoznik', CARRIER_USER), dto('2026-11-07T16:00:00.000Z'));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ lateNotice: true }));
  });

  it('AppConfig value unusable → default 48 h + a warning (no throw)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { service, create } = build({
        config: new Map([[DELEGATION_TIME_RULES_CONFIG_KEYS.minNoticeHours, 'abc']]),
      });
      await service.add(auth('przewoznik', CARRIER_USER), dto('2026-11-07T16:00:00.000Z'));
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ lateNotice: true }));
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ keys: [DELEGATION_TIME_RULES_CONFIG_KEYS.minNoticeHours] }),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

// ─── cancel(): manual stamp ──────────────────────────────

describe('DelegationsService.cancel — manual cancel stamp (docs/33 §5)', () => {
  const NOW = new Date('2026-11-06T10:00:00.000Z');
  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  it('admin branch stamps manual / now / the admin', async () => {
    const { service, update } = build({ row: makeRow({ status: 'gotowy' }) });
    const out = await service.cancel(auth('admin', 'admin-1'), 'deleg-1', {});
    expect(update).toHaveBeenCalledWith(
      'deleg-1',
      expect.objectContaining({
        status: 'anulowany',
        cancelReason: 'manual',
        cancelledAt: NOW,
        cancelledById: 'admin-1',
      }),
    );
    expect(out.cancelReason).toBe('manual');
    expect(out.cancelledAt).toBe(NOW.toISOString());
  });

  it('carrier branch stamps manual / now / the carrier user', async () => {
    const { service, update } = build({ row: makeRow({ status: 'zgloszony' }) });
    await service.cancel(auth('przewoznik', CARRIER_USER), 'deleg-1', { reason: 'zmiana planów' });
    expect(update).toHaveBeenCalledWith(
      'deleg-1',
      expect.objectContaining({
        status: 'anulowany',
        cancelReason: 'manual',
        cancelledAt: NOW,
        cancelledById: CARRIER_USER,
      }),
    );
  });

  it('a refused cancel writes no stamp', async () => {
    const { service, update } = build({ row: makeRow({ status: 'gotowy' }) });
    await expect(service.cancel(auth('przewoznik', CARRIER_USER), 'deleg-1', {})).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
  });
});

// ─── markInTransit(): snapshots ──────────────────────────

describe(
  'DelegationsService.markInTransit — GPS + break snapshots',
  () => {
    // Wed 18.11.2026 12:00 Warsaw — after the actual departures used below.
    beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2026-11-18T11:00:00Z')));
    afterEach(() => jest.useRealTimers());

    const admin = auth('weryfikator', 'wer-1');

    it('device mounted + last zjechał typed 23:30 → number, wall-clock anchor day, +10 working days', async () => {
      const { service, update, findDepartureSnapshotInputs } = build({
        snapshotInputs: {
          ...NO_SNAPSHOT_INPUTS,
          gpsDeviceNumber: 'GPS-7',
          lastReturnAt: new Date('2026-11-02T23:30:00Z'),
        },
      });
      const out = await service.markInTransit(admin, 'deleg-1', {
        actualDepartureAt: '2026-11-18T06:00:00Z',
      });
      expect(findDepartureSnapshotInputs).toHaveBeenCalledWith(VEHICLE_ID, 'deleg-1');
      // ONE update — the snapshots ride with the status flip.
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(
        'deleg-1',
        expect.objectContaining({
          status: 'w_trasie',
          gpsDeviceNumberAtDeparture: 'GPS-7',
          agreementEffectiveAtDeparture: true,
          carrierDocsCompleteAtDeparture: true,
          breakAnchorAt: day('2026-11-02'),
          breakDeadlineAt: day('2026-11-17'),
        }),
      );
      expect(out).toMatchObject({
        hasGpsAtDeparture: true,
        gpsDeviceNumberAtDeparture: 'GPS-7',
        breakAnchorAt: '2026-11-02',
        breakDeadlineAt: '2026-11-17',
        // planned Tue 17.11 = deadline day; actually left Wed 18.11.
        plannedPastBreakDeadline: false,
        pastBreakDeadline: true,
      });
    });

    it('no device → null snapshot (hasGpsAtDeparture false); anchor still taken', async () => {
      const { service, update } = build({
        snapshotInputs: { ...NO_SNAPSHOT_INPUTS, lastReturnAt: new Date('2026-11-02T10:00:00Z') },
      });
      const out = await service.markInTransit(admin, 'deleg-1', {
        actualDepartureAt: '2026-11-17T07:00:00Z',
      });
      expect(update.mock.calls[0]![1]).toMatchObject({
        gpsDeviceNumberAtDeparture: null,
        breakAnchorAt: day('2026-11-02'),
      });
      expect(out.hasGpsAtDeparture).toBe(false);
      expect(out.pastBreakDeadline).toBe(false);
    });

    // 2026-11-12: a vehicle's FIRST wyjazd has no break — the former fallback
    // anchor `effectiveAgreementSince` flagged first departures «po terminie
    // przerwy». The vehicle is «na porozumieniu» here (`makeRow`: flag +
    // approved scan) and the departure is weeks after any agreement date, yet
    // nothing is snapshotted.
    it('first wyjazd (never returned) → both break snapshots null, flags null, never «po terminie»', async () => {
      const { service, update } = build({
        snapshotInputs: { ...NO_SNAPSHOT_INPUTS, gpsDeviceNumber: 'GPS-7' },
      });
      const out = await service.markInTransit(admin, 'deleg-1', {
        actualDepartureAt: '2026-11-18T06:00:00Z',
      });
      expect(update.mock.calls[0]![1]).toMatchObject({
        gpsDeviceNumberAtDeparture: 'GPS-7',
        breakAnchorAt: null,
        breakDeadlineAt: null,
      });
      expect(out).toMatchObject({
        breakAnchorAt: null,
        breakDeadlineAt: null,
        pastBreakDeadline: null,
        plannedPastBreakDeadline: null,
      });
    });

    it('the deadline length is the env GUARANTEE_DEADLINE_WORKING_DAYS (12 → 19.11)', async () => {
      const { service, update } = build({
        deadlineWorkingDays: 12,
        snapshotInputs: { ...NO_SNAPSHOT_INPUTS, lastReturnAt: new Date('2026-11-02T10:00:00Z') },
      });
      const out = await service.markInTransit(admin, 'deleg-1', {
        actualDepartureAt: '2026-11-18T06:00:00Z',
      });
      expect(update.mock.calls[0]![1]).toMatchObject({ breakDeadlineAt: day('2026-11-19') });
      expect(out.pastBreakDeadline).toBe(false);
    });

    it('night departure: planned 00:30 CET (previous UTC day) and actual wall-clock 23:30', async () => {
      const { service } = build({
        // Wed 18.11 00:30 CET = 17.11 23:30Z — planned Warsaw day 18.11.
        row: makeRow({ departureAt: new Date('2026-11-17T23:30:00Z') }),
        snapshotInputs: { ...NO_SNAPSHOT_INPUTS, lastReturnAt: new Date('2026-11-02T10:00:00Z') },
      });
      const out = await service.markInTransit(admin, 'deleg-1', {
        // Wall-clock Wed 18.11 00:45 labelled Z.
        actualDepartureAt: '2026-11-18T00:45:00Z',
      });
      expect(out).toMatchObject({
        breakDeadlineAt: '2026-11-17',
        plannedPastBreakDeadline: true,
        pastBreakDeadline: true,
      });
    });

    it('an illegal transition reads and writes nothing', async () => {
      const { service, update, findDepartureSnapshotInputs } = build({
        row: makeRow({ status: 'zgloszony' }),
      });
      await expect(
        service.markInTransit(admin, 'deleg-1', { actualDepartureAt: '2026-11-18T06:00:00Z' }),
      ).rejects.toThrow();
      expect(findDepartureSnapshotInputs).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });
  },
);

// User decision 2026-11-18 — the document state at departure, judged by the
// shared predicates over the inputs read in the transition's transaction.
describe('DelegationsService.markInTransit — document snapshots (porozumienie, carrier documents)', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2026-11-18T11:00:00Z')));
  afterEach(() => jest.useRealTimers());

  const weryfikator = auth('weryfikator', 'wer-1');
  const docs = NO_SNAPSHOT_INPUTS.carrierDocuments;

  async function snapshotsFor(inputs: Partial<DepartureSnapshotInputs>) {
    const { service, update } = build({ snapshotInputs: { ...NO_SNAPSHOT_INPUTS, ...inputs } });
    await service.markInTransit(weryfikator, 'deleg-1', { actualDepartureAt: '2026-11-18T06:00:00Z' });
    expect(update).toHaveBeenCalledTimes(1);
    const data = update.mock.calls[0]![1] as Record<string, unknown>;
    // Same update as the status flip.
    expect(data.status).toBe('w_trasie');
    return {
      agreement: data.agreementEffectiveAtDeparture,
      documents: data.carrierDocsCompleteAtDeparture,
    };
  }

  it('on porozumienie + every company document → true / true', async () => {
    await expect(snapshotsFor({})).resolves.toEqual({ agreement: true, documents: true });
  });

  it.each<[string, DepartureSnapshotInputs['agreement'], boolean]>([
    ['flag + EXPIRED approved scan (still counts)', { agreement: true, attachments: [{ ...APPROVED_SCAN, expiresAt: '2020-01-01' }] }, true],
    ['flag + pending scan only', { agreement: true, attachments: [{ ...APPROVED_SCAN, status: 'pending' }] }, false],
    ['flag + rejected scan only', { agreement: true, attachments: [{ ...APPROVED_SCAN, status: 'rejected' }] }, false],
    ['flag, no scan', { agreement: true, attachments: [] }, false],
    ['flag off + approved scan', { agreement: false, attachments: [APPROVED_SCAN] }, false],
    ['flag null + approved scan', { agreement: null, attachments: [APPROVED_SCAN] }, false],
  ])('porozumienie: %s → %s', async (_label, agreement, expected) => {
    await expect(snapshotsFor({ agreement })).resolves.toMatchObject({ agreement: expected, documents: true });
  });

  it.each<[string, DepartureSnapshotInputs['carrierDocuments'], boolean]>([
    ['no OCP', { ...docs, files: [carrierDoc('ceidg')] }, false],
    ['OCP only pending', { ...docs, files: [{ ...carrierDoc('insurance'), status: 'pending' }, carrierDoc('ceidg')] }, false],
    ['no registry kind chosen', { ...docs, registryKind: null }, false],
    ['KRS carrier with a CEIDG file only', { ...docs, registryKind: 'krs' }, false],
    ['kabotaż DE without its policy', { ...docs, cabotageDe: true }, false],
    [
      'kabotaż DE with its policy',
      { ...docs, cabotageDe: true, files: [...docs.files, carrierDoc('cabotage_de_insurance')] },
      true,
    ],
  ])('carrier documents: %s → %s', async (_label, carrierDocuments, expected) => {
    await expect(snapshotsFor({ carrierDocuments })).resolves.toMatchObject({
      agreement: true,
      documents: expected,
    });
  });

  it('nothing found → false / false, never null', async () => {
    await expect(
      snapshotsFor({
        agreement: { agreement: null, attachments: [] },
        carrierDocuments: { registryKind: null, cabotageDe: false, files: [] },
      }),
    ).resolves.toEqual({ agreement: false, documents: false });
  });

  it('the inputs read in the transaction decide — not the vehicle mini loaded with the row', async () => {
    const { service, update } = build({
      // The row mini says «not on porozumienie»; the transaction read says yes.
      row: makeRow({ vehicle: { ...makeRow().vehicle!, agreement: false, agreementScans: [] } }),
      snapshotInputs: NO_SNAPSHOT_INPUTS,
    });
    await service.markInTransit(weryfikator, 'deleg-1', { actualDepartureAt: '2026-11-18T06:00:00Z' });
    expect(update.mock.calls[0]![1]).toMatchObject({ agreementEffectiveAtDeparture: true });
  });
});

// ─── toDto(): visibility (decision 17) ───────────────────

describe('DelegationsService.toDto — docs/33 fields per audience', () => {
  const departed = makeRow({
    status: 'zjechal',
    departureAt: new Date('2026-11-17T08:00:00+01:00'),
    actualDepartureAt: new Date('2026-11-18T06:00:00Z'),
    actualReturnAt: new Date('2026-11-20T15:00:00Z'),
    gpsDeviceNumberAtDeparture: 'GPS-7',
    breakAnchorAt: day('2026-11-02'),
    breakDeadlineAt: day('2026-11-17'),
    lateNotice: true,
  });

  it('carrier: booleans and stamps yes, numbers / break / «po terminie» no', () => {
    const { service } = build();
    const out = service.toDto(departed, auth('przewoznik', CARRIER_USER));
    expect(out).toMatchObject({
      lateNotice: true,
      hasGpsAtDeparture: true,
      gpsDeviceNumberAtDeparture: null,
      breakAnchorAt: null,
      breakDeadlineAt: null,
      pastBreakDeadline: null,
      plannedPastBreakDeadline: null,
      cancelReason: null,
      restoredAt: null,
    });
    expect(out.vehicle).toMatchObject({ hasGpsDevice: true, gpsDeviceNumber: null });
    expect(out.vehicle).not.toHaveProperty('agreementScans');
    expect(out).not.toHaveProperty('claimIneligibleReason');
  });

  it.each(['opiekun', 'admin', 'planista', 'dyspozytor', 'eksport', 'weryfikator'] as const)(
    '%s: device numbers, break snapshots and the ready flags',
    (role) => {
      const { service } = build();
      const out = service.toDto(departed, auth(role));
      expect(out).toMatchObject({
        hasGpsAtDeparture: true,
        gpsDeviceNumberAtDeparture: 'GPS-7',
        breakAnchorAt: '2026-11-02',
        breakDeadlineAt: '2026-11-17',
        pastBreakDeadline: true,
        plannedPastBreakDeadline: false,
      });
      expect(out.vehicle).toMatchObject({ hasGpsDevice: true, gpsDeviceNumber: 'GPS-LIVE' });
      expect(out.vehicle).not.toHaveProperty('agreementScans');
    },
  );

  it('no viewer (internal mapping) → internal view', () => {
    const { service } = build();
    expect(service.toDto(departed).gpsDeviceNumberAtDeparture).toBe('GPS-7');
  });

  it('vehicle without a live device → hasGpsDevice false, number null', () => {
    const { service } = build();
    const row = makeRow({ vehicle: { ...makeRow().vehicle!, gpsDeviceNumber: null } });
    expect(service.toDto(row, auth('weryfikator')).vehicle).toMatchObject({
      hasGpsDevice: false,
      gpsDeviceNumber: null,
    });
  });

  it('cancel / restore stamps go to every role', () => {
    const { service } = build();
    const cancelled = makeRow({
      status: 'zgloszony',
      cancelReason: 'auto_stale',
      cancelledAt: new Date('2026-11-12T05:55:00Z'),
      restoredAt: new Date('2026-11-12T09:00:00Z'),
      restoredById: 'admin-1',
      restoredBy: { id: 'admin-1', login: 'admin', name: 'Admin' },
    });
    expect(service.toDto(cancelled, auth('przewoznik', CARRIER_USER))).toMatchObject({
      cancelReason: 'auto_stale',
      cancelledAt: '2026-11-12T05:55:00.000Z',
      cancelledBy: null,
      restoredAt: '2026-11-12T09:00:00.000Z',
      restoredBy: { id: 'admin-1', login: 'admin', name: 'Admin' },
    });
  });
});

// ─── eligibility(): minNoticeHours ───────────────────────

describe('DelegationsService.eligibility — minNoticeHours (docs/33 §4.5)', () => {
  it('returns the AppConfig threshold', async () => {
    const { service } = build({
      config: new Map([[DELEGATION_TIME_RULES_CONFIG_KEYS.minNoticeHours, '72']]),
    });
    await expect(service.eligibility(auth('przewoznik', CARRIER_USER))).resolves.toEqual({
      canCreate: true,
      minNoticeHours: 72,
    });
  });
});

// ─── list(?claimable=true): reasons ──────────────────────

describe('DelegationsService.list — claimable picker reasons (docs/33 §4.8, docs/14 §22.5)', () => {
  const finished = (id: string, overrides: Partial<DelegationRow>): DelegationRow =>
    makeRow({
      id,
      status: 'zjechal',
      gpsDeviceNumberAtDeparture: 'GPS-7',
      lateNotice: false,
      ...overrides,
    });
  const rows = [
    finished('ok', {}),
    finished('no-agreement', {
      vehicle: { ...makeRow().vehicle!, agreementScans: [{ ...APPROVED_SCAN, status: 'pending' }] },
      gpsDeviceNumberAtDeparture: null,
      lateNotice: true,
    }),
    finished('no-gps', { gpsDeviceNumberAtDeparture: null, lateNotice: true }),
    finished('late', { lateNotice: true }),
    // User decision 2026-11-18 — the departure snapshot wins over the mini.
    finished('scan-deleted-since', {
      agreementEffectiveAtDeparture: true,
      vehicle: { ...makeRow().vehicle!, agreementScans: [] },
    }),
    finished('uploaded-since', { agreementEffectiveAtDeparture: false }),
  ];
  const filters = (overrides: Partial<DelegationFilters> = {}): DelegationFilters =>
    ({ limit: 50, ...overrides }) as DelegationFilters;

  it('carrier ?claimable=true → every item carries its first failing gate (or null)', async () => {
    const { service } = build({ listRows: rows });
    const out = await service.list(auth('przewoznik', CARRIER_USER), filters({ claimable: true }));
    expect(out.items.map((i) => [i.id, i.claimIneligibleReason])).toEqual([
      ['ok', null],
      ['no-agreement', VEHICLE_NOT_GUARANTEED],
      ['no-gps', DELEGATION_NO_GPS_AT_DEPARTURE],
      ['late', DELEGATION_LATE_NOTICE],
      ['scan-deleted-since', null],
      ['uploaded-since', VEHICLE_NOT_GUARANTEED],
    ]);
  });

  it('carrier without ?claimable → the same reasons on finished wyjazdy without a wniosek (docs/42 stage 2)', async () => {
    const { service } = build({ listRows: rows });
    const out = await service.list(auth('przewoznik', CARRIER_USER), filters());
    expect(out.items.map((i) => [i.id, i.claimIneligibleReason])).toEqual([
      ['ok', null],
      ['no-agreement', VEHICLE_NOT_GUARANTEED],
      ['no-gps', DELEGATION_NO_GPS_AT_DEPARTURE],
      ['late', DELEGATION_LATE_NOTICE],
      ['scan-deleted-since', null],
      ['uploaded-since', VEHICLE_NOT_GUARANTEED],
    ]);
  });

  it('carrier without ?claimable → no reason key on a wyjazd with a wniosek or not yet finished', async () => {
    const listRows = [
      finished('claimed', { claimId: 'claim-1', claimNrZgl: 'GWA/001/11/26', lateNotice: true }),
      makeRow({ id: 'in-transit', status: 'w_trasie', lateNotice: true }),
      makeRow({ id: 'ready', status: 'gotowy' }),
      makeRow({ id: 'cancelled', status: 'anulowany' }),
      finished('open', {}),
    ];
    const { service } = build({ listRows });
    const out = await service.list(auth('przewoznik', CARRIER_USER), filters());
    const withKey = out.items.filter((i) => 'claimIneligibleReason' in i).map((i) => i.id);
    expect(withKey).toEqual(['open']);
  });

  it.each(['admin', 'opiekun', 'planista', 'eksport', 'weryfikator'] as const)(
    '%s list (no flag) carries no reason key',
    async (role) => {
      const { service } = build({ listRows: rows });
      const out = await service.list(auth(role), filters({ includeHistory: true }));
      for (const item of out.items) expect(item).not.toHaveProperty('claimIneligibleReason');
    },
  );

  it('a staff role sending ?claimable=true gets no reason key (carrier-only flag)', async () => {
    const { service } = build({ listRows: rows });
    const out = await service.list(auth('admin'), filters({ claimable: true }));
    for (const item of out.items) expect(item).not.toHaveProperty('claimIneligibleReason');
  });
});

// ─── docs/42 stage 2 — claimNrZgl, returnOverdue ──────────

describe('isReturnOverdue — «Powrót opóźniony» (docs/14 §27.6, P5a)', () => {
  const inTransit = (plannedReturnAt: string) =>
    ({ status: 'w_trasie', plannedReturnAt: day(plannedReturnAt) }) as const;

  it('the plan day itself is not late (last second of the Warsaw day, winter)', () => {
    // 2026-11-20 23:59:59 CET = 22:59:59Z.
    expect(isReturnOverdue(inTransit('2026-11-20'), new Date('2026-11-20T22:59:59.999Z'))).toBe(false);
  });

  it('the next Warsaw midnight is late (winter: 23:00Z)', () => {
    expect(isReturnOverdue(inTransit('2026-11-20'), new Date('2026-11-20T23:00:00.000Z'))).toBe(true);
  });

  it('summer time: the next Warsaw midnight is 22:00Z', () => {
    expect(isReturnOverdue(inTransit('2026-07-10'), new Date('2026-07-10T21:59:59.999Z'))).toBe(false);
    expect(isReturnOverdue(inTransit('2026-07-10'), new Date('2026-07-10T22:00:00.000Z'))).toBe(true);
  });

  it('DST end (2026-10-25, a 25-hour day): late from the CET midnight, 23:00Z', () => {
    // The plan day starts in CEST (22:00Z on the 24th) and ends in CET.
    expect(isReturnOverdue(inTransit('2026-10-25'), new Date('2026-10-25T22:00:00.000Z'))).toBe(false);
    expect(isReturnOverdue(inTransit('2026-10-25'), new Date('2026-10-25T22:59:59.999Z'))).toBe(false);
    expect(isReturnOverdue(inTransit('2026-10-25'), new Date('2026-10-25T23:00:00.000Z'))).toBe(true);
  });

  it('DST start (2026-03-29, a 23-hour day): late from the CEST midnight, 22:00Z', () => {
    expect(isReturnOverdue(inTransit('2026-03-29'), new Date('2026-03-29T21:59:59.999Z'))).toBe(false);
    expect(isReturnOverdue(inTransit('2026-03-29'), new Date('2026-03-29T22:00:00.000Z'))).toBe(true);
  });

  it('the day before the plan is not late', () => {
    expect(isReturnOverdue(inTransit('2026-11-20'), new Date('2026-11-19T12:00:00.000Z'))).toBe(false);
  });

  it.each(['zgloszony', 'gotowy', 'zjechal', 'anulowany'] as const)(
    '%s → false even long after the plan day',
    (status) => {
      expect(
        isReturnOverdue(
          { status, plannedReturnAt: day('2026-11-20') },
          new Date('2026-12-20T12:00:00.000Z'),
        ),
      ).toBe(false);
    },
  );
});

describe('DelegationsService.toDto — claimNrZgl, returnOverdue (docs/42 stage 2)', () => {
  // 2026-11-21 00:30 Warsaw — one day after the plan day of the fixture.
  beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2026-11-20T23:30:00.000Z')));
  afterEach(() => jest.useRealTimers());

  const late = makeRow({
    status: 'w_trasie',
    plannedReturnAt: day('2026-11-20'),
    claimId: null,
  });

  it.each(['przewoznik', 'admin', 'opiekun', 'planista', 'dyspozytor', 'eksport', 'weryfikator'] as const)(
    '%s: returnOverdue is computed by the server at read time',
    (role) => {
      const { service } = build();
      const viewer = role === 'przewoznik' ? auth(role, CARRIER_USER) : auth(role);
      expect(service.toDto(late, viewer).returnOverdue).toBe(true);
      expect(service.toDto({ ...late, plannedReturnAt: day('2026-11-21') }, viewer).returnOverdue).toBe(false);
    },
  );

  it('claimNrZgl: the wniosek number next to its id; null without one or on a hand-built row', () => {
    const { service } = build();
    const viewer = auth('przewoznik', CARRIER_USER);
    expect(
      service.toDto(makeRow({ status: 'zjechal', claimId: 'claim-1', claimNrZgl: 'GWA/007/11/26' }), viewer),
    ).toMatchObject({ claimId: 'claim-1', claimNrZgl: 'GWA/007/11/26', returnOverdue: false });
    expect(service.toDto(makeRow(), viewer)).toMatchObject({ claimId: null, claimNrZgl: null });
  });
});
