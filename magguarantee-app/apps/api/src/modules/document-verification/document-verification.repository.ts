import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';
import type {
  CarrierAttachmentCategory,
  DocumentKind,
  DocumentStatus,
  DocumentUploader,
  DriverAttachmentCategory,
  Role,
  TrailerAttachmentCategory,
  VehicleAttachmentCategory,
} from '@magguarantee/shared';

import { UPLOADED_BY_SELECT } from '../../common/attachments';
import { PrismaService } from '../prisma/prisma.service';

// ─── Row shapes ──────────────────────────────────────────

/** The carrier a file belongs to, as the queue labels it. */
export interface VerificationCarrierRef {
  id: string;
  company: string | null;
  /** The carrier user's display name and login (the shadow `User` row). */
  userName: string | null;
  login: string;
}

/** Columns every attachment table shares (lifecycle included). */
interface VerificationRowBase {
  id: string;
  /** Opaque MinIO key — downloads always go by it, never rebuild it. */
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  expiresAt: Date | null;
  status: DocumentStatus;
  reviewedAt: Date | null;
  rejectReason: string | null;
  createdAt: Date;
  uploadedBy: DocumentUploader | null;
  carrier: VerificationCarrierRef;
}

/** One file of any attachment table, discriminated on `kind`. */
export type DocumentVerificationRow =
  | (VerificationRowBase & {
      kind: 'carrier';
      category: CarrierAttachmentCategory;
      entity: { kind: 'company' };
    })
  | (VerificationRowBase & {
      kind: 'vehicle';
      category: VehicleAttachmentCategory;
      // `sideNumber` — `Vehicle.sideNumber` (docs/32), `null` when unset.
      entity: { kind: 'vehicle'; id: string; registration: string; sideNumber: string | null };
    })
  | (VerificationRowBase & {
      kind: 'trailer';
      category: TrailerAttachmentCategory;
      entity: { kind: 'trailer'; id: string; registration: string };
    })
  | (VerificationRowBase & {
      kind: 'driver';
      category: DriverAttachmentCategory;
      entity: { kind: 'driver'; id: string; fullName: string };
    });

/** Queue filters (`GET /document-verification`). */
export interface PendingFilters {
  carrierId?: string;
  kind?: DocumentKind;
}

/** The decision written by approve / reject. */
export interface DocumentDecision {
  status: 'approved' | 'rejected';
  reviewedById: string;
  reviewedAt: Date;
  rejectReason: string | null;
}

/** The carrier login a rejection mail goes to, with what decides its CTA. */
export interface CarrierRecipientRow {
  userId: string;
  email: string;
  role: Role;
  lider: boolean;
  extraPermissions: string[];
  deniedPermissions: string[];
}

// ─── Selects ─────────────────────────────────────────────

const CARRIER_LABEL_SELECT = {
  select: {
    id: true,
    company: true,
    user: { select: { name: true, login: true } },
  },
} as const;

const FILE_SELECT = {
  id: true,
  category: true,
  storageKey: true,
  fileName: true,
  mimeType: true,
  size: true,
  expiresAt: true,
  status: true,
  reviewedAt: true,
  rejectReason: true,
  createdAt: true,
  uploadedBy: UPLOADED_BY_SELECT,
} as const;

/** Queue order: oldest upload first, then id (docs/14 §19.4 C.5). */
const QUEUE_ORDER = [{ createdAt: 'asc' }, { id: 'asc' }] as const satisfies readonly {
  createdAt?: 'asc';
  id?: 'asc';
}[];

/** A live carrier (soft-deleted ones are gone from every surface). */
const LIVE_CARRIER = { deletedAt: null } as const;

/**
 * DB access for the verification queue — the four attachment tables
 * (`carrier_attachments`, `vehicle_attachments`, `trailer_attachments`,
 * `driver_attachments`), one typed branch per table.
 *
 * "Visible" = the file is live (`deletedAt IS NULL`), its owning entity is
 * live and so is the carrier. Activity plays no part: a file of an inactive
 * vehicle / driver / trailer or of a carrier with a blocked login is still
 * verified (docs/30 stage 4). Nested relation filters bypass the soft-delete
 * extension, so every `deletedAt: null` below is explicit.
 *
 * Every call goes through `prisma.tx`: inside the audited approve / reject
 * request the reads, the conditional update and the audit row share one
 * transaction.
 */
@Injectable()
export class DocumentVerificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every visible `pending` file matching the filters, oldest first per table
   * (the service merges and re-sorts). Called from the read-only GET routes —
   * no ambient transaction, so the per-table queries run in parallel.
   */
  async listPending(filters: PendingFilters): Promise<DocumentVerificationRow[]> {
    const kinds: DocumentKind[] = filters.kind
      ? [filters.kind]
      : ['carrier', 'vehicle', 'trailer', 'driver'];
    const lists = await Promise.all(
      kinds.map((kind) => this._findMany(kind, { status: 'pending' }, filters.carrierId)),
    );
    return lists.flat();
  }

  /** Number of visible `pending` files of every carrier — the nav pill. */
  async countPending(): Promise<number> {
    const counts = await Promise.all([
      this.prisma.tx.carrierAttachment.count({ where: this._carrierWhere({ status: 'pending' }) }),
      this.prisma.tx.vehicleAttachment.count({ where: this._vehicleWhere({ status: 'pending' }) }),
      this.prisma.tx.trailerAttachment.count({ where: this._trailerWhere({ status: 'pending' }) }),
      this.prisma.tx.driverAttachment.count({ where: this._driverWhere({ status: 'pending' }) }),
    ]);
    return counts.reduce((sum, n) => sum + n, 0);
  }

  /** One visible file of any status, or `null` (unknown / deleted / orphaned). */
  async findVisible(kind: DocumentKind, id: string): Promise<DocumentVerificationRow | null> {
    const rows = await this._findMany(kind, { id });
    return rows[0] ?? null;
  }

  /**
   * Writes the decision only while the file is still `pending` and live — a
   * conditional UPDATE, so of two verifiers deciding the same file the second
   * one updates nothing (Postgres re-checks the WHERE after the first commits).
   * Returns the number of rows changed: 0 ⇒ the caller answers 409.
   */
  async decide(kind: DocumentKind, id: string, decision: DocumentDecision): Promise<number> {
    const where = { id, status: 'pending' as const, deletedAt: null };
    const data = {
      status: decision.status,
      reviewedById: decision.reviewedById,
      reviewedAt: decision.reviewedAt,
      rejectReason: decision.rejectReason,
    };
    switch (kind) {
      case 'carrier':
        return (await this.prisma.tx.carrierAttachment.updateMany({ where, data })).count;
      case 'vehicle':
        return (await this.prisma.tx.vehicleAttachment.updateMany({ where, data })).count;
      case 'trailer':
        return (await this.prisma.tx.trailerAttachment.updateMany({ where, data })).count;
      case 'driver':
        return (await this.prisma.tx.driverAttachment.updateMany({ where, data })).count;
    }
  }

  /**
   * «Jest, nieważny» → «Jest, ważny» of the trailer whose certyfikat XL was
   * just approved (owner decision 2026-11-23 (e)): one conditional UPDATE —
   * only a live trailer with `certXl` true and `certXlValid` false; `certXl` is
   * never touched. Inside the approve route's ambient transaction (`prisma.tx`),
   * so the flip commits with the decision. Answers whether a row changed.
   */
  async markTrailerCertXlValid(trailerId: string): Promise<boolean> {
    const { count } = await this.prisma.tx.trailer.updateMany({
      where: { id: trailerId, deletedAt: null, certXl: true, certXlValid: false },
      data: { certXlValid: true },
    });
    return count > 0;
  }

  /** The carrier's login row (the rejection mail recipient), or `null`. */
  async carrierRecipient(carrierId: string): Promise<CarrierRecipientRow | null> {
    const row = await this.prisma.tx.carrier.findFirst({
      where: { id: carrierId },
      select: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            lider: true,
            extraPermissions: true,
            deniedPermissions: true,
          },
        },
      },
    });
    if (!row) return null;
    const u = row.user;
    return {
      userId: u.id,
      email: u.email,
      role: u.role,
      lider: u.lider,
      extraPermissions: u.extraPermissions,
      deniedPermissions: u.deniedPermissions,
    };
  }

  // ── per-table reads ──────────────────────────────────────

  private async _findMany(
    kind: DocumentKind,
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Promise<DocumentVerificationRow[]> {
    switch (kind) {
      case 'carrier':
        return this._carrierFiles(file, carrierId);
      case 'vehicle':
        return this._vehicleFiles(file, carrierId);
      case 'trailer':
        return this._trailerFiles(file, carrierId);
      case 'driver':
        return this._driverFiles(file, carrierId);
    }
  }

  private async _carrierFiles(
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Promise<DocumentVerificationRow[]> {
    const rows = await this.prisma.tx.carrierAttachment.findMany({
      where: this._carrierWhere(file, carrierId),
      select: { ...FILE_SELECT, carrier: CARRIER_LABEL_SELECT },
      orderBy: [...QUEUE_ORDER],
    });
    return rows.map((r) => ({
      ...this._base(r, r.carrier),
      kind: 'carrier' as const,
      category: r.category,
      entity: { kind: 'company' as const },
    }));
  }

  private async _vehicleFiles(
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Promise<DocumentVerificationRow[]> {
    const rows = await this.prisma.tx.vehicleAttachment.findMany({
      where: this._vehicleWhere(file, carrierId),
      select: {
        ...FILE_SELECT,
        vehicle: {
          select: { id: true, plateNumber: true, sideNumber: true, carrier: CARRIER_LABEL_SELECT },
        },
      },
      orderBy: [...QUEUE_ORDER],
    });
    return rows.map((r) => ({
      ...this._base(r, r.vehicle.carrier),
      kind: 'vehicle' as const,
      category: r.category,
      entity: {
        kind: 'vehicle' as const,
        id: r.vehicle.id,
        registration: r.vehicle.plateNumber,
        sideNumber: r.vehicle.sideNumber,
      },
    }));
  }

  private async _trailerFiles(
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Promise<DocumentVerificationRow[]> {
    const rows = await this.prisma.tx.trailerAttachment.findMany({
      where: this._trailerWhere(file, carrierId),
      select: {
        ...FILE_SELECT,
        trailer: { select: { id: true, plateNumber: true, carrier: CARRIER_LABEL_SELECT } },
      },
      orderBy: [...QUEUE_ORDER],
    });
    return rows.map((r) => ({
      ...this._base(r, r.trailer.carrier),
      kind: 'trailer' as const,
      category: r.category,
      entity: { kind: 'trailer' as const, id: r.trailer.id, registration: r.trailer.plateNumber },
    }));
  }

  private async _driverFiles(
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Promise<DocumentVerificationRow[]> {
    const rows = await this.prisma.tx.driverAttachment.findMany({
      where: this._driverWhere(file, carrierId),
      select: {
        ...FILE_SELECT,
        driver: {
          select: { id: true, firstName: true, lastName: true, carrier: CARRIER_LABEL_SELECT },
        },
      },
      orderBy: [...QUEUE_ORDER],
    });
    return rows.map((r) => ({
      ...this._base(r, r.driver.carrier),
      kind: 'driver' as const,
      category: r.category,
      entity: {
        kind: 'driver' as const,
        id: r.driver.id,
        fullName: `${r.driver.firstName} ${r.driver.lastName}`.trim(),
      },
    }));
  }

  // ── where builders (visible = file, entity and carrier live) ──

  private _carrierWhere(
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Prisma.CarrierAttachmentWhereInput {
    return {
      ...file,
      deletedAt: null,
      ...(carrierId ? { carrierId } : {}),
      carrier: LIVE_CARRIER,
    };
  }

  private _vehicleWhere(
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Prisma.VehicleAttachmentWhereInput {
    return {
      ...file,
      deletedAt: null,
      vehicle: { deletedAt: null, ...(carrierId ? { carrierId } : {}), carrier: LIVE_CARRIER },
    };
  }

  private _trailerWhere(
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Prisma.TrailerAttachmentWhereInput {
    return {
      ...file,
      deletedAt: null,
      trailer: { deletedAt: null, ...(carrierId ? { carrierId } : {}), carrier: LIVE_CARRIER },
    };
  }

  private _driverWhere(
    file: { status?: 'pending'; id?: string },
    carrierId?: string,
  ): Prisma.DriverAttachmentWhereInput {
    return {
      ...file,
      deletedAt: null,
      driver: { deletedAt: null, ...(carrierId ? { carrierId } : {}), carrier: LIVE_CARRIER },
    };
  }

  private _base(
    r: FileColumns,
    carrier: { id: string; company: string | null; user: { name: string | null; login: string } },
  ): VerificationRowBase {
    return {
      id: r.id,
      storageKey: r.storageKey,
      fileName: r.fileName,
      mimeType: r.mimeType,
      size: r.size,
      expiresAt: r.expiresAt,
      status: r.status,
      reviewedAt: r.reviewedAt,
      rejectReason: r.rejectReason,
      createdAt: r.createdAt,
      uploadedBy: r.uploadedBy ?? null,
      carrier: {
        id: carrier.id,
        company: carrier.company,
        userName: carrier.user.name,
        login: carrier.user.login,
      },
    };
  }
}

/** The `FILE_SELECT` columns as Prisma returns them (category aside). */
interface FileColumns {
  id: string;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  expiresAt: Date | null;
  status: DocumentStatus;
  reviewedAt: Date | null;
  rejectReason: string | null;
  createdAt: Date;
  uploadedBy: DocumentUploader | null;
}
