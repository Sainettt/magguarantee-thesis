import { forwardRef, Module } from '@nestjs/common';

import { CarrierReadinessModule } from '../carriers/carrier-readiness.module';
import { CarriersModule } from '../carriers/carriers.module';
import { ClaimsModule } from '../claims/claims.module';
import { DelegationNoticesModule } from '../delegation-notices/delegation-notices.module';
import { DriversModule } from '../drivers/drivers.module';
import { GuaranteeWatchdogModule } from '../guarantee-watchdog/guarantee-watchdog.module';
import { ChatModule } from '../integrations/chat/chat.module';
import { MailModule } from '../mail/mail.module';
import { PushModule } from '../push/push.module';
import { TrailersModule } from '../trailers/trailers.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { DelegationsController } from './delegations.controller';
import { DelegationsRepository } from './delegations.repository';
import { DelegationsService } from './delegations.service';

@Module({
  imports: [
    CarriersModule,
    VehiclesModule,
    DriversModule,
    TrailersModule,
    CarrierReadinessModule,
    // Outbound Google Chat wyjazd notification fired from
    // `DelegationsService.add` after the delegation is created. Removed
    // 2026-07-28, restored 2026-08-07 (it is again the internal heads-up —
    // planista, dyspozytorzy, opiekun read the standing Chat space).
    ChatModule,
    // Phase 9 follow-up — outbound email on new wyjazd / vehicle ready.
    MailModule,
    // docs/35 stage 5 — Web Push to eksport (`add()`) / weryfikator (forward
    // `markReady()`). PushModule never imports this module back.
    PushModule,
    // Guarantee Watchdog — resolve-hook on `add()` closes the vehicle's open
    // idle episode instantly (banner clears without waiting for the cron).
    // `restore()` (docs/33 §4.2) calls the same hook.
    GuaranteeWatchdogModule,
    // docs/33 §4.2 — the «Przywróć» notice (carrier / opiekun / planista).
    DelegationNoticesModule,
    // Phase 7 REWORK (2026-06-20 #4) — the `returned()` transition calls the
    // claims auto-recalc (`ClaimsService.recalcFromDelegation`). ClaimsModule
    // imports DelegationsModule back (for `DelegationsRepository` on submit), so
    // the cycle is broken with `forwardRef` on both sides.
    forwardRef(() => ClaimsModule),
  ],
  controllers: [DelegationsController],
  providers: [DelegationsService, DelegationsRepository],
  exports: [DelegationsService, DelegationsRepository],
})
export class DelegationsModule {}
