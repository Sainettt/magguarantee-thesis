// Typed wrappers for Web Push (`/api/v1/push/*`, docs/13 §Web Push, docs/35
// stage 6). Contract: `@magguarantee/shared` → `schemas/push.ts`.
//
// Called straight from the push controller (`lib/push/pushController.ts`),
// never through `useMutation`: there is no global error toast on any of them
// (docs/14 §24 N7 — every result shows inside the bell panel). The one query,
// `GET /push/config`, carries `meta: SUPPRESS_GLOBAL_ERROR`
// (`useBrowserNotifications`).
//
// The subscription is a browser credential: never log `endpoint` or the keys.

import {
  PushConfigResponseSchema,
  PushTestResponseSchema,
  type PushConfigResponse,
  type PushTestResponse,
  type SupportedLocale,
} from '@magguarantee/shared';

import { ApiResponseError, apiJson, decodeResponse, fetchWithRefresh } from './client';

/** `POST /push/subscriptions` — exactly these fields (the body is strict: no `expirationTime`). */
export interface PushSubscribeWire {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  locale: SupportedLocale;
}

/** Ceiling on a `Retry-After` we honour, against a bogus header. */
const RETRY_AFTER_MAX_MS = 10 * 60_000;

/**
 * `Retry-After` in delta-seconds (what the api's throttler sends) as ms;
 * `null` when absent or in another form. In dev the header is not readable at
 * all (web and api are different origins and it is not CORS-exposed).
 */
export function parseRetryAfterSeconds(value: string | null): number | null {
  const trimmed = value?.trim() ?? '';
  if (!/^\d+$/.test(trimmed)) return null;
  return Math.min(Number(trimmed) * 1000, RETRY_AFTER_MAX_MS);
}

/** `429` from `POST /push/test` with the `Retry-After` the browser let us read. */
export class PushRateLimitedError extends ApiResponseError {
  readonly retryAfterMs: number | null;
  constructor(retryAfterMs: number | null) {
    super(429, 'Too Many Requests');
    this.name = 'PushRateLimitedError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** `GET /push/config` — `{ enabled: false }` without VAPID keys on the api. */
export async function getPushConfig(): Promise<PushConfigResponse> {
  const body = await apiJson<unknown>('/push/config', { method: 'GET', cache: 'no-store' });
  return PushConfigResponseSchema.parse(body);
}

/** Upsert by `endpoint`: binds this browser's subscription to the caller (decision 17). */
export async function subscribePush(body: PushSubscribeWire): Promise<void> {
  await apiJson<unknown>('/push/subscriptions', { method: 'POST', json: body });
}

/** Deletes the caller's row for `endpoint`; 204 also for a foreign / unknown one (decision 36). */
export async function unsubscribePush(endpoint: string, signal?: AbortSignal): Promise<void> {
  await apiJson<void>('/push/subscriptions', { method: 'DELETE', json: { endpoint }, signal });
}

/** One test push per subscription of the caller; `queued: 0` — none known (S14). */
export async function sendPushTest(): Promise<PushTestResponse> {
  const res = await fetchWithRefresh('/push/test', {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });
  if (res.status === 429) {
    const retryAfterMs = parseRetryAfterSeconds(res.headers.get('Retry-After'));
    res.body?.cancel().catch(() => undefined);
    throw new PushRateLimitedError(retryAfterMs);
  }
  return PushTestResponseSchema.parse(await decodeResponse<unknown>(res));
}
