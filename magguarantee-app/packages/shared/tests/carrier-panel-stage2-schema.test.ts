// docs/42 stage 2 (docs/14 §27.6–§27.13) — the wire schemas the api added for
// the carrier panel: `GET /claims?sort`, `GET /claims/summary`, the new
// claim / trip DTO fields and «Moja firma» (`GET /carriers/me`).

import { describe, expect, it } from 'vitest';

import {
  ClaimFiltersSchema,
  ClaimsSummaryQuerySchema,
  ClaimsSummarySchema,
  DelegationFiltersSchema,
  MyCarrierDtoSchema,
} from '../src';

describe('ClaimFiltersSchema.sort', () => {
  it('accepts newest / oldest and leaves it absent by default (the old order)', () => {
    expect(ClaimFiltersSchema.parse({ sort: 'oldest' }).sort).toBe('oldest');
    expect(ClaimFiltersSchema.parse({ sort: 'newest' }).sort).toBe('newest');
    expect(ClaimFiltersSchema.parse({})).not.toHaveProperty('sort');
  });

  it('rejects anything else', () => {
    expect(ClaimFiltersSchema.safeParse({ sort: 'amount' }).success).toBe(false);
  });
});

describe('ClaimsSummaryQuerySchema', () => {
  it('takes no parameters — an unknown key is refused (400)', () => {
    expect(ClaimsSummaryQuerySchema.safeParse({}).success).toBe(true);
    expect(ClaimsSummaryQuerySchema.safeParse({ status: 'NA_WERYFIKACJI' }).success).toBe(false);
  });
});

describe('ClaimsSummarySchema', () => {
  const valid = {
    pending: { count: 3, sumEur: 1_000.3, awaitingAuthorizationCount: 1 },
    accepted: { month: '2026-12', count: 2, sumEur: 300.5 },
  };

  it('parses the api answer', () => {
    expect(ClaimsSummarySchema.parse(valid)).toEqual(valid);
  });

  it('month is YYYY-MM', () => {
    for (const month of ['2026-13', '2026-1', '2026-12-01', '']) {
      expect(
        ClaimsSummarySchema.safeParse({ ...valid, accepted: { ...valid.accepted, month } }).success,
      ).toBe(false);
    }
  });
});

describe('DelegationFiltersSchema — the carrier list mode is server-side only', () => {
  it('a client cannot send carrierPortal (strict)', () => {
    expect(DelegationFiltersSchema.safeParse({ carrierPortal: 'true' }).success).toBe(false);
  });
});

describe('MyCarrierDtoSchema', () => {
  const dto = {
    company: null,
    name: 'Trans-Pol',
    nip: '5250001009',
    vatId: null,
    companyAddress: 'ul. Długa 1',
    registryKind: null,
    registryCountry: null,
    registryDetails: null,
    contactPerson: 'Jan',
    phone: '+48600000000',
    email: 'biuro@example.com',
    ordersEmail: 'z@example.com',
    accountEur: 'PL00',
    accountPln: null,
    insuranceValue: 300_000,
    fleet: { vehicles: 0, trailers: 0, drivers: 0 },
    pendingFields: ['accountEur'],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    opiekun: null,
  };

  it('parses «Moja firma» with or without an opiekun', () => {
    expect(MyCarrierDtoSchema.safeParse(dto).success).toBe(true);
    expect(
      MyCarrierDtoSchema.safeParse({ ...dto, opiekun: { name: null, email: 'op@example.com' } }).success,
    ).toBe(true);
  });

  it('has no credential / internal key in its shape', () => {
    const keys = Object.keys(MyCarrierDtoSchema.shape);
    for (const hidden of ['id', 'userId', 'login', 'paymentTerms', 'numberOfVehicle', 'cabotageDe', 'onboarding', 'missingDocuments', 'opiekunId', 'archivedAt']) {
      expect(keys).not.toContain(hidden);
    }
  });
});
