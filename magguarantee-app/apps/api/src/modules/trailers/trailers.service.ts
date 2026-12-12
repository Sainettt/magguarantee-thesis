import { randomUUID } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  MIN_SECURING_COUNT_WHEN_CHECKED,
  TRAILER_PLACEHOLDER_TYPE_NAME,
  TRAILER_SECURING_COUNT_KEY,
  TRAILER_CERT_XL_VALID_MESSAGES,
  TRAILER_SECURING_ITEMS,
  TRAILER_STD_TYPE_MISSING,
  TRAILER_STD_TYPE_MISSING_MESSAGE,
  blocksDeparture,
  carrierOwnedKeysIn,
  certXlValidProblem,
  documentStatusForUploader,
  fillModeCreate,
  type CreateTrailerDto,
  type CreateTrailerFillModeDto,
  type FillModeCreateValues,
  type DocumentStatus,
  type TrailerAttachmentCategory,
  type TrailerAttachmentDto,
  type TrailerDto,
  type TrailerFilters,
  type UpdateTrailerCarrierFieldsDto,
  type UpdateTrailerDto,
} from '@magguarantee/shared';

import {
  assertMayRemoveAttachments,
  documentLifecycleToDto,
  parseExpiresAt,
  storageKeyExtension,
  type UploadedFile,
} from '../../common/attachments';
import { AuditContext } from '../../common/audit';
import { assertMayWriteCarrierOwnedFields } from '../../common/authz/carrier-owned-fields';
import {
  isPrismaForeignKeyViolation,
  isPrismaUniqueViolation,
  uniqueViolationToConflict,
} from '../../common/errors/prisma-error';
import {
  auditPendingMarksSynced,
  auditStaleMarksDropped,
  hidePendingFromCarrier,
  pendingFieldsAfterSave,
  pendingFieldsAfterState,
  pendingFieldsAfterSync,
} from '../../common/utils/pending-fields';
import { auditCertXlMarkedValid } from '../../common/utils/trailer-cert-xl';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarriersRepository } from '../carriers/carriers.repository';
import { StorageService, type StorageObject } from '../storage/storage.service';
import { TrailerTypesRepository } from '../trailer-types/trailer-types.repository';
import {
  assertTrailerFileAllowed,
  type CategorizedUpload,
} from './attachment-validation';
import {
  TrailerAttachmentsRepository,
  type CreateTrailerAttachmentInput,
  type TrailerAttachmentRow,
} from './trailer-attachments.repository';
import {
  TrailersRepository,
  type TrailerRow,
  type TrailerRowAttachment,
} from './trailers.repository';

/**
 * Machine code for the hard-delete reference-guard 409. Published in
 * docs/13-api-design.md#trailers — do NOT rename.
 */
const TRAILER_HAS_REFERENCES_CODE = 'TRAILER_HAS_REFERENCES';

/**
 * A trailer create with every NOT NULL column filled — the strict DTO as is,
 * or a data-fill mode DTO after its placeholders (`fillModeCreate`) with the
 * STD type resolved. The strict `CreateTrailerDto` is assignable to it.
 */
type TrailerCreateValues = Omit<
  FillModeCreateValues<'trailer', CreateTrailerFillModeDto>,
  'trailerTypeId'
> & { trailerTypeId: string };

/** How a create validates — strict, or the data-fill mode (docs/37 §4.4–4.5). */
interface TrailerCreateMode {
  /** `certXl` without its file becomes the mark `certXlFile` instead of a 422. */
  fillMode: boolean;
  /** The marks to store with the row (`[]` in strict mode). */
  pendingFields: string[];
}

const STRICT_CREATE: TrailerCreateMode = { fillMode: false, pendingFields: [] };

/**
 * Trailers CRUD service per docs/13-api-design.md#trailers.
 *
 * Multipart: create/update accept file parts (the XL certificate) plus scalar
 * fields. Required-attachment rule (service-layer, file arrives out-of-band):
 *   - `certXl=true` ⇒ ≥1 live `cert_xl` attachment (PDF-only, MIME-checked in
 *     `collectAndValidateUploads`) — for «Jest, ważny» and «Jest, nieważny»
 *     alike. The file has no expiry since 2026-11-23 (rule `none`): every
 *     form-uploaded file is stored with `expiresAt = null`.
 * «Certyfikat XL» pair (2026-11-23, shared `certXlValidProblem`): `certXlValid`
 * is written with every `certXl` write — the answer under `certXl: true`,
 * `null` otherwise (DB CHECK); 422 `TRAILER_CERT_XL_VALID_REQUIRED` /
 * `…_NOT_ALLOWED` on the merged row. A NEW staff-approved certificate turns
 * «nieważny» into «ważny» (`attachFile`, PATCH without `certXlValid`).
 * Cross-field rules (service-layer, authoritative post-patch — Zod can't see a
 * partial PATCH): belts/mats/beams counts given and ≥ 1 when flagged (1–2 saves;
 * the shortfall to 3 is shown, not refused — docs/37 §5.3); slidingRoof ⇒ edscha.
 */
@Injectable()
export class TrailersService {
  private readonly logger = new Logger(TrailersService.name);

  constructor(
    private readonly trailers: TrailersRepository,
    private readonly carriers: CarriersRepository,
    private readonly trailerTypes: TrailerTypesRepository,
    private readonly attachments: TrailerAttachmentsRepository,
    private readonly storage: StorageService,
  ) {}

  async list(
    user: AuthUser,
    filters: TrailerFilters,
  ): Promise<{ items: TrailerDto[]; nextCursor: string | null }> {
    const effective = await this._scopeFilters(user, filters);
    const rows = await this.trailers.list(effective);
    const hasNext = rows.length > effective.limit;
    const page = hasNext ? rows.slice(0, effective.limit) : rows;
    return {
      // docs/36 decision 11 — a przewoźnik never sees the «Do uzupełnienia» marks.
      items: page.map((r) => hidePendingFromCarrier(this.toDto(r), user)),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** `viewer` decides only what is shown (decision 11); the row scope is the route's guards. */
  async getById(viewer: AuthUser, id: string): Promise<TrailerDto> {
    const row = await this.trailers.findById(id);
    if (!row) throw new NotFoundException('Naczepa nie znaleziona');
    return hidePendingFromCarrier(this.toDto(row), viewer);
  }

  /**
   * Creates a trailer plus its XL-certificate attachment(s). Order:
   * carrier-access check → active-type check → rules (cert_xl + counts/edscha)
   * → create Trailer → upload files → insert attachment rows. On any post-create
   * failure the uploaded objects and the trailer row are rolled back.
   */
  async create(
    user: AuthUser,
    dto: CreateTrailerDto,
    uploads: CategorizedUpload[],
  ): Promise<TrailerDto> {
    // docs/38 §4.4 — mats are the carrier's (admin may set them); checked
    // before any read or write (403 CARRIER_OWNED_FIELD_FORBIDDEN).
    assertMayWriteCarrierOwnedFields('trailer', dto, user);
    return this._create(user, dto, uploads, STRICT_CREATE);
  }

  /**
   * `POST /trailers` while «Tryb uzupełniania danych» is active (docs/37
   * §4.3–4.5, §4.8). An empty `trailerTypeId` becomes the ACTIVE type `STD`
   * (by name) + mark — no such type → 422 `TRAILER_STD_TYPE_MISSING` with
   * nothing written; an empty `sideClearance` becomes `0` + mark; `certXl`
   * without its file part becomes the mark `certXlFile` instead of a 422
   * (shared `fillModeCreate`). The counts / edscha rules stay.
   */
  async createInFillMode(
    user: AuthUser,
    dto: CreateTrailerFillModeDto,
    uploads: CategorizedUpload[],
  ): Promise<TrailerDto> {
    // docs/38 §4.4 — the same carrier-owned-field gate as the strict create.
    assertMayWriteCarrierOwnedFields('trailer', dto, user);
    const stdTrailerTypeId =
      dto.trailerTypeId === undefined ? await this._placeholderTrailerTypeId() : null;
    const { values, pendingFields } = fillModeCreate('trailer', dto, {
      fileCategories: uploads.map((u) => u.category),
      stdTrailerTypeId,
    });
    const trailerTypeId = values.trailerTypeId;
    if (trailerTypeId === null) throw this._stdTypeMissing();
    AuditContext.setMetadata({ dataFillMode: true });
    return this._create(user, { ...values, trailerTypeId }, uploads, {
      fillMode: true,
      pendingFields,
    });
  }

  /** The common create of both modes (see `create` for the order of steps). */
  private async _create(
    user: AuthUser,
    dto: TrailerCreateValues,
    uploads: CategorizedUpload[],
    mode: TrailerCreateMode,
  ): Promise<TrailerDto> {
    await this._assertCarrierAccessibleForWrite(user, dto.carrierId);
    await this._assertActiveTrailerType(dto.trailerTypeId);

    this._assertCertXlValidPair(dto.certXl, dto.certXlValid);
    this._assertTrailerRulesOnCreate(dto, uploads, mode.fillMode);

    let row: TrailerRow;
    try {
      row = await this.trailers.create({
        carrierId: dto.carrierId,
        plateNumber: dto.plateNumber,
        active: dto.active,
        trailerTypeId: dto.trailerTypeId,
        sideClearance: dto.sideClearance,
        belts: dto.belts ?? null,
        beltsCount: dto.beltsCount ?? null,
        mats: dto.mats ?? null,
        // docs/38 §4.5 — a count only under ticked mats.
        matsCount: dto.mats === true ? (dto.matsCount ?? null) : null,
        beams: dto.beams ?? null,
        beamsCount: dto.beamsCount ?? null,
        innerLength: dto.innerLength ?? null,
        innerWidth: dto.innerWidth ?? null,
        innerHeight: dto.innerHeight ?? null,
        capacity: dto.capacity ?? null,
        liftingRoof: dto.liftingRoof ?? false,
        slidingRoof: dto.slidingRoof ?? false,
        edscha: dto.edscha ?? null,
        palletBox: dto.palletBox ?? false,
        certXl: dto.certXl ?? null,
        // DB CHECK: the answer only under «Jest» (the pair is asserted above).
        certXlValid: dto.certXl === true ? (dto.certXlValid ?? null) : null,
        multilock: dto.multilock ?? null,
        notes: dto.notes ?? null,
        pendingFields: mode.pendingFields,
      });
    } catch (err) {
      throw uniqueViolationToConflict(
        err,
        'Naczepa o tym numerze rejestracyjnym już istnieje u tego przewoźnika',
      );
    }

    // No automatic «ważny» on create: the body always carries the answer
    // (certXl true ⇒ certXlValid required), and the sent value wins.
    const persisted = await this._attachUploadsWithRollback(
      row,
      uploads,
      this._provenanceOf(user),
      { rollbackTrailer: true },
    );
    return hidePendingFromCarrier(this.toDto(persisted), user);
  }

  /**
   * Updates a trailer. Supports adding new attachments (file parts) and
   * removing existing ones (`removeAttachmentIds`; soft-delete + storage
   * object). The required-attachment rule must hold over the post-update
   * set: existing live attachments minus removed plus newly uploaded.
   *
   * Removing needs `carrier_documents.delete` on top of the route's
   * `fleet.write` — admin and the carrier's opiekun (customer decision
   * 2026-11-12, reverting 2026-11-04; the check itself dates from docs/30 §6
   * «Доработка (2026-11-04)»): a non-empty `removeAttachmentIds` without it
   * is 403 `ATTACHMENT_REMOVE_FORBIDDEN` before anything is read or written
   * (`assertMayRemoveAttachments`, a `can()` capability check — the scope
   * is the route's `@OpiekunOwns`; fails closed without `actor`). New file
   * parts alone are not affected.
   *
   * «Certyfikat XL» (2026-11-23): `certXl` / `certXlValid` are merged with the
   * stored row and checked as a pair (`_mergeCertXl`, 422 before any
   * write); a NEW certificate stored here as `approved` (staff) turns
   * «nieważny» into «ważny» in the transaction of its row — unless this PATCH
   * sends `certXlValid` itself (the form sends what the user sees).
   */
  async update(
    id: string,
    dto: UpdateTrailerDto,
    uploads: CategorizedUpload[],
    actor?: AuthUser,
  ): Promise<TrailerDto> {
    // `removeAttachmentIds` deletes documents: `carrier_documents.delete`
    // (admin and the carrier's opiekun — customer decision 2026-11-12,
    // reverting 2026-11-04). Checked FIRST — before any lookup, storage
    // put or DB write — so a refused request changes nothing (403
    // `ATTACHMENT_REMOVE_FORBIDDEN`).
    assertMayRemoveAttachments(dto.removeAttachmentIds, actor);
    // docs/38 §4.4 — mats are the carrier's; among staff only admin
    // (`fleet.carrier_fields.write`) may send them. Same «first, nothing
    // written» order (403 CARRIER_OWNED_FIELD_FORBIDDEN).
    assertMayWriteCarrierOwnedFields('trailer', dto, actor);
    const existing = await this.trailers.findById(id);
    if (!existing) throw new NotFoundException('Naczepa nie znaleziona');
    AuditContext.setBefore(this.toDto(existing));
    if (dto.trailerTypeId !== undefined) {
      await this._assertActiveTrailerType(dto.trailerTypeId);
    }

    const removeIds = dto.removeAttachmentIds ?? [];
    const toRemove = await this._resolveRemovals(id, removeIds);

    const certXl = this._mergeCertXl(existing, dto);
    this._assertTrailerRulesOnUpdate(
      existing,
      dto,
      uploads,
      new Set(toRemove.map((a) => a.id)),
    );

    // docs/36 §3.1 p. 11 — the marks this save clears (from the parsed DTO,
    // multipart already coerced) ride the same UPDATE as the scalars.
    const pendingFields = pendingFieldsAfterSave('trailer', existing.pendingFields, dto);
    const patch = {
      ...this._buildUpdatePatch(dto),
      ...certXl.patch,
      ...(pendingFields !== undefined ? { pendingFields } : {}),
    };

    try {
      await this.trailers.update(id, patch);
    } catch (err) {
      if (isPrismaUniqueViolation(err)) {
        throw uniqueViolationToConflict(
          err,
          'Naczepa o tym numerze rejestracyjnym już istnieje u tego przewoźnika',
        );
      }
      throw err;
    }

    // Attachment removals are soft-delete only — the MinIO object stays
    // (decision 2026-11-04).
    for (const a of toRemove) {
      await this.attachments.softDelete(a.id);
    }
    // The uploader is recorded on PATCH too (it was lost before 2026-10-29).
    await this._attachUploadsWithRollback(
      existing,
      uploads,
      this._provenanceOf(actor),
      // A sent `certXlValid` wins over the automatic «ważny» (decision (e)).
      { markCertXlValid: dto.certXlValid === undefined && isCertXlInvalid(certXl.merged) },
    );

    // docs/37 §4.6 — the non-field marks re-checked on the state AFTER the
    // whole save (`certXl`, files added / removed).
    const fresh = await this.trailers.findById(id);
    const finalRow = fresh ? await this._dropStaleMarks(fresh) : existing;
    return hidePendingFromCarrier(this.toDto(finalRow), actor);
  }

  /**
   * `PATCH /carriers/:carrierId/trailers/:trailerId/carrier-fields` — the
   * carrier fills in his trailer's mats (docs/38; admin may use it too). The
   * body is already the parsed `UpdateTrailerCarrierFieldsSchema`: exactly
   * `{ mats, matsCount }`, the shared count rule applied, `matsCount` `null`
   * under unticked mats — written as is, no merge with the row. Applies at
   * once (decision 5), nobody is notified (decision 8); the audit row carries
   * before / after, the live topics refresh staff screens.
   *
   * No marks are touched: mats are not a `PENDABLE_FIELDS` key (§4.8).
   *
   * @throws NotFoundException the trailer is missing, deleted or not of `carrierId`
   */
  async updateCarrierFields(
    carrierId: string,
    trailerId: string,
    dto: UpdateTrailerCarrierFieldsDto,
    actor: AuthUser,
  ): Promise<TrailerDto> {
    // scope: the trailer must be a live trailer OF carrier `:id` — the route's
    // `@CarrierOwns` has tied `:id` to the przewoźnik (admin: any carrier);
    // another carrier's trailer is 404, never revealed (docs/38 §4.3).
    const existing = await this.trailers.findById(trailerId);
    if (!existing || existing.carrierId !== carrierId) {
      throw new NotFoundException('Naczepa nie znaleziona');
    }
    AuditContext.setBefore(this.toDto(existing));
    await this.trailers.update(trailerId, { mats: dto.mats, matsCount: dto.matsCount });
    const fresh = await this.trailers.findById(trailerId);
    if (!fresh) throw new NotFoundException('Naczepa nie znaleziona');
    return hidePendingFromCarrier(this.toDto(fresh), actor);
  }

  async deactivate(id: string): Promise<TrailerDto> {
    const existing = await this.trailers.findById(id);
    if (!existing) throw new NotFoundException('Naczepa nie znaleziona');
    if (!existing.active) {
      throw new ConflictException('Naczepa jest już nieaktywna');
    }
    AuditContext.setBefore(this.toDto(existing));
    const row = await this.trailers.setActive(id, false);
    return this.toDto(row);
  }

  async reactivate(id: string): Promise<TrailerDto> {
    const existing = await this.trailers.findById(id);
    if (!existing) throw new NotFoundException('Naczepa nie znaleziona');
    if (existing.active) {
      throw new ConflictException('Naczepa jest już aktywna');
    }
    AuditContext.setBefore(this.toDto(existing));
    const row = await this.trailers.setActive(id, true);
    return this.toDto(row);
  }

  async softDelete(id: string): Promise<void> {
    const existing = await this.trailers.findById(id);
    if (!existing) throw new NotFoundException('Naczepa nie znaleziona');
    AuditContext.setBefore(this.toDto(existing));
    await this.trailers.softDelete(id);
  }

  /**
   * Hard-deletes a trailer row. Phase 4.4 admin-only flow — `reason` required
   * (Zod-validated upstream) and lands in `audit_log.metadata.reason`.
   *
   * `trailer_attachments` is `ON DELETE CASCADE`, so those rows go with the
   * trailer; the MinIO objects stay (decision 2026-11-04), orphaned — findable
   * only by the key prefix `trailers/<id>/`. But `delegations.trailerId` is
   * `ON DELETE RESTRICT` (since migration 20260518113943): a physical delete
   * of a referenced trailer would fail late with P2003 → 500. We refuse
   * deterministically with a 409 (`TRAILER_HAS_REFERENCES`) — a pre-flight
   * `countReferencingRows` guard (incl. soft-deleted delegations) plus a
   * TOCTOU P2003 catch.
   */
  async hardDelete(id: string, reason: string): Promise<void> {
    const existing = await this.trailers.findById(id);
    if (!existing) throw new NotFoundException('Naczepa nie znaleziona');

    const references = await this.trailers.countReferencingRows(id);
    if (references > 0) {
      throw this._referencesConflict();
    }

    AuditContext.setBefore(this.toDto(existing));
    AuditContext.setMetadata({ reason });
    try {
      await this.trailers.hardDelete(id);
    } catch (err) {
      if (isPrismaForeignKeyViolation(err)) {
        throw this._referencesConflict();
      }
      throw err;
    }
  }

  /**
   * Builds the 409 for a hard-delete blocked by referencing rows — 409
   * `ConflictException` (mirroring `TeamsService`/`TrailerTypesService`) with
   * the machine code lifted into the RFC-7807 `extensions` bag (the envelope
   * `ClaimAttachmentsService` uses) so the web reads `body.extensions.code`.
   * The code (`TRAILER_HAS_REFERENCES`) is published in
   * docs/13-api-design.md#trailers.
   */
  private _referencesConflict(): ConflictException {
    return new ConflictException({
      code: TRAILER_HAS_REFERENCES_CODE,
      message:
        'Nie można trwale usunąć naczepy — istnieją powiązane rekordy ' +
        '(wyjazdy). Trwałe usunięcie jest możliwe tylko dla pustych rekordów.',
      extensions: { code: TRAILER_HAS_REFERENCES_CODE },
    });
  }

  // ── Attachments ──────────────────────────────────────────

  /** Lists the non-deleted attachments of a trailer as public DTOs. */
  async listAttachments(trailerId: string): Promise<TrailerAttachmentDto[]> {
    const trailer = await this.trailers.findById(trailerId);
    if (!trailer) throw new NotFoundException('Naczepa nie znaleziona');
    const rows = await this.attachments.listByTrailer(trailerId);
    return rows.map((r) => attachmentRowToDto(r));
  }

  /**
   * Returns the byte stream + metadata for an attachment so the controller can
   * proxy it to the HTTP response (MinIO is not publicly reachable).
   */
  async downloadAttachment(
    trailerId: string,
    attachmentId: string,
  ): Promise<{
    object: StorageObject;
    fileName: string;
    mimeType: string;
    category: TrailerAttachmentCategory;
  }> {
    const att = await this._loadAttachmentOf(trailerId, attachmentId);
    const object = await this.storage.getObject(att.storageKey);
    return {
      object,
      fileName: att.fileName,
      mimeType: att.mimeType,
      // For the controller's download log line (ids + category, no filename).
      category: att.category,
    };
  }

  /**
   * Soft-deletes an attachment row. The MinIO object stays under the row's
   * `storageKey` (decision 2026-11-04 — user deletes never remove objects), so
   * ops can restore the file by clearing `deletedAt`.
   *
   * The route does NOT refuse the last approved certyfikat XL of a trailer
   * whose `certXl` stays on (only a PATCH does); instead the trailer gets the
   * «Do uzupełnienia» mark `certXlFile` (docs/37 §5.2 decision 13,
   * `metadata.pendingMarksAdded`) — its new wyjazdy are blocked until an
   * approved certificate is back (decision 7).
   */
  async deleteAttachment(
    trailerId: string,
    attachmentId: string,
  ): Promise<void> {
    const att = await this._loadAttachmentOf(trailerId, attachmentId);
    await this.attachments.softDelete(att.id);
    // docs/37 §5.2 decision 13 — the path that can OPEN the `certXlFile`
    // condition: sync (add + drop), not drop-only.
    const after = await this.trailers.findById(trailerId);
    if (after) await this._syncMarks(after);
  }

  /**
   * `PATCH /trailers/:id/attachments/:attachmentId` — the explicit "change the
   * date of an existing file" route (docs/30 §3 rows 2, 13; docs/14 B.5a).
   * The certyfikat XL has no expiry since 2026-11-23
   * (`DOCUMENT_EXPIRY_RULE.trailer` = `none`), so the shared rule check
   * (`parseExpiresAt`) answers a date with 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`
   * before any write; `null` stays accepted (clears a leftover date) — the
   * same as the vehicle route since 2026-11-12. Kept so a stale admin tab gets
   * that 422, not a 404. Audited with before / after.
   */
  async updateAttachmentExpiry(
    trailerId: string,
    attachmentId: string,
    expiresAt: string | null,
  ): Promise<TrailerAttachmentDto> {
    const att = await this._loadAttachmentOf(trailerId, attachmentId);
    const parsed = parseExpiresAt('trailer', att.category, expiresAt);
    AuditContext.setBefore(attachmentRowToDto(att));
    const row = await this.attachments.updateExpiry(att.id, parsed);
    return attachmentRowToDto(row);
  }

  /**
   * Stores ONE file for an existing trailer: validate it (MIME / size, cert_xl
   * → PDF) → put the bytes to MinIO → insert the row; the object is removed
   * again when the insert fails. The caller decides category, expiry
   * (`parseExpiresAt` — always `null` for `cert_xl` since 2026-11-23), status
   * and uploader — reused by the carrier-scoped upload of the «Dokumenty» tab
   * (docs/30 §3 row 10, stage 4). A staff upload (`approved`) of a certyfikat
   * XL turns the trailer «Jest, nieważny» into «Jest, ważny» in the same
   * transaction as its row (owner decision 2026-11-23 (e)); a carrier's
   * `pending` file does it only when approved in the verification queue.
   */
  async attachFile(
    trailerId: string,
    category: TrailerAttachmentCategory,
    file: UploadedFile,
    meta: UploadProvenance & { expiresAt: Date | null },
  ): Promise<TrailerAttachmentDto> {
    const trailer = await this.trailers.findById(trailerId);
    if (!trailer) throw new NotFoundException('Naczepa nie znaleziona');
    assertTrailerFileAllowed(category, file);
    const row = await this._putAndInsert(trailerId, category, file, meta, isCertXlInvalid(trailer));
    // docs/37 §4.6 — a staff upload is approved at once and can close the
    // `certXlFile` mark; a carrier's (pending) one cannot.
    const after = await this.trailers.findById(trailerId);
    if (after) await this._dropStaleMarks(after);
    return attachmentRowToDto(row);
  }

  /**
   * Drops the trailer's non-field marks that no longer hold on `row` — the
   * state AFTER a change (docs/37 §4.6, shared `stalePendingKeys`): the
   * `certXlFile` mark once `certXl` is off or an approved, live XL
   * certificate exists. Only removes; writes (and notes it on the audit row)
   * only when something changed. Answers the row to answer with.
   */
  private async _dropStaleMarks(row: TrailerRow): Promise<TrailerRow> {
    const next = pendingFieldsAfterState('trailer', row.pendingFields, row);
    if (next === undefined) return row;
    const updated = await this.trailers.update(row.id, { pendingFields: next });
    auditStaleMarksDropped('trailer', row.id, next);
    return updated;
  }

  /**
   * {@link _dropStaleMarks} plus the adding half (docs/37 §5.2 decision 13,
   * shared `syncPendingStateKeys`): `certXlFile` is added when `certXl` is on
   * and no approved, live XL certificate is left. Only the attachment DELETE
   * uses it. Writes (and notes `pendingMarksAdded` / `staleMarksDropped` on the
   * audit row) only when something changed.
   */
  private async _syncMarks(row: TrailerRow): Promise<TrailerRow> {
    const next = pendingFieldsAfterSync('trailer', row.pendingFields, row);
    if (next === undefined) return row;
    const updated = await this.trailers.update(row.id, { pendingFields: next });
    auditPendingMarksSynced('trailer', row.id, row.pendingFields, next);
    return updated;
  }

  /** Id of the ACTIVE trailer type `STD` (by name) — the placeholder type; `null` = none. */
  private async _placeholderTrailerTypeId(): Promise<string | null> {
    const std = await this.trailerTypes.findByName(TRAILER_PLACEHOLDER_TYPE_NAME);
    return std !== null && std.active ? std.id : null;
  }

  /** 422 of a fill-mode create without a type while there is no active `STD` type. */
  private _stdTypeMissing(): UnprocessableEntityException {
    return new UnprocessableEntityException({
      message: TRAILER_STD_TYPE_MISSING_MESSAGE,
      extensions: { code: TRAILER_STD_TYPE_MISSING, field: 'trailerTypeId' },
    });
  }

  // ── Internals: persistence ───────────────────────────────

  private _buildUpdatePatch(dto: UpdateTrailerDto): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    const passthrough: (keyof UpdateTrailerDto)[] = [
      'plateNumber',
      'active',
      'trailerTypeId',
      'sideClearance',
      'belts',
      'beltsCount',
      'mats',
      'matsCount',
      'beams',
      'beamsCount',
      'innerLength',
      'innerWidth',
      'innerHeight',
      'capacity',
      'liftingRoof',
      'slidingRoof',
      'edscha',
      'palletBox',
      // `certXl` is NOT here: it is written together with `certXlValid`
      // (`_mergeCertXl`, DB CHECK).
      'multilock',
      'notes',
    ];
    for (const k of passthrough) {
      if (dto[k] !== undefined) patch[k] = dto[k];
    }
    // docs/38 §4.5 — unticked (or reset) mats drop their count, like on the
    // carrier route.
    if (dto.mats === false || dto.mats === null) patch.matsCount = null;
    return patch;
  }

  /**
   * Who stores the files of this request and with which status (docs/30 §3
   * row 3): staff → `approved`, a przewoznik → `pending`. `actor` is optional
   * only for positional unit-test calls (→ approved, no uploader).
   */
  private _provenanceOf(actor: AuthUser | undefined): UploadProvenance {
    return {
      status: documentStatusForUploader(actor?.role ?? 'admin'),
      uploadedById: actor?.sub ?? null,
    };
  }

  /**
   * Stores each uploaded file (`_putAndInsert`, no expiry — the certyfikat XL
   * has none since 2026-11-23). On any failure everything stored here is
   * removed; when `opts.rollbackTrailer` is set (CREATE path) the trailer row
   * is removed too. `opts.markCertXlValid` (PATCH without `certXlValid` on a
   * «Jest, nieważny» trailer): a batch with an approved certificate turns it
   * «ważny» in the transaction of its LAST row — so a failure anywhere in the
   * batch (rows rolled back) never leaves the flip behind.
   */
  private async _attachUploadsWithRollback(
    trailer: TrailerRow,
    uploads: CategorizedUpload[],
    meta: UploadProvenance,
    opts: { rollbackTrailer?: boolean; markCertXlValid?: boolean } = {},
  ): Promise<TrailerRow> {
    if (uploads.length === 0) {
      const fresh = await this.trailers.findById(trailer.id);
      return fresh ?? trailer;
    }

    const markOnLast =
      opts.markCertXlValid === true &&
      uploads.some((u) => approvesCertXl(u.category, meta.status));
    const inserted: TrailerAttachmentRow[] = [];
    try {
      for (const [i, up] of uploads.entries()) {
        inserted.push(
          await this._putAndInsert(
            trailer.id,
            up.category,
            up.file,
            { ...meta, expiresAt: null },
            markOnLast && i === uploads.length - 1,
          ),
        );
      }
    } catch (err) {
      await this._rollbackUploads(inserted);
      if (opts.rollbackTrailer) {
        try {
          await this.trailers.hardDelete(trailer.id);
        } catch (e) {
          this.logger.error({
            msg: 'rollback: failed to remove trailer row',
            trailerId: trailer.id,
            err: errorForLog(e),
          });
        }
      }
      throw err;
    }

    const fresh = await this.trailers.findById(trailer.id);
    return fresh ?? trailer;
  }

  /**
   * Put one file to MinIO → insert its `TrailerAttachment` row. A failed
   * insert removes the just-uploaded object (no orphan blob) and rethrows.
   * `markCertXlValid` — the trailer is «Jest, nieważny» and this row (or the
   * batch it closes) is an approved certyfikat XL (see {@link _insertRow}).
   */
  private async _putAndInsert(
    trailerId: string,
    category: TrailerAttachmentCategory,
    file: UploadedFile,
    meta: UploadProvenance & { expiresAt: Date | null },
    markCertXlValid: boolean,
  ): Promise<TrailerAttachmentRow> {
    const key = this._buildStorageKey(trailerId, category, file.mimetype);
    await this.storage.put(key, file.buffer, file.mimetype);
    try {
      return await this._insertRow(
        {
          trailerId,
          category,
          storageKey: key,
          fileName: file.originalname,
          mimeType: file.mimetype,
          size: file.size,
          uploadedById: meta.uploadedById,
          expiresAt: meta.expiresAt,
          status: meta.status,
        },
        markCertXlValid,
      );
    } catch (err) {
      await this._discardOrphanObject(key);
      throw err;
    }
  }

  /**
   * Inserts one attachment row. With `markCertXlValid` and an approved
   * certyfikat XL in play (owner decision 2026-11-23 (e)), the row and the
   * trailer's «nieważny» → «ważny» flip run in ONE transaction
   * (`TrailersRepository.markCertXlValid` touches only a trailer with
   * `certXl` true and `certXlValid` false). A flip that happened is noted on
   * the audit row (`metadata.certXlMarkedValid`).
   */
  private async _insertRow(
    input: CreateTrailerAttachmentInput,
    markCertXlValid: boolean,
  ): Promise<TrailerAttachmentRow> {
    if (!markCertXlValid || !approvesCertXl(input.category, input.status)) {
      return this.attachments.create(input);
    }
    return this.trailers.transaction(async () => {
      const row = await this.attachments.create(input);
      if (await this.trailers.markCertXlValid(input.trailerId)) {
        auditCertXlMarkedValid(input.trailerId);
      }
      return row;
    });
  }

  /** Best-effort cleanup of the rows (and their objects) of a failed batch. */
  private async _rollbackUploads(rows: TrailerAttachmentRow[]): Promise<void> {
    for (const row of rows) {
      try {
        await this.attachments.hardDelete(row.id);
      } catch (e) {
        this.logger.error({
          msg: 'rollback: failed to remove trailer attachment row',
          attachmentId: row.id,
          err: errorForLog(e),
        });
      }
      await this._discardOrphanObject(row.storageKey);
    }
  }

  /**
   * Best-effort removal of the object of a FAILED upload (its row was never
   * written or was rolled back) — logs but never throws (idempotent). Never
   * called for a user delete: those keep the object (decision 2026-11-04).
   */
  private async _discardOrphanObject(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (e) {
      this.logger.error({
        msg: 'failed to remove trailer attachment storage object',
        key,
        err: errorForLog(e),
      });
    }
  }

  private _buildStorageKey(
    trailerId: string,
    category: TrailerAttachmentCategory,
    mimetype: string,
  ): string {
    const ext = storageKeyExtension(mimetype);
    return `trailers/${trailerId}/${category}/${randomUUID()}.${ext}`;
  }

  private async _resolveRemovals(
    trailerId: string,
    ids: string[],
  ): Promise<TrailerAttachmentRow[]> {
    const rows: TrailerAttachmentRow[] = [];
    for (const id of ids) {
      const row = await this.attachments.findById(id);
      if (!row || row.trailerId !== trailerId) {
        throw new NotFoundException(
          `Załącznik ${id} nie należy do tej naczepy`,
        );
      }
      rows.push(row);
    }
    return rows;
  }

  private async _loadAttachmentOf(
    trailerId: string,
    attachmentId: string,
  ): Promise<TrailerAttachmentRow> {
    const trailer = await this.trailers.findById(trailerId);
    if (!trailer) throw new NotFoundException('Naczepa nie znaleziona');
    const att = await this.attachments.findById(attachmentId);
    if (!att || att.trailerId !== trailerId) {
      throw new NotFoundException('Załącznik nie znaleziony');
    }
    return att;
  }

  // ── Internals: required-attachment + cross-field rules ───

  /**
   * The «Certyfikat XL» pair as it would be STORED (shared
   * `certXlValidProblem`) — 422 with `extensions.code`
   * `TRAILER_CERT_XL_VALID_REQUIRED` / `…_NOT_ALLOWED` and `field:
   * 'certXlValid'`. Before any write; also keeps a row the DB CHECK
   * `trailer_cert_xl_valid_when_cert_xl` would refuse (23514 → 500) out.
   */
  private _assertCertXlValidPair(
    certXl: boolean | null | undefined,
    certXlValid: boolean | null | undefined,
  ): void {
    const problem = certXlValidProblem(certXl, certXlValid);
    if (problem === null) return;
    throw new UnprocessableEntityException({
      message: TRAILER_CERT_XL_VALID_MESSAGES[problem],
      extensions: { code: problem, field: 'certXlValid' },
    });
  }

  /**
   * PATCH: `certXl` / `certXlValid` merged with the stored row — `merged` is
   * the pair after the save, `patch` the columns to write (`{}` when the body
   * names neither). Rules (owner decisions 2026-11-23): `certXl` turned / kept
   * true needs a `certXlValid` — sent, or already stored (a sent `null` is no
   * answer); `certXl` turned false / `null` writes `certXlValid: null`;
   * `certXlValid` alone is accepted only while the stored `certXl` is true
   * (`null` alone on «Brak» is a no-op). 422 before any write; both columns
   * always go into ONE UPDATE (DB CHECK).
   */
  private _mergeCertXl(
    existing: TrailerRow,
    dto: UpdateTrailerDto,
  ): {
    merged: CertXlPair;
    patch: { certXl?: boolean | null; certXlValid?: boolean | null };
  } {
    if (dto.certXl === undefined && dto.certXlValid === undefined) {
      return { merged: { certXl: existing.certXl, certXlValid: existing.certXlValid }, patch: {} };
    }
    const certXl = dto.certXl !== undefined ? dto.certXl : existing.certXl;
    const sentOrStored =
      dto.certXlValid !== undefined
        ? dto.certXlValid
        : certXl === true
          ? existing.certXlValid
          : null;
    this._assertCertXlValidPair(certXl, sentOrStored);
    const merged: CertXlPair = { certXl, certXlValid: certXl === true ? sentOrStored : null };
    return { merged, patch: { ...merged } };
  }

  /**
   * Create-time rules. Data-fill mode (`fillMode`, docs/37 §4.5): `certXl`
   * without its file is the mark `certXlFile`, not a violation; the counts /
   * edscha rules stay.
   */
  private _assertTrailerRulesOnCreate(
    dto: TrailerCreateValues,
    uploads: CategorizedUpload[],
    fillMode: boolean,
  ): void {
    const present = this._categoriesPresent(uploads);
    const violations = [
      ...this._attachmentViolations(!fillMode && (dto.certXl ?? false), present),
      ...this._crossFieldViolations({
        belts: dto.belts ?? null,
        beltsCount: dto.beltsCount ?? null,
        mats: dto.mats ?? null,
        matsCount: dto.matsCount ?? null,
        beams: dto.beams ?? null,
        beamsCount: dto.beamsCount ?? null,
        slidingRoof: dto.slidingRoof ?? null,
        edscha: dto.edscha ?? null,
      }),
    ];
    if (violations.length > 0) {
      throw new UnprocessableEntityException({ violations });
    }
  }

  private _assertTrailerRulesOnUpdate(
    existing: TrailerRow,
    dto: UpdateTrailerDto,
    uploads: CategorizedUpload[],
    removedIds: Set<string>,
  ): void {
    const pick = <T>(next: T | undefined, prev: T): T =>
      next !== undefined ? next : prev;
    // docs/37 §4.7 — while the `certXlFile` mark stands the certificate is
    // not demanded (a data-fill mode trailer must stay saveable); the mark
    // goes once an approved certificate exists or `certXl` is off.
    const effectiveCertXl =
      pick(dto.certXl, existing.certXl) === true &&
      !existing.pendingFields.includes('certXlFile');
    // Only approved, live files count (docs/30 §3 row 3).
    const survivingExisting = existing.attachments.filter(
      (a) => a.status === 'approved' && !removedIds.has(a.id),
    );
    const present = new Set<TrailerAttachmentCategory>([
      ...survivingExisting.map((a) => a.category),
      ...this._categoriesPresent(uploads),
    ]);
    // docs/38 §4.5 — the mats count rule runs only when THIS request carries
    // mat keys (an admin correcting them). An opiekun cannot touch mats, so a
    // stored pair the rule would refuse must not block his save of the rest.
    const matsSent = carrierOwnedKeysIn('trailer', dto).length > 0;
    const violations = [
      ...this._attachmentViolations(effectiveCertXl, present),
      ...this._crossFieldViolations({
        belts: pick(dto.belts, existing.belts),
        beltsCount: pick(dto.beltsCount, existing.beltsCount),
        mats: matsSent ? pick(dto.mats, existing.mats) : null,
        matsCount: matsSent ? pick(dto.matsCount, existing.matsCount) : null,
        beams: pick(dto.beams, existing.beams),
        beamsCount: pick(dto.beamsCount, existing.beamsCount),
        slidingRoof: pick(dto.slidingRoof, existing.slidingRoof),
        edscha: pick(dto.edscha, existing.edscha),
      }),
    ];
    if (violations.length > 0) {
      throw new UnprocessableEntityException({ violations });
    }
  }

  private _categoriesPresent(
    uploads: CategorizedUpload[],
  ): Set<TrailerAttachmentCategory> {
    return new Set(uploads.map((u) => u.category));
  }

  private _attachmentViolations(
    certXl: boolean,
    present: Set<TrailerAttachmentCategory>,
  ): string[] {
    if (certXl && !present.has('cert_xl')) {
      return ['Wymagany skan certyfikatu XL (PDF) gdy certXl=true'];
    }
    return [];
  }

  private _crossFieldViolations(eff: {
    belts: boolean | null;
    beltsCount: number | null;
    mats: boolean | null;
    matsCount: number | null;
    beams: boolean | null;
    beamsCount: number | null;
    slidingRoof: boolean | null;
    edscha: boolean | null;
  }): string[] {
    const v: string[] = [];
    // The shared `trailerCountsRefine` rule on the MERGED row (Zod sees only
    // the PATCH body): ticked ⇒ count given and ≥ 1. 1–2 is legal — the
    // shortfall to MIN_SECURING_COUNT is a display concern (docs/37 §5.3).
    for (const item of TRAILER_SECURING_ITEMS) {
      if (eff[item] !== true) continue;
      const field = TRAILER_SECURING_COUNT_KEY[item];
      const count = eff[field];
      if (count === null || count === undefined) {
        v.push(`${field} wymagany gdy ${item}=true`);
      } else if (count < MIN_SECURING_COUNT_WHEN_CHECKED) {
        v.push(`${field} musi być ≥${MIN_SECURING_COUNT_WHEN_CHECKED}`);
      }
    }
    if (eff.slidingRoof === true && (eff.edscha === null || eff.edscha === undefined)) {
      v.push('edscha wymagany gdy slidingRoof=true');
    }
    return v;
  }

  // ── Internals: scoping / role checks ─────────────────────

  private async _assertActiveTrailerType(typeId: string): Promise<void> {
    const t = await this.trailerTypes.findById(typeId);
    if (!t) {
      throw new UnprocessableEntityException(
        'Wskazany typ naczepy nie istnieje',
      );
    }
    if (!t.active) {
      throw new UnprocessableEntityException(
        'Wskazany typ naczepy jest nieaktywny',
      );
    }
  }

  private async _assertCarrierAccessibleForWrite(
    user: AuthUser,
    carrierId: string,
  ): Promise<void> {
    // scope: writes only under a carrier the caller manages — admin any,
    // opiekun Carrier.opiekunId, przewoznik Carrier.userId; else 403 (docs/25 §0).
    if (user.role === 'admin') return;
    const carrier = await this.carriers.findById(carrierId);
    if (!carrier) throw new NotFoundException('Przewoźnik nie znaleziony');
    if (user.role === 'opiekun') {
      if (carrier.opiekunId !== user.sub) {
        throw new ForbiddenException(
          'Nie masz uprawnień do tego przewoźnika',
        );
      }
      return;
    }
    if (user.role === 'przewoznik') {
      if (carrier.userId !== user.sub) {
        throw new ForbiddenException(
          'Nie masz uprawnień do tego przewoźnika',
        );
      }
      return;
    }
    throw new ForbiddenException('Brak uprawnień');
  }

  private async _scopeFilters(
    user: AuthUser,
    filters: TrailerFilters,
  ): Promise<TrailerFilters & { carrierIds?: string[] }> {
    // scope: which trailers a list returns — admin all, opiekun via
    // Carrier.opiekunId, przewoznik Carrier.userId; else 403 (docs/25 §0).
    if (user.role === 'admin') return filters;
    if (user.role === 'opiekun') {
      // Every owned carrier — not a capped list page (docs/39 stage 0).
      const ownedIds = await this.carriers.listIdsForOpiekun(user.sub);
      if (filters.carrierId) {
        if (!ownedIds.includes(filters.carrierId)) {
          throw new ForbiddenException(
            'Nie masz uprawnień do tego przewoźnika',
          );
        }
        return filters;
      }
      return { ...filters, carrierIds: ownedIds };
    }
    if (user.role === 'przewoznik') {
      const carrierId = await this.carriers.findIdByUserId(user.sub);
      if (!carrierId) throw new ForbiddenException('Brak profilu przewoźnika');
      if (filters.carrierId && filters.carrierId !== carrierId) {
        throw new ForbiddenException('Nie masz uprawnień do tego przewoźnika');
      }
      return { ...filters, carrierId };
    }
    throw new ForbiddenException('Brak uprawnień');
  }

  // ── DTO mapping ──────────────────────────────────────────

  toDto(row: TrailerRow): TrailerDto {
    return {
      id: row.id,
      carrierId: row.carrierId,
      plateNumber: row.plateNumber,
      active: row.active,
      trailerTypeId: row.trailerTypeId,
      trailerType: row.trailerType,
      belts: row.belts,
      beltsCount: row.beltsCount,
      mats: row.mats,
      matsCount: row.matsCount,
      beams: row.beams,
      beamsCount: row.beamsCount,
      innerLength: row.innerLength,
      innerWidth: row.innerWidth,
      innerHeight: row.innerHeight,
      capacity: row.capacity,
      sideClearance: row.sideClearance,
      liftingRoof: row.liftingRoof,
      slidingRoof: row.slidingRoof,
      edscha: row.edscha,
      palletBox: row.palletBox,
      certXl: row.certXl,
      certXlValid: row.certXlValid,
      multilock: row.multilock,
      notes: row.notes,
      carrier: row.carrier,
      attachments: row.attachments.map((a) => trailerRowAttachmentToDto(a)),
      // docs/36 §2 — the full marks (staff view); the routes a przewoźnik
      // reaches pass the DTO through `hidePendingFromCarrier` (decision 11).
      pendingFields: row.pendingFields,
      // docs/37 decision 7 — from the FULL marks, so it survives the blanking.
      departureBlocked: blocksDeparture(row.pendingFields),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/** Maps a standalone attachment repo row to the public DTO (no storageKey). */
function attachmentRowToDto(row: TrailerAttachmentRow): TrailerAttachmentDto {
  return {
    id: row.id,
    trailerId: row.trailerId,
    category: row.category,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row),
  };
}

/**
 * Error fields for a structured log line. Nest's `Logger` takes ONE object
 * (`{ msg, ... }`); the pino-style `(obj, 'msg')` signature does not fit it
 * (2026-08-14 logging audit, item 21).
 */
function errorForLog(e: unknown): { name: string; message: string; stack?: string } {
  return e instanceof Error
    ? { name: e.name, message: e.message, stack: e.stack }
    : { name: 'NonError', message: String(e) };
}

/** Maps an included trailer-row attachment to the public DTO (no storageKey). */
function trailerRowAttachmentToDto(
  row: TrailerRowAttachment,
): TrailerAttachmentDto {
  return {
    id: row.id,
    trailerId: row.trailerId,
    category: row.category,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row),
  };
}

/** Status + uploader of the files stored in one request (docs/30 §3 row 3). */
export interface UploadProvenance {
  status: DocumentStatus;
  uploadedById: string | null;
}

/** The stored «Certyfikat XL» pair of a trailer (2026-11-23). */
interface CertXlPair {
  certXl: boolean | null;
  certXlValid: boolean | null;
}

/**
 * «Jest, nieważny» — the only state a NEW approved certyfikat XL changes
 * (→ «Jest, ważny», owner decision 2026-11-23 (e)). The repository's UPDATE
 * re-checks it, so this only spares a transaction when nothing can change.
 */
function isCertXlInvalid(t: CertXlPair): boolean {
  return t.certXl === true && t.certXlValid === false;
}

/**
 * True for a certyfikat XL stored as `approved` — the file that turns its
 * trailer «Jest, nieważny» into «Jest, ważny» (owner decision 2026-11-23 (e)).
 */
function approvesCertXl(category: TrailerAttachmentCategory, status: DocumentStatus): boolean {
  return category === 'cert_xl' && status === 'approved';
}
