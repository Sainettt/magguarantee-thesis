import { Module } from '@nestjs/common';

import { KmCalcModule } from '../km-calc/km-calc.module';
import { KontrolaConfigModule } from '../kontrola-config/kontrola-config.module';
import { MailModule } from '../mail/mail.module';
import { LowKmAlertRepository } from './low-km-alert.repository';
import { LowKmAlertService } from './low-km-alert.service';

/**
 * Low-km alert module (docs/31 §3 п. 10–12, §5.4; docs/16 «Low-km alert»).
 * Holds the daily 13:00 `@Cron` that mails every planista his vehicles'
 * unexplained «poniżej progu» days of the last 7 days. NO controller — like
 * the other digest crons there is no manual-run route; the in-app view of the
 * same days is the planista's km board. `ScheduleModule.forRoot()` is wired
 * once at the app root; registering the service provider is enough for the
 * scheduler to discover its `@Cron`.
 *
 * Imports `KmCalcModule` (`resolveWeekLimits` — the guarantee-day calendar)
 * and `KontrolaConfigModule` (`km_low_threshold`): the same providers the km
 * board classifies its cells with. `MailModule` for the digest template.
 * `PrismaService` / `ConfigService` / `OpsAlertService` are globally provided.
 */
@Module({
  imports: [MailModule, KmCalcModule, KontrolaConfigModule],
  providers: [LowKmAlertService, LowKmAlertRepository],
})
export class LowKmAlertModule {}
