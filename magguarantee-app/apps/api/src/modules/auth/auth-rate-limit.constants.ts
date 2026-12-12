// Rate limits of the public auth routes (docs/13-api-design.md#rate-limiting,
// docs/15-auth-strategy.md §«Лимиты запросов», docs/35 §3.3 п. 26).
//
// Each route has two buckets, counted by AuthRateLimitGuard:
//   A — client IP + identifier (login / sessionToken / refresh-cookie hash),
//       at the limit below: guessing one account's password, one 2FA session's
//       code or replaying one refresh token stays exactly as tight as before;
//   B — client IP alone, at AUTH_IP_CEILING_FACTOR × the limit: the office
//       behind one public IP shares it, so its morning sign-in wave fits.
// `/auth/google` has no identifier before the id_token is verified: bucket B only.

export interface AuthRate {
  /** Bucket A: requests / window / (IP + identifier). */
  readonly limit: number;
  /** Window, ms. */
  readonly ttl: number;
}

/**
 * Production bucket A limits, requests / minute (bucket B = ×10).
 */
export const AUTH_RATE_LIMITS_PER_MINUTE = {
  /** `/auth/login` — 5 / min / (IP + login); ceiling 50 / min / IP. */
  login: 5,
  /**
   * `/auth/google` — no bucket A (no identifier before verification); the 5
   * only sets the ceiling: 50 / min / IP. Same budget as the password form: a
   * Google sign-in is one round-trip, and a stricter limit would punish
   * someone bouncing off SSO_NO_ACCOUNT.
   */
  google: 5,
  /** `/auth/verify-code` — 10 / min / (IP + sessionToken); ceiling 100. */
  verify: 10,
  /** `/auth/resend-code` — 2 / min / (IP + sessionToken); ceiling 20. Cooldown also in Redis. */
  resend: 2,
  /** `/auth/forgot-password` — ≈ login: 5 / min / (IP + login); ceiling 50. */
  forgot: 5,
  /** `/auth/reset-password` — 10 / min / (IP + sessionToken); ceiling 100. */
  reset: 10,
  /** `/auth/resend-reset-code` — 2 / min / (IP + sessionToken); ceiling 20. Cooldown also in Redis. */
  resendReset: 2,
  /**
   * `/auth/refresh` — 60 / min / (IP + refresh-cookie hash); ceiling 600.
   * Deliberately not login-tight: the web middleware turns ANY non-2xx from
   * refresh — a 429 included — into a redirect to /login, and one navigation
   * can fire several refreshes at once (document + RSC + prefetch, sibling
   * tabs) with the same cookie.
   */
  refresh: 60,
} as const;

type AuthRateRoute = keyof typeof AUTH_RATE_LIMITS_PER_MINUTE;

/** In NODE_ENV=test the limits are cranked up so e2e specs never hit 429. */
const TEST_BYPASS = process.env.NODE_ENV === 'test';
const TEST_LIMIT = 1_000;
const WINDOW_MS = 60_000;

function perMinute(route: AuthRateRoute): AuthRate {
  return {
    limit: TEST_BYPASS ? TEST_LIMIT : AUTH_RATE_LIMITS_PER_MINUTE[route],
    ttl: WINDOW_MS,
  };
}

/** Effective bucket A limits (what the routes use). */
export const AUTH_RATE_LIMITS: Readonly<Record<AuthRateRoute, AuthRate>> = {
  login: perMinute('login'),
  google: perMinute('google'),
  verify: perMinute('verify'),
  resend: perMinute('resend'),
  forgot: perMinute('forgot'),
  reset: perMinute('reset'),
  resendReset: perMinute('resendReset'),
  refresh: perMinute('refresh'),
};

/** Bucket B (IP-wide ceiling) = this × bucket A's limit. */
export const AUTH_IP_CEILING_FACTOR = 10;

/**
 * What bucket A is keyed on, besides the IP:
 *  - `login` — `body.login`, trimmed + lowercased (NOT email: drivers sign in
 *    with a slug);
 *  - `sessionToken` — `body.sessionToken` (2FA / password-reset session);
 *  - `refreshCookie` — the `mt_refresh` cookie;
 *  - `none` — no bucket A at all (`/auth/google`).
 * Every identifier is SHA-256-hashed before it reaches a tracker; a missing or
 * non-string one lands in the strictest bucket (IP only, at bucket A's limit).
 */
export type AuthRateLimitIdentifier = 'login' | 'sessionToken' | 'refreshCookie' | 'none';

/** Route metadata written by `@AuthRateLimit`, read by AuthRateLimitGuard. */
export interface AuthRateLimitSpec {
  readonly limit: number;
  readonly ttl: number;
  /** Bucket B limit (`limit × AUTH_IP_CEILING_FACTOR`). */
  readonly ceiling: number;
  readonly identifier: AuthRateLimitIdentifier;
}

export const AUTH_RATE_LIMIT_KEY = 'auth:rate-limit';

/**
 * Throttler name of bucket A. `default`, like the `@Throttle({ default })`
 * these routes had before, so its response headers keep their unsuffixed names
 * (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`,
 * `Retry-After`). The global guard is skipped on these routes, so the two
 * never count into the same key.
 */
export const AUTH_IDENTIFIER_THROTTLER_NAME = 'default';

/** Throttler name of bucket B; suffixes its headers (`X-RateLimit-Limit-auth-ip`, …). */
export const AUTH_IP_CEILING_THROTTLER_NAME = 'auth-ip';

/** Marker between the IP and the identifier hash in a bucket A tracker. */
export const AUTH_IDENTIFIER_TRACKER_SEPARATOR = '|id:';
