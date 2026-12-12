import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';

import type {
  DocumentStatus,
  DocumentUploader,
  DriverAttachmentCategory,
} from '@magguarantee/shared';

import { UPLOADED_BY_SELECT } from '../../common/attachments';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';

/**
 * Row shape returned by the driver-attachment repository. `storageKey` is
 * included here because the service needs it (download proxy, rollback,
 * cleanup) — it is stripped only at the DTO boundary.
 */
export interface DriverAttachmentRow {
  id: string;
  driverId: string;
  category: DriverAttachmentCategory;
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
export interface CreateDriverAttachmentInput {
  driverId: string;
  category: DriverAttachmentCategory;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedById: string | null;
  expiresAt: Date | null;
  status: DocumentStatus;
}

/**
 * DB access for `driver_attachments`. The global soft-delete Prisma
 * extension auto-filters `deletedAt` on reads and turns `delete` into a
 * soft-delete update — so `listByDriver` already returns live rows only and
 * `softDelete` leaves the MinIO object intact — user deletes never remove
 * objects (decision 2026-11-04); only the service's upload rollback does.
 */
@Injectable()
export class DriverAttachmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** All non-deleted attachments for a driver (any status), oldest first. */
  async listByDriver(driverId: string): Promise<DriverAttachmentRow[]> {
    const rows = await this.prisma.tx.driverAttachment.findMany({
      where: { driverId },
      include: { uploadedBy: UPLOADED_BY_SELECT },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.flatten(r));
  }

  /** Single attachment by id (live rows only via the soft-delete extension). */
  async findById(id: string): Promise<DriverAttachmentRow | null> {
    const row = await this.prisma.tx.driverAttachment.findFirst({
      where: { id },
      include: { uploadedBy: UPLOADED_BY_SELECT },
    });
    return row ? this.flatten(row) : null;
  }

  /** Inserts one attachment row. */
  async create(
    input: CreateDriverAttachmentInput,
  ): Promise<DriverAttachmentRow> {
    const row = await this.prisma.tx.driverAttachment.create({
      data: {
        driverId: input.driverId,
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
   * The expiry-cron dedup columns stay — the cron restarts on a changed date
   * (row 9).
   */
  async updateExpiry(
    id: string,
    expiresAt: Date | null,
  ): Promise<DriverAttachmentRow> {
    const row = await this.prisma.tx.driverAttachment.update({
      where: { id },
      data: { expiresAt },
      include: { uploadedBy: UPLOADED_BY_SELECT },
    });
    return this.flatten(row);
  }

  /**
   * Soft-deletes an attachment row. The soft-delete extension rewrites
   * `delete` into `update { deletedAt: now() }`. The MinIO object stays under
   * `storageKey` (decision 2026-11-04 — explicit DELETE and PATCH removals
   * alike), so clearing `deletedAt` restores the file.
   */
  async softDelete(id: string): Promise<void> {
    await this.prisma.tx.driverAttachment.delete({ where: { id } });
  }

  /**
   * Hard-deletes a freshly-inserted attachment row. Used only by the create
   * rollback path, where the row was inserted moments ago in the same request
   * and never observed by any client — a soft-delete would leave a permanent
   * orphan row, so we issue a genuine hard-delete.
   *
   * `DriverAttachment` is now a soft-delete model (its plain `.delete()` /
   * `.deleteMany()` are rewritten to `deletedAt = now()`), so we opt out via
   * the `INCLUDE_SOFT_DELETED` escape hatch — that runs a real `deleteMany`
   * on the underlying client.
   */
  async hardDelete(id: string): Promise<void> {
    await this.prisma.tx.driverAttachment.deleteMany({
      where: { id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.DriverAttachmentDeleteManyArgs);
  }

  // ── helpers ──────────────────────────────────────────────

  private flatten(row: DriverAttachmentPrismaShape): DriverAttachmentRow {
    return {
      id: row.id,
      driverId: row.driverId,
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

interface DriverAttachmentPrismaShape {
  id: string;
  driverId: string;
  category: DriverAttachmentCategory;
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
