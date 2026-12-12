// Boolean list filters arrive as query STRINGS. They used to be
// `z.coerce.boolean()` = `Boolean(value)`, so `?active=false` became `true`
// (2026-11-17 fix): «Tylko nieaktywni» returned the active rows. Every such
// filter is now `BooleanQueryParamSchema` — exactly 'true' | 'false'.

import { describe, expect, it } from 'vitest';
import type { ZodTypeAny } from 'zod';

import { CarrierFiltersSchema } from '../src/schemas/carriers';
import { DelegationFiltersSchema } from '../src/schemas/delegations';
import { DriverFiltersSchema } from '../src/schemas/drivers';
import { TeamFiltersSchema } from '../src/schemas/teams';
import { TrailerTypeFiltersSchema } from '../src/schemas/trailer-types';
import { TrailerFiltersSchema } from '../src/schemas/trailers';
import { UserFiltersSchema } from '../src/schemas/users';
import { VehicleFiltersSchema } from '../src/schemas/vehicles';

const CASES: ReadonlyArray<[string, ZodTypeAny, string]> = [
  ['CarrierFiltersSchema', CarrierFiltersSchema, 'active'],
  ['CarrierFiltersSchema', CarrierFiltersSchema, 'onboardingComplete'],
  // docs/39 §4.11 — the carrier archive (`?archived=true`).
  ['CarrierFiltersSchema', CarrierFiltersSchema, 'archived'],
  ['DelegationFiltersSchema', DelegationFiltersSchema, 'includeHistory'],
  ['DelegationFiltersSchema', DelegationFiltersSchema, 'claimable'],
  ['DriverFiltersSchema', DriverFiltersSchema, 'active'],
  ['TeamFiltersSchema', TeamFiltersSchema, 'active'],
  ['TrailerTypeFiltersSchema', TrailerTypeFiltersSchema, 'active'],
  ['TrailerFiltersSchema', TrailerFiltersSchema, 'active'],
  ['UserFiltersSchema', UserFiltersSchema, 'active'],
  ['VehicleFiltersSchema', VehicleFiltersSchema, 'active'],
];

describe.each(CASES)('%s.%s — strict query boolean', (_name, schema, key) => {
  it("'false' → false (was true under z.coerce.boolean)", () => {
    expect(schema.parse({ [key]: 'false' })[key]).toBe(false);
  });

  it("'true' → true", () => {
    expect(schema.parse({ [key]: 'true' })[key]).toBe(true);
  });

  it('absent → absent (no filter)', () => {
    expect(schema.parse({})[key]).toBeUndefined();
  });

  it('anything else is a validation error, not a silent true', () => {
    for (const bad of ['1', '0', 'yes', '']) {
      expect(schema.safeParse({ [key]: bad }).success).toBe(false);
    }
  });
});
