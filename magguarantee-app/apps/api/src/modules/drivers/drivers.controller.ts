import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import type { z } from 'zod';

import {
  CreateDriverFillModeSchema,
  CreateDriverSchema,
  DeleteWithReasonSchema,
  DriverFiltersSchema,
  UpdateAttachmentExpirySchema,
  UpdateDriverSchema,
  UuidSchema,
  type CreateDriverDto,
  type CreateDriverFillModeDto,
  type DeleteWithReasonDto,
  type DriverAttachmentDto,
  type DriverDto,
  type DriverFilters,
  type UpdateAttachmentExpiryDto,
  type UpdateDriverDto,
} from '@magguarantee/shared';

import { Audit } from '../../common/audit';
import {
  CarrierOwnershipGuard,
  CarrierOwns,
  OpiekunOwnershipGuard,
  OpiekunOwns,
} from '../../common/guards';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { clientIp } from '../../common/utils/client-ip';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';
import {
  collectAndValidateUploads,
  type MultipartFiles,
} from './attachment-validation';
import {
  ATTACHMENT_FILE_FIELDS,
  MAX_ATTACHMENT_BYTES,
  MAX_FILES_PER_FIELD,
} from './driver-attachments.constants';
import { coerceDriverMultipartBody } from './multipart-coerce';
import { DriversService } from './drivers.service';
import { LiveTopic } from '../live/live-topic.decorator';

/**
 * `FileFieldsInterceptor` field config — one file field per attachment
 * category. multer keeps the bytes in memory (small files, ≤10 MB) so the
 * service can stream them straight to MinIO.
 *
 * Multipart field name (web MUST mirror exactly): `adr`, with its expiry text
 * part `adrExpiresAt` (docs/30 §3 row 1).
 */
const ATTACHMENT_UPLOAD_FIELDS = ATTACHMENT_FILE_FIELDS.map(({ field }) => ({
  name: field,
  maxCount: MAX_FILES_PER_FIELD,
}));

const MULTIPART_OPTIONS = {
  storage: memoryStorage(),
  limits: {
    fileSize: MAX_ATTACHMENT_BYTES,
    files: ATTACHMENT_FILE_FIELDS.length * MAX_FILES_PER_FIELD,
  },
};

/**
 * Drivers REST surface per docs/13-api-design.md#drivers.
 *
 * Gates (docs/25 §3 B2, B5): every route carries `@RequirePermission`, checked
 * by the global `PermissionsGuard` and mirrored per route in the generated
 * fixture `common/authz/__fixtures__/endpoint-permissions.snapshot.json`; who
 * holds what is `ROLE_PERMISSIONS` in `@magguarantee/shared`:
 *  - `drivers.read` — list / detail / attachments list + download
 *    (admin, opiekun(own), przewoznik(own));
 *  - `fleet.write` — create / update / deactivate / reactivate / delete
 *    (admin, opiekun(own)); a PATCH that names `removeAttachmentIds` also
 *    needs `carrier_documents.delete` (service check, 403
 *    `ATTACHMENT_REMOVE_FORBIDDEN`);
 *  - `carrier_documents.delete` — attachment delete (admin and the
 *    carrier's opiekun — customer decision 2026-11-12, reverting 2026-11-04;
 *    the opiekun scoped by `@OpiekunOwns`);
 *  - `carrier_documents.edit_expiry` — expiry of an already uploaded
 *    attachment (admin ONLY, customer decision 2026-11-03);
 *  - `fleet.hard_delete` — DELETE /hard (admin only).
 * Row scope stays on the role: the class-level ownership guards run the
 * `@OpiekunOwns` / `@CarrierOwns` checks ("(own)" above), and the service
 * narrows lists by role.
 */
@Controller('drivers')
@UseGuards(OpiekunOwnershipGuard, CarrierOwnershipGuard)
export class DriversController {
  private readonly logger = new Logger(DriversController.name);

  constructor(
    private readonly drivers: DriversService,
    private readonly dataFillMode: DataFillModeService,
  ) {}

  @Get()
  @RequirePermission('drivers.read')
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(DriverFiltersSchema)) query: DriverFilters,
  ): Promise<{ items: DriverDto[]; nextCursor: string | null }> {
    return this.drivers.list(user, query);
  }

  @Get(':id')
  @RequirePermission('drivers.read')
  @OpiekunOwns('id', 'param', 'driverId')
  @CarrierOwns('id', 'param', 'driverId')
  async getById(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<DriverDto> {
    // `user` only shapes the answer — a przewoźnik gets no «Do uzupełnienia»
    // marks (docs/36 decision 11); the row scope is the ownership guards.
    return this.drivers.getById(user, id);
  }

  // Carriers are view-only for drivers — they consume the list/detail
  // endpoints but never create/edit. Only `fleet.write` holders (admin/opiekun)
  // reach the mutating handlers, so CarrierOwns is intentionally absent
  // (opiekun-ownership is enough). Mirrors the trailers controller pattern.
  //
  // NOTE: deliberately NO `@OpiekunOwns('carrierId', 'body', 'carrierId')`
  // here. Guards run BEFORE interceptors in NestJS, and this endpoint uses
  // `FileFieldsInterceptor` (multer) to parse multipart/form-data. At guard
  // time `req.body` is still empty, so the guard would 400 for opiekun
  // callers. The carrier-ownership check is performed at the service layer
  // (`DriversService._assertCarrierAccessibleForWrite`) after Zod parses the
  // multipart body — same caveat as the vehicle create endpoint.
  @Post()
  @LiveTopic('carrier', 'document_verification')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('fleet.write')
  @UseInterceptors(
    FileFieldsInterceptor(ATTACHMENT_UPLOAD_FIELDS, MULTIPART_OPTIONS),
  )
  @Audit({
    action: 'createDriver',
    targetType: 'Driver',
    targetKey: (_req, result) => (result as { loginSlug?: string }).loginSlug,
    // Multipart + S3 upload: do NOT hold a DB transaction across the network
    // I/O to MinIO. Atomicity is provided by `_attachUploadsWithRollback`,
    // which removes uploaded objects + the driver row on any failure.
    manualTransaction: true,
  })
  async create(
    @CurrentUser() user: AuthUser,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFiles() files: MultipartFiles,
  ): Promise<DriverDto> {
    // docs/37 §4.3 — ONE snapshot of «Tryb uzupełniania danych» per request,
    // taken before parsing: active → the relaxed body + marks; else strict.
    if (await this.dataFillMode.isActive()) {
      const relaxed: CreateDriverFillModeDto = parseMultipartBody(
        rawBody,
        CreateDriverFillModeSchema,
      );
      return this.drivers.createInFillMode(user, relaxed, collectAndValidateUploads(files));
    }
    const dto: CreateDriverDto = parseMultipartBody(rawBody, CreateDriverSchema);
    const uploads = collectAndValidateUploads(files);
    return this.drivers.create(user, dto, uploads);
  }

  // `removeAttachmentIds` additionally needs `carrier_documents.delete` (admin
  // and the carrier's opiekun — customer decision 2026-11-12, reverting
  // 2026-11-04): `DriversService.update` answers 403
  // `ATTACHMENT_REMOVE_FORBIDDEN` to a caller without it, before any lookup or
  // write. New file parts alone stay on `fleet.write`.
  @Patch(':id')
  @LiveTopic('carrier', 'document_verification')
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'driverId')
  @UseInterceptors(
    FileFieldsInterceptor(ATTACHMENT_UPLOAD_FIELDS, MULTIPART_OPTIONS),
  )
  @Audit({
    action: 'updateDriver',
    targetType: 'Driver',
    targetKey: (req) => req.params?.id,
    // Multipart + S3 upload — see createDriver. Kept out of a DB transaction;
    // attachment add/remove failures are compensated in the service.
    manualTransaction: true,
  })
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFiles() files: MultipartFiles,
  ): Promise<DriverDto> {
    const dto: UpdateDriverDto = parseMultipartBody(rawBody, UpdateDriverSchema);
    const uploads = collectAndValidateUploads(files);
    return this.drivers.update(id, dto, uploads, user);
  }

  @Post(':id/deactivate')
  @LiveTopic('carrier', 'document_verification')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'driverId')
  @Audit({
    action: 'deactivateDriver',
    targetType: 'Driver',
    targetKey: (req) => req.params?.id,
  })
  async deactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<DriverDto> {
    return this.drivers.deactivate(id);
  }

  @Post(':id/reactivate')
  @LiveTopic('carrier', 'document_verification')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'driverId')
  @Audit({
    action: 'reactivateDriver',
    targetType: 'Driver',
    targetKey: (req) => req.params?.id,
  })
  async reactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<DriverDto> {
    return this.drivers.reactivate(id);
  }

  @Delete(':id')
  @LiveTopic('carrier', 'document_verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'driverId')
  @Audit({
    action: 'deleteDriver',
    targetType: 'Driver',
    targetKey: (req) => req.params?.id,
  })
  async delete(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<void> {
    await this.drivers.softDelete(id);
  }

  /**
   * Hard-delete (`fleet.hard_delete`, admin-only) per Phase 4.4. Mounted as a
   * sibling of the soft-delete endpoint. `reason` required, persisted to
   * `audit_log.metadata.reason`.
   */
  @Delete(':id/hard')
  @LiveTopic('carrier', 'document_verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('fleet.hard_delete')
  @Audit({
    action: 'hardDeleteDriver',
    targetType: 'Driver',
    targetKey: (req) => req.params?.id,
  })
  async hardDelete(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(DeleteWithReasonSchema))
    body: DeleteWithReasonDto,
  ): Promise<void> {
    await this.drivers.hardDelete(id, body.reason);
  }

  // ── Attachments ──────────────────────────────────────────

  @Get(':id/attachments')
  @RequirePermission('drivers.read')
  @OpiekunOwns('id', 'param', 'driverId')
  @CarrierOwns('id', 'param', 'driverId')
  async listAttachments(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<DriverAttachmentDto[]> {
    return this.drivers.listAttachments(id);
  }

  @Get(':id/attachments/:attachmentId/download')
  @RequirePermission('drivers.read')
  @OpiekunOwns('id', 'param', 'driverId')
  @CarrierOwns('id', 'param', 'driverId')
  async downloadAttachment(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { object, fileName, mimeType, category } =
      await this.drivers.downloadAttachment(id, attachmentId);
    // Access trail for driver scans (ADR certificate — personal data). Not an
    // audit row. Ids + category only, never the original filename (often the
    // driver's name).
    this.logger.log({
      msg: 'attachment downloaded',
      entity: 'Driver',
      entityId: id,
      attachmentId,
      category,
      userId: user.sub,
      role: user.role,
      ip: clientIp(req) ?? null,
    });
    res.setHeader('Content-Type', object.contentType ?? mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${sanitizeFilename(fileName)}"`,
    );
    if (object.contentLength !== null) {
      res.setHeader('Content-Length', String(object.contentLength));
    }
    object.body.pipe(res);
  }

  /**
   * Deletes a świadectwo ADR file (soft-delete; the storage object stays —
   * user deletes never remove objects, decision 2026-11-04; docs/13
   * «Drivers»). `carrier_documents.delete` — admin and the carrier's
   * opiekun (customer decision 2026-11-12, reverting 2026-11-04 when it was
   * admin-only). `@OpiekunOwns` is the opiekun's scope: his own carriers only
   * (403 on another opiekun's, 404 on a missing driver); an opiekun whose
   * right was revoked per user (B6) gets 403. A przewoznik never holds the
   * right, so `@CarrierOwns` is absent.
   */
  @Delete(':id/attachments/:attachmentId')
  @LiveTopic('carrier', 'document_verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('carrier_documents.delete')
  @OpiekunOwns('id', 'param', 'driverId')
  @Audit({
    action: 'deleteDriverAttachment',
    targetType: 'DriverAttachment',
    targetKey: (req) => req.params?.attachmentId,
  })
  async deleteAttachment(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
  ): Promise<void> {
    await this.drivers.deleteAttachment(id, attachmentId);
  }

  /**
   * Admin changes the expiry of an existing świadectwo ADR file (docs/30 §3
   * rows 2, 13 as revised by §6 «Доработка (2026-11-03)»; docs/14 B.5a).
   * `carrier_documents.edit_expiry` — admin ONLY (customer decision
   * 2026-11-03); an opiekun sets the date only with a new file (`adrExpiresAt`
   * part of POST / PATCH /drivers). `@OpiekunOwns` stays as defence in
   * depth. The category requires a date (`null` → 422
   * `DOCUMENT_EXPIRY_REQUIRED`). Audited with before / after.
   */
  @Patch(':id/attachments/:attachmentId')
  @LiveTopic('carrier', 'document_verification')
  @RequirePermission('carrier_documents.edit_expiry')
  @OpiekunOwns('id', 'param', 'driverId')
  @Audit({
    action: 'updateDriverAttachment',
    targetType: 'DriverAttachment',
    targetKey: (req) => req.params?.attachmentId,
  })
  async updateAttachmentExpiry(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
    @Body(new ZodValidationPipe(UpdateAttachmentExpirySchema))
    dto: UpdateAttachmentExpiryDto,
  ): Promise<DriverAttachmentDto> {
    return this.drivers.updateAttachmentExpiry(id, attachmentId, dto.expiresAt);
  }
}

/**
 * Coerces the raw multipart text fields (all strings) into the typed shape
 * the Zod schema expects, then validates. On failure the `ZodValidationPipe`
 * throws a 400 carrying the issues (formatted by the global RFC 7807 filter).
 */
function parseMultipartBody<S extends z.ZodTypeAny>(
  rawBody: Record<string, unknown>,
  schema: S,
): z.infer<S> {
  const coerced = coerceDriverMultipartBody(rawBody ?? {});
  return new ZodValidationPipe<z.infer<S>>(schema).transform(coerced, {
    type: 'body',
  });
}

/**
 * Strips characters that would break the `Content-Disposition` header (CR/LF,
 * quotes). The original filename is only used for display.
 */
function sanitizeFilename(name: string): string {
  return name.replace(/["\r\n]/g, '_').slice(0, 200);
}
