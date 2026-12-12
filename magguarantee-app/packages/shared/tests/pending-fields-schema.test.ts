// docs/36 stage 1 — the schema side of «Do uzupełnienia»: placeholder e-mails
// refused by the carrier forms, `pendingFields` read-only on every create /
// update body, response DTO defaults, the `pendingData` attention reason and
// the claim 422 code.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { placeholderEmailFor } from '../src/domain/pending-fields';
import {
  CarrierDtoSchema,
  CarrierPendingFleetSchema,
  CarrierWithTemporaryPasswordSchema,
  CreateCarrierObjectSchema,
  CreateCarrierSchema,
  UpdateCarrierSchema,
} from '../src/schemas/carriers';
import { CARRIER_DATA_INCOMPLETE, CARRIER_DATA_INCOMPLETE_MESSAGE } from '../src/schemas/claims';
import {
  CreateDriverObjectSchema,
  CreateDriverSchema,
  DriverDtoSchema,
  UpdateDriverObjectSchema,
  UpdateDriverSchema,
} from '../src/schemas/drivers';
import {
  CarrierAttentionReasonSchema,
  DriverListItemSchema,
  TrailerListItemSchema,
  VehicleListItemSchema,
} from '../src/schemas/fleet';
import {
  CreateTrailerObjectSchema,
  CreateTrailerSchema,
  TrailerDtoSchema,
  UpdateTrailerObjectSchema,
  UpdateTrailerSchema,
} from '../src/schemas/trailers';
import {
  CreateVehicleObjectSchema,
  CreateVehicleSchema,
  UpdateVehicleObjectSchema,
  UpdateVehicleSchema,
  VehicleDtoSchema,
} from '../src/schemas/vehicles';

const UUID = '11111111-1111-4111-8111-111111111111';
const PLACEHOLDER = placeholderEmailFor('trans-pol');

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

type Issue = z.ZodIssue;

function issuesAt(
  r: { success: true } | { success: false; error: z.ZodError },
  field: string,
): Issue[] {
  if (r.success) return [];
  return r.error.issues.filter((i) => i.path[0] === field);
}

function isEmailIssue(i: Issue): boolean {
  return i.code === z.ZodIssueCode.invalid_string && i.validation === 'email';
}

// ─── Placeholder e-mail refused by the carrier forms ─────

describe('carrier schemas refuse the import placeholder e-mail', () => {
  it('the base create body is valid (sanity)', () => {
    expect(CreateCarrierSchema.safeParse(baseCreate()).success).toBe(true);
  });

  it.each(['email', 'ordersEmail'])('CreateCarrierSchema refuses a placeholder %s', (field) => {
    const r = CreateCarrierSchema.safeParse(baseCreate({ [field]: PLACEHOLDER }));
    expect(r.success).toBe(false);
    const issues = issuesAt(r, field);
    expect(issues).toHaveLength(1);
    // A standard «invalid e-mail» issue without a custom message — the web's
    // localised Zod error map renders it in PL / EN.
    expect(isEmailIssue(issues[0] as Issue)).toBe(true);
  });

  it('the check is case-insensitive', () => {
    const r = CreateCarrierSchema.safeParse(
      baseCreate({ ordersEmail: 'BRAK+TRANS-POL@myfloat.INVALID' }),
    );
    expect(r.success).toBe(false);
  });

  it('any address at @myfloat.invalid is refused, not just brak+…', () => {
    expect(
      CreateCarrierSchema.safeParse(baseCreate({ email: 'biuro@myfloat.invalid' })).success,
    ).toBe(false);
  });

  it.each(['email', 'ordersEmail'])('UpdateCarrierSchema refuses a placeholder %s', (field) => {
    const r = UpdateCarrierSchema.safeParse({ [field]: PLACEHOLDER });
    expect(r.success).toBe(false);
    expect(issuesAt(r, field).some(isEmailIssue)).toBe(true);
  });

  it('UpdateCarrierSchema keeps accepting real addresses and the empty / null ordersEmail', () => {
    expect(
      UpdateCarrierSchema.safeParse({
        email: 'biuro@trans-pol.pl',
        ordersEmail: 'zlecenia@trans-pol.pl',
      }).success,
    ).toBe(true);
    expect(UpdateCarrierSchema.parse({ ordersEmail: '' }).ordersEmail).toBeUndefined();
    expect(UpdateCarrierSchema.parse({ ordersEmail: null }).ordersEmail).toBeUndefined();
  });

  it('a real e-mail at another myfloat domain is fine', () => {
    expect(
      CreateCarrierSchema.safeParse(baseCreate({ ordersEmail: 'zlecenia@example.com' })).success,
    ).toBe(true);
  });

  it('CreateCarrierObjectSchema stays a composable ZodObject that refuses it too', () => {
    expect(CreateCarrierObjectSchema).toBeInstanceOf(z.ZodObject);
    const form = CreateCarrierObjectSchema.passthrough();
    expect(form.safeParse(baseCreate({ _vatCountry: 'PL' })).success).toBe(true);
    expect(form.safeParse(baseCreate({ ordersEmail: PLACEHOLDER })).success).toBe(false);
    expect(UpdateCarrierSchema.passthrough().safeParse({ email: PLACEHOLDER }).success).toBe(false);
  });
});

// ─── pendingFields is read-only ──────────────────────────

describe('no create / update body may carry pendingFields', () => {
  const schemas: Array<[string, z.ZodTypeAny]> = [
    ['CreateCarrierObjectSchema', CreateCarrierObjectSchema],
    ['CreateCarrierSchema', CreateCarrierSchema],
    ['UpdateCarrierSchema', UpdateCarrierSchema],
    ['CreateVehicleObjectSchema', CreateVehicleObjectSchema],
    ['CreateVehicleSchema', CreateVehicleSchema],
    ['UpdateVehicleObjectSchema', UpdateVehicleObjectSchema],
    ['UpdateVehicleSchema', UpdateVehicleSchema],
    ['CreateTrailerObjectSchema', CreateTrailerObjectSchema],
    ['CreateTrailerSchema', CreateTrailerSchema],
    ['UpdateTrailerObjectSchema', UpdateTrailerObjectSchema],
    ['UpdateTrailerSchema', UpdateTrailerSchema],
    ['CreateDriverObjectSchema', CreateDriverObjectSchema],
    ['CreateDriverSchema', CreateDriverSchema],
    ['UpdateDriverObjectSchema', UpdateDriverObjectSchema],
    ['UpdateDriverSchema', UpdateDriverSchema],
  ];

  it.each(schemas)('%s refuses the key (unrecognized_keys)', (_name, schema) => {
    const r = schema.safeParse({ pendingFields: [] });
    expect(r.success).toBe(false);
    const keys = r.success
      ? []
      : r.error.issues.flatMap((i) => (i.code === z.ZodIssueCode.unrecognized_keys ? i.keys : []));
    expect(keys).toContain('pendingFields');
  });

  it('carrier bodies also refuse pendingFleet', () => {
    expect(UpdateCarrierSchema.safeParse({ pendingFleet: { vehicles: 0 } }).success).toBe(false);
  });
});

// ─── Response DTOs ───────────────────────────────────────

describe('response DTOs carry pendingFields with a [] default', () => {
  const fields: Array<[string, z.ZodTypeAny]> = [
    ['CarrierDto', CarrierDtoSchema.shape.pendingFields],
    ['CarrierWithTemporaryPassword', CarrierWithTemporaryPasswordSchema.shape.pendingFields],
    ['VehicleDto', VehicleDtoSchema.shape.pendingFields],
    ['TrailerDto', TrailerDtoSchema.shape.pendingFields],
    ['DriverDto', DriverDtoSchema.shape.pendingFields],
    ['VehicleListItem', VehicleListItemSchema.shape.pendingFields],
    ['TrailerListItem', TrailerListItemSchema.shape.pendingFields],
    ['DriverListItem', DriverListItemSchema.shape.pendingFields],
  ];

  it.each(fields)('%s: missing → []', (_name, field) => {
    expect(field.parse(undefined)).toEqual([]);
  });

  it.each(fields)('%s: keys pass through, unknown ones too', (_name, field) => {
    expect(field.parse(['nip', 'legacyKey'])).toEqual(['nip', 'legacyKey']);
  });

  it.each(fields)('%s: not a string array → refused', (_name, field) => {
    expect(field.safeParse([1]).success).toBe(false);
    expect(field.safeParse(null).success).toBe(false);
  });
});

describe('CarrierDto.pendingFleet', () => {
  it('missing → zeros', () => {
    expect(CarrierDtoSchema.shape.pendingFleet.parse(undefined)).toEqual({
      vehicles: 0,
      trailers: 0,
      drivers: 0,
    });
  });

  it('passes counts through', () => {
    const v = { vehicles: 2, trailers: 1, drivers: 0 };
    expect(CarrierDtoSchema.shape.pendingFleet.parse(v)).toEqual(v);
  });

  it.each([
    { vehicles: -1, trailers: 0, drivers: 0 },
    { vehicles: 1.5, trailers: 0, drivers: 0 },
    { vehicles: 1, trailers: 0 },
  ])('refuses %j', (v) => {
    expect(CarrierPendingFleetSchema.safeParse(v).success).toBe(false);
  });
});

// ─── Attention reason / claim code ───────────────────────

describe('pendingData / pendingFleet attention reasons', () => {
  it('sit next to incompleteFleet, in a fixed order (pendingFleet — docs/37 decision 14)', () => {
    expect(CarrierAttentionReasonSchema.options).toEqual([
      'incompleteFleet',
      'pendingData',
      'pendingFleet',
    ]);
    expect(CarrierAttentionReasonSchema.safeParse('pendingData').success).toBe(true);
    expect(CarrierAttentionReasonSchema.safeParse('pendingFleet').success).toBe(true);
  });
});

describe('CARRIER_DATA_INCOMPLETE', () => {
  it('is the claim 422 code with a Polish fallback', () => {
    expect(CARRIER_DATA_INCOMPLETE).toBe('CARRIER_DATA_INCOMPLETE');
    expect(CARRIER_DATA_INCOMPLETE_MESSAGE).toMatch(/wniosku/);
    expect(CARRIER_DATA_INCOMPLETE_MESSAGE).toMatch(/opiekunem/);
  });
});
