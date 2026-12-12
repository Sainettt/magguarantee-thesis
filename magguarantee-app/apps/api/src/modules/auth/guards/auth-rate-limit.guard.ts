import { createHash } from 'node:crypto';

import {
  ExecutionContext,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

import { ipTracker } from '../../../common/throttling/user-or-ip-throttler.guard';
import type { RequestWithIp } from '../../../common/utils/client-ip';
import { COOKIE_REFRESH } from '../auth.constants';
import {
  AUTH_IDENTIFIER_THROTTLER_NAME,
  AUTH_IDENTIFIER_TRACKER_SEPARATOR,
  AUTH_IP_CEILING_THROTTLER_NAME,
  AUTH_RATE_LIMIT_KEY,
  type AuthRateLimitIdentifier,
  type AuthRateLimitSpec,
} from '../auth-rate-limit.constants';

/** Guards run before pipes: body and cookies are raw, unvalidated input. */
interface RawAuthRequest extends RequestWithIp {
  body?: unknown;
  cookies?: unknown;
}

/**
 * Two buckets on every public auth route (docs/13-api-design.md#rate-limiting,
 * docs/35 §3.3 п. 26). Mounted by `@AuthRateLimit(...)`, which also puts
 * `@SkipThrottle()` on the route: the global UserOrIpThrottlerGuard would count
 * these anonymous requests per IP and cap the office at 100/min.
 *
 *  - Bucket B, the IP-wide ceiling (`spec.ceiling`, 10× bucket A). Counted
 *    FIRST: the in-memory storage (InMemoryThrottlerStorage) deletes a key
 *    only at the periodic sweep after its window ends, so a flood of fresh
 *    identifiers (credential stuffing) from one address would pile up
 *    per-identifier keys within a window — it must stop here before it
 *    creates them. The price: attempts refused by bucket A still count
 *    against the ceiling — only someone already on the office IP can spend
 *    it that way.
 *  - Bucket A, `IP + identifier` at today's limit (`spec.limit`). The
 *    identifier is SHA-256-hashed (a refresh token never sits in a key or a
 *    log). Missing / non-string / blank → the IP-only tracker at the same
 *    limit: leaving the field out can't dodge bucket A.
 *  - `identifier: 'none'` (`/auth/google`) → bucket B only.
 *
 * Built like BugbotHandoffThrottlerGuard (@nestjs/throttler 6.x): `canActivate`
 * is overridden so limits and trackers come from the route metadata only,
 * never from `@Throttle` / `ThrottlerModule`; `handleRequest` does the
 * counting, the headers and the 429 (ThrottlerException → ProblemDetails).
 */
@Injectable()
export class AuthRateLimitGuard extends ThrottlerGuard {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const spec = this.specOf(context);
    const req = context.switchToHttp().getRequest<RawAuthRequest>();
    const ip = ipTracker(req);

    await this.count(context, AUTH_IP_CEILING_THROTTLER_NAME, spec.ceiling, spec.ttl, ip);
    if (spec.identifier === 'none') return true;

    const id = hashedIdentifier(spec.identifier, req);
    const tracker = id === undefined ? ip : `${ip}${AUTH_IDENTIFIER_TRACKER_SEPARATOR}${id}`;
    return this.count(context, AUTH_IDENTIFIER_THROTTLER_NAME, spec.limit, spec.ttl, tracker);
  }

  private specOf(context: ExecutionContext): AuthRateLimitSpec {
    const spec = this.reflector.get<AuthRateLimitSpec | undefined>(
      AUTH_RATE_LIMIT_KEY,
      context.getHandler(),
    );
    // Only reachable if the guard is mounted by hand instead of through
    // `@AuthRateLimit`. Fail loudly (500, logged with the stack by the
    // ProblemDetails filter) rather than let the route through unlimited.
    if (!spec) {
      throw new InternalServerErrorException(
        'AuthRateLimitGuard mounted on a route without @AuthRateLimit',
      );
    }
    return spec;
  }

  /** One bucket: increments, sets the headers, throws the 429 when over. */
  private count(
    context: ExecutionContext,
    name: string,
    limit: number,
    ttl: number,
    tracker: string,
  ): Promise<boolean> {
    return this.handleRequest({
      context,
      limit,
      ttl,
      blockDuration: ttl,
      // `ignoreUserAgents` / `setHeaders` set explicitly so handleRequest never
      // falls back to the module-wide common options.
      throttler: { name, limit, ttl, ignoreUserAgents: [], setHeaders: true },
      getTracker: () => tracker,
      generateKey: (ctx, trackerString, throttlerName) =>
        this.generateKey(ctx, trackerString, throttlerName),
    });
  }
}

/** SHA-256 (hex) of the route's identifier, or undefined when there is none. */
function hashedIdentifier(
  kind: Exclude<AuthRateLimitIdentifier, 'none'>,
  req: RawAuthRequest,
): string | undefined {
  const raw = rawIdentifier(kind, req);
  return raw === undefined ? undefined : createHash('sha256').update(raw).digest('hex');
}

function rawIdentifier(
  kind: Exclude<AuthRateLimitIdentifier, 'none'>,
  req: RawAuthRequest,
): string | undefined {
  switch (kind) {
    case 'login':
      return nonBlank(stringField(req.body, 'login')?.trim().toLowerCase());
    case 'sessionToken':
      return nonBlank(stringField(req.body, 'sessionToken'));
    case 'refreshCookie':
      return nonBlank(stringField(req.cookies, COOKIE_REFRESH));
  }
}

/** `source[field]` when `source` is a plain object and the value a string. */
function stringField(source: unknown, field: string): string | undefined {
  if (typeof source !== 'object' || source === null || Array.isArray(source)) {
    return undefined;
  }
  if (!Object.prototype.hasOwnProperty.call(source, field)) return undefined;
  const value: unknown = (source as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}

function nonBlank(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined;
}
