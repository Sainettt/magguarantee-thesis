import { Module } from '@nestjs/common';

import { PendingMarksModule } from '../pending-marks/pending-marks.module';
import { GpsDevicesController } from './gps-devices.controller';
import { GpsDevicesRepository } from './gps-devices.repository';
import { GpsDevicesService } from './gps-devices.service';
import { VehicleGpsLinkService } from './vehicle-gps-link.service';

/**
 * The GPS device registry «Urządzenia GPS» (docs/31 §6, stage 10):
 * `/api/v1/gps-devices` plus `VehicleGpsLinkService`, which `VehiclesModule`
 * imports for the device number of the vehicle form, the vehicle soft-delete
 * release and the create rollback, and `CarriersModule` for the release of
 * the fleet's devices on the carrier soft-delete. Depends on nothing but the
 * global `PrismaService` / audit interceptor — `VehiclesModule` and
 * `CarriersModule` import this module, never the other way round.
 */
@Module({
  imports: [PendingMarksModule],
  controllers: [GpsDevicesController],
  providers: [GpsDevicesRepository, GpsDevicesService, VehicleGpsLinkService],
  exports: [GpsDevicesRepository, VehicleGpsLinkService],
})
export class GpsDevicesModule {}
