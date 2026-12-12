// Regression guard: every public auth route carries `@AuthRateLimit` — the
// two-bucket guard of docs/13-api-design.md#rate-limiting (docs/35 §3.3 п. 26).
//
// These routes are reachable without a session, so the global per-user
// throttler can only count them per IP — and the office shares one IP. Each
// route therefore skips the global guard and gets AuthRateLimitGuard: bucket A
// per (IP + identifier) at the route's limit, bucket B per IP at 10× it.
// POST /auth/refresh was the one public route without an override until the
// logging/audit-trail audit (2026-08-14, §4); a new public route must be added
// to EXPECTED below, or this spec fails.

import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import { IS_PUBLIC_KEY } from './auth.constants';
import { AuthController } from './auth.controller';
import {
  AUTH_IP_CEILING_FACTOR,
  AUTH_RATE_LIMITS,
  AUTH_RATE_LIMITS_PER_MINUTE,
  AUTH_RATE_LIMIT_KEY,
  type AuthRate,
  type AuthRateLimitIdentifier,
  type AuthRateLimitSpec,
} from './auth-rate-limit.constants';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard';
import { JwtRefreshGuard } from './guards/jwt-refresh.guard';

// `@nestjs/throttler` stores its metadata under `THROTTLER:<field><name>`
// (not exported from the package index).
const SKIP_KEY = 'THROTTLER:SKIPdefault';
const LIMIT_KEY = 'THROTTLER:LIMITdefault';

const reflector = new Reflector();
const proto = AuthController.prototype as unknown as Record<string, unknown>;

function handler(name: string): (...args: never[]) => unknown {
  return proto[name] as (...args: never[]) => unknown;
}

/** Methods that are routes (carry a path) — not the private helpers. */
function routeHandlers(): string[] {
  return Object.getOwnPropertyNames(proto).filter(
    (name) =>
      name !== 'constructor' &&
      typeof proto[name] === 'function' &&
      Reflect.getMetadata(PATH_METADATA, handler(name)) !== undefined,
  );
}

function isPublic(name: string): boolean {
  return Boolean(reflector.get<boolean | undefined>(IS_PUBLIC_KEY, handler(name)));
}

function guardsOf(name: string): unknown[] {
  const guards: unknown = Reflect.getMetadata(GUARDS_METADATA, handler(name));
  return Array.isArray(guards) ? guards : [];
}

/** Handler → the limit constant and the identifier of bucket A. */
const EXPECTED: Record<string, { rate: AuthRate; identifier: AuthRateLimitIdentifier }> = {
  login: { rate: AUTH_RATE_LIMITS.login, identifier: 'login' },
  forgotPassword: { rate: AUTH_RATE_LIMITS.forgot, identifier: 'login' },
  verify: { rate: AUTH_RATE_LIMITS.verify, identifier: 'sessionToken' },
  resend: { rate: AUTH_RATE_LIMITS.resend, identifier: 'sessionToken' },
  resetPassword: { rate: AUTH_RATE_LIMITS.reset, identifier: 'sessionToken' },
  resendResetCode: { rate: AUTH_RATE_LIMITS.resendReset, identifier: 'sessionToken' },
  refresh: { rate: AUTH_RATE_LIMITS.refresh, identifier: 'refreshCookie' },
  google: { rate: AUTH_RATE_LIMITS.google, identifier: 'none' },
};

describe('AuthController — public routes carry the two-bucket @AuthRateLimit', () => {
  const publicMethods = routeHandlers().filter(isPublic);

  it('sees the controller routes (sanity: the discovery is not empty)', () => {
    expect(routeHandlers()).toEqual(expect.arrayContaining(['login', 'refresh', 'me', 'logout']));
  });

  it('every public route is classified, and every classified route is public', () => {
    expect([...publicMethods].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(publicMethods)('%s: bucket A at the route limit, bucket B at 10×, its identifier', (method) => {
    const expected = EXPECTED[method];
    const spec = reflector.get<AuthRateLimitSpec | undefined>(AUTH_RATE_LIMIT_KEY, handler(method));

    expect(spec).toEqual({
      limit: expected?.rate.limit,
      ttl: 60_000,
      ceiling: (expected?.rate.limit ?? 0) * AUTH_IP_CEILING_FACTOR,
      identifier: expected?.identifier,
    });
  });

  it.each(publicMethods)('%s: mounts AuthRateLimitGuard and skips the global throttler', (method) => {
    expect(guardsOf(method)).toContain(AuthRateLimitGuard);
    // The global UserOrIpThrottlerGuard would count it per IP at 100/min.
    expect(Reflect.getMetadata(SKIP_KEY, handler(method))).toBe(true);
    // No leftover `@Throttle`: AuthRateLimitGuard ignores it anyway.
    expect(Reflect.getMetadata(LIMIT_KEY, handler(method))).toBeUndefined();
  });

  it('counts /auth/refresh before JwtRefreshGuard verifies the token', () => {
    expect(guardsOf('refresh')).toEqual([AuthRateLimitGuard, JwtRefreshGuard]);
  });

  it('production numbers: bucket A keeps the pre-docs/35 limits, the ceiling is 10×', () => {
    // NODE_ENV=test cranks the effective limits to 1 000; these are the real ones.
    expect(AUTH_RATE_LIMITS_PER_MINUTE).toEqual({
      login: 5,
      google: 5,
      verify: 10,
      resend: 2,
      forgot: 5,
      reset: 10,
      resendReset: 2,
      refresh: 60,
    });
    expect(AUTH_IP_CEILING_FACTOR).toBe(10);
  });

  it.each(routeHandlers().filter((name) => !isPublic(name)))(
    '%s (session route) is left to the global per-user throttler',
    (method) => {
      expect(reflector.get(AUTH_RATE_LIMIT_KEY, handler(method))).toBeUndefined();
      expect(guardsOf(method)).not.toContain(AuthRateLimitGuard);
      expect(Reflect.getMetadata(SKIP_KEY, handler(method))).toBeUndefined();
    },
  );
});
