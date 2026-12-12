// docs/14 §27.5.1 п. 7 (docs/42 stage 5) — the documents item of the carrier
// «Start» counts on the threshold of the «Dokumenty» chip: the effective
// approved file per owner with an alert severity, over the types that show a
// countdown — split into already expired and expiring.

import { describe, expect, it } from 'vitest';
import type {
  CarrierAttachmentDto,
  CarrierDocDriverEntry,
  CarrierDocumentsOverviewDto,
  CarrierDocVehicleEntry,
} from '@magguarantee/shared';

import { countAlertingDocuments } from './carrierDocumentsExpiry';
import { allDocumentTypes, buildDocumentGroups, documentTypeChip } from './carrierDocumentsModel';

const CARRIER = '00000000-0000-4000-8000-0000000000c1';
const D1 = '00000000-0000-4000-8000-0000000000d1';
const D2 = '00000000-0000-4000-8000-0000000000d2';
const V1 = '00000000-0000-4000-8000-0000000000a1';

let seq = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

const lifecycle = {
  expiresAt: null,
  status: 'approved' as const,
  reviewedAt: null,
  rejectReason: null,
  expirySeverity: null,
  uploadedBy: null,
};

function carrierDoc(over: Partial<CarrierAttachmentDto>): CarrierAttachmentDto {
  return {
    id: nextId(),
    carrierId: CARRIER,
    category: 'insurance',
    fileName: 'f.pdf',
    mimeType: 'application/pdf',
    size: 1,
    uploadedById: null,
    createdAt: '2026-10-01T10:00:00.000Z',
    ...lifecycle,
    ...over,
  };
}

function driverDoc(driverId: string, over: Partial<CarrierDocDriverEntry> = {}): CarrierDocDriverEntry {
  return {
    attachmentId: nextId(),
    fileName: 'adr.pdf',
    size: 1,
    createdAt: '2026-10-01T10:00:00.000Z',
    ...lifecycle,
    driverId,
    fullName: `Kierowca ${driverId.slice(-2)}`,
    ...over,
  };
}

function vehicleDoc(vehicleId: string, over: Partial<CarrierDocVehicleEntry> = {}): CarrierDocVehicleEntry {
  return {
    attachmentId: nextId(),
    fileName: 'umowa.pdf',
    size: 1,
    createdAt: '2026-10-01T10:00:00.000Z',
    ...lifecycle,
    vehicle: { id: vehicleId, registration: 'WX 1', sideNumber: null },
    ...over,
  };
}

function overview(over: Partial<CarrierDocumentsOverviewDto> = {}): CarrierDocumentsOverviewDto {
  return {
    carrierId: CARRIER,
    registryKind: 'ceidg',
    registryCountry: null,
    registryDetails: null,
    cabotageDe: false,
    missingDocuments: [],
    carrierDocs: [],
    vehicleDocs: { gps: [], agreement: [] },
    trailerDocs: [],
    driverDocs: [],
    fleet: { vehicles: [], trailers: [], drivers: [] },
    ...over,
  };
}

const expired = { expiresAt: '2026-11-01', expirySeverity: 'expired' as const };
const soon = { expiresAt: '2026-12-20', expirySeverity: 'warning' as const };

describe('countAlertingDocuments', () => {
  it('nothing alerts — zero and zero', () => {
    expect(countAlertingDocuments(overview())).toEqual({ expired: 0, expiring: 0 });
    expect(
      countAlertingDocuments(overview({ carrierDocs: [carrierDoc({ expiresAt: '2028-01-01' })] })),
    ).toEqual({ expired: 0, expiring: 0 });
  });

  it('expired and expiring apart — every non-`expired` severity is «expiring»', () => {
    const data = overview({
      carrierDocs: [
        carrierDoc({ category: 'insurance', ...expired }),
        carrierDoc({ category: 'license', ...soon }),
        carrierDoc({ category: 'kreptd', expiresAt: '2026-12-11', expirySeverity: 'critical' }),
        carrierDoc({ category: 'other', expiresAt: '2027-01-30', expirySeverity: 'upcoming' }),
      ],
    });
    expect(countAlertingDocuments(data)).toEqual({ expired: 1, expiring: 3 });
  });

  it('one per owner — the effective file: a new valid OCP hides the old expired one', () => {
    const data = overview({
      carrierDocs: [
        carrierDoc({ category: 'insurance', ...expired }),
        carrierDoc({ category: 'insurance', expiresAt: '2028-01-01' }),
      ],
    });
    expect(countAlertingDocuments(data)).toEqual({ expired: 0, expiring: 0 });
  });

  it('each driver is an owner of his own ADR', () => {
    const data = overview({
      driverDocs: [driverDoc(D1, expired), driverDoc(D2, soon), driverDoc(D2, { ...soon, expiresAt: '2026-12-15' })],
    });
    expect(countAlertingDocuments(data)).toEqual({ expired: 1, expiring: 1 });
  });

  it('only approved files count — a pending one never alerts', () => {
    const data = overview({
      carrierDocs: [carrierDoc({ category: 'insurance', status: 'pending', ...expired })],
    });
    expect(countAlertingDocuments(data)).toEqual({ expired: 0, expiring: 0 });
  });

  it('no countdown, no count: kabotaż DE when the carrier has none, the undated types', () => {
    const data = overview({
      cabotageDe: false,
      carrierDocs: [carrierDoc({ category: 'cabotage_de_insurance', ...expired })],
      vehicleDocs: { gps: [vehicleDoc(V1, expired)], agreement: [vehicleDoc(V1, soon)] },
    });
    expect(countAlertingDocuments(data)).toEqual({ expired: 0, expiring: 0 });
    expect(countAlertingDocuments({ ...data, cabotageDe: true })).toEqual({ expired: 1, expiring: 0 });
  });

  it('the same threshold as the «Dokumenty» chip: a type counts iff its chip is a countdown', () => {
    const data = overview({
      cabotageDe: true,
      carrierDocs: [
        carrierDoc({ category: 'insurance', ...expired }),
        carrierDoc({ category: 'license', status: 'pending', ...soon }),
        carrierDoc({ category: 'cabotage_de_insurance', ...soon }),
      ],
      driverDocs: [driverDoc(D1, soon)],
    });
    const countdownTypes = allDocumentTypes(buildDocumentGroups(data)).filter(
      (type) => documentTypeChip(type)?.kind === 'countdown',
    );
    expect(countdownTypes.map((type) => type.key)).toEqual([
      'company:insurance',
      'company:cabotage_de_insurance',
      'driver:adr',
    ]);
    const { expired: e, expiring: s } = countAlertingDocuments(data);
    expect(e + s).toBe(countdownTypes.length);
  });
});
