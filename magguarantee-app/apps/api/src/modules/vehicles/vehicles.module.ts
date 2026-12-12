import { Module } from '@nestjs/common';

import { CarriersModule } from '../carriers/carriers.module';
import { DataFillModeModule } from '../data-fill-mode/data-fill-mode.module';
import { GpsDevicesModule } from '../gps-devices/gps-devices.module';
import { GuaranteeWatchdogModule } from '../guarantee-watchdog/guarantee-watchdog.module';
import { KmCalcModule } from '../km-calc/km-calc.module';
import { KontrolaConfigModule } from '../kontrola-config/kontrola-config.module';
import { StorageModule } from '../storage/storage.module';
import { TeamsModule } from '../teams/teams.module';
import { UsersModule } from '../users/users.module';
import { DailyKmImportController } from './daily-km-import.controller';
import { DailyKmImportRepository } from './daily-km-import.repository';
import { DailyKmImportService } from './daily-km-import.service';
import { VehicleAttachmentsRepository } from './vehicle-attachments.repository';
import { VehicleDailyKmRepository } from './vehicle-daily-km.repository';
import { VehicleDailyKmService } from './vehicle-daily-km.service';
import { VehicleDelegationStatusRepository } from './vehicle-delegation-status.repository';
import { VehiclePlannerAssignmentsRepository } from './vehicle-planner-assignments.repository';
import { VehiclePlannerTransfersRepository } from './vehicle-planner-transfers.repository';
import { VehiclesController } from './vehicles.controller';
import { VehiclesRepository } from './vehicles.repository';
import { VehiclesService } from './vehicles.service';

@Module({
  imports: [
    UsersModule,
    CarriersModule,
    StorageModule,
    TeamsModule,
    // Guarantee Watchdog — agreement-toggle hook: on true→false the vehicles
    // service resolves the open idle episode (agreement_off).
    GuaranteeWatchdogModule,
    // docs/31 §5.2 — the km-board's guarantee-day calendar reads the live week
    // limits (KmCalcService) and the low-km threshold (app_config).
    KmCalcModule,
    KontrolaConfigModule,
    // docs/31 §6.2 — the vehicle form's GPS device number is linked to the
    // registry «Urządzenia GPS»; soft-delete releases the device.
    GpsDevicesModule,
    // docs/37 — the data-fill mode snapshot of `POST /vehicles`.
    DataFillModeModule,
  ],
  // docs/34 — «Importuj z Frame» (km board file import) sits next to the km
  // board it writes; it reads the GPS registry (GpsDevicesModule).
  controllers: [VehiclesController, DailyKmImportController],
  providers: [
    VehiclesService,
    VehiclesRepository,
    VehicleAttachmentsRepository,
    VehicleDailyKmService,
    VehicleDailyKmRepository,
    VehicleDelegationStatusRepository,
    DailyKmImportService,
    DailyKmImportRepository,
    // docs/29 — the planista journal + transfer requests. Owned here (they are
    // vehicle data, and `VehiclesService` cancels a pending request on
    // deactivation); the workflow lives in `PlannerTransfersModule`.
    VehiclePlannerTransfersRepository,
    VehiclePlannerAssignmentsRepository,
  ],
  exports: [
    VehiclesService,
    VehiclesRepository,
    VehicleDailyKmRepository,
    VehicleDelegationStatusRepository,
    VehiclePlannerTransfersRepository,
    VehiclePlannerAssignmentsRepository,
  ],
})
export class VehiclesModule {}
