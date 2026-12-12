// docs/14 B.9 tests (4)–(6) and §19.8: the four groups without ADR, the
// registry card by `registryKind` (CEIDG / KRS / foreign — §19.18), the one
// chip of a card in B.4a priority, no «Ważny do» for the registers, the
// active-fleet entity picker.

import { describe, expect, it } from 'vitest';
import type {
  CarrierAttachmentDto,
  CarrierDocDriverEntry,
  CarrierDocumentsOverviewDto,
  CarrierDocVehicleEntry,
} from '@magguarantee/shared';

import {
  allDocumentTypes,
  buildDocumentGroups,
  documentTypeChip,
  fleetEntityOptions,
  sheetColumnIds,
  type DocumentType,
} from './carrierDocumentsModel';

const CARRIER = '00000000-0000-4000-8000-0000000000c1';
const V1 = '00000000-0000-4000-8000-0000000000a1';
const V2 = '00000000-0000-4000-8000-0000000000b2';

// 2026-11-02 12:00 Warsaw.
const NOW = new Date('2026-11-02T11:00:00.000Z');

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

function vehicleDoc(vehicleId: string, over: Partial<CarrierDocVehicleEntry> = {}): CarrierDocVehicleEntry {
  return {
    attachmentId: nextId(),
    fileName: 'umowa.pdf',
    size: 1,
    createdAt: '2026-10-01T10:00:00.000Z',
    ...lifecycle,
    vehicle: { id: vehicleId, registration: `WX ${vehicleId.slice(-2)}`, sideNumber: null },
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

function typeOf(data: CarrierDocumentsOverviewDto, key: string): DocumentType {
  const found = allDocumentTypes(buildDocumentGroups(data)).find((ty) => ty.key === key);
  if (!found) throw new Error(`no type ${key}`);
  return found;
}

describe('buildDocumentGroups (B.3)', () => {
  it('four groups in fixed order — no ADR group', () => {
    expect(buildDocumentGroups(overview()).map((g) => g.id)).toEqual([
      'company',
      'vehicles',
      'trailers',
      'drivers',
    ]);
  });

  it('company cards: OCP · Licencja · KREPTD · the registry of its kind · kabotaż DE · Inne', () => {
    const keysOf = (data: CarrierDocumentsOverviewDto) =>
      buildDocumentGroups(data)[0]!.items.map((i) => (i.kind === 'type' ? i.type.key : i.kind));
    expect(keysOf(overview())).toEqual([
      'company:insurance',
      'company:license',
      'company:kreptd',
      'company:ceidg',
      'company:cabotage_de_insurance',
      'company:other',
    ]);
    expect(keysOf(overview({ registryKind: 'krs' }))[3]).toBe('company:krs');
    expect(keysOf(overview({ registryKind: 'foreign' }))[3]).toBe('company:foreign');
  });

  it('a foreign carrier: the «Rejestr zagraniczny» card carries the country and the line (§19.18.4)', () => {
    const data = overview({
      registryKind: 'foreign',
      registryCountry: 'DE',
      registryDetails: 'HRB 19445, Amtsgericht Frankfurt (Oder)',
      carrierDocs: [
        carrierDoc({ category: 'foreign', fileName: 'gewerbe.pdf', expiresAt: '2027-01-01' }),
      ],
    });
    const card = typeOf(data, 'company:foreign');
    expect(card.titleKey).toBe('category.foreign');
    expect(card.registryForeign).toEqual({
      country: 'DE',
      details: 'HRB 19445, Amtsgericht Frankfurt (Oder)',
    });
    expect(card.files.map((f) => f.fileName)).toEqual(['gewerbe.pdf']);
    // Rule `none`: no date, no countdown, no «Ważny do» column — even for a leftover date.
    expect(card.rule).toBe('none');
    expect(card.files[0]?.expiresAt).toBeNull();
    expect(card.countdownEnabled).toBe(false);
    expect(sheetColumnIds(card)).not.toContain('expiresAt');
    // Only the foreign card carries the line; the other company cards do not.
    expect(typeOf(data, 'company:insurance').registryForeign).toBeNull();
    expect(typeOf(overview(), 'company:ceidg').registryForeign).toBeNull();
    expect(allDocumentTypes(buildDocumentGroups(data)).map((ty) => ty.key)).not.toContain('company:ceidg');
  });

  it('`registryKind = null` → a «brak» slot, not a clickable type', () => {
    const company = buildDocumentGroups(overview({ registryKind: null }))[0]!;
    expect(company.items[3]).toEqual({ kind: 'registryUnset' });
    expect(allDocumentTypes([company]).map((ty) => ty.key)).not.toContain('company:ceidg');
    expect(allDocumentTypes([company]).map((ty) => ty.key)).not.toContain('company:krs');
  });

  it('vehicles carry only GPS and Porozumienie — no kabotaż on the tractor', () => {
    const vehicles = buildDocumentGroups(overview())[1]!;
    expect(vehicles.items.map((i) => (i.kind === 'type' ? i.type.key : i.kind))).toEqual([
      'vehicle:gps',
      'vehicle:agreement',
    ]);
  });

  it('files are newest first and count distinct entities', () => {
    const gps = typeOf(
      overview({
        vehicleDocs: {
          gps: [
            vehicleDoc(V1, { fileName: 'old.pdf', createdAt: '2026-01-01T00:00:00.000Z' }),
            vehicleDoc(V1, { fileName: 'new.pdf', createdAt: '2026-09-01T00:00:00.000Z' }),
            vehicleDoc(V2, { fileName: 'mid.pdf', createdAt: '2026-05-01T00:00:00.000Z' }),
          ],
          agreement: [],
        },
      }),
      'vehicle:gps',
    );
    expect(gps.files.map((f) => f.fileName)).toEqual(['new.pdf', 'mid.pdf', 'old.pdf']);
    expect(gps.entityCount).toBe(2);
  });
});

describe('documentTypeChip (B.4a)', () => {
  const soon = carrierDoc({ expiresAt: '2026-11-05', expirySeverity: 'warning' });

  it('1 › countdown beats pending, missing and count', () => {
    const ty = typeOf(
      overview({
        missingDocuments: ['insurance'],
        carrierDocs: [soon, carrierDoc({ status: 'pending', expiresAt: '2027-01-01' })],
      }),
      'company:insurance',
    );
    expect(documentTypeChip(ty, NOW)).toEqual({ kind: 'countdown', severity: 'warning', daysToExpiry: 3 });
  });

  it('2 › pending beats missing («Oczekuje», not a reproach)', () => {
    const ty = typeOf(
      overview({
        missingDocuments: ['insurance'],
        carrierDocs: [carrierDoc({ status: 'pending', expiresAt: '2026-11-03' })],
      }),
      'company:insurance',
    );
    expect(documentTypeChip(ty, NOW)).toEqual({ kind: 'pending', count: 1 });
  });

  it('3 › missing from `missingDocuments`; a rejected file does not close it', () => {
    const ty = typeOf(
      overview({
        missingDocuments: ['insurance'],
        carrierDocs: [carrierDoc({ status: 'rejected', rejectReason: 'nieczytelny' })],
      }),
      'company:insurance',
    );
    expect(documentTypeChip(ty, NOW)).toEqual({ kind: 'missing' });
  });

  it('3 › the registry card of the chosen kind and kabotaż while ticked', () => {
    expect(
      documentTypeChip(typeOf(overview({ missingDocuments: ['registry_ceidg'] }), 'company:ceidg'), NOW),
    ).toEqual({ kind: 'missing' });
    expect(
      documentTypeChip(
        typeOf(overview({ registryKind: 'krs', missingDocuments: ['registry_krs'] }), 'company:krs'),
        NOW,
      ),
    ).toEqual({ kind: 'missing' });
    expect(
      documentTypeChip(
        typeOf(
          overview({
            registryKind: 'foreign',
            registryCountry: 'DE',
            registryDetails: 'HRB 1',
            missingDocuments: ['registry_foreign'],
          }),
          'company:foreign',
        ),
        NOW,
      ),
    ).toEqual({ kind: 'missing' });
    // Another kind's code never marks this card.
    expect(
      documentTypeChip(
        typeOf(overview({ registryKind: 'foreign', missingDocuments: ['registry_ceidg'] }), 'company:foreign'),
        NOW,
      ),
    ).toBeNull();
    expect(
      documentTypeChip(
        typeOf(
          overview({ cabotageDe: true, missingDocuments: ['cabotage_de_insurance'] }),
          'company:cabotage_de_insurance',
        ),
        NOW,
      ),
    ).toEqual({ kind: 'missing' });
  });

  it('4 › neutral count; 5 › nothing', () => {
    expect(
      documentTypeChip(typeOf(overview({ carrierDocs: [carrierDoc({ category: 'license', expiresAt: '2028-01-01' })] }), 'company:license'), NOW),
    ).toEqual({ kind: 'count', count: 1 });
    expect(documentTypeChip(typeOf(overview(), 'company:kreptd'), NOW)).toBeNull();
  });

  it('the countdown reads the EFFECTIVE file: an old expired OCP next to a valid one is silent', () => {
    const ty = typeOf(
      overview({
        carrierDocs: [
          carrierDoc({ expiresAt: '2026-10-01', expirySeverity: 'expired' }),
          carrierDoc({ expiresAt: '2027-10-01', expirySeverity: null }),
        ],
      }),
      'company:insurance',
    );
    expect(documentTypeChip(ty, NOW)).toEqual({ kind: 'count', count: 2 });
  });

  it('the nearest alerting date across the entities of a fleet type', () => {
    const ty = typeOf(
      overview({
        driverDocs: [
          driverDoc(V1, { expiresAt: '2026-11-08', expirySeverity: 'upcoming' }),
          driverDoc(V2, { expiresAt: '2026-10-30', expirySeverity: 'expired' }),
        ],
      }),
      'driver:adr',
    );
    expect(documentTypeChip(ty, NOW)).toEqual({ kind: 'countdown', severity: 'expired', daysToExpiry: -3 });
  });

  it('umowa GPS / porozumienie never count down — no date since 2026-11-12, even for a leftover one', () => {
    for (const category of ['gps', 'agreement'] as const) {
      const ty = typeOf(
        overview({
          vehicleDocs: {
            gps: [],
            agreement: [],
            [category]: [
              vehicleDoc(V1, { expiresAt: '2026-11-03', expirySeverity: 'critical' }),
              vehicleDoc(V2, { expiresAt: '2026-10-30', expirySeverity: 'expired' }),
            ],
          },
        }),
        `vehicle:${category}`,
      );
      expect(ty.rule).toBe('none');
      expect(ty.countdownEnabled).toBe(false);
      expect(ty.files.map((f) => [f.expiresAt, f.expirySeverity])).toEqual([
        [null, null],
        [null, null],
      ]);
      expect(documentTypeChip(ty, NOW)).toEqual({ kind: 'count', count: 2 });
    }
  });

  it('kabotaż of a carrier with the flag off never counts down (the alerts skip it too)', () => {
    const ty = typeOf(
      overview({
        cabotageDe: false,
        carrierDocs: [
          carrierDoc({ category: 'cabotage_de_insurance', expiresAt: '2026-11-03', expirySeverity: 'warning' }),
        ],
      }),
      'company:cabotage_de_insurance',
    );
    expect(documentTypeChip(ty, NOW)).toEqual({ kind: 'count', count: 1 });
  });
});

describe('sheetColumnIds (B.5)', () => {
  it('no «Ważny do» for CEIDG / KRS, no owner column for company types, no «Rozmiar»', () => {
    const data = overview();
    expect(sheetColumnIds(typeOf(data, 'company:ceidg'))).toEqual(['fileName', 'status', 'createdAt', 'actions']);
    expect(sheetColumnIds(typeOf(overview({ registryKind: 'krs' }), 'company:krs'))).not.toContain('expiresAt');
    expect(sheetColumnIds(typeOf(data, 'company:other'))).toEqual([
      'fileName',
      'expiresAt',
      'status',
      'createdAt',
      'actions',
    ]);
    expect(sheetColumnIds(typeOf(data, 'driver:adr'))).toEqual([
      'entity',
      'fileName',
      'expiresAt',
      'status',
      'createdAt',
      'actions',
    ]);
  });

  it('no «Ważny do» for umowa GPS / porozumienie (no date since 2026-11-12)', () => {
    const data = overview();
    for (const key of ['vehicle:gps', 'vehicle:agreement']) {
      expect(sheetColumnIds(typeOf(data, key))).toEqual(['entity', 'fileName', 'status', 'createdAt', 'actions']);
    }
  });
});

describe('fleetEntityOptions (B.5b)', () => {
  const fleet = {
    vehicles: [{ id: V1, registration: 'WX 11113', sideNumber: null }],
    trailers: [{ id: V2, registration: 'WX 2222N' }],
    drivers: [{ id: CARRIER, fullName: 'Jan Nowak' }],
  };

  // docs/41 stage 5a — `<SearchSelect>` options: the numbers ride as
  // space-less keywords (§26.7), the rich tractor line comes from the caller.
  it('the picker lists the active fleet by plate / name; company has none', () => {
    expect(fleetEntityOptions(fleet, 'vehicle')).toEqual([
      { value: V1, label: 'WX 11113', keywords: ['WX11113'] },
    ]);
    expect(fleetEntityOptions(fleet, 'trailer')).toEqual([
      { value: V2, label: 'WX 2222N', keywords: ['WX2222N'] },
    ]);
    expect(fleetEntityOptions(fleet, 'driver')).toEqual([{ value: CARRIER, label: 'Jan Nowak' }]);
    expect(fleetEntityOptions(fleet, 'company')).toEqual([]);
  });

  it('a tractor with a side number reads «plate · side»; a trailer keeps its plate', () => {
    const withSide = { ...fleet, vehicles: [{ id: V1, registration: 'WX 11113', sideNumber: '117' }] };
    expect(fleetEntityOptions(withSide, 'vehicle')).toEqual([
      { value: V1, label: 'WX 11113 · 117', keywords: ['WX11113', '117'] },
    ]);
    expect(fleetEntityOptions(withSide, 'trailer')[0]?.label).toBe('WX 2222N');
  });

  it('the rich tractor line is the caller\'s, built from plate + side number', () => {
    const withSide = { ...fleet, vehicles: [{ id: V1, registration: 'WX 11113', sideNumber: '117' }] };
    const [option] = fleetEntityOptions(withSide, 'vehicle', (v) => `rich:${v.plateNumber}/${v.sideNumber}`);
    expect(option?.render).toBe('rich:WX 11113/117');
    expect(fleetEntityOptions(withSide, 'trailer', () => 'x')[0]).not.toHaveProperty('render');
  });
});

describe('Sheet rows — the entity side number (docs/32)', () => {
  it('a vehicle file carries the side number; company / trailer / driver files never do', () => {
    const data = overview({
      carrierDocs: [carrierDoc({ category: 'insurance' })],
      vehicleDocs: {
        gps: [
          vehicleDoc(V1, {
            vehicle: { id: V1, registration: 'WX 11113', sideNumber: '117' },
          }),
        ],
        agreement: [],
      },
    });
    const gps = typeOf(data, 'vehicle:gps');
    expect(gps.files.map((f) => [f.entityLabel, f.entitySideNumber])).toEqual([['WX 11113', '117']]);
    const insurance = typeOf(data, 'company:insurance');
    expect(insurance.files.map((f) => f.entitySideNumber)).toEqual([null]);
  });
});
