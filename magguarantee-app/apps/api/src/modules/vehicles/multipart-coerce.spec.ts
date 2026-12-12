// Multipart coercion of the vehicle form (docs/13 «Vehicle-modal … multipart»):
// typed scalars, and the one clearable text field — `gpsDeviceNumber`, whose
// empty part means "take the device off" on PATCH (docs/31 stage 10). Since
// docs/31 stage 12 the removed `gpsMobilePhone` key is refused in multipart
// exactly as in JSON — an empty part included (400 `unrecognized_keys`). Since
// 2026-11-12 the legacy `gpsExpiresAt` / `agreementExpiresAt` parts are the
// opposite case: dropped silently (stale tabs).

import { BadRequestException } from '@nestjs/common';

import { CreateVehicleSchema, UpdateVehicleSchema } from '@magguarantee/shared';

import { coerceVehicleMultipartBody } from './multipart-coerce';

const UUID = '7d1f9a54-2a4e-4b39-8a3c-4ce1a3f1b001';

const CREATE_BASE = {
  carrierId: UUID,
  plateNumber: 'WX 1',
  plannerId: UUID,
  dispatchTeamId: UUID,
  certificateL: 'true',
  type: 'STD',
  gb: 'true',
  it: 'true',
  rateDe: '0.5',
  rateUe: '0.5',
  rateExport: '0.5',
  rateImport: '0.5',
};

describe('coerceVehicleMultipartBody', () => {
  it('coerces booleans, numbers and JSON arrays; drops empty parts', () => {
    expect(
      coerceVehicleMultipartBody({
        fuelCard: 'false',
        rateDe: '0.85',
        wasteCountries: '["DE","FR"]',
        notes: '',
        plateNumber: 'WX 11113',
      }),
    ).toEqual({ fuelCard: false, rateDe: 0.85, wasteCountries: ['DE', 'FR'], plateNumber: 'WX 11113' });
  });

  it('coerces the «+ opłaty drogowe» flag like any other boolean', () => {
    expect(coerceVehicleMultipartBody({ ratesPlusTolls: 'true' })).toEqual({ ratesPlusTolls: true });
    expect(UpdateVehicleSchema.parse(coerceVehicleMultipartBody({ ratesPlusTolls: 'false' })).ratesPlusTolls).toBe(
      false,
    );
  });

  it('a malformed scalar is a 400', () => {
    expect(() => coerceVehicleMultipartBody({ gb: 'yes' })).toThrow(BadRequestException);
  });

  it('keeps an EMPTY gpsDeviceNumber part → PATCH clears the device', () => {
    const body = coerceVehicleMultipartBody({ gpsDeviceNumber: '' });
    expect(body).toEqual({ gpsDeviceNumber: '' });
    expect(UpdateVehicleSchema.parse(body).gpsDeviceNumber).toBeNull();
  });

  it('…and on POST the empty part simply means no device', () => {
    const out = CreateVehicleSchema.safeParse(coerceVehicleMultipartBody({ ...CREATE_BASE, gpsDeviceNumber: '' }));
    expect(out.success).toBe(true);
    expect(out.success && out.data.gpsDeviceNumber).toBeUndefined();
  });

  it('a number part is passed through (Zod trims it)', () => {
    const body = coerceVehicleMultipartBody({ gpsDeviceNumber: ' 4412 553 101 ' });
    expect(UpdateVehicleSchema.parse(body).gpsDeviceNumber).toBe('4412 553 101');
  });

  describe('docs/31 stage 12 — the removed gpsMobilePhone part', () => {
    it.each([
      ['a number', '600'],
      ['an EMPTY part (kept, not dropped)', ''],
      ['a JSON null (the stage-10 «clear» — kept, not dropped)', null],
    ])('%s reaches Zod and PATCH refuses it: unrecognized_keys', (_label, value) => {
      const body = coerceVehicleMultipartBody({ gpsMobilePhone: value });
      expect(body).toEqual({ gpsMobilePhone: value });
      const r = UpdateVehicleSchema.safeParse(body);
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues).toEqual([
          expect.objectContaining({ code: 'unrecognized_keys', keys: ['gpsMobilePhone'] }),
        ]);
      }
    });

    it.each([
      ['a number', '600'],
      ['an EMPTY part', ''],
    ])('%s on POST is refused too, also next to gpsDeviceNumber', (_label, value) => {
      for (const extra of [{ gpsMobilePhone: value }, { gpsDeviceNumber: '600', gpsMobilePhone: value }]) {
        const r = CreateVehicleSchema.safeParse(coerceVehicleMultipartBody({ ...CREATE_BASE, ...extra }));
        expect(r.success).toBe(false);
        if (!r.success) {
          expect(r.error.issues).toEqual([
            expect.objectContaining({ code: 'unrecognized_keys', keys: ['gpsMobilePhone'] }),
          ]);
        }
      }
    });

    it('an empty part of any OTHER unknown key is still dropped (unchanged rule)', () => {
      expect(coerceVehicleMultipartBody({ someOtherKey: '' })).toEqual({});
    });
  });

  // 2026-11-12 — umowa GPS / porozumienie have no expiry. A tab opened before
  // the release still sends the date parts with its files; they are dropped
  // silently (never a 400 / 422) so the opiekun's save goes through.
  describe('2026-11-12 — the legacy gpsExpiresAt / agreementExpiresAt parts (stale tabs)', () => {
    it.each([
      ['a valid date', '2027-06-30'],
      ['a malformed date', '30.06.2027'],
      ['an EMPTY part', ''],
      ['a JSON null', null],
    ])('%s is dropped before Zod — POST and PATCH parse, without the key', (_label, value) => {
      for (const key of ['gpsExpiresAt', 'agreementExpiresAt']) {
        const body = coerceVehicleMultipartBody({ ...CREATE_BASE, [key]: value });
        expect(body).not.toHaveProperty(key);

        const created = CreateVehicleSchema.safeParse(body);
        expect(created.success).toBe(true);
        if (created.success) expect(created.data).not.toHaveProperty(key);

        const patch = coerceVehicleMultipartBody({ notes: 'x', [key]: value });
        expect(patch).toEqual({ notes: 'x' });
        expect(UpdateVehicleSchema.safeParse(patch).success).toBe(true);
      }
    });

    it('both parts together next to the real fields — only the real fields survive', () => {
      expect(
        coerceVehicleMultipartBody({
          gpsDeviceNumber: '4412 553 101',
          gpsExpiresAt: '2027-06-30',
          agreement: 'true',
          agreementExpiresAt: '2027-01-31',
        }),
      ).toEqual({ gpsDeviceNumber: '4412 553 101', agreement: true });
    });

    it('without the coercion the strict schemas would refuse them (the contract has no such keys)', () => {
      const r = UpdateVehicleSchema.safeParse({ gpsExpiresAt: '2027-06-30' });
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues).toEqual([
          expect.objectContaining({ code: 'unrecognized_keys', keys: ['gpsExpiresAt'] }),
        ]);
      }
    });
  });
  // Stage A (2026-11-13) — «Bez planisty / zespołu (na razie)»: the empty part
  // (and a JSON null) of plannerId / dispatchTeamId is the value null.
  describe('plannerId / dispatchTeamId — empty part = null (stage A)', () => {
    it.each(['plannerId', 'dispatchTeamId'])('%s: an empty part and a JSON null become null', (key) => {
      expect(coerceVehicleMultipartBody({ notes: 'x', [key]: '' })).toEqual({ notes: 'x', [key]: null });
      expect(coerceVehicleMultipartBody({ notes: 'x', [key]: null })).toEqual({ notes: 'x', [key]: null });
    });

    it('an absent part stays absent, a uuid passes as is', () => {
      expect(coerceVehicleMultipartBody({ notes: 'x' })).toEqual({ notes: 'x' });
      expect(coerceVehicleMultipartBody({ plannerId: UUID })).toEqual({ plannerId: UUID });
    });

    it('create with both empty parts parses: a vehicle without a planista and a team', () => {
      const r = CreateVehicleSchema.safeParse(
        coerceVehicleMultipartBody({ ...CREATE_BASE, plannerId: '', dispatchTeamId: '' }),
      );
      expect(r.success).toBe(true);
      if (r.success) {
        expect(r.data.plannerId).toBeNull();
        expect(r.data.dispatchTeamId).toBeNull();
      }
    });

    it('PATCH dispatchTeamId empty part → null in the DTO (clear the team, manual mode)', () => {
      const dto = UpdateVehicleSchema.parse(coerceVehicleMultipartBody({ dispatchTeamId: '' }));
      expect(dto.dispatchTeamId).toBeNull();
    });
  });
});
