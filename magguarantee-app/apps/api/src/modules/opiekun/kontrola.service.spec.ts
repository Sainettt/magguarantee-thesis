// `GET /opiekun/kontrola` service (docs/31 §4; docs/13 «Kontrola»): the scope
// (opiekun → own carriers, admin → all + `opiekun` filter), the 403s, the week
// resolution (Europe/Warsaw), the FIXED number of reads whatever the scope size
// (no N+1), and that the loaded data reaches the shared aggregator unchanged —
// delegation state, the board's week marks, the week's guarantee calendar, the
// watchdog countdown for A5. The definitions themselves (A1–A6, exclusions,
// rating, ordering) are tested in packages/shared/tests/kontrola.test.ts.

import { ForbiddenException } from '@nestjs/common';

import { KONTROLA_DEFAULTS, type KontrolaCarrierInput } from '@magguarantee/shared';

import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { GuaranteeWatchdogService } from '../guarantee-watchdog/guarantee-watchdog.service';
import type { KmCalcService } from '../km-calc/km-calc.service';
import type { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import type {
  VehicleDailyKmRepository,
  VehicleDailyKmRow,
} from '../vehicles/vehicle-daily-km.repository';
import type {
  VehicleDelegationStatus,
  VehicleDelegationStatusRepository,
} from '../vehicles/vehicle-delegation-status.repository';
import type { KontrolaRepository, KontrolaVehicleRow } from './kontrola.repository';
import { KONTROLA_ERROR, KontrolaService } from './kontrola.service';

// Wednesday 2026-11-04, 10:00 UTC (11:00 Warsaw) — ISO week 2026-W45 (02.11–08.11).
const NOW = new Date('2026-11-04T10:00:00.000Z');
const WEEK_START = new Date('2026-11-02T00:00:00.000Z');
const WEEK_END_EXCL = new Date('2026-11-09T00:00:00.000Z');

const OPIEKUN = makeAuthUser('opiekun', { sub: 'op-1' });
const ADMIN = makeAuthUser('admin', { sub: 'adm-1' });

function carrier(id: string, overrides: Partial<KontrolaCarrierInput> = {}): KontrolaCarrierInput {
  return {
    id,
    login: id,
    name: `Carrier ${id}`,
    active: true,
    deleted: false,
    opiekun: { id: 'op-1', name: 'Anna' },
    ...overrides,
  };
}

function vehicle(id: string, carrierId: string, overrides: Partial<KontrolaVehicleRow> = {}): KontrolaVehicleRow {
  return {
    id,
    carrierId,
    plateNumber: id.toUpperCase(),
    sideNumber: null,
    active: true,
    deleted: false,
    planner: { id: 'p-1', name: 'Nowak' },
    agreement: null,
    gpsDevice: null,
    attachments: [],
    ...overrides,
  };
}

function mark(vehicleId: string, date: string, km: number | null, overrides: Partial<VehicleDailyKmRow> = {}): VehicleDailyKmRow {
  return {
    id: `m-${vehicleId}-${date}`,
    vehicleId,
    date: new Date(`${date}T00:00:00.000Z`),
    km,
    state: km === null ? 'idle' : 'drove',
    source: 'manual',
    notedById: null,
    notedBy: null,
    notes: null,
    explanation: null,
    explainedBy: null,
    explainedAt: null,
    updatedAt: new Date('2026-11-04T08:00:00.000Z'),
    ...overrides,
  };
}

interface Fixture {
  carriers?: KontrolaCarrierInput[];
  vehicles?: KontrolaVehicleRow[];
  marks?: VehicleDailyKmRow[];
  active?: Record<string, Partial<VehicleDelegationStatus>>;
  inRoute?: string[];
  limits?: Record<string, { kmPerDay?: number; kmPerSaturday?: number }>;
  filledThrough?: Date | null;
  /** Live `wolny` devices of the GPS registry (docs/31 stage 10). */
  freeGpsDevices?: number;
}

function harness(f: Fixture = {}) {
  const repo = {
    listCarriers: jest.fn(async () => f.carriers ?? []),
    listVehicles: jest.fn(async () => f.vehicles ?? []),
    latestKmDateInWeek: jest.fn(async () => (f.filledThrough === undefined ? null : f.filledThrough)),
    countFreeGpsDevices: jest.fn(async () => f.freeGpsDevices ?? 0),
  };
  const delegationStatus = {
    getByVehicleIds: jest.fn(async (ids: string[]) => {
      const map = new Map<string, VehicleDelegationStatus>();
      for (const id of ids) {
        map.set(id, {
          hasActiveDelegation: f.active?.[id]?.hasActiveDelegation ?? false,
          activeDelegation: f.active?.[id]?.activeDelegation ?? null,
          lastReturnAt: f.active?.[id]?.lastReturnAt ?? null,
        });
      }
      return map;
    }),
    vehicleIdsInRoute: jest.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => f.inRoute?.includes(id)))),
  };
  const dailyKm = { listForWeek: jest.fn(async () => f.marks ?? []) };
  const kontrolaConfig = { getThresholds: jest.fn(async () => ({ ...KONTROLA_DEFAULTS })) };
  const kmCalc = {
    resolveWeekLimits: jest.fn(async () => ({
      limits: f.limits ?? {},
      fallback: { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 0 },
    })),
  };
  const watchdog = {
    computeLiveState: jest.fn(() => ({ state: 'counting' as const, deadlineAt: '2026-11-12', daysLeft: 6 })),
  };
  const service = new KontrolaService(
    repo as unknown as KontrolaRepository,
    delegationStatus as unknown as VehicleDelegationStatusRepository,
    dailyKm as unknown as VehicleDailyKmRepository,
    kontrolaConfig as unknown as KontrolaConfigService,
    kmCalc as unknown as KmCalcService,
    watchdog as unknown as GuaranteeWatchdogService,
  );
  const reads = [
    repo.listCarriers,
    repo.listVehicles,
    repo.latestKmDateInWeek,
    repo.countFreeGpsDevices,
    delegationStatus.getByVehicleIds,
    delegationStatus.vehicleIdsInRoute,
    dailyKm.listForWeek,
    kontrolaConfig.getThresholds,
    kmCalc.resolveWeekLimits,
  ];
  return { service, repo, delegationStatus, dailyKm, kmCalc, watchdog, reads };
}

async function expectForbidden(p: Promise<unknown>, code?: string): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ForbiddenException);
  if (code !== undefined) {
    expect((err as ForbiddenException).getResponse()).toMatchObject({ extensions: { code } });
  }
}

describe('KontrolaService — scope (docs/31 §4.1)', () => {
  it('opiekun → reads only his carriers (opiekunId = sub)', async () => {
    const h = harness();
    await h.service.getKontrola(OPIEKUN, {}, NOW);
    expect(h.repo.listCarriers).toHaveBeenCalledWith({ opiekunId: 'op-1' });
    expect(h.repo.listVehicles).toHaveBeenCalledWith({ opiekunId: 'op-1' });
  });

  it('admin → reads everything; opiekun column and options are present', async () => {
    const h = harness({
      carriers: [carrier('c1'), carrier('c2', { opiekun: { id: 'op-2', name: 'Bogdan' } })],
      vehicles: [vehicle('v1', 'c1')],
    });
    const out = await h.service.getKontrola(ADMIN, {}, NOW);
    expect(h.repo.listCarriers).toHaveBeenCalledWith({});
    expect(h.repo.listVehicles).toHaveBeenCalledWith({});
    expect(out.comparison.every((r) => r.opiekun !== undefined)).toBe(true);
    expect(out.filterOptions.opiekunowie).toEqual([
      { id: 'op-1', name: 'Anna' },
      { id: 'op-2', name: 'Bogdan' },
    ]);
  });

  it('opiekun view has no opiekun column and no opiekun options', async () => {
    const h = harness({ carriers: [carrier('c1')], vehicles: [vehicle('v1', 'c1')] });
    const out = await h.service.getKontrola(OPIEKUN, {}, NOW);
    expect(out.comparison[0]).not.toHaveProperty('opiekun');
    expect(out.filterOptions.opiekunowie).toBeNull();
  });

  it.each(['pracownik', 'planista', 'dyspozytor', 'weryfikator', 'eksport', 'przewoznik'] as const)(
    '%s → 403 before any read (role-keyed scope, docs/25 R4)',
    async (role) => {
      const h = harness();
      await expectForbidden(h.service.getKontrola(makeAuthUser(role), {}, NOW));
      for (const read of h.reads) expect(read).not.toHaveBeenCalled();
    },
  );

  it('an opiekun may not use the admin-only `opiekun` filter (403, nothing read)', async () => {
    const h = harness();
    await expectForbidden(
      h.service.getKontrola(OPIEKUN, { opiekun: 'op-1' }, NOW),
      KONTROLA_ERROR.opiekunFilterAdminOnly,
    );
    for (const read of h.reads) expect(read).not.toHaveBeenCalled();
  });

  it('an opiekun asking for a carrier that is not his → 403', async () => {
    const h = harness({ carriers: [carrier('c1')] });
    await expectForbidden(
      h.service.getKontrola(OPIEKUN, { carrier: 'c-foreign' }, NOW),
      KONTROLA_ERROR.carrierNotInScope,
    );
  });

  it('an opiekun asking for his own (even inactive) carrier is fine', async () => {
    const h = harness({ carriers: [carrier('c1'), carrier('c-off', { active: false })] });
    await expect(h.service.getKontrola(OPIEKUN, { carrier: 'c-off' }, NOW)).resolves.toMatchObject({
      totals: { vehicles: 0 },
    });
  });

  it('admin with an unknown carrier gets an empty view, not a 403', async () => {
    const h = harness({ carriers: [carrier('c1')], vehicles: [vehicle('v1', 'c1')] });
    const out = await h.service.getKontrola(ADMIN, { carrier: 'c-unknown' }, NOW);
    expect(out.totals.vehicles).toBe(0);
    expect(out.comparison).toEqual([]);
  });
});

describe('KontrolaService — reads (no N+1)', () => {
  it('every read runs exactly once, whatever the scope size', async () => {
    const small = harness({ carriers: [carrier('c1')], vehicles: [vehicle('v1', 'c1')] });
    await small.service.getKontrola(ADMIN, {}, NOW);

    const carriers = Array.from({ length: 8 }, (_, i) => carrier(`c${i}`));
    const vehicles = Array.from({ length: 60 }, (_, i) => vehicle(`v${i}`, `c${i % 8}`));
    const big = harness({ carriers, vehicles });
    await big.service.getKontrola(ADMIN, {}, NOW);

    for (const h of [small, big]) {
      for (const read of h.reads) expect(read).toHaveBeenCalledTimes(1);
    }
    expect(big.delegationStatus.getByVehicleIds).toHaveBeenCalledWith(vehicles.map((v) => v.id));
    expect(big.dailyKm.listForWeek).toHaveBeenCalledWith(
      vehicles.map((v) => v.id),
      WEEK_START,
      WEEK_END_EXCL,
    );
  });
});

describe('KontrolaService — week (Europe/Warsaw)', () => {
  it('defaults to the current ISO week; window and limits of that week', async () => {
    const h = harness({ filledThrough: new Date('2026-11-03T00:00:00.000Z') });
    const out = await h.service.getKontrola(ADMIN, {}, NOW);
    expect(out.week).toEqual({
      key: '2026-W45',
      start: '2026-11-02',
      end: '2026-11-08',
      isCurrent: true,
      kmFilledThrough: '2026-11-03',
    });
    expect(h.kmCalc.resolveWeekLimits).toHaveBeenCalledWith([{ isoYear: 2026, isoWeek: 45 }]);
    expect(h.repo.latestKmDateInWeek).toHaveBeenCalledWith(WEEK_START, WEEK_END_EXCL);
  });

  it('the current week flips at Warsaw midnight, not UTC midnight', async () => {
    const h = harness();
    // Sunday 23:30 UTC = Monday 00:30 in Warsaw → already W46.
    const out = await h.service.getKontrola(ADMIN, {}, new Date('2026-11-08T23:30:00.000Z'));
    expect(out.week.key).toBe('2026-W46');
  });

  it('an explicit past week: not current; no mark yet → kmFilledThrough null', async () => {
    const h = harness({ filledThrough: null });
    const out = await h.service.getKontrola(ADMIN, { week: '2026-W40' }, NOW);
    expect(out.week).toMatchObject({ key: '2026-W40', isCurrent: false, kmFilledThrough: null });
    expect(h.kmCalc.resolveWeekLimits).toHaveBeenCalledWith([{ isoYear: 2026, isoWeek: 40 }]);
  });
});

describe('KontrolaService — data reaches the aggregator', () => {
  it('A1 counts the `w_trasie` read; A4 uses the last zjazd', async () => {
    const h = harness({
      carriers: [carrier('c1')],
      vehicles: [vehicle('v-route', 'c1'), vehicle('v-idle', 'c1')],
      active: {
        'v-route': { hasActiveDelegation: true },
        'v-idle': { lastReturnAt: new Date('2026-10-20T15:00:00.000Z') },
      },
      inRoute: ['v-route'],
    });
    const out = await h.service.getKontrola(OPIEKUN, {}, NOW);
    expect(out.totals.obsadzenie).toEqual({ count: 1, total: 2, ratio: 0.5, alarm: true });
    expect(out.lists.postoj).toEqual([
      expect.objectContaining({ vehicleId: 'v-idle', daysSinceReturn: 15, anchorAt: '2026-10-20', anchorSource: 'zjechal' }),
    ]);
  });

  // 2026-11-12: the idle clock starts at the FIRST zjazd. A vehicle that never
  // returned (even one «na porozumieniu», added long ago) has no clock — it is
  // in neither A4 nor A5, and the watchdog is not asked about it.
  it('A4 / A5: a never-returned vehicle (bez wyjazdu) is no «postój», watchdog not asked', async () => {
    const scan = {
      category: 'agreement' as const,
      status: 'approved' as const,
      expiresAt: new Date('2027-12-31T00:00:00Z'),
      createdAt: new Date('2026-09-01T10:00:00Z'),
      deletedAt: null,
    };
    const h = harness({
      carriers: [carrier('c1')],
      vehicles: [
        vehicle('v-new', 'c1'),
        vehicle('v-new-por', 'c1', { agreement: true, attachments: [scan] }),
      ],
    });

    const out = await h.service.getKontrola(OPIEKUN, {}, NOW);

    expect(out.lists.postoj).toEqual([]);
    expect(out.lists.porPostoj).toEqual([]);
    expect(h.watchdog.computeLiveState).not.toHaveBeenCalled();
    // Still in the denominator of the fleet — just not idle.
    expect(out.totals.vehicles).toBe(2);
  });

  it('A6 classifies the board marks with the week limits and maps the explanation', async () => {
    const explainedAt = new Date('2026-11-04T09:00:00.000Z');
    const h = harness({
      carriers: [carrier('c1')],
      vehicles: [vehicle('v1', 'c1')],
      marks: [
        mark('v1', '2026-11-02', 120),
        mark('v1', '2026-11-03', 40, {
          explanation: 'Brak ładunku',
          explainedBy: { id: 'p-1', login: 'nowak', name: 'Nowak' },
          explainedAt,
        }),
        mark('v1', '2026-11-04', null),
      ],
    });
    const out = await h.service.getKontrola(OPIEKUN, {}, NOW);
    expect(out.lists.ponizej.map((r) => [r.date, r.km])).toEqual([
      ['2026-11-03', 40],
      ['2026-11-02', 120],
    ]);
    expect(out.lists.ponizej[0]!.explanation).toEqual({
      text: 'Brak ładunku',
      by: { id: 'p-1', login: 'nowak', name: 'Nowak' },
      at: explainedAt.toISOString(),
    });
    expect(out.totals.ponizej).toEqual({ days: 2, unexplained: 1 });
  });

  it('A6: a week with kmPerDay = 0 has no guarantee weekdays → no low days', async () => {
    const h = harness({
      carriers: [carrier('c1')],
      vehicles: [vehicle('v1', 'c1')],
      marks: [mark('v1', '2026-11-02', 10)],
      limits: { '2026-W45': { kmPerDay: 0 } },
    });
    const out = await h.service.getKontrola(OPIEKUN, {}, NOW);
    expect(out.totals.ponizej.days).toBe(0);
  });

  it('A5: the watchdog is asked only for idle vehicles na porozumieniu, with the last zjazd as the only anchor', async () => {
    const scan = {
      category: 'agreement' as const,
      status: 'approved' as const,
      expiresAt: new Date('2027-12-31T00:00:00Z'),
      createdAt: new Date('2026-09-01T10:00:00Z'),
      deletedAt: null,
    };
    const gpsScan = { ...scan, category: 'gps' as const };
    const longAgo = new Date('2026-09-01T15:00:00Z');
    const h = harness({
      carriers: [carrier('c1')],
      vehicles: [
        vehicle('v-por', 'c1', { agreement: true, attachments: [scan, gpsScan] }),
        vehicle('v-plain', 'c1'),
        vehicle('v-por-route', 'c1', { agreement: true, attachments: [scan] }),
      ],
      active: {
        'v-por': { lastReturnAt: longAgo },
        'v-plain': { lastReturnAt: longAgo },
        'v-por-route': {
          hasActiveDelegation: true,
          activeDelegation: { status: 'w_trasie', departureAt: new Date('2026-11-03T07:00:00Z') },
          lastReturnAt: longAgo,
        },
      },
      inRoute: ['v-por-route'],
    });
    const out = await h.service.getKontrola(OPIEKUN, {}, NOW);

    expect(h.watchdog.computeLiveState).toHaveBeenCalledTimes(1);
    expect(h.watchdog.computeLiveState).toHaveBeenCalledWith(
      { activeDelegation: null, lastReturnAt: longAgo },
      new Date('2026-11-04T00:00:00.000Z'),
    );
    expect(out.lists.porPostoj).toEqual([
      expect.objectContaining({
        vehicleId: 'v-por',
        watchdog: { state: 'counting', deadlineAt: '2026-11-12', daysLeft: 6 },
      }),
    ]);
    expect(out.lists.postoj.map((r) => r.vehicleId).sort()).toEqual(['v-plain', 'v-por']);
  });

  // docs/33 §4.3 / decision 15: the watchdog rule changes what silences the
  // counter, not the lifecycle — a vehicle with ANY declared wyjazd (even one
  // planned after the deadline) is «Z wyjazdem», so it is not in A4 / A5.
  it('A5: a declared wyjazd after the deadline keeps the vehicle «Z wyjazdem» — not in A4 / A5, watchdog not asked', async () => {
    const scan = {
      category: 'agreement' as const,
      status: 'approved' as const,
      expiresAt: new Date('2027-12-31T00:00:00Z'),
      createdAt: new Date('2026-09-01T10:00:00Z'),
      deletedAt: null,
    };
    const h = harness({
      carriers: [carrier('c1')],
      vehicles: [vehicle('v-late', 'c1', { agreement: true, attachments: [scan] })],
      active: {
        'v-late': {
          hasActiveDelegation: true,
          activeDelegation: { status: 'zgloszony', departureAt: new Date('2026-12-07T07:00:00Z') },
          lastReturnAt: new Date('2026-10-01T15:00:00Z'),
        },
      },
    });

    const out = await h.service.getKontrola(OPIEKUN, {}, NOW);

    expect(h.watchdog.computeLiveState).not.toHaveBeenCalled();
    expect(out.lists.postoj).toEqual([]);
    expect(out.lists.porPostoj).toEqual([]);
  });

  it('A5: the watchdog gets the active outing from the delegation-status read as is (status + planned departure)', async () => {
    // Defensive wiring check: today an A5 vehicle has no active outing (the
    // lifecycle idle clock needs none); the stub decouples the two fields to
    // prove the outing is forwarded, not re-derived from the boolean.
    const scan = {
      category: 'agreement' as const,
      status: 'approved' as const,
      expiresAt: new Date('2027-12-31T00:00:00Z'),
      createdAt: new Date('2026-09-01T10:00:00Z'),
      deletedAt: null,
    };
    const outing = { status: 'gotowy' as const, departureAt: new Date('2026-11-22T23:30:00Z') };
    const lastReturnAt = new Date('2026-09-01T15:00:00Z');
    const h = harness({
      carriers: [carrier('c1')],
      vehicles: [vehicle('v-por', 'c1', { agreement: true, attachments: [scan] })],
      active: { 'v-por': { hasActiveDelegation: false, activeDelegation: outing, lastReturnAt } },
    });

    await h.service.getKontrola(OPIEKUN, {}, NOW);

    expect(h.watchdog.computeLiveState).toHaveBeenCalledWith(
      { activeDelegation: outing, lastReturnAt },
      new Date('2026-11-04T00:00:00.000Z'),
    );
  });

  it('thresholds come from the config reader', async () => {
    const h = harness();
    const out = await h.service.getKontrola(ADMIN, {}, NOW);
    expect(out.thresholds).toEqual(KONTROLA_DEFAULTS);
  });

  it('freeGpsDevices = the registry count, the same for an opiekun and with view filters (docs/31 stage 10)', async () => {
    const h = harness({ carriers: [carrier('c-1')], freeGpsDevices: 4 });
    expect((await h.service.getKontrola(ADMIN, {}, NOW)).freeGpsDevices).toBe(4);
    expect((await h.service.getKontrola(OPIEKUN, { carrier: 'c-1' }, NOW)).freeGpsDevices).toBe(4);
    expect((await h.service.getKontrola(ADMIN, { planista: 'none' }, NOW)).freeGpsDevices).toBe(4);
  });

  it('A2 counts every vehicle with a MOUNTED device — umowa GPS or not (docs/37 decision 8); an umowa alone does not', async () => {
    const umowa = { category: 'gps' as const, status: 'approved' as const, expiresAt: null, createdAt: NOW, deletedAt: null };
    const h = harness({
      carriers: [carrier('c-1')],
      vehicles: [
        vehicle('v-gps', 'c-1', { gpsDevice: { status: 'uzywany' }, attachments: [umowa] }),
        vehicle('v-no-umowa', 'c-1', { gpsDevice: { status: 'uzywany' } }),
        vehicle('v-umowa-only', 'c-1', { attachments: [umowa] }),
      ],
    });
    const out = await h.service.getKontrola(ADMIN, {}, NOW);
    expect(out.totals.gps).toMatchObject({ count: 2, total: 3 });
  });
});

