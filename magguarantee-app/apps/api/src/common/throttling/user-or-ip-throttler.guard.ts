import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerOptions } from '@nestjs/throttler';

import { clientIp, type RequestWithIp } from '../utils/client-ip';
import {
  IP_RATE_LIMIT,
  IP_TRACKER_PREFIX,
  RATE_LIMIT_TTL_MS,
  UNKNOWN_IP,
  USER_RATE_LIMIT,
  USER_TRACKER_PREFIX,
} from './throttling.constants';

/** What the trackers read: the address, and the session JwtAuthGuard put there. */
export interface ThrottledRequest extends RequestWithIp {
  user?: unknown;
}

/**
 * The id of the session `JwtAuthGuard` attached (`req.user.sub`), or undefined
 * on a public route. Anything that is not a non-empty string counts as "no
 * session", so a malformed user can only fall back to the stricter IP bucket.
 */
export function sessionSubject(req: ThrottledRequest): string | undefined {
  const user = req.user;
  if (typeof user !== 'object' || user === null) return undefined;
  const sub: unknown = (user as { sub?: unknown }).sub;
  return typeof sub === 'string' && sub.length > 0 ? sub : undefined;
}

/**
 * `ip:<address>` — the per-IP tracker. Always via `clientIp` (`req.ip` with
 * `trust proxy` = TRUST_PROXY_HOPS), never a hand-parsed X-Forwarded-For —
 * see common/utils/client-ip.ts.
 */
export function ipTracker(req: RequestWithIp): string {
  return `${IP_TRACKER_PREFIX}${clientIp(req) ?? UNKNOWN_IP}`;
}

/** `user:<sub>` with a session, `ip:<address>` without one. */
export function userOrIpTracker(req: ThrottledRequest): string {
  const sub = sessionSubject(req);
  return sub ? `${USER_TRACKER_PREFIX}${sub}` : ipTracker(req);
}

/**
 * The default limit of the global throttler, picked by the same rule as the
 * tracker: `limits.user` with a session, `limits.ip` without. A route-level
 * `@Throttle` still wins over it (it is only the fallback), and is counted on
 * the same tracker — so VIES / Biała Lista / claims preview are per user.
 */
export function rateLimitBySubject(limits: {
  user: number;
  ip: number;
}): (context: ExecutionContext) => number {
  return (context) =>
    sessionSubject(context.switchToHttp().getRequest<ThrottledRequest>())
      ? limits.user
      : limits.ip;
}

/**
 * Throttlers of the app's ThrottlerModule — passed with our storage by
 * `buildThrottlerModuleOptions` (throttler-module.options.ts).
 */
export const GLOBAL_THROTTLERS: ThrottlerOptions[] = [
  {
    ttl: RATE_LIMIT_TTL_MS,
    limit: rateLimitBySubject({ user: USER_RATE_LIMIT, ip: IP_RATE_LIMIT }),
  },
];

/**
 * The global rate limit (docs/13-api-design.md#rate-limiting, docs/35 §3.3
 * п. 25): per USER for a request with a session, per IP for one without.
 *
 * Runs AFTER `JwtAuthGuard` and BEFORE `PermissionsGuard` (app.guards.ts), so
 * `req.user` is already set when the tracker is read. Consequences, accepted:
 *  - a request without a valid access token on a protected route gets its 401
 *    from JwtAuthGuard before it is counted — that costs one signature check;
 *  - a request with a valid token over its limit has already cost
 *    JwtAccessStrategy's user lookup (one primary-key read) before the 429.
 * The alternative — verifying the token inside the tracker and keeping this
 * guard first — would put expired-token traffic (every tab of every employee
 * at the 15-min access expiry) back into the shared office IP bucket.
 *
 * Public routes (`@Public`: health, readiness) have no `req.user` and stay per
 * IP. The public auth routes opt out with `@SkipThrottle()` and are counted by
 * `AuthRateLimitGuard` instead (two buckets, see that guard).
 */
@Injectable()
export class UserOrIpThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: ThrottledRequest): Promise<string> {
    return userOrIpTracker(req);
  }
}
