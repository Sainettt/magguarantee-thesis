// Two-bucket rate limit of the public auth routes (docs/13-api-design.md#rate-limiting,
// docs/35 §3.3 п. 26): bucket A per (IP + identifier) at the route limit,
// bucket B per IP at 10× it. The real guard against the app's in-memory
// storage (InMemoryThrottlerStorage), no HTTP stack — same style as the BugBot
// guard spec.
//
// A fixture controller carries the production numbers (5 / 10 / 60 / google 5)
// explicitly: under NODE_ENV=test the real AuthController routes run at 1 000.

import { createHash } from 'node:crypto';

import type { ExecutionContext } from '@nestjs/common';
import { InternalServerErrorException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException } from '@nestjs/throttler';

import { InMemoryThrottlerStorage } from '../../../common/throttling/in-memory-throttler.storage';
import { COOKIE_REFRESH } from '../auth.constants';
import {
  AUTH_IDENTIFIER_THROTTLER_NAME,
  AUTH_IP_CEILING_THROTTLER_NAME,
} from '../auth-rate-limit.constants';
import { AuthRateLimit } from '../decorators/auth-rate-limit.decorator';
import { AuthRateLimitGuard } from './auth-rate-limit.guard';

const TTL = 60_000;

class FixtureAuthController {
  @AuthRateLimit({ limit: 5, ttl: TTL }, 'login')
  login(): void {}

  @AuthRateLimit({ limit: 10, ttl: TTL }, 'sessionToken')
  verify(): void {}

  @AuthRateLimit({ limit: 60, ttl: TTL }, 'refreshCookie')
  refresh(): void {}

  @AuthRateLimit({ limit: 5, ttl: TTL }, 'none')
  google(): void {}

  // No @AuthRateLimit — the guard mounted by hand.
  bare(): void {}
}

type Route = 'login' | 'verify' | 'refresh' | 'google' | 'bare';

interface FakeResponse {
  header: jest.Mock;
}

interface FakeRequest {
  ip?: string;
  headers: Record<string, string>;
  body?: unknown;
  cookies?: unknown;
}

function contextFor(
  route: Route,
  req: FakeRequest,
  res: FakeResponse = { header: jest.fn() },
): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getClass: () => FixtureAuthController,
    getHandler: () => FixtureAuthController.prototype[route],
  } as unknown as ExecutionContext;
}

function loginFrom(ip: string, login: unknown): ExecutionContext {
  return contextFor('login', { ip, headers: {}, body: { login, password: 'x' } });
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Records the tracker of every bucket the guard counts, as `<name> <tracker>`. */
class RecordingGuard extends AuthRateLimitGuard {
  readonly counted: string[] = [];

  protected override generateKey(context: ExecutionContext, tracker: string, name: string): string {
    this.counted.push(`${name} ${tracker}`);
    return super.generateKey(context, tracker, name);
  }
}

describe('AuthRateLimitGuard', () => {
  let storage: InMemoryThrottlerStorage;
  let guard: RecordingGuard;

  beforeEach(async () => {
    storage = new InMemoryThrottlerStorage();
    // Module-wide options far above every route limit: if the guard read them
    // instead of the route metadata, the "blocks at the limit" tests would fail.
    guard = new RecordingGuard([{ ttl: TTL, limit: 100_000 }], storage, new Reflector());
    await guard.onModuleInit();
  });

  afterEach(() => {
    // Stops the sweep interval (unref'd anyway).
    storage.onApplicationShutdown();
  });

  describe('login (identifier: body.login)', () => {
    it('one login: 5 a minute, then 429 — even though the IP ceiling has room', async () => {
      for (let i = 0; i < 5; i++) {
        expect(await guard.canActivate(loginFrom('10.0.0.1', 'jan.kowalski'))).toBe(true);
      }
      await expect(guard.canActivate(loginFrom('10.0.0.1', 'jan.kowalski'))).rejects.toBeInstanceOf(
        ThrottlerException,
      );
      // A colleague on the same office IP is not affected.
      expect(await guard.canActivate(loginFrom('10.0.0.1', 'anna.nowak'))).toBe(true);
    });

    it('50 different logins from one IP pass; the 51st hits the ceiling; another IP does not', async () => {
      for (let i = 0; i < 50; i++) {
        expect(await guard.canActivate(loginFrom('10.0.0.1', `user-${i}`))).toBe(true);
      }
      await expect(guard.canActivate(loginFrom('10.0.0.1', 'user-50'))).rejects.toBeInstanceOf(
        ThrottlerException,
      );
      expect(await guard.canActivate(loginFrom('10.0.0.2', 'user-50'))).toBe(true);
    });

    it('trims and lowercases the login: " Jan.Kowalski " and "jan.kowalski" share bucket A', async () => {
      const variants = [' Jan.Kowalski ', 'JAN.KOWALSKI', 'jan.kowalski', '\tjan.kowalski', 'Jan.kowalski'];
      for (const login of variants) {
        expect(await guard.canActivate(loginFrom('10.0.0.1', login))).toBe(true);
      }
      await expect(guard.canActivate(loginFrom('10.0.0.1', 'jan.KOWALSKI'))).rejects.toBeInstanceOf(
        ThrottlerException,
      );
    });

    it('a missing / non-string / blank login lands in the strict IP-only bucket at the same 5/min', async () => {
      const missing: ExecutionContext[] = [
        contextFor('login', { ip: '10.0.0.1', headers: {} }),
        contextFor('login', { ip: '10.0.0.1', headers: {}, body: { password: 'x' } }),
        loginFrom('10.0.0.1', 42),
        loginFrom('10.0.0.1', ['jan']),
        loginFrom('10.0.0.1', '   '),
      ];
      for (const ctx of missing) {
        expect(await guard.canActivate(ctx)).toBe(true);
      }
      await expect(guard.canActivate(loginFrom('10.0.0.1', null))).rejects.toBeInstanceOf(
        ThrottlerException,
      );
      // The strict bucket is separate from a real login's bucket.
      expect(await guard.canActivate(loginFrom('10.0.0.1', 'jan.kowalski'))).toBe(true);

      const strict = guard.counted.filter((c) => c.startsWith(`${AUTH_IDENTIFIER_THROTTLER_NAME} `));
      expect(new Set(strict.slice(0, 6))).toEqual(new Set([`${AUTH_IDENTIFIER_THROTTLER_NAME} ip:10.0.0.1`]));
    });

    it('a body that is not an object (array, string) is the strict bucket too, never a crash', async () => {
      const odd = [['login'], 'login=jan', null];
      for (const body of odd) {
        expect(await guard.canActivate(contextFor('login', { ip: '10.0.0.1', headers: {}, body }))).toBe(true);
      }
      expect(guard.counted).toContain(`${AUTH_IDENTIFIER_THROTTLER_NAME} ip:10.0.0.1`);
    });

    it('never puts the raw login into a tracker — only its SHA-256', async () => {
      await guard.canActivate(loginFrom('10.0.0.1', 'Jan.Kowalski'));

      expect(guard.counted).toEqual([
        `${AUTH_IP_CEILING_THROTTLER_NAME} ip:10.0.0.1`,
        `${AUTH_IDENTIFIER_THROTTLER_NAME} ip:10.0.0.1|id:${sha256('jan.kowalski')}`,
      ]);
    });
  });

  describe('verify-code (identifier: body.sessionToken)', () => {
    const verifyFrom = (ip: string, sessionToken: string): ExecutionContext =>
      contextFor('verify', { ip, headers: {}, body: { sessionToken, code: '123456' } });

    it('10 a minute per session; another session on the same IP keeps its own 10', async () => {
      const a = 'a'.repeat(64);
      const b = 'b'.repeat(64);
      for (let i = 0; i < 10; i++) {
        expect(await guard.canActivate(verifyFrom('10.0.0.1', a))).toBe(true);
      }
      await expect(guard.canActivate(verifyFrom('10.0.0.1', a))).rejects.toBeInstanceOf(ThrottlerException);
      expect(await guard.canActivate(verifyFrom('10.0.0.1', b))).toBe(true);
    });

    it('the IP ceiling is 100', async () => {
      for (let i = 0; i < 100; i++) {
        expect(await guard.canActivate(verifyFrom('10.0.0.1', `${i}`.padStart(64, '0')))).toBe(true);
      }
      await expect(guard.canActivate(verifyFrom('10.0.0.1', 'f'.repeat(64)))).rejects.toBeInstanceOf(
        ThrottlerException,
      );
    });
  });

  describe('refresh (identifier: the mt_refresh cookie)', () => {
    const refreshFrom = (ip: string, cookie?: string): ExecutionContext =>
      contextFor('refresh', {
        ip,
        headers: {},
        cookies: cookie === undefined ? {} : { [COOKIE_REFRESH]: cookie },
      });

    it('keys bucket A on the SHA-256 of the cookie — the raw token is never in a tracker', async () => {
      const token = 'eyJhbGciOiJIUzI1NiJ9.refresh-token-payload.signature';

      await guard.canActivate(refreshFrom('10.0.0.1', token));

      expect(guard.counted).toEqual([
        `${AUTH_IP_CEILING_THROTTLER_NAME} ip:10.0.0.1`,
        `${AUTH_IDENTIFIER_THROTTLER_NAME} ip:10.0.0.1|id:${sha256(token)}`,
      ]);
      expect(guard.counted.join('\n')).not.toContain(token);
    });

    it('60 a minute per cookie; a colleague’s cookie on the same IP is a separate bucket', async () => {
      for (let i = 0; i < 60; i++) {
        expect(await guard.canActivate(refreshFrom('10.0.0.1', 'token-a'))).toBe(true);
      }
      await expect(guard.canActivate(refreshFrom('10.0.0.1', 'token-a'))).rejects.toBeInstanceOf(
        ThrottlerException,
      );
      expect(await guard.canActivate(refreshFrom('10.0.0.1', 'token-b'))).toBe(true);
    });

    it('no cookie → the strict IP-only bucket at 60', async () => {
      await guard.canActivate(refreshFrom('10.0.0.1'));
      await guard.canActivate(contextFor('refresh', { ip: '10.0.0.1', headers: {} }));

      expect(guard.counted.filter((c) => c.startsWith(`${AUTH_IDENTIFIER_THROTTLER_NAME} `))).toEqual([
        `${AUTH_IDENTIFIER_THROTTLER_NAME} ip:10.0.0.1`,
        `${AUTH_IDENTIFIER_THROTTLER_NAME} ip:10.0.0.1`,
      ]);
    });
  });

  describe('google (no identifier)', () => {
    const googleFrom = (ip: string): ExecutionContext =>
      contextFor('google', { ip, headers: {}, body: { idToken: 'x' } });

    it('ceiling only: 50 a minute per IP, then 429; another IP is unaffected', async () => {
      for (let i = 0; i < 50; i++) {
        expect(await guard.canActivate(googleFrom('10.0.0.1'))).toBe(true);
      }
      await expect(guard.canActivate(googleFrom('10.0.0.1'))).rejects.toBeInstanceOf(ThrottlerException);
      expect(await guard.canActivate(googleFrom('10.0.0.2'))).toBe(true);
    });

    it('counts one bucket per request, the ceiling — no bucket A', async () => {
      await guard.canActivate(googleFrom('10.0.0.1'));

      expect(guard.counted).toEqual([`${AUTH_IP_CEILING_THROTTLER_NAME} ip:10.0.0.1`]);
    });
  });

  it('counts the ceiling first and uses its own limits / names, never the module defaults', async () => {
    const increment = jest.spyOn(storage, 'increment');

    await guard.canActivate(loginFrom('10.0.0.1', 'jan'));

    expect(increment.mock.calls.map((call) => call.slice(1))).toEqual([
      [TTL, 50, TTL, AUTH_IP_CEILING_THROTTLER_NAME],
      [TTL, 5, TTL, AUTH_IDENTIFIER_THROTTLER_NAME],
    ]);
  });

  it('a request refused by the ceiling never creates a per-identifier bucket', async () => {
    for (let i = 0; i < 50; i++) {
      await guard.canActivate(loginFrom('10.0.0.1', `user-${i}`));
    }
    const increment = jest.spyOn(storage, 'increment');

    await expect(guard.canActivate(loginFrom('10.0.0.1', 'stuffed-login'))).rejects.toBeInstanceOf(
      ThrottlerException,
    );
    expect(increment).toHaveBeenCalledTimes(1);
    expect(increment.mock.calls[0]?.[4]).toBe(AUTH_IP_CEILING_THROTTLER_NAME);
  });

  it('headers: bucket A under the unsuffixed names (as before), the ceiling suffixed', async () => {
    const res: FakeResponse = { header: jest.fn() };

    await guard.canActivate(
      contextFor('login', { ip: '10.0.0.1', headers: {}, body: { login: 'jan' } }, res),
    );

    expect(res.header).toHaveBeenCalledWith('X-RateLimit-Limit', 5);
    expect(res.header).toHaveBeenCalledWith('X-RateLimit-Remaining', 4);
    expect(res.header).toHaveBeenCalledWith(`X-RateLimit-Limit-${AUTH_IP_CEILING_THROTTLER_NAME}`, 50);
    expect(res.header).toHaveBeenCalledWith(`X-RateLimit-Remaining-${AUTH_IP_CEILING_THROTTLER_NAME}`, 49);
  });

  it('sets Retry-After on the 429 of bucket A', async () => {
    for (let i = 0; i < 5; i++) {
      await guard.canActivate(loginFrom('10.0.0.1', 'jan'));
    }
    const res: FakeResponse = { header: jest.fn() };

    await expect(
      guard.canActivate(contextFor('login', { ip: '10.0.0.1', headers: {}, body: { login: 'jan' } }, res)),
    ).rejects.toBeInstanceOf(ThrottlerException);
    expect(res.header).toHaveBeenCalledWith('Retry-After', expect.any(Number));
  });

  it('a request without an address shares one strict "unknown" bucket, it does not skip the limit', async () => {
    for (let i = 0; i < 5; i++) {
      await guard.canActivate(contextFor('login', { headers: {}, body: { login: 'jan' } }));
    }
    await expect(
      guard.canActivate(contextFor('login', { headers: {}, body: { login: 'jan' } })),
    ).rejects.toBeInstanceOf(ThrottlerException);
    expect(guard.counted[0]).toBe(`${AUTH_IP_CEILING_THROTTLER_NAME} ip:unknown`);
  });

  it('refuses with 500 when mounted on a route without @AuthRateLimit — never lets it through unlimited', async () => {
    await expect(
      guard.canActivate(contextFor('bare', { ip: '10.0.0.1', headers: {} })),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});
