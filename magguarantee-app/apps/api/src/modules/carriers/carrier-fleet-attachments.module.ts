import { Module } from '@nestjs/common';

import { DriversModule } from '../drivers/drivers.module';
import { TrailersModule } from '../trailers/trailers.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { CarrierFleetAttachmentsController } from './carrier-fleet-attachments.controller';
import { CarrierFleetAttachmentsRepository } from './carrier-fleet-attachments.repository';
import { CarrierFleetAttachmentsService } from './carrier-fleet-attachments.service';

/**
 * Carrier-scoped fleet uploads of the «Dokumenty» tab (docs/30 §3 row 10).
 *
 * A module of its own — like `CarrierReadinessModule` — because it needs the
 * fleet services (`attachFile` of vehicles / trailers / drivers), and those
 * modules already import `CarriersModule`: putting the controller into
 * `CarriersModule` would close an import cycle.
 */
@Module({
  imports: [VehiclesModule, TrailersModule, DriversModule],
  controllers: [CarrierFleetAttachmentsController],
  providers: [CarrierFleetAttachmentsService, CarrierFleetAttachmentsRepository],
})
export class CarrierFleetAttachmentsModule {}
