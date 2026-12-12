import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import {
  UploadDriverAttachmentSchema,
  UploadTrailerAttachmentSchema,
  UploadVehicleAttachmentSchema,
  UuidSchema,
  type DriverAttachmentDto,
  type TrailerAttachmentDto,
  type UploadDriverAttachmentDto,
  type UploadTrailerAttachmentDto,
  type UploadVehicleAttachmentDto,
  type VehicleAttachmentDto,
} from '@magguarantee/shared';

import { type UploadedFile as AttachmentFile } from '../../common/attachments';
import { Audit, type AuditableRequest } from '../../common/audit';
import {
  CarrierOwns,
  CarrierOwnershipGuard,
  OpiekunOwns,
  OpiekunOwnershipGuard,
} from '../../common/guards';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import {
  ATTACHMENT_FILE_FIELD,
  SINGLE_FILE_MULTIPART_OPTIONS,
} from './carrier-attachments.constants';
import { CarrierFleetAttachmentsService } from './carrier-fleet-attachments.service';
import { LiveTopic } from '../live/live-topic.decorator';

/** Audit action of the three routes (one action; `metadata.kind` tells them apart). */
const UPLOAD_ACTION = 'uploadCarrierFleetAttachment';

/** `targetKey` = the id of the attachment row the upload created. */
function createdAttachmentId(_req: AuditableRequest, result: unknown): string | undefined {
  return (result as { id?: string } | undefined)?.id;
}

/**
 * The vehicle upload body without its legacy `expiresAt` part. Vehicle
 * documents have no expiry since 2026-11-12 and `UploadVehicleAttachmentSchema`
 * is strict, so the part is dropped BEFORE validation, whatever its value (a
 * date, a malformed date, an empty part) — the upload itself goes through:
 * stale tabs after the 2026-11 release — remove later (then a date part is a
 * plain 400 `unrecognized_keys`).
 */
function withoutLegacyVehicleExpiry(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  const body: Record<string, unknown> = { ...(raw ?? {}) };
  delete body.expiresAt;
  return body;
}

/**
 * Carrier-scoped uploads into the carrier's fleet from the «Dokumenty» tab —
 * docs/30 §3 row 10, docs/13 «Carriers», docs/14 B.5b:
 *
 *   POST /carriers/:id/vehicles/:vehicleId/attachments
 *   POST /carriers/:id/trailers/:trailerId/attachments
 *   POST /carriers/:id/drivers/:driverId/attachments
 *
 * Same contract as `POST /carriers/:id/attachments`: `multipart/form-data` with
 * one `file` part + a `category` text part (the kind's
 * `Upload*AttachmentSchema`). Trailer / driver files also take `expiresAt`,
 * checked by the category's rule: a driver ADR needs a date (422
 * `DOCUMENT_EXPIRY_REQUIRED` without one); a certyfikat XL takes none since
 * 2026-11-23 (a date → 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`). Vehicle files take
 * none since 2026-11-12 (a legacy `expiresAt` part is ignored, see
 * {@link withoutLegacyVehicleExpiry}). A staff upload of a certyfikat XL
 * (`approved`) turns its trailer «Jest, nieważny» into «Jest, ważny»
 * (`TrailersService.attachFile`, owner decision 2026-11-23). The same multer options, `carrier_documents.add` (admin / opiekun by role,
 * a przewoznik through the B6 grant) and the same two ownership guards on the
 * carrier `:id` — `@OpiekunOwns` / `@CarrierOwns('id','param','carrierId')`.
 * The service then requires the entity to be a live one OF that carrier
 * (404). Response: the kind's attachment DTO with the lifecycle fields; a
 * przewoznik's file is `pending`, a staff file `approved`.
 *
 * `@Audit({ manualTransaction: true })`: the upload puts bytes to MinIO, which
 * must not run inside a DB transaction (the kind's `attachFile` compensates a
 * failed row insert by deleting the object). Metadata `{ kind, entityId,
 * category }`.
 */
@Controller('carriers/:id')
@UseGuards(OpiekunOwnershipGuard, CarrierOwnershipGuard)
export class CarrierFleetAttachmentsController {
  constructor(private readonly fleetFiles: CarrierFleetAttachmentsService) {}

  @Post('vehicles/:vehicleId/attachments')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('carrier_documents.add')
  @OpiekunOwns('id', 'param', 'carrierId')
  @CarrierOwns('id', 'param', 'carrierId')
  @UseInterceptors(FileInterceptor(ATTACHMENT_FILE_FIELD, SINGLE_FILE_MULTIPART_OPTIONS))
  @Audit({
    action: UPLOAD_ACTION,
    targetType: 'VehicleAttachment',
    targetKey: createdAttachmentId,
    manualTransaction: true,
  })
  async uploadToVehicle(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('vehicleId', new ZodValidationPipe(UuidSchema)) vehicleId: string,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFile() file: AttachmentFile | undefined,
  ): Promise<VehicleAttachmentDto> {
    const input: UploadVehicleAttachmentDto = new ZodValidationPipe(
      UploadVehicleAttachmentSchema,
    ).transform(withoutLegacyVehicleExpiry(rawBody), { type: 'body' });
    return this.fleetFiles.uploadToVehicle(user, id, vehicleId, input, file);
  }

  @Post('trailers/:trailerId/attachments')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('carrier_documents.add')
  @OpiekunOwns('id', 'param', 'carrierId')
  @CarrierOwns('id', 'param', 'carrierId')
  @UseInterceptors(FileInterceptor(ATTACHMENT_FILE_FIELD, SINGLE_FILE_MULTIPART_OPTIONS))
  @Audit({
    action: UPLOAD_ACTION,
    targetType: 'TrailerAttachment',
    targetKey: createdAttachmentId,
    manualTransaction: true,
  })
  async uploadToTrailer(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('trailerId', new ZodValidationPipe(UuidSchema)) trailerId: string,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFile() file: AttachmentFile | undefined,
  ): Promise<TrailerAttachmentDto> {
    const input: UploadTrailerAttachmentDto = new ZodValidationPipe(
      UploadTrailerAttachmentSchema,
    ).transform(rawBody ?? {}, { type: 'body' });
    return this.fleetFiles.uploadToTrailer(user, id, trailerId, input, file);
  }

  @Post('drivers/:driverId/attachments')
  @LiveTopic('carrier', 'document_verification')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('carrier_documents.add')
  @OpiekunOwns('id', 'param', 'carrierId')
  @CarrierOwns('id', 'param', 'carrierId')
  @UseInterceptors(FileInterceptor(ATTACHMENT_FILE_FIELD, SINGLE_FILE_MULTIPART_OPTIONS))
  @Audit({
    action: UPLOAD_ACTION,
    targetType: 'DriverAttachment',
    targetKey: createdAttachmentId,
    manualTransaction: true,
  })
  async uploadToDriver(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('driverId', new ZodValidationPipe(UuidSchema)) driverId: string,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFile() file: AttachmentFile | undefined,
  ): Promise<DriverAttachmentDto> {
    const input: UploadDriverAttachmentDto = new ZodValidationPipe(
      UploadDriverAttachmentSchema,
    ).transform(rawBody ?? {}, { type: 'body' });
    return this.fleetFiles.uploadToDriver(user, id, driverId, input, file);
  }
}
