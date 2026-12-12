// docs/13 §Web Push — the web wrappers: exact request bodies (the subscribe
// body is strict), the 429 `Retry-After` reading of `POST /push/test`, and the
// RFC 7807 code of `404 PUSH_NOT_CONFIGURED`.

import { PUSH_NOT_CONFIGURED } from '@magguarantee/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiResponseError } from './client';
import {
  PushRateLimitedError,
  getPushConfig,
  parseRetryAfterSeconds,
  sendPushTest,
  subscribePush,
  unsubscribePush,
} from './push';

type FetchArgs = [input: string, init: RequestInit];
let calls: FetchArgs[] = [];
let respond: () => Response = () => new Response(null, { status: 204 });

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', (input: string, init: RequestInit) => {
    calls.push([input, init]);
    return Promise.resolve(respond());
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const BODY = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  keys: { p256dh: 'P', auth: 'A' },
  locale: 'en' as const,
};

describe('parseRetryAfterSeconds', () => {
  it.each([
    ['17', 17_000],
    [' 5 ', 5_000],
    ['0', 0],
    ['99999', 600_000],
  ] as const)('%s → %s ms', (value, ms) => {
    expect(parseRetryAfterSeconds(value)).toBe(ms);
  });

  it.each([null, '', 'soon', '-5', '1.5', 'Tue, 10 Nov 2026 10:00:00 GMT'])('%s → null', (value) => {
    expect(parseRetryAfterSeconds(value)).toBeNull();
  });
});

describe('push api wrappers', () => {
  it('getPushConfig parses both shapes', async () => {
    respond = () => json(200, { enabled: true, vapidPublicKey: 'BKey' });
    expect(await getPushConfig()).toEqual({ enabled: true, vapidPublicKey: 'BKey' });
    respond = () => json(200, { enabled: false, vapidPublicKey: null });
    expect(await getPushConfig()).toEqual({ enabled: false, vapidPublicKey: null });
    expect(calls[0]?.[0]).toMatch(/\/api\/v1\/push\/config$/);
  });

  it('getPushConfig rejects a malformed answer (→ S1)', async () => {
    respond = () => json(200, { enabled: true, vapidPublicKey: null });
    await expect(getPushConfig()).rejects.toThrow();
  });

  it('subscribePush posts exactly the body', async () => {
    respond = () => json(200, { id: 'x' });
    await subscribePush(BODY);
    const [url, init] = calls[0]!;
    expect(url).toMatch(/\/api\/v1\/push\/subscriptions$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(BODY);
  });

  it('unsubscribePush sends DELETE { endpoint } with the abort signal', async () => {
    const controller = new AbortController();
    await unsubscribePush(BODY.endpoint, controller.signal);
    const [url, init] = calls[0]!;
    expect(url).toMatch(/\/api\/v1\/push\/subscriptions$/);
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(init.body as string)).toEqual({ endpoint: BODY.endpoint });
    expect(init.signal).toBe(controller.signal);
  });

  it('sendPushTest → { queued }', async () => {
    respond = () => json(202, { queued: 2 });
    expect(await sendPushTest()).toEqual({ queued: 2 });
    expect(calls[0]?.[1].method).toBe('POST');
  });

  it('sendPushTest 429 → PushRateLimitedError with the readable Retry-After', async () => {
    respond = () => json(429, { title: 'Too Many Requests' }, { 'Retry-After': '42' });
    const err = await sendPushTest().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PushRateLimitedError);
    expect(err).toBeInstanceOf(ApiResponseError);
    expect((err as PushRateLimitedError).status).toBe(429);
    expect((err as PushRateLimitedError).retryAfterMs).toBe(42_000);
  });

  it('sendPushTest 429 without a readable header (dev: not CORS-exposed) → retryAfterMs null', async () => {
    respond = () => json(429, {});
    const err = await sendPushTest().catch((e: unknown) => e);
    expect((err as PushRateLimitedError).retryAfterMs).toBeNull();
  });

  it('sendPushTest 404 keeps the PUSH_NOT_CONFIGURED code', async () => {
    respond = () => json(404, { status: 404, extensions: { code: PUSH_NOT_CONFIGURED } });
    const err = await sendPushTest().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiResponseError);
    expect((err as ApiResponseError).data?.extensions).toEqual({ code: PUSH_NOT_CONFIGURED });
  });
});
