import { Injectable, NotFoundException } from '@nestjs/common';

import {
  DOCUMENT_CATEGORIES,
  missingCarrierDocuments,
  type CarrierDocDriverEntry,
  type CarrierDocFleetRefs,
  type CarrierDocTrailerEntry,
  type CarrierDocVehicleDocs,
  type CarrierDocVehicleEntry,
  type CarrierDocumentsOverviewDto,
} from '@magguarantee/shared';

import { documentLifecycleToDto } from '../../common/attachments';
import { CarrierAttachmentsService } from './carrier-attachments.service';
import {
  CarrierDocumentsRepository,
  type CarrierDriverAttachmentRow,
  type CarrierFleetRefRows,
  type CarrierTrailerAttachmentRow,
  type CarrierVehicleAttachmentRow,
} from './carrier-documents.repository';
import { CarriersRepository, type CarrierRow } from './carriers.repository';

/**
 * Read-only aggregate for the "Dokumenty" tab
 * (`GET /carriers/:id/documents/overview`, docs/13-api-design.md#carriers,
 * docs/14 B.3–B.5c).
 *
 * Gathers EVERY live document tied to one carrier — any status, so the tab
 * can show pending / rejected files with their reason — grouped by owning
 * entity, plus the carrier's registry kind, kabotaż flag and missing mandatory
 * documents (the type cards' «Brak» chip) and its ACTIVE fleet (the entity
 * picker of the upload footer). Ownership scoping is enforced upstream by the
 * controller's `OpiekunOwnershipGuard` (admin sees all, opiekun only their own
 * carriers) and `CarrierOwnershipGuard` (a przewoznik holding the B6 grant only
 * his own carrier); here we only do the existence/404 backstop.
 *
 * The answer does not depend on the viewer. `Vehicle.sideNumber` reaches every
 * viewer — the carrier too — on the vehicle-document entries AND the fleet
 * refs (2026-11-05, docs/32 D5: the side number is part of the tractor's
 * label — next to the plate, which is primary since 2026-11-19; the former
 * przewoznik scrub of docs/14 B.5 is superseded).
 *
 * Downloads are NOT re-invented: each entry carries the ids the EXISTING
 * per-entity download route needs (see the DTO doc block in
 * `packages/shared/src/schemas/carriers.ts`).
 */
@Injectable()
export class CarrierDocumentsService {
  constructor(
    private readonly carriers: CarriersRepository,
    private readonly documents: CarrierDocumentsRepository,
    private readonly carrierAttachments: CarrierAttachmentsService,
  ) {}

  async overview(carrierId: string): Promise<CarrierDocumentsOverviewDto> {
    const carrier = await this._loadCarrier(carrierId);
    const now = new Date();

    const [carrierDocs, vehicleRows, trailerRows, driverRows, fleet] =
      await Promise.all([
        // The carrier's own company documents — reuse the existing service so
        // the DTO mapping (and soft-delete filtering) stays single-sourced.
        this.carrierAttachments.list(carrierId),
        this.documents.listVehicleAttachments(
          carrierId,
          DOCUMENT_CATEGORIES.vehicle,
        ),
        this.documents.listTrailerAttachments(carrierId),
        this.documents.listDriverAttachments(carrierId),
        this.documents.listActiveFleet(carrierId),
      ]);

    return {
      carrierId,
      registryKind: carrier.registryKind,
      registryCountry: carrier.registryCountry,
      registryDetails: carrier.registryDetails,
      cabotageDe: carrier.cabotageDe,
      missingDocuments: missingCarrierDocuments({
        registryKind: carrier.registryKind,
        cabotageDe: carrier.cabotageDe,
        files: carrier.approvedDocuments,
      }),
      carrierDocs,
      vehicleDocs: this._groupVehicleDocs(vehicleRows, now),
      trailerDocs: trailerRows.map((r) => toTrailerEntry(r, now)),
      driverDocs: driverRows.map((r) => toDriverEntry(r, now)),
      fleet: sortFleet(fleet),
    };
  }

  // ── internals ────────────────────────────────────────────

  private async _loadCarrier(carrierId: string): Promise<CarrierRow> {
    const carrier = await this.carriers.findById(carrierId);
    if (!carrier) throw new NotFoundException('Przewoźnik nie znaleziony');
    return carrier;
  }

  /**
   * Buckets the flat vehicle-attachment rows into the per-category map the UI
   * renders. Every category key is always present (empty array when the carrier
   * has no file in it) so the tab shows a stable set of sections.
   */
  private _groupVehicleDocs(
    rows: CarrierVehicleAttachmentRow[],
    now: Date,
  ): CarrierDocVehicleDocs {
    const grouped: CarrierDocVehicleDocs = { gps: [], agreement: [] };
    for (const row of rows) {
      grouped[row.category].push(toVehicleEntry(row, now));
    }
    return grouped;
  }
}

const POLISH_COLLATOR = new Intl.Collator('pl', { sensitivity: 'base' });

/**
 * Alphabetical fleet refs: plates, then «Imię Nazwisko» (docs/14 B.5b). The
 * vehicles stay sorted by PLATE — the label's primary half again since
 * 2026-11-19 (docs/32 R5 — sort orders unchanged).
 */
function sortFleet(fleet: CarrierFleetRefRows): CarrierDocFleetRefs {
  return {
    vehicles: [...fleet.vehicles].sort((a, b) =>
      POLISH_COLLATOR.compare(a.registration, b.registration),
    ),
    trailers: [...fleet.trailers].sort((a, b) =>
      POLISH_COLLATOR.compare(a.registration, b.registration),
    ),
    drivers: [...fleet.drivers].sort((a, b) =>
      POLISH_COLLATOR.compare(a.fullName, b.fullName),
    ),
  };
}

function toVehicleEntry(
  row: CarrierVehicleAttachmentRow,
  now: Date,
): CarrierDocVehicleEntry {
  return {
    attachmentId: row.attachmentId,
    fileName: row.fileName,
    size: row.size,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row, now),
    vehicle: {
      id: row.vehicleId,
      registration: row.registration,
      sideNumber: row.sideNumber,
    },
  };
}

function toTrailerEntry(
  row: CarrierTrailerAttachmentRow,
  now: Date,
): CarrierDocTrailerEntry {
  return {
    attachmentId: row.attachmentId,
    fileName: row.fileName,
    size: row.size,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row, now),
    trailerId: row.trailerId,
    registration: row.registration,
  };
}

function toDriverEntry(
  row: CarrierDriverAttachmentRow,
  now: Date,
): CarrierDocDriverEntry {
  return {
    attachmentId: row.attachmentId,
    fileName: row.fileName,
    size: row.size,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row, now),
    driverId: row.driverId,
    fullName: row.fullName,
  };
}
