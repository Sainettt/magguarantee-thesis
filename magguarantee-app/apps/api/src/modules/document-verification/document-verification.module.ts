import { Module } from '@nestjs/common';

import { MailModule } from '../mail/mail.module';
import { PendingMarksModule } from '../pending-marks/pending-marks.module';
import { StorageModule } from '../storage/storage.module';
import { DocumentVerificationController } from './document-verification.controller';
import { DocumentVerificationRepository } from './document-verification.repository';
import { DocumentVerificationService } from './document-verification.service';

/**
 * «Weryfikacja dokumentów» (docs/30 stage 4): the queue of `pending` files of
 * all four attachment tables, approve / reject, the file download and the
 * rejection mail. Owns its own repository over the four attachment models —
 * it does not import the carriers / fleet modules (their services are scoped
 * by ownership; this queue is global by decision).
 */
@Module({
  imports: [StorageModule, MailModule, PendingMarksModule],
  controllers: [DocumentVerificationController],
  providers: [DocumentVerificationService, DocumentVerificationRepository],
})
export class DocumentVerificationModule {}
