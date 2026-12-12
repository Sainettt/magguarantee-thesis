// Storage of every rate-limit bucket of the api (docs/13-api-design.md#rate-limiting,
// docs/35 §6 and §7 stage 1b). Shared by UserOrIpThrottlerGuard,
// AuthRateLimitGuard and BugbotHandoffThrottlerGuard through the `ThrottlerStorage`
// token of the global ThrottlerModule (throttler-module.options.ts).
//
// Replaces @nestjs/throttler's ThrottlerStorageService (6.5.0). That one keeps
// one decrement timer per hit, and whenever ANY key's block ends,
// `resetBlockdRequest` → `clearExpirationTimes(throttlerName)` cancels the
// timers of EVERY key under the same throttler name: their counters stop
// decaying and only grow, so a user gets a 429 after `limit` hits in total
// instead of per minute. It never deletes a key either.
//
// Here: one bucket per (throttler name, key) — a fixed window plus a block,
// both checked lazily on each hit; no timer per hit; one periodic sweep drops
// the buckets the next hit would discard anyway. In memory on purpose: the api
// runs as a single container (docs/35 п. 7).
//
// Behaviour change, accepted: the library decayed hits one by one (≈ a sliding
// window); this is a fixed window, so up to 2 × limit can pass around a window
// boundary.

import type { OnApplicationShutdown } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';

import { THROTTLER_SWEEP_INTERVAL_MS } from './throttling.constants';

/** What `increment` answers (the package index does not re-export the interface). */
type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/** Milliseconds since the epoch: `Date.now` in production, a fake in specs. */
export type ThrottlerClock = () => number;

interface Bucket {
  /** Hits counted in the current window. Hits refused while blocked are not counted. */
  hits: number;
  /** End of the current window, ms. */
  windowEndsAt: number;
  /** End of the block, ms; `null` = not blocked in this window. */
  blockedUntil: number | null;
}

/**
 * The contract, as `ThrottlerGuard.handleRequest` (6.x) consumes it:
 *  - `ttl` and `blockDuration` arrive in milliseconds; `timeToExpire` and
 *    `timeToBlockExpire` go back in whole seconds, rounded up — the guard
 *    writes them to `X-RateLimit-Reset[-name]` / `Retry-After[-name]`;
 *  - hits 1..limit pass; hit limit + 1 starts a block of `blockDuration`;
 *    hits while blocked are not counted; the first hit after the block opens a
 *    fresh window at 1. Not blocked → `timeToBlockExpire = 0`;
 *  - `limit`, `ttl` and `blockDuration` are those of the CURRENT call (the
 *    global limit is resolved per request; `@Throttle` and the auth guards
 *    pass their own). A running window keeps the end it was opened with.
 */
export class InMemoryThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  /**
   * throttler name → key → bucket. Keyed by the name too, without relying on
   * the guard's `generateKey` hashing the name in; nested, so a name and a key
   * can never run together into one id.
   */
  private readonly buckets = new Map<string, Map<string, Bucket>>();
  private sweepTimer: NodeJS.Timeout | null;

  constructor(
    private readonly now: ThrottlerClock = Date.now,
    sweepIntervalMs: number = THROTTLER_SWEEP_INTERVAL_MS,
  ) {
    this.sweepTimer = setInterval(() => this.sweep(), sweepIntervalMs);
    // Never what keeps the process alive: prod main.ts does not enable
    // shutdown hooks, so onApplicationShutdown only runs on an explicit
    // `app.close()` (specs, test apps).
    this.sweepTimer.unref();
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const now = this.now();
    const bucket = this.currentBucket(throttlerName, key, ttl, now);
    if (bucket.blockedUntil !== null) {
      return blockedRecord(bucket.hits, bucket.blockedUntil, now);
    }
    bucket.hits += 1;
    if (bucket.hits > limit) {
      bucket.blockedUntil = now + blockDuration;
      return blockedRecord(bucket.hits, bucket.blockedUntil, now);
    }
    return {
      totalHits: bucket.hits,
      timeToExpire: secondsUntil(bucket.windowEndsAt, now),
      isBlocked: false,
      timeToBlockExpire: 0,
    };
  }

  /**
   * Deletes every bucket the next hit would replace with a fresh window anyway
   * (not blocked and the window is over, or the block is over), so a sweep
   * changes no answer — only memory. Runs on the interval; public for the
   * specs. Returns how many buckets it deleted.
   */
  sweep(): number {
    const now = this.now();
    let deleted = 0;
    for (const [name, byKey] of this.buckets) {
      for (const [key, bucket] of byKey) {
        if (!isLive(bucket, now)) {
          byKey.delete(key);
          deleted += 1;
        }
      }
      if (byKey.size === 0) this.buckets.delete(name);
    }
    return deleted;
  }

  /** Number of buckets held, over all throttler names. */
  get size(): number {
    let total = 0;
    for (const byKey of this.buckets.values()) total += byKey.size;
    return total;
  }

  /** Stops the sweep. Idempotent. Nest calls it on `app.close()`. */
  onApplicationShutdown(): void {
    if (this.sweepTimer !== null) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  /** The live bucket of (name, key), or a fresh window of `ttl` when there is none. */
  private currentBucket(name: string, key: string, ttl: number, now: number): Bucket {
    let byKey = this.buckets.get(name);
    if (byKey === undefined) {
      byKey = new Map<string, Bucket>();
      this.buckets.set(name, byKey);
    }
    const existing = byKey.get(key);
    if (existing !== undefined && isLive(existing, now)) return existing;
    const fresh: Bucket = { hits: 0, windowEndsAt: now + ttl, blockedUntil: null };
    byKey.set(key, fresh);
    return fresh;
  }
}

/**
 * Whether the next hit still counts into this bucket: until the block ends
 * when blocked, until the window ends otherwise. A block that has ended is not
 * live even inside its window — the next hit opens a fresh one.
 */
function isLive(bucket: Bucket, now: number): boolean {
  return bucket.blockedUntil === null ? bucket.windowEndsAt > now : bucket.blockedUntil > now;
}

/** While blocked the count restarts when the block ends, so both times point there. */
function blockedRecord(hits: number, blockedUntil: number, now: number): ThrottlerStorageRecord {
  const seconds = secondsUntil(blockedUntil, now);
  return { totalHits: hits, timeToExpire: seconds, isBlocked: true, timeToBlockExpire: seconds };
}

/** Whole seconds from `now` to `at`, rounded up; never negative. */
function secondsUntil(at: number, now: number): number {
  return Math.max(0, Math.ceil((at - now) / 1000));
}
