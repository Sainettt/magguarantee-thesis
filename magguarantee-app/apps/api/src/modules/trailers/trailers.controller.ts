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
  CreateTrailerFillModeSchema,
  CreateTrailerSchema,
  DeleteWithReasonSchema,
  TrailerFiltersSchema,
  UpdateAttachmentExpirySchema,
  UpdateTrailerSchema,
  UuidSchema,
  type CreateTrailerDto,
  type CreateTrailerFillModeDto,
  type DeleteWithReasonDto,
  type TrailerAttachmentDto,
  type TrailerDto,
  type TrailerFilters,
  type UpdateAttachmentExpiryDto,
  type UpdateTrailerDto,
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
import { coerceTrailerMultipartBody } from './multipart-coerce';
import {
  ATTACHMENT_FILE_FIELDS,
  MAX_ATTACHMENT_BYTES,
  MAX_FILES_PER_FIELD,
} from './trailer-attachments.constants';
import { TrailersService } from './trailers.service';
import { LiveTopic } from '../live/live-topic.decorator';

/**
 * `FileFieldsInterceptor` field config — one file field per attachment
 * category. multer keeps the bytes in memory (small files) so the service can
 * stream them straight to MinIO. Multipart field name: `certXl` — no expiry
 * part since 2026-11-23 (the certyfikat XL has no date; a legacy
 * `certXlExpiresAt` part of a stale tab is dropped by
 * `coerceTrailerMultipartBody`). The text part `certXlValid` (`true` / `false`)
 * carries «Jest, ważny» / «Jest, nieważny».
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
 * Trailers REST surface per docs/13-api-design.md#trailers.
 *
 * Gates (docs/25 §3 B2, B5): every route carries `@RequirePermission`, checked
 * by the global `PermissionsGuard` and mirrored per route in the generated
 * fixture `common/authz/__fixtures__/endpoint-permissions.snapshot.json`; who
 * holds what is `ROLE_PERMISSIONS` in `@magguarantee/shared`:
 *  - `trailers.read` — list / detail / attachments list + download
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
@Controller('trailers')
@UseGuards(OpiekunOwnershipGuard, CarrierOwnershipGuard)
export class TrailersController {
  private readonly logger = new Logger(TrailersController.name);

  constructor(
    private readonly trailers: TrailersService,
    private readonly dataFillMode: DataFillModeService,
  ) {}

  @Get()
  @RequirePermission('trailers.read')
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(TrailerFiltersSchema)) query: TrailerFilters,
  ): Promise<{ items: TrailerDto[]; nextCursor: string | null }> {
    return this.trailers.list(user, query);
  }

  @Get(':id')
  @RequirePermission('trailers.read')
  @OpiekunOwns('id', 'param', 'trailerId')
  @CarrierOwns('id', 'param', 'trailerId')
  async getById(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<TrailerDto> {
    // `user` only shapes the answer — a przewoźnik gets no «Do uzupełnienia»
    // marks (docs/36 decision 11); the row scope is the ownership guards.
    return this.trailers.getById(user, id);
  }

  // Trailers are managed by `fleet.write` holders (admin/opiekun) ONLY —
  // carriers consume them but never create/edit. NOTE: deliberately NO
  // `@OpiekunOwns('carrierId','body','carrierId')` here. Guards run BEFORE
  // interceptors, and this endpoint uses
  // `FileFieldsInterceptor` (multer) to parse multipart/form-data — at guard
  // time `req.body` is still empty, so the guard would 400 for opiekun callers.
  // The carrier-ownership check runs at the service layer
  // (`_assertCarrierAccessibleForWrite`) after Zod parses the multipart body.
  @Post()
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('fleet.write')
  @UseInterceptors(
    FileFieldsInterceptor(ATTACHMENT_UPLOAD_FIELDS, MULTIPART_OPTIONS),
  )
  @Audit({
    action: 'createTrailer',
    targetType: 'Trailer',
    targetKey: (_req, result) => (result as { id?: string }).id,
    // Multipart + S3 upload: no DB transaction across the MinIO I/O — atomicity
    // via `_attachUploadsWithRollback` (removes objects + trailer row on fail).
    manualTransaction: true,
  })
  async create(
    @CurrentUser() user: AuthUser,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFiles() files: MultipartFiles,
  ): Promise<TrailerDto> {
    // docs/37 §4.3 — ONE snapshot of «Tryb uzupełniania danych» per request,
    // taken before parsing: active → the relaxed body + marks; else strict.
    if (await this.dataFillMode.isActive()) {
      const relaxed: CreateTrailerFillModeDto = parseMultipartBody(
        rawBody,
        CreateTrailerFillModeSchema,
      );
      return this.trailers.createInFillMode(user, relaxed, collectAndValidateUploads(files));
    }
    const dto: CreateTrailerDto = parseMultipartBody(
      rawBody,
      CreateTrailerSchema,
    );
    const uploads = collectAndValidateUploads(files);
    return this.trailers.create(user, dto, uploads);
  }

  // `removeAttachmentIds` additionally needs `carrier_documents.delete` (admin
  // and the carrier's opiekun — customer decision 2026-11-12, reverting
  // 2026-11-04): `TrailersService.update` answers 403
  // `ATTACHMENT_REMOVE_FORBIDDEN` to a caller without it, before any lookup or
  // write. New file parts alone stay on `fleet.write`.
  @Patch(':id')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'trailerId')
  @UseInterceptors(
    FileFieldsInterceptor(ATTACHMENT_UPLOAD_FIELDS, MULTIPART_OPTIONS),
  )
  @Audit({
    action: 'updateTrailer',
    targetType: 'Trailer',
    targetKey: (req) => req.params?.id,
    manualTransaction: true,
  })
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFiles() files: MultipartFiles,
  ): Promise<TrailerDto> {
    const dto: UpdateTrailerDto = parseMultipartBody(
      rawBody,
      UpdateTrailerSchema,
    );
    const uploads = collectAndValidateUploads(files);
    return this.trailers.update(id, dto, uploads, user);
  }

  @Post(':id/deactivate')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'trailerId')
  @Audit({
    action: 'deactivateTrailer',
    targetType: 'Trailer',
    targetKey: (req) => req.params?.id,
  })
  async deactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<TrailerDto> {
    return this.trailers.deactivate(id);
  }

  @Post(':id/reactivate')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'trailerId')
  @Audit({
    action: 'reactivateTrailer',
    targetType: 'Trailer',
    targetKey: (req) => req.params?.id,
  })
  async reactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<TrailerDto> {
    return this.trailers.reactivate(id);
  }

  @Delete(':id')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'trailerId')
  @Audit({
    action: 'deleteTrailer',
    targetType: 'Trailer',
    targetKey: (req) => req.params?.id,
  })
  async delete(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<void> {
    await this.trailers.softDelete(id);
  }

  /**
   * Hard-delete (`fleet.hard_delete`, admin-only) per Phase 4.4. `reason`
   * required, persisted to `audit_log.metadata.reason`.
   */
  @Delete(':id/hard')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('fleet.hard_delete')
  @Audit({
    action: 'hardDeleteTrailer',
    targetType: 'Trailer',
    targetKey: (req) => req.params?.id,
  })
  async hardDelete(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(DeleteWithReasonSchema))
    body: DeleteWithReasonDto,
  ): Promise<void> {
    await this.trailers.hardDelete(id, body.reason);
  }

  // ── Attachments ──────────────────────────────────────────

  @Get(':id/attachments')
  @RequirePermission('trailers.read')
  @OpiekunOwns('id', 'param', 'trailerId')
  @CarrierOwns('id', 'param', 'trailerId')
  async listAttachments(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<TrailerAttachmentDto[]> {
    return this.trailers.listAttachments(id);
  }

  @Get(':id/attachments/:attachmentId/download')
  @RequirePermission('trailers.read')
  @OpiekunOwns('id', 'param', 'trailerId')
  @CarrierOwns('id', 'param', 'trailerId')
  async downloadAttachment(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { object, fileName, mimeType, category } =
      await this.trailers.downloadAttachment(id, attachmentId);
    // Access trail for trailer documents (not an audit row). Ids + category
    // only, never the original filename.
    this.logger.log({
      msg: 'attachment downloaded',
      entity: 'Trailer',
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
   * Deletes a certyfikat XL file (soft-delete; the storage object stays —
   * user deletes never remove objects, decision 2026-11-04; docs/13
   * «Trailers»). `carrier_documents.delete` — admin and the carrier's
   * opiekun (customer decision 2026-11-12, reverting 2026-11-04 when it was
   * admin-only). `@OpiekunOwns` is the opiekun's scope: his own carriers only
   * (403 on another opiekun's, 404 on a missing trailer); an opiekun whose
   * right was revoked per user (B6) gets 403. A przewoznik never holds the
   * right, so `@CarrierOwns` is absent.
   */
  @Delete(':id/attachments/:attachmentId')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('carrier_documents.delete')
  @OpiekunOwns('id', 'param', 'trailerId')
  @Audit({
    action: 'deleteTrailerAttachment',
    targetType: 'TrailerAttachment',
    targetKey: (req) => req.params?.attachmentId,
  })
  async deleteAttachment(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
  ): Promise<void> {
    await this.trailers.deleteAttachment(id, attachmentId);
  }

  /**
   * The expiry-edit route of an existing certyfikat XL file (docs/30 §3
   * rows 2, 13 as revised by §6 «Доработка (2026-11-03)»; docs/14 B.5a).
   * `carrier_documents.edit_expiry` — admin ONLY (customer decision
   * 2026-11-03); `@OpiekunOwns` stays as defence in depth. The certificate has
   * no expiry since 2026-11-23: a date → 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`
   * (nothing written); `null` clears a leftover date. Kept (not removed) so a
   * stale admin tab gets that 422, not a 404 — as the vehicle route
   * (2026-11-12). Audited with before / after.
   */
  @Patch(':id/attachments/:attachmentId')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @RequirePermission('carrier_documents.edit_expiry')
  @OpiekunOwns('id', 'param', 'trailerId')
  @Audit({
    action: 'updateTrailerAttachment',
    targetType: 'TrailerAttachment',
    targetKey: (req) => req.params?.attachmentId,
  })
  async updateAttachmentExpiry(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
    @Body(new ZodValidationPipe(UpdateAttachmentExpirySchema))
    dto: UpdateAttachmentExpiryDto,
  ): Promise<TrailerAttachmentDto> {
    return this.trailers.updateAttachmentExpiry(id, attachmentId, dto.expiresAt);
  }
}

/**
 * Coerces the raw multipart text fields into the typed shape the Zod schema
 * expects, then validates. On failure the `ZodValidationPipe` throws a 400.
 */
function parseMultipartBody<S extends z.ZodTypeAny>(
  rawBody: Record<string, unknown>,
  schema: S,
): z.infer<S> {
  const coerced = coerceTrailerMultipartBody(rawBody ?? {});
  return new ZodValidationPipe<z.infer<S>>(schema).transform(coerced, {
    type: 'body',
  });
}

/** Strips characters that would break the `Content-Disposition` header. */
function sanitizeFilename(name: string): string {
  return name.replace(/["\r\n]/g, '_').slice(0, 200);
}
