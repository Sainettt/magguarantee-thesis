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
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { z } from 'zod';

import {
  ArchiveCarrierSchema,
  CarrierFiltersSchema,
  CreateCarrierFillModeSchema,
  CreateCarrierSchema,
  DeleteWithReasonSchema,
  UpdateCarrierSchema,
  UuidSchema,
  type ArchiveCarrierDto,
  type CarrierDto,
  type LiveTopic as LiveTopicName,
  type CarrierDocumentsOverviewDto,
  type CarrierFilters,
  type CarrierWithTemporaryPasswordDto,
  type CreateCarrierDto,
  type CreateCarrierFillModeDto,
  type DeleteWithReasonDto,
  type MyCarrierDto,
  type UpdateCarrierDto,
} from '@magguarantee/shared';

import { Audit } from '../../common/audit';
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
import { MAX_ATTACHMENT_BYTES } from '../../common/attachments';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';
import { CarrierDocumentsService } from './carrier-documents.service';
import {
  CARRIER_AUDIT_ACTIONS,
  CARRIER_AUDIT_TARGET_TYPE,
  CARRIER_HARD_DELETE_TX_TIMEOUT_MS,
} from './carriers.constants';
import {
  CARRIER_FORM_FILE_FIELDS,
  CARRIER_FORM_UPLOAD_FIELDS,
  collectCarrierFormFiles,
  type CarrierMultipartFiles,
} from './carrier-form-files';
import { CarriersService } from './carriers.service';
import { coerceCarrierMultipartBody } from './multipart-coerce';
import { LiveTopic, NoLiveTopic } from '../live/live-topic.decorator';

/** multer for the carrier form: bytes in memory (≤10 MB), one file per field. */
const MULTIPART_OPTIONS = {
  storage: memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: CARRIER_FORM_FILE_FIELDS.length },
};

/**
 * docs/39 — what the archive changes on staff screens (docs/35 §4.3): the
 * carrier and its User, the fleet (+ GPS release), the cancelled planista
 * transfers, the verification queue (its files leave it) and — the
 * «Archiwum» badge — the wnioski and wyjazdy of the carrier.
 */
const ARCHIVE_LIVE_TOPICS = [
  'carrier',
  'user',
  'vehicle',
  'planner_transfer',
  'document_verification',
  'claim',
  'delegation',
] as const satisfies readonly LiveTopicName[];

/**
 * «Usuń trwale» (docs/39 §4.1): the carrier and its User, the fleet and its
 * GPS devices (`vehicle` covers the registry), the fleet's daily km, the
 * deleted planista transfers and the verification queue (its files leave
 * it). No wniosek / wyjazd / episode can exist — history refuses the delete.
 */
const HARD_DELETE_LIVE_TOPICS = [
  'carrier',
  'user',
  'vehicle',
  'vehicle_km',
  'planner_transfer',
  'document_verification',
] as const satisfies readonly LiveTopicName[];

/** The restore: the same, minus the transfers (cancelled ones are not revived). */
const RESTORE_LIVE_TOPICS = [
  'carrier',
  'user',
  'vehicle',
  'document_verification',
  'claim',
  'delegation',
] as const satisfies readonly LiveTopicName[];

/**
 * Carriers REST surface per docs/13-api-design.md#carriers.
 *
 * Gates (docs/25 §3 B2, B5): every route carries `@RequirePermission`, checked
 * by the global `PermissionsGuard` and mirrored per route in the generated
 * fixture `common/authz/__fixtures__/endpoint-permissions.snapshot.json`; who
 * holds what is `ROLE_PERMISSIONS` in `@magguarantee/shared`:
 *  - GET (list / detail): `carriers.read` (admin / opiekun(own)); the
 *      archive — `?archived=true` and an archived `:id` (docs/39 §4.11)
 *  - GET documents overview: `carrier_documents.read` (admin / opiekun(own) /
 *      przewoznik(own) holding the B6 per-user grant — docs/25 §3 B6)
 *  - POST: `carriers.write` (admin / opiekun — auto-self-assign for opiekun)
 *  - PATCH / deactivate / reactivate / reset-password: `carriers.write`
 *      (admin / opiekun(own))
 *  - POST archive / restore: `carriers.archive` (admin / opiekun(own),
 *      docs/39 §4.4)
 *  - DELETE (= the archive until stage 4 of docs/39) and DELETE /hard:
 *      `carriers.delete` (admin only)
 * Row scope stays on the role: the class-level `OpiekunOwnershipGuard` runs
 * the `@OpiekunOwns` checks ("(own)" above).
 *
 * `pracownik` intentionally holds no `carriers.*` permission — per
 * docs/03-roles.md#pracownik that role is a narrow "Opiekun wniosków" scoped
 * to claims verification only and has no carrier-CRUD access.
 */
@Controller('carriers')
@UseGuards(OpiekunOwnershipGuard)
export class CarriersController {
  constructor(
    private readonly carriers: CarriersService,
    private readonly documents: CarrierDocumentsService,
    private readonly dataFillMode: DataFillModeService,
  ) {}

  @Get()
  @RequirePermission('carriers.read')
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(CarrierFiltersSchema)) query: CarrierFilters,
  ): Promise<{ items: CarrierDto[]; nextCursor: string | null }> {
    return this.carriers.list(user, query);
  }

  /**
   * `GET /carriers/me` (docs/42 stage 2, docs/14 §27.12) — «Moja firma»: the
   * caller's OWN carrier, narrow read-only DTO. `carriers.read_own` is a
   * przewoznik role right (never granted per user); the carrier comes from
   * the session, so there is no id to own-check. Declared BEFORE `:id`. A
   * read — no `@LiveTopic`.
   */
  @Get('me')
  @RequirePermission('carriers.read_own')
  async getMine(@CurrentUser() user: AuthUser): Promise<MyCarrierDto> {
    return this.carriers.getMine(user);
  }

  /**
   * A live carrier, or — docs/39 §4.11 — an ARCHIVED one for the read-only
   * card (`archivedAt` / `archivedBy` / `archiveReason` + `archivedFleet`).
   * The opiekun check resolves archived carriers too (`includeArchived`), so
   * his own archived carrier is a 200 and another opiekun's a 403.
   */
  @Get(':id')
  @RequirePermission('carriers.read')
  @OpiekunOwns('id', 'param', 'carrierId', { includeArchived: true })
  async getById(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<CarrierDto> {
    return this.carriers.getById(id);
  }

  /**
   * READ-ONLY documents overview for the "Dokumenty" tab — every live
   * document tied to the carrier (company docs + per-vehicle / per-trailer /
   * per-driver files + ADR-flagged vehicles), grouped for the UI. Downloads
   * reuse the EXISTING per-entity download routes (the DTO carries the ids).
   * Gate: `carrier_documents.read` (the documents permission, like the
   * attachments endpoints — not `carriers.read`): admin and opiekun by role,
   * a przewoznik only through the per-user grant (docs/25 §3 B6). Scope =
   * the ownership guards (`CarrierDocumentsService` has no scope branch):
   * admin sees all, opiekun only their own carriers (`OpiekunOwnershipGuard`
   * on the class), przewoznik only his own carrier (`CarrierOwnershipGuard`,
   * this route only). The answer is the same for every viewer: since
   * 2026-11-05 (docs/32 D5) a przewoznik gets `vehicle.sideNumber` too — the
   * former scrub (docs/14-design-system.md B.5) is superseded. Per
   * docs/13-api-design.md#carriers.
   */
  @Get(':id/documents/overview')
  @RequirePermission('carrier_documents.read')
  @UseGuards(CarrierOwnershipGuard)
  @OpiekunOwns('id', 'param', 'carrierId')
  @CarrierOwns('id', 'param', 'carrierId')
  async documentsOverview(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<CarrierDocumentsOverviewDto> {
    return this.documents.overview(id);
  }

  /**
   * `multipart/form-data` since 2026-10-29 (docs/30 §5, docs/14 §19.2): the
   * `CreateCarrierSchema` scalars as text parts + the file parts `insurance`,
   * `registry`, `cabotageDeInsurance` (one file each, `CARRIER_FORM_FILE_FIELDS`).
   * The mandatory documents are checked in the service (422
   * `CARRIER_DOCUMENT_REQUIRED`); the files are staged in MinIO and the
   * user + carrier + attachment rows commit in one service-side transaction —
   * hence `manualTransaction` (no DB transaction held across the uploads).
   *
   * «Tryb uzupełniania danych» (docs/37 §4.3): ONE snapshot of the mode per
   * request, taken before parsing — active → the relaxed body
   * (`CreateCarrierFillModeSchema`) and `createInFillMode` (placeholders +
   * marks, files optional); otherwise the strict body as before. The client
   * never sends the mode.
   */
  @Post()
  @LiveTopic('carrier', 'user', 'document_verification')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('carriers.write')
  @UseInterceptors(
    FileFieldsInterceptor(CARRIER_FORM_UPLOAD_FIELDS, MULTIPART_OPTIONS),
  )
  @Audit({
    action: 'createCarrier',
    targetType: 'Carrier',
    targetKey: (_req, result) => (result as { id?: string }).id,
    manualTransaction: true,
  })
  async create(
    @CurrentUser() user: AuthUser,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFiles() files: CarrierMultipartFiles,
  ): Promise<CarrierWithTemporaryPasswordDto> {
    if (await this.dataFillMode.isActive()) {
      const relaxed: CreateCarrierFillModeDto = parseCarrierBody(rawBody, CreateCarrierFillModeSchema);
      return this.carriers.createInFillMode(user, relaxed, collectCarrierFormFiles(files));
    }
    const dto: CreateCarrierDto = parseCarrierBody(rawBody, CreateCarrierSchema);
    return this.carriers.create(user, dto, collectCarrierFormFiles(files));
  }

  /**
   * `multipart/form-data` (same file parts as create, all optional; a JSON
   * body without files is still accepted). The document rules apply only when
   * `registryKind` changes or `cabotageDe` is switched on (docs/30 §3 row 7).
   * Ownership: the `:id` path param is read by the guard before multer runs.
   */
  @Patch(':id')
  @LiveTopic('carrier', 'user', 'vehicle', 'document_verification')
  @RequirePermission('carriers.write')
  @OpiekunOwns('id', 'param', 'carrierId')
  @UseInterceptors(
    FileFieldsInterceptor(CARRIER_FORM_UPLOAD_FIELDS, MULTIPART_OPTIONS),
  )
  @Audit({
    action: 'updateCarrier',
    targetType: 'Carrier',
    targetKey: (req) => req.params?.id,
    manualTransaction: true,
  })
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFiles() files: CarrierMultipartFiles,
  ): Promise<CarrierDto> {
    const dto: UpdateCarrierDto = parseCarrierBody(rawBody, UpdateCarrierSchema);
    return this.carriers.update(user, id, dto, collectCarrierFormFiles(files));
  }

  @Post(':id/deactivate')
  @LiveTopic('carrier', 'user', 'vehicle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('carriers.write')
  @OpiekunOwns('id', 'param', 'carrierId')
  @Audit({
    action: 'deactivateCarrier',
    targetType: 'Carrier',
    targetKey: (req) => req.params?.id,
  })
  async deactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<CarrierDto> {
    return this.carriers.deactivate(id);
  }

  @Post(':id/reactivate')
  @LiveTopic('carrier', 'user', 'vehicle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('carriers.write')
  @OpiekunOwns('id', 'param', 'carrierId')
  @Audit({
    action: 'reactivateCarrier',
    targetType: 'Carrier',
    targetKey: (req) => req.params?.id,
  })
  async reactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<CarrierDto> {
    return this.carriers.reactivate(id);
  }

  @Post(':id/reset-password')
  @NoLiveTopic('password hash only — not shown on any screen')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('carriers.write')
  @OpiekunOwns('id', 'param', 'carrierId')
  @Audit({
    action: 'resetCarrierPassword',
    targetType: 'Carrier',
    targetKey: (req) => req.params?.id,
    omitResultBody: true,
  })
  async resetPassword(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<CarrierWithTemporaryPasswordDto> {
    return this.carriers.resetPassword(id);
  }

  /**
   * «Archiwizuj» (docs/39 §4.2–4.5): the carrier, its User (login closed) and
   * its whole fleet get ONE `deletedAt`; the fleet keeps its own `active`.
   * 409 `CARRIER_HAS_OPEN_WORK` while a wyjazd is `zgloszony` / `gotowy` /
   * `w_trasie` or a wniosek is undecided (`extensions` lists them); 409
   * `CARRIER_ALREADY_ARCHIVED` for an archived one (admin — an opiekun gets
   * the guard's 404). Body `{ reason? }` → `audit_log.metadata.reason`. The
   * live topics cover the cascade (fleet, transfers, the verification queue)
   * and the «Archiwum» badge of wnioski / wyjazdy.
   */
  @Post(':id/archive')
  @LiveTopic(...ARCHIVE_LIVE_TOPICS)
  @HttpCode(HttpStatus.OK)
  @RequirePermission('carriers.archive')
  @OpiekunOwns('id', 'param', 'carrierId')
  @Audit({
    action: CARRIER_AUDIT_ACTIONS.archive,
    targetType: CARRIER_AUDIT_TARGET_TYPE,
    targetKey: (req) => req.params?.id,
  })
  async archive(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(ArchiveCarrierSchema)) body: ArchiveCarrierDto,
  ): Promise<CarrierDto> {
    return this.carriers.archive(id, user, body.reason);
  }

  /**
   * «Przywróć» (docs/39 §4.6): the carrier, its User and the fleet archived
   * with it come back; 409 `CARRIER_NOT_ARCHIVED` for a live one. The opiekun
   * check resolves the archived carrier (`includeArchived`). The «konto
   * przywrócone» mail goes after the commit.
   */
  @Post(':id/restore')
  @LiveTopic(...RESTORE_LIVE_TOPICS)
  @HttpCode(HttpStatus.OK)
  @RequirePermission('carriers.archive')
  @OpiekunOwns('id', 'param', 'carrierId', { includeArchived: true })
  @Audit({
    action: CARRIER_AUDIT_ACTIONS.restore,
    targetType: CARRIER_AUDIT_TARGET_TYPE,
    targetKey: (req) => req.params?.id,
  })
  async restore(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<CarrierDto> {
    return this.carriers.restore(id);
  }

  /**
   * Until stage 4 of docs/39 (then removed): the SAME archive as
   * `POST /carriers/:id/archive` — same open-work 409, same cascade — under
   * its old admin-only right and audit action, without a reason.
   */
  @Delete(':id')
  @LiveTopic(...ARCHIVE_LIVE_TOPICS)
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('carriers.delete')
  @Audit({
    action: CARRIER_AUDIT_ACTIONS.legacyDelete,
    targetType: CARRIER_AUDIT_TARGET_TYPE,
    targetKey: (req) => req.params?.id,
  })
  async delete(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<void> {
    await this.carriers.archive(id, user);
  }

  /**
   * «Usuń trwale» (admin only; docs/39 §3 decision 5, §4.1): a carrier WITHOUT
   * history — live or archived — goes for good with its fleet (vehicles,
   * drivers, trailers, soft-deleted ones included), their files, daily km,
   * planista transfers and its login; the GPS devices mounted in the fleet
   * return to `wolny`; the MinIO objects go after the commit. With history
   * (any wyjazd, wniosek or guarantee idle episode, soft-deleted ones
   * included) → 409 `CARRIER_HAS_REFERENCES` with the counts in `extensions`.
   * `reason` is required (`audit_log.metadata.reason`). No `@OpiekunOwns`:
   * `carriers.delete` is admin's alone, so an archived `:id` needs no
   * ownership lookup.
   */
  @Delete(':id/hard')
  @LiveTopic(...HARD_DELETE_LIVE_TOPICS)
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('carriers.delete')
  @Audit({
    action: CARRIER_AUDIT_ACTIONS.hardDelete,
    targetType: CARRIER_AUDIT_TARGET_TYPE,
    targetKey: (req) => req.params?.id,
    transactionTimeoutMs: CARRIER_HARD_DELETE_TX_TIMEOUT_MS,
  })
  async hardDelete(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(DeleteWithReasonSchema))
    body: DeleteWithReasonDto,
  ): Promise<void> {
    await this.carriers.hardDelete(id, user, body.reason);
  }
}

/**
 * Coerces the raw carrier body (multipart text parts, or a JSON body) into the
 * typed shape the Zod schema expects, then validates (400 / 422 via the pipe —
 * a business-rule refine such as `cabotageDe ⇒ cabotageDeExpiresAt` is 422).
 */
function parseCarrierBody<S extends z.ZodTypeAny>(
  rawBody: Record<string, unknown>,
  schema: S,
): z.infer<S> {
  const coerced = coerceCarrierMultipartBody(rawBody ?? {});
  return new ZodValidationPipe<z.infer<S>>(schema).transform(coerced, {
    type: 'body',
  });
}
