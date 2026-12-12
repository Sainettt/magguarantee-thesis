import { Injectable } from '@nestjs/common';

import type {
  CarrierDocVehicleCategory,
  DocumentStatus,
  DocumentUploader,
  DriverAttachmentCategory,
  TrailerAttachmentCategory,
  VehicleAttachmentCategory,
} from '@magguarantee/shared';

import {
  UPLOADED_BY_SELECT,
  type AttachmentLifecycleRow,
} from '../../common/attachments';
import { PrismaService } from '../prisma/prisma.service';

/** Columns every overview file row carries (identity + lifecycle). */
export interface OverviewFileRow extends AttachmentLifecycleRow {
  attachmentId: string;
  fileName: string;
  size: number;
  createdAt: Date;
}

/**
 * A vehicle-attachment row joined with its owning vehicle's identity, scoped
 * to one carrier.
 */
export interface CarrierVehicleAttachmentRow extends OverviewFileRow {
  category: VehicleAttachmentCategory;
  vehicleId: string;
  registration: string;
  sideNumber: string | null;
}

/** A trailer XL-certificate row joined with its trailer's registration. */
export interface CarrierTrailerAttachmentRow extends OverviewFileRow {
  category: TrailerAttachmentCategory;
  trailerId: string;
  registration: string;
}

/** A driver ADR-certificate (świadectwo) row joined with the driver's name. */
export interface CarrierDriverAttachmentRow extends OverviewFileRow {
  category: DriverAttachmentCategory;
  driverId: string;
  fullName: string;
}

/** The carrier's ACTIVE fleet for the upload footer's entity picker (B.5b). */
export interface CarrierFleetRefRows {
  /** `sideNumber` — `Vehicle.sideNumber` for the picker label (docs/32). */
  vehicles: Array<{ id: string; registration: string; sideNumber: string | null }>;
  trailers: Array<{ id: string; registration: string }>;
  drivers: Array<{ id: string; fullName: string }>;
}

/** Lifecycle columns + uploader, selected on every attachment query below. */
const LIFECYCLE_SELECT = {
  expiresAt: true,
  status: true,
  reviewedAt: true,
  rejectReason: true,
  uploadedBy: UPLOADED_BY_SELECT,
} as const;

interface LifecycleShape {
  expiresAt: Date | null;
  status: DocumentStatus;
  reviewedAt: Date | null;
  rejectReason: string | null;
  uploadedBy: DocumentUploader | null;
}

function lifecycleOf(r: LifecycleShape): AttachmentLifecycleRow {
  return {
    expiresAt: r.expiresAt,
    status: r.status,
    reviewedAt: r.reviewedAt,
    rejectReason: r.rejectReason,
    uploadedBy: r.uploadedBy ?? null,
  };
}

/**
 * Read-side repository for the "Dokumenty" overview
 * (`GET /carriers/:id/documents/overview`). Gathers EVERY document tied to one
 * carrier — per-vehicle files, per-trailer XL certs, per-driver ADR certs (the
 * company documents come from `CarrierAttachmentsService.list`) — in every
 * status, plus the carrier's active fleet for the upload footer.
 *
 * SOFT-DELETE FOOTGUN: the global soft-delete extension only injects
 * `deletedAt: null` on TOP-LEVEL operations. Here every attachment query
 * filters the PARENT relation (`vehicle`, `driver`, `trailer`) via nested
 * `is:` — those nested reads are NOT auto-filtered, so we add
 * `deletedAt: null` on BOTH the attachment row AND the parent explicitly.
 */
@Injectable()
export class CarrierDocumentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Vehicle-attachment files for the carrier, in the overview categories, with
   * the owning vehicle's identity joined. Live rows on both sides.
   */
  async listVehicleAttachments(
    carrierId: string,
    categories: readonly CarrierDocVehicleCategory[],
  ): Promise<CarrierVehicleAttachmentRow[]> {
    const rows = await this.prisma.tx.vehicleAttachment.findMany({
      where: {
        deletedAt: null,
        category: { in: [...categories] },
        vehicle: { carrierId, deletedAt: null },
      },
      select: {
        id: true,
        category: true,
        fileName: true,
        size: true,
        createdAt: true,
        vehicleId: true,
        ...LIFECYCLE_SELECT,
        vehicle: { select: { plateNumber: true, sideNumber: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      attachmentId: r.id,
      category: r.category,
      fileName: r.fileName,
      size: r.size,
      createdAt: r.createdAt,
      ...lifecycleOf(r),
      vehicleId: r.vehicleId,
      registration: r.vehicle?.plateNumber ?? '',
      sideNumber: r.vehicle?.sideNumber ?? null,
    }));
  }

  /**
   * Trailer XL-certificate files for the carrier, with the trailer's
   * registration joined. Live rows on both attachment and parent trailer.
   */
  async listTrailerAttachments(
    carrierId: string,
  ): Promise<CarrierTrailerAttachmentRow[]> {
    const rows = await this.prisma.tx.trailerAttachment.findMany({
      where: {
        deletedAt: null,
        trailer: { carrierId, deletedAt: null },
      },
      select: {
        id: true,
        category: true,
        fileName: true,
        size: true,
        createdAt: true,
        trailerId: true,
        ...LIFECYCLE_SELECT,
        trailer: { select: { plateNumber: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      attachmentId: r.id,
      category: r.category,
      fileName: r.fileName,
      size: r.size,
      createdAt: r.createdAt,
      ...lifecycleOf(r),
      trailerId: r.trailerId,
      registration: r.trailer?.plateNumber ?? '',
    }));
  }

  /**
   * Driver ADR-certificate (świadectwo) files for the carrier, with the
   * driver's full name joined. Live rows on both attachment and parent driver.
   */
  async listDriverAttachments(
    carrierId: string,
  ): Promise<CarrierDriverAttachmentRow[]> {
    const rows = await this.prisma.tx.driverAttachment.findMany({
      where: {
        deletedAt: null,
        driver: { carrierId, deletedAt: null },
      },
      select: {
        id: true,
        category: true,
        fileName: true,
        size: true,
        createdAt: true,
        driverId: true,
        ...LIFECYCLE_SELECT,
        driver: { select: { firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      attachmentId: r.id,
      category: r.category,
      fileName: r.fileName,
      size: r.size,
      createdAt: r.createdAt,
      ...lifecycleOf(r),
      driverId: r.driverId,
      fullName: fullName(r.driver),
    }));
  }

  /**
   * The carrier's ACTIVE, live vehicles / trailers / drivers (docs/14 B.5b —
   * an inactive entity «znika z list wyboru»). Vehicles and trailers by plate,
   * drivers by name; the service sorts with the Polish collation.
   */
  async listActiveFleet(carrierId: string): Promise<CarrierFleetRefRows> {
    const live = { carrierId, active: true, deletedAt: null };
    const [vehicles, trailers, drivers] = await Promise.all([
      this.prisma.tx.vehicle.findMany({
        where: live,
        select: { id: true, plateNumber: true, sideNumber: true },
      }),
      this.prisma.tx.trailer.findMany({
        where: live,
        select: { id: true, plateNumber: true },
      }),
      this.prisma.tx.driver.findMany({
        where: live,
        select: { id: true, firstName: true, lastName: true },
      }),
    ]);
    return {
      vehicles: vehicles.map((v) => ({
        id: v.id,
        registration: v.plateNumber,
        sideNumber: v.sideNumber,
      })),
      trailers: trailers.map((t) => ({ id: t.id, registration: t.plateNumber })),
      drivers: drivers.map((d) => ({ id: d.id, fullName: fullName(d) })),
    };
  }
}

function fullName(
  d: { firstName: string; lastName: string } | null | undefined,
): string {
  return `${d?.firstName ?? ''} ${d?.lastName ?? ''}`.trim();
}
