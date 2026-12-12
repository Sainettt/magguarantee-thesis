import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import {
  FRAME_IMPORT_FILE_FIELD,
  FrameImportBodySchema,
  type FrameImportBody,
  type FrameImportPreviewDto,
  type FrameImportResultDto,
} from '@magguarantee/shared';

import { Audit } from '../../common/audit';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, type AuthUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import {
  DAILY_KM_IMPORT_AUDIT,
  DAILY_KM_IMPORT_TX_TIMEOUT_MS,
  FRAME_IMPORT_MULTIPART_OPTIONS,
} from './daily-km-import.constants';
import { DailyKmImportService, type FrameImportUpload } from './daily-km-import.service';
import { LiveTopic, NoLiveTopic } from '../live/live-topic.decorator';

/**
 * «Importuj z Frame» — the km board file import (docs/13 «Vehicle daily-km»,
 * docs/34 §5, docs/14 §23.6 / §23.9). Both routes take the multipart part
 * `file` (the Frame «Raport eksploatacji pojazdów», .xlsx, ≤ 2 MB — larger is
 * multer's 413) and are gated by `km.verify` (admin, weryfikator — decision
 * 18), like writing a cell. No ownership scope: the board is the whole fleet.
 *
 * Kept apart from `VehiclesController` (same `vehicles` prefix, literal
 * `daily-km/import…` segments — no clash with `:id` routes).
 */
@Controller('vehicles')
export class DailyKmImportController {
  constructor(private readonly imports: DailyKmImportService) {}

  /**
   * What the import would write — read-only, not audited (in the allowlist of
   * `audit-coverage.inverse.spec.ts`, like `POST /claims/preview`). 422
   * `FRAME_IMPORT_*` for an unusable file / day; 400 without a file.
   */
  @Post('daily-km/import/preview')
  @NoLiveTopic('read-only Frame report preview, persists nothing')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('km.verify')
  @UseInterceptors(FileInterceptor(FRAME_IMPORT_FILE_FIELD, FRAME_IMPORT_MULTIPART_OPTIONS))
  async preview(
    @UploadedFile() file: FrameImportUpload | undefined,
  ): Promise<FrameImportPreviewDto> {
    return this.imports.preview(file);
  }

  /**
   * Writes the report day in ONE audited transaction (advisory lock per day,
   * batched writes) and answers `{ date, written, skipped, conflictsKept }`.
   * Text part `overwriteVehicleIds` — JSON array of vehicle ids whose
   * conflicting manual cell may be replaced; everything else is recomputed
   * from the file. Audit `vehicle.importDailyKm`, targetType
   * `VehicleDailyKm`, targetKey = the report day; the change list goes to
   * the row's metadata.
   */
  @Post('daily-km/import')
  @LiveTopic('vehicle_km')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('km.verify')
  @UseInterceptors(FileInterceptor(FRAME_IMPORT_FILE_FIELD, FRAME_IMPORT_MULTIPART_OPTIONS))
  @Audit({
    action: DAILY_KM_IMPORT_AUDIT.action,
    targetType: DAILY_KM_IMPORT_AUDIT.targetType,
    targetKey: (_req, result) => (result as Partial<FrameImportResultDto> | undefined)?.date,
    transactionTimeoutMs: DAILY_KM_IMPORT_TX_TIMEOUT_MS,
  })
  async importReport(
    @CurrentUser() user: AuthUser,
    @Body() rawBody: Record<string, unknown> | undefined,
    @UploadedFile() file: FrameImportUpload | undefined,
  ): Promise<FrameImportResultDto> {
    const body: FrameImportBody = new ZodValidationPipe<FrameImportBody>(
      FrameImportBodySchema,
    ).transform({ ...(rawBody ?? {}) }, { type: 'body' });
    return this.imports.import(user, file, body);
  }
}
