import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  documentStatusForUploader,
  type DocumentStatus,
  type DriverAttachmentDto,
  type TrailerAttachmentDto,
  type UploadDriverAttachmentDto,
  type UploadTrailerAttachmentDto,
  type UploadVehicleAttachmentDto,
  type VehicleAttachmentDto,
} from '@magguarantee/shared';

import { parseExpiresAt, type UploadedFile } from '../../common/attachments';
import { AuditContext } from '../../common/audit';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { DriversService } from '../drivers/drivers.service';
import { TrailersService } from '../trailers/trailers.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import {
  CarrierFleetAttachmentsRepository,
  type FleetEntityKind,
} from './carrier-fleet-attachments.repository';

/** 404 copy per kind — the entity is unknown, deleted or not this carrier's. */
const NOT_FOUND: Readonly<Record<FleetEntityKind, string>> = {
  vehicle: 'Pojazd nie znaleziony',
  trailer: 'Naczepa nie znaleziona',
  driver: 'Kierowca nie znaleziony',
};

/**
 * Upload of ONE document into a vehicle / trailer / driver from the carrier
 * «Dokumenty» tab (docs/30 §3 row 10; docs/14 B.5b): `POST
 * /carriers/:id/{vehicles|trailers|drivers}/:entityId/attachments`.
 *
 * Scope is the route's two ownership guards on the carrier `:id`
 * (`OpiekunOwnershipGuard` — an opiekun only on his carriers;
 * `CarrierOwnershipGuard` — a przewoznik only on his own) PLUS the check
 * here that the entity is a live entity OF THAT carrier — the one thing the
 * kind's `attachFile` does not verify. Anything else → 404 (an id of another
 * carrier is indistinguishable from an unknown one).
 *
 * The kind's own `attachFile` stores the file (MIME / size check, MinIO put →
 * row insert with compensation); here: the expiry of a trailer / driver file
 * by its category's rule (`parseExpiresAt`, 422 — the certyfikat XL takes no
 * date since 2026-11-23, the ADR one requires it) and the status from the
 * uploader's role — a przewoznik's file waits as `pending`, staff files are
 * `approved` (docs/30 §3 row 3). A vehicle file has no expiry since
 * 2026-11-12. An approved certyfikat XL also turns its trailer «nieważny» into
 * «ważny» (`TrailersService.attachFile`).
 */
@Injectable()
export class CarrierFleetAttachmentsService {
  constructor(
    private readonly repo: CarrierFleetAttachmentsRepository,
    private readonly vehicles: VehiclesService,
    private readonly trailers: TrailersService,
    private readonly drivers: DriversService,
  ) {}

  async uploadToVehicle(
    user: AuthUser,
    carrierId: string,
    vehicleId: string,
    input: UploadVehicleAttachmentDto,
    file: UploadedFile | undefined,
  ): Promise<VehicleAttachmentDto> {
    const upload = await this._prepare(user, carrierId, 'vehicle', vehicleId, input.category, file);
    // No expiry: umowa GPS / porozumienie have none (DOCUMENT_EXPIRY_RULE.vehicle).
    return this.vehicles.attachFile(vehicleId, input.category, upload.file, upload.provenance);
  }

  async uploadToTrailer(
    user: AuthUser,
    carrierId: string,
    trailerId: string,
    input: UploadTrailerAttachmentDto,
    file: UploadedFile | undefined,
  ): Promise<TrailerAttachmentDto> {
    const upload = await this._prepare(user, carrierId, 'trailer', trailerId, input.category, file);
    return this.trailers.attachFile(trailerId, input.category, upload.file, {
      ...upload.provenance,
      expiresAt: parseExpiresAt('trailer', input.category, input.expiresAt),
    });
  }

  async uploadToDriver(
    user: AuthUser,
    carrierId: string,
    driverId: string,
    input: UploadDriverAttachmentDto,
    file: UploadedFile | undefined,
  ): Promise<DriverAttachmentDto> {
    const upload = await this._prepare(user, carrierId, 'driver', driverId, input.category, file);
    return this.drivers.attachFile(driverId, input.category, upload.file, {
      ...upload.provenance,
      expiresAt: parseExpiresAt('driver', input.category, input.expiresAt),
    });
  }

  // ── internals ────────────────────────────────────────────

  /**
   * The common half of the three uploads: the entity belongs to the carrier
   * (404 first, like `CarrierAttachmentsService.upload`), the file part is
   * present (400), the audit metadata, the provenance.
   */
  private async _prepare(
    user: AuthUser,
    carrierId: string,
    kind: FleetEntityKind,
    entityId: string,
    category: string,
    file: UploadedFile | undefined,
  ): Promise<{
    file: UploadedFile;
    provenance: { status: DocumentStatus; uploadedById: string };
  }> {
    if (!(await this.repo.belongsToCarrier(kind, entityId, carrierId))) {
      throw new NotFoundException(NOT_FOUND[kind]);
    }
    if (!file) throw new BadRequestException('Brak pliku w żądaniu (pole „file”)');
    AuditContext.setMetadata({ kind, entityId, category });
    return {
      file,
      provenance: {
        status: documentStatusForUploader(user.role),
        uploadedById: user.sub,
      },
    };
  }
}
