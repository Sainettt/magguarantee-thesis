// Phase 3.5 — `ClaimsService.submit()` unit tests for the new carrier
// submission gates.
//
// Pins the wiring of three pure `@magguarantee/shared` predicates into the
// service's tier-1 pipeline:
//
//   • `canSubmitByDuration` — hours-only gate: `calc.totalDays` from km-calc
//     must be GREATER THAN OR EQUAL TO the configured threshold (default 10,
//     boundary inclusive — 10.00 passes, 9.99 does not). The earlier OR with
//     calendar-span was dropped because the span branch could never fail
//     independently from the hours branch on realistic data.
//   • `cooldownCheck` — per-vehicle anti-spam window. Replaces the legacy
//     date-range overlap check.
//   • `vehicleCooldownException` — 422 envelope carrying the human Polish
//     message in `violations[0]` plus a machine-readable `nextAllowedAt`
//     ISO timestamp in `extensions`, which the `ProblemDetailsFilter`
//     forwards to the carrier UI.
//
// Style mirrors `claims.service.update.spec.ts` / `claims.service.preview.spec.ts`:
// hand-rolled fakes over `jest.fn`, no jest-mock-extended.

import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type {
  BoardDay,
  KmCalcResult,
  SubmitClaimDto,
  WeekBreakdown,
} from '@magguarantee/shared';

import type { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema';
import type { AuditWriter } from '../audit/audit.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type {
  DelegationsRepository,
  DelegationRow,
} from '../delegations/delegations.repository';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { KmCalcService } from '../km-calc/km-calc.service';
import type { MailService } from '../mail/mail.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehicleDailyKmRepository } from '../vehicles/vehicle-daily-km.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import { ClaimsService } from './claims.service';
import type {
  ClaimRow,
  ClaimsRepository,
  CreateClaimData,
} from './claims.repository';
import type { NrZglService } from './nr-zgl.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { makeWeekRow } from '../../common/testing/week-breakdown';

/**
 * REWORK 2026-07-30 — the carrier DECLARES the period, the time window and the
 * mileage again; the outing supplies the vehicle/trailer/driver identity plus
 * two anchors: `departureAt` (floor for the declared `dateStart`) and
 * `actualReturnAt` (the submission-deadline anchor).
 *
 * The fixture keeps `departureAt=2026-05-01T06:30`, `actualReturnAt=2026-05-10`
 * so `submitDto()` can declare the same `[2026-05-01, 2026-05-10]` period every
 * test in this suite already relied on. `carrierId`/`vehicleId` match the owned
 * fixtures; the `vehicle`/`trailer`/`driver` relations + driver snapshot back
 * the read-only context the service still derives.
 */
function makeDelegation(overrides: Partial<DelegationRow> = {}): DelegationRow {
  return {
    id: 'deleg-1',
    vehicleId: 'v-1',
    vehicle: {
      id: 'v-1',
      plateNumber: 'WX12345',
      sideNumber: null,
      // Guarantee gate (`_resolveDelegationContext`) accepts only
      // `agreement === true`. Default fixtures are guaranteed so the happy
      // path reaches the normal flow; not-guaranteed cases override this.
      agreement: true,
      // Km-guarantee rates on the delegation vehicle mini. Claims flow does not
      // read them, but the shape is required post-«Stawki» widening.
      rateDe: null,
      rateUe: null,
      rateExport: null,
      rateImport: null,
      ratesPlusTolls: false,
      agreementScans: [{ category: 'agreement', status: 'approved', expiresAt: null, deletedAt: null }],
      gpsDeviceNumber: null,
      plannerId: null,
      dispatchTeamId: null,
      dispatchTeam: null,
      planner: null,
    },
    plannerId: null,
    planner: null,
    trailerId: 'trl-1',
    trailer: { id: 'trl-1', plateNumber: 'TR9999' },
    driverId: 'drv-1',
    driver: { id: 'drv-1', firstName: 'Jan', lastName: 'Kowalski' },
    carrierId: 'c-1',
    carrier: null,
    driverNameSnapshot: 'Jan Kowalski',
    driverPhoneSnapshot: '+48000000000',
    departureAt: new Date('2026-05-01T06:30:00.000Z'),
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: new Date('2026-05-09T00:00:00.000Z'),
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status: 'zjechal',
    // Default: no weryfikator-captured actual departure → `dateStart` (and the
    // derived `timeFrom`) fall back to `departureAt` (2026-05-01T06:30 → day
    // 2026-05-01, `timeFrom` "06:30"), preserving the legacy `[2026-05-01,
    // 2026-05-10]` period the submit suite relies on. Tests exercising the
    // `actualDepartureAt` override set it explicitly.
    actualDepartureAt: null,
    // Full return datetime — `dateEnd` derives from its DAY (2026-05-10) and the
    // claim's `timeTo` from its wall-clock ("16:45"). The weryfikator now
    // captures the return TIME, not just the day.
    actualReturnAt: new Date('2026-05-10T16:45:00.000Z'),
    reportedById: null,
    reportedBy: null,
    reportedAt: new Date('2026-04-30T08:00:00.000Z'),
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
    gpsDeviceNumberAtDeparture: 'GPS-1',
    // No departure snapshot (a pre-2026-11-18 trip): the porozumienie gate
    // falls back to the vehicle mini above, the documents to «now».
    agreementEffectiveAtDeparture: null,
    carrierDocsCompleteAtDeparture: null,
    breakAnchorAt: null,
    breakDeadlineAt: null,
    lateNotice: false,
    createdAt: new Date('2026-04-30T08:00:00.000Z'),
    updatedAt: new Date('2026-04-30T08:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

function makeDelegationsRepo(
  deleg: DelegationRow | null = makeDelegation(),
): DelegationsRepository {
  return {
    findById: jest.fn(async (_id: string) => deleg),
  } as unknown as DelegationsRepository;
}

/**
 * The carrier-declared body (REWORK 2026-07-30). Defaults reproduce the period,
 * the time window and the mileage the suite used to get for free when they were
 * derived from the outing / the daily-km board — so every pre-existing
 * assertion about km-calc inputs and persisted values still holds.
 */
function submitDto(overrides: Partial<SubmitClaimDto> = {}): SubmitClaimDto {
  return {
    delegationId: 'deleg-1',
    dateStart: '2026-05-01',
    dateEnd: '2026-05-10',
    timeFrom: '06:30',
    timeTo: '16:45',
    mileage: 8_000,
    ...overrides,
  };
}

// ─── Fixtures ────────────────────────────────────────────────

/**
 * Fixed clock anchor. Picked so the submit-window guards (`dateEnd <= today`,
 * `daysAfterUnload <= 7`) pass for any period ending on/around 2026-05-14.
 * Cooldown tests express `lastCreatedAt` as offsets from NOW so the boundary
 * arithmetic is obvious in the test body.
 */
const NOW = new Date('2026-05-15T10:00:00.000Z');

function makeAuth(
  role: AuthUser['role'],
  sub = 'u-carrier-1',
): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: 'carrier1',
    email: 'carrier@example.com',
    name: 'Carrier One',
    mustChangePassword: false,
  });
}

function makeClaimRow(data: CreateClaimData): ClaimRow {
  // Round-trip just enough of CreateClaimData into the wider ClaimRow shape
  // so `ClaimsService.toDto(row)` doesn't blow up after a successful submit.
  return {
    id: 'claim-id-1',
    nrZgl: data.nrZgl,
    carrierId: data.carrierId,
    carrier: { id: data.carrierId, login: 'carrier1', name: 'Carrier One' },
    vehicleId: data.vehicleId,
    vehicle: data.vehicleId
      ? { id: data.vehicleId, plateNumber: data.vehiclePlateSnapshot, sideNumber: null }
      : null,
    vehiclePlateSnapshot: data.vehiclePlateSnapshot,
    dateStart: data.dateStart,
    dateEnd: data.dateEnd,
    timeFrom: data.timeFrom,
    timeTo: data.timeTo,
    drivenDays: data.drivenDays,
    mileage: data.mileage,
    kmPerDay: data.kmPerDay,
    kmGuaranteed: data.kmGuaranteed,
    kmDifference: data.kmDifference,
    paymentEur: data.paymentEur,
    ratePerKmEffective: data.ratePerKmEffective,
    breakdown: data.breakdown,
    status: data.status,
    statusChangedAt: data.statusChangedAt,
    decidedById: null,
    decidedBy: null,
    // docs/42 stage 2 — the first decision stamp (null until decided).
    decidedAt: null,
    decidedFromAuthorization: false,
    verifiedAt: null,
    verifiedById: null,
    verifiedBy: null,
    comment: data.comment,
    // A fresh wniosek carries no decision (`createWithin` writes NULL).
    decisionComment: null,
    orderNumber: data.orderNumber,
    orderDate: data.orderDate,
    amountApproved: null,
    reklamacjaSubmitted: false,
    reklamacjaText: null,
    reklamacjaResponse: null,
    reklamacjaAmount: null,
    // Reklamacja decision columns (REWORK 2026-07-31) — default "no reklamacja".
    reklamacjaResolution: null,
    reklamacjaOrderNumber: null,
    reklamacjaSubmittedAt: null,
    reklamacjaDecidedAt: null,
    reklamacjaDecidedById: null,
    statusBeforeReklamacja: null,
    origDateStart: data.origDateStart,
    origDateEnd: data.origDateEnd,
    origMileage: data.origMileage,
    origPaymentEur: data.origPaymentEur,
    origTimeFrom: data.origTimeFrom,
    origTimeTo: data.origTimeTo,
    origHoursAdjusted: data.origHoursAdjusted,
    hoursAdjustedValue: data.hoursAdjustedValue,
    approverGateRequired: false,
    approverGateNotifiedAt: null,
    approverGateNotifiedAmount: null,
    approverGateClearedAt: null,
    approverGateClearedById: null,
    attachments: [],
    delegationId: 'deleg-1',
    delegationDepartureAt: null,
    delegationActualDepartureAt: null,
    delegationPlannedReturnAt: null,
    delegationActualReturnAt: null,
    delegationStatus: 'zjechal',
    delegationBreakAnchorAt: null,
    delegationBreakDeadlineAt: null,
    periodAdjustedByVerifier: false,
    autoRecalcState: 'none',
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

// ─── Fakes ───────────────────────────────────────────────────

interface RepoFake {
  repo: ClaimsRepository;
  creates: { data: CreateClaimData }[];
  findLastCalls: { vehicleId: string }[];
}

function makeRepo(
  lastClaim: { id: string; nrZgl: string; createdAt: Date } | null,
): RepoFake {
  const creates: { data: CreateClaimData }[] = [];
  const findLastCalls: { vehicleId: string }[] = [];
  const repo = {
    findLastNonRejectedForVehicle: jest.fn(async (vehicleId: string) => {
      findLastCalls.push({ vehicleId });
      return lastClaim;
    }),
    createWithin: jest.fn(
      async (_tx: unknown, data: CreateClaimData): Promise<ClaimRow> => {
        creates.push({ data });
        return makeClaimRow(data);
      },
    ),
  } as unknown as ClaimsRepository;
  return { repo, creates, findLastCalls };
}

function makeCarriersRepo(): CarriersRepository {
  return {
    findIdByUserId: jest.fn(async (userId: string) => (userId === 'u-carrier-1' ? 'c-1' : null)),
  } as unknown as CarriersRepository;
}

function makeVehiclesRepo(): VehiclesRepository {
  return {
    findById: jest.fn(async (id: string) => ({
      id,
      carrierId: 'c-1',
      plateNumber: 'WX12345',
      // Mirror the eager-relation default so the guarantee gate's fallback
      // path also sees a guaranteed vehicle.
      agreement: true,
    })),
  } as unknown as VehiclesRepository;
}

function makeKmCalc(
  result?: Partial<KmCalcResult>,
  /**
   * Whether every ISO week of the period has a `WeeklyLimit` row. Consulted by
   * `_noGuaranteeViolation` to tell "nothing configured" from "deliberately
   * switched off" (feature «wyłączane limity gwarancji», 2026-09-20).
   */
  configured = true,
): KmCalcService {
  return {
    hasConfiguredLimits: jest.fn(async () => configured),
    // Default produces a non-trivial underrun (10_800 km guaranteed vs 8_000
    // supplied) so the tier-2 `paymentEur === 0` violation doesn't fire and
    // the success-path tests actually reach createWithin().
    calc: jest.fn(async () => ({
      totalDays: 10,
      // Default mirror of totalDays (no `hoursAdjusted` override in the
      // default mock); individual cases can override either independently.
      rawTotalDays: 10,
      kmGuaranteed: 10_800,
      ratePerKmEffective: 0.5,
      breakdown: [],
      // Boundary-day credited fractions surfaced by the engine — a Mar 9
      // (Mon) → Mar 13 (Fri) style window with a 06:00 start / 12:00 stop.
      firstDay: { date: '2026-03-09', fraction: 0.75 },
      lastDay: { date: '2026-03-13', fraction: 0.5 },
      ...result,
    })),
  } as unknown as KmCalcService;
}

function makeNrZgl(): NrZglService {
  return {
    nextWithin: jest.fn(async () => 'GWA/100/05/26'),
  } as unknown as NrZglService;
}

function makePrismaService(): PrismaService {
  // submit() now opens its OWN `this.prisma.$transaction(async (tx) => …)` for
  // the atomic nrZgl-bump + claim insert (no longer relying on the @Audit
  // interceptor's ambient tx). The test mocks `nrZgl.nextWithin` /
  // `claims.createWithin` on their services directly, so the `tx` handed to the
  // callback just needs to be a truthy sentinel — we pass `client`. We also
  // expose `client` + a `tx` getter for `_collectSubmitRecipients` /
  // `_loadSubmitConfig` reads that go through `this.prisma.tx`.
  const client = {
    appConfig: { findMany: jest.fn(async () => []) },
    user: { findFirst: jest.fn(async () => null) },
    carrier: { findFirst: jest.fn(async () => null) },
    vehicle: { findFirst: jest.fn(async () => null) },
    delegation: { findFirst: jest.fn(async () => null) },
    vehiclePlannerAssignment: { findMany: jest.fn(async () => []) },
  };
  return {
    client,
    get tx() {
      return client;
    },
    $transaction: <T>(cb: (tx: unknown) => Promise<T>): Promise<T> =>
      cb(client),
  } as unknown as PrismaService;
}

function makeAuditWriter(): AuditWriter {
  return { log: jest.fn(async () => undefined) } as unknown as AuditWriter;
}

/**
 * Daily-km repo fake. `sumDroveKm` is the board TOTAL (never read by submit);
 * `listBoardDays` returns the per-day rows a MIXED period is settled on
 * (docs/20 §0⁵). Both spies are returned so tests can assert who was read.
 */
function makeDailyKmRepo(
  sum: number,
  board: BoardDay[] = [],
): {
  repo: VehicleDailyKmRepository;
  sumSpy: jest.Mock;
  boardSpy: jest.Mock;
} {
  const sumSpy = jest.fn(async () => sum);
  const boardSpy = jest.fn(async () => board);
  return {
    repo: {
      sumDroveKm: sumSpy,
      listBoardDays: boardSpy,
    } as unknown as VehicleDailyKmRepository,
    sumSpy,
    boardSpy,
  };
}

function makeService(
  repoFake: RepoFake,
  carriers?: CarriersRepository,
  vehicles?: VehiclesRepository,
  km?: KmCalcService,
  dailyKm?: VehicleDailyKmRepository,
  delegations?: DelegationsRepository,
): ClaimsService {
  return new ClaimsService(
    repoFake.repo,
    carriers ?? makeCarriersRepo(),
    vehicles ?? makeVehiclesRepo(),
    {} as DriversRepository,
    {} as TrailersRepository,
    km ?? makeKmCalc(),
    makeNrZgl(),
    makePrismaService(),
    makeAuditWriter(),
    undefined,
    undefined,
    // Phase 7 §0″ finish — mileage is ALWAYS the daily-km sum (no body
    // override). Default the daily-km repo to a non-zero sum so the success
    // paths clear the `mileage > 0` tier-1 gate; tests needing a specific sum
    // (or 0) pass their own `dailyKm`.
    dailyKm ?? makeDailyKmRepo(8_000).repo,
    // Phase 7 §0″ finish — submit derives the period + vehicle/trailer/driver
    // /mileage from the outing.
    delegations ?? makeDelegationsRepo(),
  );
}

/**
 * Cheap helper: pull the `extensions` bag and `violations` list off the
 * 422 body so tests can assert both without copy-paste casts. Returns null
 * if the exception isn't shaped as expected.
 */
function readViolation(err: unknown): {
  violations: string[];
  extensions?: Record<string, unknown>;
} | null {
  if (!(err instanceof UnprocessableEntityException)) return null;
  const body = err.getResponse() as {
    violations?: unknown;
    extensions?: Record<string, unknown>;
  };
  if (!Array.isArray(body.violations)) return null;
  const violations = body.violations.filter(
    (v): v is string => typeof v === 'string',
  );
  return body.extensions
    ? { violations, extensions: body.extensions }
    : { violations };
}

// ─── Tests ───────────────────────────────────────────────────

describe('ClaimsService.submit — carrier submission gates', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  // ── duration gate (canSubmitByDuration) ──────────────────

  it('1. calc.totalDays = 0 → 422 duration_insufficient', async () => {
    // Zero worked days from km-calc → NOT >= 10 → reject.
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake, undefined, undefined, makeKmCalc({ totalDays: 0 }));

    const dto: SubmitClaimDto = submitDto();

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), dto);
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v).not.toBeNull();
    expect(v!.violations[0]).toMatch(/co najmniej 10,00 dni/);
    expect(v!.violations[0]).toMatch(/0,00 dni przepracowanych/);
    expect(repoFake.creates).toHaveLength(0);
  });

  it('2. calc.totalDays = 9.99 → 422 duration_insufficient (just below the inclusive boundary)', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake, undefined, undefined, makeKmCalc({ totalDays: 9.99 }));

    const dto: SubmitClaimDto = submitDto();

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), dto);
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v).not.toBeNull();
    expect(v!.violations[0]).toMatch(/co najmniej 10,00 dni/);
    expect(v!.violations[0]).toMatch(/9,99 dni przepracowanych/);
    expect(repoFake.creates).toHaveLength(0);
  });

  it('3. calc.totalDays = 10.00 → submit succeeds (boundary inclusive)', async () => {
    // 10.00 equals threshold 10 → pass (>= comparison).
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake, undefined, undefined, makeKmCalc({ totalDays: 10 }));

    const dto: SubmitClaimDto = submitDto();

    const out = await svc.submit(makeAuth('przewoznik'), dto);

    expect(out.nrZgl).toBe('GWA/100/05/26');
    // DTO mapper propagates the stored auto-recalc result. A fresh submit
    // (even on a `zjechal` outing) never runs `recalcFromDelegation`, so the
    // column stays at its `none` default.
    expect(out.autoRecalcState).toBe('none');
    expect(repoFake.creates).toHaveLength(1);
    // `hoursAdjusted` is verifier-only — submit always seeds both Decimal
    // columns to 0 regardless of what the carrier could theoretically type.
    expect(repoFake.creates[0]!.data.origHoursAdjusted).toBe(0);
    expect(repoFake.creates[0]!.data.hoursAdjustedValue).toBe(0);
    // Time window is DERIVED from the outing's actual datetimes (the carrier no
    // longer supplies it): `timeFrom` = HH:mm(actualDepartureAt ?? departureAt) =
    // "06:30" (fallback to departureAt 06:30, actualDepartureAt null in the
    // fixture); `timeTo` = HH:mm(actualReturnAt 16:45) = "16:45". The working and
    // the immutable `orig*` columns carry the same derived values.
    expect(repoFake.creates[0]!.data.timeFrom).toBe('06:30');
    expect(repoFake.creates[0]!.data.timeTo).toBe('16:45');
    expect(repoFake.creates[0]!.data.origTimeFrom).toBe('06:30');
    expect(repoFake.creates[0]!.data.origTimeTo).toBe('16:45');
    // The requested amount is derived from km-calc — not from the body.
    // paymentEur = (kmGuaranteed - mileage) * ratePerKmEffective
    //            = (10_800 - 8_000) * 0.5 = 1_400.
    expect(repoFake.creates[0]!.data.paymentEur).toBe(1_400);
    // Immutable submit-time payment snapshot — captured EQUAL to the derived
    // paymentEur so the authorization-email «Korekty weryfikatora» diff and the
    // History tab can compare against the verifier's later applied amount.
    expect(repoFake.creates[0]!.data.origPaymentEur).toBe(1_400);
    expect(repoFake.creates[0]!.data.origPaymentEur).toBe(
      repoFake.creates[0]!.data.paymentEur,
    );
    // The engine's boundary-day credited fractions are threaded onto the
    // persisted `Claim.breakdown` JSONB so the web breakdown block can render
    // "ile z pierwszego / ostatniego dnia zaliczono" from the stored claim.
    expect(repoFake.creates[0]!.data.breakdown.firstDay).toEqual({
      date: '2026-03-09',
      fraction: 0.75,
    });
    expect(repoFake.creates[0]!.data.breakdown.lastDay).toEqual({
      date: '2026-03-13',
      fraction: 0.5,
    });
  });

  // ── cooldown gate (cooldownCheck) ────────────────────────

  it('4. lastClaim 100h ago → 422 vehicle_cooldown carrying nextAllowedAt in extensions', async () => {
    // 100h < 144h (6 days) → the carrier must wait another ~44h. The Polish
    // message identifies the boundary date; the structured `extensions`
    // bag carries the same instant as ISO so the UI can compute a countdown.
    const lastCreatedAt = new Date(NOW.getTime() - 100 * 60 * 60 * 1000);
    const expectedNextAt = new Date(
      lastCreatedAt.getTime() + 6 * 24 * 60 * 60 * 1000,
    );
    const repoFake = makeRepo({
      id: 'prev-claim',
      nrZgl: 'GWA/099/05/26',
      createdAt: lastCreatedAt,
    });
    const svc = makeService(repoFake);

    // The default km-calc mock yields `totalDays: 10` (>= threshold 10), so the
    // tier-1 duration gate passes and the cooldown is the ONLY blocker the
    // submit reaches.
    const dto: SubmitClaimDto = submitDto();

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), dto);
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v).not.toBeNull();
    expect(v!.violations).toHaveLength(1);
    expect(v!.violations[0]).toMatch(/Nastepny wniosek na ten pojazd/);
    expect(v!.extensions).toBeDefined();
    expect(v!.extensions!.nextAllowedAt).toBe(expectedNextAt.toISOString());
    // No row written; the cooldown was the only blocker the submit got to.
    expect(repoFake.creates).toHaveLength(0);
    expect(repoFake.findLastCalls).toEqual([{ vehicleId: 'v-1' }]);
  });

  it('5. lastClaim 144h ago (exact boundary) → submit succeeds (inclusive boundary)', async () => {
    // The shared `cooldownCheck` uses `elapsedMs >= requiredMs` — equality
    // is allowed. Locks in the boundary policy: at exactly 144h since the
    // previous claim, the next one is admissible.
    const lastCreatedAt = new Date(NOW.getTime() - 144 * 60 * 60 * 1000);
    const repoFake = makeRepo({
      id: 'prev-claim',
      nrZgl: 'GWA/099/05/26',
      createdAt: lastCreatedAt,
    });
    const svc = makeService(repoFake);

    const dto: SubmitClaimDto = submitDto();

    const out = await svc.submit(makeAuth('przewoznik'), dto);

    expect(out.nrZgl).toBe('GWA/100/05/26');
    expect(repoFake.creates).toHaveLength(1);
    expect(repoFake.findLastCalls).toEqual([{ vehicleId: 'v-1' }]);
  });

  it('7. treats dateEnd = today-in-Warsaw as not-in-future even at UTC-vs-Warsaw day boundary', async () => {
    // Regression: the previous `startOfTodayUtc()` produced "today" in UTC,
    // so a Polish carrier submitting at 00:30 Europe/Warsaw (= 22:30 UTC the
    // previous day) saw `today = yesterday-in-Warsaw` and got a false
    // "Data rozładunku w przyszłości" tier-1 violation for `dateEnd = today
    // in Warsaw`. `startOfTodayBusinessTz()` anchors "today" to the Warsaw
    // calendar, so the comparison now works as the carrier expects.
    //
    // Scenario: now = 2026-05-26T00:30:00+02:00 (Warsaw) = 2026-05-25T22:30:00Z.
    // dateEnd = '2026-05-26' (today in Warsaw) must NOT trip the future-date
    // gate. We use a short period (5 days) and override km-calc with
    // totalDays = 10 so the duration gate also passes — leaving only the
    // future-date check as the candidate failure point.
    const lateNightWarsaw = new Date('2026-05-25T22:30:00.000Z');
    jest.setSystemTime(lateNightWarsaw);

    try {
      const repoFake = makeRepo(null);
      // The outing only sets the anchors now: declared departure 2026-05-22
      // (floor) and actual return 2026-05-26 (deadline anchor).
      const delegations = makeDelegationsRepo(
        makeDelegation({
          departureAt: new Date('2026-05-22T06:30:00.000Z'),
          actualReturnAt: new Date('2026-05-26T00:00:00.000Z'),
          plannedReturnAt: new Date('2026-05-26T00:00:00.000Z'),
        }),
      );
      const svc = makeService(
        repoFake,
        undefined,
        undefined,
        makeKmCalc({ totalDays: 10 }),
        undefined,
        delegations,
      );

      // The carrier declares the boundary date itself — that is the value the
      // future-date gate must evaluate against Warsaw-today.
      const dto: SubmitClaimDto = submitDto({
        dateStart: '2026-05-22',
        dateEnd: '2026-05-26',
      });

      const out = await svc.submit(makeAuth('przewoznik'), dto);

      expect(out.nrZgl).toBe('GWA/100/05/26');
      expect(repoFake.creates).toHaveLength(1);
    } finally {
      // Restore the suite's anchor so subsequent tests aren't affected.
      jest.setSystemTime(NOW);
    }
  });

  it('6. lastClaim status=ODRZUCONO (repo skips it → null) → submit succeeds, cooldown bypassed', async () => {
    // The repository's `findLastNonRejectedForVehicle` excludes ODRZUCONO
    // rows by construction (`status: { not: ODRZUCONO }`). The service
    // therefore sees `null` and the cooldown check trivially passes — even
    // if the rejected claim was created seconds ago. Critical UX: a carrier
    // whose wniosek was rejected can resubmit immediately.
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);

    const dto: SubmitClaimDto = submitDto();

    const out = await svc.submit(makeAuth('przewoznik'), dto);

    expect(out.nrZgl).toBe('GWA/100/05/26');
    expect(repoFake.creates).toHaveLength(1);
    // The repo was consulted exactly once with the carrier's vehicleId — that
    // single round-trip is what guarantees ODRZUCONO claims never reach the
    // service-level cooldown logic.
    expect(repoFake.findLastCalls).toEqual([{ vehicleId: 'v-1' }]);
  });

  // ── carrier-declared mileage (REWORK 2026-07-30) ──────────

  it('7. mileage is the CARRIER-DECLARED value; an all-active period never reads the board', async () => {
    const repoFake = makeRepo(null);
    // Board sum deliberately DIFFERENT from the declared mileage: an all-active
    // period is paid on the carrier's own number, whatever the board says.
    const { repo: dailyKm, sumSpy, boardSpy } = makeDailyKmRepo(6_123);
    const svc = makeService(repoFake, undefined, undefined, undefined, dailyKm);

    const dto: SubmitClaimDto = submitDto({ mileage: 8_000 });

    const out = await svc.submit(makeAuth('przewoznik'), dto);

    expect(out.nrZgl).toBe('GWA/100/05/26');
    expect(repoFake.creates).toHaveLength(1);
    // Persisted verbatim, both in the working column and the carrier snapshot.
    expect(repoFake.creates[0]!.data.mileage).toBe(8_000);
    expect(repoFake.creates[0]!.data.origMileage).toBe(8_000);
    // Every week of the default fixture is active (empty breakdown) — submit
    // must not even read the board.
    expect(sumSpy).not.toHaveBeenCalled();
    expect(boardSpy).not.toHaveBeenCalled();
    expect(repoFake.creates[0]!.data.breakdown.mileageSource).toBe('declared');
  });

  it('8. a declared mileage of 0 → 422 (mileage must be > 0)', async () => {
    // The one sanity rule left on the carrier's number (plus the km/day cap in
    // tier 2). Everything else is the `pracownik` verification step's job.
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);

    const dto: SubmitClaimDto = submitDto({ mileage: 0 });

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), dto);
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v).not.toBeNull();
    expect(v!.violations.some((m) => /Przebieg musi być większy od zera/.test(m))).toBe(
      true,
    );
    expect(repoFake.creates).toHaveLength(0);
  });

  it('9. vehicle/trailer/driver + plate snapshot are taken from the outing, not the body', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);

    const dto: SubmitClaimDto = submitDto();

    await svc.submit(makeAuth('przewoznik'), dto);
    expect(repoFake.creates).toHaveLength(1);
    const data = repoFake.creates[0]!.data;
    // vehicleId + plate snapshot derive from the outing's vehicle relation.
    expect(data.vehicleId).toBe('v-1');
    expect(data.vehiclePlateSnapshot).toBe('WX12345');
  });
});

// ─── delegation link + carrier-declared facts (REWORK 2026-07-30) ──

describe('ClaimsService.submit — delegation link', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  const dto: SubmitClaimDto = submitDto();

  it('persists the CARRIER-DECLARED period verbatim and links delegationId', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);
    await svc.submit(makeAuth('przewoznik'), dto);
    expect(repoFake.creates).toHaveLength(1);
    const data = repoFake.creates[0]!.data;
    expect(data.dateStart.toISOString()).toBe('2026-05-01T00:00:00.000Z');
    expect(data.dateEnd.toISOString()).toBe('2026-05-10T00:00:00.000Z');
    expect(data.delegationId).toBe('deleg-1');
  });

  it('ignores the weryfikator actual departure — the declared dateStart wins', async () => {
    const repoFake = makeRepo(null);
    // Weryfikator recorded a later actual start (2026-05-03) than the carrier
    // declares (2026-05-01). The two systems disagree by design; the claim
    // records the CARRIER's figure and `pracownik` reconciles them later.
    const delegations = makeDelegationsRepo(
      makeDelegation({
        actualDepartureAt: new Date('2026-05-03T00:00:00.000Z'),
      }),
    );
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );
    await svc.submit(makeAuth('przewoznik'), dto);
    const data = repoFake.creates[0]!.data;
    expect(data.dateStart.toISOString()).toBe('2026-05-01T00:00:00.000Z');
    expect(data.dateEnd.toISOString()).toBe('2026-05-10T00:00:00.000Z');
  });

  it('persists the carrier-declared time window into both the working and the snapshot columns', async () => {
    const repoFake = makeRepo(null);
    // The outing's actual datetimes say something else entirely — irrelevant.
    const delegations = makeDelegationsRepo(
      makeDelegation({
        actualDepartureAt: new Date('2026-05-01T07:15:00.000Z'),
        actualReturnAt: new Date('2026-05-10T19:40:00.000Z'),
      }),
    );
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );
    await svc.submit(
      makeAuth('przewoznik'),
      submitDto({ timeFrom: '05:00', timeTo: '21:30' }),
    );
    const data = repoFake.creates[0]!.data;
    expect(data.timeFrom).toBe('05:00');
    expect(data.timeTo).toBe('21:30');
    // The immutable snapshot is what makes the ClaimModal's «deklaracja vs
    // weryfikacja» pair meaningful — it must capture the SAME declared values.
    expect(data.origTimeFrom).toBe('05:00');
    expect(data.origTimeTo).toBe('21:30');
  });

  // ── departure floor (REWORK 2026-07-30) ──────────────────

  it('rejects a dateStart EARLIER than the declared departure — 422 CLAIM_DATE_BEFORE_DEPARTURE', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);

    // Outing declares departureAt 2026-05-01; the carrier claims it loaded on
    // 2026-04-30 — impossible, nobody leaves before they said they would.
    let caught: unknown;
    try {
      await svc.submit(
        makeAuth('przewoznik'),
        submitDto({ dateStart: '2026-04-30' }),
      );
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v).not.toBeNull();
    expect(v!.extensions?.code).toBe('CLAIM_DATE_BEFORE_DEPARTURE');
    // The floor is echoed so the form can pin the date input's `min`.
    expect(v!.extensions?.minDateStart).toBe('2026-05-01');
    expect(repoFake.creates).toHaveLength(0);
  });

  it('accepts a dateStart LATER than the declared departure (delays are legitimate)', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);

    await svc.submit(
      makeAuth('przewoznik'),
      submitDto({ dateStart: '2026-05-04' }),
    );
    expect(repoFake.creates).toHaveLength(1);
    expect(repoFake.creates[0]!.data.dateStart.toISOString()).toBe(
      '2026-05-04T00:00:00.000Z',
    );
  });

  it('accepts a dateStart EQUAL to the declared departure day (boundary inclusive)', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);

    await svc.submit(
      makeAuth('przewoznik'),
      submitDto({ dateStart: '2026-05-01' }),
    );
    expect(repoFake.creates).toHaveLength(1);
  });

  // UWAGI #29 — the floor is the WARSAW day of the true-UTC `departureAt`
  // (docs/19 #16), not its raw UTC day. A departure declared just after
  // midnight Warsaw time still sits on the PREVIOUS UTC day, so a raw-UTC
  // floor came out one day early and let the carrier declare a loading date
  // before the day it said it would leave. Expectations are literals on purpose.

  /** Service wired to an outing with the given anchors. */
  function departureService(
    repoFake: RepoFake,
    delegOverrides: Partial<DelegationRow>,
  ): ClaimsService {
    return makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      makeDelegationsRepo(makeDelegation(delegOverrides)),
    );
  }

  async function catchSubmit(
    svc: ClaimsService,
    overrides: Partial<SubmitClaimDto>,
  ): Promise<unknown> {
    try {
      await svc.submit(makeAuth('przewoznik'), submitDto(overrides));
    } catch (e) {
      return e;
    }
    return undefined;
  }

  // 2026-04-30T22:30Z = 01.05 00:30 Warsaw (CEST, UTC+2).
  const CEST_AFTER_MIDNIGHT = new Date('2026-04-30T22:30:00.000Z');

  it('UWAGI #29 CEST: a 00:30 Warsaw departure floors on the Warsaw day — the UTC day before is 422', async () => {
    const repoFake = makeRepo(null);
    const svc = departureService(repoFake, {
      departureAt: CEST_AFTER_MIDNIGHT,
    });

    const v = readViolation(
      await catchSubmit(svc, { dateStart: '2026-04-30' }),
    );
    expect(v).not.toBeNull();
    expect(v!.extensions?.code).toBe('CLAIM_DATE_BEFORE_DEPARTURE');
    expect(v!.extensions?.minDateStart).toBe('2026-05-01');
    // The Polish message quotes the same (Warsaw) floor, not the UTC day.
    expect(v!.violations).toHaveLength(1);
    expect(v!.violations[0]).toContain('data wyjazdu (2026-05-01)');
    expect(v!.violations[0]).not.toContain('data wyjazdu (2026-04-30)');
    expect(repoFake.creates).toHaveLength(0);
  });

  it('UWAGI #29 CEST: a dateStart on the Warsaw departure day is accepted (boundary inclusive)', async () => {
    const repoFake = makeRepo(null);
    const svc = departureService(repoFake, {
      departureAt: CEST_AFTER_MIDNIGHT,
    });

    await svc.submit(
      makeAuth('przewoznik'),
      submitDto({ dateStart: '2026-05-01' }),
    );
    expect(repoFake.creates).toHaveLength(1);
  });

  describe('UWAGI #29 CET (winter offset)', () => {
    // 2026-01-14T23:30Z = 15.01 00:30 Warsaw (CET, UTC+1). The clock moves to
    // 26.01 so the 7-day deadline from the 24.01 return stays open.
    const CET_NOW = new Date('2026-01-26T10:00:00.000Z');
    const cetOuting: Partial<DelegationRow> = {
      departureAt: new Date('2026-01-14T23:30:00.000Z'),
      actualReturnAt: new Date('2026-01-24T00:00:00.000Z'),
      plannedReturnAt: new Date('2026-01-24T00:00:00.000Z'),
    };

    beforeEach(() => {
      jest.setSystemTime(CET_NOW);
    });
    afterEach(() => {
      // Restore the suite's anchor so subsequent tests aren't affected.
      jest.setSystemTime(NOW);
    });

    it('a 00:30 Warsaw departure floors on the Warsaw day — the UTC day before is 422', async () => {
      const repoFake = makeRepo(null);
      const svc = departureService(repoFake, cetOuting);

      const v = readViolation(
        await catchSubmit(svc, {
          dateStart: '2026-01-14',
          dateEnd: '2026-01-24',
        }),
      );
      expect(v).not.toBeNull();
      expect(v!.extensions?.code).toBe('CLAIM_DATE_BEFORE_DEPARTURE');
      expect(v!.extensions?.minDateStart).toBe('2026-01-15');
      expect(v!.violations[0]).toContain('data wyjazdu (2026-01-15)');
      expect(repoFake.creates).toHaveLength(0);
    });

    it('a dateStart on the Warsaw departure day is accepted (boundary inclusive)', async () => {
      const repoFake = makeRepo(null);
      const svc = departureService(repoFake, cetOuting);

      await svc.submit(
        makeAuth('przewoznik'),
        submitDto({ dateStart: '2026-01-15', dateEnd: '2026-01-24' }),
      );
      expect(repoFake.creates).toHaveLength(1);
    });
  });

  it('UWAGI #29 control: a daytime departure (UTC day == Warsaw day) keeps its floor', async () => {
    const repoFake = makeRepo(null);
    const svc = departureService(repoFake, {
      departureAt: new Date('2026-04-30T06:30:00.000Z'),
    });

    const v = readViolation(
      await catchSubmit(svc, { dateStart: '2026-04-29' }),
    );
    expect(v).not.toBeNull();
    expect(v!.extensions?.code).toBe('CLAIM_DATE_BEFORE_DEPARTURE');
    expect(v!.extensions?.minDateStart).toBe('2026-04-30');
    expect(repoFake.creates).toHaveLength(0);
  });

  // ── deadline anchor (REWORK 2026-07-30) ──────────────────

  it('measures the submission deadline from actualReturnAt, NOT from the declared dateEnd', async () => {
    // The regression this pins: with the deadline anchored on the carrier-typed
    // `dateEnd`, anyone past the window would simply type a fresher unloading
    // date and walk through. The truck actually returned 2026-04-20 — 25 days
    // before NOW (2026-05-15), far past the 7-day window — while the carrier
    // declares a comfortable 2026-05-10. It must still be rejected.
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(
      makeDelegation({
        departureAt: new Date('2026-04-10T06:30:00.000Z'),
        actualReturnAt: new Date('2026-04-20T16:45:00.000Z'),
      }),
    );
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );

    let caught: unknown;
    try {
      await svc.submit(
        makeAuth('przewoznik'),
        submitDto({ dateStart: '2026-04-10', dateEnd: '2026-05-10' }),
      );
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v).not.toBeNull();
    expect(
      v!.violations.some((m) => /Termin na złożenie wniosku minął/.test(m)),
    ).toBe(true);
    expect(repoFake.creates).toHaveLength(0);
  });

  it('accepts a declared dateEnd LATER than the actual return (customer decision: not blocked)', async () => {
    // A truck can come back days after the weryfikator's recorded return, and
    // the carrier may legitimately claim through that date. No gate here — the
    // `pracownik` verification step owns this judgement.
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);

    await svc.submit(
      makeAuth('przewoznik'),
      submitDto({ dateEnd: '2026-05-14' }),
    );
    expect(repoFake.creates).toHaveLength(1);
    expect(repoFake.creates[0]!.data.dateEnd.toISOString()).toBe(
      '2026-05-14T00:00:00.000Z',
    );
  });

  it('rejects an outing still w_trasie (only a zjechal outing may back a wniosek) — 422, no write', async () => {
    // A wniosek can only be filed for a RETURNED outing — its period, times, and
    // mileage are only final once the weryfikator captured the actual
    // departure/return datetimes. A `w_trasie` outing is now a hard 422.
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(
      makeDelegation({ status: 'w_trasie', actualReturnAt: null }),
    );
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );
    await expect(svc.submit(makeAuth('przewoznik'), dto)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(repoFake.creates).toHaveLength(0);
  });

  it('rejects an outing in gotowy (not yet zjechal) — 422, no write', async () => {
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(makeDelegation({ status: 'gotowy' }));
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );
    await expect(svc.submit(makeAuth('przewoznik'), dto)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(repoFake.creates).toHaveLength(0);
  });

  it("rejects an outing belonging to another carrier — 422", async () => {
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(
      makeDelegation({ carrierId: 'someone-else' }),
    );
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );
    await expect(svc.submit(makeAuth('przewoznik'), dto)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(repoFake.creates).toHaveLength(0);
  });

  it('rejects when the outing already has a claim (claimId set) — 409', async () => {
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(
      makeDelegation({ claimId: 'existing-claim' }),
    );
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );
    await expect(svc.submit(makeAuth('przewoznik'), dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(repoFake.creates).toHaveLength(0);
  });

  it('maps a P2002 on delegationId from createWithin to a 409', async () => {
    const repoFake = makeRepo(null);
    // Force the insert to throw a unique-violation on the delegation FK.
    (repoFake.repo.createWithin as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error('unique'), {
        code: 'P2002',
        meta: { target: ['delegationId'] },
      }),
    );
    const svc = makeService(repoFake);
    await expect(svc.submit(makeAuth('przewoznik'), dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  // ── guarantee gate (Vehicle.agreement, _resolveDelegationContext seam) ──

  // Reads the single-code 422 envelope (NOT the `violations[]` shape) thrown by
  // the guarantee gate; returns the stable code or null if not shaped as such.
  function readExtensionsCode(err: unknown): string | null {
    if (!(err instanceof UnprocessableEntityException)) return null;
    const body = err.getResponse() as {
      extensions?: { code?: unknown };
    };
    return typeof body.extensions?.code === 'string'
      ? body.extensions.code
      : null;
  }

  it('rejects when the outing vehicle has agreement=false — 422 VEHICLE_NOT_GUARANTEED, no write', async () => {
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(
      makeDelegation({
        vehicle: {
          id: 'v-1',
          plateNumber: 'WX12345',
          sideNumber: null,
          agreement: false,
          rateDe: null,
          rateUe: null,
          rateExport: null,
          rateImport: null,
          ratesPlusTolls: false,
          agreementScans: [{ category: 'agreement', status: 'approved', expiresAt: null, deletedAt: null }],
          gpsDeviceNumber: null,
          plannerId: null,
          dispatchTeamId: null,
          dispatchTeam: null,
          planner: null,
        },
      }),
    );
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );
    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), dto);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnprocessableEntityException);
    expect(readExtensionsCode(caught)).toBe('VEHICLE_NOT_GUARANTEED');
    // No claim persisted — the gate fires before km-calc / createWithin.
    expect(repoFake.creates).toHaveLength(0);
  });

  it('rejects when the outing vehicle has agreement=null (null treated as not guaranteed) — 422 VEHICLE_NOT_GUARANTEED', async () => {
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(
      makeDelegation({
        vehicle: {
          id: 'v-1',
          plateNumber: 'WX12345',
          sideNumber: null,
          agreement: null,
          rateDe: null,
          rateUe: null,
          rateExport: null,
          rateImport: null,
          ratesPlusTolls: false,
          agreementScans: [{ category: 'agreement', status: 'approved', expiresAt: null, deletedAt: null }],
          gpsDeviceNumber: null,
          plannerId: null,
          dispatchTeamId: null,
          dispatchTeam: null,
          planner: null,
        },
      }),
    );
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      undefined,
      undefined,
      delegations,
    );
    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), dto);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnprocessableEntityException);
    expect(readExtensionsCode(caught)).toBe('VEHICLE_NOT_GUARANTEED');
    expect(repoFake.creates).toHaveLength(0);
  });

  it('passes the guarantee gate when the outing vehicle has agreement=true (reaches the normal happy path)', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(repoFake);
    await svc.submit(makeAuth('przewoznik'), dto);
    // The default fixture is guaranteed (agreement=true) — the claim persists.
    expect(repoFake.creates).toHaveLength(1);
  });

  // User decision 2026-11-18 — the `w_trasie` snapshot decides, strictly.
  it('on porozumienie at departure, scan deleted + flag off since → the claim persists', async () => {
    const base = makeDelegation();
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(
      makeDelegation({
        agreementEffectiveAtDeparture: true,
        vehicle: {
          ...base.vehicle!,
          agreement: false,
          agreementScans: [
            {
              category: 'agreement',
              status: 'approved',
              expiresAt: null,
              deletedAt: new Date('2026-05-12T09:00:00.000Z'),
            },
          ],
        },
      }),
    );
    const svc = makeService(repoFake, undefined, undefined, undefined, undefined, delegations);
    await svc.submit(makeAuth('przewoznik'), dto);
    expect(repoFake.creates).toHaveLength(1);
  });

  it('NOT on porozumienie at departure, approved since → 422 VEHICLE_NOT_GUARANTEED, no write', async () => {
    const repoFake = makeRepo(null);
    const delegations = makeDelegationsRepo(
      makeDelegation({ agreementEffectiveAtDeparture: false }),
    );
    const svc = makeService(repoFake, undefined, undefined, undefined, undefined, delegations);
    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), dto);
    } catch (e) {
      caught = e;
    }
    expect(readExtensionsCode(caught)).toBe('VEHICLE_NOT_GUARANTEED');
    expect(repoFake.creates).toHaveLength(0);
  });
});

// ── Zero-guarantee violation texts (feature «wyłączane limity», 2026-09-20) ──

describe('ClaimsService.submit — why is the guarantee zero?', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  /**
   * The weeks of the default period 01.05–10.05.2026 — W18 (Fri 01.05, an
   * EU-ban day, – Sun 03.05: no counted weekday) and W19 (04–10.05: 5) — with
   * their weekday guarantee explicitly switched off (`kmPerDay = 0`). The
   * fake's `totalDays` (12) only feeds the duration gate, which must pass.
   */
  function disabledWeeks(): WeekBreakdown[] {
    return [
      makeWeekRow('2026-W18', {
        periodStart: '2026-05-01',
        workingDays: 0,
        kmPerDay: 0,
        excludedDays: [{ date: '2026-05-01', label: 'Swieto Pracy' }],
      }),
      makeWeekRow('2026-W19', { periodEnd: '2026-05-10', kmPerDay: 0 }),
    ];
  }

  it('every week switched off → «Gwarancja km jest wyłączona dla tego okresu.»', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      makeKmCalc({
        totalDays: 12,
        rawTotalDays: 12,
        kmGuaranteed: 0,
        breakdown: disabledWeeks(),
      }),
    );

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), submitDto());
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v!.violations).toContain(
      'Gwarancja km jest wyłączona dla tego okresu.',
    );
    expect(repoFake.creates).toHaveLength(0);
  });

  it('a week of the period has NO WeeklyLimit row → «Brak skonfigurowanych limitów…»', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      makeKmCalc(
        {
          totalDays: 12,
          rawTotalDays: 12,
          // Zero guarantee even though a week is "active" — e.g. an active
          // week whose credited days all fell away.
          kmGuaranteed: 0,
          breakdown: [
            disabledWeeks()[0]!,
            makeWeekRow('2026-W19', { kmPerDay: 540, kmInWeek: 0 }),
          ],
        },
        /* configured */ false,
      ),
    );

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), submitDto());
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(
      v!.violations.some((x) => x.startsWith('Brak skonfigurowanych limitów km')),
    ).toBe(true);
  });

  it('no counted days at all → the legacy generic wording (duration gate explains it)', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      makeKmCalc({ totalDays: 0, rawTotalDays: 0, kmGuaranteed: 0, breakdown: [] }),
    );

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), submitDto());
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v!.violations).toContain('Brak limitu km gwarantowanych w tym okresie.');
  });

  it('an all-active period with no under-run keeps the declared wording', async () => {
    const repoFake = makeRepo(null);
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      makeKmCalc({ kmGuaranteed: 5_000 }),
    );

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), submitDto({ mileage: 8_000 }));
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v!.violations).toEqual([
      'Km zrealizowane (8000) są równe lub wyższe niż km gwarantowane (5000). ' +
        'Brak podstaw do dopłaty.',
    ]);
  });
});

// ─── mixed period settled on the daily-km board (docs/20 §0⁵) ──

describe('ClaimsService.submit — mixed period settled on the daily-km board', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  // 27.04–11.05.2026 per ISO week: W18 (Mon 27.04 – Sun 03.05) guaranteed —
  // 4 weekdays × 540 = 2160 km (Fri 01.05 is an EU-ban day); W19 (04–10.05)
  // and W20 (Mon 11.05) switched off — 6 counted days. The outing departed on
  // the 27th so the departure floor lets the carrier declare that start.
  const MIXED_CALC: Partial<KmCalcResult> = {
    totalDays: 10,
    rawTotalDays: 10,
    kmGuaranteed: 2_160,
    ratePerKmEffective: 0.5,
    breakdown: [
      makeWeekRow('2026-W18', {
        workingDays: 4,
        excludedDays: [{ date: '2026-05-01', label: 'Swieto Pracy' }],
      }),
      makeWeekRow('2026-W19', { kmPerDay: 0 }),
      makeWeekRow('2026-W20', { periodEnd: '2026-05-11', workingDays: 1, kmPerDay: 0 }),
    ],
  };

  const MIXED_DTO = submitDto({ dateStart: '2026-04-27', dateEnd: '2026-05-11' });

  /** The board of the guaranteed week W18 (every calendar day): idle unless `km` names it. */
  function w18Board(km: Record<string, number>): BoardDay[] {
    return [
      '2026-04-27',
      '2026-04-28',
      '2026-04-29',
      '2026-04-30',
      '2026-05-01',
      '2026-05-02',
      '2026-05-03',
    ].map(
      (date): BoardDay =>
        km[date] === undefined
          ? { date, state: 'idle', km: null }
          : { date, state: 'drove', km: km[date]! },
    );
  }

  function mixedService(repoFake: RepoFake, board: BoardDay[]) {
    const daily = makeDailyKmRepo(0, board);
    const svc = makeService(
      repoFake,
      undefined,
      undefined,
      makeKmCalc(MIXED_CALC),
      daily.repo,
      makeDelegationsRepo(
        makeDelegation({ departureAt: new Date('2026-04-27T06:30:00.000Z') }),
      ),
    );
    return { svc, daily };
  }

  it('pays the guaranteed week on the board and persists mileageSource=board', async () => {
    const repoFake = makeRepo(null);
    const { svc, daily } = mixedService(
      repoFake,
      w18Board({ '2026-04-27': 400, '2026-04-28': 400 }),
    );

    const out = await svc.submit(makeAuth('przewoznik'), MIXED_DTO);

    // 2_160 − 800 (board, W18 only) = 1_360 ⇒ 680 €. The declared 8_000 km
    // would have wiped the dopłata out entirely.
    expect(out.kmDifference).toBe(1_360);
    expect(out.paymentEur).toBe(680);
    const persisted = repoFake.creates[0]!.data;
    expect(persisted.breakdown.mileageSource).toBe('board');
    expect(persisted.breakdown.mileageEffective).toBe(800);
    expect(persisted.breakdown.daysActive).toBe(4);
    expect(persisted.breakdown.daysTotal).toBe(10);
    // The persisted rows are the weekly ones the engine produced.
    expect(persisted.breakdown.breakdown.map((w) => w.isoWeek)).toEqual([
      '2026-W18',
      '2026-W19',
      '2026-W20',
    ]);
    expect(persisted.origPaymentEur).toBe(680);
    // The per-week board detail is live data — never persisted.
    expect('board' in persisted.breakdown).toBe(false);
    // `mileage` / `drivenDays` / `kmPerDay` stay the declared, full-period facts.
    expect(persisted.mileage).toBe(8_000);
    expect(persisted.drivenDays).toBe(10);
    expect(persisted.kmPerDay).toBe(800);
    // ONE board read — the outing vehicle, [dateStart, dateEnd + 1d).
    expect(daily.boardSpy).toHaveBeenCalledTimes(1);
    expect(daily.boardSpy).toHaveBeenCalledWith(
      'v-1',
      new Date('2026-04-27T00:00:00.000Z'),
      new Date('2026-05-12T00:00:00.000Z'),
    );
    expect(daily.sumSpy).not.toHaveBeenCalled();
  });

  it('a day not yet on the board does not block the submit (it blocks the accept later)', async () => {
    const repoFake = makeRepo(null);
    const { svc } = mixedService(
      repoFake,
      w18Board({ '2026-04-27': 400 }).filter((d) => d.date !== '2026-04-30'),
    );

    const out = await svc.submit(makeAuth('przewoznik'), MIXED_DTO);

    // 2_160 − 400 = 1_760 ⇒ 880 €; the missing day counts 0 km, nothing guessed.
    expect(out.paymentEur).toBe(880);
    expect(repoFake.creates).toHaveLength(1);
  });

  it('no under-run on the board ⇒ the mixed wording, without quoting the carrier or board figure', async () => {
    const repoFake = makeRepo(null);
    const { svc } = mixedService(repoFake, w18Board({ '2026-04-27': 3_000 }));

    let caught: unknown;
    try {
      await svc.submit(makeAuth('przewoznik'), MIXED_DTO);
    } catch (e) {
      caught = e;
    }
    const v = readViolation(caught);
    expect(v!.violations).toEqual([
      'W tygodniach objętych gwarancją przebieg jest równy lub wyższy niż km ' +
        'gwarantowane (2160). Brak podstaw do dopłaty.',
    ]);
    expect(repoFake.creates).toHaveLength(0);
  });
});

// ─── UWAGI #2 (2026-10-22) — staff deeplink of the submit notification ──────
//
// The only employee claim page is the list `/employee/claims`; `?nrZgl=` opens
// the ClaimModal on arrival. The old `/employee/claims/{nrZgl}` link 404'd.
// `_notifySubmit` is driven directly (as `claims.service.recipients.spec.ts`
// drives `_collectClaimRecipients`): the submit pipeline fires it
// fire-and-forget after the tx, and the gates above are not what is under test.

describe('ClaimsService._notifySubmit — staff deeplink (UWAGI #2)', () => {
  type SubmittedCall = [string, Record<string, unknown>];

  function makeNotifyHarness(appUrl: string): {
    svc: ClaimsService;
    claimSubmitted: jest.Mock;
  } {
    const claimSubmitted = jest.fn(async () => undefined);
    const client = {
      user: {
        findFirst: jest.fn(async () => null),
        // admin + pracownik query → one opener; planista lookups → none.
        findMany: jest.fn(async (args: { where?: { role?: unknown } }) =>
          args.where?.role ? [{ email: 'pracownik@example.com' }] : [],
        ),
      },
      carrier: {
        findFirst: jest.fn(async () => ({
          user: { email: 'carrier@example.com', login: 'pwz1', name: 'Pwz One' },
          opiekun: { email: 'opiekun@example.com' },
        })),
      },
      delegation: { findFirst: jest.fn(async () => null) },
      vehiclePlannerAssignment: { findMany: jest.fn(async () => []) },
    };
    const prisma = {
      client,
      get tx() {
        return client;
      },
    } as unknown as PrismaService;
    const config = {
      get: jest.fn((key: string) => (key === 'APP_URL' ? appUrl : undefined)),
    } as unknown as ConfigService<Env, true>;
    const svc = new ClaimsService(
      {} as ClaimsRepository,
      {} as CarriersRepository,
      {} as VehiclesRepository,
      {} as DriversRepository,
      {} as TrailersRepository,
      {} as KmCalcService,
      {} as NrZglService,
      prisma,
      makeAuditWriter(),
      { enqueueClaimSubmitted: claimSubmitted } as unknown as MailService,
      config,
    );
    return { svc, claimSubmitted };
  }

  const row = {
    nrZgl: 'GWA/100/05/26',
    carrierId: 'c-1',
    vehicleId: 'v-1',
    delegationId: null,
    vehiclePlateSnapshot: 'WX12345',
    dateStart: new Date('2026-05-01T00:00:00.000Z'),
    dateEnd: new Date('2026-05-10T00:00:00.000Z'),
    mileage: 4_000,
    kmGuaranteed: 5_400,
    kmDifference: 1_400,
    drivenDays: 10,
    paymentEur: 700,
  } as ClaimRow;

  /** Runs the notification; returns the enqueued props keyed by recipient. */
  async function notify(
    appUrl: string,
  ): Promise<Map<string, Record<string, unknown>>> {
    const h = makeNotifyHarness(appUrl);
    await (
      h.svc as unknown as { _notifySubmit(r: ClaimRow): Promise<void> }
    )._notifySubmit(row);
    const calls = h.claimSubmitted.mock.calls as unknown as SubmittedCall[];
    return new Map(calls.map(([to, props]) => [to, props]));
  }

  it('the opener (pracownik) gets /employee/claims?nrZgl=<encoded>', async () => {
    const byRecipient = await notify('http://localhost:3000');

    const deeplink = byRecipient.get('pracownik@example.com')?.deeplink;
    expect(deeplink).toBe(
      'http://localhost:3000/employee/claims?nrZgl=GWA%2F100%2F05%2F26',
    );
    expect(deeplink).not.toContain('/employee/claims/');
  });

  it('a trailing slash on APP_URL does not double the slash', async () => {
    const byRecipient = await notify('https://gwarancje.example.com/');

    expect(byRecipient.get('pracownik@example.com')?.deeplink).toBe(
      'https://gwarancje.example.com/employee/claims?nrZgl=GWA%2F100%2F05%2F26',
    );
  });

  it('non-openers (carrier receipt, opiekun) still get no deeplink', async () => {
    const byRecipient = await notify('http://localhost:3000');

    expect(byRecipient.get('carrier@example.com')).toBeDefined();
    expect(byRecipient.get('carrier@example.com')).not.toHaveProperty('deeplink');
    expect(byRecipient.get('opiekun@example.com')).toBeDefined();
    expect(byRecipient.get('opiekun@example.com')).not.toHaveProperty('deeplink');
  });
});
