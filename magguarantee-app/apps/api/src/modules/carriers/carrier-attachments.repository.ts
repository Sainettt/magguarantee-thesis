import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';

import type {
  CarrierAttachmentCategory,
  DocumentStatus,
  DocumentUploader,
} from '@magguarantee/shared';

import { UPLOADED_BY_SELECT } from '../../common/attachments';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';

/**
 * Row shape returned by the carrier-attachment repository. `storageKey` is
 * included here because the service needs it (download proxy, delete,
 * cleanup) — it is stripped only at the DTO boundary. It is OPAQUE: kabotaż
 * files moved from vehicles by migration 20261029120000 keep their
 * `vehicles/<vehicleId>/cabotage_de_insurance/…` key, so no code may rebuild
 * the path from the carrier id.
 */
export interface CarrierAttachmentRow {
  id: string;
  carrierId: string;
  category: CarrierAttachmentCategory;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedById: string | null;
  uploadedBy: DocumentUploader | null;
  // Document lifecycle (docs/30 §3 rows 1–3).
  expiresAt: Date | null;
  status: DocumentStatus;
  reviewedAt: Date | null;
  rejectReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/** Input for inserting one attachment row after the bytes are in MinIO. */
export interface CreateCarrierAttachmentInput {
  carrierId: string;
  category: CarrierAttachmentCategory;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedById: string | null;
  expiresAt: Date | null;
  status: DocumentStatus;
}

/**
 * DB access for `carrier_attachments`. The global soft-delete Prisma
 * extension auto-filters `deletedAt` on reads and turns `delete` into a
 * soft-delete update — so `listByCarrier` already returns live rows only and
 * `softDelete` leaves the MinIO object intact — user deletes never remove
 * objects (decision 2026-11-04); only the service's upload rollback does.
 * Mirrors `VehicleAttachmentsRepository`.
 */
@Injectable()
export class CarrierAttachmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** All non-deleted attachments for a carrier (any status), oldest first. */
  async listByCarrier(carrierId: string): Promise<CarrierAttachmentRow[]> {
    const rows = await this.prisma.tx.carrierAttachment.findMany({
      where: { carrierId },
      include: { uploadedBy: UPLOADED_BY_SELECT },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.flatten(r));
  }

  /** Single attachment by id (live rows only via the soft-delete extension). */
  async findById(id: string): Promise<CarrierAttachmentRow | null> {
    const row = await this.prisma.tx.carrierAttachment.findFirst({
      where: { id },
      include: { uploadedBy: UPLOADED_BY_SELECT },
    });
    return row ? this.flatten(row) : null;
  }

  /** Inserts one attachment row. */
  async create(
    input: CreateCarrierAttachmentInput,
  ): Promise<CarrierAttachmentRow> {
    const row = await this.prisma.tx.carrierAttachment.create({
      data: {
        carrierId: input.carrierId,
        category: input.category,
        storageKey: input.storageKey,
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: input.size,
        uploadedById: input.uploadedById,
        expiresAt: input.expiresAt,
        status: input.status,
      },
      include: { uploadedBy: UPLOADED_BY_SELECT },
    });
    return this.flatten(row);
  }

  /**
   * Sets the expiry of an existing live file (staff edit, docs/30 §3 row 2).
   * The expiry-cron dedup columns are NOT touched: the cron compares
   * `expiryNoticeFor` with the new `expiresAt` and restarts on a change
   * (row 9).
   */
  async updateExpiry(
    id: string,
    expiresAt: Date | null,
  ): Promise<CarrierAttachmentRow> {
    const row = await this.prisma.tx.carrierAttachment.update({
      where: { id },
      data: { expiresAt },
      include: { uploadedBy: UPLOADED_BY_SELECT },
    });
    return this.flatten(row);
  }

  /**
   * Soft-deletes an attachment row. The soft-delete extension rewrites
   * `delete` into `update { deletedAt: now() }`. The MinIO object stays under
   * `storageKey` (decision 2026-11-04), so clearing `deletedAt` restores the
   * file.
   */
  async softDelete(id: string): Promise<void> {
    await this.prisma.tx.carrierAttachment.delete({ where: { id } });
  }

  /**
   * Soft-deletes every live file of the given categories of a carrier,
   * whatever its status — a registry-kind switch (docs/30 §3 row 5, docs/40:
   * the files of EVERY other kind) runs it in the same transaction as the
   * carrier update. MinIO objects stay (a soft delete is recoverable). Returns
   * the number of rows; an empty list touches nothing.
   */
  async softDeleteCategories(
    carrierId: string,
    categories: readonly CarrierAttachmentCategory[],
  ): Promise<number> {
    if (categories.length === 0) return 0;
    const res = await this.prisma.tx.carrierAttachment.updateMany({
      where: { carrierId, category: { in: [...categories] }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return res.count;
  }

  /**
   * Hard-deletes a freshly-inserted attachment row. Used only by the upload
   * rollback path, where the row was inserted moments ago in the same request
   * and never observed by any client — a soft-delete would leave a permanent
   * orphan row, so we issue a genuine hard-delete.
   *
   * `CarrierAttachment` is now a soft-delete model (its plain `.delete()` /
   * `.deleteMany()` are rewritten to `deletedAt = now()`), so we opt out via
   * the `INCLUDE_SOFT_DELETED` escape hatch — that runs a real `deleteMany`
   * on the underlying client.
   */
  async hardDelete(id: string): Promise<void> {
    await this.prisma.tx.carrierAttachment.deleteMany({
      where: { id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.CarrierAttachmentDeleteManyArgs);
  }

  // ── helpers ──────────────────────────────────────────────

  private flatten(row: CarrierAttachmentPrismaShape): CarrierAttachmentRow {
    return {
      id: row.id,
      carrierId: row.carrierId,
      category: row.category,
      storageKey: row.storageKey,
      fileName: row.fileName,
      mimeType: row.mimeType,
      size: row.size,
      uploadedById: row.uploadedById,
      uploadedBy: row.uploadedBy ?? null,
      expiresAt: row.expiresAt,
      status: row.status,
      reviewedAt: row.reviewedAt,
      rejectReason: row.rejectReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }
}

interface CarrierAttachmentPrismaShape {
  id: string;
  carrierId: string;
  category: CarrierAttachmentCategory;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedById: string | null;
  uploadedBy?: DocumentUploader | null;
  expiresAt: Date | null;
  status: DocumentStatus;
  reviewedAt: Date | null;
  rejectReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}
