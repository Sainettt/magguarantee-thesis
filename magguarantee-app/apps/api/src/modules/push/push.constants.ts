// Web Push — fixed values (docs/35 decisions 19, 20, 33, 35–37; docs/16 «Web Push»).
// The wire contract (schemas, host allowlist, machine code) lives in
// `@magguarantee/shared` (`schemas/push.ts`).

import type { Role } from '@magguarantee/shared';

/** DI token of the `PushTransport` — the one thing that talks to push services. */
export const PUSH_TRANSPORT = Symbol('PushTransport');

/** BullMQ job names within `push-send`. */
export const PUSH_JOB = {
  /** One per wyjazd event: re-read the wyjazd, resolve recipients, enqueue sends. */
  fanout: 'fanout',
  /** One per subscription: deliver one rendered payload. */
  send: 'send',
} as const;

/** The two wyjazd events that push (decision 3). «Przywróć» pushes nothing (decision 19). */
export type PushDelegationEvent = 'announced' | 'ready';

/**
 * Who gets each event (decisions 3, 16, 32) — plus, at send time, the
 * effective `push.subscribe` right.
 */
export const PUSH_EVENT_ROLES: Readonly<Record<PushDelegationEvent, readonly Role[]>> = {
  announced: ['eksport'],
  ready: ['weryfikator'],
};

/** The status the wyjazd must STILL have when the fan-out runs (decision 35). */
export const PUSH_EVENT_STATUS = {
  announced: 'zgloszony',
  ready: 'gotowy',
} as const satisfies Record<PushDelegationEvent, string>;

/**
 * Delay of the fan-out job. `add()` / `markReady()` run inside the `@Audit()`
 * transaction; an immediate worker would read the wyjazd through another
 * connection before it is committed and skip it as "not found". Same reasoning
 * and value as `CHAT_WYJAZD_ENQUEUE_DELAY_MS`.
 */
export const PUSH_FANOUT_DELAY_MS = 5_000;

/** Attempts per job IN TOTAL (decision 20), exponential from the delay below. */
export const PUSH_JOB_ATTEMPTS = 3;
export const PUSH_JOB_BACKOFF_MS = 5_000;

/** Parallel jobs of the in-process worker: one slow push service must not hold up the rest. */
export const PUSH_WORKER_CONCURRENCY = 4;

/** Push-service message lifetime (decision 19): offline longer than a day — the board shows it anyway. */
export const PUSH_TTL_SEC = 24 * 60 * 60;

/** RFC 8030 §5.3 — deliver now, even to a device in power-saving mode. */
export const PUSH_URGENCY = 'high' as const;

/** One HTTP request to a push service. */
export const PUSH_REQUEST_TIMEOUT_MS = 10_000;

/** At most this many subscriptions per user; a new one evicts the least recently re-bound (decision 37). */
export const PUSH_MAX_SUBSCRIPTIONS_PER_USER = 10;

/** `User-Agent` kept with a subscription, in code points — the DB CHECK `push_subscription_user_agent_length`. */
export const PUSH_USER_AGENT_MAX = 512;

/**
 * `POST /push/test`: 5 per minute per user (decision 36). The global tracker
 * keys an authenticated request on the user (docs/13 §Rate limiting). Same
 * test-env bump as the VIES limit.
 */
export const PUSH_TEST_RATE_LIMIT = {
  limit: process.env.NODE_ENV === 'test' ? 1_000 : 5,
  ttl: 60_000,
} as const;

/**
 * Where the test push opens (decision 22): the panel of the caller's role.
 * Only eksport and weryfikator hold `push.subscribe`; anything else → `/`.
 */
export const PUSH_TEST_URL_BY_ROLE: Readonly<Partial<Record<Role, string>>> = {
  eksport: '/eksport',
  weryfikator: '/weryfikator',
};

/** `tag` of the test notification — a second test replaces the first. */
export const PUSH_TEST_TAG = 'push-test';
