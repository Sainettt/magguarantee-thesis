import { Module } from '@nestjs/common';

import { CarriersModule } from '../carriers/carriers.module';
import { GuaranteeWatchdogModule } from '../guarantee-watchdog/guarantee-watchdog.module';
import { KmCalcModule } from '../km-calc/km-calc.module';
import { KontrolaConfigModule } from '../kontrola-config/kontrola-config.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { KontrolaRepository } from './kontrola.repository';
import { KontrolaService } from './kontrola.service';
import { OpiekunController } from './opiekun.controller';
import { OpiekunService } from './opiekun.service';

/**
 * Phase 5 — Opiekun-scoped surface. Backs `/api/v1/opiekun/*`.
 *
 * `/opiekun/carriers` leans on `CarriersRepository` (re-exported from
 * `CarriersModule`). `/opiekun/kontrola` (docs/31 §4) has its own
 * `KontrolaRepository` for the scope reads and reuses, so the numbers cannot
 * drift from the screens they summarise: the vehicles module's delegation
 * state and km-board week read (`VehiclesModule`), the thresholds
 * (`KontrolaConfigModule`), the guarantee-day calendar's week limits
 * (`KmCalcModule`) and the watchdog's live computation for A5
 * (`GuaranteeWatchdogModule`).
 */
@Module({
  imports: [
    CarriersModule,
    VehiclesModule,
    KontrolaConfigModule,
    KmCalcModule,
    GuaranteeWatchdogModule,
  ],
  controllers: [OpiekunController],
  providers: [OpiekunService, KontrolaService, KontrolaRepository],
  exports: [OpiekunService],
})
export class OpiekunModule {}
