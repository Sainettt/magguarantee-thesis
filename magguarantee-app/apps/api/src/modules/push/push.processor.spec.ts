// In-process worker of `push-send` (docs/35 decisions 20, 32, 33, 35).
//  fan-out: re-read the wyjazd, skip when gone / moved on, recipients by role
//           + effective `push.subscribe`, one send per subscription in its
//           language, dedupe ids;
//  send:    re-read the row, one request, decision 33 on the answer;
//  events:  WARN per retry, WARN (no ops alert) when final, silence for
//           outcomes the processor already logged.
// The transport is the fake — nothing reaches a push service.

import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job, type Queue } from 'bullmq';

import type { Permission, Role } from '@magguarantee/shared';

import type { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import type { PushConfig } from './push.config';
import { PUSH_JOB } from './push.constants';
import { pushTopicFor } from './push-message';
import type { PushFanoutJobData, PushJobData, PushNotifierService, PushSendJobData } from './push-notifier.service';
import { PushProcessor, PushSettledError } from './push.processor';
import type { PushDelegationRow, PushDeliveryRow, PushRecipientRow, PushRepository } from './push.repository';
import { FakePushTransport, type FakePushOutcome } from './testing/fake-push-transport';
import { PushDeliveryError, type VapidKeys } from './web-push.transport';

const VAPID: VapidKeys = { publicKey: 'BPub', privateKey: 'priv', subject: 'mailto:no-reply@example.com' };
const DELEGATION_ID = '7d3f0c1e-2b4a-4c5d-9e8f-0a1b2c3d4e5f';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/cXk1:APA91bH-secret-token';

function delegationRow(status: string): PushDelegationRow {
  return {
    id: DELEGATION_ID,
    status,
    departureAt: new Date('2026-11-14T07:30:00.000Z'),
    vehicle: { plateNumber: 'WGM 1234', sideNumber: '117' },
    carrier: { name: 'Trans-Kowalski', login: 'tk' },
  };
}

function recipient(
  id: string,
  role: Role,
  locale: string,
  overrides: { lider?: boolean; extra?: Permission[]; denied?: Permission[] } = {},
): PushRecipientRow {
  return {
    id,
    locale,
    user: {
      id: `u-${id}`,
      role,
      lider: overrides.lider ?? false,
      extraPermissions: overrides.extra ?? [],
      deniedPermissions: overrides.denied ?? [],
    },
  };
}

const DELIVERY: PushDeliveryRow = {
  id: 'sub-1',
  userId: 'u-1',
  endpoint: ENDPOINT,
  p256dh: 'BP256dhKeySecretish',
  auth: 'authSecretish',
};

function harness(
  opts: {
    vapid?: VapidKeys | null;
    delegation?: PushDelegationRow | null;
    recipients?: PushRecipientRow[];
    delivery?: PushDeliveryRow | null;
    outcomes?: FakePushOutcome[];
  } = {},
) {
  const config = { vapid: opts.vapid === undefined ? VAPID : opts.vapid } as unknown as PushConfig;
  const repo = {
    findDelegation: jest.fn(async () => (opts.delegation === undefined ? delegationRow('zgloszony') : opts.delegation)),
    findRecipients: jest.fn(async () => opts.recipients ?? []),
    findForDelivery: jest.fn(async () => (opts.delivery === undefined ? DELIVERY : opts.delivery)),
    deleteById: jest.fn(async () => 1),
    markDelivered: jest.fn(async () => undefined),
  };
  const enqueueSends = jest.fn(async () => undefined);
  const notifier = { enqueueSends } as unknown as PushNotifierService;
  const transport = new FakePushTransport().willRespond(...(opts.outcomes ?? []));
  const alerts = { send: jest.fn(async () => 'log-only' as const) };
  const queue = { on: jest.fn() } as unknown as Queue<PushJobData>;
  const processor = new PushProcessor(
    config,
    repo as unknown as PushRepository,
    notifier,
    transport,
    alerts as unknown as OpsAlertService,
    queue,
  );
  return { processor, repo, enqueueSends, transport, alerts, queue };
}

function fanoutJob(event: PushFanoutJobData['event'], id = `push-${event}-${DELEGATION_ID}`): Job<PushJobData> {
  return {
    id,
    name: PUSH_JOB.fanout,
    data: { event, delegationId: DELEGATION_ID },
    attemptsMade: 0,
    opts: { attempts: 3 },
  } as unknown as Job<PushJobData>;
}

const PAYLOAD = { title: 'Nowy wyjazd do akceptacji', body: 'WGM 1234 · TK · plan 14.11 08:30', url: '/eksport/delegations?open=x', tag: `delegation-${DELEGATION_ID}` };

function sendJob(state: { attemptsMade?: number; attempts?: number } = {}): Job<PushJobData> {
  return {
    id: 'job-send-1',
    name: PUSH_JOB.send,
    data: { subscriptionId: 'sub-1', payload: PAYLOAD } satisfies PushSendJobData,
    attemptsMade: state.attemptsMade ?? 0,
    opts: { attempts: state.attempts ?? 3 },
  } as unknown as Job<PushJobData>;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('PushProcessor — push off', () => {
  it('every job is a no-op without VAPID keys', async () => {
    const h = harness({ vapid: null });

    await h.processor.process(fanoutJob('announced'));
    await h.processor.process(sendJob());

    expect(h.repo.findDelegation).not.toHaveBeenCalled();
    expect(h.repo.findForDelivery).not.toHaveBeenCalled();
    expect(h.transport.sent).toEqual([]);
  });
});

describe('PushProcessor — fan-out', () => {
  it('a deleted wyjazd → skipped, no recipients read', async () => {
    const h = harness({ delegation: null });

    await h.processor.process(fanoutJob('announced'));

    expect(h.repo.findRecipients).not.toHaveBeenCalled();
    expect(h.enqueueSends).not.toHaveBeenCalled();
  });

  it.each<[PushFanoutJobData['event'], string]>([
    ['announced', 'gotowy'],
    ['announced', 'anulowany'],
    ['ready', 'zgloszony'],
    ['ready', 'w_trasie'],
  ])('%s with the wyjazd already %s → skipped', async (event, status) => {
    const h = harness({ delegation: delegationRow(status) });

    await h.processor.process(fanoutJob(event));

    expect(h.repo.findRecipients).not.toHaveBeenCalled();
    expect(h.enqueueSends).not.toHaveBeenCalled();
  });

  it('announced: eksport recipients with the effective right, one send each, in its language, dedupe ids', async () => {
    const h = harness({
      delegation: delegationRow('zgloszony'),
      recipients: [
        recipient('s-pl', 'eksport', 'pl'),
        recipient('s-en', 'eksport', 'en', { lider: true }),
        // B6 denial — the row stays, the push does not go (decision 32).
        recipient('s-denied', 'eksport', 'pl', { denied: ['push.subscribe'] }),
      ],
    });

    await h.processor.process(fanoutJob('announced'));

    expect(h.repo.findRecipients).toHaveBeenCalledWith(['eksport']);
    expect(h.enqueueSends).toHaveBeenCalledTimes(1);
    expect(h.enqueueSends).toHaveBeenCalledWith([
      {
        jobId: `push-announced-${DELEGATION_ID}-s-pl`,
        subscriptionId: 's-pl',
        payload: {
          title: 'Nowy wyjazd do akceptacji',
          body: 'WGM 1234 · Trans-Kowalski · plan 14.11 08:30',
          url: `/eksport/delegations?open=${DELEGATION_ID}`,
          tag: `delegation-${DELEGATION_ID}`,
        },
      },
      {
        jobId: `push-announced-${DELEGATION_ID}-s-en`,
        subscriptionId: 's-en',
        payload: expect.objectContaining({ title: 'New trip awaiting approval' }),
      },
    ]);
  });

  it('ready: weryfikator recipients, the weryfikator board', async () => {
    const h = harness({
      delegation: delegationRow('gotowy'),
      recipients: [recipient('s-1', 'weryfikator', 'pl')],
    });

    await h.processor.process(fanoutJob('ready', `push-ready-${DELEGATION_ID}-1700000000000`));

    expect(h.repo.findRecipients).toHaveBeenCalledWith(['weryfikator']);
    expect(h.enqueueSends).toHaveBeenCalledWith([
      expect.objectContaining({
        jobId: `push-ready-${DELEGATION_ID}-1700000000000-s-1`,
        payload: expect.objectContaining({
          title: 'Wyjazd gotowy — oznacz W trasie',
          url: `/weryfikator/delegations?open=${DELEGATION_ID}`,
        }),
      }),
    ]);
  });

  it('a row of a role without the right by role is never sent to, even with a stored grant', async () => {
    // The DB filter is by role; this pins the JS gate on its own.
    const h = harness({
      delegation: delegationRow('zgloszony'),
      recipients: [recipient('s-admin', 'admin', 'pl', { extra: ['push.subscribe'] })],
    });

    await h.processor.process(fanoutJob('announced'));

    expect(h.enqueueSends).toHaveBeenCalledWith([]);
  });

  it('an enqueue failure fails the fan-out (BullMQ retries it; the dedupe ids prevent doubles)', async () => {
    const h = harness({ delegation: delegationRow('zgloszony'), recipients: [recipient('s-1', 'eksport', 'pl')] });
    h.enqueueSends.mockRejectedValueOnce(new Error('redis down'));

    await expect(h.processor.process(fanoutJob('announced'))).rejects.toThrow('redis down');
  });
});

describe('PushProcessor — send', () => {
  it('the row is gone (signed out, deactivated, evicted) → nothing is sent', async () => {
    const h = harness({ delivery: null });

    await h.processor.process(sendJob());

    expect(h.transport.sent).toEqual([]);
    expect(h.repo.markDelivered).not.toHaveBeenCalled();
  });

  it('2xx: one request with TTL 24 h, urgency high, the hashed topic, the VAPID keys; lastSuccessAt stamped', async () => {
    const h = harness();

    await h.processor.process(sendJob());

    expect(h.transport.sent).toHaveLength(1);
    const [sent] = h.transport.sent;
    expect(sent?.target).toEqual({ endpoint: ENDPOINT, keys: { p256dh: DELIVERY.p256dh, auth: DELIVERY.auth } });
    expect(JSON.parse(sent?.payload ?? '{}')).toEqual(PAYLOAD);
    expect(sent?.options).toEqual({
      ttlSec: 86_400,
      urgency: 'high',
      topic: pushTopicFor(PAYLOAD.tag),
      vapid: VAPID,
      timeoutMs: 10_000,
    });
    expect(h.repo.markDelivered).toHaveBeenCalledWith('sub-1', expect.any(Date));
    expect(h.repo.deleteById).not.toHaveBeenCalled();
  });

  it.each([404, 410, 403])('%i → the row is deleted and the job ends without a retry', async (status) => {
    const h = harness({ outcomes: [status] });

    const err: unknown = await h.processor.process(sendJob()).catch((e: unknown) => e);

    expect(h.repo.deleteById).toHaveBeenCalledWith('sub-1');
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect(err).toBeInstanceOf(PushSettledError);
    expect((err as Error).name).toBe('UnrecoverableError');
    expect(h.repo.markDelivered).not.toHaveBeenCalled();
  });

  it.each([400, 401, 413])('%i → no retry, the row stays', async (status) => {
    const h = harness({ outcomes: [status] });

    const err: unknown = await h.processor.process(sendJob()).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UnrecoverableError);
    expect(h.repo.deleteById).not.toHaveBeenCalled();
  });

  it.each<FakePushOutcome>([429, 500, 503, 'network'])('%s → thrown as is, BullMQ retries; the row stays', async (outcome) => {
    const h = harness({ outcomes: [outcome] });

    const err: unknown = await h.processor.process(sendJob()).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PushDeliveryError);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
    expect(h.repo.deleteById).not.toHaveBeenCalled();
    expect(h.repo.markDelivered).not.toHaveBeenCalled();
  });

  it('an unknown job name is unrecoverable', async () => {
    const h = harness();
    const job = { id: 'x', name: 'mystery', data: {}, attemptsMade: 0, opts: { attempts: 3 } } as unknown as Job<PushJobData>;

    await expect(h.processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('log lines carry userId, subscriptionId and the endpoint HOST — never the endpoint or the keys', async () => {
    const lines: unknown[] = [];
    const capture = (line: unknown): void => {
      lines.push(line);
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(capture);

    await harness().processor.process(sendJob());
    await harness({ outcomes: [410] }).processor.process(sendJob()).catch(() => undefined);
    await harness({ outcomes: [400] }).processor.process(sendJob()).catch(() => undefined);

    const text = JSON.stringify(lines);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(text).toContain('"endpointHost":"fcm.googleapis.com"');
    expect(text).toContain('"userId":"u-1"');
    expect(text).toContain('"subscriptionId":"sub-1"');
    expect(text).not.toContain('secret-token');
    expect(text).not.toContain(DELIVERY.p256dh);
    expect(text).not.toContain(DELIVERY.auth);
  });
});

describe('PushProcessor — worker events', () => {
  it('a failed attempt with retries left → one WARN, no ops alert', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = harness();

    h.processor.onFailed(sendJob({ attemptsMade: 1, attempts: 3 }), new PushDeliveryError('Push service returned HTTP 503', 503));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({
      msg: 'push job attempt failed, will retry',
      final: false,
      subscriptionId: 'sub-1',
      status: 503,
    });
    expect(h.alerts.send).not.toHaveBeenCalled();
  });

  it('the last attempt → WARN "failed permanently", still no ops alert (decision 20)', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h = harness();

    h.processor.onFailed(sendJob({ attemptsMade: 3, attempts: 3 }), new PushDeliveryError('Push service returned HTTP 503', 503));

    expect(warn.mock.calls[0]?.[0]).toMatchObject({ msg: 'push job failed permanently', final: true });
    expect(error).not.toHaveBeenCalled();
    expect(h.alerts.send).not.toHaveBeenCalled();
  });

  it('an outcome the processor already logged (gone / rejected) adds no line', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const h = harness();

    h.processor.onFailed(sendJob(), new PushSettledError('Push service returned HTTP 410 (subscription removed)'));

    expect(warn).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('a failed fan-out names the wyjazd', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    harness().processor.onFailed(fanoutJob('announced'), new Error('db down'));

    expect(warn.mock.calls[0]?.[0]).toMatchObject({ delegationId: DELEGATION_ID });
  });

  it('attaches the queue error listener on init; worker errors go to the connection reporter', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h = harness();

    h.processor.onModuleInit();
    h.processor.onWorkerError(new Error('ECONNREFUSED'));

    expect((h.queue.on as jest.Mock).mock.calls[0]?.[0]).toBe('error');
    expect(error.mock.calls[0]?.[0]).toMatchObject({ msg: 'connection error', source: 'worker:push-send' });
  });
});
