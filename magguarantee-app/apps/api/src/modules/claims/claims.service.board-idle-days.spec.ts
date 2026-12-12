// `boardIdleDays` — «Przewoźnik nie jeździł N dni», the staff verification
// hint of docs/31 §5.6 (2026-11-04), on both staff reads:
//   • GET  /claims/:nrZgl          — stored period, the claim's frozen limits;
//   • POST /claims/:nrZgl/preview  — previewed period, the limits the preview
//                                    is priced with (frozen snapshot per week,
//                                    live `weekly_limits` for a week it lacks).
// Set = `idle` rows of the claim's vehicle inside the period on a GUARANTEE
// DAY (docs/31 §2); prefill = Mon–Fri × 24 h, a credited Saturday is listed
// but left to the verifier. A hint — money, breakdown and writes untouched.
//
// Calendar used throughout (ISO weeks of November 2026):
//   W45 = Mon 02.11 … Sun 08.11
//   W46 = Mon 09.11 … Sun 15.11 (Wed 11.11 — EU ban «Dzień Niepodległości»)
//   W47 = Mon 16.11 … Sun 22.11
//
// Style mirrors `claims.service.preview.spec.ts`: hand-rolled fakes.

import {
  FALLBACK_WEEK_LIMIT,
  formatIsoWeekKey,
  type BoardDay,
  type IsoWeekRef,
  type KmCalcResult,
  type PreviewClaimDto,
  type WeekBreakdown,
  type WeekLimit,
} from '@magguarantee/shared';

import type { AuditWriter } from '../audit/audit.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type {
  CarrierRow,
  CarriersRepository,
} from '../carriers/carriers.repository';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { KmCalcService } from '../km-calc/km-calc.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehicleDailyKmRepository } from '../vehicles/vehicle-daily-km.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import { makeAuthUser, withoutPermission } from '../../common/testing/make-auth-user';
import { makeWeekRow } from '../../common/testing/week-breakdown';
import { ClaimsService } from './claims.service';
import type { ClaimRow, ClaimsRepository } from './claims.repository';
import type { NrZglService } from './nr-zgl.service';

// ─── fixtures ────────────────────────────────────────────────

const NOW = new Date('2026-11-24T10:00:00.000Z');

/** W45 — weekdays at 540 km, Saturday 07.11 guaranteed (300 km) and credited. */
const W45 = makeWeekRow('2026-W45', {
  kmPerSaturday: 300,
  saturdaysCounted: 1,
  saturdayDays: ['2026-11-07'],
  kmFromSaturdays: 300,
});
/** W46 — weekdays at 540 km, no Saturday guarantee, 11.11 an EU-ban day. */
const W46 = makeWeekRow('2026-W46', {
  workingDays: 4,
  excludedDays: [{ date: '2026-11-11', label: 'Dzien Niepodleglosci (FR/BE)' }],
});
/** W47 — weekday guarantee switched OFF (`kmPerDay = 0`), period ends Fri 20.11. */
const W47_OFF = makeWeekRow('2026-W47', { kmPerDay: 0, periodEnd: '2026-11-20' });

function makeAuth(role: AuthUser['role'], sub = 'u-actor'): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: 'actor',
    email: 'actor@example.com',
    name: 'Actor',
    mustChangePassword: false,
  });
}

/** Stored envelope over the given week rows (only the limits snapshot matters here). */
function storedBreakdown(weeks: WeekBreakdown[]): ClaimRow['breakdown'] {
  return {
    totalDays: 10,
    rawTotalDays: 10,
    kmGuaranteed: weeks.reduce((sum, w) => sum + w.kmInWeek, 0),
    ratePerKmEffective: 0.5,
    breakdown: weeks,
    firstDay: null,
    lastDay: null,
    daysActive: 10,
    daysTotal: 10,
  };
}

/** A wniosek over Mon 02.11 … Fri 13.11.2026, priced on W45 + W46. */
function makeClaim(overrides: Partial<ClaimRow> = {}): ClaimRow {
  return {
    id: 'claim-id-1',
    nrZgl: 'GWA/045/11/26',
    carrierId: 'c-1',
    carrier: { id: 'c-1', login: 'pwz1', name: 'Pwz One' },
    vehicleId: 'v-1',
    vehicle: { id: 'v-1', plateNumber: 'WX12345', sideNumber: null },
    vehiclePlateSnapshot: 'WX12345',
    dateStart: new Date('2026-11-02T00:00:00.000Z'),
    dateEnd: new Date('2026-11-13T00:00:00.000Z'),
    timeFrom: '08:00',
    timeTo: '18:00',
    drivenDays: 10,
    mileage: 4_000,
    kmPerDay: 540,
    kmGuaranteed: 5_160,
    kmDifference: 1_160,
    paymentEur: 580,
    ratePerKmEffective: 0.5,
    breakdown: storedBreakdown([W45, W46]),
    status: 'NA_WERYFIKACJI',
    statusChangedAt: new Date('2026-11-16T08:00:00.000Z'),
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
    origDateStart: new Date('2026-11-02T00:00:00.000Z'),
    origDateEnd: new Date('2026-11-13T00:00:00.000Z'),
    origMileage: 4_000,
    origPaymentEur: 580,
    origTimeFrom: '08:00',
    origTimeTo: '18:00',
    origHoursAdjusted: 0,
    hoursAdjustedValue: 0,
    approverGateRequired: false,
    approverGateNotifiedAt: null,
    approverGateNotifiedAmount: null,
    approverGateClearedAt: null,
    approverGateClearedById: null,
    attachments: [],
    delegationId: null,
    delegationDepartureAt: null,
    delegationActualDepartureAt: null,
    delegationPlannedReturnAt: null,
    delegationActualReturnAt: null,
    delegationStatus: null,
    delegationBreakAnchorAt: null,
    delegationBreakDeadlineAt: null,
    periodAdjustedByVerifier: false,
    autoRecalcState: 'none',
    createdAt: new Date('2026-11-16T08:00:00.000Z'),
    updatedAt: new Date('2026-11-16T08:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

function makeCarrier(overrides: Partial<CarrierRow> = {}): CarrierRow {
  return {
    pendingFields: [],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    id: 'c-1',
    userId: 'u-przewoznik-1',
    login: 'pwz1',
    email: 'p@example.com',
    name: 'Pwz One',
    company: null,
    active: true,
    nip: '0000000000',
    vatId: 'PL0000000000',
    contactPerson: 'Jan Kontakt',
    phone: '+48000000000',
    ordersEmail: 'zlecenia@example.com',
    accountEur: 'PL00 0000 0000 0000',
    accountPln: null,
    paymentTerms: 30,
    insuranceValue: 100_000,
    cabotageDe: false,
    registryKind: 'ceidg',
    registryCountry: null,
    registryDetails: null,
    approvedDocuments: [],
    numberOfVehicle: null,
    companyAddress: 'ul. Testowa 1',
    counts: { vehicles: 1, trailers: 1, drivers: 1 },
    opiekunId: 'op-fixture',
    opiekun: { id: 'op-fixture', login: 'op', name: null },
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

const idle = (date: string): BoardDay => ({ date, state: 'idle', km: null });
const drove = (date: string, km: number): BoardDay => ({ date, state: 'drove', km });

const NONE = { count: 0, dates: [], weekdayCount: 0, suggestedHours: 0 };

// ─── fakes ───────────────────────────────────────────────────

/**
 * Board fake. By default it honours the half-open `[from, toExclusive)`
 * window like the real repository; `unfiltered` returns every row, so the
 * service's own period filter is what is under test.
 */
function makeBoardRepo(
  rows: BoardDay[],
  opts: { unfiltered?: boolean } = {},
): { repo: VehicleDailyKmRepository; listSpy: jest.Mock } {
  const inWindow = (date: string, from: Date, toExclusive: Date): boolean => {
    const t = new Date(`${date}T00:00:00.000Z`).getTime();
    return t >= from.getTime() && t < toExclusive.getTime();
  };
  const listSpy = jest.fn(
    async (_vehicleId: string, from: Date, toExclusive: Date) =>
      opts.unfiltered ? rows : rows.filter((r) => inWindow(r.date, from, toExclusive)),
  );
  return {
    repo: {
      listBoardDays: listSpy,
      sumDroveKm: jest.fn(async () => 0),
    } as unknown as VehicleDailyKmRepository,
    listSpy,
  };
}

/** An all-active km-calc result over W45 + W46 (what the preview prices). */
const ACTIVE_RESULT: KmCalcResult = {
  totalDays: 10,
  rawTotalDays: 10,
  kmGuaranteed: W45.kmInWeek + W46.kmInWeek,
  ratePerKmEffective: 0.5,
  breakdown: [W45, W46],
  firstDay: null,
  lastDay: null,
};

/**
 * km-calc fake. `resolveWeekLimits` answers like the real one: only the
 * requested weeks that `live` configures, plus the fallback.
 */
function makeKm(
  opts: { live?: Record<string, WeekLimit>; result?: KmCalcResult } = {},
): { svc: KmCalcService; resolveSpy: jest.Mock; calcSpy: jest.Mock } {
  const live = opts.live ?? {};
  const resolveSpy = jest.fn(async (weeks: readonly IsoWeekRef[]) => {
    const limits: Record<string, WeekLimit> = {};
    for (const w of weeks) {
      const key = formatIsoWeekKey(w.isoYear, w.isoWeek);
      const row = key === null ? undefined : live[key];
      if (key !== null && row) limits[key] = row;
    }
    return { limits, fallback: FALLBACK_WEEK_LIMIT };
  });
  const calcSpy = jest.fn(async () => opts.result ?? ACTIVE_RESULT);
  return {
    svc: { calc: calcSpy, resolveWeekLimits: resolveSpy } as unknown as KmCalcService,
    resolveSpy,
    calcSpy,
  };
}

function makePrismaService(): PrismaService {
  const client = {
    user: { findFirst: jest.fn(async () => null) },
    carrier: { findFirst: jest.fn(async () => null) },
    appConfig: { findMany: jest.fn(async () => []) },
  };
  return {
    client,
    get tx() {
      return client;
    },
  } as unknown as PrismaService;
}

function makeService(
  claims: ClaimRow[],
  km: KmCalcService,
  dailyKm: VehicleDailyKmRepository,
  carriers: CarrierRow[] = [],
): ClaimsService {
  const byNr = new Map(claims.map((c) => [c.nrZgl, c] as const));
  const noop = {} as unknown;
  return new ClaimsService(
    {
      findByNrZgl: jest.fn(async (nr: string) => byNr.get(nr) ?? null),
    } as unknown as ClaimsRepository,
    {
      findIdByUserId: jest.fn(
        async (userId: string) => carriers.find((c) => c.userId === userId)?.id ?? null,
      ),
    } as unknown as CarriersRepository,
    noop as VehiclesRepository,
    noop as DriversRepository,
    noop as TrailersRepository,
    km,
    noop as NrZglService,
    makePrismaService(),
    { log: jest.fn(async () => undefined) } as unknown as AuditWriter,
    undefined,
    undefined,
    dailyKm,
  );
}

// ─── GET /claims/:nrZgl — staff detail ──────────────────────

describe('ClaimsService.getOne — boardIdleDays (docs/31 §5.6)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  async function detail(
    rows: BoardDay[],
    claim: ClaimRow = makeClaim(),
    km = makeKm(),
    user: AuthUser = makeAuth('pracownik'),
  ) {
    const board = makeBoardRepo(rows);
    const svc = makeService([claim], km.svc, board.repo);
    const out = await svc.getOne(user, claim.nrZgl);
    return { out, board, km };
  }

  it('idle on a guarantee weekday is counted; the prefill is weekdays × 24 h', async () => {
    const { out } = await detail([idle('2026-11-02'), idle('2026-11-05')]);

    expect(out.boardIdleDays).toEqual({
      count: 2,
      dates: ['2026-11-02', '2026-11-05'],
      weekdayCount: 2,
      suggestedHours: 48,
    });
  });

  it('idle on an EU-ban weekday (Wed 11.11) is not a guarantee day — not counted', async () => {
    const { out } = await detail([idle('2026-11-11'), idle('2026-11-12')]);

    expect(out.boardIdleDays).toEqual({
      count: 1,
      dates: ['2026-11-12'],
      weekdayCount: 1,
      suggestedHours: 24,
    });
  });

  it('idle on a credited Saturday is counted but NOT in suggestedHours (the verifier decides)', async () => {
    const { out } = await detail([idle('2026-11-06'), idle('2026-11-07')]);

    expect(out.boardIdleDays).toEqual({
      count: 2,
      dates: ['2026-11-06', '2026-11-07'],
      weekdayCount: 1,
      suggestedHours: 24,
    });
  });

  it('idle on a Saturday of a week without a Saturday guarantee is not counted', async () => {
    const { out } = await detail([idle('2026-11-14')]);

    expect(out.boardIdleDays).toEqual(NONE);
  });

  it('idle on a Sunday is never counted', async () => {
    const { out, km } = await detail([idle('2026-11-08')]);

    expect(out.boardIdleDays).toEqual(NONE);
    // Sundays are dropped before any limits are looked up.
    expect(km.resolveSpy).not.toHaveBeenCalled();
  });

  it("`drove 0` is not idle (myfloat's fault) — neither it nor a driven day is counted", async () => {
    const { out } = await detail([
      drove('2026-11-03', 0),
      drove('2026-11-04', 450),
      idle('2026-11-05'),
    ]);

    expect(out.boardIdleDays).toEqual({
      count: 1,
      dates: ['2026-11-05'],
      weekdayCount: 1,
      suggestedHours: 24,
    });
  });

  it('rows outside the stored period are ignored (inclusive ends, window asked of the repo)', async () => {
    const claim = makeClaim();
    const board = makeBoardRepo(
      [
        idle('2026-10-30'), // Fri before dateStart
        idle('2026-11-02'), // dateStart itself
        idle('2026-11-13'), // dateEnd itself
        idle('2026-11-16'), // Mon after dateEnd
      ],
      { unfiltered: true },
    );
    const svc = makeService([claim], makeKm().svc, board.repo);

    const out = await svc.getOne(makeAuth('pracownik'), claim.nrZgl);

    expect(out.boardIdleDays).toEqual({
      count: 2,
      dates: ['2026-11-02', '2026-11-13'],
      weekdayCount: 2,
      suggestedHours: 48,
    });
    expect(board.listSpy).toHaveBeenCalledWith(
      'v-1',
      new Date('2026-11-02T00:00:00.000Z'),
      new Date('2026-11-14T00:00:00.000Z'),
    );
  });

  it('weekdays of a `kmPerDay = 0` week are not guarantee days; the mixed settlement reuses the one board read', async () => {
    const claim = makeClaim({
      dateEnd: new Date('2026-11-20T00:00:00.000Z'),
      breakdown: storedBreakdown([W45, W46, W47_OFF]),
    });
    const km = makeKm({
      result: { ...ACTIVE_RESULT, breakdown: [W45, W46, W47_OFF] },
    });

    const { out, board } = await detail(
      [idle('2026-11-02'), idle('2026-11-16'), idle('2026-11-17')],
      claim,
      km,
    );

    expect(out.boardIdleDays).toEqual({
      count: 1,
      dates: ['2026-11-02'],
      weekdayCount: 1,
      suggestedHours: 24,
    });
    // Mixed period: the live boardSettlement is priced on the same rows.
    expect(out.boardSettlement).not.toBeNull();
    expect(board.listSpy).toHaveBeenCalledTimes(1);
  });

  it("the claim's FROZEN breakdown decides, not today's limits (no live read when it covers every week)", async () => {
    // Today W45 lost its Saturday guarantee and W46 gained one — the claim was
    // priced before either change; its own guarantee is what the hint follows.
    const km = makeKm({
      live: {
        '2026-W45': { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 0 },
        '2026-W46': { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 300 },
      },
    });

    const { out } = await detail([idle('2026-11-07'), idle('2026-11-14')], makeClaim(), km);

    expect(out.boardIdleDays).toEqual({
      count: 1,
      dates: ['2026-11-07'],
      weekdayCount: 0,
      suggestedHours: 0,
    });
    expect(km.resolveSpy).not.toHaveBeenCalled();
  });

  it('a breakdown without week rows (no snapshot) resolves the weeks live', async () => {
    // Period through Sat 14.11 so both Saturdays are inside it.
    const claim = makeClaim({
      dateEnd: new Date('2026-11-14T00:00:00.000Z'),
      breakdown: storedBreakdown([]),
    });
    const km = makeKm({
      live: { '2026-W46': { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 250 } },
    });

    const { out } = await detail([idle('2026-11-07'), idle('2026-11-14')], claim, km);

    // Live W45: no row ⇒ fallback (no Saturday); live W46: Saturday 250 km.
    expect(out.boardIdleDays).toEqual({
      count: 1,
      dates: ['2026-11-14'],
      weekdayCount: 0,
      suggestedHours: 0,
    });
    expect(km.resolveSpy).toHaveBeenCalledWith([
      { isoYear: 2026, isoWeek: 45 },
      { isoYear: 2026, isoWeek: 46 },
    ]);
  });

  it('an empty board ⇒ count 0 (not null), no limits read', async () => {
    const { out, km } = await detail([]);

    expect(out.boardIdleDays).toEqual(NONE);
    expect(km.resolveSpy).not.toHaveBeenCalled();
  });

  it('a claim without a vehicle ⇒ null (unknowable, not zero), board never read', async () => {
    const { out, board } = await detail(
      [idle('2026-11-02')],
      makeClaim({ vehicleId: null, vehicle: null }),
    );

    expect(out.boardIdleDays).toBeNull();
    expect(board.listSpy).not.toHaveBeenCalled();
  });

  it('the stored money is returned untouched next to the hint', async () => {
    const claim = makeClaim();
    const { out, km } = await detail([idle('2026-11-02'), idle('2026-11-03')], claim);

    expect(out.boardIdleDays?.suggestedHours).toBe(48);
    expect(out.paymentEur).toBe(claim.paymentEur);
    expect(out.kmDifference).toBe(claim.kmDifference);
    expect(out.hoursAdjustedValue).toBe(0);
    // All-active stored period: nothing re-priced.
    expect(km.calcSpy).not.toHaveBeenCalled();
  });

  it('przewoźnik (own wniosek): no `boardIdleDays` key and the board is never read', async () => {
    const carrier = makeCarrier();
    const claim = makeClaim({ carrierId: carrier.id });
    const board = makeBoardRepo([idle('2026-11-02')]);
    const svc = makeService([claim], makeKm().svc, board.repo, [carrier]);

    const out = await svc.getOne(makeAuth('przewoznik', carrier.userId), claim.nrZgl);

    expect('boardIdleDays' in out).toBe(false);
    expect(out.boardSettlement).toBeNull();
    expect(board.listSpy).not.toHaveBeenCalled();
  });

  it('claims.verify decides, not the role: a pracownik without it gets no hint', async () => {
    const { out, board } = await detail(
      [idle('2026-11-02')],
      makeClaim(),
      makeKm(),
      withoutPermission(makeAuth('pracownik'), 'claims.verify'),
    );

    expect('boardIdleDays' in out).toBe(false);
    expect(board.listSpy).not.toHaveBeenCalled();
  });
});

// ─── POST /claims/:nrZgl/preview — staff inspection ──────────

describe('ClaimsService.previewForExisting — boardIdleDays (docs/31 §5.6)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  const STORED_PERIOD: PreviewClaimDto = {
    dateStart: '2026-11-02',
    dateEnd: '2026-11-13',
    hoursAdjusted: 0,
  };

  it('resolves the LIVE limits when the claim carries no breakdown snapshot', async () => {
    const claim = makeClaim({ breakdown: storedBreakdown([]) });
    const km = makeKm({
      live: { '2026-W45': { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 300 } },
    });
    const board = makeBoardRepo([idle('2026-11-02'), idle('2026-11-07'), idle('2026-11-11')]);
    const svc = makeService([claim], km.svc, board.repo);

    const out = await svc.previewForExisting(makeAuth('pracownik'), claim.nrZgl, STORED_PERIOD);

    // 02.11 weekday ✓, 07.11 live Saturday guarantee ✓, 11.11 EU ban ✗.
    expect(out.boardIdleDays).toEqual({
      count: 2,
      dates: ['2026-11-02', '2026-11-07'],
      weekdayCount: 1,
      suggestedHours: 24,
    });
    expect(km.resolveSpy).toHaveBeenCalledTimes(1);
    expect(km.resolveSpy).toHaveBeenCalledWith([
      { isoYear: 2026, isoWeek: 45 },
      { isoYear: 2026, isoWeek: 46 },
    ]);
  });

  it('the PREVIEWED period decides: snapshot weeks stay frozen, a week the verifier moved into is resolved live', async () => {
    // Stored 02.11–13.11 (W45 + W46 frozen); the verifier previews dateEnd 20.11.
    const km = makeKm({
      live: {
        '2026-W45': { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 0 }, // ignored — frozen
        '2026-W47': { kmPerDay: 540, ratePerKm: 0.5 },
      },
    });
    const board = makeBoardRepo([
      idle('2026-11-07'), // W45 Saturday — frozen snapshot says 300 km ⇒ counted
      idle('2026-11-16'), // W47 Monday — live 540 km/day ⇒ counted
      idle('2026-11-23'), // after the previewed dateEnd ⇒ ignored
    ]);
    const svc = makeService([makeClaim()], km.svc, board.repo);

    const out = await svc.previewForExisting(makeAuth('admin'), 'GWA/045/11/26', {
      ...STORED_PERIOD,
      dateEnd: '2026-11-20',
    });

    expect(out.boardIdleDays).toEqual({
      count: 2,
      dates: ['2026-11-07', '2026-11-16'],
      weekdayCount: 1,
      suggestedHours: 24,
    });
    expect(km.resolveSpy).toHaveBeenCalledWith([{ isoYear: 2026, isoWeek: 47 }]);
    expect(board.listSpy).toHaveBeenCalledWith(
      'v-1',
      new Date('2026-11-02T00:00:00.000Z'),
      new Date('2026-11-21T00:00:00.000Z'),
    );
  });

  it('weekdays of a live `kmPerDay = 0` week are not counted', async () => {
    const claim = makeClaim({ breakdown: storedBreakdown([]) });
    const km = makeKm({
      live: { '2026-W46': { kmPerDay: 0, ratePerKm: 0.5 } },
    });
    const board = makeBoardRepo([idle('2026-11-06'), idle('2026-11-09'), idle('2026-11-10')]);
    const svc = makeService([claim], km.svc, board.repo);

    const out = await svc.previewForExisting(makeAuth('pracownik'), claim.nrZgl, STORED_PERIOD);

    expect(out.boardIdleDays).toEqual({
      count: 1,
      dates: ['2026-11-06'],
      weekdayCount: 1,
      suggestedHours: 24,
    });
  });

  it('idle rows do not move the money — same figures with and without them', async () => {
    const claim = makeClaim();
    const plain = makeService([claim], makeKm().svc, makeBoardRepo([]).repo);
    const withIdle = makeService(
      [claim],
      makeKm().svc,
      makeBoardRepo([idle('2026-11-02'), idle('2026-11-03'), idle('2026-11-04')]).repo,
    );

    const a = await plain.previewForExisting(makeAuth('pracownik'), claim.nrZgl, STORED_PERIOD);
    const b = await withIdle.previewForExisting(makeAuth('pracownik'), claim.nrZgl, STORED_PERIOD);

    expect(a.boardIdleDays).toEqual(NONE);
    expect(b.boardIdleDays?.suggestedHours).toBe(72);
    const money = (r: typeof a) => ({
      mileage: r.mileage,
      kmGuaranteed: r.kmGuaranteed,
      kmDifference: r.kmDifference,
      paymentEur: r.paymentEur,
      ratePerKmEffective: r.ratePerKmEffective,
      breakdown: r.breakdown,
      boardSettlement: r.boardSettlement,
    });
    expect(money(b)).toEqual(money(a));
  });

  it('a missing or invalid previewed date ⇒ null, board never read for the hint', async () => {
    const board = makeBoardRepo([idle('2026-11-02')]);
    const svc = makeService([makeClaim()], makeKm().svc, board.repo);

    const noEnd = await svc.previewForExisting(makeAuth('pracownik'), 'GWA/045/11/26', {
      dateStart: '2026-11-02',
      hoursAdjusted: 0,
    });
    const invalid = await svc.previewForExisting(makeAuth('pracownik'), 'GWA/045/11/26', {
      dateStart: '2026-11-02',
      dateEnd: '2026-02-30',
      hoursAdjusted: 0,
    });

    expect(noEnd.boardIdleDays).toBeNull();
    expect(invalid.boardIdleDays).toBeNull();
    expect(board.listSpy).not.toHaveBeenCalled();
  });

  it('przewoźnik (reklamacja inspection of its own wniosek): no `boardIdleDays` key, no board read', async () => {
    const carrier = makeCarrier();
    const claim = makeClaim({ carrierId: carrier.id });
    const board = makeBoardRepo([idle('2026-11-02')]);
    const km = makeKm();
    const svc = makeService([claim], km.svc, board.repo, [carrier]);

    const out = await svc.previewForExisting(
      makeAuth('przewoznik', carrier.userId),
      claim.nrZgl,
      STORED_PERIOD,
    );

    expect('boardIdleDays' in out).toBe(false);
    expect('boardSumKm' in out).toBe(false);
    expect(board.listSpy).not.toHaveBeenCalled();
    expect(km.resolveSpy).not.toHaveBeenCalled();
  });
});
