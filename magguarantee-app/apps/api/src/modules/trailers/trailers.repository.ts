import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';

import type {
  DocumentStatus,
  DocumentUploader,
  TrailerAttachmentCategory,
} from '@magguarantee/shared';

import {
  UPLOADED_BY_SELECT,
  type AttachmentLifecycleRow,
} from '../../common/attachments';
import { NO_MATCH_ID } from '../../common/utils/no-match-id';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';

/**
 * Included attachment row on a trailer (live rows, every status — the cert_xl
 * rule counts only `approved`, docs/30 §3 row 3).
 */
export interface TrailerRowAttachment extends AttachmentLifecycleRow {
  id: string;
  trailerId: string;
  category: TrailerAttachmentCategory;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedById: string | null;
  createdAt: Date;
}

/**
 * Row shape returned by the trailer repository.
 *
 * `trailerTypeId` is non-nullable since the phase-2 migration
 * (`phase2_required_fields_carrier_driver_trailer`); the joined
 * `trailerType` object is therefore always present on a fresh fetch.
 * `airSuspension` was dropped; `sideClearanceCm`/`liftingRoof`/`slidingRoof`/
 * `edscha`/`palletBox`/`beams`/`beamsCount` were added. `sideClearanceCm`
 * (Int, cm) became `sideClearance` (Decimal(8,2), METRES) on 2026-11-05 —
 * read through `decimalToNumber` like `innerLength`.
 */
export interface TrailerRow {
  id: string;
  carrierId: string;
  plateNumber: string;
  active: boolean;
  trailerTypeId: string;
  trailerType: {
    id: string;
    name: string;
    shortCode: string | null;
    active: boolean;
  };
  belts: boolean | null;
  beltsCount: number | null;
  mats: boolean | null;
  matsCount: number | null;
  beams: boolean | null;
  beamsCount: number | null;
  innerLength: number | null;
  innerWidth: number | null;
  innerHeight: number | null;
  capacity: number | null;
  /** Boczny prześwit ładunkowy, metres — NOT NULL. */
  sideClearance: number;
  liftingRoof: boolean;
  slidingRoof: boolean;
  edscha: boolean | null;
  palletBox: boolean;
  certXl: boolean | null;
  /**
   * «Jest, ważny» (`true`) / «Jest, nieważny» (`false`) — set exactly when
   * `certXl` is true, else `null` (DB CHECK `trailer_cert_xl_valid_when_cert_xl`,
   * 2026-11-23).
   */
  certXlValid: boolean | null;
  multilock: boolean | null;
  notes: string | null;
  /** «Do uzupełnienia» — keys holding an import placeholder (docs/36 §2); `[]` = complete. */
  pendingFields: string[];
  carrier: { id: string; login: string; name: string | null } | null;
  attachments: TrailerRowAttachment[];
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface TrailerListFilters {
  carrierId?: string;
  /**
   * Phase 5.1 union-scope path (`TrailersService._scopeFilters`) — opiekun
   * without an explicit `carrierId` filter sees the union of their owned
   * carriers' trailers. Mirrors the vehicles repo so the single SQL query
   * still narrows by the FK index. `carrierId` (if also set) wins; an empty
   * `carrierIds: []` short-circuits to 0 rows (Postgres can't `IN ()`).
   */
  carrierIds?: string[];
  trailerTypeId?: string;
  active?: boolean;
  q?: string;
  cursor?: string;
  limit: number;
}

@Injectable()
export class TrailersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<TrailerRow | null> {
    const row = await this.prisma.tx.trailer.findFirst({
      where: { id },
      include: this.includeShape(),
    });
    return row ? this.flatten(row) : null;
  }

  async list(filters: TrailerListFilters): Promise<TrailerRow[]> {
    const where: Record<string, unknown> = {};
    // `carrierId` and `carrierIds` are both narrowing filters; the service
    // never sends both. If a future caller does, explicit `carrierId` wins.
    if (filters.carrierId) {
      where.carrierId = filters.carrierId;
    } else if (filters.carrierIds) {
      if (filters.carrierIds.length === 0) {
        // Empty union → 0 rows. Postgres rejects `IN ()`, so we short-circuit
        // with an impossible id filter and keep the canonical empty-page shape.
        where.id = NO_MATCH_ID;
      } else {
        where.carrierId = { in: filters.carrierIds };
      }
    }
    if (filters.trailerTypeId) where.trailerTypeId = filters.trailerTypeId;
    if (typeof filters.active === 'boolean') where.active = filters.active;
    if (filters.q) {
      where.OR = [
        { plateNumber: { contains: filters.q, mode: 'insensitive' } },
      ];
    }
    const rows = await this.prisma.tx.trailer.findMany({
      where,
      include: this.includeShape(),
      orderBy: { createdAt: 'desc' },
      take: filters.limit + 1,
      ...(filters.cursor
        ? { skip: 1, cursor: { id: filters.cursor } }
        : {}),
    });
    return rows.map((r) => this.flatten(r));
  }

  async create(data: {
    carrierId: string;
    plateNumber: string;
    active?: boolean;
    trailerTypeId: string;
    /** Metres; Prisma writes the number into the Decimal(8,2) column. */
    sideClearance: number;
    belts?: boolean | null;
    beltsCount?: number | null;
    mats?: boolean | null;
    matsCount?: number | null;
    beams?: boolean | null;
    beamsCount?: number | null;
    innerLength?: number | null;
    innerWidth?: number | null;
    innerHeight?: number | null;
    capacity?: number | null;
    liftingRoof?: boolean | null;
    slidingRoof?: boolean | null;
    edscha?: boolean | null;
    palletBox?: boolean | null;
    certXl?: boolean | null;
    /**
     * Written in the SAME statement as `certXl` (DB CHECK): the answer under
     * `certXl: true`, `null` otherwise — the caller passes it so.
     */
    certXlValid?: boolean | null;
    multilock?: boolean | null;
    notes?: string | null;
    /** «Do uzupełnienia» marks of a data-fill mode create (docs/37 §4.4); omitted = `{}`. */
    pendingFields?: string[];
  }): Promise<TrailerRow> {
    const row = await this.prisma.tx.trailer.create({
      data: {
        carrierId: data.carrierId,
        plateNumber: data.plateNumber,
        active: data.active ?? true,
        trailerTypeId: data.trailerTypeId,
        sideClearance: data.sideClearance,
        belts: data.belts ?? null,
        beltsCount: data.beltsCount ?? null,
        mats: data.mats ?? null,
        matsCount: data.matsCount ?? null,
        beams: data.beams ?? null,
        beamsCount: data.beamsCount ?? null,
        innerLength: data.innerLength ?? null,
        innerWidth: data.innerWidth ?? null,
        innerHeight: data.innerHeight ?? null,
        capacity: data.capacity ?? null,
        liftingRoof: data.liftingRoof ?? false,
        slidingRoof: data.slidingRoof ?? false,
        edscha: data.edscha ?? null,
        palletBox: data.palletBox ?? false,
        certXl: data.certXl ?? null,
        certXlValid: data.certXlValid ?? null,
        multilock: data.multilock ?? null,
        notes: data.notes ?? null,
        ...(data.pendingFields !== undefined ? { pendingFields: data.pendingFields } : {}),
      },
      include: this.includeShape(),
    });
    return this.flatten(row);
  }

  async update(id: string, data: Record<string, unknown>): Promise<TrailerRow> {
    const row = await this.prisma.tx.trailer.update({
      where: { id },
      data,
      include: this.includeShape(),
    });
    return this.flatten(row);
  }

  /**
   * «Jest, nieważny» → «Jest, ważny» after a NEW approved certyfikat XL file
   * (owner decision 2026-11-23 (e)): one conditional UPDATE — only a live
   * trailer whose `certXl` is true and `certXlValid` is false; `certXl` is
   * never touched, an already valid or «Brak» trailer is left alone. Answers
   * whether a row changed. Goes through `prisma.tx` — call it inside the
   * transaction that stored / approved the file.
   */
  async markCertXlValid(id: string): Promise<boolean> {
    const { count } = await this.prisma.tx.trailer.updateMany({
      where: { id, deletedAt: null, certXl: true, certXlValid: false },
      data: { certXlValid: true },
    });
    return count > 0;
  }

  /**
   * Runs `fn` in ONE DB transaction that every repository call inside it joins
   * (`PrismaService.inTransaction`). The multipart trailer routes
   * (`@Audit({ manualTransaction: true })`) use it so the row of a new
   * staff-approved certyfikat XL and the «ważny» flip of its trailer commit
   * together. Inside an ambient transaction `fn` joins it.
   */
  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.prisma.inTransaction(fn);
  }

  async setActive(id: string, active: boolean): Promise<TrailerRow> {
    return this.update(id, { active });
  }

  async softDelete(id: string): Promise<void> {
    await this.prisma.tx.trailer.delete({ where: { id } });
  }

  /**
   * Hard-deletes a trailer row. Phase 4.4 admin-only flow with a `reason`
   * captured upstream into the audit row's metadata. The soft-delete
   * extension rewrites BOTH `delete` and `deleteMany` into a soft-delete
   * update, so a physical row removal MUST opt out via the
   * `[INCLUDE_SOFT_DELETED]` escape hatch.
   */
  async hardDelete(id: string): Promise<void> {
    await this.prisma.tx.trailer.deleteMany({
      where: { id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.TrailerDeleteManyArgs);
  }

  /**
   * Counts rows that reference this trailer via an `ON DELETE RESTRICT` FK —
   * delegations (`Delegation.trailerId`, RESTRICT since migration
   * 20260518113943). Drives the hard-delete pre-flight guard (409
   * TRAILER_HAS_REFERENCES).
   *
   * CRITICAL: `delegation` is a soft-delete model, so the count MUST use the
   * `[INCLUDE_SOFT_DELETED]` escape hatch — a soft-deleted delegation is hidden
   * from the extension's read filter yet still physically blocks the FK
   * (Postgres ignores `deletedAt`).
   */
  async countReferencingRows(id: string): Promise<number> {
    return this.prisma.tx.delegation.count({
      where: { trailerId: id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.DelegationCountArgs);
  }

  // ── helpers ──────────────────────────────────────────────

  private includeShape() {
    return {
      trailerType: {
        select: { id: true, name: true, shortCode: true, active: true },
      },
      carrier: {
        select: {
          id: true,
          user: { select: { login: true, name: true } },
        },
      },
      // The soft-delete extension only intercepts TOP-LEVEL operations —
      // nested relation reads bypass it, so the live-rows filter must be
      // explicit here (cert_xl enforcement reads this set).
      attachments: {
        where: { deletedAt: null },
        include: { uploadedBy: UPLOADED_BY_SELECT },
        orderBy: { createdAt: 'asc' },
      },
    } as const;
  }

  private flatten(row: TrailerPrismaShape): TrailerRow {
    return {
      id: row.id,
      carrierId: row.carrierId,
      plateNumber: row.plateNumber,
      active: row.active,
      trailerTypeId: row.trailerTypeId ?? '',
      trailerType: row.trailerType ?? {
        id: row.trailerTypeId ?? '',
        name: '',
        shortCode: null,
        active: false,
      },
      belts: row.belts,
      beltsCount: row.beltsCount,
      mats: row.mats,
      matsCount: row.matsCount,
      beams: row.beams,
      beamsCount: row.beamsCount,
      innerLength: decimalToNumber(row.innerLength),
      innerWidth: decimalToNumber(row.innerWidth),
      innerHeight: decimalToNumber(row.innerHeight),
      capacity: decimalToNumber(row.capacity),
      // NOT NULL column — the `?? 0` only satisfies the helper's nullable
      // return type (it yields null for null/undefined, impossible here).
      sideClearance: decimalToNumber(row.sideClearance) ?? 0,
      liftingRoof: row.liftingRoof ?? false,
      slidingRoof: row.slidingRoof ?? false,
      edscha: row.edscha,
      palletBox: row.palletBox ?? false,
      certXl: row.certXl,
      certXlValid: row.certXlValid ?? null,
      multilock: row.multilock,
      notes: row.notes,
      pendingFields: row.pendingFields ?? [],
      carrier: row.carrier
        ? {
            id: row.carrier.id,
            login: row.carrier.user.login,
            name: row.carrier.user.name,
          }
        : null,
      attachments: (row.attachments ?? []).map((a) => ({
        id: a.id,
        trailerId: a.trailerId,
        category: a.category,
        storageKey: a.storageKey,
        fileName: a.fileName,
        mimeType: a.mimeType,
        size: a.size,
        uploadedById: a.uploadedById,
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
        status: a.status,
        reviewedAt: a.reviewedAt,
        rejectReason: a.rejectReason,
        uploadedBy: a.uploadedBy ?? null,
      })),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }
}

// Wide variant of the Prisma row to absorb the inferred-nullable shape
// produced by the soft-delete extension's typing (the underlying schema
// marks `trailerTypeId` NOT NULL post-Phase 2, but Prisma's `query`
// extension still widens the inferred row).
interface TrailerPrismaShape {
  id: string;
  carrierId: string;
  plateNumber: string;
  active: boolean;
  trailerTypeId: string | null;
  trailerType: {
    id: string;
    name: string;
    shortCode: string | null;
    active: boolean;
  } | null;
  belts: boolean | null;
  beltsCount: number | null;
  mats: boolean | null;
  matsCount: number | null;
  beams: boolean | null;
  beamsCount: number | null;
  innerLength: { toNumber(): number } | number | null;
  innerWidth: { toNumber(): number } | number | null;
  innerHeight: { toNumber(): number } | number | null;
  capacity: { toNumber(): number } | number | null;
  sideClearance: { toNumber(): number } | number | null;
  liftingRoof: boolean | null;
  slidingRoof: boolean | null;
  edscha: boolean | null;
  palletBox: boolean | null;
  certXl: boolean | null;
  // Optional — a test double without it reads as `null` («Brak» / not set).
  certXlValid?: boolean | null;
  multilock: boolean | null;
  notes: string | null;
  // Optional — a row without it (a test double) reads as «nothing pending».
  pendingFields?: string[] | null;
  carrier: {
    id: string;
    user: { login: string; name: string | null };
  } | null;
  attachments?: Array<{
    id: string;
    trailerId: string;
    category: TrailerAttachmentCategory;
    storageKey: string;
    fileName: string;
    mimeType: string;
    size: number;
    uploadedById: string | null;
    createdAt: Date;
    expiresAt: Date | null;
    status: DocumentStatus;
    reviewedAt: Date | null;
    rejectReason: string | null;
    uploadedBy?: DocumentUploader | null;
  }> | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

function decimalToNumber(
  v: { toNumber(): number } | number | null | undefined,
): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (typeof (v as { toNumber?: () => number }).toNumber === 'function') {
    return (v as { toNumber(): number }).toNumber();
  }
  return null;
}
