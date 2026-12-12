import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import {
  PushSubscribeBodySchema,
  PushUnsubscribeBodySchema,
  type PushConfigResponse,
  type PushSubscribeBody,
  type PushSubscriptionDto,
  type PushTestResponse,
  type PushUnsubscribeBody,
} from '@magguarantee/shared';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuthenticatedOnly } from '../auth/decorators/authenticated-only.decorator';
import { CurrentUser, type AuthUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { NoLiveTopic } from '../live/live-topic.decorator';
import { PUSH_TEST_RATE_LIMIT } from './push.constants';
import { PushService } from './push.service';

/**
 * `/api/v1/push` — Web Push for eksport and weryfikator (docs/35 §4.4,
 * decisions 15–22, 32–37; docs/13 «Web Push»).
 *
 * Gate: `push.subscribe` (eksport, weryfikator; never per user) — except
 * DELETE, which any signed-in user may call so that sign-out removes the
 * browser's subscription even after the right was revoked (decision 36).
 *
 * Push off (no VAPID in env): `GET /config` → `{ enabled: false, … }`;
 * `POST /subscriptions` and `POST /test` → 404 `PUSH_NOT_CONFIGURED`.
 *
 * No `@Audit` on the mutations (allowlisted in
 * `audit-coverage.inverse.spec.ts`): browser-session plumbing like
 * `/auth/refresh`, and the subscription itself is a credential. `@NoLiveTopic`:
 * no staff screen shows subscriptions.
 */
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get('config')
  @RequirePermission('push.subscribe')
  config(): PushConfigResponse {
    return this.push.getConfig();
  }

  /** Upsert by endpoint — re-binding on every panel open is the normal case, hence 200. */
  @Post('subscriptions')
  @RequirePermission('push.subscribe')
  @NoLiveTopic('a browser credential of the caller; no staff screen shows push subscriptions')
  @HttpCode(HttpStatus.OK)
  subscribe(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(PushSubscribeBodySchema)) body: PushSubscribeBody,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<PushSubscriptionDto> {
    return this.push.subscribe(user, body, userAgent);
  }

  @Delete('subscriptions')
  @AuthenticatedOnly(
    "Sign-out removes this browser's push subscription even after push.subscribe was revoked; only the caller's own row is ever deleted (docs/35 decision 36).",
  )
  @NoLiveTopic('a browser credential of the caller; no staff screen shows push subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsubscribe(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(PushUnsubscribeBodySchema)) body: PushUnsubscribeBody,
  ): Promise<void> {
    return this.push.unsubscribe(user, body);
  }

  /** «Wyślij test» — 202: the pushes are only queued. 5 / min / user (decision 36). */
  @Post('test')
  @RequirePermission('push.subscribe')
  @NoLiveTopic('only queues test pushes to the caller’s own browsers')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: PUSH_TEST_RATE_LIMIT })
  sendTest(@CurrentUser() user: AuthUser): Promise<PushTestResponse> {
    return this.push.sendTest(user);
  }
}
