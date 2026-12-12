import { Module } from '@nestjs/common';

import { DelegationNoticesModule } from '../delegation-notices/delegation-notices.module';
import { DelegationStaleCancelRepository } from './delegation-stale-cancel.repository';
import { DelegationStaleCancelService } from './delegation-stale-cancel.service';

/**
 * Stale-wyjazd auto-cancel (docs/33 §4.1; docs/16 «Delegation stale cancel»).
 * Holds the daily 06:55 `@Cron` that cancels every `zgloszony` wyjazd still
 * hanging one full Polish working day after its planned day and mails the
 * carrier, opiekun and planista. NO controller — like the other crons there is
 * no manual-run route; admins find the result with
 * `GET /delegations?cancelReason=auto_stale` and undo it with
 * `POST /delegations/:id/restore`. `ScheduleModule.forRoot()` is wired once at
 * the app root; registering the service provider is enough for the scheduler.
 *
 * Imports `DelegationNoticesModule` (the digest + recipients) — NOT
 * `DelegationsModule`: the AppConfig reader is the pure
 * `delegations/delegation-time-config.ts`. `PrismaService`, `ConfigService`,
 * `AuditWriter` and `OpsAlertService` are globally provided.
 */
@Module({
  imports: [DelegationNoticesModule],
  providers: [DelegationStaleCancelService, DelegationStaleCancelRepository],
})
export class DelegationStaleCancelModule {}
