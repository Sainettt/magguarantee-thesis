import { Controller, Get, Inject, Logger, Res } from '@nestjs/common';
import type { Response } from 'express';

import { CurrentUser, type AuthUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { LIVE_EVENT_BUS, LIVE_STREAM_FALLBACK_LIFETIME_MS } from './live.constants';
import type { LiveEventBus } from './live-event-bus';
import { SseConnection } from './sse-connection';

/**
 * `GET /api/v1/live/stream` — live updates over SSE (docs/35 §4.1,
 * docs/13 «Live updates»).
 *
 * `live.subscribe` (every staff role, never przewoznik — decisions 2, 9).
 * Permissions are checked on connect only; the stream therefore lives no
 * longer than the access token that opened it and the server ends it at the
 * token's `exp` (decision 11). The client reconnects and refreshes through its
 * single-flight `refreshOnce()`.
 *
 * Raw `@Res()` handler (not `@Sse()`): the protocol needs a `: ping` comment
 * frame, which `@Sse()` cannot send. No `@Audit` (a read), no `@LiveTopic`
 * (a GET). The global throttler counts one hit per connection.
 */
@Controller('live')
export class LiveController {
  private readonly logger = new Logger(LiveController.name);

  constructor(@Inject(LIVE_EVENT_BUS) private readonly bus: LiveEventBus) {}

  @Get('stream')
  @RequirePermission('live.subscribe')
  stream(@CurrentUser() user: AuthUser, @Res() res: Response): void {
    const closeAtMs =
      user.exp !== undefined ? user.exp * 1000 : Date.now() + LIVE_STREAM_FALLBACK_LIFETIME_MS;
    SseConnection.open({
      res,
      events: this.bus.stream(),
      closeAtMs,
      logger: this.logger,
      userId: user.sub,
    });
  }
}
