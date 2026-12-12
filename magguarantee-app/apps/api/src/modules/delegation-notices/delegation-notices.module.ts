import { Module } from '@nestjs/common';

import { MailModule } from '../mail/mail.module';
import { DelegationNoticesRepository } from './delegation-notices.repository';
import { DelegationNoticesService } from './delegation-notices.service';

/**
 * docs/33 wyjazd notices — the auto-cancel digest (§4.1) and the «Przywróć»
 * notice (§4.2), with their recipient resolution (carrier login mailbox,
 * opiekun, the wyjazd's planista). Imported by `DelegationsModule` (restore)
 * and `DelegationStaleCancelModule` (cron); depends only on `MailModule` plus
 * the global Prisma / Config providers, so neither import makes a cycle. No
 * controller.
 */
@Module({
  imports: [MailModule],
  providers: [DelegationNoticesService, DelegationNoticesRepository],
  exports: [DelegationNoticesService],
})
export class DelegationNoticesModule {}
