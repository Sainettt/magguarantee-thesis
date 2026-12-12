import { NotFoundException } from '@nestjs/common';

import type {
  CarrierAttachmentDto,
  CarrierDocumentsOverviewDto,
  CarrierDocVehicleEntry,
  CarrierRegistryKind,
} from '@magguarantee/shared';

import type { CarrierAttachmentsService } from './carrier-attachments.service';
import type {
  CarrierDocumentsRepository,
  CarrierDriverAttachmentRow,
  CarrierFleetRefRows,
  CarrierTrailerAttachmentRow,
  CarrierVehicleAttachmentRow,
} from './carrier-documents.repository';
import { CarrierDocumentsService } from './carrier-documents.service';
import type {
  CarrierApprovedDocument,
  CarriersRepository,
} from './carriers.repository';

const CARRIER_ID = 'c-1';
const NOW = new Date('2026-07-09T10:00:00.000Z');

/** Lifecycle columns of an approved file with no date (repo-row side). */
const APPROVED_ROW = {
  expiresAt: null,
  status: 'approved' as const,
  reviewedAt: null,
  rejectReason: null,
  uploadedBy: { id: 'u-op', login: 'op', name: 'Opiekun' },
};

/** The same, as the DTO renders it. */
const APPROVED_DTO = {
  expiresAt: null,
  status: 'approved' as const,
  reviewedAt: null,
  rejectReason: null,
  expirySeverity: null,
  uploadedBy: { id: 'u-op', login: 'op', name: 'Opiekun' },
};

/** Every vehicle-document entry across the category buckets. */
function allVehicleEntries(
  out: CarrierDocumentsOverviewDto,
): CarrierDocVehicleEntry[] {
  return [...out.vehicleDocs.gps, ...out.vehicleDocs.agreement];
}

function carrierDoc(
  overrides: Partial<CarrierAttachmentDto> = {},
): CarrierAttachmentDto {
  return {
    id: 'ca-1',
    carrierId: CARRIER_ID,
    category: 'insurance',
    fileName: 'ocp.pdf',
    mimeType: 'application/pdf',
    size: 1024,
    uploadedById: 'u-1',
    createdAt: NOW.toISOString(),
    ...APPROVED_DTO,
    ...overrides,
  };
}

function vehicleRow(
  overrides: Partial<CarrierVehicleAttachmentRow> = {},
): CarrierVehicleAttachmentRow {
  return {
    attachmentId: 'va-1',
    category: 'agreement',
    fileName: 'porozumienie.pdf',
    size: 2048,
    createdAt: NOW,
    ...APPROVED_ROW,
    vehicleId: 'v-1',
    registration: 'PL1234',
    sideNumber: '101',
    ...overrides,
  };
}

function trailerRow(
  overrides: Partial<CarrierTrailerAttachmentRow> = {},
): CarrierTrailerAttachmentRow {
  return {
    attachmentId: 'ta-1',
    category: 'cert_xl',
    fileName: 'xl.pdf',
    size: 512,
    createdAt: NOW,
    ...APPROVED_ROW,
    trailerId: 't-1',
    registration: 'PLTR01',
    ...overrides,
  };
}

function driverRow(
  overrides: Partial<CarrierDriverAttachmentRow> = {},
): CarrierDriverAttachmentRow {
  return {
    attachmentId: 'da-1',
    category: 'adr',
    fileName: 'swiadectwo.pdf',
    size: 256,
    createdAt: NOW,
    ...APPROVED_ROW,
    driverId: 'd-1',
    fullName: 'Jan Kowalski',
    ...overrides,
  };
}

interface Seed {
  carrierExists?: boolean;
  registryKind?: CarrierRegistryKind | null;
  cabotageDe?: boolean;
  approvedDocuments?: CarrierApprovedDocument[];
  carrierDocs?: CarrierAttachmentDto[];
  vehicleRows?: CarrierVehicleAttachmentRow[];
  trailerRows?: CarrierTrailerAttachmentRow[];
  driverRows?: CarrierDriverAttachmentRow[];
  fleet?: CarrierFleetRefRows;
}

function setup(seed: Seed = {}) {
  const {
    carrierExists = true,
    registryKind = 'ceidg',
    cabotageDe = false,
    approvedDocuments = [],
    carrierDocs = [],
    vehicleRows = [],
    trailerRows = [],
    driverRows = [],
    fleet = { vehicles: [], trailers: [], drivers: [] },
  } = seed;

  const carriers = {
    findById: jest.fn(async () =>
      carrierExists
        ? { id: CARRIER_ID, registryKind, cabotageDe, approvedDocuments }
        : null,
    ),
  } as unknown as CarriersRepository;

  const listVehicleAttachments = jest.fn(async () => vehicleRows);
  const listTrailerAttachments = jest.fn(async () => trailerRows);
  const listDriverAttachments = jest.fn(async () => driverRows);
  const listActiveFleet = jest.fn(async () => fleet);
  const documents = {
    listVehicleAttachments,
    listTrailerAttachments,
    listDriverAttachments,
    listActiveFleet,
  } as unknown as CarrierDocumentsRepository;

  const list = jest.fn(async () => carrierDocs);
  const carrierAttachments = { list } as unknown as CarrierAttachmentsService;

  const service = new CarrierDocumentsService(
    carriers,
    documents,
    carrierAttachments,
  );

  return {
    service,
    spies: {
      listVehicleAttachments,
      listTrailerAttachments,
      listDriverAttachments,
      listActiveFleet,
      listCarrierDocs: list,
    },
  };
}

const approvedDoc = (
  category: CarrierApprovedDocument['category'],
): CarrierApprovedDocument => ({
  category,
  status: 'approved',
  expiresAt: null,
  createdAt: NOW,
});

describe('CarrierDocumentsService.overview', () => {
  it('404 when the carrier does not exist (no group reads)', async () => {
    const { service, spies } = setup({ carrierExists: false });
    await expect(service.overview(CARRIER_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(spies.listCarrierDocs).not.toHaveBeenCalled();
    expect(spies.listVehicleAttachments).not.toHaveBeenCalled();
  });

  it('returns a stable empty grouping for a bare carrier — no ADR block, no vehicle kabotaż bucket', async () => {
    const { service } = setup();
    const out = await service.overview(CARRIER_ID);
    expect(out.carrierId).toBe(CARRIER_ID);
    expect(out.carrierDocs).toEqual([]);
    expect(out.vehicleDocs).toEqual({ gps: [], agreement: [] });
    expect(out).not.toHaveProperty('vehicleAdr');
    expect(out.trailerDocs).toEqual([]);
    expect(out.driverDocs).toEqual([]);
    expect(out.fleet).toEqual({ vehicles: [], trailers: [], drivers: [] });
  });

  it('carries registryKind, cabotageDe and the missing mandatory documents', async () => {
    const legacy = setup({ registryKind: null, cabotageDe: true });
    const out = await legacy.service.overview(CARRIER_ID);
    expect(out).toMatchObject({
      registryKind: null,
      cabotageDe: true,
      missingDocuments: ['insurance', 'registry_unset', 'cabotage_de_insurance'],
    });

    const complete = setup({
      registryKind: 'krs',
      approvedDocuments: [approvedDoc('insurance'), approvedDoc('krs')],
    });
    expect((await complete.service.overview(CARRIER_ID)).missingDocuments).toEqual([]);
  });

  it('passes through the carrier company documents from the attachments service', async () => {
    const docs = [
      carrierDoc({ id: 'ca-a', category: 'insurance' }),
      carrierDoc({ id: 'ca-b', category: 'cabotage_de_insurance' }),
      carrierDoc({ id: 'ca-c', category: 'ceidg' }),
    ];
    const { service } = setup({ carrierDocs: docs });
    const out = await service.overview(CARRIER_ID);
    expect(out.carrierDocs).toEqual(docs);
  });

  it('groups vehicle documents by category (gps / agreement only)', async () => {
    const { service } = setup({
      vehicleRows: [
        vehicleRow({ attachmentId: 'va-g1', category: 'gps' }),
        vehicleRow({ attachmentId: 'va-g2', category: 'gps', vehicleId: 'v-2' }),
        vehicleRow({ attachmentId: 'va-a', category: 'agreement' }),
      ],
    });
    const out = await service.overview(CARRIER_ID);
    expect(out.vehicleDocs.gps.map((e) => e.attachmentId)).toEqual(['va-g1', 'va-g2']);
    expect(out.vehicleDocs.agreement.map((e) => e.attachmentId)).toEqual(['va-a']);
  });

  it('carries the vehicle identity, the download id and the lifecycle fields on each entry', async () => {
    const { service } = setup({
      vehicleRows: [
        vehicleRow({
          attachmentId: 'va-x',
          vehicleId: 'v-42',
          registration: 'PL4242',
          sideNumber: '42',
          fileName: 'porozumienie-42.pdf',
          size: 4242,
        }),
      ],
    });
    const out = await service.overview(CARRIER_ID);
    expect(out.vehicleDocs.agreement[0]).toEqual({
      attachmentId: 'va-x',
      fileName: 'porozumienie-42.pdf',
      size: 4242,
      createdAt: NOW.toISOString(),
      ...APPROVED_DTO,
      vehicle: { id: 'v-42', registration: 'PL4242', sideNumber: '42' },
    });
  });

  it('lists pending / rejected files with the reason; only approved ones get a severity', async () => {
    const today = new Date();
    const twoDaysAgo = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 2),
    );
    const { service } = setup({
      trailerRows: [
        trailerRow({ attachmentId: 'ta-ok', expiresAt: twoDaysAgo }),
        trailerRow({ attachmentId: 'ta-p', status: 'pending', expiresAt: twoDaysAgo }),
        trailerRow({
          attachmentId: 'ta-r',
          status: 'rejected',
          rejectReason: 'Nieczytelny skan',
          reviewedAt: NOW,
        }),
      ],
    });
    const out = await service.overview(CARRIER_ID);
    const byId = Object.fromEntries(out.trailerDocs.map((e) => [e.attachmentId, e]));
    expect(byId['ta-ok']).toMatchObject({ status: 'approved', expirySeverity: 'expired' });
    expect(byId['ta-p']).toMatchObject({ status: 'pending', expirySeverity: null });
    expect(byId['ta-r']).toMatchObject({
      status: 'rejected',
      rejectReason: 'Nieczytelny skan',
      reviewedAt: NOW.toISOString(),
    });
  });

  it('requests both vehicle document categories', async () => {
    const { service, spies } = setup();
    await service.overview(CARRIER_ID);
    expect(spies.listVehicleAttachments).toHaveBeenCalledWith(CARRIER_ID, ['gps', 'agreement']);
  });

  it('maps trailer XL certificates with the trailer registration + download id', async () => {
    const { service } = setup({
      trailerRows: [trailerRow({ attachmentId: 'ta-9', trailerId: 't-9', registration: 'PLTR99' })],
    });
    const out = await service.overview(CARRIER_ID);
    expect(out.trailerDocs).toEqual([
      {
        attachmentId: 'ta-9',
        fileName: 'xl.pdf',
        size: 512,
        createdAt: NOW.toISOString(),
        ...APPROVED_DTO,
        trailerId: 't-9',
        registration: 'PLTR99',
      },
    ]);
  });

  it('maps driver ADR świadectwa with the driver full name + download id', async () => {
    const { service } = setup({
      driverRows: [driverRow({ attachmentId: 'da-7', driverId: 'd-7', fullName: 'Anna Nowak' })],
    });
    const out = await service.overview(CARRIER_ID);
    expect(out.driverDocs).toEqual([
      {
        attachmentId: 'da-7',
        fileName: 'swiadectwo.pdf',
        size: 256,
        createdAt: NOW.toISOString(),
        ...APPROVED_DTO,
        driverId: 'd-7',
        fullName: 'Anna Nowak',
      },
    ]);
  });

  it('returns the active fleet sorted alphabetically (Polish collation) for the upload picker', async () => {
    const { service } = setup({
      fleet: {
        vehicles: [
          // Side numbers in the OPPOSITE order of the plates: the picker stays
          // sorted by plate (docs/32 R5 — sort orders unchanged).
          { id: 'v-b', registration: 'WX2', sideNumber: '1' },
          { id: 'v-a', registration: 'PO1', sideNumber: '9' },
        ],
        trailers: [
          { id: 't-b', registration: 'TR9' },
          { id: 't-a', registration: 'TR1' },
        ],
        drivers: [
          { id: 'd-b', fullName: 'Łukasz Nowak' },
          { id: 'd-a', fullName: 'Lech Adamski' },
        ],
      },
    });
    const out = await service.overview(CARRIER_ID);
    expect(out.fleet.vehicles.map((v) => v.id)).toEqual(['v-a', 'v-b']);
    expect(out.fleet.trailers.map((t) => t.id)).toEqual(['t-a', 't-b']);
    expect(out.fleet.drivers.map((d) => d.id)).toEqual(['d-a', 'd-b']);
  });

  it('carries the side number on the picker vehicles (null when unset); trailers have none', async () => {
    const { service } = setup({
      fleet: {
        vehicles: [
          { id: 'v-a', registration: 'PO1', sideNumber: '117' },
          { id: 'v-b', registration: 'WX2', sideNumber: null },
        ],
        trailers: [{ id: 't-a', registration: 'TR1' }],
        drivers: [],
      },
    });
    const out = await service.overview(CARRIER_ID);
    expect(out.fleet.vehicles).toEqual([
      { id: 'v-a', registration: 'PO1', sideNumber: '117' },
      { id: 'v-b', registration: 'WX2', sideNumber: null },
    ]);
    expect(out.fleet.trailers).toEqual([{ id: 't-a', registration: 'TR1' }]);
  });
});

// docs/32 D5 (2026-11-05) — supersedes the 2026-07-07 przewoznik scrub of
// docs/14 B.5: the side number is part of the tractor's label (next to the
// plate — plate first since 2026-11-19) for the carrier too. The service takes no viewer any more (the answer is viewer-independent;
// the access spec checks the route hands it the carrier id only).
describe('CarrierDocumentsService.overview — the side number reaches every viewer (docs/32 D5)', () => {
  /** One file per category, on two vehicles that both have a side number. */
  const VEHICLE_ROWS = [
    vehicleRow({ attachmentId: 'va-g', category: 'gps', vehicleId: 'v-1', sideNumber: '101' }),
    vehicleRow({ attachmentId: 'va-a', category: 'agreement', vehicleId: 'v-2', sideNumber: '102' }),
  ];

  it('keeps the stored sideNumber on every vehicle ref, in every category', async () => {
    const { service } = setup({ vehicleRows: VEHICLE_ROWS });
    const out = await service.overview(CARRIER_ID);

    expect(allVehicleEntries(out).map((e) => [e.vehicle.id, e.vehicle.sideNumber])).toEqual([
      ['v-1', '101'],
      ['v-2', '102'],
    ]);
  });

  it('an unset sideNumber stays null', async () => {
    const { service } = setup({
      vehicleRows: [vehicleRow({ category: 'gps', sideNumber: null })],
    });
    const out = await service.overview(CARRIER_ID);
    expect(out.vehicleDocs.gps[0]?.vehicle.sideNumber).toBeNull();
  });
});
