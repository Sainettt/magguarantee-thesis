// docs/33 §4.1 / §4.2 — DelegationNoticesService: one mail per recipient with
// the right variant, props and absolute CTA; per-recipient enqueue failures
// isolated; skips counted. Zone-independent (true-UTC instants only).

import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema';
import type { MailService } from '../mail/mail.service';
import type { DelegationNoticesRepository } from './delegation-notices.repository';
import type { NoticeCarrier, NoticeMailbox } from './delegation-notices.rules';
import {
  DelegationNoticesService,
  type DelegationNoticeTrip,
  type RestoredDelegationNotice,
} from './delegation-notices.service';

const APP_URL = 'https://app.magguarantee.test/';

const CARRIERS = new Map<string, NoticeCarrier>([
  [
    'carrier-a',
    {
      opiekunId: 'op-1',
      mailbox: { userId: 'cu-a', email: 'a@trans.pl', name: 'Trans A', role: 'przewoznik', active: true },
    },
  ],
]);
const USERS = new Map<string, NoticeMailbox>([
  ['op-1', { userId: 'op-1', email: 'op@example.com', name: 'Ola Opiekun', role: 'opiekun', active: true }],
  ['plan-1', { userId: 'plan-1', email: 'plan@example.com', name: 'Piotr Planista', role: 'planista', active: true }],
]);

function trip(overrides: Partial<DelegationNoticeTrip> = {}): DelegationNoticeTrip {
  return {
    delegationId: 'd1',
    carrierId: 'carrier-a',
    plannerId: 'plan-1',
    plateNumber: 'WGM1234',
    sideNumber: '117',
    carrierName: 'Trans A Sp. z o.o.',
    departureAt: new Date('2026-11-05T23:30:00.000Z'),
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    driverName: 'Jan Kowalski',
    ...overrides,
  };
}

function build(opts: { failFor?: string } = {}) {
  const findCarriers = jest.fn(async () => CARRIERS);
  const findUserMailboxes = jest.fn(async () => USERS);
  const repo = { findCarriers, findUserMailboxes } as unknown as DelegationNoticesRepository;
  const enqueue = (email: string) =>
    email === opts.failFor ? Promise.reject(new Error('redis down')) : Promise.resolve();
  const enqueueDelegationAutoCancelled = jest.fn(async (email: string) => enqueue(email));
  const enqueueDelegationRestored = jest.fn(async (email: string) => enqueue(email));
  const mail = { enqueueDelegationAutoCancelled, enqueueDelegationRestored } as unknown as MailService;
  const config = {
    get: jest.fn((key: string) => (key === 'APP_URL' ? APP_URL : undefined)),
  } as unknown as ConfigService<Env, true>;
  const service = new DelegationNoticesService(repo, mail, config);
  return { service, findCarriers, findUserMailboxes, enqueueDelegationAutoCancelled, enqueueDelegationRestored };
}

let warn: jest.SpyInstance;
let error: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('DelegationNoticesService.sendAutoCancelled', () => {
  const RUN = { cancelledAt: new Date('2026-11-10T05:55:00.000Z'), graceWorkingDays: 1 };

  it('one digest per recipient with its variant, the run grace and day, and an absolute CTA', async () => {
    const h = build();
    const stats = await h.service.sendAutoCancelled([trip(), trip({ delegationId: 'd2', plateNumber: 'WX1' })], RUN);

    expect(stats).toEqual({ mailsSent: 3, mailsFailed: 0, recipientsSkipped: 0 });
    const calls = h.enqueueDelegationAutoCancelled.mock.calls as unknown as Array<[string, Record<string, unknown>]>;
    expect(calls.map(([email]) => email)).toEqual(['a@trans.pl', 'op@example.com', 'plan@example.com']);
    expect(calls[0]?.[1]).toMatchObject({
      audience: 'carrier',
      recipientName: 'Trans A',
      graceWorkingDays: 1,
      cancelledOn: '10.11.2026',
      listUrl: 'https://app.magguarantee.test/carrier/delegations',
    });
    expect(calls[1]?.[1]).toMatchObject({
      audience: 'internal',
      recipientName: 'Ola Opiekun',
      listUrl: 'https://app.magguarantee.test/employee/opieka/delegations',
    });
    expect(calls[2]?.[1]).toMatchObject({ audience: 'internal', listUrl: 'https://app.magguarantee.test/planista' });
  });

  it('maps every wyjazd to the pre-formatted mail block (Warsaw departure)', async () => {
    const h = build();
    await h.service.sendAutoCancelled([trip()], RUN);
    const props = (h.enqueueDelegationAutoCancelled.mock.calls[0] as unknown as [string, { trips: unknown[] }])[1];
    expect(props.trips).toEqual([
      {
        plateNumber: 'WGM1234',
        sideNumber: '117',
        departure: '06.11.2026, 00:30 · PL 00-001',
        driverName: 'Jan Kowalski',
        carrierName: 'Trans A Sp. z o.o.',
      },
    ]);
  });

  it('reads the carriers first, then the opiekun + planista mailboxes', async () => {
    const h = build();
    await h.service.sendAutoCancelled([trip()], RUN);
    expect(h.findCarriers).toHaveBeenCalledWith(['carrier-a']);
    const ids = (h.findUserMailboxes.mock.calls[0] as unknown as [string[]])[0];
    expect([...ids].sort()).toEqual(['op-1', 'plan-1']);
  });

  it('a failing enqueue for one recipient does not stop the others', async () => {
    const h = build({ failFor: 'op@example.com' });
    const stats = await h.service.sendAutoCancelled([trip()], RUN);
    expect(stats).toEqual({ mailsSent: 2, mailsFailed: 1, recipientsSkipped: 0 });
    expect(h.enqueueDelegationAutoCancelled).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'delegation notice: mail could not be dispatched', userId: 'op-1' }),
    );
  });

  it('a wyjazd without a planista → a WARN and one skip, two mails', async () => {
    const h = build();
    const stats = await h.service.sendAutoCancelled([trip({ plannerId: null })], RUN);
    expect(stats).toEqual({ mailsSent: 2, mailsFailed: 0, recipientsSkipped: 1 });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'delegation notice: recipient skipped', reason: 'no_planista' }),
    );
  });

  it('nothing cancelled → no read, no mail', async () => {
    const h = build();
    await expect(h.service.sendAutoCancelled([], RUN)).resolves.toEqual({
      mailsSent: 0,
      mailsFailed: 0,
      recipientsSkipped: 0,
    });
    expect(h.findCarriers).not.toHaveBeenCalled();
  });
});

describe('DelegationNoticesService.sendRestored', () => {
  const RESTORED: RestoredDelegationNotice = {
    ...trip(),
    cancelledAt: new Date('2026-11-10T05:55:00.000Z'),
    restoredAt: new Date('2026-11-10T22:30:00.000Z'), // 23:30 Warsaw — still the 10th
    plannerName: 'Piotr Planista',
  };

  it('carrier, opiekun, planista — with the dates, the planner and the Delegation target', async () => {
    const h = build();
    const stats = await h.service.sendRestored(RESTORED, 'admin-1');
    expect(stats.mailsSent).toBe(3);
    const calls = h.enqueueDelegationRestored.mock.calls as unknown as Array<
      [string, Record<string, unknown>, Record<string, unknown>]
    >;
    expect(calls.map(([email]) => email)).toEqual(['a@trans.pl', 'op@example.com', 'plan@example.com']);
    expect(calls[0]?.[1]).toMatchObject({
      audience: 'carrier',
      cancelledOn: '10.11.2026',
      restoredOn: '10.11.2026',
      plannerName: 'Piotr Planista',
      listUrl: 'https://app.magguarantee.test/carrier/delegations',
    });
    expect(calls[2]?.[1]).toMatchObject({ audience: 'internal' });
    for (const [, , opts] of calls) {
      expect(opts).toEqual({ triggeredById: 'admin-1', target: { type: 'Delegation', key: 'd1' } });
    }
  });

  it('an unknown cancel day prints no date (cancelledOn null)', async () => {
    const h = build();
    await h.service.sendRestored({ ...RESTORED, cancelledAt: null }, 'admin-1');
    const props = (h.enqueueDelegationRestored.mock.calls[0] as unknown as [string, { cancelledOn: unknown }])[1];
    expect(props.cancelledOn).toBeNull();
  });
});
