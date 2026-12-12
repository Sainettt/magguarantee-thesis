// docs/33 stage 3b — the claims side of the porozumienie time rules:
//   - `_resolveDelegationContext` (shared by POST /claims/preview and
//     POST /claims): after «not yours» / «already has a wniosek», the gates
//     porozumienie → GPS → 48 h, each its own 422 code in the single-code
//     `extensions` envelope, then the existing `zjechal` rule (§4.5–4.8);
//     porozumienie = the `w_trasie` snapshot, strict, «now» only without one
//     (user decision 2026-11-18);
//   - `GET /claims/:nrZgl` — the staff-only `delegationBreak` block (§4.4),
//     with the `boardIdleDays` gate (`claims.verify`).
//
// Fixtures are zone-independent (DAYs at UTC midnight, instants with explicit
// offsets); run the jest suite under TZ=UTC and TZ=Europe/Warsaw.

import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  breakDeadlineDay,
  CARRIER_DATA_INCOMPLETE,
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  FALLBACK_WEEK_LIMIT,
  VEHICLE_NOT_GUARANTEED,
  type AgreementScanLike,
  type KmCalcResult,
  type PreviewClaimDto,
  type SubmitClaimDto,
} from '@magguarantee/shared';

import type { AuditWriter } from '../audit/audit.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import { CarriersRepository } from '../carriers/carriers.repository';
import type {
  DelegationRow,
  DelegationsRepository,
} from '../delegations/delegations.repository';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { KmCalcService } from '../km-calc/km-calc.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehicleDailyKmRepository } from '../vehicles/vehicle-daily-km.repository';
import type { VehicleRow, VehiclesRepository } from '../vehicles/vehicles.repository';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { ClaimsService } from './claims.service';
import type { ClaimRow, ClaimsRepository } from './claims.repository';
import type { NrZglService } from './nr-zgl.service';

// ─── fixtures ────────────────────────────────────────────────

const CARRIER_ID = 'c-1';
const CARRIER_USER = 'u-przewoznik-1';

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

function scan(overrides: Partial<AgreementScanLike> = {}): AgreementScanLike {
  return { category: 'agreement', status: 'approved', expiresAt: null, deletedAt: null, ...overrides };
}

/** A finished (`zjechal`) wyjazd that passes every gate unless overridden. */
function makeDelegation(
  overrides: Partial<DelegationRow> = {},
  vehicle: Partial<NonNullable<DelegationRow['vehicle']>> = {},
): DelegationRow {
  return {
    id: 'deleg-1',
    vehicleId: 'v-1',
    vehicle: {
      id: 'v-1',
      plateNumber: 'WX12345',
      sideNumber: null,
      agreement: true,
      agreementScans: [scan()],
      gpsDeviceNumber: 'GPS-LIVE',
      rateDe: null,
      rateUe: null,
      rateExport: null,
      rateImport: null,
      ratesPlusTolls: false,
      plannerId: null,
      dispatchTeamId: null,
      dispatchTeam: null,
      planner: null,
      ...vehicle,
    },
    plannerId: null,
    planner: null,
    trailerId: 'trl-1',
    trailer: { id: 'trl-1', plateNumber: 'TR9999' },
    driverId: 'drv-1',
    driver: { id: 'drv-1', firstName: 'Jan', lastName: 'Kowalski' },
    carrierId: CARRIER_ID,
    carrier: null,
    driverNameSnapshot: 'Jan Kowalski',
    driverPhoneSnapshot: '+48000000000',
    departureAt: new Date('2026-11-17T08:00:00+01:00'),
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: day('2026-11-20'),
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status: 'zjechal',
    actualDepartureAt: new Date('2026-11-17T09:00:00Z'),
    actualReturnAt: new Date('2026-11-20T16:00:00Z'),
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
    gpsDeviceNumberAtDeparture: 'GPS-7',
    // Departed after 2026-11-18: on porozumienie and with every company
    // document at departure. `null` = a pre-release trip (live fallback).
    agreementEffectiveAtDeparture: true,
    carrierDocsCompleteAtDeparture: true,
    breakAnchorAt: day('2026-11-02'),
    breakDeadlineAt: day('2026-11-17'),
    lateNotice: false,
    createdAt: new Date('2026-11-10T08:00:00Z'),
    updatedAt: new Date('2026-11-20T16:00:00Z'),
    deletedAt: null,
    ...overrides,
  };
}

function makeClaim(overrides: Partial<ClaimRow> = {}): ClaimRow {
  return {
    id: 'claim-id-1',
    nrZgl: 'GWA/001/11/26',
    carrierId: CARRIER_ID,
    carrier: { id: CARRIER_ID, login: 'pwz1', name: 'Pwz One' },
    vehicleId: 'v-1',
    vehicle: { id: 'v-1', plateNumber: 'WX12345', sideNumber: null },
    vehiclePlateSnapshot: 'WX12345',
    dateStart: day('2026-11-17'),
    dateEnd: day('2026-11-20'),
    timeFrom: '09:00',
    timeTo: '16:00',
    drivenDays: 4,
    mileage: 1_000,
    kmPerDay: 540,
    kmGuaranteed: 2_160,
    kmDifference: 1_160,
    paymentEur: 580,
    ratePerKmEffective: 0.5,
    breakdown: {
      totalDays: 4,
      rawTotalDays: 4,
      kmGuaranteed: 2_160,
      ratePerKmEffective: 0.5,
      breakdown: [],
      firstDay: null,
      lastDay: null,
      daysActive: 4,
      daysTotal: 4,
    },
    status: 'NA_WERYFIKACJI',
    statusChangedAt: new Date('2026-11-21T08:00:00Z'),
    decidedById: null,
    decidedBy: null,
    // docs/42 stage 2 — the first decision stamp (null until decided).
    decidedAt: null,
    decidedFromAuthorization: false,
    verifiedAt: null,
    verifiedById: null,
    verifiedBy: null,
    comment: null,
    decisionComment: null,
    orderNumber: null,
    orderDate: null,
    amountApproved: null,
    reklamacjaSubmitted: false,
    reklamacjaText: null,
    reklamacjaResponse: null,
    reklamacjaAmount: null,
    reklamacjaResolution: null,
    reklamacjaOrderNumber: null,
    reklamacjaSubmittedAt: null,
    reklamacjaDecidedAt: null,
    reklamacjaDecidedById: null,
    statusBeforeReklamacja: null,
    origDateStart: day('2026-11-17'),
    origDateEnd: day('2026-11-20'),
    origMileage: 1_000,
    origPaymentEur: 580,
    origTimeFrom: '09:00',
    origTimeTo: '16:00',
    origHoursAdjusted: 0,
    hoursAdjustedValue: 0,
    approverGateRequired: false,
    approverGateNotifiedAt: null,
    approverGateNotifiedAmount: null,
    approverGateClearedAt: null,
    approverGateClearedById: null,
    attachments: [],
    delegationId: 'deleg-1',
    // Planned Tue 17.11 08:00 CET; actually left Wed 18.11 06:00 (wall-clock).
    delegationDepartureAt: new Date('2026-11-17T08:00:00+01:00'),
    delegationActualDepartureAt: new Date('2026-11-18T06:00:00Z'),
    delegationPlannedReturnAt: day('2026-11-20'),
    delegationActualReturnAt: new Date('2026-11-20T16:00:00Z'),
    delegationStatus: 'zjechal',
    delegationBreakAnchorAt: day('2026-11-02'),
    delegationBreakDeadlineAt: breakDeadlineDay(day('2026-11-02'), 10),
    periodAdjustedByVerifier: false,
    autoRecalcState: 'none',
    createdAt: new Date('2026-11-21T08:00:00Z'),
    updatedAt: new Date('2026-11-21T08:00:00Z'),
    deletedAt: null,
    ...overrides,
  };
}

const KM_RESULT: KmCalcResult = {
  totalDays: 4,
  rawTotalDays: 4,
  kmGuaranteed: 2_160,
  ratePerKmEffective: 0.5,
  breakdown: [],
  firstDay: null,
  lastDay: null,
};

// ─── fakes ───────────────────────────────────────────────────

function build(opts: {
  delegation?: DelegationRow | null;
  vehicle?: VehicleRow | null;
  claims?: ClaimRow[];
  /** docs/36 decision 10 — the «braki danych» block; omitted = bypassed. */
  readiness?: CarrierReadinessService;
}) {
  const byNr = new Map((opts.claims ?? []).map((c) => [c.nrZgl, c] as const));
  const createWithin = jest.fn();
  const claimsRepo = {
    findByNrZgl: jest.fn(async (nr: string) => byNr.get(nr) ?? null),
    createWithin,
  } as unknown as ClaimsRepository;
  const carriers = {
    findIdByUserId: jest.fn(async (userId: string) => (userId === CARRIER_USER ? CARRIER_ID : null)),
  } as unknown as CarriersRepository;
  const vehicles = {
    findById: jest.fn(async () => opts.vehicle ?? null),
  } as unknown as VehiclesRepository;
  const calc = jest.fn(async () => KM_RESULT);
  const km = {
    calc,
    resolveWeekLimits: jest.fn(async () => ({ limits: {}, fallback: FALLBACK_WEEK_LIMIT })),
    hasConfiguredLimits: jest.fn(async () => true),
  } as unknown as KmCalcService;
  const client = {
    appConfig: { findMany: jest.fn(async () => []) },
    user: { findFirst: jest.fn(async () => null) },
    carrier: { findFirst: jest.fn(async () => null) },
  };
  const prisma = {
    client,
    get tx() {
      return client;
    },
  } as unknown as PrismaService;
  const dailyKm = {
    sumDroveKm: jest.fn(async () => 900),
    listBoardDays: jest.fn(async () => []),
  } as unknown as VehicleDailyKmRepository;
  const delegations = {
    findById: jest.fn(async () => (opts.delegation === undefined ? makeDelegation() : opts.delegation)),
  } as unknown as DelegationsRepository;
  const noop = {} as unknown;
  const svc = new ClaimsService(
    claimsRepo,
    carriers,
    vehicles,
    noop as DriversRepository,
    noop as TrailersRepository,
    km,
    noop as NrZglService,
    prisma,
    { log: jest.fn(async () => undefined) } as unknown as AuditWriter,
    undefined,
    undefined,
    dailyKm,
    delegations,
    opts.readiness,
  );
  return { svc, calc, createWithin, vehicles };
}

const PREVIEW: PreviewClaimDto = {
  delegationId: 'deleg-1',
  dateStart: '2026-11-17',
  dateEnd: '2026-11-20',
  timeFrom: '09:00',
  timeTo: '16:00',
  mileage: 1_000,
  hoursAdjusted: 0,
};

const SUBMIT = {
  delegationId: 'deleg-1',
  dateStart: '2026-11-17',
  dateEnd: '2026-11-20',
  timeFrom: '09:00',
  timeTo: '16:00',
  mileage: 1_000,
} as SubmitClaimDto;

type Surface = 'preview' | 'submit';

async function attempt(svc: ClaimsService, surface: Surface): Promise<unknown> {
  const carrier = auth('przewoznik', CARRIER_USER);
  try {
    if (surface === 'preview') await svc.previewKmCalc(carrier, PREVIEW);
    else await svc.submit(carrier, SUBMIT);
    return null;
  } catch (e) {
    return e;
  }
}

function codeOf(err: unknown): string | null {
  if (!(err instanceof UnprocessableEntityException)) return null;
  const body = err.getResponse() as { extensions?: { code?: unknown } };
  return typeof body.extensions?.code === 'string' ? body.extensions.code : null;
}

// ─── gates ───────────────────────────────────────────────────

/** A trip that departed before 2026-11-18 and the backfill could not judge. */
const LEGACY = { agreementEffectiveAtDeparture: null } as const;

describe.each<Surface>(['preview', 'submit'])(
  'ClaimsService — docs/33 wniosek gates on %s (§4.8: porozumienie → GPS → 48 h)',
  (surface) => {
    it.each<[string, DelegationRow, string]>([
      ['not on porozumienie at departure', makeDelegation({ agreementEffectiveAtDeparture: false }), VEHICLE_NOT_GUARANTEED],
      // A trip without a snapshot falls back to «na porozumieniu» NOW.
      ['legacy trip, flag off', makeDelegation(LEGACY, { agreement: false }), VEHICLE_NOT_GUARANTEED],
      ['legacy trip, flag null', makeDelegation(LEGACY, { agreement: null }), VEHICLE_NOT_GUARANTEED],
      [
        'legacy trip, flag on but the scan only pending (decision 9)',
        makeDelegation(LEGACY, { agreementScans: [scan({ status: 'pending' })] }),
        VEHICLE_NOT_GUARANTEED,
      ],
      ['legacy trip, flag on, no scan', makeDelegation(LEGACY, { agreementScans: [] }), VEHICLE_NOT_GUARANTEED],
      [
        'no GPS device at departure',
        makeDelegation({ gpsDeviceNumberAtDeparture: null }),
        DELEGATION_NO_GPS_AT_DEPARTURE,
      ],
      ['reported < 48 h before departure', makeDelegation({ lateNotice: true }), DELEGATION_LATE_NOTICE],
      [
        'all three fail → porozumienie first',
        makeDelegation({
          agreementEffectiveAtDeparture: false,
          gpsDeviceNumberAtDeparture: null,
          lateNotice: true,
        }),
        VEHICLE_NOT_GUARANTEED,
      ],
      [
        // Strict, like GPS: approved on the vehicle now, but not at departure.
        'missing at departure, uploaded + approved since → still not guaranteed',
        makeDelegation({ agreementEffectiveAtDeparture: false }, { agreement: true, agreementScans: [scan()] }),
        VEHICLE_NOT_GUARANTEED,
      ],
      [
        'GPS and 48 h fail → GPS first',
        makeDelegation({ gpsDeviceNumberAtDeparture: null, lateNotice: true }),
        DELEGATION_NO_GPS_AT_DEPARTURE,
      ],
    ])('%s → 422 %s, nothing priced or written', async (_label, delegation, code) => {
      const { svc, calc, createWithin } = build({ delegation });
      const err = await attempt(svc, surface);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(codeOf(err)).toBe(code);
      expect(calc).not.toHaveBeenCalled();
      expect(createWithin).not.toHaveBeenCalled();
    });

    it('not yours → plain 422 before any gate', async () => {
      const { svc } = build({
        delegation: makeDelegation({ carrierId: 'c-other', gpsDeviceNumberAtDeparture: null }),
      });
      const err = await attempt(svc, surface);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(codeOf(err)).toBeNull();
    });

    it('already has a wniosek → 409 before any gate', async () => {
      const { svc } = build({
        delegation: makeDelegation({ claimId: 'claim-x', lateNotice: true }),
      });
      expect(await attempt(svc, surface)).toBeInstanceOf(ConflictException);
    });

    it('gates run before the zjechał rule; passing them, a gotowy trip gets the old plain 422', async () => {
      const failing = build({
        delegation: makeDelegation({ status: 'gotowy', gpsDeviceNumberAtDeparture: null }),
      });
      expect(codeOf(await attempt(failing.svc, surface))).toBe(DELEGATION_NO_GPS_AT_DEPARTURE);
      const passing = build({ delegation: makeDelegation({ status: 'w_trasie' }) });
      const err = await attempt(passing.svc, surface);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(codeOf(err)).toBeNull();
      expect((err as UnprocessableEntityException).message).toMatch(/zjechanego/);
    });

    it('legacy trip, vehicle mini not hydrated → falls back to the vehicle row and its live scans', async () => {
      const noScan = build({
        delegation: makeDelegation({ ...LEGACY, vehicle: null }),
        vehicle: { id: 'v-1', agreement: true, attachments: [] } as unknown as VehicleRow,
      });
      expect(codeOf(await attempt(noScan.svc, surface))).toBe(VEHICLE_NOT_GUARANTEED);
      expect(noScan.vehicles.findById).toHaveBeenCalledWith('v-1');
      const gone = build({ delegation: makeDelegation({ ...LEGACY, vehicle: null }), vehicle: null });
      expect(codeOf(await attempt(gone.svc, surface))).toBe(VEHICLE_NOT_GUARANTEED);
    });

    it('on porozumienie at departure, flag off + scan deleted now → porozumienie passes, GPS answers next', async () => {
      const { svc } = build({
        delegation: makeDelegation(
          { gpsDeviceNumberAtDeparture: null },
          { agreement: false, agreementScans: [scan({ deletedAt: new Date('2026-11-21T09:00:00Z') })] },
        ),
      });
      expect(codeOf(await attempt(svc, surface))).toBe(DELEGATION_NO_GPS_AT_DEPARTURE);
    });
  },
);

describe('ClaimsService.previewKmCalc — a wyjazd passing all docs/33 gates', () => {
  it.each<[string, DelegationRow]>([
    ['approved scan', makeDelegation()],
    ['EXPIRED approved scan still counts', makeDelegation({}, { agreementScans: [scan({ expiresAt: '2020-01-01' })] })],
    ['legacy trip (no snapshot), guaranteed now', makeDelegation(LEGACY)],
    [
      'GPS snapshot present even though the device is gone now (decision 12)',
      makeDelegation({}, { gpsDeviceNumber: null }),
    ],
    // The user's example (2026-11-18): the porozumienie scan was approved at
    // departure and has been deleted since — the wniosek is still allowed.
    [
      'porozumienie scan approved at departure, deleted since',
      makeDelegation({}, { agreementScans: [scan({ deletedAt: new Date('2026-11-21T09:00:00Z') })] }),
    ],
    [
      'on porozumienie at departure, flag switched off since',
      makeDelegation({}, { agreement: false, agreementScans: [] }),
    ],
  ])('%s → priced', async (_label, delegation) => {
    const { svc, calc } = build({ delegation });
    const out = await svc.previewKmCalc(auth('przewoznik', CARRIER_USER), PREVIEW);
    expect(calc).toHaveBeenCalledTimes(1);
    expect(out.kmGuaranteed).toBe(2_160);
  });
});

// ─── GET /claims/:nrZgl — delegationBreak ────────────────────

describe('ClaimsService.getOne — delegationBreak (docs/33 §4.4, docs/14 §22.6)', () => {
  beforeAll(() => jest.useFakeTimers().setSystemTime(new Date('2026-11-24T10:00:00Z')));
  afterAll(() => jest.useRealTimers());

  async function detail(claim: ClaimRow, user: AuthUser) {
    const { svc } = build({ claims: [claim] });
    return svc.getOne(user, claim.nrZgl);
  }

  it.each(['pracownik', 'admin'] as const)('%s gets the full block', async (role) => {
    const out = await detail(makeClaim(), auth(role));
    expect(out.delegationBreak).toEqual({
      anchorDate: '2026-11-02',
      deadlineDate: '2026-11-17',
      plannedDepartureDate: '2026-11-17',
      actualDepartureDate: '2026-11-18',
      plannedWorkingDays: 10,
      actualWorkingDays: 11,
      limitWorkingDays: 10,
      plannedPastDeadline: false,
      actualPastDeadline: true,
    });
  });

  it('the carrier never gets the key (decision 17)', async () => {
    const out = await detail(makeClaim(), auth('przewoznik', CARRIER_USER));
    expect(out).not.toHaveProperty('delegationBreak');
  });

  it('planned after the deadline → both flags; night departure reduces to the Warsaw day', async () => {
    const out = await detail(
      makeClaim({
        // Wed 18.11 00:30 CET = 17.11 23:30Z — planned Warsaw day 18.11.
        delegationDepartureAt: new Date('2026-11-17T23:30:00Z'),
        // Wall-clock Wed 18.11 23:30 labelled Z — actual day 18.11.
        delegationActualDepartureAt: new Date('2026-11-18T23:30:00Z'),
      }),
      auth('pracownik'),
    );
    expect(out.delegationBreak).toMatchObject({
      plannedDepartureDate: '2026-11-18',
      actualDepartureDate: '2026-11-18',
      plannedWorkingDays: 11,
      plannedPastDeadline: true,
      actualPastDeadline: true,
    });
  });

  it('no break snapshots (old trip / no anchor) → null', async () => {
    const out = await detail(
      makeClaim({ delegationBreakAnchorAt: null, delegationBreakDeadlineAt: null }),
      auth('pracownik'),
    );
    expect(out.delegationBreak).toBeNull();
  });

  it('no linked wyjazd → null', async () => {
    const out = await detail(
      makeClaim({
        delegationId: null,
        delegationDepartureAt: null,
        delegationActualDepartureAt: null,
        delegationPlannedReturnAt: null,
        delegationActualReturnAt: null,
        delegationStatus: null,
        delegationBreakAnchorAt: null,
        delegationBreakDeadlineAt: null,
      }),
      auth('admin'),
    );
    expect(out.delegationBreak).toBeNull();
  });

  it('no actual departure (legacy data) → null', async () => {
    const out = await detail(makeClaim({ delegationActualDepartureAt: null }), auth('pracownik'));
    expect(out.delegationBreak).toBeNull();
  });
});

// ─── docs/36 decision 10 — CARRIER_DATA_INCOMPLETE ───────────

/** A readiness double answering `claimDataIncomplete` with `incomplete`. */
function readinessAnswering(incomplete: boolean) {
  const claimDataIncomplete = jest.fn(async () => incomplete);
  return {
    readiness: { claimDataIncomplete } as unknown as CarrierReadinessService,
    claimDataIncomplete,
  };
}

describe.each<Surface>(['preview', 'submit'])(
  'ClaimsService — «braki danych» block on %s (docs/36 decision 10)',
  (surface) => {
    it('braki danych → 422 CARRIER_DATA_INCOMPLETE, scoped to this trip, nothing priced or written', async () => {
      const { readiness, claimDataIncomplete } = readinessAnswering(true);
      const { svc, calc, createWithin } = build({ readiness });
      const err = await attempt(svc, surface);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(codeOf(err)).toBe(CARRIER_DATA_INCOMPLETE);
      // The carrier is told to contact the opiekun — no field, no list.
      const body = (err as UnprocessableEntityException).getResponse() as Record<string, unknown>;
      expect(body).toEqual({
        code: CARRIER_DATA_INCOMPLETE,
        message:
          'Nie można złożyć wniosku — dane przewoźnika są niekompletne. Skontaktuj się ze swoim opiekunem.',
        extensions: { code: CARRIER_DATA_INCOMPLETE },
      });
      expect(claimDataIncomplete).toHaveBeenCalledWith(CARRIER_ID, 'deleg-1');
      expect(calc).not.toHaveBeenCalled();
      expect(createWithin).not.toHaveBeenCalled();
    });

    it('runs ahead of the docs/33 gates (a carrier-data block, not a gate of the outing)', async () => {
      const { readiness } = readinessAnswering(true);
      const { svc } = build({
        readiness,
        delegation: makeDelegation({ lateNotice: true, gpsDeviceNumberAtDeparture: null }, { agreement: false }),
      });
      expect(codeOf(await attempt(svc, surface))).toBe(CARRIER_DATA_INCOMPLETE);
    });

    it('complete data → the docs/33 gates answer as before', async () => {
      const { readiness, claimDataIncomplete } = readinessAnswering(false);
      const { svc } = build({ readiness, delegation: makeDelegation({ lateNotice: true }) });
      expect(codeOf(await attempt(svc, surface))).toBe(DELEGATION_LATE_NOTICE);
      expect(claimDataIncomplete).toHaveBeenCalledTimes(1);
    });

    it('«not yours» and «already has a wniosek» win — the data is not even read', async () => {
      const notYours = readinessAnswering(true);
      const a = build({ readiness: notYours.readiness, delegation: makeDelegation({ carrierId: 'c-other' }) });
      const errA = await attempt(a.svc, surface);
      expect(errA).toBeInstanceOf(UnprocessableEntityException);
      expect(codeOf(errA)).toBeNull();
      expect(notYours.claimDataIncomplete).not.toHaveBeenCalled();

      const claimed = readinessAnswering(true);
      const b = build({ readiness: claimed.readiness, delegation: makeDelegation({ claimId: 'claim-x' }) });
      expect(await attempt(b.svc, surface)).toBeInstanceOf(ConflictException);
      expect(claimed.claimDataIncomplete).not.toHaveBeenCalled();
    });
  },
);

/**
 * The whole chain with the REAL readiness service and the REAL carriers
 * repository over a fake Prisma: the carrier row (marks + approved
 * documents + the pending children of its active fleet) and the trip's three
 * records + the documents snapshot as `CarriersRepository.findTripClaimData`
 * reads them.
 */
describe('ClaimsService — CARRIER_DATA_INCOMPLETE scope: carrier + THIS trip (docs/36 decision 10)', () => {
  const NOW = new Date('2026-11-18T10:00:00.000Z');
  const approved = (category: string) => ({ category, status: 'approved', expiresAt: null, createdAt: NOW });
  const clean = { pendingFields: [] as string[], deletedAt: null as Date | null, active: true };

  function carrierPrismaRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: CARRIER_ID,
      userId: CARRIER_USER,
      company: null,
      nip: '1234567890',
      vatId: null,
      contactPerson: 'Jan',
      phone: '+48 600 000 000',
      ordersEmail: 'zlecenia@pwz.pl',
      accountEur: 'PL00',
      accountPln: null,
      paymentTerms: 30,
      insuranceValue: 100_000,
      numberOfVehicle: null,
      companyAddress: 'Ul. 1',
      cabotageDe: false,
      registryKind: 'ceidg',
      pendingFields: [],
      attachments: [approved('insurance'), approved('ceidg')],
      opiekunId: 'op-1',
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
      user: { id: CARRIER_USER, login: 'pwz1', email: 'biuro@pwz.pl', name: null, active: true },
      opiekun: { id: 'op-1', login: 'op', name: null },
      _count: { vehicles: 2, trailers: 1, drivers: 1 },
      vehicles: [],
      trailers: [],
      drivers: [],
      ...extra,
    };
  }

  function chain(opts: {
    carrier?: Record<string, unknown>;
    trip?: { vehicle?: typeof clean; trailer?: typeof clean; driver?: typeof clean };
    /** `carrierDocsCompleteAtDeparture` of the trip — default `null` (no snapshot). */
    docsAtDeparture?: boolean | null;
  }) {
    const prisma = {
      tx: {
        carrier: { findFirst: jest.fn(async () => carrierPrismaRow(opts.carrier)) },
        delegation: {
          findFirst: jest.fn(async () => ({
            carrierDocsCompleteAtDeparture: opts.docsAtDeparture ?? null,
            vehicle: clean,
            trailer: clean,
            driver: clean,
            ...opts.trip,
          })),
        },
      },
    } as unknown as PrismaService;
    return new CarrierReadinessService(new CarriersRepository(prisma));
  }

  /** The error of a preview (the same seam as submit), `null` = priced. */
  async function errorFor(opts: Parameters<typeof chain>[0]): Promise<unknown> {
    const { svc } = build({ readiness: chain(opts) });
    return attempt(svc, 'preview');
  }

  async function codeFor(opts: Parameters<typeof chain>[0]): Promise<string | null> {
    return codeOf(await errorFor(opts));
  }

  it('complete carrier, clean trip → no block (priced)', async () => {
    expect(await errorFor({})).toBeNull();
  });

  it.each<[string, Parameters<typeof chain>[0]]>([
    ['a mark on the carrier', { carrier: { pendingFields: ['accountEur'] } }],
    ['the placeholder e-mail mark', { carrier: { pendingFields: ['email'] } }],
    ['no approved OCP (only a pending upload)', {
      carrier: { attachments: [approved('ceidg')] },
    }],
    ['kabotaż DE without its policy', { carrier: { cabotageDe: true } }],
    ['no registry kind', { carrier: { registryKind: null } }],
    ["the trip's vehicle", { trip: { vehicle: { ...clean, pendingFields: ['type'] } } }],
    ["the trip's trailer", { trip: { trailer: { ...clean, pendingFields: ['sideClearance'] } } }],
    ["the trip's driver", { trip: { driver: { ...clean, pendingFields: ['idDocumentNumber'] } } }],
    ["the trip's vehicle, deactivated since", {
      trip: { vehicle: { ...clean, active: false, pendingFields: ['certificateL'] } },
    }],
  ])('blocked by %s', async (_label, opts) => {
    expect(await codeFor(opts)).toBe(CARRIER_DATA_INCOMPLETE);
  });

  it("marks on the carrier's OTHER vehicles / trailers / drivers do not block this trip", async () => {
    // `pendingFleet` = 1/1/1 — readiness would refuse a NEW wyjazd, but the
    // wniosek of this (clean) trip goes on.
    expect(
      await errorFor({
        carrier: {
          vehicles: [{ id: 'v-other' }],
          trailers: [{ id: 't-other' }],
          drivers: [{ id: 'd-other' }],
        },
      }),
    ).toBeNull();
  });

  it('a marked but soft-deleted record of the trip is ignored', async () => {
    expect(
      await errorFor({ trip: { trailer: { ...clean, pendingFields: ['trailerTypeId'], deletedAt: NOW } } }),
    ).toBeNull();
  });

  // User decision 2026-11-18 — company documents «departure OR now» (docs/36
  // decision 16); the marks stay «now».
  describe('company documents «departure OR now»', () => {
    const noOcpNow = { attachments: [approved('ceidg')] };

    it.each<[string, Parameters<typeof chain>[0]]>([
      ['OCP deleted since, complete at departure', { carrier: noOcpNow, docsAtDeparture: true }],
      ['kabotaż DE switched on since, complete at departure', { carrier: { cabotageDe: true }, docsAtDeparture: true }],
      ['missing at departure, complete now', { docsAtDeparture: false }],
    ])('%s → priced', async (_label, opts) => {
      expect(await errorFor(opts)).toBeNull();
    });

    it.each<[string, Parameters<typeof chain>[0]]>([
      ['missing now AND at departure', { carrier: noOcpNow, docsAtDeparture: false }],
      ['missing now, no snapshot (pre-release trip)', { carrier: noOcpNow, docsAtDeparture: null }],
      ['complete at departure, but a mark on the carrier now', {
        carrier: { pendingFields: ['accountEur'] },
        docsAtDeparture: true,
      }],
      ["complete at departure, but the trip's driver marked now", {
        docsAtDeparture: true,
        trip: { driver: { ...clean, pendingFields: ['idDocumentNumber'] } },
      }],
    ])('%s → CARRIER_DATA_INCOMPLETE', async (_label, opts) => {
      expect(await codeFor(opts)).toBe(CARRIER_DATA_INCOMPLETE);
    });
  });
});

describe('ClaimsService.previewForExisting — no CARRIER_DATA_INCOMPLETE (staff / reklamacja inspection)', () => {
  it('a verifier inspects a wniosek of a carrier with braki danych — priced, data never read', async () => {
    const { readiness, claimDataIncomplete } = readinessAnswering(true);
    const claim = makeClaim();
    const { svc, calc } = build({ readiness, claims: [claim] });
    const out = await svc.previewForExisting(auth('pracownik'), claim.nrZgl, PREVIEW);
    expect(calc).toHaveBeenCalledTimes(1);
    expect(out.kmGuaranteed).toBe(2_160);
    expect(claimDataIncomplete).not.toHaveBeenCalled();
  });
});
