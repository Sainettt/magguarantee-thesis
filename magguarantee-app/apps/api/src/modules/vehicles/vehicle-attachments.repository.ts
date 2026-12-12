import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';

import type {
  DocumentStatus,
  DocumentUploader,
  VehicleAttachmentCategory,
} from '@magguarantee/shared';

import { UPLOADED_BY_SELECT } from '../../common/attachments';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';

/**
 * Row shape returned by the vehicle-attachment repository. `storageKey` is
 * included here because the service needs it (download proxy, rollback,
 * cleanup) — it is stripped only at the DTO boundary.
 */
export interface VehicleAttachmentRow {
  id: string;
  vehicleId: string;
  category: VehicleAttachmentCategory;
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

/**
 * Input for inserting one attachment row after the bytes are in MinIO. No
 * `expiresAt`: vehicle documents have no expiry since 2026-11-12
 * (`DOCUMENT_EXPIRY_RULE.vehicle` = `none`) — a new row keeps the column NULL.
 */
export interface CreateVehicleAttachmentInput {
  vehicleId: string;
  category: VehicleAttachmentCategory;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedById: string | null;
  status: DocumentStatus;
}

/**
 * DB access for `vehicle_attachments`. The global soft-delete Prisma
 * extension auto-filters `deletedAt` on reads and turns `delete` into a
 * soft-delete update — so `listByVehicle` already returns live rows only and
 * `softDelete` leaves the MinIO object intact — user deletes never remove
 * objects (decision 2026-11-04); only the service's upload rollback does.
 */
@Injectable()
export class VehicleAttachmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** All non-deleted attachments for a vehicle (any status), oldest first. */
  async listByVehicle(vehicleId: string): Promise<VehicleAttachmentRow[]> {
    const rows = await this.prisma.tx.vehicleAttachment.findMany({
      where: { vehicleId },
      include: { uploadedBy: UPLOADED_BY_SELECT },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.flatten(r));
  }

  /** Single attachment by id (live rows only via the soft-delete extension). */
  async findById(id: string): Promise<VehicleAttachmentRow | null> {
    const row = await this.prisma.tx.vehicleAttachment.findFirst({
      where: { id },
      include: { uploadedBy: UPLOADED_BY_SELECT },
    });
    return row ? this.flatten(row) : null;
  }

  /** Inserts one attachment row. */
  async create(
    input: CreateVehicleAttachmentInput,
  ): Promise<VehicleAttachmentRow> {
    const row = await this.prisma.tx.vehicleAttachment.create({
      data: {
        vehicleId: input.vehicleId,
        category: input.category,
        storageKey: input.storageKey,
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: input.size,
        uploadedById: input.uploadedById,
        expiresAt: null,
        status: input.status,
      },
      include: { uploadedBy: UPLOADED_BY_SELECT },
    });
    return this.flatten(row);
  }

  /**
   * Sets the expiry of an existing live file (admin edit, docs/30 §3 row 2).
   * Since 2026-11-12 the service lets only `null` through (the vehicle rule is
   * `none`) — it clears a date left over on an old row. The expiry-cron dedup
   * columns stay (the cron never looks at vehicle files any more).
   */
  async updateExpiry(
    id: string,
    expiresAt: Date | null,
  ): Promise<VehicleAttachmentRow> {
    const row = await this.prisma.tx.vehicleAttachment.update({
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
    await this.prisma.tx.vehicleAttachment.delete({ where: { id } });
  }

  /**
   * Hard-deletes a freshly-inserted attachment row. Used only by the create
   * rollback path, where the row was inserted moments ago in the same request
   * and never observed by any client — a soft-delete would leave a permanent
   * orphan row, so we issue a genuine hard-delete.
   *
   * `VehicleAttachment` is now a soft-delete model (its plain `.delete()` /
   * `.deleteMany()` are rewritten to `deletedAt = now()`), so we opt out via
   * the `INCLUDE_SOFT_DELETED` escape hatch — that runs a real `deleteMany`
   * on the underlying client.
   */
  async hardDelete(id: string): Promise<void> {
    await this.prisma.tx.vehicleAttachment.deleteMany({
      where: { id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.VehicleAttachmentDeleteManyArgs);
  }

  // ── helpers ──────────────────────────────────────────────

  private flatten(row: VehicleAttachmentPrismaShape): VehicleAttachmentRow {
    return {
      id: row.id,
      vehicleId: row.vehicleId,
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

interface VehicleAttachmentPrismaShape {
  id: string;
  vehicleId: string;
  category: VehicleAttachmentCategory;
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
