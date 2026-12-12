// docs/31 §6 (stage 10) — the GPS device registry contracts and the vehicle
// form's device number field (`gpsDeviceNumber`); stage 12 — the old vehicle
// column `gpsMobilePhone` is gone from every request and response; stage 16 —
// the device ID «ID urządzenia» (`gpsId`).

import { describe, expect, it } from 'vitest';

import {
  CreateGpsDeviceSchema,
  CreateVehicleObjectSchema,
  CreateVehicleSchema,
  GPS_DEVICE_ERROR,
  GPS_DEVICE_ERROR_MESSAGES,
  GPS_DEVICE_GPS_ID_MAX,
  GPS_DEVICE_NUMBER_MAX,
  GPS_DEVICE_UPDATE_EMPTY_MESSAGE,
  GpsDeviceDtoSchema,
  GpsDeviceGpsIdSchema,
  GpsDeviceListQuerySchema,
  GpsDeviceNumberSchema,
  GpsDeviceRefSchema,
  GpsDeviceStatusSchema,
  GpsDeviceTransitionSchema,
  MountGpsDeviceSchema,
  MountableVehiclesQuerySchema,
  UnmountGpsDeviceSchema,
  UpdateGpsDeviceSchema,
  UpdateVehicleObjectSchema,
  UpdateVehicleSchema,
  VehicleDtoSchema,
  VehicleListItemSchema,
} from '../src';

const UUID = '7d1f9a54-2a4e-4b39-8a3c-4ce1a3f1b001';

describe('GpsDeviceNumberSchema', () => {
  it('trims and keeps inner spaces', () => {
    expect(GpsDeviceNumberSchema.parse('  4412 553 101 ')).toBe('4412 553 101');
  });

  it.each([
    ['', 'empty'],
    ['    ', 'whitespace only'],
    ['UNKNOWN', 'the placeholder'],
    [' UNKNOWN ', 'the padded placeholder'],
    ['x'.repeat(GPS_DEVICE_NUMBER_MAX + 1), 'too long'],
  ])('refuses %j (%s)', (value) => {
    expect(GpsDeviceNumberSchema.safeParse(value).success).toBe(false);
  });

  it('accepts other casings of the placeholder (a real number, like the backfill)', () => {
    expect(GpsDeviceNumberSchema.parse('unknown')).toBe('unknown');
  });

  it('accepts exactly the max length', () => {
    expect(GpsDeviceNumberSchema.parse('9'.repeat(GPS_DEVICE_NUMBER_MAX))).toHaveLength(GPS_DEVICE_NUMBER_MAX);
  });
});

describe('GpsDeviceGpsIdSchema («ID urządzenia»)', () => {
  it('max is 64', () => {
    expect(GPS_DEVICE_GPS_ID_MAX).toBe(64);
  });

  it('trims (spaces, tab, newline) and keeps inner spaces and case', () => {
    expect(GpsDeviceGpsIdSchema.parse('  86 4275 049\t')).toBe('86 4275 049');
    expect(GpsDeviceGpsIdSchema.parse('\nAbC-77\r\n')).toBe('AbC-77');
  });

  it('accepts exactly 64 characters (also after trimming the padding)', () => {
    expect(GpsDeviceGpsIdSchema.parse('i'.repeat(64))).toHaveLength(64);
    expect(GpsDeviceGpsIdSchema.parse(`  ${'ł'.repeat(64)}  `)).toHaveLength(64);
  });

  it.each([
    ['', 'empty'],
    ['   ', 'whitespace only'],
    ['\t\n', 'control whitespace only'],
    ['i'.repeat(65), '65 characters'],
    [null, 'null'],
    [undefined, 'absent'],
    [12345, 'a number'],
  ])('refuses %j (%s) — blank is an error, never null', (value) => {
    expect(GpsDeviceGpsIdSchema.safeParse(value).success).toBe(false);
  });

  it('accepts "UNKNOWN" — the placeholder rule is the number’s, not the ID’s', () => {
    expect(GpsDeviceGpsIdSchema.parse('UNKNOWN')).toBe('UNKNOWN');
  });
});

describe('GpsDeviceStatusSchema', () => {
  it('mirrors the Prisma enum', () => {
    expect(GpsDeviceStatusSchema.options).toEqual(['uzywany', 'wolny', 'serwis']);
  });
});

describe('registry request schemas', () => {
  it('list query: q trimmed, status optional, strict', () => {
    expect(GpsDeviceListQuerySchema.parse({ q: ' 4412 ', status: 'wolny' })).toEqual({
      q: '4412',
      status: 'wolny',
    });
    expect(GpsDeviceListQuerySchema.safeParse({ status: 'zablokowany' }).success).toBe(false);
    expect(GpsDeviceListQuerySchema.safeParse({ sort: 'number' }).success).toBe(false);
  });

  it('mountable vehicles query: limit coerced, default 50, max 200', () => {
    expect(MountableVehiclesQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(MountableVehiclesQuerySchema.parse({ limit: '10', q: 'WX' })).toEqual({ limit: 10, q: 'WX' });
    expect(MountableVehiclesQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
  });

  it('create: number and ID trimmed; blank note → null; the placeholder → invalid', () => {
    expect(CreateGpsDeviceSchema.parse({ number: ' 4412 553 120 ', gpsId: ' 864275049183300 ', notes: '  ' })).toEqual({
      number: '4412 553 120',
      gpsId: '864275049183300',
      notes: null,
    });
    expect(CreateGpsDeviceSchema.parse({ number: '1', gpsId: 'A' })).toEqual({ number: '1', gpsId: 'A' });
    expect(CreateGpsDeviceSchema.safeParse({ number: 'UNKNOWN', gpsId: 'A' }).success).toBe(false);
    expect(CreateGpsDeviceSchema.safeParse({ number: '1', gpsId: 'A', status: 'uzywany' }).success).toBe(false);
  });

  it('create: the ID is REQUIRED — absent / null / blank → invalid on path gpsId', () => {
    for (const body of [{ number: '1' }, { number: '1', gpsId: null }, { number: '1', gpsId: '   ' }]) {
      const r = CreateGpsDeviceSchema.safeParse(body);
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues.map((i) => i.path)).toEqual([['gpsId']]);
    }
  });

  it('create: the ID takes 64 characters, refuses 65', () => {
    expect(CreateGpsDeviceSchema.safeParse({ number: '1', gpsId: 'i'.repeat(64) }).success).toBe(true);
    expect(CreateGpsDeviceSchema.safeParse({ number: '1', gpsId: 'i'.repeat(65) }).success).toBe(false);
  });

  it('patch: notes only; blank / null note → null (clear)', () => {
    expect(UpdateGpsDeviceSchema.parse({ notes: ' nie łapie GSM ' })).toEqual({ notes: 'nie łapie GSM' });
    expect(UpdateGpsDeviceSchema.parse({ notes: '' })).toEqual({ notes: null });
    expect(UpdateGpsDeviceSchema.parse({ notes: null })).toEqual({ notes: null });
  });

  it('patch: ID only (trimmed); ID + note', () => {
    expect(UpdateGpsDeviceSchema.parse({ gpsId: ' IMEI-1 ' })).toEqual({ gpsId: 'IMEI-1' });
    expect(UpdateGpsDeviceSchema.parse({ gpsId: 'IMEI-1', notes: '' })).toEqual({ gpsId: 'IMEI-1', notes: null });
  });

  it('patch: an empty body is refused with the «nothing to change» message', () => {
    const r = UpdateGpsDeviceSchema.safeParse({});
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => i.message)).toEqual([GPS_DEVICE_UPDATE_EMPTY_MESSAGE]);
  });

  it('patch: the ID cannot be cleared — null / blank → invalid on path gpsId', () => {
    for (const gpsId of [null, '', '   ']) {
      const r = UpdateGpsDeviceSchema.safeParse({ gpsId });
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0]?.path).toEqual(['gpsId']);
    }
    expect(UpdateGpsDeviceSchema.safeParse({ gpsId: 'i'.repeat(65) }).success).toBe(false);
  });

  it('patch: strict — the status is not editable', () => {
    expect(UpdateGpsDeviceSchema.safeParse({ gpsId: 'A', status: 'serwis' }).success).toBe(false);
    expect(UpdateGpsDeviceSchema.safeParse({ notes: 'x', vehicleId: UUID }).success).toBe(false);
  });

  it('patch: the number alone (trimmed, inner spaces kept) is a valid body — the admin rename (2026-11-06)', () => {
    expect(UpdateGpsDeviceSchema.parse({ number: '  4412 553 999 ' })).toEqual({ number: '4412 553 999' });
    expect(UpdateGpsDeviceSchema.parse({ number: 'N-2', gpsId: ' ID-2 ', notes: '' })).toEqual({
      number: 'N-2',
      gpsId: 'ID-2',
      notes: null,
    });
  });

  it.each([
    [null, 'null — a number cannot be cleared'],
    ['', 'empty'],
    ['   ', 'whitespace only'],
    ['UNKNOWN', 'the placeholder'],
    ['x'.repeat(GPS_DEVICE_NUMBER_MAX + 1), 'too long'],
    [12, 'not a string'],
  ])('patch: number %j (%s) → invalid on path number', (number) => {
    const r = UpdateGpsDeviceSchema.safeParse({ number, notes: 'x' });
    expect(r.success).toBe(false);
    // A blank number trips both `.min(1)` and the placeholder refine — every issue is on `number`.
    if (!r.success) expect([...new Set(r.error.issues.map((i) => i.path.join('.')))]).toEqual(['number']);
  });

  it('patch: the empty-body message names all three editable fields', () => {
    expect(GPS_DEVICE_UPDATE_EMPTY_MESSAGE).toBe('Podaj numer, ID urządzenia lub notatkę do zmiany');
  });

  it('patch: the field schemas stay reachable through innerType() (web forms)', () => {
    const shape = UpdateGpsDeviceSchema.innerType().shape;
    expect(shape.gpsId.safeParse(undefined).success).toBe(true);
    expect(shape.number.safeParse(undefined).success).toBe(true);
    expect(shape.number.parse(' 7 ')).toBe('7');
    expect(shape.notes.parse('  ')).toBeNull();
  });

  it('mount: a uuid vehicle, optional note', () => {
    expect(MountGpsDeviceSchema.parse({ vehicleId: UUID })).toEqual({ vehicleId: UUID });
    expect(MountGpsDeviceSchema.safeParse({ vehicleId: 'WX 11113' }).success).toBe(false);
  });

  it('unmount: to wolny | serwis only', () => {
    expect(UnmountGpsDeviceSchema.parse({ to: 'serwis', notes: 'nie łapie' })).toEqual({
      to: 'serwis',
      notes: 'nie łapie',
    });
    expect(UnmountGpsDeviceSchema.safeParse({ to: 'uzywany' }).success).toBe(false);
    expect(UnmountGpsDeviceSchema.safeParse({}).success).toBe(false);
  });

  it('serwis / wolny transition: the body may be absent', () => {
    expect(GpsDeviceTransitionSchema.parse(undefined)).toEqual({});
    expect(GpsDeviceTransitionSchema.parse({})).toEqual({});
    expect(GpsDeviceTransitionSchema.parse({ notes: 'po teście' })).toEqual({ notes: 'po teście' });
  });
});

describe('error codes', () => {
  it('are distinct and each has a fallback message', () => {
    const codes = Object.values(GPS_DEVICE_ERROR);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(GPS_DEVICE_ERROR_MESSAGES[code]).toEqual(expect.any(String));
    }
  });

  it('stage 16 codes are spelled exactly as the web keys them', () => {
    expect(GPS_DEVICE_ERROR.gpsIdTaken).toBe('GPS_DEVICE_GPS_ID_TAKEN');
    expect(GPS_DEVICE_ERROR.numberIsGpsId).toBe('GPS_DEVICE_NUMBER_IS_GPS_ID');
    expect(GPS_DEVICE_ERROR_MESSAGES.GPS_DEVICE_GPS_ID_TAKEN).toBe('Urządzenie o tym ID już istnieje.');
  });

  it('the admin-only rename refusal (2026-11-06) is spelled exactly and has its PL fallback', () => {
    expect(GPS_DEVICE_ERROR.renameForbidden).toBe('GPS_DEVICE_RENAME_FORBIDDEN');
    expect(GPS_DEVICE_ERROR_MESSAGES.GPS_DEVICE_RENAME_FORBIDDEN).toBe(
      'Tylko administrator może zmienić numer urządzenia.',
    );
  });
});

describe('registry DTO and the device ref carry gpsId', () => {
  const ref = { id: UUID, number: '4412 553 101', gpsId: '864275049183126', status: 'uzywany' };

  it('GpsDeviceRefSchema: gpsId is a required, nullable key', () => {
    expect(GpsDeviceRefSchema.parse(ref)).toEqual(ref);
    expect(GpsDeviceRefSchema.parse({ ...ref, gpsId: null }).gpsId).toBeNull();
    expect(GpsDeviceRefSchema.safeParse({ id: ref.id, number: ref.number, status: ref.status }).success).toBe(false);
  });

  it('GpsDeviceDtoSchema has gpsId (nullable)', () => {
    expect(GpsDeviceDtoSchema.shape.gpsId.parse(null)).toBeNull();
    expect(GpsDeviceDtoSchema.shape.gpsId.parse('X')).toBe('X');
  });
});

// ─── The vehicle form field ──────────────────────────────

const CREATE_BASE = {
  carrierId: UUID,
  plateNumber: 'WX 11113',
  plannerId: UUID,
  dispatchTeamId: UUID,
  certificateL: true,
  type: 'STD',
  gb: true,
  it: true,
  rateDe: 0.5,
  rateUe: 0.5,
  rateExport: 0.5,
  rateImport: 0.5,
};

describe('vehicle create — gpsDeviceNumber', () => {
  it('trims the number', () => {
    const out = CreateVehicleSchema.parse({ ...CREATE_BASE, gpsDeviceNumber: ' 4412 553 101 ' });
    expect(out.gpsDeviceNumber).toBe('4412 553 101');
  });

  it('blank / whitespace / null → no device', () => {
    for (const v of ['', '   ', null]) {
      expect(CreateVehicleSchema.parse({ ...CREATE_BASE, gpsDeviceNumber: v }).gpsDeviceNumber).toBeUndefined();
    }
  });

  it("refuses 'UNKNOWN' (400 — a shape error, not a business rule)", () => {
    const r = CreateVehicleSchema.safeParse({ ...CREATE_BASE, gpsDeviceNumber: 'UNKNOWN' });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.path).toEqual(['gpsDeviceNumber']);
  });

  it('stage 12: the removed alias gpsMobilePhone is an unrecognized key (400), alone or next to gpsDeviceNumber', () => {
    for (const extra of [
      { gpsMobilePhone: '600' },
      { gpsMobilePhone: '' },
      { gpsDeviceNumber: '600', gpsMobilePhone: '600' },
    ]) {
      const r = CreateVehicleSchema.safeParse({ ...CREATE_BASE, ...extra });
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues).toEqual([
          expect.objectContaining({ code: 'unrecognized_keys', keys: ['gpsMobilePhone'] }),
        ]);
      }
    }
  });
});

describe('vehicle update — gpsDeviceNumber', () => {
  it('absent = unchanged (undefined)', () => {
    expect(UpdateVehicleSchema.parse({ notes: 'x' }).gpsDeviceNumber).toBeUndefined();
  });

  it('blank / null = clear (null)', () => {
    for (const v of ['', '  ', null]) {
      expect(UpdateVehicleSchema.parse({ gpsDeviceNumber: v }).gpsDeviceNumber).toBeNull();
    }
  });

  it('a number is trimmed', () => {
    expect(UpdateVehicleSchema.parse({ gpsDeviceNumber: ' 7 ' }).gpsDeviceNumber).toBe('7');
  });

  it('refuses the placeholder', () => {
    expect(UpdateVehicleSchema.safeParse({ gpsDeviceNumber: 'UNKNOWN' }).success).toBe(false);
  });

  it('stage 12: the removed alias gpsMobilePhone is an unrecognized key (400) — a value, null, blank or next to gpsDeviceNumber', () => {
    for (const extra of [
      { gpsMobilePhone: '8' },
      { gpsMobilePhone: null },
      { gpsMobilePhone: '' },
      { gpsDeviceNumber: '1', gpsMobilePhone: '1' },
    ]) {
      const r = UpdateVehicleSchema.safeParse(extra);
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues).toEqual([
          expect.objectContaining({ code: 'unrecognized_keys', keys: ['gpsMobilePhone'] }),
        ]);
      }
    }
  });
});

describe('vehicle DTOs carry gpsDevice', () => {
  it('VehicleDto and VehicleListItem have a nullable { id, number, gpsId, status } block', () => {
    const block = { id: UUID, number: '4412 553 101', gpsId: '864275049183126', status: 'uzywany' };
    expect(VehicleDtoSchema.shape.gpsDevice.parse(block)).toEqual(block);
    expect(VehicleDtoSchema.shape.gpsDevice.parse(null)).toBeNull();
    expect(VehicleListItemSchema.shape.gpsDevice.parse(block)).toEqual(block);
  });

  it('stage 12: no vehicle request or response schema has the gpsMobilePhone key', () => {
    for (const shape of [
      VehicleDtoSchema.shape,
      VehicleListItemSchema.shape,
      CreateVehicleObjectSchema.shape,
      UpdateVehicleObjectSchema.shape,
    ]) {
      expect(Object.keys(shape)).not.toContain('gpsMobilePhone');
    }
  });
});
