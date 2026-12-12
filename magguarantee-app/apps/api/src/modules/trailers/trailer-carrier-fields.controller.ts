import { Body, Controller, Param, Patch, UseGuards } from '@nestjs/common';

import {
  UpdateTrailerCarrierFieldsSchema,
  UuidSchema,
  type TrailerDto,
  type UpdateTrailerCarrierFieldsDto,
} from '@magguarantee/shared';

import { Audit } from '../../common/audit';
import { CarrierOwns, CarrierOwnershipGuard } from '../../common/guards';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, type AuthUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { LiveTopic } from '../live/live-topic.decorator';
import { TrailersService } from './trailers.service';

/**
 * «Pola przewoźnika» of a trailer (docs/38, customer decision 2026-11-13) —
 *
 *   PATCH /carriers/:id/trailers/:trailerId/carrier-fields   { mats, matsCount? }
 *
 * The carrier fills in his trailer's mats in his own panel. JSON, the body is
 * `UpdateTrailerCarrierFieldsSchema` — exactly the `CARRIER_OWNED_FIELDS.trailer`
 * keys, `.strict()`: any other trailer field is 400, so this never widens into
 * a general trailer edit (`fleet.write` stays staff-only). The shared count
 * rule applies (400 on a ticked box without a usable count).
 *
 * `fleet.carrier_fields.write` — przewoznik (role right, never per user) and
 * admin; not the opiekun. `@CarrierOwns('id','param','carrierId')` ties `:id`
 * to the calling przewoźnik (another carrier → 403); the service then requires
 * `:trailerId` to be a live trailer OF that carrier (404). Path shape as the
 * carrier fleet uploads (`POST /carriers/:id/trailers/:trailerId/attachments`).
 *
 * Applies at once, no notification (decisions 5, 8). Audited with before /
 * after; `@LiveTopic('vehicle', 'carrier')` refreshes the staff fleet and
 * carrier screens (the carrier has no live stream — his own screen refetches
 * on the mutation's answer).
 */
@Controller('carriers/:id/trailers/:trailerId/carrier-fields')
@UseGuards(CarrierOwnershipGuard)
export class TrailerCarrierFieldsController {
  constructor(private readonly trailers: TrailersService) {}

  @Patch()
  @LiveTopic('vehicle', 'carrier')
  @RequirePermission('fleet.carrier_fields.write')
  @CarrierOwns('id', 'param', 'carrierId')
  @Audit({
    action: 'updateTrailerCarrierFields',
    targetType: 'Trailer',
    targetKey: (req) => req.params?.trailerId,
  })
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('trailerId', new ZodValidationPipe(UuidSchema)) trailerId: string,
    @Body(new ZodValidationPipe(UpdateTrailerCarrierFieldsSchema)) dto: UpdateTrailerCarrierFieldsDto,
  ): Promise<TrailerDto> {
    return this.trailers.updateCarrierFields(id, trailerId, dto, user);
  }
}
