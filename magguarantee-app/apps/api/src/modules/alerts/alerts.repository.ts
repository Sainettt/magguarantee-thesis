import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';
import {
  datedDocumentCategories,
  type DocumentCategoryOf,
  type DocumentKind,
  type DocumentStatus,
} from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';

/**
 * A normalized "expiring document" row of an ENTITY-FIELD source (fuel card,
 * driving licence), so the service can classify + map them uniformly.
 */
export interface AlertSourceRow {
  /** Entity that owns the document (vehicle / driver id). */
  entityId: string;
  /** Human label of that entity (plate / driver full name). */
  entityLabel: string;
  /** `Vehicle.sideNumber` of a vehicle source (docs/32); `null` otherwise / unset. */
  entitySideNumber: string | null;
  /** The document's expiry date (date-only, stored `@db.Date` = UTC midnight). */
  expiry: Date;
  /** Owning carrier — for scope context + a link back to the carrier. */
  carrierId: string;
  carrierName: string | null;
}

/**
 * One APPROVED, live, dated file of an attachment table (docs/30 §3 rows 1, 3).
 * The repository returns every such file of the entities that have at least
 * one candidate (≤ cutoff); the service picks the EFFECTIVE file per (entity,
 * category) with the shared `effectiveDocument` and keeps it only when its own
 * date is within the window (row 4 — an old expired OCP next to a newer valid
 * one does not signal).
 */
export interface AlertFileRow {
  attachmentId: string;
  entityId: string;
  category: string;
  status: DocumentStatus;
  expiresAt: Date;
  createdAt: Date;
  entityLabel: string;
  /** `Vehicle.sideNumber` of a vehicle file (docs/32); `null` for the other kinds / unset. */
  entitySideNumber: string | null;
  carrierId: string;
  carrierName: string | null;
}

/** Optional opiekun scope. Absent → all (admin). */
export interface AlertScope {
  opiekunId?: string;
}

/**
 * `category IN (…)` of the categories of `kind` that can carry a date — the
 * shared `DOCUMENT_EXPIRY_RULE`, rule ≠ `none`. Filtering by the RULE (not only
 * by `expiresAt IS NOT NULL`) keeps a `none` category silent even when an old
 * row still holds a date: umowa GPS / porozumienie lost their expiry on
 * 2026-11-12 and the vehicle list is empty (`IN ()` matches nothing) — correct
 * before and after the data migration that cleared those dates.
 */
function datedCategoryIn<K extends DocumentKind>(
  kind: K,
): { in: DocumentCategoryOf<K>[] } {
  return { in: datedDocumentCategories(kind) };
}

/** Approved, live files of a dated category that carry a date — the alert-relevant set. */
function datedApproved<K extends DocumentKind>(kind: K) {
  return {
    status: 'approved' as const,
    deletedAt: null,
    expiresAt: { not: null },
    category: datedCategoryIn(kind),
  };
}

// ── Shared file predicates ─────────────────────────────────
//
// The four `where` builders below are THE definition of "a file the expiry
// signals look at" (docs/30 §3 rows 1, 3, 4, 12): approved, live, dated files
// of a dated category (rule ≠ `none`) of live entities that have at least one
// candidate due on/before `cutoff`. `GET /alerts` (this repository,
// opiekun-scoped) and the daily `document-expiry-alert` cron (unscoped,
// `DocumentExpiryAlertRepository`) both query through them, so the in-app
// alerts and the e-mails can never disagree on which files exist. The
// EFFECTIVE file per (entity, category) is picked afterwards by each caller
// with the shared `effectiveDocument`.

/** An approved, live file of a dated category due on/before the cutoff (a candidate). */
function candidateFile<K extends DocumentKind>(kind: K, cutoff: Date) {
  return {
    status: 'approved' as const,
    deletedAt: null,
    expiresAt: { not: null, lte: cutoff },
    category: datedCategoryIn(kind),
  };
}

/** Carrier relation filter of the fleet files: live carrier (+ opiekun scope). */
function fleetCarrierWhere(scope: AlertScope): {
  deletedAt: null;
  opiekunId?: string;
} {
  return {
    deletedAt: null,
    ...(scope.opiekunId ? { opiekunId: scope.opiekunId } : {}),
  };
}

/**
 * Company documents (`carrier_attachments`). Kabotaż DE insurance counts only
 * while the carrier performs kabotaż DE (row 12); the carrier must be live and
 * its login active ("active" lives on the shadow user — a blocked login is an
 * inactive carrier).
 */
export function carrierAlertFilesWhere(
  cutoff: Date,
  scope: AlertScope = {},
): Prisma.CarrierAttachmentWhereInput {
  return {
    ...datedApproved('carrier'),
    OR: [
      { category: { not: 'cabotage_de_insurance' } },
      { carrier: { cabotageDe: true } },
    ],
    carrier: {
      deletedAt: null,
      user: { active: true },
      ...(scope.opiekunId ? { opiekunId: scope.opiekunId } : {}),
      attachments: { some: candidateFile('carrier', cutoff) },
    },
  };
}

/**
 * Vehicle documents (umowa GPS, porozumienie): active vehicle, live carrier.
 * Since 2026-11-12 neither category is dated (`DOCUMENT_EXPIRY_RULE.vehicle`
 * = `none`), so `category IN ()` makes this match NOTHING — kept so the
 * pipeline stays rule-driven (a dated vehicle category would flow through
 * again without code changes).
 */
export function vehicleAlertFilesWhere(
  cutoff: Date,
  scope: AlertScope = {},
): Prisma.VehicleAttachmentWhereInput {
  return {
    ...datedApproved('vehicle'),
    vehicle: {
      active: true,
      deletedAt: null,
      carrier: fleetCarrierWhere(scope),
      attachments: { some: candidateFile('vehicle', cutoff) },
    },
  };
}

/** Trailer documents (certyfikat XL): active trailer, live carrier. */
export function trailerAlertFilesWhere(
  cutoff: Date,
  scope: AlertScope = {},
): Prisma.TrailerAttachmentWhereInput {
  return {
    ...datedApproved('trailer'),
    trailer: {
      active: true,
      deletedAt: null,
      carrier: fleetCarrierWhere(scope),
      attachments: { some: candidateFile('trailer', cutoff) },
    },
  };
}

/** Driver documents (świadectwo ADR): active driver, live carrier. */
export function driverAlertFilesWhere(
  cutoff: Date,
  scope: AlertScope = {},
): Prisma.DriverAttachmentWhereInput {
  return {
    ...datedApproved('driver'),
    driver: {
      active: true,
      deletedAt: null,
      carrier: fleetCarrierWhere(scope),
      attachments: { some: candidateFile('driver', cutoff) },
    },
  };
}

/**
 * Data source for the document-expiry alerts (`GET /alerts`). Six focused
 * queries:
 *  - the four attachment tables (carrier / vehicle / trailer / driver files) —
 *    approved, live, dated files of a dated category (rule ≠ `none`; no
 *    vehicle category since 2026-11-12) of live entities that have at least
 *    one candidate file due on/before the cutoff (an `attachments.some` filter
 *    on the parent keeps the set small; the effective-file choice is the
 *    service's). Carrier `cabotage_de_insurance` files count only while
 *    `Carrier.cabotageDe` (docs/30 §3 row 12). The predicates are the exported
 *    `*AlertFilesWhere` builders above — shared with the expiry cron;
 *  - the two entity fields `Vehicle.fuelCardExpiry` and `Driver.licenseExpiry`.
 * Every query excludes inactive / soft-deleted entities (and soft-deleted
 * carriers; carrier documents also need an active carrier login, as before)
 * and applies the opiekun scope (`Carrier.opiekunId`) when present. No lower
 * bound — an expired document on a live entity is a real problem to act on.
 *
 * The carrier's display name + active flag live on the shadow `User` row
 * (`carrier.user`), so every query joins it. Nested relation reads bypass the
 * soft-delete extension — `deletedAt: null` is explicit on every nested level.
 */
@Injectable()
export class AlertsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Company documents (`carrier_attachments`). */
  async carrierFiles(cutoff: Date, scope: AlertScope): Promise<AlertFileRow[]> {
    const rows = await this.prisma.client.carrierAttachment.findMany({
      where: carrierAlertFilesWhere(cutoff, scope),
      select: {
        id: true,
        carrierId: true,
        category: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        carrier: { select: this._carrierLabelSelect() },
      },
    });
    return rows.map((r) => {
      const label = this._carrierName(r.carrier);
      return {
        attachmentId: r.id,
        entityId: r.carrierId,
        category: r.category,
        status: r.status,
        // Narrowed by the `not: null` filter above.
        expiresAt: r.expiresAt as Date,
        createdAt: r.createdAt,
        entityLabel: label ?? r.carrierId.slice(0, 8),
        entitySideNumber: null,
        carrierId: r.carrierId,
        carrierName: label,
      };
    });
  }

  /**
   * Vehicle documents (`vehicle_attachments`: umowa GPS, porozumienie) — none
   * since 2026-11-12, they have no expiry (see `vehicleAlertFilesWhere`).
   */
  async vehicleFiles(cutoff: Date, scope: AlertScope): Promise<AlertFileRow[]> {
    const rows = await this.prisma.client.vehicleAttachment.findMany({
      where: vehicleAlertFilesWhere(cutoff, scope),
      select: {
        id: true,
        vehicleId: true,
        category: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        vehicle: {
          select: {
            plateNumber: true,
            sideNumber: true,
            carrierId: true,
            carrier: { select: this._carrierLabelSelect() },
          },
        },
      },
    });
    return rows.map((r) => ({
      attachmentId: r.id,
      entityId: r.vehicleId,
      category: r.category,
      status: r.status,
      expiresAt: r.expiresAt as Date,
      createdAt: r.createdAt,
      entityLabel: r.vehicle.plateNumber,
      entitySideNumber: r.vehicle.sideNumber,
      carrierId: r.vehicle.carrierId,
      carrierName: this._carrierName(r.vehicle.carrier),
    }));
  }

  /** Trailer documents (`trailer_attachments`: certyfikat XL). */
  async trailerFiles(cutoff: Date, scope: AlertScope): Promise<AlertFileRow[]> {
    const rows = await this.prisma.client.trailerAttachment.findMany({
      where: trailerAlertFilesWhere(cutoff, scope),
      select: {
        id: true,
        trailerId: true,
        category: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        trailer: {
          select: {
            plateNumber: true,
            carrierId: true,
            carrier: { select: this._carrierLabelSelect() },
          },
        },
      },
    });
    return rows.map((r) => ({
      attachmentId: r.id,
      entityId: r.trailerId,
      category: r.category,
      status: r.status,
      expiresAt: r.expiresAt as Date,
      createdAt: r.createdAt,
      entityLabel: r.trailer.plateNumber,
      entitySideNumber: null,
      carrierId: r.trailer.carrierId,
      carrierName: this._carrierName(r.trailer.carrier),
    }));
  }

  /** Driver documents (`driver_attachments`: świadectwo ADR). */
  async driverFiles(cutoff: Date, scope: AlertScope): Promise<AlertFileRow[]> {
    const rows = await this.prisma.client.driverAttachment.findMany({
      where: driverAlertFilesWhere(cutoff, scope),
      select: {
        id: true,
        driverId: true,
        category: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        driver: {
          select: {
            firstName: true,
            lastName: true,
            carrierId: true,
            carrier: { select: this._carrierLabelSelect() },
          },
        },
      },
    });
    return rows.map((r) => ({
      attachmentId: r.id,
      entityId: r.driverId,
      category: r.category,
      status: r.status,
      expiresAt: r.expiresAt as Date,
      createdAt: r.createdAt,
      entityLabel: `${r.driver.firstName} ${r.driver.lastName}`.trim(),
      entitySideNumber: null,
      carrierId: r.driver.carrierId,
      carrierName: this._carrierName(r.driver.carrier),
    }));
  }

  /** Vehicle fuel card — `Vehicle.fuelCardExpiry`, only when the card exists. */
  async vehicleFuelCard(
    cutoff: Date,
    scope: AlertScope,
  ): Promise<AlertSourceRow[]> {
    const rows = await this.prisma.client.vehicle.findMany({
      where: {
        fuelCard: true,
        fuelCardExpiry: { not: null, lte: cutoff },
        active: true,
        deletedAt: null,
        carrier: this._carrierRelWhere(scope),
      },
      select: {
        id: true,
        plateNumber: true,
        sideNumber: true,
        fuelCardExpiry: true,
        carrierId: true,
        carrier: { select: this._carrierLabelSelect() },
      },
    });
    return rows.map((r) => ({
      entityId: r.id,
      entityLabel: r.plateNumber,
      entitySideNumber: r.sideNumber,
      // Narrowed by the `not: null` filter above; `!` is safe.
      expiry: r.fuelCardExpiry as Date,
      carrierId: r.carrierId,
      carrierName: this._carrierName(r.carrier),
    }));
  }

  /** Driver driving licence — `Driver.licenseExpiry`. */
  async driverLicense(
    cutoff: Date,
    scope: AlertScope,
  ): Promise<AlertSourceRow[]> {
    const rows = await this.prisma.client.driver.findMany({
      where: {
        licenseExpiry: { not: null, lte: cutoff },
        active: true,
        deletedAt: null,
        carrier: this._carrierRelWhere(scope),
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        licenseExpiry: true,
        carrierId: true,
        carrier: { select: this._carrierLabelSelect() },
      },
    });
    return rows.map((r) => ({
      entityId: r.id,
      entityLabel: `${r.firstName} ${r.lastName}`.trim(),
      entitySideNumber: null,
      expiry: r.licenseExpiry as Date,
      carrierId: r.carrierId,
      carrierName: this._carrierName(r.carrier),
    }));
  }

  // ── internals ────────────────────────────────────────────

  /** Carrier relation filter of the two entity-field queries (same as the files'). */
  private _carrierRelWhere(scope: AlertScope): {
    deletedAt: null;
    opiekunId?: string;
  } {
    return fleetCarrierWhere(scope);
  }

  private _carrierLabelSelect() {
    return {
      company: true,
      user: { select: { name: true, login: true } },
    } as const;
  }

  private _carrierName(carrier: {
    company: string | null;
    user: { name: string | null; login: string } | null;
  }): string | null {
    return (
      carrier.user?.name ?? carrier.company ?? carrier.user?.login ?? null
    );
  }
}
