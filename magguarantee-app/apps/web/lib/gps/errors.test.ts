import { describe, expect, it } from 'vitest';
import { GPS_DEVICE_ERROR } from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';

import {
  gpsErrorMessage,
  gpsProblem,
  gpsProblemMessage,
  gpsRenameNumberErrorKey,
  isStaleRegistryError,
  vehicleFormGpsConflict,
} from './errors';

const DEVICE = { id: 'd-1', number: '4412 553 101', gpsId: '86120345', status: 'uzywany' };
// 2026-11-05 (docs/32) — the 409 names the holder with its side number.
const VEHICLE = { id: 'v-1', plateNumber: 'WX 11113', sideNumber: '117' };

function problem(status: number, code: string, extra: Record<string, unknown> = {}) {
  return new ApiResponseError(status, 'detail', { extensions: { code, ...extra } });
}

describe('gpsProblem', () => {
  it('reads the code, the device and the vehicle of a 409', () => {
    const err = problem(409, GPS_DEVICE_ERROR.mountedElsewhere, { device: DEVICE, vehicle: VEHICLE });
    expect(gpsProblem(err)).toEqual({
      code: 'GPS_DEVICE_MOUNTED_ELSEWHERE',
      status: 409,
      device: DEVICE,
      vehicle: VEHICLE,
    });
  });

  it('docs/32 — an api without the side number (or a non-string one) → `sideNumber: null`', () => {
    const { sideNumber: _side, ...older } = VEHICLE;
    void _side;
    expect(
      gpsProblem(problem(409, GPS_DEVICE_ERROR.mountedElsewhere, { device: DEVICE, vehicle: older }))
        ?.vehicle,
    ).toEqual({ ...older, sideNumber: null });
    expect(
      gpsProblem(
        problem(409, GPS_DEVICE_ERROR.mountedElsewhere, {
          device: DEVICE,
          vehicle: { ...VEHICLE, sideNumber: 117 },
        }),
      )?.vehicle?.sideNumber,
    ).toBeNull();
  });

  it('tolerates a missing / malformed context', () => {
    const err = problem(409, GPS_DEVICE_ERROR.inService, { device: { id: 1 }, vehicle: 'x' });
    expect(gpsProblem(err)).toMatchObject({ device: null, vehicle: null });
  });

  it('stage 17 — reads the device ID; an api without it (or a blank one) → `null`', () => {
    const { gpsId: _gpsId, ...withoutId } = DEVICE;
    void _gpsId;
    expect(gpsProblem(problem(409, GPS_DEVICE_ERROR.gpsIdTaken, { device: withoutId }))?.device).toEqual(
      { ...withoutId, gpsId: null },
    );
    expect(
      gpsProblem(problem(409, GPS_DEVICE_ERROR.gpsIdTaken, { device: { ...DEVICE, gpsId: '' } }))
        ?.device?.gpsId,
    ).toBeNull();
    // The P2002 race path carries the code only.
    expect(gpsProblem(problem(409, GPS_DEVICE_ERROR.gpsIdTaken))).toMatchObject({
      code: 'GPS_DEVICE_GPS_ID_TAKEN',
      device: null,
    });
  });

  it('is null for other codes and non-api errors', () => {
    expect(gpsProblem(problem(409, 'VEHICLE_PLATE_TAKEN'))).toBeNull();
    expect(gpsProblem(new Error('boom'))).toBeNull();
    expect(gpsProblem(new ApiResponseError(500, 'x'))).toBeNull();
  });
});

describe('messages', () => {
  it('names the vehicle of «mounted elsewhere» (plate first), with a fallback without it', () => {
    const withVehicle = gpsProblem(
      problem(409, GPS_DEVICE_ERROR.mountedElsewhere, { device: DEVICE, vehicle: VEHICLE }),
    );
    expect(withVehicle && gpsProblemMessage(withVehicle)).toEqual({
      key: 'GPS_DEVICE_MOUNTED_ELSEWHERE',
      values: { vehicle: 'WX 11113 · 117' },
    });
    // No side number → the plate alone (never «WX 11113 · —»).
    const plateOnly = gpsProblem(
      problem(409, GPS_DEVICE_ERROR.mountedElsewhere, {
        device: DEVICE,
        vehicle: { ...VEHICLE, sideNumber: null },
      }),
    );
    expect(plateOnly && gpsProblemMessage(plateOnly)).toEqual({
      key: 'GPS_DEVICE_MOUNTED_ELSEWHERE',
      values: { vehicle: 'WX 11113' },
    });
    const without = gpsProblem(problem(409, GPS_DEVICE_ERROR.mountedElsewhere));
    expect(without && gpsProblemMessage(without)).toEqual({
      key: 'GPS_DEVICE_MOUNTED_ELSEWHERE_UNKNOWN',
    });
  });

  it.each(Object.values(GPS_DEVICE_ERROR).filter((c) => c !== GPS_DEVICE_ERROR.mountedElsewhere))(
    '%s maps to its own key',
    (code) => {
      expect(gpsErrorMessage(problem(409, code))).toEqual({ key: code });
    },
  );

  it('stage 17 — the device-ID codes map to their own `gpsDevices.errors.*` keys', () => {
    expect(gpsErrorMessage(problem(409, GPS_DEVICE_ERROR.gpsIdTaken, { device: DEVICE }))).toEqual({
      key: 'GPS_DEVICE_GPS_ID_TAKEN',
    });
    expect(gpsErrorMessage(problem(409, GPS_DEVICE_ERROR.numberIsGpsId))).toEqual({
      key: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
    });
  });

  it('404 → notFound, anything else → generic', () => {
    expect(gpsErrorMessage(new ApiResponseError(404, 'x'))).toEqual({ key: 'notFound' });
    expect(gpsErrorMessage(new ApiResponseError(500, 'x'))).toEqual({ key: 'generic' });
    expect(gpsErrorMessage(new TypeError('Failed to fetch'))).toEqual({ key: 'generic' });
  });
});

describe('isStaleRegistryError', () => {
  it('every registry 409, the «not mounted» 422 and a 404 refetch the row', () => {
    expect(isStaleRegistryError(problem(409, GPS_DEVICE_ERROR.notFree))).toBe(true);
    expect(isStaleRegistryError(problem(409, GPS_DEVICE_ERROR.deleteForbiddenState))).toBe(true);
    expect(isStaleRegistryError(problem(422, GPS_DEVICE_ERROR.notMounted))).toBe(true);
    expect(isStaleRegistryError(new ApiResponseError(404, 'x'))).toBe(true);
  });

  it('a vehicle problem, a validation error or a network error do not', () => {
    expect(isStaleRegistryError(problem(422, GPS_DEVICE_ERROR.vehicleNotMountable))).toBe(false);
    expect(isStaleRegistryError(new ApiResponseError(400, 'x'))).toBe(false);
    expect(isStaleRegistryError(new TypeError('Failed to fetch'))).toBe(false);
  });

  it('stage 17 — the two device-ID 409s are about the typed value, not a stale row', () => {
    expect(isStaleRegistryError(problem(409, GPS_DEVICE_ERROR.gpsIdTaken, { device: DEVICE }))).toBe(
      false,
    );
    expect(
      isStaleRegistryError(problem(409, GPS_DEVICE_ERROR.numberIsGpsId, { device: DEVICE })),
    ).toBe(false);
  });
});

describe('gpsRenameNumberErrorKey — admin rename (2026-11-06)', () => {
  it('the three rename answers go on «Numer urządzenia», each with its key', () => {
    expect(
      gpsRenameNumberErrorKey(problem(409, GPS_DEVICE_ERROR.numberTaken, { device: DEVICE })),
    ).toBe('errors.GPS_DEVICE_NUMBER_TAKEN');
    // The registry text, NOT the vehicle form's `errors.GPS_DEVICE_NUMBER_IS_GPS_ID`.
    expect(
      gpsRenameNumberErrorKey(problem(409, GPS_DEVICE_ERROR.numberIsGpsId, { device: DEVICE })),
    ).toBe('form.numberIsGpsId');
    expect(gpsRenameNumberErrorKey(problem(403, GPS_DEVICE_ERROR.renameForbidden))).toBe(
      'errors.GPS_DEVICE_RENAME_FORBIDDEN',
    );
  });

  it('the race path (code only, no `extensions.device`) maps the same', () => {
    expect(gpsRenameNumberErrorKey(problem(409, GPS_DEVICE_ERROR.numberTaken))).toBe(
      'errors.GPS_DEVICE_NUMBER_TAKEN',
    );
  });

  it('anything else is not a number-field error', () => {
    expect(gpsRenameNumberErrorKey(problem(409, GPS_DEVICE_ERROR.gpsIdTaken))).toBeNull();
    expect(gpsRenameNumberErrorKey(problem(409, GPS_DEVICE_ERROR.notFree))).toBeNull();
    expect(gpsRenameNumberErrorKey(new ApiResponseError(404, 'x'))).toBeNull();
    expect(gpsRenameNumberErrorKey(new ApiResponseError(403, 'forbidden'))).toBeNull();
    expect(gpsRenameNumberErrorKey(new TypeError('Failed to fetch'))).toBeNull();
  });

  it('the 403 is not a stale row (no «list refreshed» path)', () => {
    expect(isStaleRegistryError(problem(403, GPS_DEVICE_ERROR.renameForbidden))).toBe(false);
  });
});

describe('vehicleFormGpsConflict', () => {
  it('«mounted elsewhere» / «in service» are field conflicts on the device number', () => {
    expect(
      vehicleFormGpsConflict(
        problem(409, GPS_DEVICE_ERROR.mountedElsewhere, { device: DEVICE, vehicle: VEHICLE }),
      ),
    ).toEqual({ kind: 'mounted', number: '4412 553 101', vehicle: 'WX 11113 · 117' });
    expect(
      vehicleFormGpsConflict(
        problem(409, GPS_DEVICE_ERROR.inService, { device: { ...DEVICE, status: 'serwis' } }),
      ),
    ).toEqual({ kind: 'service', number: '4412 553 101' });
  });

  it('the races ask to save again', () => {
    for (const code of [
      GPS_DEVICE_ERROR.numberTaken,
      GPS_DEVICE_ERROR.vehicleHasDevice,
      GPS_DEVICE_ERROR.notFree,
    ]) {
      expect(vehicleFormGpsConflict(problem(409, code))).toEqual({ kind: 'race', number: null });
    }
  });

  it('is null for the umowa GPS 422 and other errors', () => {
    expect(vehicleFormGpsConflict(problem(422, 'VEHICLE_ATTACHMENTS_REQUIRED'))).toBeNull();
    expect(vehicleFormGpsConflict(new ApiResponseError(409, 'plate taken'))).toBeNull();
    // A duplicate ID is a registry-dialog error, never a vehicle-form one.
    expect(vehicleFormGpsConflict(problem(409, GPS_DEVICE_ERROR.gpsIdTaken))).toBeNull();
  });

  it('stage 17 — «number is an ID»: sticks to the ID text, names the holder’s number', () => {
    const holder = { ...DEVICE, status: 'wolny' };
    expect(
      vehicleFormGpsConflict(problem(409, GPS_DEVICE_ERROR.numberIsGpsId, { device: holder }), '86120345'),
    ).toEqual({ kind: 'gpsId', number: '86120345', device: '4412 553 101' });
    // Without the context — the submitted text is the key, the holder unknown.
    expect(
      vehicleFormGpsConflict(problem(409, GPS_DEVICE_ERROR.numberIsGpsId), ' 86120345 '),
    ).toEqual({ kind: 'gpsId', number: '86120345', device: null });
  });

  it('the submitted number is the key of last resort for the other conflicts too', () => {
    expect(vehicleFormGpsConflict(problem(409, GPS_DEVICE_ERROR.inService), '4412 553 130')).toEqual({
      kind: 'service',
      number: '4412 553 130',
    });
    // `extensions.device` wins over the submitted text.
    expect(
      vehicleFormGpsConflict(
        problem(409, GPS_DEVICE_ERROR.mountedElsewhere, { device: DEVICE, vehicle: VEHICLE }),
        'something else',
      ),
    ).toEqual({ kind: 'mounted', number: '4412 553 101', vehicle: 'WX 11113 · 117' });
    expect(vehicleFormGpsConflict(problem(409, GPS_DEVICE_ERROR.inService), '   ')).toEqual({
      kind: 'service',
      number: null,
    });
  });
});
