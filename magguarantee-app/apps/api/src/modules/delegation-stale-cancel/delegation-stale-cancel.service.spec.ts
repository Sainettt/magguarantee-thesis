// docs/33 §4.1 — the daily auto-cancel of hanging `zgloszony` wyjazdy.
//
// The cron service runs over a fake repository (candidates, AppConfig, the
// conditional cancel) and the REAL `DelegationNoticesService` (over a fake
// mailbox repository and a fake MailService), so the mail fan-out is checked
// end to end: one digest per recipient, carrier / opiekun / planista, skips.
//
// Calendar (Polish): Fri 06.11.2026, Sat 07, Sun 08, Mon 09, Tue 10,
// Wed 11.11 = Narodowe Święto Niepodległości (holiday), Thu 12, Fri 13. The run
// is 06:55 Warsaw = 05:55Z (CET). Every instant is true UTC; the suite runs
// green under TZ=UTC and TZ=Europe/Warsaw.

import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import type { Env } from '../../config/env.schema';
import type { AuditWriter } from '../audit/audit.service';
import type { DelegationNoticesRepository } from '../delegation-notices/delegation-notices.repository';
import type { NoticeCarrier, NoticeMailbox } from '../delegation-notices/delegation-notices.rules';
import { DelegationNoticesService } from '../delegation-notices/delegation-notices.service';
import type { MailService } from '../mail/mail.service';
import type { DelegationAutoCancelledProps } from '../mail/templates/delegation-auto-cancelled';
import { recordingLiveBus } from '../live/testing/recording-live-bus';
import type {
  DelegationStaleCancelRepository,
  StaleCandidateRow,
} from './delegation-stale-cancel.repository';
import {
  AUDIT_ACTION_CANCEL_STALE,
  DelegationStaleCancelService,
  STALE_CANCEL_JOB_NAME,
} from './delegation-stale-cancel.service';

/** 06:55 Europe/Warsaw (CET) on the given November day. */
function runAt(day: string): Date {
  return new Date(`${day}T05:55:00.000Z`);
}

/** Planned departure 08:00 Warsaw (CET) on the given day. */
function at8(day: string): Date {
  return new Date(`${day}T07:00:00.000Z`);
}

let seq = 0;
function candidate(departureAt: Date, overrides: Partial<StaleCandidateRow> = {}): StaleCandidateRow {
  seq += 1;
  return {
    id: `d${seq}`,
    vehicleId: `veh-${seq}`,
    carrierId: 'carrier-a',
    plannerId: 'plan-1',
    departureAt,
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    driverNameSnapshot: 'Jan Kowalski',
    plateNumber: `WGM${1000 + seq}`,
    sideNumber: null,
    carrierName: 'Trans A',
    ...overrides,
  };
}

const CARRIERS = new Map<string, NoticeCarrier>([
  [
    'carrier-a',
    {
      opiekunId: 'op-1',
      mailbox: { userId: 'cu-a', email: 'a@trans.pl', name: 'Trans A', role: 'przewoznik', active: true },
    },
  ],
  [
    'carrier-b',
    {
      opiekunId: 'op-2',
      mailbox: { userId: 'cu-b', email: 'b@trans.pl', name: 'Trans B', role: 'przewoznik', active: true },
    },
  ],
]);
const USERS = new Map<string, NoticeMailbox>([
  ['op-1', { userId: 'op-1', email: 'op1@example.com', name: 'Ola', role: 'opiekun', active: true }],
  ['op-2', { userId: 'op-2', email: 'op2@example.com', name: 'Ewa', role: 'opiekun', active: false }],
  ['plan-1', { userId: 'plan-1', email: 'plan1@example.com', name: 'Piotr', role: 'planista', active: true }],
]);

interface HarnessOptions {
  candidates?: StaleCandidateRow[];
  config?: Map<string, string>;
  enabled?: boolean;
  /** Per wyjazd id: what the conditional cancel does (default: cancels). */
  cancel?: Record<string, 'raced' | 'throws'>;
  /** The mailbox read of the notices throws. */
  noticeReadFails?: boolean;
}

function build(opts: HarnessOptions = {}) {
  const findCandidates = jest.fn(async () => opts.candidates ?? []);
  const findAppConfigValues = jest.fn(async () => opts.config ?? new Map<string, string>());
  const inTransaction = jest.fn(async <T>(fn: () => Promise<T>) => fn());
  const cancelIfStillZgloszony = jest.fn(async (id: string) => {
    const mode = opts.cancel?.[id];
    if (mode === 'throws') throw new Error('deadlock detected');
    return mode !== 'raced';
  });
  const repo = {
    findCandidates,
    findAppConfigValues,
    inTransaction,
    cancelIfStillZgloszony,
  } as unknown as DelegationStaleCancelRepository;

  const log = jest.fn(async () => undefined);
  const audit = { log } as unknown as AuditWriter;

  const findCarriers = jest.fn(async () => {
    if (opts.noticeReadFails) throw new Error('db gone');
    return CARRIERS;
  });
  const findUserMailboxes = jest.fn(async () => USERS);
  const noticesRepo = { findCarriers, findUserMailboxes } as unknown as DelegationNoticesRepository;
  const enqueueDelegationAutoCancelled = jest.fn(async () => undefined);
  const mail = { enqueueDelegationAutoCancelled } as unknown as MailService;

  const config = {
    get: jest.fn((key: string) => {
      if (key === 'DELEGATION_STALE_CANCEL_ENABLED') return opts.enabled ?? true;
      if (key === 'APP_URL') return 'http://localhost:3000';
      return undefined;
    }),
  } as unknown as ConfigService<Env, true>;
  const notices = new DelegationNoticesService(noticesRepo, mail, config);
  const send = jest.fn(async () => 'log-only');
  const alerts = { send } as unknown as OpsAlertService;

  const live = recordingLiveBus();
  const service = new DelegationStaleCancelService(repo, audit, notices, config, alerts, live);
  return {
    service,
    live,
    findCandidates,
    findAppConfigValues,
    inTransaction,
    cancelIfStillZgloszony,
    log,
    enqueueDelegationAutoCancelled,
    send,
  };
}

type Harness = ReturnType<typeof build>;

function cancelledIds(h: Harness): string[] {
  return (h.cancelIfStillZgloszony.mock.calls as unknown as Array<[string, Date]>).map(([id]) => id);
}

function mails(h: Harness): Array<[string, DelegationAutoCancelledProps]> {
  return h.enqueueDelegationAutoCancelled.mock.calls as unknown as Array<[string, DelegationAutoCancelledProps]>;
}

let logSpy: jest.SpyInstance;
let warnSpy: jest.SpyInstance;
let errorSpy: jest.SpyInstance;
beforeEach(() => {
  seq = 0;
  logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

// ─── which wyjazdy are stale (shared isStaleZgloszony, grace from AppConfig) ──

describe('DelegationStaleCancelService — the stale rule', () => {
  it('passes `now` to the SQL pre-filter (departureAt < now)', async () => {
    const h = build();
    const now = runAt('2026-11-10');
    await h.service.runDaily(now);
    expect(h.findCandidates).toHaveBeenCalledWith(now);
  });

  it.each([
    ['Mon 09.11 — still the grace day', '2026-11-09', false],
    ['Tue 10.11 — one full working day passed', '2026-11-10', true],
  ])('departure Fri 06.11, run %s → cancelled=%p', async (_label, day, cancelled) => {
    const h = build({ candidates: [candidate(at8('2026-11-06'))] });
    await h.service.runDaily(runAt(day));
    expect(cancelledIds(h)).toEqual(cancelled ? ['d1'] : []);
  });

  it.each([
    ['Sat 07.11', '2026-11-07'],
    ['Sun 08.11', '2026-11-08'],
  ])('weekend departure (%s): Monday is the grace day, Tuesday cancels', async (_label, departureDay) => {
    const mon = build({ candidates: [candidate(at8(departureDay))] });
    await mon.service.runDaily(runAt('2026-11-09'));
    expect(cancelledIds(mon)).toEqual([]);

    seq = 0;
    const tue = build({ candidates: [candidate(at8(departureDay))] });
    await tue.service.runDaily(runAt('2026-11-10'));
    expect(cancelledIds(tue)).toEqual(['d1']);
  });

  it('holiday: departure Tue 10.11 — Wed 11.11 is a holiday, so Thu 12.11 is the grace day, Fri 13.11 cancels', async () => {
    const wed = build({ candidates: [candidate(at8('2026-11-10'))] });
    await wed.service.runDaily(runAt('2026-11-11'));
    expect(cancelledIds(wed)).toEqual([]);

    seq = 0;
    const thu = build({ candidates: [candidate(at8('2026-11-10'))] });
    await thu.service.runDaily(runAt('2026-11-12'));
    expect(cancelledIds(thu)).toEqual([]);

    seq = 0;
    const fri = build({ candidates: [candidate(at8('2026-11-10'))] });
    await fri.service.runDaily(runAt('2026-11-13'));
    expect(cancelledIds(fri)).toEqual(['d1']);
  });

  it.each([
    ['00:30 CET Fri 06.11 (Thu 23:30Z)', '2026-11-05T23:30:00.000Z'],
    ['23:30 CET Fri 06.11 (22:30Z)', '2026-11-06T22:30:00.000Z'],
  ])('night departure %s counts on the Warsaw day: Mon keeps, Tue cancels', async (_label, iso) => {
    const mon = build({ candidates: [candidate(new Date(iso))] });
    await mon.service.runDaily(runAt('2026-11-09'));
    expect(cancelledIds(mon)).toEqual([]);

    seq = 0;
    const tue = build({ candidates: [candidate(new Date(iso))] });
    await tue.service.runDaily(runAt('2026-11-10'));
    expect(cancelledIds(tue)).toEqual(['d1']);
  });

  it('grace 0 (AppConfig): departure Fri → cancelled on Saturday', async () => {
    const h = build({
      candidates: [candidate(at8('2026-11-06'))],
      config: new Map([['delegation_stale_grace_working_days', '0']]),
    });
    await h.service.runDaily(runAt('2026-11-07'));
    expect(cancelledIds(h)).toEqual(['d1']);
  });

  it('grace 2 (AppConfig): departure Fri → Tue still kept, Wed 11.11 cancels', async () => {
    const config = new Map([['delegation_stale_grace_working_days', '2']]);
    const tue = build({ candidates: [candidate(at8('2026-11-06'))], config });
    await tue.service.runDaily(runAt('2026-11-10'));
    expect(cancelledIds(tue)).toEqual([]);

    seq = 0;
    const wed = build({ candidates: [candidate(at8('2026-11-06'))], config });
    await wed.service.runDaily(runAt('2026-11-11'));
    expect(cancelledIds(wed)).toEqual(['d1']);
  });

  it('an unusable AppConfig value → the shared default (1) and a WARN', async () => {
    const h = build({
      candidates: [candidate(at8('2026-11-06'))],
      config: new Map([['delegation_stale_grace_working_days', 'dwa']]),
    });
    await h.service.runDaily(runAt('2026-11-09'));
    expect(cancelledIds(h)).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ keys: ['delegation_stale_grace_working_days'] }),
    );
  });

  it('only the stale ones of a mixed batch are cancelled', async () => {
    const h = build({
      candidates: [candidate(at8('2026-11-05')), candidate(at8('2026-11-09')), candidate(at8('2026-11-06'))],
    });
    await h.service.runDaily(runAt('2026-11-10'));
    expect(cancelledIds(h)).toEqual(['d1', 'd3']);
  });
});

// ─── the cancel: conditional write, audit, isolation ─────

describe('DelegationStaleCancelService — the cancel', () => {
  it('one transaction per wyjazd: conditional cancel at `now` + a system audit row', async () => {
    const now = runAt('2026-11-10');
    const h = build({ candidates: [candidate(at8('2026-11-06'))] });
    await h.service.runDaily(now);

    expect(h.inTransaction).toHaveBeenCalledTimes(1);
    expect(h.cancelIfStillZgloszony).toHaveBeenCalledWith('d1', now);
    expect(h.log).toHaveBeenCalledWith({
      action: AUDIT_ACTION_CANCEL_STALE,
      targetType: 'Delegation',
      targetKey: 'd1',
      before: { status: 'zgloszony' },
      after: { status: 'anulowany', cancelReason: 'auto_stale', cancelledAt: now.toISOString() },
      metadata: {
        vehicleId: 'veh-1',
        carrierId: 'carrier-a',
        departureAt: at8('2026-11-06').toISOString(),
        graceWorkingDays: 1,
      },
      actor: 'system',
    });
    expect(AUDIT_ACTION_CANCEL_STALE.startsWith('system.')).toBe(true);
  });

  it('race (a person / eksport / restore got there first) → silent skip: no audit, no mail, no alert', async () => {
    const h = build({ candidates: [candidate(at8('2026-11-06'))], cancel: { d1: 'raced' } });
    await h.service.runDaily(runAt('2026-11-10'));
    expect(h.log).not.toHaveBeenCalled();
    expect(h.enqueueDelegationAutoCancelled).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'delegation stale cancel run complete', cancelled: 0, raced: 1 }),
    );
  });

  it('a failing wyjazd does not stop the run; the others are cancelled and mailed; partial alert', async () => {
    const h = build({
      candidates: [candidate(at8('2026-11-05')), candidate(at8('2026-11-06'))],
      cancel: { d1: 'throws' },
    });
    await h.service.runDaily(runAt('2026-11-10'));

    expect(cancelledIds(h)).toEqual(['d1', 'd2']);
    expect(h.log).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.objectContaining({ delegationId: 'd1' }));
    const carrierMail = mails(h).find(([email]) => email === 'a@trans.pl');
    expect(carrierMail?.[1].trips.map((t) => t.plateNumber)).toEqual(['WGM1002']);
    expect(h.send).toHaveBeenCalledWith(
      expect.objectContaining({ key: `cron-partial:${STALE_CANCEL_JOB_NAME}`, severity: 'warning' }),
    );
  });

  it('nothing stale → no transaction, no mail', async () => {
    const h = build({ candidates: [candidate(at8('2026-11-09'))] });
    await h.service.runDaily(runAt('2026-11-10'));
    expect(h.inTransaction).not.toHaveBeenCalled();
    expect(h.enqueueDelegationAutoCancelled).not.toHaveBeenCalled();
  });

  it('kill-switch off → one log line, no query, no write, no mail', async () => {
    const h = build({ enabled: false, candidates: [candidate(at8('2026-11-06'))] });
    await h.service.runDaily(runAt('2026-11-10'));
    expect(h.findCandidates).not.toHaveBeenCalled();
    expect(h.findAppConfigValues).not.toHaveBeenCalled();
    expect(h.cancelIfStillZgloszony).not.toHaveBeenCalled();
    expect(h.enqueueDelegationAutoCancelled).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith({ msg: 'delegation stale cancel disabled, skipping' });
  });

  it('a crash of the candidate read is caught by runGuardedCron (alert, never rejects)', async () => {
    const h = build();
    h.findCandidates.mockRejectedValueOnce(new Error('db down'));
    await expect(h.service.runDaily(runAt('2026-11-10'))).resolves.toBeUndefined();
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ key: `cron-failed:${STALE_CANCEL_JOB_NAME}` }));
    expect(h.live.published).toEqual([]);
  });
});

// ─── live updates (docs/35 decision 8) ───────────────────

describe('DelegationStaleCancelService — live event', () => {
  it('a run that cancelled something publishes `delegation` once, after the cancels and before the mails', async () => {
    const h = build({ candidates: [candidate(at8('2026-11-05')), candidate(at8('2026-11-06'))] });
    h.enqueueDelegationAutoCancelled.mockImplementation(async () => {
      // The boards were told before the first mail went to the queue.
      expect(h.live.topics()).toEqual([['delegation']]);
    });
    await h.service.runDaily(runAt('2026-11-10'));

    expect(cancelledIds(h)).toEqual(['d1', 'd2']);
    expect(h.live.published).toEqual([{ topics: ['delegation'] }]);
    expect(h.enqueueDelegationAutoCancelled).toHaveBeenCalled();
  });

  it('one cancelled out of two (the other raced) still publishes', async () => {
    const h = build({
      candidates: [candidate(at8('2026-11-05')), candidate(at8('2026-11-06'))],
      cancel: { d1: 'raced' },
    });
    await h.service.runDaily(runAt('2026-11-10'));
    expect(h.live.topics()).toEqual([['delegation']]);
  });

  // Built inside each test: `candidate()` ids follow `seq`, reset per test.
  it.each<[string, () => HarnessOptions]>([
    ['nothing stale', () => ({ candidates: [candidate(at8('2026-11-09'))] })],
    ['every candidate raced', () => ({ candidates: [candidate(at8('2026-11-06'))], cancel: { d1: 'raced' } })],
    ['every cancel threw', () => ({ candidates: [candidate(at8('2026-11-06'))], cancel: { d1: 'throws' } })],
    ['kill-switch off', () => ({ enabled: false, candidates: [candidate(at8('2026-11-06'))] })],
  ])('%s → no event', async (_label, options) => {
    const h = build(options());
    await h.service.runDaily(runAt('2026-11-10'));
    expect(h.live.published).toEqual([]);
  });
});

// ─── the mails: one per recipient ────────────────────────

describe('DelegationStaleCancelService — mails per recipient', () => {
  it('carrier + opiekun + planista each get ONE mail listing their cancelled wyjazdy', async () => {
    const h = build({
      candidates: [candidate(at8('2026-11-05')), candidate(at8('2026-11-06'))],
    });
    await h.service.runDaily(runAt('2026-11-10'));

    const byEmail = new Map(mails(h).map(([email, props]) => [email, props]));
    expect([...byEmail.keys()]).toEqual(['a@trans.pl', 'op1@example.com', 'plan1@example.com']);
    for (const props of byEmail.values()) {
      expect(props.trips.map((t) => t.plateNumber)).toEqual(['WGM1001', 'WGM1002']);
      expect(props.graceWorkingDays).toBe(1);
      expect(props.cancelledOn).toBe('10.11.2026');
    }
    expect(byEmail.get('a@trans.pl')).toMatchObject({
      audience: 'carrier',
      listUrl: 'http://localhost:3000/carrier/delegations',
    });
    expect(byEmail.get('op1@example.com')).toMatchObject({ audience: 'internal' });
  });

  it('a wyjazd without a planista and a carrier with an inactive opiekun: those are skipped, the rest mailed', async () => {
    const h = build({
      candidates: [
        candidate(at8('2026-11-05'), { plannerId: null }),
        candidate(at8('2026-11-06'), { carrierId: 'carrier-b', plannerId: 'plan-1' }),
      ],
    });
    await h.service.runDaily(runAt('2026-11-10'));

    const emails = mails(h).map(([email]) => email);
    expect(emails).toEqual(['a@trans.pl', 'op1@example.com', 'b@trans.pl', 'plan1@example.com']);
    const planista = mails(h).find(([email]) => email === 'plan1@example.com');
    expect(planista?.[1].trips.map((t) => t.plateNumber)).toEqual(['WGM1002']);
    expect(warnSpy).toHaveBeenCalledWith(expect.objectContaining({ reason: 'no_planista', kind: 'planista' }));
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'inactive', kind: 'opiekun', recipientId: 'op-2' }),
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'delegation stale cancel run complete', mailsSent: 4, recipientsSkipped: 2 }),
    );
  });

  it('a failed mailbox read: the cancels stay, an ERROR and a partial alert', async () => {
    const h = build({ candidates: [candidate(at8('2026-11-06'))], noticeReadFails: true });
    await h.service.runDaily(runAt('2026-11-10'));
    expect(h.log).toHaveBeenCalledTimes(1);
    expect(h.enqueueDelegationAutoCancelled).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.objectContaining({ delegationIds: ['d1'] }));
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ key: `cron-partial:${STALE_CANCEL_JOB_NAME}` }));
  });
});
