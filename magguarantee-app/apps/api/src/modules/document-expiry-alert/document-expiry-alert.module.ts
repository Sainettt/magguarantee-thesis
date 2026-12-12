import { Module } from '@nestjs/common';

import { MailModule } from '../mail/mail.module';
import { DocumentExpiryAlertRepository } from './document-expiry-alert.repository';
import { DocumentExpiryAlertService } from './document-expiry-alert.service';

/**
 * Document-expiry alert module (docs/30 §3 rows 7, 9, decisions C, D; docs/16
 * «Document-expiry alert»). Holds the daily 07:30 `@Cron` that mails one
 * digest per carrier and one per opiekun when an approved document file
 * reaches a deeper expiry stage. NO controller — the watchdog and the
 * vehicle-removal alert expose no manual-run route either; the in-app view of
 * the same files is `GET /alerts`. `ScheduleModule.forRoot()` is wired once at
 * the app root; registering the service provider is enough for the scheduler
 * to discover its `@Cron`.
 *
 * Imports `MailModule` (the two digest templates, the batch enqueue and the
 * `MailCompensationRegistry`). The file predicates are plain functions
 * imported from `alerts/alerts.repository.ts` — no `AlertsModule` import.
 * `PrismaService` / `ConfigService` / `OpsAlertService` are globally provided.
 */
@Module({
  imports: [MailModule],
  providers: [DocumentExpiryAlertService, DocumentExpiryAlertRepository],
})
export class DocumentExpiryAlertModule {}
