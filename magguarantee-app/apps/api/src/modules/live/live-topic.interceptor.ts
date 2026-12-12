import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Observable } from 'rxjs';

import { LIVE_TAB_ID_HEADER } from '@magguarantee/shared';

import { LIVE_EVENT_BUS, LIVE_TAB_ID_PATTERN } from './live.constants';
import type { LiveEventBus } from './live-event-bus';
import { liveTopicsOf } from './live-topic.decorator';

/** Methods that never publish (docs/35 decision 8: «не-GET запрос»). */
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The slice of the Express request / response the interceptor reads. */
interface LiveRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
}
interface LiveResponse {
  statusCode: number;
  once(event: 'finish', listener: () => void): unknown;
}

/**
 * Publishes the `@LiveTopic` topics of a successful mutating request
 * (docs/35 decision 8). Global (`APP_INTERCEPTOR` in `LiveModule`).
 *
 * The publish happens on the response's `finish` — once the response has been
 * written — and only for a status below 400. NOT from a `tap` on the handler's
 * result: Nest runs `APP_INTERCEPTOR`s in registration order, and if this one
 * sat INSIDE `AuditInterceptor`, a `tap` would fire before the audit
 * `$transaction` commits, so a client could re-read the data before it is
 * written. Nest writes the response only after every interceptor's observable
 * has emitted, so `finish` is after the commit whatever the order (pinned by
 * `live-topic.interceptor.spec.ts`).
 *
 * `origin` = the `X-Tab-Id` header when it is uuid-shaped, else `null`
 * (decision 13 — the author tab skips its own echo).
 */
@Injectable()
export class LiveTopicInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @Inject(LIVE_EVENT_BUS) private readonly bus: LiveEventBus,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest<LiveRequest>();
    if (READ_METHODS.has((req.method ?? 'GET').toUpperCase())) return next.handle();

    const topics = liveTopicsOf(this.reflector, context);
    if (!topics || topics.length === 0) return next.handle();

    const origin = liveOriginOf(req.headers);
    const res = http.getResponse<LiveResponse>();
    res.once('finish', () => {
      if (res.statusCode >= 400) return;
      this.bus.publish({ topics, origin });
    });
    return next.handle();
  }
}

/** `X-Tab-Id` when it is a single uuid-shaped value; anything else → `null`. */
export function liveOriginOf(
  headers: Record<string, string | string[] | undefined> | undefined,
): string | null {
  const value = headers?.[LIVE_TAB_ID_HEADER.toLowerCase()];
  return typeof value === 'string' && LIVE_TAB_ID_PATTERN.test(value) ? value : null;
}
