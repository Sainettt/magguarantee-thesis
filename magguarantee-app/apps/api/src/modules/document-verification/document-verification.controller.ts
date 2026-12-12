import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import {
  DocumentVerificationFiltersSchema,
  DocumentVerificationTargetSchema,
  RejectDocumentSchema,
  type DocumentVerificationCount,
  type DocumentVerificationFilters,
  type DocumentVerificationItem,
  type DocumentVerificationList,
  type DocumentVerificationTarget,
  type RejectDocumentDto,
} from '@magguarantee/shared';

import { sendAttachment } from '../../common/attachments';
import { Audit } from '../../common/audit';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { clientIp } from '../../common/utils/client-ip';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { DocumentVerificationService } from './document-verification.service';
import { LiveTopic } from '../live/live-topic.decorator';

/**
 * «Weryfikacja dokumentów» — docs/13 «Document verification», docs/14 §19.4,
 * docs/30 §3 rows 11, 14.
 *
 * Every route requires `carrier_documents.verify` (pracownik + admin by role;
 * never granted per user). No ownership guard: the queue spans ALL carriers
 * by decision (row 11) — see the `// scope:` note on the service. The module
 * has its own download route because a pracownik holds no read right on
 * carriers or fleet (`carrier_documents.read`, `vehicles.read`, …).
 *
 * `:kind` ∈ `carrier | vehicle | trailer | driver` and `:attachmentId` (uuid)
 * are validated together (`DocumentVerificationTargetSchema`, 400 otherwise).
 * Approve / reject keep the interceptor's ambient transaction (no MinIO I/O
 * here); the audit row's target model is set by the service from `:kind`.
 */
@Controller('document-verification')
export class DocumentVerificationController {
  private readonly logger = new Logger(DocumentVerificationController.name);

  constructor(private readonly verification: DocumentVerificationService) {}

  @Get()
  @RequirePermission('carrier_documents.verify')
  async list(
    @Query(new ZodValidationPipe(DocumentVerificationFiltersSchema))
    filters: DocumentVerificationFilters,
  ): Promise<DocumentVerificationList> {
    return this.verification.list(filters);
  }

  @Get('count')
  @RequirePermission('carrier_documents.verify')
  async count(): Promise<DocumentVerificationCount> {
    return this.verification.count();
  }

  @Get(':kind/:attachmentId/download')
  @RequirePermission('carrier_documents.verify')
  async download(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(DocumentVerificationTargetSchema))
    target: DocumentVerificationTarget,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.verification.download(target.kind, target.attachmentId);
    // Access trail (not an audit row — reads are not audited). Ids + category
    // only: the original filename can carry PII.
    this.logger.log({
      msg: 'attachment downloaded',
      entity: 'DocumentVerification',
      kind: target.kind,
      carrierId: file.carrierId,
      attachmentId: target.attachmentId,
      category: file.category,
      userId: user.sub,
      role: user.role,
      ip: clientIp(req) ?? null,
    });
    sendAttachment(res, file);
  }

  @Post(':kind/:attachmentId/approve')
  // vehicle (= vehicles + trailers): an approved scan can switch «na porozumieniu» on,
  // or turn a trailer «Jest, nieważny» into «Jest, ważny» (2026-11-23).
  @LiveTopic('document_verification', 'carrier', 'vehicle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('carrier_documents.verify')
  @Audit({
    action: 'approveDocument',
    // Default only — the service names the real model of `:kind`
    // (`AuditContext.setTargetType`).
    targetType: 'CarrierAttachment',
    targetKey: (req) => req.params?.attachmentId,
  })
  async approve(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(DocumentVerificationTargetSchema))
    target: DocumentVerificationTarget,
  ): Promise<DocumentVerificationItem> {
    return this.verification.approve(user, target.kind, target.attachmentId);
  }

  @Post(':kind/:attachmentId/reject')
  @LiveTopic('document_verification', 'carrier', 'vehicle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('carrier_documents.verify')
  @Audit({
    action: 'rejectDocument',
    targetType: 'CarrierAttachment',
    targetKey: (req) => req.params?.attachmentId,
  })
  async reject(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(DocumentVerificationTargetSchema))
    target: DocumentVerificationTarget,
    @Body(new ZodValidationPipe(RejectDocumentSchema)) dto: RejectDocumentDto,
  ): Promise<DocumentVerificationItem> {
    return this.verification.reject(user, target.kind, target.attachmentId, dto.reason);
  }
}
