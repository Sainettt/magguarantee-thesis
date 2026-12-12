// Global rate limit of every route without its own override
// (docs/13-api-design.md#rate-limiting, docs/35 §3.3 п. 25).
//
// The office reaches the api through ONE public IP, so an IP bucket would be
// shared by every employee. A request with a session is counted per user; only
// a request without one (public routes: health, readiness) is counted per IP.

/** Window of every bucket of the global throttler. */
export const RATE_LIMIT_TTL_MS = 60_000;

/** Production value: requests / window / user (`user:<sub>`). */
export const USER_RATE_LIMIT_PER_WINDOW = 300;

/** Production value: requests / window / IP for a request without a session. */
export const IP_RATE_LIMIT_PER_WINDOW = 100;

/**
 * In NODE_ENV=test the caps are cranked up so suites that issue many requests
 * in a row never trip them by accident (same bypass as before docs/35).
 */
const TEST_BYPASS = process.env.NODE_ENV === 'test';
const TEST_LIMIT = 1_000;

/** Effective per-user limit. */
export const USER_RATE_LIMIT = TEST_BYPASS ? TEST_LIMIT : USER_RATE_LIMIT_PER_WINDOW;

/** Effective per-IP limit (no session). */
export const IP_RATE_LIMIT = TEST_BYPASS ? TEST_LIMIT : IP_RATE_LIMIT_PER_WINDOW;

/** Tracker prefixes. A user tracker can never equal an IP tracker. */
export const USER_TRACKER_PREFIX = 'user:';
export const IP_TRACKER_PREFIX = 'ip:';

/**
 * How often InMemoryThrottlerStorage deletes the buckets the next hit would
 * replace anyway (window over, block over). A dead bucket outlives its window
 * by at most one interval.
 */
export const THROTTLER_SWEEP_INTERVAL_MS = 60_000;

/**
 * Stand-in for a request without an address (Express leaves `req.ip` empty
 * only when the socket is already gone). All such requests share ONE bucket —
 * the strictest choice, never a way around a limit.
 */
export const UNKNOWN_IP = 'unknown';
