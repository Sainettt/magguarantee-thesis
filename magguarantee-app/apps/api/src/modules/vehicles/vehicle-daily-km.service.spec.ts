import {
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { VehicleDayState, VehicleStatusSource } from '@magguarantee/database';
import {
  FALLBACK_WEEK_LIMIT,
  businessTodayIso,
  startOfBusinessTodayUtc,
  type IsoWeekRef,
  type SetVehicleDailyKmDto,
  type WeekLimit,
} from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit/audit-context';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarriersRepository } from '../carriers/carriers.repository';
import type { KmCalcService } from '../km-calc/km-calc.service';
import type { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import {
  VehicleDailyKmRepository,
  type DailyKmExplanationWrite,
  type VehicleDailyKmRow,
} from './vehicle-daily-km.repository';
import {
  resolveWeekWindow,
  VehicleDailyKmService,
} from './vehicle-daily-km.service';
import type { VehicleDelegationStatusRepository } from './vehicle-delegation-status.repository';
import {
  VehiclesRepository,
  type VehicleBoardRow,
  type VehicleBoardScope,
  type VehiclePlannerLink,
} from './vehicles.repository';
import { makeAuthUser, withoutPermission } from '../../common/testing/make-auth-user';

const VEHICLE_ID = 'veh-1';
const WER_SUB = 'wer-1';

function auth(
  role: AuthUser['role'],
  sub: string,
  teamIds: readonly string[] = ['team-1'],
  lider = false,
): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: 'actor',
    email: 'actor@example.com',
    name: 'Actor',
    mustChangePassword: false,
    teamIds,
    lider,
  });
}

/** Runs `fn` inside an ambient audit context (what the interceptor opens). */
async function audited<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; store: AuditContextStore }> {
  const store: AuditContextStore = { actor: 'system', ipAddress: null };
  const result = await AuditContext.run(store, fn);
  return { result, store };
}

function kmRow(overrides: Partial<VehicleDailyKmRow> = {}): VehicleDailyKmRow {
  return {
    id: 'dk-1',
    vehicleId: VEHICLE_ID,
    date: new Date('2026-06-08T00:00:00.000Z'),
    km: 540,
    state: VehicleDayState.drove,
    source: VehicleStatusSource.manual,
    notedById: WER_SUB,
    notedBy: { id: WER_SUB, name: 'Weryfikator' },
    notes: null,
    explanation: null,
    explainedBy: null,
    explainedAt: null,
    updatedAt: new Date('2026-06-08T09:00:00.000Z'),
    ...overrides,
  };
}

function boardVehicle(overrides: Partial<VehicleBoardRow> = {}): VehicleBoardRow {
  return {
    id: VEHICLE_ID,
    plateNumber: 'PL123',
    sideNumber: 'B-12',
    carrier: { id: 'car-1', name: 'Carrier C' },
    opiekun: { id: 'op-1', name: 'Opiekun O' },
    plannerName: 'Planner P',
    plannerId: 'pl-1',
    createdAt: new Date('2026-01-15T10:00:00.000Z'),
    ...overrides,
  };
}

const EXPLAINED = {
  explanation: 'Czekał na załadunek.',
  explainedBy: { id: 'pl-1', login: 'nowak', name: 'Jan Nowak' },
  explainedAt: new Date('2026-06-09T09:12:00.000Z'),
};

function makeService(opts: {
  vehicle?: { lastDroveAt: Date | null } | null;
  boardVehicles?: VehicleBoardRow[];
  weekRows?: VehicleDailyKmRow[];
  history?: VehicleDailyKmRow[];
  droveIds?: Set<string>;
  /** przewoznik → resolved own carrier id (null = no profile). */
  myCarrierId?: string | null;
  /** opiekun → supervised carrier id set. */
  opiekunCarrierIds?: string[];
  /** `weekly_limits` of the weeks in view (`YYYY-Www → WeekLimit`). */
  limits?: Record<string, WeekLimit>;
  /** `app_config.km_low_threshold`. */
  threshold?: number;
  /** Vehicles with a non-terminal outing. */
  activeIds?: Set<string>;
  /** `findPlannerLink` answer (null = unknown vehicle). */
  plannerLink?: VehiclePlannerLink | null;
  /** The (vehicle, day) row `findByVehicleDate` returns. */
  existing?: VehicleDailyKmRow | null;
} = {}) {
  const vehicle =
    opts.vehicle === undefined ? { lastDroveAt: null } : opts.vehicle;

  const findByIdSpy = jest.fn(async (_id: string) =>
    vehicle ? (vehicle as unknown) : null,
  );
  const updateSpy = jest.fn(
    async (_id: string, _data: Record<string, unknown>) => ({}),
  );
  const listActiveForBoardSpy = jest.fn(
    async (_scope?: VehicleBoardScope) => opts.boardVehicles ?? [],
  );
  const findPlannerLinkSpy = jest.fn(
    async (_id: string): Promise<VehiclePlannerLink | null> =>
      opts.plannerLink === undefined
        ? { plannerId: 'pl-1' }
        : opts.plannerLink,
  );
  const vehicles = {
    findById: findByIdSpy,
    update: updateSpy,
    listActiveForBoard: listActiveForBoardSpy,
    findPlannerLink: findPlannerLinkSpy,
  } as unknown as VehiclesRepository;

  const findIdByUserIdSpy = jest.fn(
    async (_userId: string): Promise<string | null> =>
      opts.myCarrierId === undefined ? null : opts.myCarrierId,
  );
  const listIdsForOpiekunSpy = jest.fn(
    async (_opiekunId: string): Promise<string[]> =>
      opts.opiekunCarrierIds ?? [],
  );
  const carriers = {
    findIdByUserId: findIdByUserIdSpy,
    listIdsForOpiekun: listIdsForOpiekunSpy,
  } as unknown as CarriersRepository;

  const upsertSpy = jest.fn(
    async (data: {
      vehicleId: string;
      date: Date;
      km: number | null;
      state: VehicleDayState;
      source: VehicleStatusSource;
      notedById: string | null;
      notes: string | null;
    }): Promise<VehicleDailyKmRow> =>
      kmRow({
        vehicleId: data.vehicleId,
        date: data.date,
        km: data.km,
        state: data.state,
        source: data.source,
        notedById: data.notedById,
        notes: data.notes,
        notedBy: data.notedById ? { id: data.notedById, name: 'W' } : null,
      }),
  );
  const listByVehicleSpy = jest.fn(
    async (
      _id: string,
      _from: Date | null,
      _to: Date | null,
    ): Promise<VehicleDailyKmRow[]> => opts.history ?? [],
  );
  const listForWeekSpy = jest.fn(
    async (
      _ids: string[],
      _start: Date,
      _end: Date,
    ): Promise<VehicleDailyKmRow[]> => opts.weekRows ?? [],
  );
  const vehicleIdsWithDroveInWeekSpy = jest.fn(
    async (
      _ids: string[],
      _start: Date,
      _end: Date,
    ): Promise<Set<string>> => opts.droveIds ?? new Set(),
  );
  const sumDroveKmSpy = jest.fn(async () => 0);
  const findByVehicleDateSpy = jest.fn(
    async (_id: string, _date: Date): Promise<VehicleDailyKmRow | null> =>
      opts.existing === undefined ? null : opts.existing,
  );
  const deleteByVehicleDateSpy = jest.fn(async () => 1);
  const setExplanationSpy = jest.fn(
    async (
      _id: string,
      _date: Date,
      value: DailyKmExplanationWrite | null,
    ): Promise<VehicleDailyKmRow | null> =>
      opts.existing
        ? {
            ...opts.existing,
            explanation: value?.text ?? null,
            explainedBy: value
              ? { id: value.byId, login: 'actor', name: 'Actor' }
              : null,
            explainedAt: value?.at ?? null,
          }
        : null,
  );
  const dailyKm = {
    upsert: upsertSpy,
    listByVehicle: listByVehicleSpy,
    listForWeek: listForWeekSpy,
    vehicleIdsWithDroveInWeek: vehicleIdsWithDroveInWeekSpy,
    sumDroveKm: sumDroveKmSpy,
    findByVehicleDate: findByVehicleDateSpy,
    deleteByVehicleDate: deleteByVehicleDateSpy,
    setExplanation: setExplanationSpy,
  } as unknown as VehicleDailyKmRepository;

  const activeSpy = jest.fn(
    async (_ids: readonly string[]): Promise<Set<string>> =>
      opts.activeIds ?? new Set(),
  );
  const delegationStatus = {
    vehicleIdsWithActiveDelegation: activeSpy,
  } as unknown as VehicleDelegationStatusRepository;

  const resolveWeekLimitsSpy = jest.fn(async (_weeks: readonly IsoWeekRef[]) => ({
    limits: opts.limits ?? {},
    fallback: { ...FALLBACK_WEEK_LIMIT },
  }));
  const kmCalc = { resolveWeekLimits: resolveWeekLimitsSpy } as unknown as KmCalcService;

  const getThresholdsSpy = jest.fn(async () => ({
    obsadzenieMinPct: 70,
    gpsMinPct: 100,
    postojDays: 7,
    kmLowThreshold: opts.threshold ?? 500,
  }));
  const kontrolaConfig = { getThresholds: getThresholdsSpy } as unknown as KontrolaConfigService;

  return {
    service: new VehicleDailyKmService(
      vehicles,
      dailyKm,
      carriers,
      delegationStatus,
      kmCalc,
      kontrolaConfig,
    ),
    findByIdSpy,
    updateSpy,
    listActiveForBoardSpy,
    findPlannerLinkSpy,
    upsertSpy,
    listByVehicleSpy,
    listForWeekSpy,
    vehicleIdsWithDroveInWeekSpy,
    findIdByUserIdSpy,
    listIdsForOpiekunSpy,
    findByVehicleDateSpy,
    deleteByVehicleDateSpy,
    setExplanationSpy,
    activeSpy,
    resolveWeekLimitsSpy,
    getThresholdsSpy,
  };
}

describe('VehicleDailyKmService.setDailyKm', () => {
  it('drove: upserts source=manual, notedById=caller, km echoed, state=drove', async () => {
    const { service, upsertSpy } = makeService();
    const dto: SetVehicleDailyKmDto = {
      date: '2026-06-08',
      state: 'drove',
      km: 540,
      notes: undefined,
    };
    const out = await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, dto);
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    const [data] = upsertSpy.mock.calls[0]!;
    expect(data.vehicleId).toBe(VEHICLE_ID);
    expect(data.state).toBe(VehicleDayState.drove);
    expect(data.km).toBe(540);
    expect(data.source).toBe(VehicleStatusSource.manual);
    expect(data.notedById).toBe(WER_SUB);
    expect((data.date as Date).toISOString()).toBe('2026-06-08T00:00:00.000Z');
    expect(out.state).toBe('drove');
    expect(out.km).toBe(540);
    expect(out.date).toBe('2026-06-08');
  });

  it('idle: stores km=null', async () => {
    const { service, upsertSpy } = makeService();
    const out = await service.setDailyKm(auth('admin', 'adm'), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'idle',
      notes: 'serwis',
    });
    expect(upsertSpy.mock.calls[0]![0].state).toBe(VehicleDayState.idle);
    expect(upsertSpy.mock.calls[0]![0].km).toBeNull();
    expect(upsertSpy.mock.calls[0]![0].notes).toBe('serwis');
    expect(out.km).toBeNull();
  });

  it('drove without km (or a negative km past the pipe) → 422 (state↔km invariant)', async () => {
    const { service, upsertSpy } = makeService();
    await expect(
      service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
        date: '2026-06-08',
        state: 'drove',
        notes: undefined,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(
      service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
        date: '2026-06-08',
        state: 'drove',
        km: -1,
        notes: undefined,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('drove 0 is stored (docs/31 §5.1 — w trasie without a load) and is a low-km day', async () => {
    const { service, upsertSpy } = makeService();
    const out = await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08', // Monday, unconfigured week ⇒ a guarantee day
      state: 'drove',
      km: 0,
      notes: undefined,
    });
    expect(upsertSpy.mock.calls[0]![0].km).toBe(0);
    expect(upsertSpy.mock.calls[0]![0].state).toBe(VehicleDayState.drove);
    expect(out).toMatchObject({ state: 'drove', km: 0, guaranteeDay: true, lowKm: true, explanation: null });
  });

  it('drove 0 does NOT move lastDroveAt — not «ostatnio jeździło» (docs/31 §3)', async () => {
    const { service, updateSpy } = makeService({ vehicle: { lastDroveAt: null } });
    await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 0,
      notes: undefined,
    });
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('the upsert payload never carries the explanation columns', async () => {
    const { service, upsertSpy } = makeService();
    await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 120,
      notes: 'x',
    });
    expect(Object.keys(upsertSpy.mock.calls[0]![0]).sort()).toEqual(
      ['date', 'km', 'notedById', 'notes', 'source', 'state', 'vehicleId'].sort(),
    );
  });

  it('the saved row keeps (and returns) an existing explanation', async () => {
    const { service, upsertSpy } = makeService({ threshold: 500 });
    upsertSpy.mockImplementationOnce(async (data) =>
      kmRow({ ...EXPLAINED, date: data.date, km: data.km, state: data.state }),
    );
    const out = await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 610,
      notes: undefined,
    });
    expect(out.lowKm).toBe(false); // 610 ≥ 500 now — no longer low…
    expect(out.explanation).toEqual({
      text: 'Czekał na załadunek.',
      by: { id: 'pl-1', login: 'nowak', name: 'Jan Nowak' },
      at: '2026-06-09T09:12:00.000Z',
    }); // …but the explanation stays on the row.
  });

  it('idle with km → 422 (state↔km invariant)', async () => {
    const { service, upsertSpy } = makeService();
    await expect(
      service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
        date: '2026-06-08',
        state: 'idle',
        km: 5,
        notes: undefined,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('drove bumps lastDroveAt when date is newer than current', async () => {
    const { service, updateSpy } = makeService({
      vehicle: { lastDroveAt: new Date('2026-06-01T00:00:00.000Z') },
    });
    await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 100,
      notes: undefined,
    });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect((updateSpy.mock.calls[0]![1].lastDroveAt as Date).toISOString()).toBe(
      '2026-06-08T00:00:00.000Z',
    );
  });

  it('drove does NOT move lastDroveAt backwards (max semantics)', async () => {
    const { service, updateSpy } = makeService({
      vehicle: { lastDroveAt: new Date('2026-06-20T00:00:00.000Z') },
    });
    await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 100,
      notes: undefined,
    });
    // back-fill of an older day must not regress lastDroveAt
    expect(updateSpy).not.toHaveBeenCalled();
  });

  // docs/34 decisions 3, 10 (2026-11-09): fractional km, one decimal, ≤ 999 999.9.
  it('drove with a fractional km is stored as is (632.7) and echoed', async () => {
    const { service, upsertSpy } = makeService();
    const out = await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 632.7,
      notes: undefined,
    });
    expect(upsertSpy.mock.calls[0]![0].km).toBe(632.7);
    expect(out.km).toBe(632.7);
  });

  it('float noise inside the tolerance is stored on the 0.1 grid (0.1 + 0.2 → 0.3)', async () => {
    const { service, upsertSpy } = makeService();
    await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 0.1 + 0.2,
      notes: undefined,
    });
    expect(upsertSpy.mock.calls[0]![0].km).toBe(0.3);
  });

  it.each([632.75, 0.05, 1_000_000, 999_999.95, Number.NaN])(
    'drove with km %d past the pipe (second decimal / above DECIMAL(7,1)) → 422, nothing written',
    async (km) => {
      const { service, upsertSpy } = makeService();
      await expect(
        service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
          date: '2026-06-08',
          state: 'drove',
          km,
          notes: undefined,
        }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(upsertSpy).not.toHaveBeenCalled();
    },
  );

  it('drove 0.1 is «ostatnio jeździło» — km > 0 bumps lastDroveAt', async () => {
    const { service, updateSpy } = makeService({ vehicle: { lastDroveAt: null } });
    await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 0.1,
      notes: undefined,
    });
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('the audit after-image (the returned DTO) carries km as a number, never a Decimal string', async () => {
    const { service } = makeService();
    const out = await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 518.4,
      notes: undefined,
    });
    expect(JSON.parse(JSON.stringify(out))).toMatchObject({ km: 518.4 });
  });

  it('drove sets lastDroveAt when it was null', async () => {
    const { service, updateSpy } = makeService({ vehicle: { lastDroveAt: null } });
    await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'drove',
      km: 100,
      notes: undefined,
    });
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('idle never touches lastDroveAt', async () => {
    const { service, updateSpy } = makeService({
      vehicle: { lastDroveAt: new Date('2026-06-01T00:00:00.000Z') },
    });
    await service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      date: '2026-06-08',
      state: 'idle',
      notes: undefined,
    });
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('404 when the vehicle does not exist (no upsert)', async () => {
    const { service, upsertSpy } = makeService({ vehicle: null });
    await expect(
      service.setDailyKm(auth('weryfikator', WER_SUB), 'missing', {
        date: '2026-06-08',
        state: 'drove',
        km: 1,
        notes: undefined,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(upsertSpy).not.toHaveBeenCalled();
  });
});

describe('VehicleDailyKmService — past-only date guard (server-authoritative)', () => {
  // Dates are computed RELATIVE to the shared Europe/Warsaw "today" helper, so
  // these stay green at any wall-clock run time (and across the Warsaw night
  // when a UTC-midnight "today" would lag). `startOfBusinessTodayUtc()` returns
  // UTC midnight of the Warsaw calendar date; we shift it by whole days and
  // re-encode as YYYY-MM-DD.
  const isoOffsetDays = (days: number): string => {
    const base = startOfBusinessTodayUtc();
    const d = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  };
  const TODAY = businessTodayIso();
  const YESTERDAY = isoOffsetDays(-1);
  const TOMORROW = isoOffsetDays(1);

  it('setDailyKm: today → 422 (locked), no upsert', async () => {
    const { service, upsertSpy } = makeService();
    await expect(
      service.setDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, {
        date: TODAY,
        state: 'drove',
        km: 100,
        notes: undefined,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('setDailyKm: future → 422 (locked), no upsert', async () => {
    const { service, upsertSpy } = makeService();
    await expect(
      service.setDailyKm(auth('admin', 'adm'), VEHICLE_ID, {
        date: TOMORROW,
        state: 'drove',
        km: 100,
        notes: undefined,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('setDailyKm: strictly-past day → succeeds (upsert called)', async () => {
    const { service, upsertSpy } = makeService();
    const out = await service.setDailyKm(
      auth('weryfikator', WER_SUB),
      VEHICLE_ID,
      { date: YESTERDAY, state: 'drove', km: 100, notes: undefined },
    );
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(upsertSpy.mock.calls[0]![0].date.toISOString().slice(0, 10)).toBe(
      YESTERDAY,
    );
    expect(out.state).toBe('drove');
  });

  it('clearDailyKm: today → 422 (locked), no delete', async () => {
    const { service } = makeService();
    const dailyKm = (
      service as unknown as { dailyKm: Record<string, jest.Mock> }
    ).dailyKm;
    const findSpy = jest.fn(async () => null);
    const delSpy = jest.fn(async () => ({ count: 0 }));
    dailyKm.findByVehicleDate = findSpy;
    dailyKm.deleteByVehicleDate = delSpy;
    await expect(
      service.clearDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, TODAY),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(delSpy).not.toHaveBeenCalled();
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('clearDailyKm: future → 422 (locked), no delete', async () => {
    const { service } = makeService();
    const dailyKm = (
      service as unknown as { dailyKm: Record<string, jest.Mock> }
    ).dailyKm;
    const delSpy = jest.fn(async () => ({ count: 0 }));
    dailyKm.findByVehicleDate = jest.fn(async () => null);
    dailyKm.deleteByVehicleDate = delSpy;
    await expect(
      service.clearDailyKm(auth('admin', 'adm'), VEHICLE_ID, TOMORROW),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(delSpy).not.toHaveBeenCalled();
  });

  it('clearDailyKm: strictly-past day → succeeds (delete called)', async () => {
    const { service } = makeService();
    const dailyKm = (
      service as unknown as { dailyKm: Record<string, jest.Mock> }
    ).dailyKm;
    const delSpy = jest.fn(async () => ({ count: 1 }));
    dailyKm.findByVehicleDate = jest.fn(async () => null);
    dailyKm.deleteByVehicleDate = delSpy;
    await service.clearDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, YESTERDAY);
    expect(delSpy).toHaveBeenCalledTimes(1);
  });
});

describe('VehicleDailyKmService.clearDailyKm — audit before (docs/31 §5.3)', () => {
  it('the before snapshot carries the explanation that goes with the row', async () => {
    const { service, deleteByVehicleDateSpy } = makeService({
      existing: kmRow({ ...EXPLAINED, km: 312 }),
    });
    const { store } = await audited(() =>
      service.clearDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, '2026-06-08'),
    );
    expect(deleteByVehicleDateSpy).toHaveBeenCalledTimes(1);
    expect(store.before).toMatchObject({
      id: 'dk-1',
      date: '2026-06-08',
      state: 'drove',
      km: 312,
      lowKm: true,
      explanation: {
        text: 'Czekał na załadunek.',
        by: { id: 'pl-1', login: 'nowak', name: 'Jan Nowak' },
        at: '2026-06-09T09:12:00.000Z',
      },
    });
  });

  it('no row ⇒ no before (still deletes idempotently)', async () => {
    const { service, deleteByVehicleDateSpy } = makeService({ existing: null });
    const { store } = await audited(() =>
      service.clearDailyKm(auth('weryfikator', WER_SUB), VEHICLE_ID, '2026-06-08'),
    );
    expect(store.before).toBeUndefined();
    expect(deleteByVehicleDateSpy).toHaveBeenCalledTimes(1);
  });
});

describe('VehicleDailyKmService.setExplanation (docs/31 §5.3)', () => {
  const DAY = '2026-06-08';
  const OWN = { plannerId: 'pl-1' };

  it('the vehicle’s planista writes it: text, explainedById = caller, explainedAt = now', async () => {
    const { service, setExplanationSpy } = makeService({
      plannerLink: OWN,
      existing: kmRow({ km: 312 }),
    });
    const before = Date.now();
    const { result, store } = await audited(() =>
      service.setExplanation(auth('planista', 'pl-1'), VEHICLE_ID, DAY, {
        text: 'Czekał na załadunek.',
      }),
    );
    const [, date, value] = setExplanationSpy.mock.calls[0]!;
    expect((date as Date).toISOString()).toBe('2026-06-08T00:00:00.000Z');
    expect(value).toMatchObject({ text: 'Czekał na załadunek.', byId: 'pl-1' });
    expect(value!.at.getTime()).toBeGreaterThanOrEqual(before);
    expect(result).toMatchObject({
      id: 'dk-1',
      km: 312,
      lowKm: true,
      guaranteeDay: true,
      explanation: { text: 'Czekał na załadunek.', by: { id: 'pl-1' } },
    });
    // before = the row as it was (no explanation yet).
    expect(store.before).toMatchObject({ id: 'dk-1', explanation: null });
  });

  it('admin may write it on any vehicle, even without a planista', async () => {
    const { service, setExplanationSpy } = makeService({
      plannerLink: { plannerId: null },
      existing: kmRow(),
    });
    await service.setExplanation(auth('admin', 'adm'), VEHICLE_ID, DAY, { text: 'x' });
    expect(setExplanationSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another planista', auth('planista', 'pl-other')],
    // 2026-11-17: the lider of the vehicle's planista no longer may
    ['the lider of the vehicle’s planista', auth('planista', 'lider-1', [], true)],
    ['a weryfikator (no scope branch)', auth('weryfikator', WER_SUB)],
  ])('%s → 403 DAILY_KM_EXPLAIN_FORBIDDEN, nothing read or written', async (_name, user) => {
    const { service, setExplanationSpy, findByVehicleDateSpy } = makeService({
      plannerLink: OWN,
      existing: kmRow(),
    });
    const err = await service
      .setExplanation(user, VEHICLE_ID, DAY, { text: 'x' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      extensions: { code: 'DAILY_KM_EXPLAIN_FORBIDDEN' },
    });
    // 403 before revealing whether the day exists.
    expect(findByVehicleDateSpy).not.toHaveBeenCalled();
    expect(setExplanationSpy).not.toHaveBeenCalled();
  });

  it('unknown vehicle → 404', async () => {
    const { service } = makeService({ plannerLink: null });
    await expect(
      service.setExplanation(auth('admin', 'adm'), 'missing', DAY, { text: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a day without a row → 422 DAILY_KM_NOT_RECORDED', async () => {
    const { service, setExplanationSpy } = makeService({ plannerLink: OWN, existing: null });
    const err = await service
      .setExplanation(auth('planista', 'pl-1'), VEHICLE_ID, DAY, { text: 'x' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      extensions: { code: 'DAILY_KM_NOT_RECORDED' },
    });
    expect(setExplanationSpy).not.toHaveBeenCalled();
  });

  it('any state is explainable (an idle day too)', async () => {
    const { service, setExplanationSpy } = makeService({
      plannerLink: OWN,
      existing: kmRow({ state: VehicleDayState.idle, km: null }),
    });
    const out = await service.setExplanation(auth('planista', 'pl-1'), VEHICLE_ID, DAY, {
      text: 'Serwis.',
    });
    expect(setExplanationSpy).toHaveBeenCalledTimes(1);
    expect(out.lowKm).toBe(false);
    expect(out.explanation?.text).toBe('Serwis.');
  });

  it('an empty text clears all three columns (value null); before keeps the old text', async () => {
    const { service, setExplanationSpy } = makeService({
      plannerLink: OWN,
      existing: kmRow({ ...EXPLAINED }),
    });
    const { result, store } = await audited(() =>
      service.setExplanation(auth('planista', 'pl-1'), VEHICLE_ID, DAY, { text: '' }),
    );
    expect(setExplanationSpy.mock.calls[0]![2]).toBeNull();
    expect(result.explanation).toBeNull();
    expect(store.before).toMatchObject({ explanation: { text: 'Czekał na załadunek.' } });
  });
});

describe('VehicleDailyKmService.getHistory', () => {
  it('returns mapped history and passes the [from, to+1d) window', async () => {
    const rows = [kmRow({ id: 'dk-2' }), kmRow({ id: 'dk-1' })];
    const { service, listByVehicleSpy } = makeService({ history: rows });
    const out = await service.getHistory(auth('weryfikator', WER_SUB), VEHICLE_ID, {
      from: '2026-06-01',
      to: '2026-06-08',
    });
    expect(out.map((r) => r.id)).toEqual(['dk-2', 'dk-1']);
    const [, from, toExclusive] = listByVehicleSpy.mock.calls[0]!;
    expect((from as Date).toISOString()).toBe('2026-06-01T00:00:00.000Z');
    // inclusive `to` → half-open upper bound is to+1 day
    expect((toExclusive as Date).toISOString()).toBe('2026-06-09T00:00:00.000Z');
  });

  it('open window when from/to omitted', async () => {
    const { service, listByVehicleSpy } = makeService();
    await service.getHistory(auth('weryfikator', WER_SUB), VEHICLE_ID, {});
    const [, from, toExclusive] = listByVehicleSpy.mock.calls[0]!;
    expect(from).toBeNull();
    expect(toExclusive).toBeNull();
  });

  it('404 when the vehicle does not exist', async () => {
    const { service } = makeService({ vehicle: null });
    await expect(
      service.getHistory(auth('weryfikator', WER_SUB), 'missing', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  // Rows across two weeks: Sun 07.06 (never a guarantee day), Mon 08.06 in a
  // week with weekdays off, Mon 15.06 in an unconfigured week.
  const historyRows = [
    kmRow({ id: 'd-15', date: new Date('2026-06-15T00:00:00.000Z'), km: 120, ...EXPLAINED }),
    kmRow({ id: 'd-08', date: new Date('2026-06-08T00:00:00.000Z'), km: 100 }),
    kmRow({ id: 'd-07', date: new Date('2026-06-07T00:00:00.000Z'), km: 90 }),
  ];

  it('internal reader: guaranteeDay / lowKm per the live week limits, explanation shown', async () => {
    const { service, resolveWeekLimitsSpy } = makeService({
      history: historyRows,
      limits: { '2026-W24': { kmPerDay: 0, ratePerKm: 0.5 } },
    });
    const out = await service.getHistory(auth('planista', 'pl-1'), VEHICLE_ID, {});
    expect(out.map((r) => [r.id, r.guaranteeDay, r.lowKm])).toEqual([
      ['d-15', true, true],
      ['d-08', false, false], // W24 weekdays switched off
      ['d-07', false, false], // Sunday
    ]);
    expect(out[0]!.explanation?.text).toBe('Czekał na załadunek.');
    // One limits read for the distinct weeks of the rows (W23, W24, W25).
    expect(resolveWeekLimitsSpy).toHaveBeenCalledTimes(1);
    expect(resolveWeekLimitsSpy.mock.calls[0]![0]).toHaveLength(3);
  });

  it('carrier (own vehicle): lowKm always false, explanation always null, no threshold read', async () => {
    const { service, getThresholdsSpy } = makeService({ history: historyRows });
    const out = await service.getHistory(auth('przewoznik', 'pwz'), VEHICLE_ID, {});
    expect(out.every((r) => r.lowKm === false && r.explanation === null)).toBe(true);
    expect(out[0]!.guaranteeDay).toBe(true); // guaranteeDay may be sent
    expect(getThresholdsSpy).not.toHaveBeenCalled();
  });

  it('carrier: notedBy always null, source / updatedAt kept (docs/34 decision 23); staff see the author', async () => {
    const rows = [
      kmRow({
        id: 'd-imp',
        km: 632.7,
        source: VehicleStatusSource.gps_import,
        notedById: 'imp-1',
        notedBy: { id: 'imp-1', name: 'Importer' },
      }),
    ];
    const asCarrier = await makeService({ history: rows }).service.getHistory(
      auth('przewoznik', 'pwz'),
      VEHICLE_ID,
      {},
    );
    expect(asCarrier[0]).toMatchObject({
      km: 632.7,
      source: 'gps_import',
      notedBy: null,
      updatedAt: '2026-06-08T09:00:00.000Z',
    });
    const asStaff = await makeService({ history: rows }).service.getHistory(
      auth('weryfikator', WER_SUB),
      VEHICLE_ID,
      {},
    );
    expect(asStaff[0]).toMatchObject({ source: 'gps_import', notedBy: { id: 'imp-1', name: 'Importer' } });
  });

  it('no rows ⇒ no limits read', async () => {
    const { service, resolveWeekLimitsSpy } = makeService({ history: [] });
    await expect(service.getHistory(auth('admin', 'adm'), VEHICLE_ID, {})).resolves.toEqual([]);
    expect(resolveWeekLimitsSpy).not.toHaveBeenCalled();
  });
});

describe('VehicleDailyKmService.getBoard', () => {
  it('builds 7 cells, kmSum over drove, and derived motion status', async () => {
    const weekRows = [
      kmRow({
        id: 'd-mon',
        date: new Date('2026-06-08T00:00:00.000Z'),
        state: VehicleDayState.drove,
        km: 300,
      }),
      kmRow({
        id: 'd-tue',
        date: new Date('2026-06-09T00:00:00.000Z'),
        state: VehicleDayState.idle,
        km: null,
      }),
      kmRow({
        id: 'd-wed',
        date: new Date('2026-06-10T00:00:00.000Z'),
        state: VehicleDayState.drove,
        km: 200,
      }),
    ];
    const { service } = makeService({
      boardVehicles: [boardVehicle()],
      weekRows,
    });
    const out = await service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    expect(out.weekStart).toBe('2026-06-08');
    expect(out.weekEnd).toBe('2026-06-14');
    expect(out.items).toHaveLength(1);
    const item = out.items[0]!;
    expect(item.cells).toHaveLength(7);
    expect(item.cells[0]).toEqual({
      date: '2026-06-08',
      state: 'drove',
      km: 300,
      notes: null,
      // docs/34 decision 23 — the row's provenance for «Źródło: …».
      source: 'manual',
      notedBy: { id: WER_SUB, name: 'Weryfikator' },
      updatedAt: '2026-06-08T09:00:00.000Z',
      guaranteeDay: true,
      lowKm: true,
      explanation: null,
    });
    expect(item.cells[1]!.state).toBe('idle');
    expect(item.cells[1]!.km).toBeNull();
    expect(item.cells[3]!.state).toBeNull(); // Thu — not checked
    expect(item.cells[3]).toMatchObject({ source: null, notedBy: null, updatedAt: null });
    expect(item.kmSum).toBe(500);
    // latest-by-date row is Wed (drove) → w_ruchu
    expect(item.motionStatus).toBe('w_ruchu');
    expect(item.carrier).toEqual({ id: 'car-1', name: 'Carrier C' });
    expect(item.opiekun).toEqual({ id: 'op-1', name: 'Opiekun O' });
    expect(item.planner).toBe('Planner P');
    expect(item.createdAt).toBe('2026-01-15T10:00:00.000Z');
  });

  it('kmSum of fractional days is on the 0.1 grid (0.1 + 0.2 = 0.3; Frame-like values)', async () => {
    const tiny = await makeService({
      boardVehicles: [boardVehicle()],
      weekRows: [
        kmRow({ id: 'a', date: new Date('2026-06-08T00:00:00.000Z'), km: 0.1 }),
        kmRow({ id: 'b', date: new Date('2026-06-09T00:00:00.000Z'), km: 0.2 }),
      ],
    }).service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    expect(tiny.items[0]!.kmSum).toBe(0.3);

    const frame = await makeService({
      boardVehicles: [boardVehicle()],
      weekRows: [
        kmRow({ id: 'a', date: new Date('2026-06-08T00:00:00.000Z'), km: 632.7 }),
        kmRow({ id: 'b', date: new Date('2026-06-09T00:00:00.000Z'), km: 518.4 }),
        kmRow({ id: 'c', date: new Date('2026-06-10T00:00:00.000Z'), km: 0 }),
        kmRow({ id: 'd', date: new Date('2026-06-11T00:00:00.000Z'), km: 701.3 }),
      ],
    }).service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    expect(frame.items[0]!.kmSum).toBe(1_852.4);
    expect(frame.items[0]!.cells[0]!.km).toBe(632.7);
  });

  it('a gps_import cell names the importer (staff) — the «Źródło: GPS (import)» data', async () => {
    const { service } = makeService({
      boardVehicles: [boardVehicle()],
      weekRows: [
        kmRow({
          date: new Date('2026-06-09T00:00:00.000Z'),
          km: 455.9,
          source: VehicleStatusSource.gps_import,
          notedById: 'imp-1',
          notedBy: { id: 'imp-1', name: 'Importer' },
          updatedAt: new Date('2026-06-10T07:30:00.000Z'),
        }),
      ],
    });
    const out = await service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    expect(out.items[0]!.cells[1]).toMatchObject({
      km: 455.9,
      source: 'gps_import',
      notedBy: { id: 'imp-1', name: 'Importer' },
      updatedAt: '2026-06-10T07:30:00.000Z',
    });
  });

  it('an empty past Sunday stays an empty cell — the default «nie jeździ» is web-only (docs/34 decision 21)', async () => {
    const { service } = makeService({
      boardVehicles: [boardVehicle()],
      weekRows: [kmRow({ date: new Date('2026-06-12T00:00:00.000Z'), km: 300 })],
    });
    const out = await service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    const item = out.items[0]!;
    expect(item.cells[6]).toMatchObject({ date: '2026-06-14', state: null, km: null, source: null });
    expect(item.kmSum).toBe(300);
    expect(item.motionStatus).toBe('w_ruchu'); // latest row = Fri drove, the Sunday changes nothing
  });

  it('motion status nieznany when no rows in the week', async () => {
    const { service } = makeService({ boardVehicles: [boardVehicle()], weekRows: [] });
    const out = await service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    expect(out.items[0]!.motionStatus).toBe('nieznany');
    expect(out.items[0]!.kmSum).toBe(0);
    expect(out.items[0]!.cells.every((c) => c.state === null)).toBe(true);
  });

  it('motion status nie_jezdzi when latest row is idle', async () => {
    const weekRows = [
      kmRow({ date: new Date('2026-06-08T00:00:00.000Z'), state: VehicleDayState.drove, km: 100 }),
      kmRow({ date: new Date('2026-06-12T00:00:00.000Z'), state: VehicleDayState.idle, km: null }),
    ];
    const { service } = makeService({ boardVehicles: [boardVehicle()], weekRows });
    const out = await service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    expect(out.items[0]!.motionStatus).toBe('nie_jezdzi');
    expect(out.items[0]!.kmSum).toBe(100);
  });

  it('drove 0 counts as w_ruchu (motion status unchanged by the zero)', async () => {
    const weekRows = [
      kmRow({ date: new Date('2026-06-09T00:00:00.000Z'), state: VehicleDayState.drove, km: 0 }),
    ];
    const { service } = makeService({ boardVehicles: [boardVehicle()], weekRows });
    const out = await service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    expect(out.items[0]!.motionStatus).toBe('w_ruchu');
    expect(out.items[0]!.cells[1]).toMatchObject({ km: 0, lowKm: true });
  });

  // 2026-W24 = 08.06 (Mon) … 14.06 (Sun); 04.06 Boze Cialo is in W23, so W24
  // has five plain weekdays.
  it('classifies every cell: threshold, Saturday, Sunday, idle, empty days', async () => {
    const at = (d: string, state: VehicleDayState, km: number | null) =>
      kmRow({ id: `r-${d}`, date: new Date(`${d}T00:00:00.000Z`), state, km });
    const weekRows = [
      at('2026-06-08', VehicleDayState.drove, 499), // Mon — low
      at('2026-06-09', VehicleDayState.drove, 500), // Tue — = threshold, not low
      at('2026-06-10', VehicleDayState.idle, null), // Wed — idle, never low
      at('2026-06-13', VehicleDayState.drove, 120), // Sat — credited this week ⇒ low
      at('2026-06-14', VehicleDayState.drove, 50), // Sun — never a guarantee day
    ];
    const { service } = makeService({
      boardVehicles: [boardVehicle()],
      weekRows,
      threshold: 500,
      limits: { '2026-W24': { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 300 } },
    });
    const out = await service.getBoard({ week: '2026-W24' }, auth('admin', 'adm'));
    expect(out.kmLowThreshold).toBe(500);
    expect(out.items[0]!.cells.map((c) => [c.date.slice(8), c.guaranteeDay, c.lowKm])).toEqual([
      ['08', true, true],
      ['09', true, false],
      ['10', true, false],
      ['11', true, false], // no row — «nie sprawdzono», never low
      ['12', true, false],
      ['13', true, true],
      ['14', false, false],
    ]);
  });

  it('a week with kmPerDay = 0 has no guarantee weekdays ⇒ no low-km marks', async () => {
    const weekRows = [
      kmRow({ date: new Date('2026-06-08T00:00:00.000Z'), state: VehicleDayState.drove, km: 10 }),
    ];
    const { service } = makeService({
      boardVehicles: [boardVehicle()],
      weekRows,
      limits: { '2026-W24': { kmPerDay: 0, ratePerKm: 0.5 } },
    });
    const out = await service.getBoard({ week: '2026-W24' }, auth('weryfikator', WER_SUB));
    expect(out.items[0]!.cells[0]).toMatchObject({ guaranteeDay: false, lowKm: false });
  });

  it('row fields: plannerId, hasActiveDelegation (batched), explanation on the cell', async () => {
    const weekRows = [
      kmRow({ date: new Date('2026-06-08T00:00:00.000Z'), km: 312, ...EXPLAINED }),
    ];
    const { service, activeSpy } = makeService({
      boardVehicles: [boardVehicle(), boardVehicle({ id: 'veh-2', plannerId: null, plannerName: null })],
      weekRows,
      activeIds: new Set([VEHICLE_ID]),
    });
    const out = await service.getBoard({ from: '2026-06-08' }, auth('weryfikator', WER_SUB));
    expect(activeSpy).toHaveBeenCalledTimes(1);
    expect(activeSpy.mock.calls[0]![0]).toEqual([VEHICLE_ID, 'veh-2']);
    expect(out.items.map((i) => [i.id, i.planner, i.plannerId, i.hasActiveDelegation])).toEqual([
      [VEHICLE_ID, 'Planner P', 'pl-1', true],
      ['veh-2', null, null, false],
    ]);
    expect(out.items[0]!.cells[0]!.explanation).toEqual({
      text: 'Czekał na załadunek.',
      by: { id: 'pl-1', login: 'nowak', name: 'Jan Nowak' },
      at: '2026-06-09T09:12:00.000Z',
    });
  });

  it('canExplain: admin on every row, weryfikator on none (no km.explain)', async () => {
    const vehicles = [boardVehicle(), boardVehicle({ id: 'veh-2', plannerId: null })];
    const asAdmin = await makeService({ boardVehicles: vehicles }).service.getBoard(
      { from: '2026-06-08' },
      auth('admin', 'adm'),
    );
    expect(asAdmin.items.map((i) => i.canExplain)).toEqual([true, true]);
    const asWer = await makeService({ boardVehicles: vehicles }).service.getBoard(
      { from: '2026-06-08' },
      auth('weryfikator', WER_SUB),
    );
    expect(asWer.items.map((i) => i.canExplain)).toEqual([false, false]);
  });
});

describe('VehicleDailyKmService.getReport', () => {
  const drove = (id: string, km: number) =>
    kmRow({
      id: `${id}-1`,
      vehicleId: id,
      date: new Date('2026-06-08T00:00:00.000Z'),
      state: VehicleDayState.drove,
      km,
    });

  // ── planista / dyspozytor: scoped + drove-only (UNCHANGED) ─────────────

  it('planista: scoped by plannerId, only vehicles that drove', async () => {
    const { service, listActiveForBoardSpy } = makeService({
      boardVehicles: [
        boardVehicle({ id: 'veh-A', plateNumber: 'AAA' }),
        boardVehicle({ id: 'veh-B', plateNumber: 'BBB' }),
      ],
      droveIds: new Set(['veh-A']),
      weekRows: [drove('veh-A', 150)],
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('planista', 'planner-1'),
    );
    expect(out.items.map((i) => i.id)).toEqual(['veh-A']);
    expect(out.items[0]!.kmSum).toBe(150);
    expect(listActiveForBoardSpy).toHaveBeenCalledWith({
      plannerId: 'planner-1',
      includeIdle: false,
    });
  });

  it('planista-lider: only his own vehicles — no widening to his planistów’ (2026-11-17)', async () => {
    const { service, listActiveForBoardSpy } = makeService({
      boardVehicles: [
        boardVehicle({ id: 'veh-own', plannerId: 'lider-1' }),
        // Defensive: a subordinate's vehicle that somehow reached the list is
        // never explainable by the lider.
        boardVehicle({ id: 'veh-team', plannerId: 'pl-1' }),
      ],
      droveIds: new Set(['veh-own', 'veh-team']),
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('planista', 'lider-1', [], true),
    );
    expect(listActiveForBoardSpy).toHaveBeenCalledWith({
      plannerId: 'lider-1',
      includeIdle: false,
    });
    expect(out.items.map((i) => [i.id, i.canExplain])).toEqual([
      ['veh-own', true],
      ['veh-team', false],
    ]);
  });

  it('planista (not a lider): canExplain only where he is the current planista', async () => {
    const { service } = makeService({
      boardVehicles: [
        boardVehicle({ id: 'veh-A', plannerId: 'planner-1' }),
        // Defensive: a row outside his scope must never be explainable.
        boardVehicle({ id: 'veh-B', plannerId: 'someone-else' }),
      ],
      droveIds: new Set(['veh-A', 'veh-B']),
    });
    const out = await service.getReport({ from: '2026-06-08' }, auth('planista', 'planner-1'));
    expect(out.items.map((i) => [i.id, i.canExplain])).toEqual([
      ['veh-A', true],
      ['veh-B', false],
    ]);
  });

  it('planista with km.explain denied (B6): canExplain false even on his own vehicle', async () => {
    const { service } = makeService({
      boardVehicles: [boardVehicle({ id: 'veh-A', plannerId: 'planner-1' })],
      droveIds: new Set(['veh-A']),
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      withoutPermission(auth('planista', 'planner-1'), 'km.explain'),
    );
    expect(out.items[0]!.canExplain).toBe(false);
  });

  it('dyspozytor: scoped by dispatchTeamIds (Phase 11), only vehicles that drove', async () => {
    const { service, listActiveForBoardSpy } = makeService({
      boardVehicles: [boardVehicle({ id: 'veh-A' })],
      droveIds: new Set(['veh-A']),
      weekRows: [drove('veh-A', 90)],
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('dyspozytor', 'disp-1', ['team-1']),
    );
    expect(out.items.map((i) => i.id)).toEqual(['veh-A']);
    expect(listActiveForBoardSpy).toHaveBeenCalledWith({
      dispatchTeamIds: ['team-1'],
      includeIdle: false,
    });
  });

  it('dyspozytor in TWO teams (T3): the scope carries both, vehicles of both are listed', async () => {
    const { service, listActiveForBoardSpy } = makeService({
      boardVehicles: [boardVehicle({ id: 'veh-A' }), boardVehicle({ id: 'veh-B' })],
      droveIds: new Set(['veh-A', 'veh-B']),
      weekRows: [drove('veh-A', 90), drove('veh-B', 120)],
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('dyspozytor', 'disp-1', ['team-1', 'team-2']),
    );
    expect(out.items.map((i) => i.id).sort()).toEqual(['veh-A', 'veh-B']);
    expect(listActiveForBoardSpy).toHaveBeenCalledWith({
      dispatchTeamIds: ['team-1', 'team-2'],
      includeIdle: false,
    });
  });

  it('dyspozytor with NO team: empty board (empty scope, never "all")', async () => {
    const { service, listActiveForBoardSpy } = makeService({
      boardVehicles: [],
      droveIds: new Set(),
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('dyspozytor', 'disp-noteam', []),
    );
    expect(out.items).toEqual([]);
    expect(listActiveForBoardSpy).toHaveBeenCalledWith({
      dispatchTeamIds: [],
      includeIdle: false,
    });
  });

  it('drove-only role: empty report when nothing drove', async () => {
    const { service } = makeService({
      boardVehicles: [boardVehicle()],
      droveIds: new Set(),
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('eksport', 'eks-1'),
    );
    expect(out.items).toEqual([]);
  });

  // ── przewoznik: own carrier only, includeIdle ──────────────────────────

  it('przewoznik: scoped to OWN carrier id resolved from the JWT', async () => {
    const { service, listActiveForBoardSpy, findIdByUserIdSpy } = makeService({
      myCarrierId: 'car-mine',
      boardVehicles: [boardVehicle({ id: 'veh-A', carrier: { id: 'car-mine', name: 'Mine' } })],
      weekRows: [drove('veh-A', 200)],
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('przewoznik', 'pwz-user'),
    );
    expect(findIdByUserIdSpy).toHaveBeenCalledWith('pwz-user');
    expect(listActiveForBoardSpy).toHaveBeenCalledWith({
      carrierId: 'car-mine',
      includeIdle: true,
    });
    expect(out.items.map((i) => i.id)).toEqual(['veh-A']);
  });

  it('przewoznik: a vehicle that did NOT drive still appears (includeIdle)', async () => {
    const { service, vehicleIdsWithDroveInWeekSpy } = makeService({
      myCarrierId: 'car-mine',
      boardVehicles: [
        boardVehicle({ id: 'veh-A', carrier: { id: 'car-mine', name: 'Mine' } }),
        boardVehicle({ id: 'veh-idle', plateNumber: 'IDLE', carrier: { id: 'car-mine', name: 'Mine' } }),
      ],
      // only veh-A drove; veh-idle has no marks at all
      droveIds: new Set(['veh-A']),
      weekRows: [drove('veh-A', 200)],
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('przewoznik', 'pwz-user'),
    );
    // BOTH vehicles present — non-driving one is NOT dropped.
    expect(out.items.map((i) => i.id).sort()).toEqual(['veh-A', 'veh-idle']);
    const idle = out.items.find((i) => i.id === 'veh-idle')!;
    expect(idle.kmSum).toBe(0);
    expect(idle.cells.every((c) => c.state === null)).toBe(true);
    // includeIdle ⇒ the drove-only narrowing query is never consulted.
    expect(vehicleIdsWithDroveInWeekSpy).not.toHaveBeenCalled();
  });

  it('przewoznik: no low-km classification — lowKm false, explanation null, threshold null, canExplain false', async () => {
    const { service, getThresholdsSpy } = makeService({
      myCarrierId: 'car-mine',
      boardVehicles: [boardVehicle({ id: 'veh-A', carrier: { id: 'car-mine', name: 'Mine' } })],
      weekRows: [
        kmRow({
          vehicleId: 'veh-A',
          date: new Date('2026-06-08T00:00:00.000Z'),
          km: 12,
          ...EXPLAINED,
        }),
      ],
      activeIds: new Set(['veh-A']),
    });
    const out = await service.getReport({ from: '2026-06-08' }, auth('przewoznik', 'pwz-user'));
    expect(out.kmLowThreshold).toBeNull();
    const item = out.items[0]!;
    expect(item.canExplain).toBe(false);
    expect(item.hasActiveDelegation).toBe(true);
    expect(item.cells[0]).toEqual({
      date: '2026-06-08',
      state: 'drove',
      km: 12,
      notes: null,
      // Source and time go to everyone; who recorded it is internal (docs/34 decision 23).
      source: 'manual',
      notedBy: null,
      updatedAt: '2026-06-08T09:00:00.000Z',
      guaranteeDay: true,
      lowKm: false,
      explanation: null,
    });
    expect(item.cells.every((c) => c.lowKm === false && c.explanation === null)).toBe(true);
    expect(getThresholdsSpy).not.toHaveBeenCalled();
  });

  it('opiekun (internal): sees the low-km marks and the explanation', async () => {
    const { service } = makeService({
      opiekunCarrierIds: ['car-1'],
      boardVehicles: [boardVehicle()],
      weekRows: [kmRow({ date: new Date('2026-06-08T00:00:00.000Z'), km: 12, ...EXPLAINED })],
    });
    const out = await service.getReport({ from: '2026-06-08' }, auth('opiekun', 'op-user'));
    expect(out.kmLowThreshold).toBe(500);
    expect(out.items[0]!.cells[0]).toMatchObject({ lowKm: true, explanation: { text: 'Czekał na załadunek.' } });
    expect(out.items[0]!.canExplain).toBe(false); // opiekun has no km.explain
  });

  it('przewoznik: no carrier profile → 403', async () => {
    const { service } = makeService({ myCarrierId: null });
    await expect(
      service.getReport({ from: '2026-06-08' }, auth('przewoznik', 'orphan')),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  // ── opiekun: supervised carrier set only, includeIdle ──────────────────

  it('opiekun: scoped to the supervised carrier-id set (no cross-carrier leak)', async () => {
    const { service, listActiveForBoardSpy, listIdsForOpiekunSpy } = makeService({
      opiekunCarrierIds: ['car-1', 'car-2'],
      boardVehicles: [
        boardVehicle({ id: 'veh-1', carrier: { id: 'car-1', name: 'C1' } }),
        boardVehicle({ id: 'veh-2', carrier: { id: 'car-2', name: 'C2' } }),
      ],
      weekRows: [drove('veh-1', 100)],
      droveIds: new Set(['veh-1']),
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('opiekun', 'op-user'),
    );
    expect(listIdsForOpiekunSpy).toHaveBeenCalledWith('op-user');
    expect(listActiveForBoardSpy).toHaveBeenCalledWith({
      carrierIds: ['car-1', 'car-2'],
      includeIdle: true,
    });
    // both supervised vehicles present (incl. the idle veh-2)
    expect(out.items.map((i) => i.id).sort()).toEqual(['veh-1', 'veh-2']);
  });

  it('opiekun with NO supervised carriers → empty board (not all vehicles)', async () => {
    const { service, listActiveForBoardSpy } = makeService({
      opiekunCarrierIds: [],
      // even if the repo were (wrongly) called without a filter, force a
      // non-empty fixture so the assertion proves the empty-set scope, not an
      // accidentally-empty fleet, drives the empty board.
      boardVehicles: [boardVehicle({ id: 'veh-X' })],
    });
    const out = await service.getReport(
      { from: '2026-06-08' },
      auth('opiekun', 'op-empty'),
    );
    // The repo is asked for the empty set; in production it short-circuits to
    // 0 rows. The mock returns its fixture, so we assert the SCOPE handed down
    // is the empty set (the real repo guarantees the empty board).
    expect(listActiveForBoardSpy).toHaveBeenCalledWith({
      carrierIds: [],
      includeIdle: true,
    });
    void out;
  });
});

describe('resolveWeekWindow', () => {
  it('snaps a `from` mid-week back to Monday', () => {
    // 2026-06-10 is a Wednesday → Monday is 2026-06-08
    const { start, endExclusive } = resolveWeekWindow({ from: '2026-06-10' });
    expect(start.toISOString()).toBe('2026-06-08T00:00:00.000Z');
    expect(endExclusive.toISOString()).toBe('2026-06-15T00:00:00.000Z');
  });

  it('keeps a Monday `from` as-is', () => {
    const { start } = resolveWeekWindow({ from: '2026-06-08' });
    expect(start.toISOString()).toBe('2026-06-08T00:00:00.000Z');
  });

  it('resolves an ISO week label to its Monday', () => {
    // ISO week 2026-W24 starts Monday 2026-06-08
    const { start, endExclusive } = resolveWeekWindow({ week: '2026-W24' });
    expect(start.toISOString()).toBe('2026-06-08T00:00:00.000Z');
    expect(endExclusive.toISOString()).toBe('2026-06-15T00:00:00.000Z');
  });

  it('ISO week 1 of a year starting mid-week (2026-W01 → 2025-12-29)', () => {
    // 2026-01-01 is a Thursday; ISO week 1 Monday is 2025-12-29
    const { start } = resolveWeekWindow({ week: '2026-W01' });
    expect(start.toISOString()).toBe('2025-12-29T00:00:00.000Z');
  });
});
