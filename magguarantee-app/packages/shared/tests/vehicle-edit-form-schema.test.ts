// `VehicleEditFormSchema` — the web vehicle EDIT form's resolver (docs/29 R1,
// docs/14 §17.2.2, §7.9.22 A). It validates like the create body (same
// cross-field rules). Since 2026-11-13 (stage A) both bodies accept a vehicle
// without a planista and / or a team (`null`), and the edit form may carry
// `plannerId` — the FIRST planista of a vehicle that has none (A6); whether
// the vehicle may take it is the api's decision.

import { describe, expect, it } from 'vitest';

import {
  CreateVehicleSchema,
  VehicleEditFormSchema,
} from '../src/schemas/vehicles';

const PLANNER = '22222222-2222-2222-2222-222222222222';
const TEAM = '33333333-3333-3333-3333-333333333333';

/** A complete edit-form value set (min-2-of-{gb,it,fr} satisfied), no plannerId. */
function baseEdit(overrides: Record<string, unknown> = {}) {
  return {
    carrierId: '11111111-1111-1111-1111-111111111111',
    plateNumber: 'WA0001',
    certificateL: true,
    type: 'STD',
    dispatchTeamId: TEAM,
    gb: true,
    it: true,
    fr: false,
    rateDe: 0.5,
    rateUe: 0.5,
    rateExport: 0.5,
    rateImport: 0.5,
    ...overrides,
  };
}

function issuePaths(r: { success: boolean; error?: { issues: { path: (string | number)[] }[] } }) {
  return r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join('.'));
}

describe('VehicleEditFormSchema', () => {
  it('accepts a complete vehicle without plannerId (A5 — the field is not registered)', () => {
    const r = VehicleEditFormSchema.safeParse(baseEdit());
    expect(r.success).toBe(true);
    if (r.success) expect('plannerId' in r.data).toBe(false);
  });

  it.each([
    ['a planista (A6 — first assignment)', PLANNER],
    ['«Bez planisty» (A6 — still none)', null],
  ])('accepts plannerId = %s', (_label, plannerId) => {
    const r = VehicleEditFormSchema.safeParse(baseEdit({ plannerId }));
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.plannerId).toBe(plannerId);
  });

  it("refuses plannerId '' — no answer yet is not a value (the web shows plannerChoiceRequired)", () => {
    expect(issuePaths(VehicleEditFormSchema.safeParse(baseEdit({ plannerId: '' })))).toEqual([
      'plannerId',
    ]);
  });

  it.each([
    ['«Bez zespołu»', null],
    ['absent', undefined],
  ])('accepts dispatchTeamId = %s', (_label, dispatchTeamId) => {
    expect(VehicleEditFormSchema.safeParse(baseEdit({ dispatchTeamId })).success).toBe(true);
  });

  it("refuses dispatchTeamId ''", () => {
    expect(issuePaths(VehicleEditFormSchema.safeParse(baseEdit({ dispatchTeamId: '' })))).toEqual([
      'dispatchTeamId',
    ]);
  });

  it('drops a stray unknown key instead of failing the form (.strip)', () => {
    const r = VehicleEditFormSchema.safeParse(baseEdit({ leftover: 'x' }));
    expect(r.success).toBe(true);
    if (r.success) expect('leftover' in r.data).toBe(false);
  });

  it('keeps the create cross-field rules (min 2 of gb/it/fr on path gb)', () => {
    const r = VehicleEditFormSchema.safeParse(baseEdit({ it: false }));
    expect(issuePaths(r)).toContain('gb');
  });

  it('keeps the HARD fuelCard ⇒ agreement rule', () => {
    const r = VehicleEditFormSchema.safeParse(
      baseEdit({
        fuelCard: true,
        agreement: false,
        fuelCardNumber: '1234567890123456',
        fuelCardExpiry: '2030-01-01',
        fuelCardPin: '1234',
      }),
    );
    expect(issuePaths(r)).toContain('fuelCard');
  });
});

describe('CreateVehicleSchema — planista and team optional (2026-11-13, stage A)', () => {
  it.each([
    ['both absent', {}],
    ['both null («na razie brak»)', { plannerId: null, dispatchTeamId: null }],
    ['a planista, no team', { plannerId: PLANNER, dispatchTeamId: null }],
    ['no planista, a manual team', { plannerId: null, dispatchTeamId: TEAM }],
    ['both set', { plannerId: PLANNER, dispatchTeamId: TEAM }],
  ])('accepts %s', (_label, fields) => {
    const { dispatchTeamId: _t, ...rest } = baseEdit();
    const r = CreateVehicleSchema.safeParse({ ...rest, ...fields });
    expect(r.success).toBe(true);
  });

  it.each(['', 'not-a-uuid'])('refuses plannerId %j (shape error)', (plannerId) => {
    expect(issuePaths(CreateVehicleSchema.safeParse(baseEdit({ plannerId })))).toEqual([
      'plannerId',
    ]);
  });

  it('is still strict', () => {
    expect(CreateVehicleSchema.safeParse(baseEdit({ leftover: 'x' })).success).toBe(false);
  });
});
