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
  Put,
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
  CreateVehicleFillModeSchema,
  CreateVehicleSchema,
  DeleteVehicleDailyKmQuerySchema,
  IsoDateSchema,
  KmBoardQuerySchema,
  SetDailyKmExplanationSchema,
  SetVehicleDailyKmSchema,
  UpdateAttachmentExpirySchema,
  UpdateVehicleSchema,
  UuidSchema,
  VehicleDailyKmHistoryQuerySchema,
  VehicleFiltersSchema,
  type CreateVehicleDto,
  type CreateVehicleFillModeDto,
  type DeleteVehicleDailyKmQuery,
  type KmBoardQuery,
  type SetDailyKmExplanationDto,
  type SetVehicleDailyKmDto,
  type UpdateAttachmentExpiryDto,
  type UpdateVehicleDto,
  type VehicleAttachmentDto,
  type VehicleDailyKmDto,
  type VehicleDailyKmHistoryQuery,
  type VehicleDto,
  type VehicleFilters,
  type VehicleKmBoardDto,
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
import { coerceVehicleMultipartBody } from './multipart-coerce';
import {
  ATTACHMENT_FILE_FIELDS,
  MAX_ATTACHMENT_BYTES,
  MAX_FILES_PER_FIELD,
} from './vehicle-attachments.constants';
import { DAILY_KM_EXPLAIN_AUDIT } from './vehicle-daily-km.rules';
import { VehicleDailyKmService } from './vehicle-daily-km.service';
import { VehiclesService } from './vehicles.service';
import { LiveTopic } from '../live/live-topic.decorator';

/**
 * `FileFieldsInterceptor` field config — one file field per attachment
 * category, each accepting up to `MAX_FILES_PER_FIELD` files. multer keeps
 * the bytes in memory (small files, ≤10 MB) so the service can stream them
 * straight to MinIO.
 *
 * Multipart field names (web MUST mirror exactly): `gps`, `agreement` — no
 * expiry part since 2026-11-12 (vehicle documents have no date; a legacy
 * `gpsExpiresAt` / `agreementExpiresAt` part of a stale tab is dropped by
 * `coerceVehicleMultipartBody`). `cabotageDeInsurance` was removed 2026-10-29
 * (kabotaż is a carrier document now).
 */
const ATTACHMENT_UPLOAD_FIELDS = ATTACHMENT_FILE_FIELDS.map(({ field }) => ({
  name: field,
  maxCount: MAX_FILES_PER_FIELD,
}));

const MULTIPART_OPTIONS = {
  storage: memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: ATTACHMENT_FILE_FIELDS.length * MAX_FILES_PER_FIELD },
};

/**
 * Vehicles REST surface per docs/13-api-design.md#vehicles.
 *
 * `POST /vehicles` and `PATCH /vehicles/:id` are `multipart/form-data`
 * endpoints — scalar fields as text parts (coerced before Zod validation),
 * umowa GPS / porozumienie scans as file parts. The list/detail endpoints fan
 * out by role; carrier writes go through both Opiekun and Carrier ownership
 * guards (each is a no-op for non-matching roles, so they compose additively
 * per the wave brief).
 *
 * Gates (docs/25 §3 B2, B5): every route carries `@RequirePermission`, checked
 * by the global `PermissionsGuard` and mirrored per route in the generated
 * fixture `common/authz/__fixtures__/endpoint-permissions.snapshot.json`; who
 * holds what is `ROLE_PERMISSIONS` in `@magguarantee/shared`:
 *  - `vehicles.read` — list / detail / attachments list + download
 *    (admin, opiekun, planista, dyspozytor, przewoznik);
 *  - `fleet.write` — create / update / deactivate / reactivate / delete
 *    (admin, opiekun); a PATCH that names `removeAttachmentIds` also needs
 *    `carrier_documents.delete` (service check, 403
 *    `ATTACHMENT_REMOVE_FORBIDDEN`);
 *  - `carrier_documents.delete` — attachment delete (admin and the
 *    carrier's opiekun — customer decision 2026-11-12, reverting 2026-11-04;
 *    the opiekun scoped by `@OpiekunOwns`);
 *  - `carrier_documents.edit_expiry` — expiry of an already uploaded
 *    attachment (admin ONLY, customer decision 2026-11-03);
 *  - `km.read` — km-report, daily-km history (every role but pracownik);
 *  - `km.verify` — km-board, daily-km PUT / DELETE (admin, weryfikator);
 *  - `km.explain` — the planista's explanation of a day (admin, planista;
 *    vehicle scope in the service — docs/31 §5.3).
 * Row scope stays on the role: the class-level ownership guards run the
 * `@OpiekunOwns` / `@CarrierOwns` checks, and the service narrows lists by
 * role.
 */
@Controller('vehicles')
@UseGuards(OpiekunOwnershipGuard, CarrierOwnershipGuard)
export class VehiclesController {
  private readonly logger = new Logger(VehiclesController.name);

  constructor(
    private readonly vehicles: VehiclesService,
    private readonly dailyKm: VehicleDailyKmService,
    private readonly dataFillMode: DataFillModeService,
  ) {}

  /**
   * Weryfikator km-board (Phase 7 REWORK #3) — ALL active vehicles with their
   * 7 day-cells for the resolved week, period km sum, and derived motion
   * status. Declared BEFORE `GET /:id` so the literal `km-board` segment is
   * matched first (Express matches in declaration order). A dedicated endpoint
   * — NOT an overload of the ownership-scoped `GET /vehicles` — so the board is
   * never narrowed by carrier/opiekun scope. `km.verify` (weryfikator, admin)
   * is the gate; the class-level ownership guards short-circuit (no `@*Owns`
   * decorator here).
   * Replaces the former `GET /vehicles/route-board`.
   */
  @Get('km-board')
  @RequirePermission('km.verify')
  async kmBoard(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(KmBoardQuerySchema)) query: KmBoardQuery,
  ): Promise<VehicleKmBoardDto> {
    return this.dailyKm.getBoard(query, user);
  }

  /**
   * Read-only km-report (Phase 7 REWORK #3 + §7.8 "my vehicles km" tab) — same
   * weekly grid, scoped by role SERVER-SIDE (resolved in the service from the
   * JWT, never a client param): planista → own `plannerId`; dyspozytor → all
   * his teams (`dispatchTeamId ∈ teamIds`, Phase 11 / T3); przewoznik → their OWN carrier; opiekun → the carriers they
   * supervise; eksport / admin / weryfikator → all. The drove-only narrowing is
   * preserved for planista/dyspozytor/eksport/admin/weryfikator; przewoznik /
   * opiekun see their FULL fleet incl. non-driving vehicles (service-derived
   * `includeIdle` — NO new query param, contract unchanged per
   * docs/14-design-system.md §7.8.7). Declared before `GET /:id` for
   * literal-segment match. Gate: `km.read` (every role listed above).
   */
  @Get('km-report')
  @RequirePermission('km.read')
  async kmReport(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(KmBoardQuerySchema)) query: KmBoardQuery,
  ): Promise<VehicleKmBoardDto> {
    return this.dailyKm.getReport(query, user);
  }

  @Get()
  @RequirePermission('vehicles.read')
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(VehicleFiltersSchema)) query: VehicleFilters,
  ): Promise<{ items: VehicleDto[]; nextCursor: string | null }> {
    return this.vehicles.list(user, query);
  }

  @Get(':id')
  @RequirePermission('vehicles.read')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @CarrierOwns('id', 'param', 'vehicleId')
  async getById(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<VehicleDto> {
    return this.vehicles.getById(user, id);
  }

  @Post()
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('fleet.write')
  // NOTE: deliberately NO `@OpiekunOwns('carrierId', 'body', 'carrierId')`
  // here. Guards run BEFORE interceptors in NestJS, and this endpoint uses
  // `FileFieldsInterceptor` (multer) to parse multipart/form-data. At guard
  // time `req.body` is still empty (Express body-parser doesn't touch
  // multipart), so the guard would always 400 with
  // «Brak identyfikatora zasobu (body.carrierId)» for opiekun callers — even
  // though `carrierId` IS in the payload. The carrier-ownership check is
  // performed at the service layer via `_assertCarrierAccessibleForWrite`
  // (vehicles.service.ts), which runs after Zod parses the multipart body.
  @UseInterceptors(
    FileFieldsInterceptor(ATTACHMENT_UPLOAD_FIELDS, MULTIPART_OPTIONS),
  )
  @Audit({
    action: 'createVehicle',
    targetType: 'Vehicle',
    targetKey: (_req, result) => (result as { id?: string }).id,
    // Multipart + S3 upload: do NOT hold a DB transaction across the network
    // I/O to MinIO (avoids the 5s interactive-tx timeout and connection-pool
    // hold). Atomicity is provided by `_attachUploadsWithRollback`, which
    // removes uploaded objects + the vehicle row on any failure.
    manualTransaction: true,
  })
  async create(
    @CurrentUser() user: AuthUser,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFiles() files: MultipartFiles,
  ): Promise<VehicleDto> {
    // docs/37 §4.3 — ONE snapshot of «Tryb uzupełniania danych» per request,
    // taken before parsing: active → the relaxed body + marks; else strict.
    if (await this.dataFillMode.isActive()) {
      const relaxed: CreateVehicleFillModeDto = parseMultipartBody(
        rawBody,
        CreateVehicleFillModeSchema,
      );
      return this.vehicles.createInFillMode(user, relaxed, collectAndValidateUploads(files));
    }
    const dto: CreateVehicleDto = parseMultipartBody(
      rawBody,
      CreateVehicleSchema,
    );
    const uploads = collectAndValidateUploads(files);
    return this.vehicles.create(user, dto, uploads);
  }

  // Carriers are view-only for vehicles — the carrier panel renders a
  // read-only list/detail. Only `fleet.write` holders (admin/opiekun) reach
  // the mutating handlers, so CarrierOwns is intentionally absent
  // (opiekun-ownership is enough).
  // Mirrors the trailers controller pattern.
  // `removeAttachmentIds` additionally needs `carrier_documents.delete` (admin
  // and the carrier's opiekun — customer decision 2026-11-12, reverting
  // 2026-11-04): `VehiclesService.update` answers 403
  // `ATTACHMENT_REMOVE_FORBIDDEN` to a caller without it, before any lookup or
  // write. New file parts alone stay on `fleet.write`.
  // `planner_transfer`: the first planista of a vehicle without one (stage A,
  // 2026-11-13) opens a row of its planista journal (history, planista fleet).
  @Patch(':id')
  @LiveTopic('vehicle', 'carrier', 'document_verification', 'planner_transfer')
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @UseInterceptors(
    FileFieldsInterceptor(ATTACHMENT_UPLOAD_FIELDS, MULTIPART_OPTIONS),
  )
  @Audit({
    action: 'updateVehicle',
    targetType: 'Vehicle',
    targetKey: (req) => req.params?.id,
    // Multipart + S3 upload — see createVehicle. Kept out of a DB transaction;
    // attachment add/remove failures are compensated in the service.
    manualTransaction: true,
  })
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body() rawBody: Record<string, unknown>,
    @UploadedFiles() files: MultipartFiles,
  ): Promise<VehicleDto> {
    // `plannerId`: on a vehicle WITH a planista the service refuses it for
    // every role, admin included — 422 `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER`
    // (docs/29 R1; the planista changes only through
    // `POST /vehicles/:id/planner-transfers`). A vehicle WITHOUT one takes its
    // first planista here, once (stage A, 2026-11-13; 409 on a lost race).
    const dto: UpdateVehicleDto = parseMultipartBody(
      rawBody,
      UpdateVehicleSchema,
    );
    const uploads = collectAndValidateUploads(files);
    return this.vehicles.update(id, dto, uploads, user);
  }

  @Post(':id/deactivate')
  @LiveTopic('vehicle', 'carrier', 'document_verification', 'planner_transfer') // cancels the pending planista transfer
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @Audit({
    action: 'deactivateVehicle',
    targetType: 'Vehicle',
    targetKey: (req) => req.params?.id,
  })
  async deactivate(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<VehicleDto> {
    // Also cancels the vehicle's pending planista-transfer request (docs/29 U6).
    return this.vehicles.deactivate(id, user);
  }

  @Post(':id/reactivate')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @Audit({
    action: 'reactivateVehicle',
    targetType: 'Vehicle',
    targetKey: (req) => req.params?.id,
  })
  async reactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<VehicleDto> {
    return this.vehicles.reactivate(id);
  }

  @Delete(':id')
  @LiveTopic('vehicle', 'carrier', 'document_verification', 'planner_transfer') // cancels the pending planista transfer
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('fleet.write')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @Audit({
    action: 'deleteVehicle',
    targetType: 'Vehicle',
    targetKey: (req) => req.params?.id,
  })
  async delete(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<void> {
    await this.vehicles.softDelete(id, user);
  }

  // Vehicle hard-delete (`DELETE /vehicles/:id/hard`) was RETIRED in the
  // vehicle-status rework (Step B): admin deletion is now a plain soft-delete
  // (`DELETE /vehicles/:id` above), keeping the row + plate on record so the
  // future "no re-add for 3 months" rule has an anchor. See
  // docs/13-api-design.md#vehicles.

  // ── Attachments ──────────────────────────────────────────

  @Get(':id/attachments')
  @RequirePermission('vehicles.read')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @CarrierOwns('id', 'param', 'vehicleId')
  async listAttachments(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<VehicleAttachmentDto[]> {
    return this.vehicles.listAttachments(id);
  }

  @Get(':id/attachments/:attachmentId/download')
  @RequirePermission('vehicles.read')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @CarrierOwns('id', 'param', 'vehicleId')
  async downloadAttachment(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { object, fileName, mimeType, category } =
      await this.vehicles.downloadAttachment(id, attachmentId);
    // Access trail for vehicle documents (not an audit row). Ids + category
    // only, never the original filename.
    this.logger.log({
      msg: 'attachment downloaded',
      entity: 'Vehicle',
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
   * Deletes an umowa GPS / porozumienie file (soft-delete; docs/13
   * «Vehicles»). `carrier_documents.delete` — admin and the carrier's
   * opiekun (customer decision 2026-11-12, reverting 2026-11-04 when it was
   * admin-only). `@OpiekunOwns` is the opiekun's scope: his own carriers only
   * (403 on another opiekun's, 404 on a missing vehicle); an opiekun whose
   * right was revoked per user (B6) gets 403. A przewoznik never holds the
   * right (carrier fleet is read-only, docs/03-roles.md#przewoznik), so
   * `@CarrierOwns` is absent.
   */
  @Delete(':id/attachments/:attachmentId')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('carrier_documents.delete')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @Audit({
    action: 'deleteVehicleAttachment',
    targetType: 'VehicleAttachment',
    targetKey: (req) => req.params?.attachmentId,
  })
  async deleteAttachment(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
  ): Promise<void> {
    await this.vehicles.deleteAttachment(id, attachmentId);
  }

  /**
   * The expiry-edit route of an existing umowa GPS / porozumienie file
   * (docs/30 §3 rows 2, 13 as revised by §6 «Доработка (2026-11-03)»;
   * docs/14 B.5a). `carrier_documents.edit_expiry` — admin ONLY (customer
   * decision 2026-11-03); `@OpiekunOwns` stays as defence in depth. Vehicle
   * documents have no expiry since 2026-11-12: a date → 422
   * `DOCUMENT_EXPIRY_NOT_ALLOWED` (nothing written); `null` clears a
   * leftover date. Kept (not removed) so a stale admin tab gets that 422, not
   * a 404. Audited with before / after.
   */
  @Patch(':id/attachments/:attachmentId')
  @LiveTopic('vehicle', 'carrier', 'document_verification')
  @RequirePermission('carrier_documents.edit_expiry')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @Audit({
    action: 'updateVehicleAttachment',
    targetType: 'VehicleAttachment',
    targetKey: (req) => req.params?.attachmentId,
  })
  async updateAttachmentExpiry(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('attachmentId', new ZodValidationPipe(UuidSchema))
    attachmentId: string,
    @Body(new ZodValidationPipe(UpdateAttachmentExpirySchema))
    dto: UpdateAttachmentExpiryDto,
  ): Promise<VehicleAttachmentDto> {
    return this.vehicles.updateAttachmentExpiry(id, attachmentId, dto.expiresAt);
  }

  // ── Daily km (Phase 7 REWORK #3 weryfikator km-board) ────

  /**
   * UPSERTs one (vehicle, day) km mark. `km.verify` (weryfikator/admin) only.
   * `state='drove'` requires `km >= 0` (`0` = w trasie without a load,
   * docs/31 §5.1); `state='idle'` forbids `km`. Re-stamping a day overwrites
   * the previous mark (unique on (vehicleId, date)) but never the planista's
   * explanation. When `state='drove'` with `km > 0` the vehicle's
   * `lastDroveAt` is bumped to `max(lastDroveAt, date)` in the same
   * `@Audit`-opened transaction (ambient `prisma.tx` — upsert + bump + audit
   * row commit atomically). No ownership decorator: the class-level ownership
   * guards short-circuit for weryfikator/admin. Replaces the former
   * `POST /vehicles/:id/route-status`.
   */
  @Put(':id/daily-km')
  @LiveTopic('vehicle_km')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('km.verify')
  @Audit({
    action: 'vehicle.setDailyKm',
    targetType: 'Vehicle',
    targetKey: (req) => req.params?.id,
  })
  async setDailyKm(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(SetVehicleDailyKmSchema))
    dto: SetVehicleDailyKmDto,
  ): Promise<VehicleDailyKmDto> {
    return this.dailyKm.setDailyKm(user, id, dto);
  }

  /**
   * Clears ONE (vehicle, day) km mark via `?date=YYYY-MM-DD`, returning the
   * cell to «not checked» (row absence). `km.verify` (weryfikator/admin) only —
   * mirrors the PUT write gate; no ownership decorator (the class-level
   * ownership guards short-circuit for these roles). IDEMPOTENT: clearing an
   * already-absent / «not checked» cell still returns 204, never 404 (the
   * service uses `deleteMany`). `Vehicle.lastDroveAt` is left untouched on
   * delete (it only ever moves forward — see the service note). The delete +
   * audit row commit atomically in the `@Audit`-opened transaction (ambient
   * `prisma.tx`).
   */
  @Delete(':id/daily-km')
  @LiveTopic('vehicle_km')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('km.verify')
  @Audit({
    action: 'vehicle.clearDailyKm',
    targetType: 'Vehicle',
    targetKey: (req) => req.params?.id,
  })
  async clearDailyKm(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Query(new ZodValidationPipe(DeleteVehicleDailyKmQuerySchema))
    query: DeleteVehicleDailyKmQuery,
  ): Promise<void> {
    await this.dailyKm.clearDailyKm(user, id, query.date);
  }

  /**
   * The planista's explanation of one recorded day (docs/31 §5.3) — body
   * `{ text }`, trimmed, ≤ 500 chars; an empty `text` clears it. `km.explain`
   * (admin, planista); the vehicle scope is a resource check in the service:
   * admin any vehicle, a planista (a lider too, since 2026-11-17) only as the
   * vehicle's current planista (403 `DAILY_KM_EXPLAIN_FORBIDDEN`). The day must
   * already have a row, any state (422 `DAILY_KM_NOT_RECORDED`). Answers the
   * updated row in the `GET :id/daily-km` row shape. No ownership decorator:
   * the class-level guards short-circuit for admin / planista. The write and
   * the audit row (before / after = the row DTO) commit together.
   */
  @Put(':id/daily-km/:date/explanation')
  @LiveTopic('vehicle_km')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('km.explain')
  @Audit({
    action: DAILY_KM_EXPLAIN_AUDIT.action,
    targetType: DAILY_KM_EXPLAIN_AUDIT.targetType,
    targetKey: (req) =>
      req.params?.id && req.params?.date
        ? `${req.params.id}:${req.params.date}`
        : undefined,
  })
  async explainDailyKm(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Param('date', new ZodValidationPipe(IsoDateSchema)) date: string,
    @Body(new ZodValidationPipe(SetDailyKmExplanationSchema))
    dto: SetDailyKmExplanationDto,
  ): Promise<VehicleDailyKmDto> {
    return this.dailyKm.setExplanation(user, id, date, dto);
  }

  /**
   * Daily-km history of one vehicle (newest-first), optionally bounded by
   * `?from&to` (date-only, inclusive). Drives the «Historia» modal for
   * weryfikator/admin AND the carrier panel's km-calendar for przewoznik.
   *
   * Gate: `km.read` (every role but pracownik). Row access mirrors
   * `GET /vehicles/:id` (getById) so the read fans out by role exactly like
   * vehicle detail:
   *  - weryfikator / admin / planista / dyspozytor / eksport → read any vehicle
   *    (ownership guards short-circuit for these roles — see below). `eksport`
   *    has all-access read on outflows and the related km (same posture as the
   *    km-report scope) — its read-only delegation modal renders the vehicle's
   *    km-calendar (DelegationKmCalendar → useVehicleDailyKmHistory), so it must
   *    reach this endpoint for ANY vehicle. The WRITE side stays weryfikator/
   *    admin-only;
   *  - opiekun → only vehicles of carriers they supervise
   *    (`OpiekunOwnershipGuard` resolves vehicleId → carrierId → opiekunId);
   *  - przewoznik → only their OWN vehicles (`CarrierOwnershipGuard` resolves
   *    vehicleId → carrierId and compares to the caller's carrier profile;
   *    a foreign vehicle yields 403 → no IDOR).
   *
   * Both ownership guards are no-ops for the roles they don't govern:
   * `CarrierOwnershipGuard` returns early unless role==='przewoznik';
   * `OpiekunOwnershipGuard` bypasses admin and returns early unless
   * role==='opiekun'. So weryfikator (and the rest) keep full «Historia»
   * access despite the `@*Owns` decorators.
   *
   * The WRITE side (`PUT :id/daily-km`) stays `km.verify` (weryfikator/admin)
   * — carriers and planners never edit km. Replaces the former
   * `GET /vehicles/:id/route-status`.
   *
   * Rows carry `guaranteeDay` / `lowKm` / `explanation` (docs/31 §5.2); a
   * przewoznik gets `lowKm: false` and `explanation: null` on every row.
   */
  @Get(':id/daily-km')
  @RequirePermission('km.read')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @CarrierOwns('id', 'param', 'vehicleId')
  async getDailyKm(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Query(new ZodValidationPipe(VehicleDailyKmHistoryQuerySchema))
    query: VehicleDailyKmHistoryQuery,
  ): Promise<VehicleDailyKmDto[]> {
    return this.dailyKm.getHistory(user, id, query);
  }
}

/**
 * Coerces the raw multipart text fields (all strings) into the typed shape
 * the Zod schema expects, then validates. On failure the `ZodValidationPipe`
 * throws a 400 carrying the issues (formatted by the global RFC 7807 filter).
 *
 * The schema type is `z.ZodTypeAny` so `ZodEffects` schemas (those with
 * `.refine(...)`, e.g. `CreateVehicleSchema`) are accepted; the inferred
 * output type flows through `z.infer<S>` to the caller.
 */
function parseMultipartBody<S extends z.ZodTypeAny>(
  rawBody: Record<string, unknown>,
  schema: S,
): z.infer<S> {
  const coerced = coerceVehicleMultipartBody(rawBody ?? {});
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
