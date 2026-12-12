import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import {
  DEFAULT_LOCALE,
  PUSH_NOT_CONFIGURED,
  isSupportedLocale,
  type PushConfigResponse,
  type PushSubscribeBody,
  type PushSubscriptionDto,
  type PushTestResponse,
  type PushUnsubscribeBody,
} from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { PushConfig } from './push.config';
import { endpointHost, sanitizeUserAgent } from './push-endpoint';
import { buildTestPush } from './push-message';
import { PushNotifierService } from './push-notifier.service';
import { PushRepository, type PushSubscriptionRow } from './push.repository';

/**
 * `/push/*` (docs/35 §4.4, decisions 17, 22, 34, 36, 37; docs/13 «Web Push»).
 *
 * Logs name the user, the subscription and the endpoint HOST — never the
 * endpoint URL or the keys (a subscription is a browser credential). No audit
 * rows: browser-session plumbing, like `/auth/refresh` (decision 36).
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    private readonly config: PushConfig,
    private readonly repo: PushRepository,
    private readonly notifier: PushNotifierService,
  ) {}

  /** `GET /push/config` — the VAPID public key at run time, or "off". */
  getConfig(): PushConfigResponse {
    const vapid = this.config.vapid;
    return vapid
      ? { enabled: true, vapidPublicKey: vapid.publicKey }
      : { enabled: false, vapidPublicKey: null };
  }

  /**
   * `POST /push/subscriptions` — bind this browser's subscription to the
   * caller (upsert by endpoint, decision 17), keep at most 10 per user
   * (decision 37). `rawUserAgent` is the request header (decision 34).
   *
   * @throws NotFoundException `PUSH_NOT_CONFIGURED` when push is off.
   */
  async subscribe(
    user: AuthUser,
    body: PushSubscribeBody,
    rawUserAgent: unknown,
  ): Promise<PushSubscriptionDto> {
    this._requireEnabled();
    const { row, evicted } = await this.repo.upsertForUser({
      userId: user.sub,
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      locale: body.locale,
      userAgent: sanitizeUserAgent(rawUserAgent),
      now: new Date(),
    });
    this.logger.log({
      msg: 'push subscription bound',
      userId: user.sub,
      subscriptionId: row.id,
      endpointHost: endpointHost(body.endpoint),
      locale: body.locale,
      evicted,
    });
    return toDto(row);
  }

  /**
   * `DELETE /push/subscriptions` — sign-out of this browser. Only the
   * caller's own row; someone else's or a missing one is a silent no-op
   * (decision 36: always 204, nothing to probe). Works with push off too.
   */
  async unsubscribe(user: AuthUser, body: PushUnsubscribeBody): Promise<void> {
    const removed = await this.repo.deleteOwn(user.sub, body.endpoint);
    this.logger.log({
      msg: 'push subscription removed by its owner',
      userId: user.sub,
      endpointHost: endpointHost(body.endpoint),
      removed,
    });
  }

  /**
   * `POST /push/test` — «Wyślij test» (decision 22): one test push to every
   * subscription of the caller, each in its own language. Only queues.
   *
   * @throws NotFoundException `PUSH_NOT_CONFIGURED` when push is off.
   */
  async sendTest(user: AuthUser): Promise<PushTestResponse> {
    this._requireEnabled();
    const subscriptions = await this.repo.listForUser(user.sub);
    await this.notifier.enqueueSends(
      subscriptions.map((s) => ({ subscriptionId: s.id, payload: buildTestPush(user.role, s.locale) })),
    );
    this.logger.log({ msg: 'push test queued', userId: user.sub, queued: subscriptions.length });
    return { queued: subscriptions.length };
  }

  private _requireEnabled(): void {
    if (!this.config.enabled) {
      throw new NotFoundException({
        message: 'Powiadomienia push nie są skonfigurowane.',
        extensions: { code: PUSH_NOT_CONFIGURED },
      });
    }
  }
}

function toDto(row: PushSubscriptionRow): PushSubscriptionDto {
  return {
    id: row.id,
    locale: isSupportedLocale(row.locale) ? row.locale : DEFAULT_LOCALE,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    lastSuccessAt: row.lastSuccessAt ? row.lastSuccessAt.toISOString() : null,
  };
}
