import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { JobsOptions, Queue } from 'bullmq';

import type { PushNotificationPayload } from '@magguarantee/shared';

import { QUEUE_PUSH_SEND } from '../jobs/queue-names';
import { PushConfig } from './push.config';
import {
  PUSH_FANOUT_DELAY_MS,
  PUSH_JOB,
  PUSH_JOB_ATTEMPTS,
  PUSH_JOB_BACKOFF_MS,
  type PushDelegationEvent,
} from './push.constants';

/** `fanout` job: one wyjazd event. The worker re-reads everything else. */
export interface PushFanoutJobData {
  event: PushDelegationEvent;
  delegationId: string;
}

/** `send` job: one subscription, the rendered payload. Never the endpoint or the keys. */
export interface PushSendJobData {
  subscriptionId: string;
  payload: PushNotificationPayload;
}

export type PushJobData = PushFanoutJobData | PushSendJobData;

/** One `send` job to enqueue. `jobId` — dedupe (a retried fan-out must not double a push). */
export interface PushSendRequest extends PushSendJobData {
  jobId?: string;
}

const RETRY_POLICY: Pick<JobsOptions, 'attempts' | 'backoff'> = {
  attempts: PUSH_JOB_ATTEMPTS,
  backoff: { type: 'exponential', delay: PUSH_JOB_BACKOFF_MS },
};

/**
 * Stable id of a fan-out job, `-`-separated (BullMQ rejects `:` in custom ids).
 * - announced: `push-announced-<delegationId>` — one `add()` per wyjazd.
 * - ready: `push-ready-<delegationId>-<readyAt ms>` — `gotowy` can come back
 *   after a rollback; without the stamp the retained job of the first flip
 *   (kept 7 days, `job-retention.ts`) would swallow the second.
 */
export function fanoutJobId(event: PushDelegationEvent, delegationId: string, readyAt?: Date): string {
  return event === 'ready' && readyAt
    ? `push-${event}-${delegationId}-${readyAt.getTime()}`
    : `push-${event}-${delegationId}`;
}

/**
 * Producer of the `push-send` queue (docs/35 decisions 20, 35).
 *
 * The wyjazd hooks (`notifyAnnounced` / `notifyReady`) are fire-and-forget:
 * they never throw and never wait for delivery — a Redis hiccup must not break
 * or delay `add()` / `markReady()`. `enqueueSends` is the inner step (the
 * fan-out worker and `POST /push/test`) and does throw.
 *
 * Push off (no VAPID) → the hooks enqueue nothing.
 */
@Injectable()
export class PushNotifierService {
  private readonly logger = new Logger(PushNotifierService.name);

  constructor(
    @InjectQueue(QUEUE_PUSH_SEND) private readonly queue: Queue<PushJobData>,
    private readonly config: PushConfig,
  ) {}

  /** `DelegationsService.add` — a new `zgloszony` wyjazd → eksport. */
  notifyAnnounced(delegationId: string): Promise<void> {
    return this._enqueueFanout('announced', delegationId);
  }

  /** `DelegationsService.markReady` without rollback — `gotowy` → weryfikator. */
  notifyReady(delegationId: string, readyAt: Date): Promise<void> {
    return this._enqueueFanout('ready', delegationId, readyAt);
  }

  /** One `send` job per request. Throws when the queue does. */
  async enqueueSends(sends: readonly PushSendRequest[]): Promise<void> {
    if (sends.length === 0) return;
    await this.queue.addBulk(
      sends.map(({ jobId, subscriptionId, payload }) => ({
        name: PUSH_JOB.send,
        data: { subscriptionId, payload },
        opts: { ...RETRY_POLICY, ...(jobId ? { jobId } : {}) },
      })),
    );
  }

  private async _enqueueFanout(
    event: PushDelegationEvent,
    delegationId: string,
    readyAt?: Date,
  ): Promise<void> {
    if (!this.config.enabled) return;
    const jobId = fanoutJobId(event, delegationId, readyAt);
    try {
      await this.queue.add(
        PUSH_JOB.fanout,
        { event, delegationId },
        {
          ...RETRY_POLICY,
          jobId,
          // The `@Audit()` transaction of add() / markReady() must commit before
          // the worker reads the wyjazd — see the constant.
          delay: PUSH_FANOUT_DELAY_MS,
        },
      );
      this.logger.log({ msg: 'push fan-out enqueued', event, delegationId, jobId });
    } catch (err) {
      this.logger.warn({
        msg: 'push fan-out enqueue failed (non-fatal)',
        event,
        delegationId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
