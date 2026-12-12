// Low-km alert cron (docs/31 §3 п. 10–12, §5.4; docs/16 «Low-km alert»).
//
// The repository is the REAL `LowKmAlertRepository` over an in-memory Prisma
// fake that INTERPRETS the `where` it is given (equality, `null`, `gte` /
// `lt` / `in`, nested relations), so the exclusions below (idle, explained,
// km ≥ threshold, out of window, deleted vehicle / carrier, deleted planista)
// run through the real query, not a re-statement in a fake. The guarantee-day
// classification is the real shared `guaranteeDaysOf` / `isLowKmDay`; only
// the week limits (`KmCalcService.resolveWeekLimits`) and the threshold
// (`KontrolaConfigService`) are faked, as plain values.
//
// Every date is a UTC-midnight `@db.Date` value and every "today" is the
// Warsaw calendar day, so the suite holds under `TZ=UTC` and
// `TZ=Europe/Warsaw` alike.

import { Logger } from '@nestjs/common';

import {
  FALLBACK_WEEK_LIMIT,
  KONTROLA_DEFAULTS,
  type IsoWeekRef,
  type Role,
  type WeekLimit,
} from '@magguarantee/shared';

import type { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import type { KmCalcService } from '../km-calc/km-calc.service';
import type { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import type { MailService } from '../mail/mail.service';
import type { LowKmPlanistaDigestProps } from '../mail/templates/low-km-planista-digest';
import type { PrismaService } from '../prisma/prisma.service';
import { LowKmAlertRepository } from './low-km-alert.repository';
import { lowKmWindow } from './low-km-alert.rules';
import { LowKmAlertService, LOW_KM_ALERT_JOB_NAME } from './low-km-alert.service';

// Thu 2026-11-05, 13:00 Europe/Warsaw (CET = UTC+1) — the cron's own tick.
// Window: Thu 2026-10-29 … Wed 2026-11-04. With the fallback limits the
// guarantee days are 10-29, 10-30, 11-02, 11-03, 11-04 (Sat 10-31 and Sun
// 11-01 are not).
const NOW = new Date('2026-11-05T12:00:00.000Z');
const APP_URL = 'http://localhost:3000';
const BOARD_URL = `${APP_URL}/planista/moje-pojazdy`;

function d(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

// ── In-memory world ───────────────────────────────────────

interface UserFx {
  id: string;
  login: string;
  name: string | null;
  email: string;
  role: Role;
  active: boolean;
  deletedAt: Date | null;
}

interface CarrierFx {
  id: string;
  company: string | null;
  user: { name: string | null; login: string };
  deletedAt: Date | null;
}

interface VehicleFx {
  id: string;
  carrierId: string;
  plateNumber: string;
  sideNumber: string | null;
  plannerId: string | null;
  active: boolean;
  deletedAt: Date | null;
}

interface DayFx {
  vehicleId: string;
  date: Date;
  state: 'drove' | 'idle';
  km: number | null;
  explanation: string | null;
}

interface World {
  users: UserFx[];
  carriers: CarrierFx[];
  vehicles: VehicleFx[];
  days: DayFx[];
  limits: Record<string, WeekLimit>;
  threshold: number;
}

function emptyWorld(): World {
  return { users: [], carriers: [], vehicles: [], days: [], limits: {}, threshold: 500 };
}

function addPlanista(w: World, u: Partial<UserFx> & { id: string }): string {
  w.users.push({
    login: u.id,
    name: `Planista ${u.id}`,
    email: `${u.id}@example.com`,
    role: 'planista',
    active: true,
    deletedAt: null,
    ...u,
  });
  return u.id;
}

function addCarrier(w: World, c: Partial<CarrierFx> & { id: string }): string {
  w.carriers.push({ company: null, user: { name: `Carrier ${c.id}`, login: c.id }, deletedAt: null, ...c });
  return c.id;
}

function addVehicle(
  w: World,
  v: Partial<VehicleFx> & { id: string; plannerId: string | null },
): string {
  w.vehicles.push({
    carrierId: 'car-1',
    plateNumber: `PL ${v.id}`,
    sideNumber: null,
    active: true,
    deletedAt: null,
    ...v,
  });
  return v.id;
}

function addDay(
  w: World,
  vehicleId: string,
  iso: string,
  km: number | null,
  opts: { state?: 'drove' | 'idle'; explanation?: string } = {},
): void {
  w.days.push({
    vehicleId,
    date: d(iso),
    state: opts.state ?? 'drove',
    km,
    explanation: opts.explanation ?? null,
  });
}

/** Planista `pl-1` (Jan Nowak) + carrier `car-1` (Trans-Pol) + vehicle `v-1`. */
function baseWorld(): World {
  const w = emptyWorld();
  addPlanista(w, { id: 'pl-1', name: 'Jan Nowak', email: 'jan@example.com' });
  addCarrier(w, { id: 'car-1', user: { name: 'Trans-Pol', login: 'transpol' } });
  addVehicle(w, { id: 'v-1', plannerId: 'pl-1', plateNumber: 'WGM1234', sideNumber: '7' });
  return w;
}

// ── Prisma fake (interprets the `where`) ──────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !(v instanceof Date) && !Array.isArray(v);
}

const OPERATORS = new Set(['gte', 'lt', 'in']);

function comparable(v: unknown): unknown {
  return v instanceof Date ? v.getTime() : v;
}

function matchesOperators(value: unknown, cond: Record<string, unknown>): boolean {
  if (value === null || value === undefined) return false; // SQL: NULL never compares
  const v = comparable(value) as number;
  if ('gte' in cond && !(v >= (comparable(cond.gte) as number))) return false;
  if ('lt' in cond && !(v < (comparable(cond.lt) as number))) return false;
  if ('in' in cond && !(cond.in as unknown[]).includes(value)) return false;
  return true;
}

function matches(record: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = record[key];
    if (cond === null) return value === null;
    if (isRecord(cond)) {
      if (Object.keys(cond).every((k) => OPERATORS.has(k))) return matchesOperators(value, cond);
      return isRecord(value) && matches(value, cond); // nested relation filter
    }
    return comparable(value) === comparable(cond);
  });
}

function fakePrisma(world: World, hooks: { locked?: boolean }): PrismaService {
  const joinedDay = (day: DayFx): Record<string, unknown> => {
    const vehicle = world.vehicles.find((v) => v.id === day.vehicleId);
    const carrier = world.carriers.find((c) => c.id === vehicle?.carrierId);
    return { ...day, vehicle: vehicle ? { ...vehicle, carrier: carrier ?? null } : null };
  };
  const client = {
    $transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({ $queryRaw: async () => [{ locked: hooks.locked ?? true }] }),
    vehicleDailyKm: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        world.days
          .map(joinedDay)
          .filter((r) => matches(r, where))
          .sort(
            (a, b) =>
              String(a.vehicleId).localeCompare(String(b.vehicleId)) ||
              (a.date as Date).getTime() - (b.date as Date).getTime(),
          ),
    },
    user: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        world.users.filter((u) => matches({ ...u }, where)),
    },
  };
  return { client } as unknown as PrismaService;
}

// ── Harness ───────────────────────────────────────────────

interface SentMail {
  email: string;
  props: LowKmPlanistaDigestProps;
}

function makeHarness(
  world: World,
  opts: {
    enabled?: boolean;
    locked?: boolean;
    enqueueImpl?: (email: string, props: LowKmPlanistaDigestProps) => Promise<void>;
  } = {},
) {
  const repo = new LowKmAlertRepository(fakePrisma(world, { locked: opts.locked }));
  const resolveWeekLimits = jest.fn(async (_weeks: readonly IsoWeekRef[]) => ({
    limits: world.limits,
    fallback: { ...FALLBACK_WEEK_LIMIT },
  }));
  const kmCalc = { resolveWeekLimits } as unknown as KmCalcService;
  const getThresholds = jest.fn(async () => ({ ...KONTROLA_DEFAULTS, kmLowThreshold: world.threshold }));
  const kontrola = { getThresholds } as unknown as KontrolaConfigService;
  const sent: SentMail[] = [];
  const enqueue = jest.fn(async (email: string, props: LowKmPlanistaDigestProps) => {
    if (opts.enqueueImpl) return opts.enqueueImpl(email, props);
    sent.push({ email, props });
  });
  const mail = { enqueueLowKmPlanistaDigest: enqueue } as unknown as MailService;
  const config = {
    get: jest.fn((key: string) => {
      if (key === 'LOW_KM_ALERT_ENABLED') return opts.enabled ?? true;
      if (key === 'APP_URL') return `${APP_URL}/`;
      return undefined;
    }),
  } as never;
  const alertSend = jest.fn(async () => 'log-only');
  const alerts = { send: alertSend } as unknown as OpsAlertService;
  const service = new LowKmAlertService(repo, kmCalc, kontrola, mail, config, alerts);
  return { service, sent, enqueue, alertSend, resolveWeekLimits, getThresholds };
}

let logSpy: jest.SpyInstance;
let warnSpy: jest.SpyInstance;
let errorSpy: jest.SpyInstance;

beforeEach(() => {
  logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

function logged(spy: jest.SpyInstance, msg: string): Record<string, unknown>[] {
  return spy.mock.calls
    .map((c) => c[0] as unknown)
    .filter((e): e is Record<string, unknown> => isRecord(e) && e.msg === msg);
}

function summary(): Record<string, unknown> {
  const [line] = logged(logSpy, 'low km alert run complete');
  if (!line) throw new Error('no summary line');
  return line;
}

/** `date:km` of every day in a digest, vehicle by vehicle. */
function daysOf(m: SentMail): string[] {
  return m.props.vehicles.flatMap((v) => v.days.map((x) => `${v.plateNumber}:${x.date}:${x.km}`));
}

// ── Window ────────────────────────────────────────────────

describe('lowKmWindow — the 7 Warsaw days ending yesterday', () => {
  it('13:00 on Thu 2026-11-05 → 10-29 … 11-04, today exclusive', () => {
    const w = lowKmWindow(NOW);
    expect(w.from).toEqual(d('2026-10-29'));
    expect(w.toExclusive).toEqual(d('2026-11-05'));
    expect(w.dates).toEqual([
      '2026-10-29',
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
    ]);
  });

  it('Warsaw midnight, not UTC midnight, moves the window (CET)', () => {
    // 00:30 Warsaw on 11-05 is still 11-04 in UTC.
    expect(lowKmWindow(new Date('2026-11-04T23:30:00.000Z')).dates.at(-1)).toBe('2026-11-04');
    // 23:59:59 Warsaw on 11-04 — today is still 11-04.
    const before = lowKmWindow(new Date('2026-11-04T22:59:59.000Z'));
    expect(before.dates[0]).toBe('2026-10-28');
    expect(before.dates.at(-1)).toBe('2026-11-03');
  });

  it('summer time (CEST, UTC+2): 00:30 Warsaw on 07-02 → window ends 07-01', () => {
    const w = lowKmWindow(new Date('2026-07-01T22:30:00.000Z'));
    expect(w.dates[0]).toBe('2026-06-25');
    expect(w.dates.at(-1)).toBe('2026-07-01');
  });
});

// ── Cron ──────────────────────────────────────────────────

describe('LowKmAlertService.runDaily', () => {
  it('mails the planista ONE digest with his unexplained low-km days, CTA to his km board', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-11-03', 312);
    addDay(w, 'v-1', '2026-11-02', 0); // drove 0 on a guarantee day — low
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).toHaveBeenCalledTimes(1);
    expect(h.sent[0]).toEqual({
      email: 'jan@example.com',
      props: {
        planistaName: 'Jan Nowak',
        thresholdKm: 500,
        vehicles: [
          {
            plateNumber: 'WGM1234',
            sideNumber: '7',
            carrierName: 'Trans-Pol',
            days: [
              { date: '2026-11-02', km: 0 },
              { date: '2026-11-03', km: 312 },
            ],
          },
        ],
        boardUrl: BOARD_URL,
      },
    });
    expect(summary()).toMatchObject({
      windowFrom: '2026-10-29',
      windowTo: '2026-11-04',
      threshold: 500,
      planisci: 1,
      rows: 2,
      mailsSent: 1,
      skippedNoPlanista: 0,
      skippedNoEmail: 0,
      batchesFailed: 0,
      durationMs: expect.any(Number),
    });
    expect(h.alertSend).not.toHaveBeenCalled();
  });

  it('reads the week limits of exactly the window ISO weeks (the km-board calendar)', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-11-03', 100);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.resolveWeekLimits).toHaveBeenCalledWith([
      { isoYear: 2026, isoWeek: 44 },
      { isoYear: 2026, isoWeek: 45 },
    ]);
  });

  it('window boundaries: 8 days ago and today are out, the first day and yesterday are in', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-10-28', 100); // Wed, guarantee day, 8 days ago
    addDay(w, 'v-1', '2026-10-29', 100); // first day of the window
    addDay(w, 'v-1', '2026-11-04', 100); // yesterday
    addDay(w, 'v-1', '2026-11-05', 100); // today — still being filled
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(daysOf(h.sent[0]!)).toEqual(['WGM1234:2026-10-29:100', 'WGM1234:2026-11-04:100']);
  });

  it('Warsaw midnight: just after it, 11-04 is yesterday; just before it, 10-28 is still in', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-10-28', 100);
    addDay(w, 'v-1', '2026-11-04', 200);

    const after = makeHarness(w);
    await after.service.runDaily(new Date('2026-11-04T23:30:00.000Z')); // 00:30 Warsaw, 11-05
    expect(daysOf(after.sent[0]!)).toEqual(['WGM1234:2026-11-04:200']);

    const before = makeHarness(w);
    await before.service.runDaily(new Date('2026-11-04T22:59:59.000Z')); // 23:59:59 Warsaw, 11-04
    expect(daysOf(before.sent[0]!)).toEqual(['WGM1234:2026-10-28:100']);
  });

  it('threshold comes from config: km < threshold is low, km = threshold is not', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-11-02', 299);
    addDay(w, 'v-1', '2026-11-03', 300);
    addDay(w, 'v-1', '2026-11-04', 450);
    w.threshold = 300;
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.getThresholds).toHaveBeenCalled();
    expect(daysOf(h.sent[0]!)).toEqual(['WGM1234:2026-11-02:299']);
    expect(h.sent[0]?.props.thresholdKm).toBe(300);

    w.threshold = 500;
    const h2 = makeHarness(w);
    await h2.service.runDaily(NOW);
    expect(daysOf(h2.sent[0]!)).toHaveLength(3);
  });

  it('idle, explained, Saturday without guarantee and Sunday are never in the mail', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-10-30', 100); // the only low day
    addDay(w, 'v-1', '2026-11-03', null, { state: 'idle' }); // carrier's fault
    addDay(w, 'v-1', '2026-11-02', 50, { explanation: 'Czekał na załadunek.' });
    addDay(w, 'v-1', '2026-10-31', 100); // Saturday, fallback week → no Saturday guarantee
    addDay(w, 'v-1', '2026-11-01', 100); // Sunday — never
    addDay(w, 'v-1', '2026-11-04', 520); // above the threshold
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(daysOf(h.sent[0]!)).toEqual(['WGM1234:2026-10-30:100']);
    expect(summary()).toMatchObject({ rows: 1 });
  });

  it('week limits decide: Saturday with kmPerSaturday > 0 counts, a kmPerDay = 0 week has no guarantee weekdays', async () => {
    const w = baseWorld();
    w.limits = {
      '2026-W44': { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 300 },
      '2026-W45': { kmPerDay: 0, ratePerKm: 0.5, kmPerSaturday: 0 },
    };
    addDay(w, 'v-1', '2026-10-30', 100); // Fri W44 — in
    addDay(w, 'v-1', '2026-10-31', 100); // Sat W44 with a Saturday limit — in
    addDay(w, 'v-1', '2026-11-02', 100); // Mon W45, kmPerDay = 0 — out
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(daysOf(h.sent[0]!)).toEqual(['WGM1234:2026-10-30:100', 'WGM1234:2026-10-31:100']);
  });

  it('an EU-ban / public-holiday day is not a guarantee day (11-11)', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-11-10', 100);
    addDay(w, 'v-1', '2026-11-11', 100);
    const h = makeHarness(w);

    await h.service.runDaily(new Date('2026-11-12T12:00:00.000Z'));

    expect(daysOf(h.sent[0]!)).toEqual(['WGM1234:2026-11-10:100']);
  });

  it('soft-deleted vehicle or carrier → out; an inactive vehicle (active = false) still counts', async () => {
    const w = baseWorld();
    addCarrier(w, { id: 'car-dead', deletedAt: d('2026-10-01') });
    addVehicle(w, { id: 'v-off', plannerId: 'pl-1', plateNumber: 'WGM0001', active: false });
    addVehicle(w, { id: 'v-del', plannerId: 'pl-1', plateNumber: 'WGM0002', deletedAt: d('2026-11-01') });
    addVehicle(w, { id: 'v-car', plannerId: 'pl-1', plateNumber: 'WGM0003', carrierId: 'car-dead' });
    for (const id of ['v-off', 'v-del', 'v-car']) addDay(w, id, '2026-11-03', 100);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(daysOf(h.sent[0]!)).toEqual(['WGM0001:2026-11-03:100']);
  });

  it('one digest per planista: vehicles by plate, days by date; only the planisci are addressed (no lider CC)', async () => {
    const w = baseWorld();
    addPlanista(w, { id: 'pl-2', name: 'Ewa Kowalska', email: 'ewa@example.com' });
    addCarrier(w, { id: 'car-2', company: 'Speedo Sp. z o.o.', user: { name: null, login: 'speedo' } });
    addVehicle(w, { id: 'v-b', plannerId: 'pl-1', plateNumber: 'WGM2000', carrierId: 'car-2' });
    addVehicle(w, { id: 'v-a', plannerId: 'pl-1', plateNumber: 'WGM1000' });
    addVehicle(w, { id: 'v-c', plannerId: 'pl-2', plateNumber: 'KR5555' });
    addDay(w, 'v-b', '2026-11-04', 10);
    addDay(w, 'v-b', '2026-10-29', 20);
    addDay(w, 'v-a', '2026-11-02', 30);
    addDay(w, 'v-c', '2026-11-03', 40);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.sent.map((m) => m.email).sort()).toEqual(['ewa@example.com', 'jan@example.com']);
    const jan = h.sent.find((m) => m.email === 'jan@example.com')!;
    expect(daysOf(jan)).toEqual([
      'WGM1000:2026-11-02:30',
      'WGM2000:2026-10-29:20',
      'WGM2000:2026-11-04:10',
    ]);
    expect(jan.props.vehicles[1]?.carrierName).toBe('Speedo Sp. z o.o.');
    const ewa = h.sent.find((m) => m.email === 'ewa@example.com')!;
    expect(daysOf(ewa)).toEqual(['KR5555:2026-11-03:40']);
    expect(summary()).toMatchObject({ planisci: 2, rows: 4, mailsSent: 2 });
  });

  it('a vehicle without a planista is skipped and counted; its days are not mailed', async () => {
    const w = baseWorld();
    addVehicle(w, { id: 'v-orphan', plannerId: null, plateNumber: 'WGM9999' });
    addDay(w, 'v-orphan', '2026-11-03', 100);
    addDay(w, 'v-orphan', '2026-11-04', 100);
    addDay(w, 'v-1', '2026-11-03', 100);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.sent).toHaveLength(1);
    expect(daysOf(h.sent[0]!)).toEqual(['WGM1234:2026-11-03:100']);
    expect(summary()).toMatchObject({ planisci: 1, rows: 3, skippedNoPlanista: 1, mailsSent: 1 });
    expect(logged(warnSpy, 'low km alert: vehicles without a planista — their days are not mailed')[0])
      .toMatchObject({ vehicleIds: ['v-orphan'] });
  });

  it.each([
    ['implausible address', { email: 'jan-at-myfloat' }, 'implausible_email', '***'],
    ['inactive', { active: false }, 'inactive', 'ja***@example.com'],
    ['soft-deleted', { deletedAt: d('2026-10-01') }, 'deleted_or_missing', null],
    ['not a planista any more', { role: 'opiekun' as Role }, 'not_planista', 'ja***@example.com'],
  ] as const)(
    'planista %s → WARN with reason + masked address, counted; the others are still mailed',
    async (_case, patch, reason, toMasked) => {
      const w = baseWorld();
      Object.assign(w.users[0]!, patch);
      addPlanista(w, { id: 'pl-2', email: 'ewa@example.com' });
      addVehicle(w, { id: 'v-2', plannerId: 'pl-2', plateNumber: 'KR5555' });
      addDay(w, 'v-1', '2026-11-03', 100);
      addDay(w, 'v-2', '2026-11-03', 100);
      const h = makeHarness(w);

      await h.service.runDaily(NOW);

      expect(h.sent.map((m) => m.email)).toEqual(['ewa@example.com']);
      const [warn] = logged(warnSpy, 'low km alert: planista has no deliverable mailbox — digest skipped');
      expect(warn).toEqual(
        expect.objectContaining({ reason, plannerId: 'pl-1', toMasked, days: 1 }),
      );
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('jan@example.com');
      expect(summary()).toMatchObject({ planisci: 2, mailsSent: 1, skippedNoEmail: 1, batchesFailed: 0 });
    },
  );

  it('nothing to report → no mail, no planista lookup, no alert; the summary still logs zeros', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-11-03', 100, { explanation: 'Awaria.' });
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.alertSend).not.toHaveBeenCalled();
    expect(summary()).toMatchObject({
      planisci: 0,
      rows: 0,
      mailsSent: 0,
      skippedNoPlanista: 0,
      skippedNoEmail: 0,
      batchesFailed: 0,
    });
  });

  it('one failing digest → ERROR (masked), the next planista still mailed, cron-partial ops alert', async () => {
    const w = baseWorld();
    addPlanista(w, { id: 'pl-2', email: 'ewa@example.com' });
    addVehicle(w, { id: 'v-2', plannerId: 'pl-2', plateNumber: 'KR5555' });
    addDay(w, 'v-1', '2026-11-03', 100);
    addDay(w, 'v-2', '2026-11-03', 100);
    const sent: string[] = [];
    const h = makeHarness(w, {
      enqueueImpl: async (email) => {
        if (email === 'jan@example.com') throw new Error('Redis down for jan@example.com');
        sent.push(email);
      },
    });

    await expect(h.service.runDaily(NOW)).resolves.toBeUndefined();

    expect(sent).toEqual(['ewa@example.com']);
    const [err] = logged(errorSpy, 'low km alert: digest could not be dispatched — retried by the next run');
    expect(err).toEqual(expect.objectContaining({ plannerId: 'pl-1', toMasked: 'ja***@example.com' }));
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('jan@example.com');
    expect(summary()).toMatchObject({ planisci: 2, mailsSent: 1, batchesFailed: 1 });
    expect(h.alertSend).toHaveBeenCalledTimes(1);
    expect(h.alertSend).toHaveBeenCalledWith(
      expect.objectContaining({
        key: `cron-partial:${LOW_KM_ALERT_JOB_NAME}`,
        severity: 'warning',
        fields: expect.objectContaining({ batchesFailed: 1 }),
      }),
    );
  });

  it('no stored dedup: the same unexplained day is mailed again the next day', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-11-03', 100);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);
    await h.service.runDaily(new Date('2026-11-06T12:00:00.000Z'));

    expect(h.sent.map(daysOf)).toEqual([['WGM1234:2026-11-03:100'], ['WGM1234:2026-11-03:100']]);
  });

  it('LOW_KM_ALERT_ENABLED=false → one log line, no lock, no query, no mail', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-11-03', 100);
    const h = makeHarness(w, { enabled: false });

    await h.service.runDaily(NOW);

    expect(logged(logSpy, 'low km alert disabled, skipping')).toHaveLength(1);
    expect(h.getThresholds).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('another run holds the advisory lock → WARN, no query, no mail', async () => {
    const w = baseWorld();
    addDay(w, 'v-1', '2026-11-03', 100);
    const h = makeHarness(w, { locked: false });

    await h.service.runDaily(NOW);

    expect(logged(warnSpy, 'low km alert: another run holds the lock, skipping')).toHaveLength(1);
    expect(h.getThresholds).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('an unexpected failure never rejects: ERROR + cron-failed ops alert (runGuardedCron)', async () => {
    const w = baseWorld();
    const h = makeHarness(w);
    h.resolveWeekLimits.mockRejectedValueOnce(new Error('db gone'));

    await expect(h.service.runDaily(NOW)).resolves.toBeUndefined();

    expect(logged(errorSpy, 'cron job failed')[0]).toMatchObject({ job: LOW_KM_ALERT_JOB_NAME });
    expect(h.alertSend).toHaveBeenCalledWith(
      expect.objectContaining({ key: `cron-failed:${LOW_KM_ALERT_JOB_NAME}`, severity: 'error' }),
    );
    expect(h.enqueue).not.toHaveBeenCalled();
  });
});
