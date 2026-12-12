// The global rate limit (docs/13-api-design.md#rate-limiting, docs/35 §3.3
// п. 25): per user with a session, per IP without one. The office reaches the
// api through ONE public IP — two colleagues must never share a bucket. The
// real guard against the app's in-memory storage (InMemoryThrottlerStorage),
// no HTTP stack (the HTTP chain is covered by bugbot-handoff.controller.spec.ts).
//
// Small limits (user 3, IP 2) keep the loops short; the production numbers
// are pinned separately.

import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SkipThrottle, Throttle, ThrottlerException } from '@nestjs/throttler';

import { InMemoryThrottlerStorage } from './in-memory-throttler.storage';
import {
  IP_RATE_LIMIT,
  IP_RATE_LIMIT_PER_WINDOW,
  RATE_LIMIT_TTL_MS,
  USER_RATE_LIMIT,
  USER_RATE_LIMIT_PER_WINDOW,
} from './throttling.constants';
import {
  GLOBAL_THROTTLERS,
  UserOrIpThrottlerGuard,
  rateLimitBySubject,
  sessionSubject,
  userOrIpTracker,
} from './user-or-ip-throttler.guard';

const USER_LIMIT = 3;
const IP_LIMIT = 2;
const OVERRIDE_LIMIT = 2;

class FixtureController {
  list(): void {}

  // Like VIES / Biała Lista / claims preview: a per-route @Throttle.
  @Throttle({ default: { limit: OVERRIDE_LIMIT, ttl: RATE_LIMIT_TTL_MS } })
  lookup(): void {}

  // Like the public auth routes (they count in AuthRateLimitGuard).
  @SkipThrottle()
  skipped(): void {}
}

type Route = 'list' | 'lookup' | 'skipped';

interface FakeResponse {
  header: jest.Mock;
}

interface FakeRequest {
  ip?: string;
  headers: Record<string, string>;
  user?: unknown;
}

function contextFor(
  req: FakeRequest,
  route: Route = 'list',
  res: FakeResponse = { header: jest.fn() },
): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getClass: () => FixtureController,
    getHandler: () => FixtureController.prototype[route],
  } as unknown as ExecutionContext;
}

/** A request with the session of user `sub` from `ip` (what JwtAuthGuard leaves). */
function asUser(sub: string, ip: string, route: Route = 'list'): ExecutionContext {
  return contextFor({ ip, headers: {}, user: { sub, role: 'eksport' } }, route);
}

/** A request without a session (a public route) from `ip`. */
function anonymous(ip: string, route: Route = 'list'): ExecutionContext {
  return contextFor({ ip, headers: {} }, route);
}

async function exhaust(ctx: () => ExecutionContext, times: number): Promise<void> {
  for (let i = 0; i < times; i++) {
    expect(await guard.canActivate(ctx())).toBe(true);
  }
}

let storage: InMemoryThrottlerStorage;
let guard: UserOrIpThrottlerGuard;

describe('UserOrIpThrottlerGuard', () => {
  beforeEach(async () => {
    storage = new InMemoryThrottlerStorage();
    guard = new UserOrIpThrottlerGuard(
      [{ ttl: RATE_LIMIT_TTL_MS, limit: rateLimitBySubject({ user: USER_LIMIT, ip: IP_LIMIT }) }],
      storage,
      new Reflector(),
    );
    await guard.onModuleInit();
  });

  afterEach(() => {
    // Stops the sweep interval (unref'd anyway).
    storage.onApplicationShutdown();
  });

  it('two users on one IP do not share a bucket', async () => {
    await exhaust(() => asUser('user-a', '10.0.0.1'), USER_LIMIT);
    await expect(guard.canActivate(asUser('user-a', '10.0.0.1'))).rejects.toBeInstanceOf(ThrottlerException);

    expect(await guard.canActivate(asUser('user-b', '10.0.0.1'))).toBe(true);
  });

  it('a user is one bucket from any IP: same user, new IP → still 429', async () => {
    await exhaust(() => asUser('user-a', '10.0.0.1'), USER_LIMIT);

    await expect(guard.canActivate(asUser('user-a', '192.168.1.7'))).rejects.toBeInstanceOf(ThrottlerException);
  });

  it('an anonymous request (public route) is counted per IP at the IP limit', async () => {
    await exhaust(() => anonymous('10.0.0.1'), IP_LIMIT);
    await expect(guard.canActivate(anonymous('10.0.0.1'))).rejects.toBeInstanceOf(ThrottlerException);

    // Another address has its own bucket — no single shared anonymous bucket…
    expect(await guard.canActivate(anonymous('10.0.0.2'))).toBe(true);
    // …and a signed-in colleague on the exhausted address is unaffected.
    expect(await guard.canActivate(asUser('user-a', '10.0.0.1'))).toBe(true);
  });

  it('a user gets the user limit, an anonymous request the IP limit (headers)', async () => {
    const userRes: FakeResponse = { header: jest.fn() };
    const anonRes: FakeResponse = { header: jest.fn() };

    await guard.canActivate(contextFor({ ip: '10.0.0.1', headers: {}, user: { sub: 'user-a' } }, 'list', userRes));
    await guard.canActivate(contextFor({ ip: '10.0.0.1', headers: {} }, 'list', anonRes));

    expect(userRes.header).toHaveBeenCalledWith('X-RateLimit-Limit', USER_LIMIT);
    expect(anonRes.header).toHaveBeenCalledWith('X-RateLimit-Limit', IP_LIMIT);
  });

  it('a route @Throttle override (VIES-style) is counted per user, not per IP', async () => {
    await exhaust(() => asUser('user-a', '10.0.0.1', 'lookup'), OVERRIDE_LIMIT);
    await expect(guard.canActivate(asUser('user-a', '10.0.0.1', 'lookup'))).rejects.toBeInstanceOf(
      ThrottlerException,
    );

    expect(await guard.canActivate(asUser('user-b', '10.0.0.1', 'lookup'))).toBe(true);
  });

  it('@SkipThrottle routes are not counted at all', async () => {
    const increment = jest.spyOn(storage, 'increment');

    for (let i = 0; i < IP_LIMIT * 5; i++) {
      expect(await guard.canActivate(anonymous('10.0.0.1', 'skipped'))).toBe(true);
    }
    expect(increment).not.toHaveBeenCalled();
  });

  it('a user without a usable `sub` falls back to the IP bucket, never to a shared one', async () => {
    const odd = [{}, { sub: '' }, { sub: 42 }, 'user-a', null];
    for (const user of odd) {
      expect(userOrIpTracker({ ip: '10.0.0.1', user })).toBe('ip:10.0.0.1');
    }
  });
});

describe('trackers', () => {
  it('user:<sub> with a session, ip:<address> without, ip:unknown without an address', () => {
    expect(userOrIpTracker({ ip: '10.0.0.1', user: { sub: 'u-1' } })).toBe('user:u-1');
    expect(userOrIpTracker({ ip: '10.0.0.1' })).toBe('ip:10.0.0.1');
    expect(userOrIpTracker({})).toBe('ip:unknown');
    expect(sessionSubject({ user: { sub: 'u-1', role: 'admin' } })).toBe('u-1');
  });
});

describe('GLOBAL_THROTTLERS (app.module.ts)', () => {
  it('one `default` throttler, 60 s window, limit picked per request by the subject', async () => {
    expect(GLOBAL_THROTTLERS).toHaveLength(1);
    const [throttler] = GLOBAL_THROTTLERS;
    expect(throttler?.name).toBeUndefined(); // → `default`, what @Throttle({ default }) targets
    expect(throttler?.ttl).toBe(RATE_LIMIT_TTL_MS);

    const limit = throttler?.limit;
    expect(typeof limit).toBe('function');
    if (typeof limit !== 'function') return;
    expect(await limit(asUser('u-1', '10.0.0.1'))).toBe(USER_RATE_LIMIT);
    expect(await limit(anonymous('10.0.0.1'))).toBe(IP_RATE_LIMIT);
  });

  it('production numbers: 300 / min / user, 100 / min / IP', () => {
    expect(USER_RATE_LIMIT_PER_WINDOW).toBe(300);
    expect(IP_RATE_LIMIT_PER_WINDOW).toBe(100);
    expect(RATE_LIMIT_TTL_MS).toBe(60_000);
  });
});
