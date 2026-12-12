import { randomUUID } from 'node:crypto';

import {
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  CARRIER_REGISTRY_KIND_MISMATCH,
  CARRIER_REGISTRY_KIND_MISMATCH_MESSAGE,
  documentStatusForUploader,
  isRegistryCategory,
  type CarrierAttachmentCategory,
  type CarrierAttachmentDto,
  type DocumentStatus,
  type UploadCarrierAttachmentDto,
} from '@magguarantee/shared';

import {
  assertUploadAllowed,
  documentLifecycleToDto,
  parseExpiresAt,
  storageKeyExtension,
  type UploadedFile,
} from '../../common/attachments';
import { AuditContext } from '../../common/audit';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { StorageService, type StorageObject } from '../storage/storage.service';
import {
  CarrierAttachmentsRepository,
  type CarrierAttachmentRow,
} from './carrier-attachments.repository';
import { CarriersRepository, type CarrierRow } from './carriers.repository';

/** One file to store for a carrier, with the expiry already parsed. */
export interface CarrierFileToStore {
  category: CarrierAttachmentCategory;
  file: UploadedFile;
  expiresAt: Date | null;
}

/** A file whose bytes are already in MinIO, waiting for its DB row. */
export interface StagedCarrierFile extends CarrierFileToStore {
  storageKey: string;
}

/** Who stored a file and with which verification status (docs/30 §3 row 3). */
export interface CarrierFileProvenance {
  status: DocumentStatus;
  uploadedById: string | null;
}

/**
 * Carrier company documents per docs/13-api-design.md#carriers and docs/30.
 *
 * Upload / list / download / delete from the "Dokumenty" tab one file at a
 * time, plus staff expiry edits (`PATCH …/attachments/:attachmentId`) and the
 * staging primitives the multipart carrier form uses (`stageFiles` →
 * `insertStaged` inside the caller's transaction → `discardStaged` on
 * failure). MinIO key for new files: `carriers/<carrierId>/<category>/<fileId>.<ext>`;
 * existing keys are opaque (kabotaż files moved from vehicles keep their
 * `vehicles/…` key) — download always uses the row's `storageKey`.
 *
 * Every new file gets its expiry checked against `DOCUMENT_EXPIRY_RULE`
 * (`parseExpiresAt`) and its status from the uploader's role (`pending` for a
 * przewoznik, `approved` for staff). A registry file (CEIDG / KRS / foreign)
 * must match `Carrier.registryKind` (422 `CARRIER_REGISTRY_KIND_MISMATCH`).
 *
 * MinIO objects are never removed by a user action (decision 2026-11-04): a
 * delete soft-deletes the row and the object stays under its `storageKey`, so
 * the file can be restored by clearing `deletedAt`. Only a failed upload
 * discards its own object (`_discardOrphanObject`) — there is no row then —
 * and «Usuń trwale» of the whole carrier (docs/39 §4.1) removes the objects
 * whose rows it deleted (`removeStoredObjects`, after the commit).
 *
 * Ownership is the route guards (`OpiekunOwnershipGuard` /
 * `CarrierOwnershipGuard`); `_loadCarrier` is the existence/404 backstop.
 */
@Injectable()
export class CarrierAttachmentsService {
  private readonly logger = new Logger(CarrierAttachmentsService.name);

  constructor(
    private readonly carriers: CarriersRepository,
    private readonly attachments: CarrierAttachmentsRepository,
    private readonly storage: StorageService,
  ) {}

  /**
   * Uploads one document from the "Dokumenty" tab: validate the file (MIME /
   * size), the registry kind and the expiry → store it with the uploader's
   * status. A carrier's upload waits for verification (`pending`).
   */
  async upload(
    user: AuthUser,
    carrierId: string,
    input: UploadCarrierAttachmentDto,
    file: UploadedFile | undefined,
  ): Promise<CarrierAttachmentDto> {
    const carrier = await this._loadCarrier(carrierId);
    if (!file) {
      throw new NotFoundException('Brak pliku w żądaniu');
    }
    assertUploadAllowed(file);
    this._assertRegistryKindMatches(carrier, input.category);
    const expiresAt = parseExpiresAt('carrier', input.category, input.expiresAt);
    return this.attachFile(carrierId, input.category, file, {
      expiresAt,
      status: documentStatusForUploader(user.role),
      uploadedById: user.sub,
    });
  }

  /**
   * Stores ONE file for a carrier: put the bytes to MinIO → insert the row.
   * When the insert fails the just-uploaded object is removed (no orphan
   * blob). The caller has validated the file, the category and the expiry.
   */
  async attachFile(
    carrierId: string,
    category: CarrierAttachmentCategory,
    file: UploadedFile,
    meta: CarrierFileProvenance & { expiresAt: Date | null },
  ): Promise<CarrierAttachmentDto> {
    const storageKey = buildStorageKey(carrierId, category, file);
    await this.storage.put(storageKey, file.buffer, file.mimetype);
    try {
      const row = await this._insertRow(
        carrierId,
        { category, file, expiresAt: meta.expiresAt, storageKey },
        meta,
      );
      return attachmentRowToDto(row);
    } catch (err) {
      // The blob landed but the row insert failed — drop the orphan object.
      await this._discardOrphanObject(storageKey);
      throw err;
    }
  }

  /** Lists the non-deleted attachments of a carrier (any status) as DTOs. */
  async list(carrierId: string): Promise<CarrierAttachmentDto[]> {
    await this._loadCarrier(carrierId);
    const rows = await this.attachments.listByCarrier(carrierId);
    const now = new Date();
    return rows.map((r) => attachmentRowToDto(r, now));
  }

  /**
   * Returns the byte stream + metadata so the controller can proxy it to the
   * HTTP response. MinIO is not publicly reachable — downloads go through the
   * API. Always by the row's `storageKey` (opaque, see the class doc).
   */
  async download(
    carrierId: string,
    attachmentId: string,
  ): Promise<{
    object: StorageObject;
    fileName: string;
    mimeType: string;
    category: CarrierAttachmentCategory;
  }> {
    const att = await this._loadAttachmentOf(carrierId, attachmentId);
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
   * Soft-deletes an attachment row from the Documents tab. The MinIO object
   * stays under the row's `storageKey` (decision 2026-11-04 — same rule as the
   * vehicles / drivers / trailers deletes), so ops can restore the file by
   * clearing `deletedAt`.
   */
  async delete(carrierId: string, attachmentId: string): Promise<void> {
    const att = await this._loadAttachmentOf(carrierId, attachmentId);
    await this.attachments.softDelete(att.id);
  }

  /**
   * Staff change the expiry of an existing file (docs/30 §3 rows 2, 13;
   * docs/14 B.5a). The category rule decides: `null` only for an optional
   * category (`other`), never a date on CEIDG / KRS. Audited with before/after.
   */
  async updateExpiry(
    carrierId: string,
    attachmentId: string,
    expiresAt: string | null,
  ): Promise<CarrierAttachmentDto> {
    const att = await this._loadAttachmentOf(carrierId, attachmentId);
    const parsed = parseExpiresAt('carrier', att.category, expiresAt);
    AuditContext.setBefore(attachmentRowToDto(att));
    const row = await this.attachments.updateExpiry(att.id, parsed);
    return attachmentRowToDto(row);
  }

  // ── Staging (multipart carrier form, docs/30 §5) ─────────

  /**
   * Puts every file's bytes to MinIO, OUTSIDE any DB transaction. On a failure
   * midway the objects already stored are removed before rethrowing.
   */
  async stageFiles(
    carrierId: string,
    files: readonly CarrierFileToStore[],
  ): Promise<StagedCarrierFile[]> {
    const staged: StagedCarrierFile[] = [];
    try {
      for (const f of files) {
        const storageKey = buildStorageKey(carrierId, f.category, f.file);
        await this.storage.put(storageKey, f.file.buffer, f.file.mimetype);
        staged.push({ ...f, storageKey });
      }
    } catch (err) {
      await this.discardStaged(staged);
      throw err;
    }
    return staged;
  }

  /** Inserts the rows of staged files — joins the caller's ambient transaction. */
  async insertStaged(
    carrierId: string,
    staged: readonly StagedCarrierFile[],
    meta: CarrierFileProvenance,
  ): Promise<void> {
    for (const s of staged) await this._insertRow(carrierId, s, meta);
  }

  /**
   * Best-effort removal of staged objects whose rows were never committed
   * (compensation for a failed carrier form) — never throws.
   */
  async discardStaged(staged: readonly StagedCarrierFile[]): Promise<void> {
    for (const s of staged) await this._discardOrphanObject(s.storageKey);
  }

  /**
   * «Usuń trwale» (docs/39 §4.1) — removes the MinIO objects of a carrier
   * deleted for good, called only AFTER the commit
   * (`AuditContext.afterCommit`): the attachment rows of the carrier and its
   * fleet are gone with it, nothing can restore them any more. Best effort,
   * never throws — the request already succeeded: each failure is logged
   * (`StorageService` logs the SDK detail) and the next key is tried; a left
   * object is an orphan, not lost data. Answers how many objects went.
   */
  async removeStoredObjects(
    keys: readonly string[],
    context: { carrierId: string },
  ): Promise<number> {
    let removed = 0;
    for (const key of keys) {
      try {
        await this.storage.delete(key);
        removed += 1;
      } catch (e) {
        this.logger.warn({
          msg: 'carrier hard-delete: storage object not removed (orphan left in the bucket)',
          carrierId: context.carrierId,
          key,
          err: errorForLog(e),
        });
      }
    }
    return removed;
  }

  /**
   * Soft-deletes the live files of the given categories (a registry-kind
   * switch removes every other kind's files, docs/30 §3 row 5, docs/40) —
   * joins the caller's ambient transaction.
   */
  async softDeleteCategories(
    carrierId: string,
    categories: readonly CarrierAttachmentCategory[],
  ): Promise<number> {
    return this.attachments.softDeleteCategories(carrierId, categories);
  }

  // ── internals ────────────────────────────────────────────

  private _insertRow(
    carrierId: string,
    s: StagedCarrierFile,
    meta: CarrierFileProvenance,
  ): Promise<CarrierAttachmentRow> {
    return this.attachments.create({
      carrierId,
      category: s.category,
      storageKey: s.storageKey,
      fileName: s.file.originalname,
      mimeType: s.file.mimetype,
      size: s.file.size,
      uploadedById: meta.uploadedById,
      expiresAt: s.expiresAt,
      status: meta.status,
    });
  }

  /**
   * Registry files (CEIDG / KRS / foreign) belong to the carrier's chosen kind
   * only (docs/30 §3 row 5, docs/40). A carrier without a kind yet cannot
   * receive any — staff set it in the carrier form first.
   */
  private _assertRegistryKindMatches(
    carrier: CarrierRow,
    category: CarrierAttachmentCategory,
  ): void {
    if (!isRegistryCategory(category)) return;
    if (carrier.registryKind === category) return;
    throw new UnprocessableEntityException({
      message: CARRIER_REGISTRY_KIND_MISMATCH_MESSAGE,
      extensions: {
        code: CARRIER_REGISTRY_KIND_MISMATCH,
        category,
        registryKind: carrier.registryKind,
      },
    });
  }

  private async _loadCarrier(carrierId: string): Promise<CarrierRow> {
    const carrier = await this.carriers.findById(carrierId);
    if (!carrier) throw new NotFoundException('Przewoźnik nie znaleziony');
    return carrier;
  }

  private async _loadAttachmentOf(
    carrierId: string,
    attachmentId: string,
  ): Promise<CarrierAttachmentRow> {
    await this._loadCarrier(carrierId);
    const att = await this.attachments.findById(attachmentId);
    if (!att || att.carrierId !== carrierId) {
      throw new NotFoundException('Załącznik nie znaleziony');
    }
    return att;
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
        msg: 'failed to remove carrier attachment storage object',
        key,
        err: errorForLog(e),
      });
    }
  }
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

/** MinIO key of a NEW carrier file. Existing keys are never rebuilt. */
function buildStorageKey(
  carrierId: string,
  category: CarrierAttachmentCategory,
  file: UploadedFile,
): string {
  return `carriers/${carrierId}/${category}/${randomUUID()}.${storageKeyExtension(
    file.mimetype,
  )}`;
}

/** Maps a repo row to the public DTO (no storageKey). */
export function attachmentRowToDto(
  row: CarrierAttachmentRow,
  now: Date = new Date(),
): CarrierAttachmentDto {
  return {
    id: row.id,
    carrierId: row.carrierId,
    category: row.category,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row, now),
  };
}
