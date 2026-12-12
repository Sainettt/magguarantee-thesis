import { Inject, Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue, UnrecoverableError } from 'bullmq';

import { effectivePermissions } from '../../common/authz/effective-permissions';
import { ConnectionErrorReporter } from '../../common/ops-alert/connection-error-reporter';
import { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import { summarizeJobFailure } from '../jobs/job-failure';
import { QUEUE_PUSH_SEND } from '../jobs/queue-names';
import { PushConfig } from './push.config';
import {
  PUSH_EVENT_ROLES,
  PUSH_EVENT_STATUS,
  PUSH_JOB,
  PUSH_REQUEST_TIMEOUT_MS,
  PUSH_TRANSPORT,
  PUSH_TTL_SEC,
  PUSH_URGENCY,
  PUSH_WORKER_CONCURRENCY,
} from './push.constants';
import { endpointHost } from './push-endpoint';
import { buildDelegationPush, pushTopicFor } from './push-message';
import {
  PushNotifierService,
  type PushFanoutJobData,
  type PushJobData,
  type PushSendJobData,
} from './push-notifier.service';
import { PushRepository, type PushDeliveryRow } from './push.repository';
import { PushDeliveryError, type PushTransport, type VapidKeys } from './web-push.transport';

/**
 * Ends a `send` job without a retry when the processor has ALREADY logged the
 * outcome (subscription gone / rejected) — the `failed` listener then adds no
 * second line. Keeps the name `UnrecoverableError`: BullMQ (`instanceof` or
 * name) and `isFinalFailure` (name) both treat it as final.
 */
export class PushSettledError extends UnrecoverableError {
  constructor(message: string) {
    super(message);
    this.name = 'UnrecoverableError';
  }
}

function isFanoutJob(job: Job<PushJobData>): job is Job<PushFanoutJobData> {
  return job.name === PUSH_JOB.fanout && 'delegationId' in job.data;
}

function isSendJob(job: Job<PushJobData>): job is Job<PushSendJobData> {
  return job.name === PUSH_JOB.send && 'subscriptionId' in job.data;
}

/**
 * In-process worker of the `push-send` queue (docs/35 decisions 20, 32, 33, 35).
 *
 * `fanout` (one per wyjazd event, enqueued ~5 s after the request):
 *   re-read the wyjazd → skip when deleted or no longer in the event's status
 *   → recipients = subscriptions of active, not deleted users of the event's
 *   role who hold the effective `push.subscribe` NOW → one `send` job per
 *   subscription, text rendered in that subscription's language.
 *
 * `send` (one per subscription): re-read the row (gone — signed out,
 *   deactivated, evicted — → done) → one request to the push service.
 *   2xx → `lastSuccessAt`; 404 / 410 / 403 → delete the row, no retry; other
 *   4xx → no retry; 429 / 5xx / network → BullMQ retries (3 attempts in total).
 *
 * Push off (no VAPID) → every job completes as a no-op.
 *
 * Failure visibility: one log line per failed attempt. A final failure is
 * log-only (WARN) — a push that did not arrive is not an outage of this
 * service (decision 20). The Redis connection reporters on the worker and the
 * queue alert as for every queue.
 */
@Processor(QUEUE_PUSH_SEND, { concurrency: PUSH_WORKER_CONCURRENCY })
export class PushProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(PushProcessor.name);
  private readonly workerErrors: ConnectionErrorReporter;
  private readonly queueErrors: ConnectionErrorReporter;

  constructor(
    private readonly config: PushConfig,
    private readonly repo: PushRepository,
    private readonly notifier: PushNotifierService,
    @Inject(PUSH_TRANSPORT) private readonly transport: PushTransport,
    alerts: OpsAlertService,
    @InjectQueue(QUEUE_PUSH_SEND) private readonly queue: Queue<PushJobData>,
  ) {
    super();
    this.workerErrors = new ConnectionErrorReporter(this.logger, `worker:${QUEUE_PUSH_SEND}`, alerts);
    this.queueErrors = new ConnectionErrorReporter(this.logger, `queue:${QUEUE_PUSH_SEND}`, alerts);
  }

  onModuleInit(): void {
    this.queue.on('error', (err: unknown) => this.queueErrors.report(err));
  }

  async process(job: Job<PushJobData>): Promise<void> {
    const vapid = this.config.vapid;
    if (!vapid) {
      this.logger.log({ msg: 'push: VAPID keys unset, skipping (no-op)', jobId: job.id, jobName: job.name });
      return;
    }
    if (isFanoutJob(job)) return this._fanout(job);
    if (isSendJob(job)) return this._send(job, vapid);
    throw new UnrecoverableError(`Unknown push job "${job.name}"`);
  }

  // ── fan-out ───────────────────────────────────────────

  private async _fanout(job: Job<PushFanoutJobData>): Promise<void> {
    const { event, delegationId } = job.data;
    const delegation = await this.repo.findDelegation(delegationId);
    if (!delegation) {
      this.logger.log({ msg: 'push fan-out: wyjazd gone, skipping', event, delegationId });
      return;
    }
    if (delegation.status !== PUSH_EVENT_STATUS[event]) {
      this.logger.log({
        msg: 'push fan-out: wyjazd moved on, skipping',
        event,
        delegationId,
        status: delegation.status,
      });
      return;
    }
    const candidates = await this.repo.findRecipients(PUSH_EVENT_ROLES[event]);
    const recipients = candidates.filter((c) => effectivePermissions(c.user).has('push.subscribe'));
    await this.notifier.enqueueSends(
      recipients.map((r) => ({
        // `<fan-out job id>-<subscription id>`: a retried fan-out re-adds the same ids, BullMQ keeps one.
        jobId: `${job.id ?? `push-${event}-${delegationId}`}-${r.id}`,
        subscriptionId: r.id,
        payload: buildDelegationPush(event, delegation, r.locale),
      })),
    );
    this.logger.log({
      msg: 'push fan-out done',
      event,
      delegationId,
      sends: recipients.length,
      withoutPermission: candidates.length - recipients.length,
    });
  }

  // ── send ──────────────────────────────────────────────

  private async _send(job: Job<PushSendJobData>, vapid: VapidKeys): Promise<void> {
    const { subscriptionId, payload } = job.data;
    const sub = await this.repo.findForDelivery(subscriptionId);
    if (!sub) {
      this.logger.log({ msg: 'push send: subscription gone, skipping', subscriptionId, jobId: job.id });
      return;
    }
    try {
      await this.transport.send(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        {
          ttlSec: PUSH_TTL_SEC,
          urgency: PUSH_URGENCY,
          topic: pushTopicFor(payload.tag),
          vapid,
          timeoutMs: PUSH_REQUEST_TIMEOUT_MS,
        },
      );
    } catch (err) {
      return this._onSendError(err, sub, job);
    }
    await this.repo.markDelivered(sub.id, new Date());
    this.logger.log({ msg: 'push delivered', ...this._who(sub), jobId: job.id });
  }

  /** Decision 33. Always throws: BullMQ retries a plain error, never an `UnrecoverableError`. */
  private async _onSendError(err: unknown, sub: PushDeliveryRow, job: Job<PushSendJobData>): Promise<never> {
    if (!(err instanceof PushDeliveryError) || err.kind === 'retry') throw err;
    if (err.kind === 'gone') {
      const removed = await this.repo.deleteById(sub.id);
      this.logger.log({
        msg: 'push subscription gone at the push service — removed',
        ...this._who(sub),
        status: err.status,
        removed,
        jobId: job.id,
      });
      throw new PushSettledError(`${err.message} (subscription removed)`);
    }
    this.logger.warn({ msg: 'push rejected by the push service', ...this._who(sub), status: err.status, jobId: job.id });
    throw new PushSettledError(err.message);
  }

  /** Who a delivery log line is about — the endpoint HOST only, never the URL or the keys. */
  private _who(sub: PushDeliveryRow): { userId: string; subscriptionId: string; endpointHost: string } {
    return { userId: sub.userId, subscriptionId: sub.id, endpointHost: endpointHost(sub.endpoint) };
  }

  // ── worker events ─────────────────────────────────────

  @OnWorkerEvent('failed')
  onFailed(job: Job<PushJobData> | undefined, err: Error): void {
    // Gone / rejected: `_onSendError` already wrote the one line, with userId and host.
    if (err instanceof PushSettledError) return;
    const summary = summarizeJobFailure(QUEUE_PUSH_SEND, job, err);
    const line = {
      ...summary,
      subscriptionId: job && isSendJob(job) ? job.data.subscriptionId : undefined,
      delegationId: job && isFanoutJob(job) ? job.data.delegationId : undefined,
      status: err instanceof PushDeliveryError ? err.status : undefined,
    };
    if (!summary.final) {
      this.logger.warn({ msg: 'push job attempt failed, will retry', ...line });
      return;
    }
    // Log-only on purpose (decision 20): no ops alert for an undelivered push.
    this.logger.warn({ msg: 'push job failed permanently', ...line });
  }

  @OnWorkerEvent('error')
  onWorkerError(err: Error): void {
    this.workerErrors.report(err);
  }
}
