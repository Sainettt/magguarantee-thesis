// Guarantee Watchdog cron + hook unit tests (plan §5/§7). Hand-rolled fakes
// over `jest.fn` (same posture as verification-sla.service.spec). We exercise:
//   - trigger-rule matrix: D-3, D-1, violated, catch-up (single mail),
//     daysLeft=0 no-op (healthy), early-counting no episode row;
//   - idempotency: a second same-day run sends nothing;
//   - flag copy-on-reopen for the same anchor;
//   - auto-resolve reasons (wyjazd / vehicle_inactive);
//   - open episodes of vehicles that LEFT the scope (no longer «na
//     porozumieniu» → agreement_off; dead → vehicle_inactive), docs/31 §3 п. 25;
//   - the counter starts at the FIRST zjechał (2026-11-12): a never-returned
//     vehicle is `inactive`, a historical `'agreement'` episode is closed
//     silently (the former `agreementSince` fallback anchor is gone);
//   - the add()-hook resolves an open episode and never throws;
//   - docs/33 §4.3: a declared wyjazd silences the counter only when
//     `w_trasie` or planned within the deadline (working-day rule) — the hook
//     against the episode's stored deadline, the cron, the board's
//     `lateDelegation`, the mail line and the carrier CTA; night departures
//     reduce to their Warsaw day (planned `departureAt` is true UTC);
//   - opiekun scoping (foreign carrier invisible on the board);
//   - enabled=false short-circuit;
//   - stamp claim/release on mail failure + the compensation handler, the
//     no-opiekun violation semantics (2026-08-14 logging audit, item 6);
//   - per-vehicle isolation and the guarded cron body (item 20);
//   - process-zone independence of anchor / deadline (UWAGI #31).
//
// Working-day anchors are derived the SAME way as the SLA spec — from the
// shared `addPolishWorkingDays` / `isPolishWorkingDay` engine — so the fixtures
// stay in lockstep with `computeGuaranteeWatchdog`. Every fixture and expected
// date is in the PRODUCTION shape — UTC midnight of the calendar day — so the
// suite holds under `TZ=UTC` and `TZ=Europe/Warsaw` alike (UWAGI #31).

import { Logger } from '@nestjs/common';

import {
  addPolishWorkingDays,
  computeGuaranteeWatchdog,
  isPolishWorkingDay,
} from '@magguarantee/shared';

import type { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { MailCompensation } from '../mail/email-send.job';
import type {
  MailCompensationHandler,
  MailCompensationRegistry,
} from '../mail/mail-compensation.registry';
import type { MailService } from '../mail/mail.service';
import { recordingLiveBus, type RecordingLiveBus } from '../live/testing/recording-live-bus';
import {
  GuaranteeWatchdogService,
} from './guarantee-watchdog.service';
import type {
  GuaranteeEpisodeListRow,
  GuaranteeEpisodeRow,
  GuaranteeWatchdogRepository,
  WatchdogActiveDelegation,
  WatchdogVehicleScopeRow,
} from './guarantee-watchdog.repository';
import { makeAuthUser, withRole } from '../../common/testing/make-auth-user';

// The UWAGI #31 tests observe what the service hands the engine. The shared
// dist re-exports through non-configurable getters, so `jest.spyOn` cannot
// wrap it; a pass-through `jest.fn` around the REAL engine stands in instead.
// Every other export (incl. the working-day helpers above) is the real one.
jest.mock('@magguarantee/shared', () => {
  const actual = jest.requireActual<typeof import('@magguarantee/shared')>(
    '@magguarantee/shared',
  );
  return {
    __esModule: true,
    ...actual,
    computeGuaranteeWatchdog: jest.fn(actual.computeGuaranteeWatchdog),
  };
});

// A stable weekday well clear of Polish holidays (Wed 2026-06-10, same as the
// SLA spec) so the working-day arithmetic never straddles a holiday cluster.
// UTC midnight, like `startOfBusinessTodayUtc` (which the service applies).
const NOW = new Date(Date.UTC(2026, 5, 10));
const DEADLINE_WORKING_DAYS = 10;
const REMINDER_OFFSETS = [3, 1];

/** Local midnight of `d`'s UTC calendar date — the engine's working shape. */
function localMidnightOfUtcDay(d: Date): Date {
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * UTC midnight of `d`'s LOCAL calendar date — the same formula as the
 * service's re-encoding of the engine output (UWAGI #31).
 */
function utcMidnightOfLocalDay(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

/** The engine's `addPolishWorkingDays` over UTC-midnight dates (anchor day excluded). */
function addPolishWorkingDaysUtc(date: Date, n: number): Date {
  return utcMidnightOfLocalDay(
    addPolishWorkingDays(localMidnightOfUtcDay(date), n),
  );
}

/**
 * Walk `n` Polish working days backward over UTC-midnight dates (anchor day
 * excluded). The walk runs on local midnights through the engine's
 * `isPolishWorkingDay`; only the result is re-encoded.
 */
function subtractPolishWorkingDays(date: Date, n: number): Date {
  const cursor = localMidnightOfUtcDay(date);
  let remaining = n;
  while (remaining > 0) {
    cursor.setDate(cursor.getDate() - 1);
    if (isPolishWorkingDay(cursor)) remaining -= 1;
  }
  return utcMidnightOfLocalDay(cursor);
}

/**
 * An anchor date (UTC midnight) whose service-computed `daysLeft` at `NOW` is
 * `k`. deadline = anchor + 10 working days; daysLeft = workingDaysBetween(NOW,
 * deadline). Invert: deadline = NOW ± k working days; anchor = deadline − 10.
 */
function anchorForDaysLeft(k: number): Date {
  return subtractPolishWorkingDays(deadlineForDaysLeft(k), DEADLINE_WORKING_DAYS);
}

/** The UTC-midnight deadline whose `daysLeft` at `NOW` is `k`. */
function deadlineForDaysLeft(k: number): Date {
  return k >= 0
    ? addPolishWorkingDaysUtc(NOW, k)
    : subtractPolishWorkingDays(NOW, -k);
}

const HOUR_MS = 60 * 60 * 1000;

/** 12:00Z (14:00 CEST) on a UTC-midnight day — a planned departure clear of Warsaw midnight. */
function middayOf(day: Date): Date {
  return new Date(day.getTime() + 12 * HOUR_MS);
}

let tripSeq = 0;
/** An active outing in the scope row's shape (`departureAt` — true UTC). */
function trip(
  status: WatchdogActiveDelegation['status'],
  departureAt: Date,
): WatchdogActiveDelegation {
  tripSeq += 1;
  return { id: `del-${tripSeq}`, status, departureAt };
}

/** A wyjazd on the road — silences the counter whatever its planned day. */
function onRoute(): WatchdogActiveDelegation {
  return trip('w_trasie', middayOf(NOW));
}

/**
 * A wyjazd declared for the first working day AFTER the deadline of
 * `anchorForDaysLeft(k)` — it does not silence the counter (docs/33 §4.3).
 */
function lateTrip(
  k: number,
  status: 'zgloszony' | 'gotowy' = 'zgloszony',
): WatchdogActiveDelegation {
  return trip(status, middayOf(lateDayFor(k)));
}

/** The planned day of `lateTrip(k)` (UTC midnight). */
function lateDayFor(k: number): Date {
  return addPolishWorkingDaysUtc(deadlineForDaysLeft(k), 1);
}

/** A wyjazd declared for the deadline day itself — in time, silences. */
function inTimeTrip(
  k: number,
  status: 'zgloszony' | 'gotowy' = 'zgloszony',
): WatchdogActiveDelegation {
  return trip(status, middayOf(deadlineForDaysLeft(k)));
}

/** `dd.MM` of a UTC-midnight day — the mail's «Zgłoszony wyjazd DD.MM». */
function ddMm(day: Date): string {
  const iso = day.toISOString();
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
}

/** A planned departure on `makeEpisode`'s default deadline day — in time. */
const IN_TIME_DEPARTURE = middayOf(deadlineForDaysLeft(1));

let vehSeq = 0;
function makeScopeRow(
  overrides: Partial<WatchdogVehicleScopeRow> = {},
): WatchdogVehicleScopeRow {
  vehSeq += 1;
  return {
    vehicleId: `veh-${vehSeq}`,
    plateNumber: `WX${String(vehSeq).padStart(5, '0')}`,
    sideNumber: null,
    activeDelegation: null,
    lastReturnAt: anchorForDaysLeft(3),
    carrier: {
      id: 'car-1',
      name: 'TransLogis Sp. z o.o.',
      opiekunId: 'op-1',
      userId: 'usr-car-1',
    },
    ...overrides,
  };
}

let epSeq = 0;
function makeEpisode(
  overrides: Partial<GuaranteeEpisodeRow> = {},
): GuaranteeEpisodeRow {
  epSeq += 1;
  return {
    id: `ep-${epSeq}`,
    vehicleId: 'veh-1',
    carrierId: 'car-1',
    anchorAt: anchorForDaysLeft(1),
    anchorSource: 'zjechal',
    deadlineAt: addPolishWorkingDaysUtc(
      anchorForDaysLeft(1),
      DEADLINE_WORKING_DAYS,
    ),
    state: 'warning',
    reminder3SentAt: null,
    reminder1SentAt: null,
    violationSentAt: null,
    violatedAt: null,
    resolvedAt: null,
    resolvedByDelegationId: null,
    resolvedDaysLeft: null,
    resolvedReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

interface Harness {
  service: GuaranteeWatchdogService;
  repo: {
    findGuaranteedVehiclesInScope: jest.Mock;
    findLiveVehicleIds: jest.Mock;
    findOpenEpisodes: jest.Mock;
    findOpenEpisodeByVehicle: jest.Mock;
    findLatestEpisodeForAnchor: jest.Mock;
    createEpisode: jest.Mock;
    updateEpisode: jest.Mock;
    clearEpisodeStampIfUnchanged: jest.Mock;
    listEpisodes: jest.Mock;
    findUserEmail: jest.Mock;
    findOpiekunRecipient: jest.Mock;
  };
  mail: {
    enqueueGuaranteeReminderCarrier: jest.Mock;
    enqueueGuaranteeOpiekunDigest: jest.Mock;
  };
  /** In-memory store keyed by episode id, updated by createEpisode/updateEpisode. */
  store: Map<string, GuaranteeEpisodeRow>;
  alertSend: jest.Mock;
  /** Compensation handlers registered via onModuleInit, by kind. */
  handlers: Map<string, MailCompensationHandler>;
  /** The live bus (docs/35) — records every publish. */
  live: RecordingLiveBus;
}

function makeHarness(opts: {
  scope?: WatchdogVehicleScopeRow[];
  openEpisodes?: GuaranteeEpisodeRow[];
  /**
   * Vehicles `findLiveVehicleIds` reports alive (out-of-scope pass). Default:
   * every vehicle asked about is alive.
   */
  liveVehicleIds?: string[];
  priorEpisode?: GuaranteeEpisodeRow | null;
  enabled?: boolean;
  carrierEmail?: string | null;
  opiekun?: { email: string; name: string } | null;
  reminderSendImpl?: (email: string) => Promise<void>;
} = {}): Harness {
  const store = new Map<string, GuaranteeEpisodeRow>();
  for (const e of opts.openEpisodes ?? []) store.set(e.id, { ...e });

  const findGuaranteedVehiclesInScope = jest.fn(async () => opts.scope ?? []);
  const findLiveVehicleIds = jest.fn(
    async (ids: string[]) =>
      new Set(
        opts.liveVehicleIds === undefined
          ? ids
          : ids.filter((id) => opts.liveVehicleIds?.includes(id)),
      ),
  );
  const findOpenEpisodes = jest.fn(async () => {
    const map = new Map<string, GuaranteeEpisodeRow>();
    for (const e of store.values()) {
      if (e.state !== 'resolved') map.set(e.vehicleId, e);
    }
    return map;
  });
  const findOpenEpisodeByVehicle = jest.fn(async (vehicleId: string) => {
    for (const e of store.values()) {
      if (e.vehicleId === vehicleId && e.state !== 'resolved') return e;
    }
    return null;
  });
  const findLatestEpisodeForAnchor = jest.fn(
    async () => opts.priorEpisode ?? null,
  );
  const createEpisode = jest.fn(async (data: Record<string, unknown>) => {
    epSeq += 1;
    const row = makeEpisode({
      id: `ep-new-${epSeq}`,
      ...(data as Partial<GuaranteeEpisodeRow>),
    });
    store.set(row.id, row);
    return row;
  });
  const updateEpisode = jest.fn(
    async (id: string, patch: Partial<GuaranteeEpisodeRow>) => {
      const existing = store.get(id) ?? makeEpisode({ id });
      const merged = { ...existing, ...patch };
      store.set(id, merged);
      return merged;
    },
  );
  const clearEpisodeStampIfUnchanged = jest.fn(
    async (id: string, field: keyof GuaranteeEpisodeRow, stampedAt: Date) => {
      const row = store.get(id);
      const current = row?.[field];
      if (!row || !(current instanceof Date) || current.getTime() !== stampedAt.getTime()) {
        return false;
      }
      store.set(id, { ...row, [field]: null });
      return true;
    },
  );
  const listEpisodes = jest.fn(async () => []);
  const findUserEmail = jest.fn(async () =>
    opts.carrierEmail === undefined ? 'carrier@example.com' : opts.carrierEmail,
  );
  const findOpiekunRecipient = jest.fn(async () =>
    opts.opiekun === undefined
      ? { email: 'opiekun@example.com', name: 'Opiekun One' }
      : opts.opiekun,
  );

  const repo = {
    findGuaranteedVehiclesInScope,
    findLiveVehicleIds,
    findOpenEpisodes,
    findOpenEpisodeByVehicle,
    findLatestEpisodeForAnchor,
    createEpisode,
    updateEpisode,
    clearEpisodeStampIfUnchanged,
    listEpisodes,
    findUserEmail,
    findOpiekunRecipient,
  };

  const enqueueGuaranteeReminderCarrier = jest.fn(
    opts.reminderSendImpl ?? (async () => undefined),
  );
  const enqueueGuaranteeOpiekunDigest = jest.fn(async () => undefined);
  const mail = {
    enqueueGuaranteeReminderCarrier,
    enqueueGuaranteeOpiekunDigest,
  };

  const config = {
    get: jest.fn((key: string) => {
      switch (key) {
        case 'GUARANTEE_WATCHDOG_ENABLED':
          return opts.enabled ?? true;
        case 'GUARANTEE_DEADLINE_WORKING_DAYS':
          return DEADLINE_WORKING_DAYS;
        case 'GUARANTEE_REMINDER_OFFSETS':
          return REMINDER_OFFSETS;
        case 'APP_URL':
          return 'http://localhost:3000';
        default:
          return undefined;
      }
    }),
  } as never;

  const handlers = new Map<string, MailCompensationHandler>();
  const compensations = {
    register: jest.fn((kind: string, handler: MailCompensationHandler) => {
      handlers.set(kind, handler);
    }),
  } as unknown as MailCompensationRegistry;
  const alertSend = jest.fn(async () => 'log-only');
  const alerts = { send: alertSend } as unknown as OpsAlertService;

  const live = recordingLiveBus();
  const service = new GuaranteeWatchdogService(
    repo as unknown as GuaranteeWatchdogRepository,
    mail as unknown as MailService,
    config,
    compensations,
    alerts,
    live,
  );
  service.onModuleInit();
  return { service, repo, mail, store, alertSend, handlers, live };
}

beforeEach(() => {
  vehSeq = 0;
  epSeq = 0;
});

describe('GuaranteeWatchdogService.runDaily — trigger matrix', () => {
  it('sends D-3 reminder and stamps reminder3SentAt (no episode existed)', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ lastReturnAt: anchorForDaysLeft(3) })],
    });

    await h.service.runDaily(NOW);

    expect(h.repo.createEpisode).toHaveBeenCalledTimes(1);
    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as [
      string,
      { rows: { daysLeft: number }[] },
    ];
    expect(props.rows[0]?.daysLeft).toBe(3);
    // reminder3SentAt stamped, reminder1SentAt still null.
    const ep = [...h.store.values()][0]!;
    expect(ep.reminder3SentAt).not.toBeNull();
    expect(ep.reminder1SentAt).toBeNull();
  });

  it('the carrier reminder and the opiekun digest carry the side number beside the plate (docs/32)', async () => {
    const h = makeHarness({
      scope: [
        makeScopeRow({ plateNumber: 'WGM1234', sideNumber: '117', lastReturnAt: anchorForDaysLeft(3) }),
      ],
    });

    await h.service.runDaily(NOW);

    const [, carrier] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as [
      string,
      { rows: { plateNumber: string; sideNumber: string | null }[] },
    ];
    expect(carrier.rows[0]).toMatchObject({ plateNumber: 'WGM1234', sideNumber: '117' });
    const [, digest] = h.mail.enqueueGuaranteeOpiekunDigest.mock.calls[0] as [
      string,
      { dueSoon: { rows: { plateNumber: string; sideNumber: string | null }[] }[] },
    ];
    expect(digest.dueSoon[0]?.rows[0]).toMatchObject({ plateNumber: 'WGM1234', sideNumber: '117' });
  });

  it('sends D-1 reminder and backfills a suppressed late D-3', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ lastReturnAt: anchorForDaysLeft(1) })],
    });

    await h.service.runDaily(NOW);

    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
    const ep = [...h.store.values()][0]!;
    // Both flags set: D-1 sent AND the late D-3 backfilled (suppressed).
    expect(ep.reminder1SentAt).not.toBeNull();
    expect(ep.reminder3SentAt).not.toBeNull();
  });

  it('daysLeft=0 (deadline today) is still counting — sends D-1 once, not violated', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ lastReturnAt: anchorForDaysLeft(0) })],
    });

    await h.service.runDaily(NOW);

    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
    const ep = [...h.store.values()][0]!;
    expect(ep.state).toBe('warning'); // NOT violated on the deadline day
    expect(ep.violatedAt).toBeNull();
    expect(ep.reminder1SentAt).not.toBeNull();
  });

  it('daysLeft>3 early-counting records NO episode row and sends nothing', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ lastReturnAt: anchorForDaysLeft(5) })],
    });

    await h.service.runDaily(NOW);

    expect(h.repo.createEpisode).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
  });

  it('violated: creates a violated episode, opiekun digest only, NO carrier mail', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ lastReturnAt: anchorForDaysLeft(-2) })],
    });

    await h.service.runDaily(NOW);

    // Carrier gets NO violation mail (client decision).
    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    // Opiekun digest carries the violation.
    expect(h.mail.enqueueGuaranteeOpiekunDigest).toHaveBeenCalledTimes(1);
    const [, digest] = h.mail.enqueueGuaranteeOpiekunDigest.mock.calls[0] as [
      string,
      { violations: { rows: unknown[] }[]; dueSoon: unknown[] },
    ];
    expect(digest.violations).toHaveLength(1);
    expect(digest.dueSoon).toHaveLength(0);
    const ep = [...h.store.values()][0]!;
    expect(ep.state).toBe('violated');
    expect(ep.violatedAt).not.toBeNull();
    expect(ep.violationSentAt).not.toBeNull();
  });

  it('catch-up: a retro-zjechał already past sends ONE mail (opiekun digest), not three', async () => {
    // daysLeft = -5 (deep past) — a single violation entry, no reminder spam.
    const h = makeHarness({
      scope: [makeScopeRow({ lastReturnAt: anchorForDaysLeft(-5) })],
    });

    await h.service.runDaily(NOW);

    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeOpiekunDigest).toHaveBeenCalledTimes(1);
  });
});

describe('GuaranteeWatchdogService.runDaily — idempotency & dedup', () => {
  it('a second same-day run sends nothing (flags already stamped)', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
    });

    await h.service.runDaily(NOW);
    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);

    // Second run — the open episode now has reminder3SentAt set, so no re-send.
    h.mail.enqueueGuaranteeReminderCarrier.mockClear();
    h.mail.enqueueGuaranteeOpiekunDigest.mockClear();
    await h.service.runDaily(NOW);
    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
  });

  it('does NOT re-stamp violationSentAt on a second violated run', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(-2) })],
    });

    await h.service.runDaily(NOW);
    expect(h.mail.enqueueGuaranteeOpiekunDigest).toHaveBeenCalledTimes(1);

    h.mail.enqueueGuaranteeOpiekunDigest.mockClear();
    await h.service.runDaily(NOW);
    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
  });
});

describe('GuaranteeWatchdogService.runDaily — flag copy on reopen', () => {
  it('copies reminder flags from the prior same-anchor episode (reopen after anulowany)', async () => {
    const anchor = anchorForDaysLeft(1);
    const prior = makeEpisode({
      id: 'ep-prior',
      vehicleId: 'veh-1',
      anchorAt: anchor,
      state: 'resolved',
      reminder3SentAt: new Date(Date.UTC(2026, 5, 5)),
      reminder1SentAt: new Date(Date.UTC(2026, 5, 8)),
      resolvedReason: 'wyjazd',
      resolvedAt: new Date(Date.UTC(2026, 5, 8)),
    });
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchor })],
      priorEpisode: prior,
    });

    await h.service.runDaily(NOW);

    // The new episode inherits the sent-flags → no re-send.
    const created = h.repo.createEpisode.mock.calls[0]?.[0] as {
      reminder3SentAt: Date | null;
      reminder1SentAt: Date | null;
    };
    expect(created.reminder3SentAt).toEqual(prior.reminder3SentAt);
    expect(created.reminder1SentAt).toEqual(prior.reminder1SentAt);
    // Already-sent D-1 → no carrier reminder this run.
    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
  });
});

describe('GuaranteeWatchdogService.runDaily — auto-resolve', () => {
  it('resolves an open episode with reason=wyjazd when the vehicle is ok_active', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'warning' });
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', activeDelegation: onRoute() })],
      openEpisodes: [open],
    });

    await h.service.runDaily(NOW);

    const resolved = h.store.get('ep-open')!;
    expect(resolved.state).toBe('resolved');
    expect(resolved.resolvedReason).toBe('wyjazd');
  });

  it('resolves with reason=vehicle_inactive when the vehicle went inactive (no anchor)', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'violated' });
    // inactive = no active delegation AND no zjechał yet.
    const h = makeHarness({
      scope: [
        makeScopeRow({
          vehicleId: 'veh-1',
          activeDelegation: null,
          lastReturnAt: null,
        }),
      ],
      openEpisodes: [open],
    });

    await h.service.runDaily(NOW);

    const resolved = h.store.get('ep-open')!;
    expect(resolved.state).toBe('resolved');
    expect(resolved.resolvedReason).toBe('vehicle_inactive');
  });
});

describe('GuaranteeWatchdogService.runDaily — episodes of vehicles that left the scope (docs/31 §3 п. 25)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('a vehicle still alive but no longer «na porozumieniu» → agreement_off, days left of its own deadline', async () => {
    const orphan = makeEpisode({
      id: 'ep-gone',
      vehicleId: 'veh-gone',
      state: 'violated',
      anchorAt: anchorForDaysLeft(-2),
    });
    const h = makeHarness({ scope: [], openEpisodes: [orphan], liveVehicleIds: ['veh-gone'] });

    await h.service.runDaily(NOW);

    const resolved = h.store.get('ep-gone')!;
    expect(resolved.state).toBe('resolved');
    expect(resolved.resolvedReason).toBe('agreement_off');
    expect(resolved.resolvedAt).toEqual(NOW);
    expect(resolved.resolvedDaysLeft).toBe(-2);
    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
    expect(h.alertSend).not.toHaveBeenCalled();
  });

  it('a switched-off / deleted vehicle (or dead carrier) → vehicle_inactive', async () => {
    const orphan = makeEpisode({ id: 'ep-dead', vehicleId: 'veh-dead', state: 'warning' });
    const h = makeHarness({ scope: [], openEpisodes: [orphan], liveVehicleIds: [] });

    await h.service.runDaily(NOW);

    const resolved = h.store.get('ep-dead')!;
    expect(resolved.state).toBe('resolved');
    expect(resolved.resolvedReason).toBe('vehicle_inactive');
  });

  it('looks up only the orphans; in-scope episodes stay with the per-vehicle pass', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const inScope = makeEpisode({ id: 'ep-in', vehicleId: 'veh-1', state: 'warning' });
    const orphan = makeEpisode({ id: 'ep-out', vehicleId: 'veh-out', state: 'warning' });
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', activeDelegation: onRoute() })],
      openEpisodes: [inScope, orphan],
    });

    await h.service.runDaily(NOW);

    expect(h.repo.findLiveVehicleIds).toHaveBeenCalledTimes(1);
    expect(h.repo.findLiveVehicleIds).toHaveBeenCalledWith(['veh-out']);
    expect(h.store.get('ep-in')?.resolvedReason).toBe('wyjazd');
    expect(h.store.get('ep-out')?.resolvedReason).toBe('agreement_off');
    const summary = log.mock.calls
      .map((c) => c[0] as { msg?: string })
      .find((m) => m.msg === 'guarantee watchdog run complete');
    expect(summary).toMatchObject({ resolved: 2, resolvedOutOfScope: 1 });
  });

  it('no orphan → no liveness lookup', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
    });

    await h.service.runDaily(NOW);

    expect(h.repo.findLiveVehicleIds).not.toHaveBeenCalled();
  });

  it('a failed liveness lookup leaves the episodes open, alerts a partial failure, and still sends the reminders', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const orphan = makeEpisode({ id: 'ep-out', vehicleId: 'veh-out', state: 'violated' });
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
      openEpisodes: [orphan],
    });
    h.repo.findLiveVehicleIds.mockRejectedValueOnce(new Error('db down'));

    await expect(h.service.runDaily(NOW)).resolves.toBeUndefined();

    expect(h.store.get('ep-out')?.state).toBe('violated');
    expect(error.mock.calls[0]?.[0]).toMatchObject({
      episodeIds: ['ep-out'],
      errorMessage: 'db down',
    });
    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
    expect(h.alertSend).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'cron-partial:guarantee-watchdog' }),
    );
  });

  it('one orphan failing to close does not stop the others', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const a = makeEpisode({ id: 'ep-a', vehicleId: 'veh-a' });
    const b = makeEpisode({ id: 'ep-b', vehicleId: 'veh-b' });
    const h = makeHarness({ scope: [], openEpisodes: [a, b] });
    h.repo.updateEpisode.mockRejectedValueOnce(new Error('lock timeout'));

    await h.service.runDaily(NOW);

    const states = ['ep-a', 'ep-b'].map((id) => h.store.get(id)?.state);
    expect(states.filter((s) => s === 'resolved')).toHaveLength(1);
    expect(h.alertSend).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'cron-partial:guarantee-watchdog' }),
    );
  });
});

// 2026-11-12 — the counter starts at the vehicle's FIRST zjechał, never
// earlier. The former fallback anchor `effectiveAgreementSince` (the day the
// truck went «na porozumieniu») reminded carriers and flagged violations for
// trucks that had never driven; it is gone. Historical episodes may still
// carry `anchorSource = 'agreement'` and must close without a mail.
describe('GuaranteeWatchdogService — the counter starts at the first zjechał (2026-11-12)', () => {
  const adminUser: AuthUser = makeAuthUser('admin', { sub: 'adm-1' });
  const engine = jest.mocked(computeGuaranteeWatchdog);

  it('the engine gets the last return only — no agreement input at all', async () => {
    engine.mockClear();
    const h = makeHarness({ scope: [makeScopeRow({ vehicleId: 'veh-1' })] });

    await h.service.getComplianceBoard(adminUser, NOW);

    expect(engine).toHaveBeenCalledTimes(1);
    expect(engine.mock.calls[0]?.[0]).not.toHaveProperty('agreementSince');
  });

  it('a vehicle «na porozumieniu» that never returned is inactive on the board — no anchor, no deadline', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-new', lastReturnAt: null })],
    });

    const board = await h.service.getComplianceBoard(adminUser, NOW);

    expect(board.items[0]).toMatchObject({
      vehicleId: 'veh-new',
      state: 'inactive',
      anchorAt: null,
      anchorSource: null,
      deadlineAt: null,
      daysLeft: null,
      openEpisode: null,
      lateDelegation: null,
    });
    expect(board.summary).toEqual({ violated: 0, dueSoon: 0, watched: 1 });
  });

  it('the cron records nothing and mails nobody for a never-returned vehicle', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-new', lastReturnAt: null })],
    });

    await h.service.runDaily(NOW);

    expect(h.repo.createEpisode).not.toHaveBeenCalled();
    expect(h.repo.updateEpisode).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
    expect(h.live.published).toEqual([]);
  });

  it('a first wyjazd declared far out is ok_active — there is no deadline to be late for', async () => {
    const h = makeHarness({
      scope: [
        makeScopeRow({
          vehicleId: 'veh-new',
          lastReturnAt: null,
          activeDelegation: trip('zgloszony', middayOf(addPolishWorkingDaysUtc(NOW, 30))),
        }),
      ],
    });

    const board = await h.service.getComplianceBoard(adminUser, NOW);

    expect(board.items[0]).toMatchObject({
      state: 'ok_active',
      deadlineAt: null,
      daysLeft: null,
      lateDelegation: null,
    });
  });

  it('an open historical `agreement` episode of a never-returned vehicle closes as vehicle_inactive — no mail', async () => {
    const anchorAt = anchorForDaysLeft(-4);
    const open = makeEpisode({
      id: 'ep-agreement',
      vehicleId: 'veh-new',
      anchorAt,
      anchorSource: 'agreement',
      deadlineAt: addPolishWorkingDaysUtc(anchorAt, DEADLINE_WORKING_DAYS),
      state: 'violated',
      violatedAt: new Date(Date.UTC(2026, 5, 5)),
    });
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-new', lastReturnAt: null })],
      openEpisodes: [open],
    });

    await h.service.runDaily(NOW);

    expect(h.store.get('ep-agreement')).toMatchObject({
      state: 'resolved',
      resolvedReason: 'vehicle_inactive',
      resolvedAt: NOW,
      // `inactive` carries no live count (the engine's null contract).
      resolvedDaysLeft: null,
      // The journal keeps its history; no stamp was claimed on the way out.
      anchorSource: 'agreement',
      violationSentAt: null,
      reminder1SentAt: null,
      reminder3SentAt: null,
    });
    expect(h.repo.createEpisode).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
    expect(h.live.topics()).toEqual([['guarantee']]);
  });

  it('an open historical `agreement` episode whose vehicle left the scope is measured off its stored anchor', async () => {
    const orphan = makeEpisode({
      id: 'ep-agreement-out',
      vehicleId: 'veh-out',
      anchorAt: anchorForDaysLeft(-4),
      anchorSource: 'agreement',
      deadlineAt: deadlineForDaysLeft(-4),
      state: 'violated',
    });
    const h = makeHarness({ scope: [], openEpisodes: [orphan], liveVehicleIds: ['veh-out'] });

    await h.service.runDaily(NOW);

    expect(h.store.get('ep-agreement-out')).toMatchObject({
      state: 'resolved',
      resolvedReason: 'agreement_off',
      resolvedDaysLeft: -4,
    });
    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
  });

  it('a vehicle that has returned counts from its zjechał and journals anchorSource=zjechal', async () => {
    const anchorAt = anchorForDaysLeft(-2);
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorAt })],
    });

    const board = await h.service.getComplianceBoard(adminUser, NOW);
    await h.service.runDaily(NOW);

    expect(board.items[0]).toMatchObject({
      state: 'violated',
      anchorSource: 'zjechal',
      anchorAt: anchorAt.toISOString().slice(0, 10),
    });
    expect(h.repo.createEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ anchorAt, anchorSource: 'zjechal', state: 'violated' }),
    );
  });
});

describe('GuaranteeWatchdogService.runDaily — resilience & config', () => {
  it('enabled=false short-circuits (no scope query, no mail)', async () => {
    const h = makeHarness({
      enabled: false,
      scope: [makeScopeRow({ lastReturnAt: anchorForDaysLeft(1) })],
    });

    await h.service.runDaily(NOW);

    expect(h.repo.findGuaranteedVehiclesInScope).not.toHaveBeenCalled();
    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
  });

  it('a failing carrier reminder address does not abort the run (opiekun still sent)', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
      reminderSendImpl: async () => {
        throw new Error('550 mailbox unavailable');
      },
    });

    await expect(h.service.runDaily(NOW)).resolves.toBeUndefined();
    // The opiekun digest is a separate fan-out and still goes out.
    expect(h.mail.enqueueGuaranteeOpiekunDigest).toHaveBeenCalledTimes(1);
    // Reminder failed → its flag is NOT stamped (retry next run).
    const ep = [...h.store.values()][0]!;
    expect(ep.reminder3SentAt).toBeNull();
  });

  it('groups multiple due vehicles of one carrier into a single reminder mail', async () => {
    const h = makeHarness({
      scope: [
        makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) }),
        makeScopeRow({ vehicleId: 'veh-2', lastReturnAt: anchorForDaysLeft(1) }),
      ],
    });

    await h.service.runDaily(NOW);

    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as [
      string,
      { rows: unknown[] },
    ];
    expect(props.rows).toHaveLength(2);
  });

  it('deeplinks the carrier reminder to /carrier/delegations/new (the wyjazd form)', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ lastReturnAt: anchorForDaysLeft(3) })],
    });

    await h.service.runDaily(NOW);

    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as [
      string,
      { deeplink: string },
    ];
    expect(props.deeplink).toBe('http://localhost:3000/carrier/delegations/new');
  });
});

describe('GuaranteeWatchdogService — stamp semantics on mail failure (logging audit item 6)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  type EnqueueCall = [string, unknown, { compensation: MailCompensation }];

  it('an enqueue failure releases the claimed stamps (compare-and-clear) so the next run retries', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(1) })],
      reminderSendImpl: async () => {
        throw new Error('Queue is closed');
      },
    });

    await h.service.runDaily(NOW);

    const ep = [...h.store.values()][0]!;
    // D-1 claimed reminder1 + the backfilled reminder3; both released.
    expect(ep.reminder1SentAt).toBeNull();
    expect(ep.reminder3SentAt).toBeNull();
    expect(h.repo.clearEpisodeStampIfUnchanged).toHaveBeenCalledWith(
      ep.id,
      'reminder1SentAt',
      NOW,
    );
  });

  it('the enqueued reminder carries a compensation naming exactly the claimed stamps', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(1) })],
    });

    await h.service.runDaily(NOW);

    const [, , opts] = h.mail.enqueueGuaranteeReminderCarrier.mock
      .calls[0] as unknown as EnqueueCall;
    const ep = [...h.store.values()][0]!;
    expect(opts.compensation).toEqual({
      kind: 'guarantee-watchdog.release-episode-stamps',
      payload: {
        stampedAt: NOW.toISOString(),
        episodes: [{ id: ep.id, fields: ['reminder1SentAt', 'reminder3SentAt'] }],
      },
    });
    // Claimed before enqueue → stamped while the mail is in the queue.
    expect(ep.reminder1SentAt).toEqual(NOW);
  });

  it('a permanent queue failure (compensation handler) clears the stamps; the next run re-sends', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
    });
    await h.service.runDaily(NOW);
    const [, , opts] = h.mail.enqueueGuaranteeReminderCarrier.mock
      .calls[0] as unknown as EnqueueCall;

    const handler = h.handlers.get(opts.compensation.kind);
    expect(handler).toBeDefined();
    await handler!(opts.compensation.payload);

    const ep = [...h.store.values()][0]!;
    expect(ep.reminder3SentAt).toBeNull();

    h.mail.enqueueGuaranteeReminderCarrier.mockClear();
    await h.service.runDaily(NOW);
    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
  });

  it('a late release never erases a stamp written by a later successful run', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
    });
    await h.service.runDaily(NOW);
    const [, , opts] = h.mail.enqueueGuaranteeReminderCarrier.mock
      .calls[0] as unknown as EnqueueCall;

    // A later run re-stamped the episode with a different instant.
    const ep = [...h.store.values()][0]!;
    const later = new Date(NOW.getTime() + 60_000);
    h.store.set(ep.id, { ...ep, reminder3SentAt: later });

    await h.handlers.get(opts.compensation.kind)!(opts.compensation.payload);

    expect(h.store.get(ep.id)?.reminder3SentAt).toEqual(later);
  });

  it('a malformed compensation payload releases nothing and does not throw', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h = makeHarness({});
    const handler = h.handlers.get('guarantee-watchdog.release-episode-stamps')!;

    await expect(handler({ stampedAt: 'yesterday' })).resolves.toBeUndefined();
    expect(h.repo.clearEpisodeStampIfUnchanged).not.toHaveBeenCalled();
  });

  it('opiekun digest compensation covers violationSentAt only', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(-2) })],
    });

    await h.service.runDaily(NOW);

    const [, , opts] = h.mail.enqueueGuaranteeOpiekunDigest.mock
      .calls[0] as unknown as EnqueueCall;
    const ep = [...h.store.values()][0]!;
    expect(opts.compensation.payload).toEqual({
      stampedAt: NOW.toISOString(),
      episodes: [{ id: ep.id, fields: ['violationSentAt'] }],
    });
  });

  it('violation on a carrier WITHOUT an opiekun: no mail, NOT stamped, WARN emitted', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = makeHarness({
      scope: [
        makeScopeRow({
          vehicleId: 'veh-1',
          lastReturnAt: anchorForDaysLeft(-2),
          carrier: { id: 'car-9', name: 'Orphan', opiekunId: null, userId: 'u9' },
        }),
      ],
    });

    await h.service.runDaily(NOW);

    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
    const ep = [...h.store.values()][0]!;
    expect(ep.state).toBe('violated'); // the violation itself is recorded
    expect(ep.violationSentAt).toBeNull(); // …but not marked as reported
    expect(
      warn.mock.calls.some((c) =>
        String((c[0] as { msg?: unknown }).msg).includes('without an opiekun'),
      ),
    ).toBe(true);
  });
});

describe('GuaranteeWatchdogService — cron robustness (logging audit item 20)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('one vehicle failing does not abort the others; the run alerts a partial failure', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h = makeHarness({
      scope: [
        makeScopeRow({ vehicleId: 'veh-bad', lastReturnAt: anchorForDaysLeft(3) }),
        makeScopeRow({
          vehicleId: 'veh-good',
          lastReturnAt: anchorForDaysLeft(3),
          carrier: { id: 'car-2', name: 'Good', opiekunId: 'op-1', userId: 'u2' },
        }),
      ],
    });
    h.repo.findLatestEpisodeForAnchor.mockRejectedValueOnce(new Error('lock timeout'));

    await expect(h.service.runDaily(NOW)).resolves.toBeUndefined();

    expect(error.mock.calls[0]?.[0]).toMatchObject({ vehicleId: 'veh-bad', errorMessage: 'lock timeout' });
    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as unknown as [
      string,
      { carrierName: string },
    ];
    expect(props.carrierName).toBe('Good');
    expect(h.alertSend).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'cron-partial:guarantee-watchdog' }),
    );
  });

  it('a scope-query crash is caught: structured ERROR + ops alert, never rejects', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h = makeHarness({});
    h.repo.findGuaranteedVehiclesInScope.mockRejectedValueOnce(new Error('db down'));

    await expect(h.service.runDaily(NOW)).resolves.toBeUndefined();

    expect(error.mock.calls[0]?.[0]).toMatchObject({
      msg: 'cron job failed',
      job: 'guarantee-watchdog',
      errorMessage: 'db down',
    });
    expect(h.alertSend).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'cron-failed:guarantee-watchdog' }),
    );
  });
});

describe('GuaranteeWatchdogService — add()-hook (onDelegationCreated)', () => {
  it('resolves the open episode with resolvedByDelegationId + reason=wyjazd', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'warning' });
    const h = makeHarness({ openEpisodes: [open] });

    await h.service.onDelegationCreated('veh-1', 'del-99', IN_TIME_DEPARTURE, NOW);

    const resolved = h.store.get('ep-open')!;
    expect(resolved.state).toBe('resolved');
    expect(resolved.resolvedReason).toBe('wyjazd');
    expect(resolved.resolvedByDelegationId).toBe('del-99');
  });

  it('never throws outward even if the repo update fails', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1' });
    const h = makeHarness({ openEpisodes: [open] });
    h.repo.updateEpisode.mockRejectedValueOnce(new Error('db down'));

    await expect(
      h.service.onDelegationCreated('veh-1', 'del-99', IN_TIME_DEPARTURE, NOW),
    ).resolves.toBeUndefined();
  });

  it('no-op when there is no open episode', async () => {
    const h = makeHarness({ openEpisodes: [] });

    await h.service.onDelegationCreated('veh-1', 'del-99', IN_TIME_DEPARTURE, NOW);

    expect(h.repo.updateEpisode).not.toHaveBeenCalled();
  });

  // docs/33 §4.3 — the hook closes the episode only when the new wyjazd
  // silences the counter against the episode's STORED deadline.
  describe('declared after the deadline (docs/33 §4.3)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('a wyjazd planned for the first working day after the deadline leaves the episode open', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'warning' });
      const h = makeHarness({ openEpisodes: [open] });
      const late = middayOf(addPolishWorkingDaysUtc(open.deadlineAt, 1));

      await h.service.onDelegationCreated('veh-1', 'del-99', late, NOW);

      expect(h.repo.updateEpisode).not.toHaveBeenCalled();
      expect(h.store.get('ep-open')?.state).toBe('warning');
      expect(log.mock.calls.map((c) => c[0])).toContainEqual(
        expect.objectContaining({
          msg: 'guarantee watchdog: wyjazd declared after the deadline, episode stays open',
          episodeId: 'ep-open',
          delegationId: 'del-99',
        }),
      );
    });

    // Episode deadline Fri 20.11.2026 (`@db.Date`, UTC midnight). Departures
    // are true-UTC instants; the Warsaw day decides (docs/19 #16).
    it.each<[string, string, boolean]>([
      ['Fri 20.11 23:30 CET (the deadline day)', '2026-11-20T23:30:00+01:00', true],
      ['Sat 21.11 00:30 CET (= Fri 23:30Z)', '2026-11-21T00:30:00+01:00', true],
      ['Sun 22.11 23:30 CET (weekend after the deadline)', '2026-11-22T23:30:00+01:00', true],
      ['Mon 23.11 00:30 CET (= Sun 23:30Z)', '2026-11-23T00:30:00+01:00', false],
      ['Mon 23.11 08:00 CET', '2026-11-23T08:00:00+01:00', false],
    ])('Fri deadline, wyjazd %s → closes: %s', async (_label, departureAt, closes) => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const open = makeEpisode({
        id: 'ep-fri',
        vehicleId: 'veh-1',
        anchorAt: new Date(Date.UTC(2026, 10, 5)),
        deadlineAt: new Date(Date.UTC(2026, 10, 20)),
      });
      const h = makeHarness({ openEpisodes: [open] });

      await h.service.onDelegationCreated(
        'veh-1',
        'del-7',
        new Date(departureAt),
        new Date(Date.UTC(2026, 10, 17, 9)),
      );

      const after = h.store.get('ep-fri')!;
      expect(after.state).toBe(closes ? 'resolved' : 'warning');
      expect(after.resolvedByDelegationId).toBe(closes ? 'del-7' : null);
    });
  });
});

describe('GuaranteeWatchdogService — declared wyjazd vs the deadline (docs/33 §4.3)', () => {
  const adminUser: AuthUser = makeAuthUser('admin', { sub: 'adm-1' });
  const carrierUser: AuthUser = makeAuthUser('przewoznik', { sub: 'usr-car-1' });

  type CarrierMail = [
    string,
    {
      deeplink: string;
      rows: { plateNumber: string; daysLeft: number; lateDelegationLabel?: string | null }[];
    },
  ];
  type DigestMail = [
    string,
    {
      violations: { rows: { lateDelegationLabel?: string | null; daysLeft: number }[] }[];
      dueSoon: { rows: { lateDelegationLabel?: string | null }[] }[];
    },
  ];

  it('cron: a zgloszony after the deadline does not silence — D-1 goes out with the «po terminie» line, CTA → /carrier/porozumienie', async () => {
    const h = makeHarness({
      scope: [
        makeScopeRow({
          vehicleId: 'veh-1',
          lastReturnAt: anchorForDaysLeft(1),
          activeDelegation: lateTrip(1),
        }),
      ],
    });

    await h.service.runDaily(NOW);

    expect(h.repo.createEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ vehicleId: 'veh-1', state: 'warning' }),
    );
    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as unknown as CarrierMail;
    expect(props.rows).toEqual([
      expect.objectContaining({ daysLeft: 1, lateDelegationLabel: ddMm(lateDayFor(1)) }),
    ]);
    expect(props.deeplink).toBe('http://localhost:3000/carrier/porozumienie');
    const [, digest] = h.mail.enqueueGuaranteeOpiekunDigest.mock.calls[0] as unknown as DigestMail;
    expect(digest.dueSoon[0]?.rows[0]?.lateDelegationLabel).toBe(ddMm(lateDayFor(1)));
  });

  it('cron: a gotowy after the deadline → violated, the digest row carries the line, still no carrier mail', async () => {
    const h = makeHarness({
      scope: [
        makeScopeRow({
          vehicleId: 'veh-1',
          lastReturnAt: anchorForDaysLeft(-2),
          activeDelegation: lateTrip(-2, 'gotowy'),
        }),
      ],
    });

    await h.service.runDaily(NOW);

    expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    const [, digest] = h.mail.enqueueGuaranteeOpiekunDigest.mock.calls[0] as unknown as DigestMail;
    expect(digest.violations[0]?.rows[0]).toMatchObject({
      daysLeft: -2,
      lateDelegationLabel: ddMm(lateDayFor(-2)),
    });
    const ep = [...h.store.values()][0]!;
    expect(ep.state).toBe('violated');
    expect(ep.violatedAt).not.toBeNull();
  });

  it('cron: one carrier mail for a late and a plain vehicle — the line only on the late one, CTA → /carrier/porozumienie', async () => {
    const h = makeHarness({
      scope: [
        makeScopeRow({ vehicleId: 'veh-late', lastReturnAt: anchorForDaysLeft(3), activeDelegation: lateTrip(3) }),
        makeScopeRow({ vehicleId: 'veh-idle', lastReturnAt: anchorForDaysLeft(1) }),
      ],
    });

    await h.service.runDaily(NOW);

    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as unknown as CarrierMail;
    expect(props.rows.map((r) => r.lateDelegationLabel)).toEqual([ddMm(lateDayFor(3)), null]);
    expect(props.deeplink).toBe('http://localhost:3000/carrier/porozumienie');
  });

  it('cron: without a late wyjazd the CTA stays on the wyjazd form and rows carry no line', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
    });

    await h.service.runDaily(NOW);

    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as unknown as CarrierMail;
    expect(props.rows[0]?.lateDelegationLabel).toBeNull();
    expect(props.deeplink).toBe('http://localhost:3000/carrier/delegations/new');
  });

  it('cron: a zgloszony / gotowy planned on the deadline day silences — the open episode closes (wyjazd)', async () => {
    for (const status of ['zgloszony', 'gotowy'] as const) {
      const open = makeEpisode({ id: `ep-${status}`, vehicleId: 'veh-1', state: 'warning' });
      const h = makeHarness({
        scope: [
          makeScopeRow({
            vehicleId: 'veh-1',
            lastReturnAt: anchorForDaysLeft(1),
            activeDelegation: inTimeTrip(1, status),
          }),
        ],
        openEpisodes: [open],
      });

      await h.service.runDaily(NOW);

      expect(h.store.get(`ep-${status}`)).toMatchObject({ state: 'resolved', resolvedReason: 'wyjazd' });
      expect(h.mail.enqueueGuaranteeReminderCarrier).not.toHaveBeenCalled();
    }
  });

  it('cron: a late wyjazd keeps the open episode open (no resolve), the reminder still goes out', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'warning' });
    const h = makeHarness({
      scope: [
        makeScopeRow({
          vehicleId: 'veh-1',
          lastReturnAt: anchorForDaysLeft(1),
          activeDelegation: lateTrip(1),
        }),
      ],
      openEpisodes: [open],
    });

    await h.service.runDaily(NOW);

    expect(h.store.get('ep-open')?.state).toBe('warning');
    expect(h.store.get('ep-open')?.reminder1SentAt).not.toBeNull();
    expect(h.mail.enqueueGuaranteeReminderCarrier).toHaveBeenCalledTimes(1);
  });

  it('board: `lateDelegation` = { id, status, Warsaw departure day } only for a non-silencing wyjazd', async () => {
    const late = lateTrip(2);
    const lateGotowy = lateTrip(-1, 'gotowy');
    const h = makeHarness({
      scope: [
        makeScopeRow({ vehicleId: 'v-late', lastReturnAt: anchorForDaysLeft(2), activeDelegation: late }),
        makeScopeRow({ vehicleId: 'v-late-gotowy', lastReturnAt: anchorForDaysLeft(-1), activeDelegation: lateGotowy }),
        makeScopeRow({ vehicleId: 'v-in-time', lastReturnAt: anchorForDaysLeft(2), activeDelegation: inTimeTrip(2) }),
        makeScopeRow({ vehicleId: 'v-route', lastReturnAt: anchorForDaysLeft(-5), activeDelegation: onRoute() }),
        makeScopeRow({ vehicleId: 'v-idle', lastReturnAt: anchorForDaysLeft(2) }),
      ],
    });

    const board = await h.service.getComplianceBoard(adminUser, NOW);
    const byId = new Map(board.items.map((i) => [i.vehicleId, i]));

    expect(byId.get('v-late')).toMatchObject({
      state: 'counting',
      daysLeft: 2,
      lateDelegation: {
        id: late.id,
        status: 'zgloszony',
        departureDate: lateDayFor(2).toISOString().slice(0, 10),
      },
    });
    expect(byId.get('v-late-gotowy')).toMatchObject({
      state: 'violated',
      lateDelegation: { id: lateGotowy.id, status: 'gotowy' },
    });
    expect(byId.get('v-in-time')).toMatchObject({ state: 'ok_active', lateDelegation: null });
    expect(byId.get('v-route')).toMatchObject({ state: 'ok_active', lateDelegation: null });
    expect(byId.get('v-idle')).toMatchObject({ state: 'counting', lateDelegation: null });
    expect(board.summary).toEqual({ violated: 1, dueSoon: 2, watched: 5 });
  });

  it('the carrier /me rows carry the same field', async () => {
    const late = lateTrip(2);
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(2), activeDelegation: late })],
    });

    const me = await h.service.getMyCompliance(carrierUser, NOW);

    expect(me.items[0]?.lateDelegation).toEqual({
      id: late.id,
      status: 'zgloszony',
      departureDate: lateDayFor(2).toISOString().slice(0, 10),
    });
  });

  it('night departures: the WARSAW day decides — Mon 00:30 CET (= Sun 23:30Z) is late and reads 2026-11-23 / «23.11»', async () => {
    // Last zjazd Thu 05.11 → deadline Fri 20.11; today Tue 17.11 (3 days left).
    const today = new Date(Date.UTC(2026, 10, 17, 6));
    const monNight = trip('zgloszony', new Date('2026-11-23T00:30:00+01:00'));
    const satNight = trip('zgloszony', new Date('2026-11-21T00:30:00+01:00'));
    const h = makeHarness({
      scope: [
        makeScopeRow({ vehicleId: 'v-mon', lastReturnAt: new Date(Date.UTC(2026, 10, 5, 15)), activeDelegation: monNight }),
        makeScopeRow({ vehicleId: 'v-sat', lastReturnAt: new Date(Date.UTC(2026, 10, 5, 15)), activeDelegation: satNight }),
      ],
    });

    const board = await h.service.getComplianceBoard(adminUser, today);
    const byId = new Map(board.items.map((i) => [i.vehicleId, i]));
    expect(byId.get('v-mon')).toMatchObject({
      state: 'counting',
      deadlineAt: '2026-11-20',
      daysLeft: 3,
      lateDelegation: { id: monNight.id, status: 'zgloszony', departureDate: '2026-11-23' },
    });
    expect(byId.get('v-sat')).toMatchObject({ state: 'ok_active', lateDelegation: null });

    await h.service.runDaily(today);
    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as unknown as CarrierMail;
    expect(props.rows).toEqual([expect.objectContaining({ daysLeft: 3, lateDelegationLabel: '23.11' })]);
  });
});

describe('GuaranteeWatchdogService — agreement-lost hook (onAgreementLost)', () => {
  it('resolves the open episode with reason=agreement_off and the days left of its own deadline', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'warning' });
    const h = makeHarness({ openEpisodes: [open] });

    await h.service.onAgreementLost('veh-1', NOW);

    const resolved = h.store.get('ep-open')!;
    expect(resolved.state).toBe('resolved');
    expect(resolved.resolvedReason).toBe('agreement_off');
    expect(resolved.resolvedAt).toEqual(NOW);
    // makeEpisode's default anchor is anchorForDaysLeft(1).
    expect(resolved.resolvedDaysLeft).toBe(1);
  });

  it('no-op when there is no open episode', async () => {
    const h = makeHarness({ openEpisodes: [] });

    await h.service.onAgreementLost('veh-1', NOW);

    expect(h.repo.updateEpisode).not.toHaveBeenCalled();
  });

  it('never throws outward', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1' });
    const h = makeHarness({ openEpisodes: [open] });
    h.repo.updateEpisode.mockRejectedValueOnce(new Error('db down'));

    await expect(
      h.service.onAgreementLost('veh-1', NOW),
    ).resolves.toBeUndefined();
  });
});

describe('GuaranteeWatchdogService — board scoping', () => {
  const opiekunUser: AuthUser = makeAuthUser('opiekun', {
    sub: 'op-1',
    login: 'op1',
    email: 'op1@example.com',
    name: 'Opiekun One',
    mustChangePassword: false,
  });
  const adminUser: AuthUser = withRole(opiekunUser, 'admin', { sub: 'adm-1' });

  it('opiekun sees only their own carriers; a foreign carrier is invisible', async () => {
    const mine = makeScopeRow({
      vehicleId: 'veh-mine',
      lastReturnAt: anchorForDaysLeft(2),
      carrier: {
        id: 'car-1',
        name: 'Mine',
        opiekunId: 'op-1',
        userId: 'u1',
      },
    });
    const foreign = makeScopeRow({
      vehicleId: 'veh-foreign',
      lastReturnAt: anchorForDaysLeft(2),
      carrier: {
        id: 'car-2',
        name: 'Foreign',
        opiekunId: 'op-OTHER',
        userId: 'u2',
      },
    });
    const h = makeHarness({ scope: [mine, foreign] });

    const board = await h.service.getComplianceBoard(opiekunUser, NOW);

    expect(board.items).toHaveLength(1);
    expect(board.items[0]?.vehicleId).toBe('veh-mine');
    expect(board.summary.watched).toBe(1);
    expect(board.summary.dueSoon).toBe(1); // daysLeft=2, counting
  });

  it('admin sees every guaranteed vehicle', async () => {
    const h = makeHarness({
      scope: [
        makeScopeRow({ vehicleId: 'v-a', carrier: { id: 'car-1', name: 'A', opiekunId: 'op-1', userId: 'u1' } }),
        makeScopeRow({ vehicleId: 'v-b', carrier: { id: 'car-2', name: 'B', opiekunId: 'op-2', userId: 'u2' } }),
      ],
    });

    const board = await h.service.getComplianceBoard(adminUser, NOW);

    expect(board.items).toHaveLength(2);
  });

  it('board rows carry the carrier block; /me rows omit it', async () => {
    const carrierUser: AuthUser = makeAuthUser('przewoznik', {
      sub: 'usr-car-1',
      login: 'car1',
      email: 'car1@example.com',
      name: 'Car One',
      mustChangePassword: false,
    });
    const h = makeHarness({
      scope: [
        makeScopeRow({
          vehicleId: 'veh-1',
          lastReturnAt: anchorForDaysLeft(2),
          carrier: { id: 'car-1', name: 'Car One', opiekunId: 'op-1', userId: 'usr-car-1' },
        }),
      ],
    });

    const board = await h.service.getComplianceBoard(adminUser, NOW);
    expect(board.items[0]?.carrier).toEqual({ id: 'car-1', name: 'Car One' });

    const me = await h.service.getMyCompliance(carrierUser, NOW);
    expect(me.items[0]?.carrier).toBeUndefined();
    expect(me.items[0]?.vehicleId).toBe('veh-1');
  });

  it('rejects a non-admin/opiekun caller on the board', async () => {
    const carrierUser: AuthUser = makeAuthUser('przewoznik', {
      sub: 'usr-1',
      login: 'c',
      email: 'c@example.com',
      name: 'C',
      mustChangePassword: false,
    });
    const h = makeHarness({ scope: [] });

    await expect(h.service.getComplianceBoard(carrierUser, NOW)).rejects.toThrow();
  });
});

describe('GuaranteeWatchdogService — carrier episode archive (listMyEpisodes)', () => {
  const carrierUser: AuthUser = makeAuthUser('przewoznik', {
    sub: 'usr-car-1',
    login: 'car1',
    email: 'car1@example.com',
    name: 'Car One',
    mustChangePassword: false,
  });

  /** A list-row shaped like the repo returns (episode + joined identity). */
  function makeListRow(
    overrides: Partial<GuaranteeEpisodeListRow> = {},
  ): GuaranteeEpisodeListRow {
    const ep = makeEpisode(overrides);
    return {
      ...ep,
      plateNumber: 'WX00001',
      sideNumber: null,
      carrierName: 'Car One',
      ...overrides,
    };
  }

  it('rejects a non-przewoznik caller (role gate, defence-in-depth)', async () => {
    const admin: AuthUser = withRole(carrierUser, 'admin', { sub: 'adm-1' });
    const h = makeHarness();

    await expect(
      h.service.listMyEpisodes(admin, { limit: 50 }),
    ).rejects.toThrow();
    expect(h.repo.listEpisodes).not.toHaveBeenCalled();
  });

  it('forces the carrier scope from the JWT (never a client carrierId)', async () => {
    const h = makeHarness();
    h.repo.listEpisodes.mockResolvedValueOnce([]);

    await h.service.listMyEpisodes(carrierUser, { limit: 50 });

    const [args] = h.repo.listEpisodes.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(args.carrierUserScopeId).toBe('usr-car-1');
    // The /me path must NOT pass any admin/opiekun scope or a carrierId.
    expect(args.carrierId).toBeUndefined();
    expect(args.opiekunScopeId).toBeUndefined();
  });

  it('passes vehicleId and state filters through to the repo', async () => {
    const h = makeHarness();
    h.repo.listEpisodes.mockResolvedValueOnce([]);

    await h.service.listMyEpisodes(carrierUser, {
      vehicleId: 'veh-42',
      state: 'violated',
      limit: 50,
    });

    const [args] = h.repo.listEpisodes.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(args.vehicleId).toBe('veh-42');
    expect(args.state).toBe('violated');
  });

  it('returns own episodes mapped to the wire DTO (no nextCursor when short)', async () => {
    const h = makeHarness();
    h.repo.listEpisodes.mockResolvedValueOnce([
      makeListRow({ id: 'ep-a', vehicleId: 'veh-1' }),
      makeListRow({ id: 'ep-b', vehicleId: 'veh-2' }),
    ]);

    const res = await h.service.listMyEpisodes(carrierUser, { limit: 50 });

    expect(res.items.map((i) => i.id)).toEqual(['ep-a', 'ep-b']);
    expect(res.nextCursor).toBeNull();
  });

  it('cursor-paginates: N+1 fetched → trims to limit and emits nextCursor', async () => {
    const h = makeHarness();
    // limit=2, repo returns 3 (the N+1 probe row) → page trimmed, cursor = last kept.
    h.repo.listEpisodes.mockResolvedValueOnce([
      makeListRow({ id: 'ep-a' }),
      makeListRow({ id: 'ep-b' }),
      makeListRow({ id: 'ep-c' }),
    ]);

    const res = await h.service.listMyEpisodes(carrierUser, { limit: 2 });

    expect(res.items.map((i) => i.id)).toEqual(['ep-a', 'ep-b']);
    expect(res.nextCursor).toBe('ep-b');
    // The cursor is forwarded on the follow-up call.
    h.repo.listEpisodes.mockResolvedValueOnce([]);
    await h.service.listMyEpisodes(carrierUser, { cursor: 'ep-b', limit: 2 });
    const [args] = h.repo.listEpisodes.mock.calls[1] as [
      Record<string, unknown>,
    ];
    expect(args.cursor).toBe('ep-b');
  });
});

describe('GuaranteeWatchdogService — process-zone independence (UWAGI #31)', () => {
  // `actualReturnAt` is a Warsaw wall-clock LABELLED UTC (docs/19 #16): a 23:30
  // return is stored `…T23:30:00Z` and its raw UTC date part IS the business
  // date. Without the fix the engine-input and `anchorAt` assertions fail on
  // any process zone (the raw value goes through); on a Warsaw-zone process the
  // anchor also lands on 03.06 / deadline 18.06, and an unconverted engine
  // deadline reads `…T22:00:00.000Z` (the previous day).
  const engine = jest.mocked(computeGuaranteeWatchdog);
  const adminUser: AuthUser = makeAuthUser('admin', { sub: 'adm-1' });

  /** 23:30 wall-clock on Tue 02.06.2026 (CEST, UTC+2). */
  const RETURN_CEST = new Date('2026-06-02T23:30:00.000Z');
  /** 23:30 wall-clock on Thu 29.01.2026 (CET, UTC+1). */
  const RETURN_CET = new Date('2026-01-29T23:30:00.000Z');
  /**
   * Mon 15.06.2026. Deadline 17.06 = 10 Polish working days after 02.06 (Thu
   * 04.06 is Boże Ciało, Easter 2026 = 05.04) → daysLeft 2: counting with the
   * D-3 reminder due, so the cron writes an episode row. (At the suite's NOW,
   * 10.06, daysLeft would be 5 and no row is recorded.)
   */
  const NOW_CEST = new Date(Date.UTC(2026, 5, 15));
  /** Mon 09.02.2026. Deadline 12.02 = 29.01 + 10 working days → daysLeft 3. */
  const NOW_CET = new Date(Date.UTC(2026, 1, 9));

  beforeEach(() => {
    engine.mockClear();
  });

  it('hands the engine the wall-clock DATE of a 23:30 CEST return (UTC midnight of 02.06)', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: RETURN_CEST })],
    });

    await h.service.runDaily(NOW_CEST);

    expect(engine).toHaveBeenCalledTimes(1);
    expect(engine.mock.calls[0]?.[0].lastReturnAt?.toISOString()).toBe(
      '2026-06-02T00:00:00.000Z',
    );
  });

  it('persists the episode, its dedup lookup and the reminder labels on UTC-midnight 02.06 / 17.06', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: RETURN_CEST })],
    });

    await h.service.runDaily(NOW_CEST);

    expect(h.repo.createEpisode).toHaveBeenCalledTimes(1);
    const created = h.repo.createEpisode.mock.calls[0]?.[0] as {
      anchorAt: Date;
      deadlineAt: Date;
    };
    expect(created.anchorAt.toISOString()).toBe('2026-06-02T00:00:00.000Z');
    expect(created.deadlineAt.toISOString()).toBe('2026-06-17T00:00:00.000Z');
    const [lookupVehicle, lookupAnchor] = h.repo.findLatestEpisodeForAnchor.mock
      .calls[0] as unknown as [string, Date];
    expect(lookupVehicle).toBe('veh-1');
    expect(lookupAnchor.toISOString()).toBe('2026-06-02T00:00:00.000Z');
    const [, props] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as [
      string,
      { rows: { anchorLabel: string; deadlineLabel: string; daysLeft: number }[] },
    ];
    expect(props.rows[0]).toMatchObject({
      anchorLabel: '02.06.2026',
      deadlineLabel: '17.06.2026',
      daysLeft: 2,
    });
  });

  it('the /guarantee-compliance board DTO reads 2026-06-02 → 2026-06-17', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: RETURN_CEST })],
    });

    const board = await h.service.getComplianceBoard(adminUser, NOW_CEST);

    expect(board.items[0]).toMatchObject({
      vehicleId: 'veh-1',
      anchorAt: '2026-06-02',
      deadlineAt: '2026-06-17',
      daysLeft: 2,
      state: 'counting',
    });
  });

  it('a 23:30 CET return: engine gets UTC midnight of 29.01, board reads 2026-01-29 → 2026-02-12', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: RETURN_CET })],
    });

    const board = await h.service.getComplianceBoard(adminUser, NOW_CET);

    expect(engine).toHaveBeenCalledTimes(1);
    expect(engine.mock.calls[0]?.[0].lastReturnAt?.toISOString()).toBe(
      '2026-01-29T00:00:00.000Z',
    );
    expect(board.items[0]).toMatchObject({
      anchorAt: '2026-01-29',
      deadlineAt: '2026-02-12',
      daysLeft: 3,
      state: 'counting',
    });
  });
});

// docs/31 §4.1 A5 — Kontrola asks the watchdog for the live state of vehicles
// it loaded itself. `computeLiveState` must be the board's computation, not a
// second copy: same state / deadline / days left for the same inputs.
describe('GuaranteeWatchdogService.computeLiveState (Kontrola A5)', () => {
  const adminUser: AuthUser = makeAuthUser('admin', { sub: 'adm-1' });
  const today = new Date(Date.UTC(2026, 5, 10)); // = NOW, already a Warsaw date

  it.each([
    ['counting, 3 days left', { lastReturnAt: anchorForDaysLeft(3) }],
    ['violated', { lastReturnAt: anchorForDaysLeft(-2) }],
    ['ok_active (an outing silences the counter)', { activeDelegation: onRoute() }],
    [
      'ok_active (zgloszony on the deadline day)',
      { lastReturnAt: anchorForDaysLeft(3), activeDelegation: inTimeTrip(3) },
    ],
    [
      'counting (zgloszony after the deadline does not silence, docs/33 §4.3)',
      { lastReturnAt: anchorForDaysLeft(3), activeDelegation: lateTrip(3) },
    ],
    [
      'violated (gotowy after the deadline)',
      { lastReturnAt: anchorForDaysLeft(-1), activeDelegation: lateTrip(-1, 'gotowy') },
    ],
    // 2026-11-12: no agreement fallback — never returned is inactive.
    ['never returned — inactive', { lastReturnAt: null }],
    [
      'never returned, first wyjazd declared — ok_active',
      { lastReturnAt: null, activeDelegation: inTimeTrip(3) },
    ],
  ])('%s: equals the compliance-board row', async (_label, overrides) => {
    const row = makeScopeRow(overrides);
    const h = makeHarness({ scope: [row] });

    const board = await h.service.getComplianceBoard(adminUser, NOW);
    const live = h.service.computeLiveState(row, today);

    expect(live).toEqual({
      state: board.items[0]!.state,
      deadlineAt: board.items[0]!.deadlineAt,
      daysLeft: board.items[0]!.daysLeft,
    });
  });

  it('reads nothing from the repository', () => {
    const h = makeHarness({ scope: [] });
    h.service.computeLiveState(makeScopeRow(), today);
    expect(h.repo.findGuaranteedVehiclesInScope).not.toHaveBeenCalled();
    expect(h.repo.findOpenEpisodes).not.toHaveBeenCalled();
  });
});

// ─── live updates (docs/35 decision 8) ───────────────────
//
// Every write outside an HTTP request tells the open streams `guarantee`:
// the daily run (once, when it wrote anything), the two hooks (they run
// off-path, after the request answered) and the stamp release.

describe('GuaranteeWatchdogService — live event `guarantee`', () => {
  type ReminderCall = [string, unknown, { compensation: MailCompensation }];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('a run that created episodes and stamped reminders publishes once', async () => {
    const h = makeHarness({
      scope: [
        makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) }),
        makeScopeRow({ vehicleId: 'veh-2', lastReturnAt: anchorForDaysLeft(1) }),
      ],
    });

    await h.service.runDaily(NOW);

    expect(h.repo.createEpisode).toHaveBeenCalledTimes(2);
    expect(h.live.published).toEqual([{ topics: ['guarantee'] }]);
  });

  it('a second same-day run writes nothing and publishes nothing', async () => {
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
    });
    await h.service.runDaily(NOW);
    expect(h.live.published).toHaveLength(1);
    h.live.published.length = 0;
    h.repo.updateEpisode.mockClear();

    await h.service.runDaily(NOW);

    expect(h.repo.createEpisode).toHaveBeenCalledTimes(1);
    expect(h.repo.updateEpisode).not.toHaveBeenCalled();
    expect(h.live.published).toEqual([]);
  });

  it('an escalation warning → violated publishes, even without a mail', async () => {
    const open = makeEpisode({
      id: 'ep-open',
      vehicleId: 'veh-1',
      state: 'warning',
      anchorAt: anchorForDaysLeft(-1),
      // The violation of this cycle was already reported — no digest, still a write.
      violationSentAt: NOW,
    });
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(-1) })],
      openEpisodes: [open],
    });

    await h.service.runDaily(NOW);

    expect(h.store.get('ep-open')?.state).toBe('violated');
    expect(h.mail.enqueueGuaranteeOpiekunDigest).not.toHaveBeenCalled();
    expect(h.live.topics()).toEqual([['guarantee']]);
  });

  it('an auto-resolve publishes', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'warning' });
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', activeDelegation: onRoute() })],
      openEpisodes: [open],
    });

    await h.service.runDaily(NOW);

    expect(h.store.get('ep-open')?.state).toBe('resolved');
    expect(h.live.topics()).toEqual([['guarantee']]);
  });

  it('closing an out-of-scope episode publishes', async () => {
    const orphan = makeEpisode({ id: 'ep-gone', vehicleId: 'veh-gone', state: 'violated' });
    const h = makeHarness({ scope: [], openEpisodes: [orphan], liveVehicleIds: ['veh-gone'] });

    await h.service.runDaily(NOW);

    expect(h.store.get('ep-gone')?.state).toBe('resolved');
    expect(h.live.topics()).toEqual([['guarantee']]);
  });

  it('an early-counting vehicle (no row) and the kill-switch publish nothing', async () => {
    const early = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(6) })],
    });
    await early.service.runDaily(NOW);
    expect(early.repo.createEpisode).not.toHaveBeenCalled();
    expect(early.live.published).toEqual([]);

    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const off = makeHarness({
      enabled: false,
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
    });
    await off.service.runDaily(NOW);
    expect(off.live.published).toEqual([]);
  });

  it('a crashed run publishes nothing (runGuardedCron catches)', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h = makeHarness();
    h.repo.findGuaranteedVehiclesInScope.mockRejectedValueOnce(new Error('db down'));

    await h.service.runDaily(NOW);

    expect(h.live.published).toEqual([]);
  });

  it('onDelegationCreated publishes after closing the episode — not when it stays open, nor on failure', async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'warning' });

    const closes = makeHarness({ openEpisodes: [open] });
    let publishedAtWrite: number | null = null;
    closes.repo.updateEpisode.mockImplementationOnce(
      async (id: string, patch: Partial<GuaranteeEpisodeRow>) => {
        publishedAtWrite = closes.live.published.length;
        const merged = { ...(closes.store.get(id) as GuaranteeEpisodeRow), ...patch };
        closes.store.set(id, merged);
        return merged;
      },
    );
    await closes.service.onDelegationCreated('veh-1', 'del-99', IN_TIME_DEPARTURE, NOW);
    // The write came first, the event after it.
    expect(publishedAtWrite).toBe(0);
    expect(closes.live.published).toEqual([{ topics: ['guarantee'] }]);

    const late = makeHarness({ openEpisodes: [open] });
    const lateDeparture = middayOf(addPolishWorkingDaysUtc(open.deadlineAt, 1));
    await late.service.onDelegationCreated('veh-1', 'del-99', lateDeparture, NOW);
    expect(late.live.published).toEqual([]);

    const none = makeHarness({ openEpisodes: [] });
    await none.service.onDelegationCreated('veh-1', 'del-99', IN_TIME_DEPARTURE, NOW);
    expect(none.live.published).toEqual([]);

    const fails = makeHarness({ openEpisodes: [open] });
    fails.repo.updateEpisode.mockRejectedValueOnce(new Error('db down'));
    await fails.service.onDelegationCreated('veh-1', 'del-99', IN_TIME_DEPARTURE, NOW);
    expect(fails.live.published).toEqual([]);
  });

  it('onAgreementLost publishes after closing the episode, nothing without one', async () => {
    const open = makeEpisode({ id: 'ep-open', vehicleId: 'veh-1', state: 'warning' });
    const closes = makeHarness({ openEpisodes: [open] });
    await closes.service.onAgreementLost('veh-1', NOW);
    expect(closes.store.get('ep-open')?.state).toBe('resolved');
    expect(closes.live.published).toEqual([{ topics: ['guarantee'] }]);

    const none = makeHarness({ openEpisodes: [] });
    await none.service.onAgreementLost('veh-1', NOW);
    expect(none.live.published).toEqual([]);
  });

  it('the stamp release of a permanently failed mail publishes when it cleared a stamp', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h = makeHarness({
      scope: [makeScopeRow({ vehicleId: 'veh-1', lastReturnAt: anchorForDaysLeft(3) })],
    });
    await h.service.runDaily(NOW);
    h.live.published.length = 0;
    const [, , opts] = h.mail.enqueueGuaranteeReminderCarrier.mock.calls[0] as unknown as ReminderCall;
    const handler = h.handlers.get(opts.compensation.kind);
    expect(handler).toBeDefined();

    await handler?.(opts.compensation.payload);
    expect(h.live.topics()).toEqual([['guarantee']]);

    // Released already → nothing left to clear → no second event.
    await handler?.(opts.compensation.payload);
    // A malformed payload releases nothing.
    await handler?.({ nope: true });
    expect(h.live.published).toHaveLength(1);
  });
});
