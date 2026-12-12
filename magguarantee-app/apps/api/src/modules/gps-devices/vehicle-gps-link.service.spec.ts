// The vehicle side of the registry (docs/31 §3 п. 19, 28; §6.2; docs/14
// §20.9.3): the plan matrix of the form's device number, apply (lock → release
// → mount / create; since docs/31 stage 12 no write to the vehicle row), the
// concurrency answers, the create-rollback undo and the vehicle / carrier
// soft-delete release.

import type { GpsDeviceRef } from '@magguarantee/shared';

import type { GpsDevicesRepository } from './gps-devices.repository';
import {
  InMemoryGpsDevicesRepository,
  fakeDevice,
  fakeVehicle,
  type FakeGpsDevice,
} from './testing/in-memory-gps-devices.repository';
import { VehicleGpsLinkService } from './vehicle-gps-link.service';

const EARLIER = new Date('2026-10-28T09:00:00.000Z');
const V1 = { id: 'v-1', plateNumber: 'WX 11113', sideNumber: null };

const MOUNTED = fakeDevice({ id: 'd-a', number: 'A-1', status: 'uzywany', vehicleId: 'v-1', statusChangedAt: EARLIER });
const FREE = fakeDevice({ id: 'd-b', number: 'B-2', statusChangedAt: EARLIER, statusChangedById: 'u-old' });
const ELSEWHERE = fakeDevice({ id: 'd-x', number: 'X-9', status: 'uzywany', vehicleId: 'v-2' });
const IN_SERVICE = fakeDevice({ id: 'd-s', number: 'S-1', status: 'serwis' });

const REF_A: GpsDeviceRef = { id: 'd-a', number: 'A-1', gpsId: null, status: 'uzywany' };

function setup(devices: FakeGpsDevice[] = []) {
  const repo = new InMemoryGpsDevicesRepository({
    devices,
    vehicles: [fakeVehicle({ id: 'v-1', plateNumber: 'WX 11113' }), fakeVehicle({ id: 'v-2', plateNumber: 'WX 22224' })],
  });
  return { repo, link: new VehicleGpsLinkService(repo as unknown as GpsDevicesRepository) };
}

async function codeOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return (e as { getResponse(): { extensions?: { code?: unknown } } }).getResponse().extensions?.code;
  }
  throw new Error('expected a rejection');
}

describe('VehicleGpsLinkService.plan', () => {
  it('not sent → unchanged (deviceAfter follows the current device)', async () => {
    const { link } = setup([MOUNTED]);
    await expect(link.plan(REF_A, undefined)).resolves.toEqual({ kind: 'unchanged', deviceAfter: true });
    await expect(link.plan(null, undefined)).resolves.toEqual({ kind: 'unchanged', deviceAfter: false });
  });

  it('cleared → release the current device; nothing to clear → unchanged', async () => {
    const { link } = setup([MOUNTED]);
    await expect(link.plan(REF_A, null)).resolves.toEqual({ kind: 'clear', release: REF_A, deviceAfter: false });
    await expect(link.plan(null, null)).resolves.toEqual({ kind: 'unchanged', deviceAfter: false });
  });

  it('the number already mounted → unchanged, no lookup', async () => {
    const { link, repo } = setup([MOUNTED]);
    const spy = jest.spyOn(repo, 'findByNumber');
    await expect(link.plan(REF_A, 'A-1')).resolves.toEqual({ kind: 'unchanged', deviceAfter: true });
    expect(spy).not.toHaveBeenCalled();
  });

  it('unknown → create (releasing the current one)', async () => {
    const { link } = setup([MOUNTED]);
    await expect(link.plan(REF_A, 'N-7')).resolves.toEqual({ kind: 'create', number: 'N-7', release: REF_A, deviceAfter: true });
  });

  it('a free device → mount, carrying its stamp for a rollback', async () => {
    const { link } = setup([FREE]);
    await expect(link.plan(null, 'B-2')).resolves.toEqual({
      kind: 'mount',
      device: { id: 'd-b', number: 'B-2', previous: { at: EARLIER, byId: 'u-old' } },
      release: null,
      deviceAfter: true,
    });
  });

  it('mounted elsewhere → 409 GPS_DEVICE_MOUNTED_ELSEWHERE; in service → 409 GPS_DEVICE_IN_SERVICE', async () => {
    const { link } = setup([ELSEWHERE, IN_SERVICE]);
    await expect(codeOf(link.plan(null, 'X-9'))).resolves.toBe('GPS_DEVICE_MOUNTED_ELSEWHERE');
    await expect(codeOf(link.plan(REF_A, 'S-1'))).resolves.toBe('GPS_DEVICE_IN_SERVICE');
  });

  it('a soft-deleted device with the number does not count — a new one is created', async () => {
    const { link } = setup([fakeDevice({ id: 'd-old', number: 'OLD', deletedAt: EARLIER })]);
    await expect(link.plan(null, 'OLD')).resolves.toMatchObject({ kind: 'create', number: 'OLD' });
  });
});

describe('VehicleGpsLinkService.plan — the typed text is a device ID (docs/31 stage 16)', () => {
  /** A free device whose ID «ID urządzenia» is what a user may type into the number field. */
  const WITH_ID = fakeDevice({ id: 'd-id', number: 'MOB-77', gpsId: '864275049183274' });

  async function errorOf(p: Promise<unknown>): Promise<{ status: number; ext: Record<string, unknown> }> {
    try {
      await p;
    } catch (e) {
      const err = e as { getStatus(): number; getResponse(): { extensions?: Record<string, unknown> } };
      return { status: err.getStatus(), ext: err.getResponse().extensions ?? {} };
    }
    throw new Error('expected a rejection');
  }

  it('no device by number, but a live device has it as its ID → 409 GPS_DEVICE_NUMBER_IS_GPS_ID with that device; nothing written', async () => {
    const { link, repo } = setup([WITH_ID]);
    expect(await errorOf(link.plan(REF_A, '864275049183274'))).toEqual({
      status: 409,
      ext: {
        code: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
        device: { id: 'd-id', number: 'MOB-77', gpsId: '864275049183274', status: 'wolny' },
      },
    });
    expect(repo.log).toEqual([]);
    expect(repo.devices.size).toBe(1);
  });

  it('the ID of a mounted / in-service device is refused the same way', async () => {
    const mounted = fakeDevice({ id: 'd-m', number: 'MOB-1', gpsId: 'ID-M', status: 'uzywany', vehicleId: 'v-2' });
    const serwis = fakeDevice({ id: 'd-s2', number: 'MOB-2', gpsId: 'ID-S', status: 'serwis' });
    const { link } = setup([mounted, serwis]);
    await expect(codeOf(link.plan(null, 'ID-M'))).resolves.toBe('GPS_DEVICE_NUMBER_IS_GPS_ID');
    await expect(codeOf(link.plan(null, 'ID-S'))).resolves.toBe('GPS_DEVICE_NUMBER_IS_GPS_ID');
  });

  it('a NUMBER match wins: a device found by number links even if another device has that text as its ID', async () => {
    const byNumber = fakeDevice({ id: 'd-num', number: 'SHARED-1', statusChangedAt: EARLIER });
    const byId = fakeDevice({ id: 'd-other', number: 'MOB-5', gpsId: 'SHARED-1' });
    const { link, repo } = setup([byNumber, byId]);
    const spy = jest.spyOn(repo, 'findByGpsId');
    const plan = await link.plan(null, 'SHARED-1');
    expect(plan).toMatchObject({ kind: 'mount', device: { id: 'd-num', number: 'SHARED-1' } });
    expect(spy).not.toHaveBeenCalled();
    await link.apply(V1, plan, 'u-1');
    expect(repo.deviceOf('v-1')).toMatchObject({ id: 'd-num' });
  });

  it('case-sensitive like the unique: another casing of an ID is a new number', async () => {
    const lettered = fakeDevice({ id: 'd-l', number: 'MOB-9', gpsId: 'abc-77' });
    const { link } = setup([lettered]);
    await expect(link.plan(null, 'ABC-77')).resolves.toMatchObject({ kind: 'create', number: 'ABC-77' });
    await expect(codeOf(link.plan(null, 'abc-77'))).resolves.toBe('GPS_DEVICE_NUMBER_IS_GPS_ID');
  });

  it('the ID of a DELETED device does not block — a new device is created', async () => {
    const gone = fakeDevice({ id: 'd-gone', number: 'MOB-0', gpsId: 'ID-GONE', deletedAt: EARLIER });
    const { link } = setup([gone]);
    await expect(link.plan(null, 'ID-GONE')).resolves.toMatchObject({ kind: 'create', number: 'ID-GONE' });
  });

  it('a device auto-created from the form has no ID', async () => {
    const { link, repo } = setup();
    const applied = await link.apply(V1, await link.plan(null, 'N-7'), 'u-1');
    expect(repo.devices.get(applied.created!.id)).toMatchObject({ number: 'N-7', gpsId: null });
  });
});

describe('VehicleGpsLinkService.apply', () => {
  it('unchanged → no writes at all', async () => {
    const { link, repo } = setup([MOUNTED]);
    await expect(link.apply(V1, { kind: 'unchanged', deviceAfter: true }, 'u-1')).resolves.toMatchObject({ changed: false });
    expect(repo.log).toEqual([]);
  });

  it('replace by create: lock → release the old → create (no vehicle write)', async () => {
    const { link, repo } = setup([MOUNTED]);
    const applied = await link.apply(V1, await link.plan(REF_A, 'N-7'), 'u-1');
    expect(applied).toMatchObject({
      changed: true,
      released: { id: 'd-a', status: 'wolny' },
      created: { number: 'N-7' },
      mounted: null,
    });
    expect(repo.log).toEqual(['lock:v-1', 'unmount:d-a', `create:${applied.created!.id}`]);
    expect(repo.devices.get('d-a')).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: 'u-1' });
    expect(repo.deviceOf('v-1')).toMatchObject({ number: 'N-7', status: 'uzywany' });
  });

  it('mount a free device; clear → the vehicle has no device', async () => {
    const { link, repo } = setup([FREE]);
    await link.apply(V1, await link.plan(null, 'B-2'), 'u-1');
    expect(repo.devices.get('d-b')).toMatchObject({ status: 'uzywany', vehicleId: 'v-1', statusChangedById: 'u-1' });
    expect(repo.deviceOf('v-1')).toMatchObject({ id: 'd-b', number: 'B-2' });
    await link.apply(V1, await link.plan(repo.deviceOf('v-1'), null), 'u-2');
    expect(repo.devices.get('d-b')).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: 'u-2' });
    expect(repo.deviceOf('v-1')).toBeNull();
  });

  it('the free device was taken meanwhile → 409 of the state found (mounted elsewhere)', async () => {
    const { link, repo } = setup([FREE]);
    const plan = await link.plan(null, 'B-2');
    repo.devices.set('d-b', { ...FREE, status: 'uzywany', vehicleId: 'v-2' });
    await expect(codeOf(link.apply(V1, plan, 'u-1'))).resolves.toBe('GPS_DEVICE_MOUNTED_ELSEWHERE');
  });

  it('the vehicle got a device meanwhile (P2002 ["vehicleId"]) → 409 GPS_DEVICE_VEHICLE_HAS_DEVICE', async () => {
    const { link, repo } = setup([FREE]);
    const plan = await link.plan(null, 'B-2');
    repo.devices.set('d-other', fakeDevice({ id: 'd-other', number: 'O', status: 'uzywany', vehicleId: 'v-1' }));
    await expect(codeOf(link.apply(V1, plan, 'u-1'))).resolves.toBe('GPS_DEVICE_VEHICLE_HAS_DEVICE');
  });

  it('the 409 names the vehicle by identity only (id, plate, side number) — never the whole row the form hands in', async () => {
    const { link, repo } = setup([FREE]);
    const plan = await link.plan(null, 'B-2');
    repo.devices.set('d-other', fakeDevice({ id: 'd-other', number: 'O', status: 'uzywany', vehicleId: 'v-1' }));
    // The vehicles service passes its whole `VehicleRow` (rates, fuel-card PIN, …).
    const row = { ...V1, sideNumber: '117', fuelCardPin: '1234', rateDe: 1.05 };
    let ext: unknown;
    try {
      await link.apply(row, plan, 'u-1');
    } catch (e) {
      ext = (e as { getResponse(): { extensions?: unknown } }).getResponse().extensions;
    }
    expect(ext).toEqual({
      code: 'GPS_DEVICE_VEHICLE_HAS_DEVICE',
      vehicle: { id: 'v-1', plateNumber: 'WX 11113', sideNumber: '117' },
    });
  });

  it('the number was created meanwhile (P2002 ["number"]) → 409 GPS_DEVICE_NUMBER_TAKEN', async () => {
    const { link, repo } = setup();
    const plan = await link.plan(null, 'N-7');
    repo.devices.set('d-n', fakeDevice({ id: 'd-n', number: 'N-7' }));
    await expect(codeOf(link.apply(V1, plan, 'u-1'))).resolves.toBe('GPS_DEVICE_NUMBER_TAKEN');
  });
});

describe('VehicleGpsLinkService.undo (create rollback)', () => {
  it('a created device is physically removed', async () => {
    const { link, repo } = setup();
    const applied = await link.apply(V1, await link.plan(null, 'N-7'), 'u-1');
    await link.undo(applied);
    expect(repo.devices.size).toBe(0);
  });

  it('a mounted free device returns to wolny with its previous stamp', async () => {
    const { link, repo } = setup([FREE]);
    const applied = await link.apply(V1, await link.plan(null, 'B-2'), 'u-1');
    await link.undo(applied);
    expect(repo.devices.get('d-b')).toMatchObject({
      status: 'wolny',
      vehicleId: null,
      statusChangedAt: EARLIER,
      statusChangedById: 'u-old',
    });
  });

  it('never throws (logs and lets the vehicle delete report the leftover)', async () => {
    const { link, repo } = setup();
    const applied = await link.apply(V1, await link.plan(null, 'N-7'), 'u-1');
    jest.spyOn(repo, 'hardDelete').mockRejectedValueOnce(new Error('db down'));
    const error = jest.spyOn((link as unknown as { logger: { error: () => void } }).logger, 'error').mockImplementation(() => undefined);
    await expect(link.undo(applied)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('VehicleGpsLinkService.releaseForDeletedVehicle', () => {
  it('uzywany → wolny stamped by the caller; only the device is written', async () => {
    const { link, repo } = setup([MOUNTED]);
    await expect(link.releaseForDeletedVehicle('v-1', 'u-del')).resolves.toEqual({ id: 'd-a', number: 'A-1', gpsId: null, status: 'wolny' });
    expect(repo.devices.get('d-a')).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: 'u-del' });
    expect(repo.log).toEqual(['unmount:d-a']);
  });

  it('no device → null, nothing written', async () => {
    const { link, repo } = setup();
    await expect(link.releaseForDeletedVehicle('v-1', 'u-del')).resolves.toBeNull();
    expect(repo.log).toEqual([]);
  });
});

describe('VehicleGpsLinkService.releaseForDeletedCarrier', () => {
  const OTHER = { id: 'c-2', name: 'Inny', enabled: true };

  /** c-1 owns v-1, v-2 and the earlier deleted v-old; c-2 owns v-9. */
  function fleet(devices: FakeGpsDevice[]) {
    const repo = new InMemoryGpsDevicesRepository({
      devices,
      vehicles: [
        fakeVehicle({ id: 'v-1', plateNumber: 'WX 11113' }),
        fakeVehicle({ id: 'v-2', plateNumber: 'WX 22224' }),
        fakeVehicle({ id: 'v-old', plateNumber: 'WX 00000', deleted: true }),
        fakeVehicle({ id: 'v-9', plateNumber: 'WX 99999', carrier: OTHER }),
      ],
    });
    return { repo, link: new VehicleGpsLinkService(repo as unknown as GpsDevicesRepository) };
  }

  const GHOST = fakeDevice({ id: 'd-g', number: 'G-7', status: 'uzywany', vehicleId: 'v-old' });
  const FOREIGN = fakeDevice({ id: 'd-z', number: 'Z-1', status: 'uzywany', vehicleId: 'v-9' });

  it('every `uzywany` device of the carrier → `wolny` with one stamp, number ↑; other carriers untouched', async () => {
    const { link, repo } = fleet([ELSEWHERE, MOUNTED, GHOST, FOREIGN, FREE, IN_SERVICE]);

    const released = await link.releaseForDeletedCarrier('c-1', 'u-del');

    expect(released).toEqual([
      { id: 'd-a', number: 'A-1', vehicleId: 'v-1', plateNumber: 'WX 11113' },
      { id: 'd-g', number: 'G-7', vehicleId: 'v-old', plateNumber: 'WX 00000' },
      { id: 'd-x', number: 'X-9', vehicleId: 'v-2', plateNumber: 'WX 22224' },
    ]);
    for (const id of ['d-a', 'd-g', 'd-x']) {
      expect(repo.devices.get(id)).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: 'u-del' });
    }
    const stamps = new Set(['d-a', 'd-g', 'd-x'].map((id) => repo.devices.get(id)?.statusChangedAt.getTime()));
    expect(stamps.size).toBe(1);
    expect(repo.devices.get('d-z')).toEqual(FOREIGN);
    expect(repo.devices.get('d-b')).toEqual(FREE);
    expect(repo.devices.get('d-s')).toEqual(IN_SERVICE);
  });

  it('nothing mounted in the fleet → [], nothing written', async () => {
    const { link, repo } = fleet([FREE, IN_SERVICE, FOREIGN]);
    await expect(link.releaseForDeletedCarrier('c-1', null)).resolves.toEqual([]);
    expect(repo.log).toEqual([]);
  });

  it('a device unmounted meanwhile (conditional update misses) is skipped', async () => {
    const { link, repo } = fleet([MOUNTED, ELSEWHERE]);
    jest.spyOn(repo, 'unmountIfMounted').mockResolvedValueOnce(false);

    const released = await link.releaseForDeletedCarrier('c-1', 'u-del');

    expect(released.map((d) => d.id)).toEqual(['d-x']);
    expect(repo.devices.get('d-a')).toMatchObject({ status: 'uzywany', vehicleId: 'v-1' });
    expect(repo.devices.get('d-x')).toMatchObject({ status: 'wolny', vehicleId: null });
  });
});

describe('VehicleGpsLinkService.auditMetadataOf', () => {
  it('null when nothing changed; otherwise released / mounted / created', async () => {
    const { link } = setup([MOUNTED, FREE]);
    expect(link.auditMetadataOf(await link.apply(V1, { kind: 'unchanged', deviceAfter: true }, null))).toBeNull();
    const applied = await link.apply(V1, await link.plan(REF_A, 'B-2'), null);
    expect(link.auditMetadataOf(applied)).toEqual({
      gpsDevice: {
        released: { id: 'd-a', number: 'A-1', gpsId: null, status: 'wolny' },
        mounted: { id: 'd-b', number: 'B-2' },
        created: null,
      },
    });
  });
});
