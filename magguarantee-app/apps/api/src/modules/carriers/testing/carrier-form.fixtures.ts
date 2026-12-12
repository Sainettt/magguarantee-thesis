// Test fixtures shared by the carriers service specs — the multipart carrier
// form (docs/30 §5) and the fleet's GPS link (docs/31 §3 п. 28, carrier
// soft-delete). Not imported by production code.

import type { UploadedFile } from '../../../common/attachments';
import type { GpsDevicesRepository } from '../../gps-devices/gps-devices.repository';
import { InMemoryGpsDevicesRepository } from '../../gps-devices/testing/in-memory-gps-devices.repository';
import { VehicleGpsLinkService } from '../../gps-devices/vehicle-gps-link.service';
import type {
  CarrierAttachmentsService,
  CarrierFileToStore,
  StagedCarrierFile,
} from '../carrier-attachments.service';
import type { CarrierFormFiles } from '../carrier-form-files';

/** A valid in-memory PDF of the carrier form. */
export function pdfFile(name: string, fieldname = 'file'): UploadedFile {
  return {
    fieldname,
    originalname: name,
    mimetype: 'application/pdf',
    size: 1024,
    buffer: Buffer.from('pdf-bytes'),
  };
}

/** The document scalars a valid create body carries (CEIDG, no kabotaż). */
export const DOCS = {
  registryKind: 'ceidg' as const,
  insuranceExpiresAt: '2027-03-31',
  cabotageDe: false,
};

/** The two mandatory files of a create without kabotaż. */
export const FILES: CarrierFormFiles = {
  insurance: pdfFile('ocp.pdf', 'insurance'),
  registry: pdfFile('ceidg.pdf', 'registry'),
};

/** jest double of the staging surface `CarriersService` uses. */
export interface CarrierFilesFake {
  stageFiles: jest.Mock<Promise<StagedCarrierFile[]>, [string, readonly CarrierFileToStore[]]>;
  insertStaged: jest.Mock;
  discardStaged: jest.Mock;
  softDeleteCategories: jest.Mock;
  /** docs/39 §4.1 — the after-commit MinIO cleanup of «Usuń trwale». */
  removeStoredObjects: jest.Mock<Promise<number>, [readonly string[], { carrierId: string }]>;
}

/**
 * The real `VehicleGpsLinkService` over the in-memory registry (empty by
 * default — a carrier soft-delete then releases nothing).
 */
export function makeGpsLink(
  repo: InMemoryGpsDevicesRepository = new InMemoryGpsDevicesRepository(),
): VehicleGpsLinkService {
  return new VehicleGpsLinkService(repo as unknown as GpsDevicesRepository);
}

export function makeCarrierFiles(): CarrierAttachmentsService & CarrierFilesFake {
  const fake: CarrierFilesFake = {
    stageFiles: jest.fn(async (carrierId: string, files: readonly CarrierFileToStore[]) =>
      files.map((f, i) => ({
        ...f,
        storageKey: `carriers/${carrierId}/${f.category}/staged-${i}.pdf`,
      })),
    ),
    insertStaged: jest.fn(async () => undefined),
    discardStaged: jest.fn(async () => undefined),
    softDeleteCategories: jest.fn(async () => 1),
    removeStoredObjects: jest.fn(async (keys: readonly string[], _context: { carrierId: string }) => keys.length),
  };
  return fake as unknown as CarrierAttachmentsService & CarrierFilesFake;
}
