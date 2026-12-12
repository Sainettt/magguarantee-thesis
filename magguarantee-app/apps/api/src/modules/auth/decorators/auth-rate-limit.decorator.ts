import { SetMetadata, UseGuards, applyDecorators } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

import {
  AUTH_IP_CEILING_FACTOR,
  AUTH_RATE_LIMIT_KEY,
  type AuthRate,
  type AuthRateLimitIdentifier,
  type AuthRateLimitSpec,
} from '../auth-rate-limit.constants';
import { AuthRateLimitGuard } from '../guards/auth-rate-limit.guard';

/**
 * The rate limit of a public auth route: bucket A = `rate` per (IP +
 * `identifier`), bucket B = `rate.limit × AUTH_IP_CEILING_FACTOR` per IP
 * (`identifier: 'none'` → bucket B only). See AuthRateLimitGuard.
 *
 * Bundles three things so one can't ship without the others:
 *  - the spec as route metadata;
 *  - `@SkipThrottle()` — the global per-user / per-IP guard leaves the route
 *    alone (its 100/min/IP for anonymous requests would cap the office);
 *  - `@UseGuards(AuthRateLimitGuard)`.
 *
 * Guard order on the route: decorators apply bottom-up and `@UseGuards`
 * appends, so on `/auth/refresh` this decorator goes BELOW
 * `@UseGuards(JwtRefreshGuard)` — the limit is counted before the refresh
 * token is verified (pinned by auth.controller.throttle.spec.ts).
 */
export function AuthRateLimit(
  rate: AuthRate,
  identifier: AuthRateLimitIdentifier,
): MethodDecorator {
  const spec: AuthRateLimitSpec = {
    limit: rate.limit,
    ttl: rate.ttl,
    ceiling: rate.limit * AUTH_IP_CEILING_FACTOR,
    identifier,
  };
  return applyDecorators(
    SetMetadata(AUTH_RATE_LIMIT_KEY, spec),
    SkipThrottle(),
    UseGuards(AuthRateLimitGuard),
  );
}
