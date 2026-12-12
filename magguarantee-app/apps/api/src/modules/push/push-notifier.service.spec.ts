// Producer of the `push-send` queue (docs/35 decisions 20, 35).
//  - fan-out: stable `-`-separated jobId (+ readyAt ms for `ready`), ~5 s delay,
//    3 attempts with exponential backoff;
//  - push off → nothing enqueued; an enqueue failure never throws;
//  - send jobs: subscription id + payload only, optional dedupe id.

import type { Queue } from 'bullmq';

import type { PushConfig } from './push.config';
import { PUSH_FANOUT_DELAY_MS, PUSH_JOB } from './push.constants';
import { PushNotifierService, fanoutJobId, type PushJobData } from './push-notifier.service';

const DELEGATION = '7d3f0c1e-2b4a-4c5d-9e8f-0a1b2c3d4e5f';
const PAYLOAD = { title: 't', body: 'b', url: '/eksport', tag: 'push-test' };

function harness(opts: { enabled?: boolean; addFails?: boolean } = {}) {
  const add = jest.fn(async () => {
    if (opts.addFails) throw new Error('redis down');
    return { id: 'job' };
  });
  const addBulk = jest.fn(async () => []);
  const queue = { add, addBulk } as unknown as Queue<PushJobData>;
  const config = { enabled: opts.enabled ?? true } as unknown as PushConfig;
  return { notifier: new PushNotifierService(queue, config), add, addBulk };
}

describe('fanoutJobId', () => {
  it('announced: push-announced-<id>', () => {
    expect(fanoutJobId('announced', DELEGATION)).toBe(`push-announced-${DELEGATION}`);
  });

  it('ready: push-ready-<id>-<readyAt ms> — a re-flip after a rollback is a new job', () => {
    const first = fanoutJobId('ready', DELEGATION, new Date(1_700_000_000_000));
    const second = fanoutJobId('ready', DELEGATION, new Date(1_700_000_360_000));
    expect(first).toBe(`push-ready-${DELEGATION}-1700000000000`);
    expect(second).not.toBe(first);
  });

  it('never contains ":" (BullMQ refuses it in custom ids)', () => {
    expect(fanoutJobId('ready', DELEGATION, new Date())).not.toContain(':');
  });
});

describe('PushNotifierService — wyjazd hooks', () => {
  it('notifyAnnounced: a delayed fan-out with the locked retry policy', async () => {
    const h = harness();

    await h.notifier.notifyAnnounced(DELEGATION);

    expect(h.add).toHaveBeenCalledWith(
      PUSH_JOB.fanout,
      { event: 'announced', delegationId: DELEGATION },
      {
        jobId: `push-announced-${DELEGATION}`,
        delay: PUSH_FANOUT_DELAY_MS,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
      },
    );
    expect(PUSH_FANOUT_DELAY_MS).toBe(5_000);
  });

  it('notifyReady: the readyAt discriminator in the job id', async () => {
    const h = harness();
    const readyAt = new Date('2026-11-12T10:00:00.000Z');

    await h.notifier.notifyReady(DELEGATION, readyAt);

    expect(h.add).toHaveBeenCalledWith(
      PUSH_JOB.fanout,
      { event: 'ready', delegationId: DELEGATION },
      expect.objectContaining({ jobId: `push-ready-${DELEGATION}-${readyAt.getTime()}` }),
    );
  });

  it('push off (no VAPID) → nothing is enqueued', async () => {
    const h = harness({ enabled: false });

    await h.notifier.notifyAnnounced(DELEGATION);
    await h.notifier.notifyReady(DELEGATION, new Date());

    expect(h.add).not.toHaveBeenCalled();
  });

  it('an enqueue failure never throws (it must not break add() / markReady())', async () => {
    const h = harness({ addFails: true });

    await expect(h.notifier.notifyAnnounced(DELEGATION)).resolves.toBeUndefined();
    await expect(h.notifier.notifyReady(DELEGATION, new Date())).resolves.toBeUndefined();
  });
});

describe('PushNotifierService.enqueueSends', () => {
  it('one send job per request: subscription id + payload, retry policy, optional dedupe id', async () => {
    const h = harness();

    await h.notifier.enqueueSends([
      { subscriptionId: 's-1', payload: PAYLOAD, jobId: 'push-announced-d-s-1' },
      { subscriptionId: 's-2', payload: PAYLOAD },
    ]);

    expect(h.addBulk).toHaveBeenCalledWith([
      {
        name: PUSH_JOB.send,
        data: { subscriptionId: 's-1', payload: PAYLOAD },
        opts: { attempts: 3, backoff: { type: 'exponential', delay: 5_000 }, jobId: 'push-announced-d-s-1' },
      },
      {
        name: PUSH_JOB.send,
        data: { subscriptionId: 's-2', payload: PAYLOAD },
        opts: { attempts: 3, backoff: { type: 'exponential', delay: 5_000 } },
      },
    ]);
  });

  it('nothing to send → no Redis call', async () => {
    const h = harness();
    await h.notifier.enqueueSends([]);
    expect(h.addBulk).not.toHaveBeenCalled();
  });

  it('propagates a queue failure (the fan-out retries, the test route answers 5xx)', async () => {
    const h = harness();
    h.addBulk.mockRejectedValueOnce(new Error('redis down'));
    await expect(h.notifier.enqueueSends([{ subscriptionId: 's-1', payload: PAYLOAD }])).rejects.toThrow('redis down');
  });
});
