// docs/30 §3 rows 1, 5–7 — carrier create / update / upload schemas and the
// per-file document fields of the four attachment DTOs.

import { describe, expect, it } from 'vitest';

import {
  DOCUMENT_EXPIRY_NOT_ALLOWED,
  DOCUMENT_EXPIRY_REQUIRED,
} from '../src/domain/document-expiry';
import { FILL_MODE_OPTIONAL_KEYS } from '../src/domain/data-fill-mode';
import {
  CARRIER_REGISTRY_DETAILS_MAX,
  CARRIER_REGISTRY_DETAILS_NOT_ALLOWED,
  CARRIER_REGISTRY_DETAILS_REQUIRED,
  CARRIER_REGISTRY_KIND_MISMATCH_MESSAGE,
  CarrierAttachmentCategorySchema,
  CarrierDocumentsOverviewDtoSchema,
  CarrierDtoSchema,
  CarrierRegistryKindSchema,
  CreateCarrierObjectSchema,
  CreateCarrierSchema,
  UpdateCarrierSchema,
  UploadCarrierAttachmentSchema,
  carrierRegistryDetailsRefine,
} from '../src/schemas/carriers';
import { CreateCarrierFillModeSchema } from '../src/schemas/data-fill-mode';
import { UpdateAttachmentExpirySchema } from '../src/schemas/documents';
import { CreateDriverSchema, UpdateDriverSchema } from '../src/schemas/drivers';
import {
  CreateTrailerObjectSchema,
  UpdateTrailerObjectSchema,
  UpdateTrailerSchema,
} from '../src/schemas/trailers';
import {
  CreateVehicleObjectSchema,
  UpdateVehicleObjectSchema,
  UpdateVehicleSchema,
  VehicleAttachmentCategorySchema,
  VehicleDtoSchema,
} from '../src/schemas/vehicles';

const UUID = '11111111-1111-4111-8111-111111111111';

function baseCreate(overrides: Record<string, unknown> = {}) {
  return {
    login: 'trans-pol',
    email: 'biuro@trans-pol.pl',
    name: 'Trans-Pol',
    nip: '5250001009',
    contactPerson: 'Jan Nowak',
    phone: '+48 600 000 000',
    ordersEmail: 'zlecenia@trans-pol.pl',
    accountEur: 'PL61109010140000071219812874',
    insuranceValue: 300_000,
    companyAddress: 'ul. Prosta 1, 00-001 Warszawa',
    opiekunId: UUID,
    registryKind: 'ceidg',
    insuranceExpiresAt: '2027-03-31',
    ...overrides,
  };
}

function codesOf(r: { success: boolean; error?: { issues: unknown[] } }): unknown[] {
  if (r.success || !r.error) return [];
  return r.error.issues.map(
    (i) => (i as { params?: Record<string, unknown> }).params?.code,
  );
}

describe('CreateCarrierSchema', () => {
  it('accepts a complete body; cabotageDe defaults to false', () => {
    const r = CreateCarrierSchema.safeParse(baseCreate());
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.cabotageDe).toBe(false);
  });

  it('requires registryKind and the OCP expiry', () => {
    const { registryKind: _r, ...noKind } = baseCreate();
    expect(CreateCarrierSchema.safeParse(noKind).success).toBe(false);
    const { insuranceExpiresAt: _i, ...noDate } = baseCreate();
    expect(CreateCarrierSchema.safeParse(noDate).success).toBe(false);
  });

  it('refuses the removed carrier-level expiry columns (strict)', () => {
    expect(
      CreateCarrierSchema.safeParse(baseCreate({ insuranceExpiry: '2027-01-01' })).success,
    ).toBe(false);
    expect(
      CreateCarrierSchema.safeParse(baseCreate({ licenseExpiry: '2027-01-01' })).success,
    ).toBe(false);
  });

  it('cabotageDe ⇒ cabotageDeExpiresAt, with a business code', () => {
    const r = CreateCarrierSchema.safeParse(baseCreate({ cabotageDe: true }));
    expect(r.success).toBe(false);
    expect(codesOf(r)).toEqual([DOCUMENT_EXPIRY_REQUIRED]);
    expect(
      CreateCarrierSchema.safeParse(
        baseCreate({ cabotageDe: true, cabotageDeExpiresAt: '2027-06-30' }),
      ).success,
    ).toBe(true);
  });

  it('keeps an object variant for form composition (.passthrough())', () => {
    expect(
      CreateCarrierObjectSchema.passthrough().safeParse(baseCreate({ extra: 1 })).success,
    ).toBe(true);
  });
});

describe('UpdateCarrierSchema', () => {
  it('accepts the new document fields, all optional', () => {
    expect(UpdateCarrierSchema.safeParse({}).success).toBe(true);
    expect(
      UpdateCarrierSchema.safeParse({
        cabotageDe: true,
        registryKind: 'krs',
        insuranceExpiresAt: '2027-01-01',
        cabotageDeExpiresAt: '2027-01-01',
      }).success,
    ).toBe(true);
  });

  it('treats an empty registryKind part as not sent', () => {
    const r = UpdateCarrierSchema.safeParse({ registryKind: '' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.registryKind).toBeUndefined();
    expect(UpdateCarrierSchema.safeParse({ registryKind: 'regon' }).success).toBe(false);
  });

  it('refuses the removed expiry columns', () => {
    expect(UpdateCarrierSchema.safeParse({ insuranceExpiry: '2027-01-01' }).success).toBe(false);
  });
});

// ─── docs/40 — the foreign register (third kind) ─────────

const HRB = 'HRB 19445, Amtsgericht Frankfurt (Oder)';
const FOREIGN = { registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB };

/** Each issue as `path:code` (`params.code`, else the Zod issue code). */
function issuesOf(r: { success: boolean; error?: { issues: unknown[] } }): string[] {
  if (r.success || !r.error) return [];
  return r.error.issues.map((raw) => {
    const i = raw as { path: (string | number)[]; code: string; params?: { code?: string } };
    return `${i.path.join('.')}:${i.params?.code ?? i.code}`;
  });
}

describe('foreign register — create (strict and data-fill mode)', () => {
  const schemas = [
    ['strict', CreateCarrierSchema],
    ['data-fill mode', CreateCarrierFillModeSchema],
  ] as const;

  it.each(schemas)('%s: foreign + country + details is valid; details are trimmed', (_m, schema) => {
    const r = schema.safeParse(baseCreate({ ...FOREIGN, registryDetails: `  ${HRB}  ` }));
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data).toMatchObject({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB });
    }
  });

  it.each(schemas)('%s: foreign without them → 422 code on each missing field', (_m, schema) => {
    expect(issuesOf(schema.safeParse(baseCreate({ registryKind: 'foreign' })))).toEqual([
      `registryCountry:${CARRIER_REGISTRY_DETAILS_REQUIRED}`,
      `registryDetails:${CARRIER_REGISTRY_DETAILS_REQUIRED}`,
    ]);
    expect(
      issuesOf(schema.safeParse(baseCreate({ registryKind: 'foreign', registryCountry: 'DE' }))),
    ).toEqual([`registryDetails:${CARRIER_REGISTRY_DETAILS_REQUIRED}`]);
    // An empty part is «not sent» (the multipart coercion drops it anyway).
    expect(
      issuesOf(schema.safeParse(baseCreate({ ...FOREIGN, registryCountry: '' }))),
    ).toEqual([`registryCountry:${CARRIER_REGISTRY_DETAILS_REQUIRED}`]);
  });

  it.each(schemas)('%s: CEIDG / KRS with either field → 422 NOT_ALLOWED', (_m, schema) => {
    expect(issuesOf(schema.safeParse(baseCreate({ registryCountry: 'DE' })))).toEqual([
      `registryCountry:${CARRIER_REGISTRY_DETAILS_NOT_ALLOWED}`,
    ]);
    expect(
      issuesOf(schema.safeParse(baseCreate({ registryKind: 'krs', registryCountry: 'DE', registryDetails: HRB }))),
    ).toEqual([
      `registryCountry:${CARRIER_REGISTRY_DETAILS_NOT_ALLOWED}`,
      `registryDetails:${CARRIER_REGISTRY_DETAILS_NOT_ALLOWED}`,
    ]);
  });

  it('data-fill mode: no kind + details → NOT_ALLOWED; no kind and no details → fine', () => {
    const { registryKind: _k, ...noKind } = baseCreate();
    expect(issuesOf(CreateCarrierFillModeSchema.safeParse({ ...noKind, registryDetails: HRB }))).toEqual([
      `registryDetails:${CARRIER_REGISTRY_DETAILS_NOT_ALLOWED}`,
    ]);
    expect(CreateCarrierFillModeSchema.safeParse(noKind).success).toBe(true);
  });

  it.each([
    ['PL', 'custom'],
    ['de', 'invalid_string'],
    ['DEU', 'invalid_string'],
    ['D1', 'invalid_string'],
  ])('registryCountry %s is a 400 shape error (no business code)', (country, code) => {
    const r = CreateCarrierSchema.safeParse(baseCreate({ ...FOREIGN, registryCountry: country }));
    expect(issuesOf(r)).toEqual([`registryCountry:${code}`]);
  });

  it('accepts any other upper-case ISO-2 (the list is the web’s, not a rule): GR, CH, UA', () => {
    for (const country of ['GR', 'CH', 'UA']) {
      expect(CreateCarrierSchema.safeParse(baseCreate({ ...FOREIGN, registryCountry: country })).success).toBe(
        true,
      );
    }
  });

  it('registryDetails: 200 characters pass, 201 and whitespace-only fail (400)', () => {
    const ok = CreateCarrierSchema.safeParse(baseCreate({ ...FOREIGN, registryDetails: 'x'.repeat(200) }));
    expect(ok.success).toBe(true);
    expect(CARRIER_REGISTRY_DETAILS_MAX).toBe(200);
    expect(
      issuesOf(CreateCarrierSchema.safeParse(baseCreate({ ...FOREIGN, registryDetails: 'x'.repeat(201) }))),
    ).toEqual(['registryDetails:too_big']);
    expect(issuesOf(CreateCarrierSchema.safeParse(baseCreate({ ...FOREIGN, registryDetails: '   ' })))).toEqual([
      'registryDetails:too_small',
    ]);
  });

  it('the object variants keep the fields for form composition', () => {
    expect(Object.keys(CreateCarrierObjectSchema.shape)).toEqual(
      expect.arrayContaining(['registryCountry', 'registryDetails']),
    );
    expect(FILL_MODE_OPTIONAL_KEYS.carrier).toContain('registryKind');
    expect(FILL_MODE_OPTIONAL_KEYS.carrier).not.toContain('registryCountry');
    expect(FILL_MODE_OPTIONAL_KEYS.carrier).not.toContain('registryDetails');
  });

  it('the shared refine reads the same rule outside Zod objects', () => {
    const issues: unknown[] = [];
    const ctx = { addIssue: (i: unknown) => issues.push(i), path: [] } as never;
    carrierRegistryDetailsRefine({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB }, ctx);
    carrierRegistryDetailsRefine({ registryKind: 'ceidg' }, ctx);
    expect(issues).toEqual([]);
  });
});

describe('foreign register — update (shape only; the final-kind rule lives in the api)', () => {
  it('both fields optional, validated when given; blank / null read as not sent', () => {
    expect(UpdateCarrierSchema.safeParse({ registryKind: 'foreign' }).success).toBe(true);
    expect(UpdateCarrierSchema.safeParse({ registryDetails: HRB }).success).toBe(true);
    expect(UpdateCarrierSchema.safeParse({ registryCountry: 'AT', registryDetails: 'FN 123456a' }).success).toBe(
      true,
    );
    const blank = UpdateCarrierSchema.parse({ registryCountry: '', registryDetails: null });
    expect(blank.registryCountry).toBeUndefined();
    expect(blank.registryDetails).toBeUndefined();
  });

  it.each([
    [{ registryCountry: 'PL' }],
    [{ registryCountry: 'de' }],
    [{ registryDetails: 'x'.repeat(201) }],
    [{ registryDetails: ' \t ' }],
  ])('refuses %j', (body) => {
    expect(UpdateCarrierSchema.safeParse(body).success).toBe(false);
  });

  it('stays a plain object (the web edit form `.passthrough()`-es it)', () => {
    expect(UpdateCarrierSchema.passthrough().safeParse({ registryCountry: 'DE', x: 1 }).success).toBe(true);
  });
});

describe('UploadCarrierAttachmentSchema', () => {
  it('required category: missing date → DOCUMENT_EXPIRY_REQUIRED', () => {
    const r = UploadCarrierAttachmentSchema.safeParse({ category: 'insurance' });
    expect(codesOf(r)).toEqual([DOCUMENT_EXPIRY_REQUIRED]);
    const ok = UploadCarrierAttachmentSchema.parse({
      category: 'cabotage_de_insurance',
      expiresAt: '2027-05-01',
    });
    expect(ok).toEqual({ category: 'cabotage_de_insurance', expiresAt: '2027-05-01' });
  });

  it('optional category (other): blank → null', () => {
    expect(UploadCarrierAttachmentSchema.parse({ category: 'other', expiresAt: '' })).toEqual({
      category: 'other',
      expiresAt: null,
    });
  });

  it('none category (ceidg / krs): a date → DOCUMENT_EXPIRY_NOT_ALLOWED', () => {
    const r = UploadCarrierAttachmentSchema.safeParse({
      category: 'krs',
      expiresAt: '2027-05-01',
    });
    expect(codesOf(r)).toEqual([DOCUMENT_EXPIRY_NOT_ALLOWED]);
    expect(UploadCarrierAttachmentSchema.parse({ category: 'ceidg' }).expiresAt).toBeNull();
  });

  it('foreign register (docs/40): a category of its own, no date', () => {
    expect(CarrierAttachmentCategorySchema.options).toContain('foreign');
    expect(CarrierRegistryKindSchema.options).toEqual(['ceidg', 'krs', 'foreign']);
    expect(UploadCarrierAttachmentSchema.parse({ category: 'foreign' })).toEqual({
      category: 'foreign',
      expiresAt: null,
    });
    expect(
      codesOf(UploadCarrierAttachmentSchema.safeParse({ category: 'foreign', expiresAt: '2027-01-01' })),
    ).toEqual([DOCUMENT_EXPIRY_NOT_ALLOWED]);
  });

  it('the kind-mismatch message no longer names only CEIDG / KRS', () => {
    expect(CARRIER_REGISTRY_KIND_MISMATCH_MESSAGE).not.toContain('CEIDG');
  });
});

describe('UpdateAttachmentExpirySchema', () => {
  it('takes a date or null, nothing else', () => {
    expect(UpdateAttachmentExpirySchema.safeParse({ expiresAt: '2027-01-01' }).success).toBe(true);
    expect(UpdateAttachmentExpirySchema.safeParse({ expiresAt: null }).success).toBe(true);
    expect(UpdateAttachmentExpirySchema.safeParse({}).success).toBe(false);
    expect(
      UpdateAttachmentExpirySchema.safeParse({ expiresAt: '2027-01-01', status: 'approved' })
        .success,
    ).toBe(false);
  });
});

describe('fleet schemas — kabotaż removed, expiry parts (driver only)', () => {
  it('vehicle categories are gps + agreement only', () => {
    expect(VehicleAttachmentCategorySchema.options).toEqual(['gps', 'agreement']);
  });

  it('PATCH /vehicles refuses cabotageDe / cabotageFr', () => {
    expect(UpdateVehicleSchema.safeParse({ cabotageDe: true }).success).toBe(false);
    expect(UpdateVehicleSchema.safeParse({ cabotageFr: true }).success).toBe(false);
  });

  it('vehicle documents have no expiry parts since 2026-11-12 (the strict schemas refuse them; the api drops them first)', () => {
    for (const key of ['gpsExpiresAt', 'agreementExpiresAt']) {
      const r = UpdateVehicleSchema.safeParse({ [key]: '2027-01-01' });
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues).toEqual([
          expect.objectContaining({ code: 'unrecognized_keys', keys: [key] }),
        ]);
      }
      expect(Object.keys(CreateVehicleObjectSchema.shape)).not.toContain(key);
      expect(Object.keys(UpdateVehicleObjectSchema.shape)).not.toContain(key);
    }
  });

  it('VehicleDto has no kabotaż keys', () => {
    expect(Object.keys(VehicleDtoSchema.shape)).not.toContain('cabotageDe');
    expect(Object.keys(VehicleDtoSchema.shape)).not.toContain('cabotageFr');
  });

  it('the driver accepts its expiry part', () => {
    expect(UpdateDriverSchema.safeParse({ adrExpiresAt: '2027-01-01' }).success).toBe(true);
    expect(UpdateDriverSchema.safeParse({ adrExpiresAt: '1.1.2027' }).success).toBe(false);
    expect(Object.keys(CreateDriverSchema.innerType().shape)).toContain('adrExpiresAt');
  });

  it('certyfikat XL has no expiry part since 2026-11-23 (the strict schemas refuse it; the api drops it first)', () => {
    const r = UpdateTrailerSchema.safeParse({ certXlExpiresAt: '2027-01-01' });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues).toEqual([
        expect.objectContaining({ code: 'unrecognized_keys', keys: ['certXlExpiresAt'] }),
      ]);
    }
    expect(Object.keys(CreateTrailerObjectSchema.shape)).not.toContain('certXlExpiresAt');
    expect(Object.keys(UpdateTrailerObjectSchema.shape)).not.toContain('certXlExpiresAt');
  });
});

describe('response DTOs', () => {
  it('CarrierDto carries cabotageDe, registryKind, missingDocuments — not the old columns', () => {
    const keys = Object.keys(CarrierDtoSchema.shape);
    expect(keys).toEqual(expect.arrayContaining(['cabotageDe', 'registryKind', 'missingDocuments']));
    expect(keys).not.toContain('insuranceExpiry');
    expect(keys).not.toContain('licenseExpiry');
    expect(
      CarrierDtoSchema.shape.missingDocuments.safeParse(['insurance', 'registry_unset']).success,
    ).toBe(true);
    expect(CarrierDtoSchema.shape.missingDocuments.safeParse(['registry_foreign']).success).toBe(true);
  });

  it('CarrierDto and the overview carry registryCountry / registryDetails, nullable (docs/40)', () => {
    for (const shape of [CarrierDtoSchema.shape, CarrierDocumentsOverviewDtoSchema.shape]) {
      expect(shape.registryKind.safeParse('foreign').success).toBe(true);
      expect(shape.registryCountry.safeParse(null).success).toBe(true);
      expect(shape.registryCountry.safeParse('DE').success).toBe(true);
      expect(shape.registryDetails.safeParse(null).success).toBe(true);
      expect(shape.registryDetails.safeParse(HRB).success).toBe(true);
      expect(shape.registryCountry.safeParse(undefined).success).toBe(false);
    }
  });

  it('overview has no ADR block / vehicle kabotaż bucket and carries the fleet refs', () => {
    const keys = Object.keys(CarrierDocumentsOverviewDtoSchema.shape);
    expect(keys).not.toContain('vehicleAdr');
    expect(keys).toEqual(
      expect.arrayContaining(['registryKind', 'cabotageDe', 'missingDocuments', 'fleet']),
    );
    expect(
      Object.keys(CarrierDocumentsOverviewDtoSchema.shape.vehicleDocs.shape),
    ).toEqual(['gps', 'agreement']);
  });
});
