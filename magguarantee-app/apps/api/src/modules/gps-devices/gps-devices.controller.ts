import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import {
  CreateGpsDeviceSchema,
  GpsDeviceListQuerySchema,
  GpsDeviceTransitionSchema,
  MountGpsDeviceSchema,
  MountableVehiclesQuerySchema,
  UnmountGpsDeviceSchema,
  UpdateGpsDeviceSchema,
  UuidSchema,
  type CreateGpsDeviceDto,
  type GpsDeviceDto,
  type GpsDeviceListQuery,
  type GpsDeviceListResponse,
  type GpsDeviceTransitionDto,
  type MountGpsDeviceDto,
  type MountableVehiclesQuery,
  type MountableVehiclesResponse,
  type UnmountGpsDeviceDto,
  type UpdateGpsDeviceDto,
} from '@magguarantee/shared';

import { Audit, type AuditableRequest } from '../../common/audit';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { GPS_DEVICE_AUDIT } from './gps-devices.constants';
import { GpsDevicesService } from './gps-devices.service';
import { LiveTopic } from '../live/live-topic.decorator';

/** `targetKey` of the per-device routes: the `:id` path param. */
const byIdParam = (req: AuditableRequest): string | undefined => req.params?.id;

/**
 * The GPS device registry «Urządzenia GPS» — `/api/v1/gps-devices` (docs/31
 * §6.2; docs/13 «GPS devices»; docs/14 §20.9).
 *
 * Gates (global `PermissionsGuard`; who holds what is `ROLE_PERMISSIONS`):
 *  - `gps_devices.read`   — the list (admin, opiekun);
 *  - `gps_devices.manage` — create, edit (ID + note), mount / unmount,
 *    serwis ⇄ wolny, delete, and the mount dialog's vehicle list (admin,
 *    opiekun);
 *  - `gps_devices.rename` — not a route gate: the service's capability check
 *    on `number` in the PATCH body (admin only, 403
 *    `GPS_DEVICE_RENAME_FORBIDDEN`; owner decision 2026-11-06).
 * No ownership decorators: devices are myfloat property, the registry has no
 * carrier scope (see `GpsDevicesService`). Every mutation is `@Audit`
 * (`GpsDevice`, key = the device id) and runs in the interceptor's
 * transaction together with its audit row.
 *
 * `mountable-vehicles` is declared before `:id` routes (literal segment first).
 */
@Controller('gps-devices')
export class GpsDevicesController {
  constructor(private readonly devices: GpsDevicesService) {}

  @Get()
  @RequirePermission('gps_devices.read')
  async list(
    @Query(new ZodValidationPipe(GpsDeviceListQuerySchema)) query: GpsDeviceListQuery,
  ): Promise<GpsDeviceListResponse> {
    return this.devices.list(query);
  }

  @Get('mountable-vehicles')
  @RequirePermission('gps_devices.manage')
  async mountableVehicles(
    @Query(new ZodValidationPipe(MountableVehiclesQuerySchema)) query: MountableVehiclesQuery,
  ): Promise<MountableVehiclesResponse> {
    return this.devices.mountableVehicles(query);
  }

  @Post()
  @LiveTopic('vehicle')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('gps_devices.manage')
  @Audit({
    action: GPS_DEVICE_AUDIT.create,
    targetType: GPS_DEVICE_AUDIT.targetType,
    targetKey: (_req, result) => (result as { id?: string } | undefined)?.id,
  })
  async create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateGpsDeviceSchema)) dto: CreateGpsDeviceDto,
  ): Promise<GpsDeviceDto> {
    return this.devices.create(user, dto);
  }

  @Patch(':id')
  @LiveTopic('vehicle')
  @RequirePermission('gps_devices.manage')
  @Audit({
    action: GPS_DEVICE_AUDIT.update,
    targetType: GPS_DEVICE_AUDIT.targetType,
    targetKey: byIdParam,
  })
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateGpsDeviceSchema)) dto: UpdateGpsDeviceDto,
  ): Promise<GpsDeviceDto> {
    return this.devices.update(user, id, dto);
  }

  @Post(':id/mount')
  @LiveTopic('vehicle', 'carrier') // carrier: adding `gpsAgreementScan` changes «Braki we flocie» (docs/37 decision 9)
  @HttpCode(HttpStatus.OK)
  @RequirePermission('gps_devices.manage')
  @Audit({
    action: GPS_DEVICE_AUDIT.mount,
    targetType: GPS_DEVICE_AUDIT.targetType,
    targetKey: byIdParam,
  })
  async mount(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(MountGpsDeviceSchema)) dto: MountGpsDeviceDto,
  ): Promise<GpsDeviceDto> {
    return this.devices.mount(user, id, dto);
  }

  @Post(':id/unmount')
  @LiveTopic('vehicle', 'carrier') // carrier: dropping `gpsAgreementScan` changes «Braki danych» (docs/37)
  @HttpCode(HttpStatus.OK)
  @RequirePermission('gps_devices.manage')
  @Audit({
    action: GPS_DEVICE_AUDIT.unmount,
    targetType: GPS_DEVICE_AUDIT.targetType,
    targetKey: byIdParam,
  })
  async unmount(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(UnmountGpsDeviceSchema)) dto: UnmountGpsDeviceDto,
  ): Promise<GpsDeviceDto> {
    return this.devices.unmount(user, id, dto);
  }

  @Post(':id/serwis')
  @LiveTopic('vehicle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('gps_devices.manage')
  @Audit({
    action: GPS_DEVICE_AUDIT.toService,
    targetType: GPS_DEVICE_AUDIT.targetType,
    targetKey: byIdParam,
  })
  async toService(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(GpsDeviceTransitionSchema)) dto: GpsDeviceTransitionDto,
  ): Promise<GpsDeviceDto> {
    return this.devices.toService(user, id, dto);
  }

  @Post(':id/wolny')
  @LiveTopic('vehicle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('gps_devices.manage')
  @Audit({
    action: GPS_DEVICE_AUDIT.toFree,
    targetType: GPS_DEVICE_AUDIT.targetType,
    targetKey: byIdParam,
  })
  async toFree(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(GpsDeviceTransitionSchema)) dto: GpsDeviceTransitionDto,
  ): Promise<GpsDeviceDto> {
    return this.devices.toFree(user, id, dto);
  }

  @Delete(':id')
  @LiveTopic('vehicle')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('gps_devices.manage')
  @Audit({
    action: GPS_DEVICE_AUDIT.delete,
    targetType: GPS_DEVICE_AUDIT.targetType,
    targetKey: byIdParam,
  })
  async remove(@Param('id', new ZodValidationPipe(UuidSchema)) id: string): Promise<void> {
    await this.devices.remove(id);
  }
}
