import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';

import {
  BugbotHandoffQuerySchema,
  type BugbotHandoffQuery,
  type BugbotHandoffResponse,
} from '@magguarantee/shared';

import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  CurrentUser,
  type AuthUser,
} from '../../auth/decorators/current-user.decorator';
import { AuthenticatedOnly } from '../../auth/decorators/authenticated-only.decorator';
import { BugbotHandoffThrottlerGuard } from './bugbot-handoff-throttler.guard';
import { BugbotHandoffService } from './bugbot-handoff.service';

/**
 * `GET /api/v1/integrations/bugbot/handoff?kind=bug|idea&locale=pl|en`
 * per docs/13-api-design.md#external-integrations.
 *
 * Auth: the global JwtAuthGuard; every role may report a bug, so the route is
 * `@AuthenticatedOnly` rather than `@RequirePermission` (docs/25 B5). `kind=idea`
 * needs `bugbot.submit_idea` (admin only) — a 403 from the service via `can()`,
 * because the rule depends on a query parameter, not on the route.
 *
 * Rate limit: the global 300/min per user stays as is; BugbotHandoffThrottlerGuard
 * adds its own 10/min per user (see the guard for why it is not a `@Throttle`).
 *
 * No `@Audit`: a GET that changes nothing here. The response carries a
 * one-time sign-in credential, hence `Cache-Control: no-store`; it is never
 * logged (pino-http logs neither query strings nor response bodies).
 */
@Controller('integrations/bugbot')
@UseGuards(BugbotHandoffThrottlerGuard)
export class BugbotHandoffController {
  constructor(private readonly handoff: BugbotHandoffService) {}

  @Get('handoff')
  @AuthenticatedOnly(
    'Bug reports are open to every role; kind=idea is the bugbot.submit_idea capability checked in BugbotHandoffService.',
  )
  @Header('Cache-Control', 'no-store')
  createHandoff(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(BugbotHandoffQuerySchema)) query: BugbotHandoffQuery,
  ): Promise<BugbotHandoffResponse> {
    return this.handoff.createHandoff(user, query);
  }
}
