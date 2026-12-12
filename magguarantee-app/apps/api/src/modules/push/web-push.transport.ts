// The ONE place that talks to browser push services (docs/35 decisions 20, 33).
//
// Behind the `PUSH_TRANSPORT` token: specs inject a fake
// (`testing/fake-push-transport.ts`) and never reach FCM / WNS / Mozilla /
// Apple. As a second fence the real transport refuses to send under
// `NODE_ENV=test`.
//
// Nothing here runs at import time: no env read, no `setVapidDetails` (global
// state in the library). The VAPID keys come with every call from `PushConfig`,
// so the route-discovery specs, which scan `AppModule` without instantiating
// providers, load this file harmlessly.
//
// Never logged or thrown: the endpoint (a credential: anyone holding it can
// push to that browser), the keys, the push service's response body. Errors
// carry the HTTP status, or the network error's code.

import { Injectable } from '@nestjs/common';
import { sendNotification, WebPushError } from 'web-push';

/** Where to deliver: a stored subscription. */
export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** The VAPID identity of this deployment (env, validated at boot). */
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushSendOptions {
  /** Seconds the push service keeps an undeliverable message. */
  ttlSec: number;
  urgency: 'high';
  /** RFC 8030 Topic — ≤ 32 base64url characters. */
  topic: string;
  vapid: VapidKeys;
  /** Socket timeout of the request. */
  timeoutMs: number;
}

export interface PushTransport {
  /** Resolves when the push service accepted the message (2xx); rejects with {@link PushDeliveryError}. */
  send(target: PushTarget, payload: string, options: PushSendOptions): Promise<void>;
}

/**
 * What a failed delivery means for the subscription (decision 33):
 * - `gone` — 404 / 410 (expired, unsubscribed) or 403 (subscribed under another
 *   VAPID key — FCM's answer after a key change): delete the row, no retry;
 * - `rejected` — any other 4xx: log, no retry;
 * - `retry` — 429, 5xx, no response at all (network, timeout): try again.
 */
export type PushFailureKind = 'gone' | 'rejected' | 'retry';

const GONE_STATUSES: ReadonlySet<number> = new Set([403, 404, 410]);
const TOO_MANY_REQUESTS = 429;

/** Decision 33 as a function of the push service's status (`null` — no response). */
export function classifyPushStatus(status: number | null): PushFailureKind {
  if (status === null || status === TOO_MANY_REQUESTS || status >= 500) return 'retry';
  if (GONE_STATUSES.has(status)) return 'gone';
  return 'rejected';
}

/** A delivery that did not end in 2xx. The message is fixed text plus a status or an error code. */
export class PushDeliveryError extends Error {
  readonly kind: PushFailureKind;

  constructor(
    message: string,
    /** The push service's HTTP status; `null` when there was no response. */
    readonly status: number | null,
    kind?: PushFailureKind,
  ) {
    super(message);
    this.name = 'PushDeliveryError';
    this.kind = kind ?? classifyPushStatus(status);
  }
}

/** `web-push` 3.x — one HTTPS request per call (encrypted aes128gcm payload, VAPID JWT). */
@Injectable()
export class WebPushTransport implements PushTransport {
  async send(target: PushTarget, payload: string, options: PushSendOptions): Promise<void> {
    if (process.env.NODE_ENV === 'test') {
      throw new PushDeliveryError('The real push transport is disabled under NODE_ENV=test', null, 'rejected');
    }
    try {
      await sendNotification(target, payload, {
        TTL: options.ttlSec,
        urgency: options.urgency,
        topic: options.topic,
        timeout: options.timeoutMs,
        vapidDetails: {
          subject: options.vapid.subject,
          publicKey: options.vapid.publicKey,
          privateKey: options.vapid.privateKey,
        },
      });
    } catch (err) {
      throw toDeliveryError(err);
    }
  }
}

/**
 * The library's rejection as a {@link PushDeliveryError}. `WebPushError`
 * carries the endpoint and the response body — both dropped. Anything else is
 * a request that got no response (DNS, TLS, reset, socket timeout); its
 * message can name the host or the address, so only the code survives.
 */
export function toDeliveryError(err: unknown): PushDeliveryError {
  if (err instanceof WebPushError) {
    return new PushDeliveryError(`Push service returned HTTP ${err.statusCode}`, err.statusCode);
  }
  return new PushDeliveryError(`Push service unreachable (${errorCode(err)})`, null);
}

function errorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
  }
  return err instanceof Error ? err.name : typeof err;
}
