import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { AlertsController } from './alerts.controller';
import { AlertsRepository } from './alerts.repository';
import { AlertsService } from './alerts.service';

/**
 * Phase 5.2 / docs/30 — document-expiry alerts. Backs `GET /api/v1/alerts`.
 * Reads the four attachment tables (effective approved file per entity and
 * category) plus `Vehicle.fuelCardExpiry` / `Driver.licenseExpiry` via a
 * focused `AlertsRepository`; no writes, computed live per request. The email
 * side is the separate `document-expiry-alert` cron (docs/16).
 */
@Module({
  imports: [PrismaModule],
  controllers: [AlertsController],
  providers: [AlertsService, AlertsRepository],
  exports: [AlertsService],
})
export class AlertsModule {}
