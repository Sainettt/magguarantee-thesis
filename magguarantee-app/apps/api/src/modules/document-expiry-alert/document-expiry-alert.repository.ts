import { Injectable } from '@nestjs/common';

import type {
  DocumentAlertSeverity,
  DocumentCategoryOf,
  DocumentKind,
  DocumentStatus,
  Role,
} from '@magguarantee/shared';

import {
  carrierAlertFilesWhere,
  driverAlertFilesWhere,
  trailerAlertFilesWhere,
  vehicleAlertFilesWhere,
} from '../alerts/alerts.repository';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Stage of an expiry notice — the Prisma `enum DocumentExpiryStage`, whose
 * values are exactly the shared alert severities (`upcoming` / `warning` /
 * `critical` / `expired`).
 */
export type ExpiryNoticeStage = DocumentAlertSeverity;

/**
 * The dedup stamp of one file (docs/30 §3 row 9): the deepest stage already
 * mailed (`expiryNoticeStage`) and the expiry date it was mailed for
 * (`expiryNoticeFor`, `@db.Date` = UTC midnight). Both `null` = never mailed.
 */
export interface ExpiryNotice {
  stage: ExpiryNoticeStage | null;
  for: Date | null;
}

/** The owning carrier of a file, as the digests address it. */
export interface ExpiryCarrierRef {
  id: string;
  /** Display name — `User.name` → `company` → login (same as `GET /alerts`). */
  name: string;
  /** The carrier's login user (`Carrier.userId`) — the carrier digest's mailbox. */
  userId: string;
  /** `Carrier.opiekunId` — the opiekun digest's recipient. */
  opiekunId: string;
}

/**
 * One approved, live, dated file of an attachment table — the same rows
 * `GET /alerts` reads (`*AlertFilesWhere`), plus what the cron needs on top:
 * the dedup stamp, the file name and the carrier's recipients.
 */
export interface ExpiryFileRow {
  kind: DocumentKind;
  attachmentId: string;
  entityId: string;
  category: DocumentCategoryOf<DocumentKind>;
  status: DocumentStatus;
  expiresAt: Date;
  createdAt: Date;
  deletedAt: Date | null;
  fileName: string;
  /**
   * Fleet entity by plate (vehicle / trailer) or full name (driver); the
   * carrier name for a company document. Also the sort key of the digests.
   */
  entityLabel: string;
  /**
   * `Vehicle.sideNumber` of a vehicle file (docs/32, 2026-11-05 — supersedes
   * the docs/22 §7.1 «never the side number» rule); `null` for the other kinds
   * and when unset. The mails name a tractor with `formatVehicleLabel`.
   */
  entitySideNumber: string | null;
  notice: ExpiryNotice;
  carrier: ExpiryCarrierRef;
}

/** The carrier's login mailbox + what its effective permissions are built from. */
export interface CarrierMailbox {
  userId: string;
  email: string;
  role: Role;
  lider: boolean;
  extraPermissions: string[];
  deniedPermissions: string[];
}

/** An opiekun's personal mailbox (active, not deleted). */
export interface OpiekunMailbox {
  email: string;
  name: string;
}

/** Columns of an attachment row the cron reads (identical on all four tables). */
interface FileColumns {
  id: string;
  category: DocumentCategoryOf<DocumentKind>;
  status: DocumentStatus;
  expiresAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
  fileName: string;
  expiryNoticeStage: ExpiryNoticeStage | null;
  expiryNoticeFor: Date | null;
}

interface CarrierColumns {
  id: string;
  userId: string;
  opiekunId: string;
  company: string | null;
  user: { name: string | null; login: string };
}

/** The `where` of a stamp write; the stamp columns make it a compare-and-set. */
interface NoticeWhere {
  id: string;
  expiryNoticeStage?: ExpiryNoticeStage;
  expiryNoticeFor?: Date;
}

interface NoticeData {
  expiryNoticeStage: ExpiryNoticeStage | null;
  expiryNoticeFor: Date | null;
}

const FILE_SELECT = {
  id: true,
  category: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  deletedAt: true,
  fileName: true,
  expiryNoticeStage: true,
  expiryNoticeFor: true,
} as const;

const CARRIER_SELECT = {
  select: {
    id: true,
    userId: true,
    opiekunId: true,
    company: true,
    user: { select: { name: true, login: true } },
  },
} as const;

/**
 * Data access of the daily `document-expiry-alert` cron (docs/16, docs/30 §3
 * rows 7, 9, 12).
 *
 * The file queries do NOT define their own predicates: they reuse the exported
 * `*AlertFilesWhere` builders of `AlertsRepository` (unscoped — the cron sees
 * every carrier), so the e-mails and the in-app alerts can never drift on
 * which files exist (approved, live, dated, of a category whose rule is not
 * `none` — no vehicle document since 2026-11-12; carrier documents of a live
 * carrier with an active login, kabotaż DE only while `Carrier.cabotageDe`;
 * fleet files of an active entity of a live carrier; entities with a
 * candidate ≤ cutoff).
 * Only the `select` differs (dedup stamp, file name, recipients).
 *
 * Runs on the ROOT client (`this.prisma.client`): the cron is not an audited
 * request, there is no ambient transaction, and it writes no `AuditLog` rows.
 */
@Injectable()
export class DocumentExpiryAlertRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Every alert-relevant file of the four attachment tables (see class doc). */
  async findDatedFiles(cutoff: Date): Promise<ExpiryFileRow[]> {
    const groups = await Promise.all([
      this._carrierFiles(cutoff),
      this._vehicleFiles(cutoff),
      this._trailerFiles(cutoff),
      this._driverFiles(cutoff),
    ]);
    return groups.flat();
  }

  /**
   * Login mailboxes of the given carriers (`Carrier.user`) with the fields of
   * their effective permissions — resolved like the watchdog and the
   * rejection mail (the login user's `email`, never `ordersEmail`; a blocked
   * login is still addressed).
   */
  async findCarrierMailboxes(
    carrierIds: readonly string[],
  ): Promise<Map<string, CarrierMailbox>> {
    if (carrierIds.length === 0) return new Map();
    const rows = await this.prisma.client.carrier.findMany({
      where: { id: { in: [...carrierIds] } },
      select: {
        id: true,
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
    return new Map(
      rows.map((r) => [
        r.id,
        {
          userId: r.user.id,
          email: r.user.email,
          role: r.user.role,
          lider: r.user.lider,
          extraPermissions: r.user.extraPermissions,
          deniedPermissions: r.user.deniedPermissions,
        },
      ]),
    );
  }

  /** Personal mailboxes of the given opiekunowie — active, not deleted only. */
  async findOpiekunMailboxes(
    opiekunIds: readonly string[],
  ): Promise<Map<string, OpiekunMailbox>> {
    if (opiekunIds.length === 0) return new Map();
    const rows = await this.prisma.client.user.findMany({
      where: { id: { in: [...opiekunIds] }, active: true, deletedAt: null },
      select: { id: true, email: true, name: true, login: true },
    });
    return new Map(rows.map((u) => [u.id, { email: u.email, name: u.name ?? u.login }]));
  }

  /** CLAIM: writes the stamp of one file (the stage + the date it is for). */
  async stampNotice(
    kind: DocumentKind,
    attachmentId: string,
    notice: { stage: ExpiryNoticeStage; for: Date },
  ): Promise<void> {
    await this._updateMany(
      kind,
      { id: attachmentId },
      { expiryNoticeStage: notice.stage, expiryNoticeFor: notice.for },
    );
  }

  /**
   * RELEASE: compare-and-restore — puts `previous` back only while the row
   * still holds exactly the `claimed` stamp, so a stamp a later run wrote (a
   * deeper stage, a new date) is never erased. Returns whether a row changed.
   */
  async restoreNoticeIfUnchanged(
    kind: DocumentKind,
    attachmentId: string,
    claimed: { stage: ExpiryNoticeStage; for: Date },
    previous: ExpiryNotice,
  ): Promise<boolean> {
    const res = await this._updateMany(
      kind,
      { id: attachmentId, expiryNoticeStage: claimed.stage, expiryNoticeFor: claimed.for },
      { expiryNoticeStage: previous.stage, expiryNoticeFor: previous.for },
    );
    return res.count > 0;
  }

  // ── per-table reads ──────────────────────────────────────

  private async _carrierFiles(cutoff: Date): Promise<ExpiryFileRow[]> {
    const rows = await this.prisma.client.carrierAttachment.findMany({
      where: carrierAlertFilesWhere(cutoff),
      select: { ...FILE_SELECT, carrierId: true, carrier: CARRIER_SELECT },
    });
    return rows.flatMap((r) =>
      toRow('carrier', r, r.carrierId, carrierName(r.carrier), r.carrier),
    );
  }

  private async _vehicleFiles(cutoff: Date): Promise<ExpiryFileRow[]> {
    const rows = await this.prisma.client.vehicleAttachment.findMany({
      where: vehicleAlertFilesWhere(cutoff),
      select: {
        ...FILE_SELECT,
        vehicleId: true,
        vehicle: { select: { plateNumber: true, sideNumber: true, carrier: CARRIER_SELECT } },
      },
    });
    return rows.flatMap((r) =>
      toRow('vehicle', r, r.vehicleId, r.vehicle.plateNumber, r.vehicle.carrier, r.vehicle.sideNumber),
    );
  }

  private async _trailerFiles(cutoff: Date): Promise<ExpiryFileRow[]> {
    const rows = await this.prisma.client.trailerAttachment.findMany({
      where: trailerAlertFilesWhere(cutoff),
      select: {
        ...FILE_SELECT,
        trailerId: true,
        trailer: { select: { plateNumber: true, carrier: CARRIER_SELECT } },
      },
    });
    return rows.flatMap((r) =>
      toRow('trailer', r, r.trailerId, r.trailer.plateNumber, r.trailer.carrier),
    );
  }

  private async _driverFiles(cutoff: Date): Promise<ExpiryFileRow[]> {
    const rows = await this.prisma.client.driverAttachment.findMany({
      where: driverAlertFilesWhere(cutoff),
      select: {
        ...FILE_SELECT,
        driverId: true,
        driver: { select: { firstName: true, lastName: true, carrier: CARRIER_SELECT } },
      },
    });
    return rows.flatMap((r) =>
      toRow(
        'driver',
        r,
        r.driverId,
        `${r.driver.firstName} ${r.driver.lastName}`.trim(),
        r.driver.carrier,
      ),
    );
  }

  /** One stamp write, dispatched to the table of `kind`. */
  private _updateMany(
    kind: DocumentKind,
    where: NoticeWhere,
    data: NoticeData,
  ): Promise<{ count: number }> {
    switch (kind) {
      case 'carrier':
        return this.prisma.client.carrierAttachment.updateMany({ where, data });
      case 'vehicle':
        return this.prisma.client.vehicleAttachment.updateMany({ where, data });
      case 'trailer':
        return this.prisma.client.trailerAttachment.updateMany({ where, data });
      case 'driver':
        return this.prisma.client.driverAttachment.updateMany({ where, data });
    }
  }
}

/** Display name of a carrier — the same fallback chain as `GET /alerts`. */
function carrierName(c: CarrierColumns): string {
  return c.user.name ?? c.company ?? c.user.login;
}

/**
 * Maps one row; `[]` for an undated row (excluded by the `where` — narrows).
 * `entitySideNumber` — a vehicle's side number; omitted (→ `null`) elsewhere.
 */
function toRow(
  kind: DocumentKind,
  r: FileColumns,
  entityId: string,
  entityLabel: string,
  carrier: CarrierColumns,
  entitySideNumber: string | null = null,
): ExpiryFileRow[] {
  if (r.expiresAt === null) return [];
  return [
    {
      kind,
      attachmentId: r.id,
      entityId,
      category: r.category,
      status: r.status,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
      deletedAt: r.deletedAt,
      fileName: r.fileName,
      entityLabel,
      entitySideNumber,
      notice: { stage: r.expiryNoticeStage, for: r.expiryNoticeFor },
      carrier: {
        id: carrier.id,
        name: carrierName(carrier),
        userId: carrier.userId,
        opiekunId: carrier.opiekunId,
      },
    },
  ];
}
