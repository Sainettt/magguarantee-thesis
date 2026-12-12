import { forwardRef, Module } from '@nestjs/common';

import { CarrierReadinessModule } from '../carriers/carrier-readiness.module';
import { CarriersModule } from '../carriers/carriers.module';
import { DelegationsModule } from '../delegations/delegations.module';
import { DriversModule } from '../drivers/drivers.module';
import { KmCalcModule } from '../km-calc/km-calc.module';
import { MailModule } from '../mail/mail.module';
import { StorageModule } from '../storage/storage.module';
import { TrailersModule } from '../trailers/trailers.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { ClaimAttachmentsController } from './claim-attachments.controller';
import { ClaimAttachmentsRepository } from './claim-attachments.repository';
import { ClaimAttachmentsService } from './claim-attachments.service';
import { ClaimsController } from './claims.controller';
import { ClaimsRepository } from './claims.repository';
import { ClaimsService } from './claims.service';
import { NrZglService } from './nr-zgl.service';

/**
 * Phase 3 — Claims module.
 *
 * Composes the per-feature ownership repositories (vehicle / driver /
 * trailer) so the service can validate ownership without re-implementing
 * the queries. KmCalcModule is imported for live preview + submit math.
 */
@Module({
  imports: [
    KmCalcModule,
    CarriersModule,
    // docs/36 decision 10 — the «braki danych» block of a wniosek / reklamacja
    // (`CarrierReadinessService.claimDataIncomplete`).
    CarrierReadinessModule,
    VehiclesModule,
    DriversModule,
    TrailersModule,
    MailModule,
    // Approver-authorization confirmation screenshot upload (S3-backed).
    StorageModule,
    // Phase 7 REWORK (2026-06-20 #4) — submit derives the period/ownership from
    // the chosen outing (`DelegationsRepository`). DelegationsModule imports
    // ClaimsModule back (for the `returned()` auto-recalc), so the cycle is
    // broken with `forwardRef` on both sides.
    forwardRef(() => DelegationsModule),
  ],
  controllers: [ClaimsController, ClaimAttachmentsController],
  providers: [
    ClaimsService,
    ClaimsRepository,
    NrZglService,
    ClaimAttachmentsService,
    ClaimAttachmentsRepository,
  ],
  exports: [ClaimsService, ClaimsRepository, NrZglService],
})
export class ClaimsModule {}
