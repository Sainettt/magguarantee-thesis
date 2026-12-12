// The registry «Urządzenia GPS» (docs/31 §6.2; docs/13 «GPS devices»; docs/14
// §20.9.2): transitions create → wolny ⇄ serwis → (mount) uzywany → (unmount)
// wolny | serwis → delete, the invariant `uzywany ⇔ linked` (the in-memory
// repository throws on a CHECK violation), stamps, the 409 / 422 codes, and no
// carrier scope. Since docs/31 stage 12 a mount / unmount writes no vehicle
// column (the old number column is gone).

import { NotFoundException } from '@nestjs/common';

import type { Permission } from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit/audit-context';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { PendingMarksService } from '../pending-marks/pending-marks.service';
import type { GpsDevicesRepository } from './gps-devices.repository';
import { GpsDevicesService } from './gps-devices.service';
import {
  InMemoryGpsDevicesRepository,
  fakeDevice,
  fakeVehicle,
  type FakeGpsDevice,
} from './testing/in-memory-gps-devices.repository';

const OPIEKUN = makeAuthUser('opiekun', { sub: 'u-op' });
const ADMIN = makeAuthUser('admin', { sub: 'u-admin' });
const EARLIER = new Date('2026-10-28T09:00:00.000Z');

const umowa = { category: 'gps' as const, status: 'approved' as const, expiresAt: '2027-01-31', deletedAt: null };

function setup(devices: FakeGpsDevice[] = []) {
  const repo = new InMemoryGpsDevicesRepository({
    devices,
    vehicles: [
      fakeVehicle({ id: 'v-1', plateNumber: 'WX 11113', sideNumber: '7', carrier: { id: 'c-1', name: 'Trans-Pol', enabled: true }, gpsScans: [umowa] }),
      // another opiekun's carrier — the registry has no carrier scope
      fakeVehicle({ id: 'v-2', plateNumber: 'WX 22224', carrier: { id: 'c-2', name: 'Inny', enabled: true } }),
      fakeVehicle({ id: 'v-off', plateNumber: 'WX 30000', active: false }),
      fakeVehicle({ id: 'v-del', plateNumber: 'WX 40000', deleted: true }),
      fakeVehicle({ id: 'v-carrier-off', plateNumber: 'WX 50000', carrier: { id: 'c-3', name: 'Off', enabled: false } }),
    ],
  });
  repo.users.set('u-op', 'Anna Opiekun');
  const dropStale = jest.fn(async (): Promise<string[] | null> => null);
  // docs/37 decision 9 — a mount syncs (may ADD gpsAgreementScan). The rule
  // itself is `PendingMarksService`'s (pending-marks.service.spec.ts).
  const syncHeld = jest.fn(async (): Promise<string[] | null> => {
    repo.log.push('syncHeld');
    return null;
  });
  const service = new GpsDevicesService(
    repo as unknown as GpsDevicesRepository,
    { dropStale, syncHeld } as unknown as PendingMarksService,
  );
  return { repo, service, dropStale, syncHeld };
}

const FREE = fakeDevice({ id: 'd-free', number: '4412 553 117', gpsId: '864275049183274', notes: 'sprawny, po teście', statusChangedAt: EARLIER });
const SERVICE = fakeDevice({ id: 'd-serwis', number: '4412 553 130', status: 'serwis', statusChangedAt: EARLIER });
const USED = fakeDevice({ id: 'd-used', number: '4412 553 101', gpsId: '864275049183126', status: 'uzywany', vehicleId: 'v-1', statusChangedAt: EARLIER });

function errorOf(err: unknown): { status: number; code: unknown; ext: Record<string, unknown> } {
  const e = err as { getStatus(): number; getResponse(): { extensions?: Record<string, unknown> } };
  const ext = e.getResponse().extensions ?? {};
  return { status: e.getStatus(), code: ext.code, ext };
}

async function failure(p: Promise<unknown>): Promise<{ status: number; code: unknown; ext: Record<string, unknown> }> {
  try {
    await p;
  } catch (e) {
    return errorOf(e);
  }
  throw new Error('expected a rejection');
}

async function audited<T>(fn: () => Promise<T>): Promise<{ out: T; store: AuditContextStore }> {
  const store: AuditContextStore = { actor: 'system', ipAddress: null };
  const out = await AuditContext.run(store, fn);
  return { out, store };
}

describe('GpsDevicesService — list', () => {
  it('items sorted by number with the vehicle, carrier, umowa flag and author; counts over the whole registry', async () => {
    const { service } = setup([SERVICE, USED, FREE]);
    const out = await service.list({});
    expect(out.items.map((d) => d.number)).toEqual(['4412 553 101', '4412 553 117', '4412 553 130']);
    expect(out.items[0]).toEqual({
      id: 'd-used',
      number: '4412 553 101',
      gpsId: '864275049183126',
      status: 'uzywany',
      notes: null,
      vehicle: { id: 'v-1', plateNumber: 'WX 11113', sideNumber: '7', active: true, carrier: { id: 'c-1', name: 'Trans-Pol' } },
      hasApprovedGpsContract: true,
      statusChangedAt: EARLIER.toISOString(),
      statusChangedBy: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(out.items[1]).toMatchObject({ vehicle: null, hasApprovedGpsContract: false, notes: 'sprawny, po teście' });
    expect(out.items[2]).toMatchObject({ id: 'd-serwis', gpsId: null });
    expect(out.counts).toEqual({ uzywany: 1, wolny: 1, serwis: 1 });
  });

  it('q matches the device ID too — case-insensitive substring, like the other fields', async () => {
    const lettered = fakeDevice({ id: 'd-abc', number: 'MOB-9', gpsId: 'AbC-77-XyZ' });
    const { service } = setup([SERVICE, USED, FREE, lettered]);
    expect((await service.list({ q: '183274' })).items.map((d) => d.id)).toEqual(['d-free']);
    expect((await service.list({ q: 'abc-77' })).items.map((d) => d.id)).toEqual(['d-abc']);
    expect((await service.list({ q: 'xYz' })).items.map((d) => d.id)).toEqual(['d-abc']);
  });

  it('status / q narrow the items, never the counts', async () => {
    const { service } = setup([SERVICE, USED, FREE]);
    const byStatus = await service.list({ status: 'serwis' });
    expect(byStatus.items.map((d) => d.id)).toEqual(['d-serwis']);
    expect(byStatus.counts).toEqual({ uzywany: 1, wolny: 1, serwis: 1 });
    expect((await service.list({ q: 'wx 111' })).items.map((d) => d.id)).toEqual(['d-used']);
    expect((await service.list({ q: 'po teście' })).items.map((d) => d.id)).toEqual(['d-free']);
  });

  it('a mounted device without an approved umowa on its vehicle → hasApprovedGpsContract false', async () => {
    const { service } = setup([fakeDevice({ id: 'd-2', number: '9', status: 'uzywany', vehicleId: 'v-2' })]);
    expect((await service.list({})).items[0]).toMatchObject({ vehicle: { id: 'v-2' }, hasApprovedGpsContract: false });
  });

  it('soft-deleted devices are neither listed nor counted', async () => {
    const { service } = setup([FREE, fakeDevice({ id: 'd-gone', number: 'X', deletedAt: EARLIER })]);
    const out = await service.list({});
    expect(out.items.map((d) => d.id)).toEqual(['d-free']);
    expect(out.counts).toEqual({ uzywany: 0, wolny: 1, serwis: 0 });
  });
});

describe('GpsDevicesService — mountable vehicles', () => {
  it('only «włączone» vehicles without a device, any carrier, with the umowa flag', async () => {
    const { service } = setup([USED]);
    const out = await service.mountableVehicles({ limit: 50 });
    expect(out.items).toEqual([
      { id: 'v-2', plateNumber: 'WX 22224', sideNumber: null, carrier: { id: 'c-2', name: 'Inny' }, hasApprovedGpsContract: false },
    ]);
  });

  it('q and limit narrow', async () => {
    const { service } = setup();
    expect((await service.mountableVehicles({ q: 'trans', limit: 50 })).items.map((v) => v.id)).toEqual(['v-1']);
    expect((await service.mountableVehicles({ limit: 1 })).items).toHaveLength(1);
  });
});

describe('GpsDevicesService — create', () => {
  it('a new device is `wolny`, unlinked, with its ID, stamped by the caller', async () => {
    const { service, repo } = setup();
    const out = await service.create(OPIEKUN, { number: '4412 553 120', gpsId: '864275049183300', notes: 'nowy' });
    expect(out).toMatchObject({
      number: '4412 553 120',
      gpsId: '864275049183300',
      status: 'wolny',
      vehicle: null,
      notes: 'nowy',
      statusChangedBy: { id: 'u-op', name: 'Anna Opiekun' },
    });
    expect(repo.devices.get(out.id)).toMatchObject({ gpsId: '864275049183300', vehicleId: null, statusChangedById: 'u-op' });
  });

  it('a live duplicate number → 409 GPS_DEVICE_NUMBER_TAKEN (checked before the ID)', async () => {
    const { service } = setup([FREE]);
    const err = await failure(service.create(ADMIN, { number: '4412 553 117', gpsId: '864275049183274' }));
    expect(err).toMatchObject({ status: 409, code: 'GPS_DEVICE_NUMBER_TAKEN', ext: { device: { id: 'd-free' } } });
  });

  it('a live duplicate ID → 409 GPS_DEVICE_GPS_ID_TAKEN with the holder { id, number, gpsId, status }; nothing written', async () => {
    const { service, repo } = setup([FREE]);
    const err = await failure(service.create(ADMIN, { number: '4412 553 999', gpsId: '864275049183274' }));
    expect(err).toEqual({
      status: 409,
      code: 'GPS_DEVICE_GPS_ID_TAKEN',
      ext: {
        code: 'GPS_DEVICE_GPS_ID_TAKEN',
        device: { id: 'd-free', number: '4412 553 117', gpsId: '864275049183274', status: 'wolny' },
      },
    });
    expect(repo.log).toEqual([]);
  });

  it('the ID is case-sensitive: "abc-1" and "ABC-1" are two IDs', async () => {
    const { service } = setup([fakeDevice({ id: 'd-low', number: 'N-1', gpsId: 'abc-1' })]);
    await expect(service.create(ADMIN, { number: 'N-2', gpsId: 'ABC-1' })).resolves.toMatchObject({ gpsId: 'ABC-1' });
    expect(await failure(service.create(ADMIN, { number: 'N-3', gpsId: 'abc-1' }))).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_GPS_ID_TAKEN',
      ext: { device: { id: 'd-low' } },
    });
  });

  it('the number and the ID of a DELETED device are free again', async () => {
    const { service } = setup([fakeDevice({ id: 'd-gone', number: '4412', gpsId: 'ID-GONE', deletedAt: EARLIER })]);
    await expect(service.create(ADMIN, { number: '4412', gpsId: 'ID-GONE' })).resolves.toMatchObject({ status: 'wolny' });
  });

  it('a concurrent duplicate number (P2002 ["number"]) is mapped too — the last line of defence', async () => {
    const { service, repo } = setup([FREE]);
    jest.spyOn(repo, 'findByNumber').mockResolvedValueOnce(null);
    expect(await failure(service.create(ADMIN, { number: '4412 553 117', gpsId: 'NEW-ID' }))).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_NUMBER_TAKEN',
    });
  });

  it('a concurrent duplicate ID (P2002 ["gpsId"]) → 409 GPS_DEVICE_GPS_ID_TAKEN, code only (no holder)', async () => {
    const { service, repo } = setup([FREE]);
    jest.spyOn(repo, 'findByGpsId').mockResolvedValueOnce(null);
    const err = await failure(service.create(ADMIN, { number: '4412 553 999', gpsId: '864275049183274' }));
    expect(err).toEqual({ status: 409, code: 'GPS_DEVICE_GPS_ID_TAKEN', ext: { code: 'GPS_DEVICE_GPS_ID_TAKEN' } });
  });
});

describe('GpsDevicesService — update (ID and / or note)', () => {
  const NO_ID = fakeDevice({ id: 'd-noid', number: '4412 553 140', notes: 'z formularza', statusChangedAt: EARLIER });

  it('changes the note only (no status stamp); records the before-image and the changed field', async () => {
    const { service, repo } = setup([FREE]);
    const { out, store } = await audited(() => service.update(OPIEKUN, 'd-free', { notes: 'nowa' }));
    expect(out).toMatchObject({ notes: 'nowa', gpsId: '864275049183274', status: 'wolny' });
    expect(repo.devices.get('d-free')?.statusChangedAt).toBe(EARLIER);
    expect(store.before).toMatchObject({ id: 'd-free', notes: 'sprawny, po teście' });
    expect(store.metadata).toEqual({ changes: { notes: { before: 'sprawny, po teście', after: 'nowa' } } });
  });

  it('gives an ID to a device without one; the note untouched', async () => {
    const { service, repo } = setup([NO_ID]);
    const { out, store } = await audited(() => service.update(OPIEKUN, 'd-noid', { gpsId: 'IMEI-1' }));
    expect(out).toMatchObject({ gpsId: 'IMEI-1', notes: 'z formularza', status: 'wolny' });
    expect(repo.devices.get('d-noid')).toMatchObject({ gpsId: 'IMEI-1', statusChangedAt: EARLIER });
    expect(store.metadata).toEqual({ changes: { gpsId: { before: null, after: 'IMEI-1' } } });
  });

  it('changes a set ID and the note together — both in metadata.changes', async () => {
    const { service } = setup([FREE]);
    const { out, store } = await audited(() => service.update(OPIEKUN, 'd-free', { gpsId: '864275049183999', notes: null }));
    expect(out).toMatchObject({ gpsId: '864275049183999', notes: null });
    expect(store.metadata).toEqual({
      changes: {
        gpsId: { before: '864275049183274', after: '864275049183999' },
        notes: { before: 'sprawny, po teście', after: null },
      },
    });
  });

  it('the same values → no write, empty changes (idempotent)', async () => {
    const { service, repo } = setup([FREE]);
    const { out, store } = await audited(() =>
      service.update(OPIEKUN, 'd-free', { gpsId: '864275049183274', notes: 'sprawny, po teście' }),
    );
    expect(out).toMatchObject({ gpsId: '864275049183274' });
    expect(repo.log).toEqual([]);
    expect(store.metadata).toEqual({ changes: {} });
  });

  it("re-sending the device's OWN ID is not a conflict", async () => {
    const { service } = setup([FREE]);
    await expect(service.update(OPIEKUN, 'd-free', { gpsId: '864275049183274', notes: 'x' })).resolves.toMatchObject({ notes: 'x' });
  });

  it("another live device's ID → 409 GPS_DEVICE_GPS_ID_TAKEN with the holder; nothing written", async () => {
    const { service, repo } = setup([FREE, USED, NO_ID]);
    const err = await failure(service.update(OPIEKUN, 'd-noid', { gpsId: '864275049183126', notes: 'x' }));
    expect(err).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_GPS_ID_TAKEN',
      ext: { device: { id: 'd-used', number: '4412 553 101', gpsId: '864275049183126', status: 'uzywany' } },
    });
    expect(repo.devices.get('d-noid')).toMatchObject({ gpsId: null, notes: 'z formularza' });
    expect(repo.log).toEqual([]);
  });

  it('case-sensitive: an ID differing only in case is free', async () => {
    const { service } = setup([fakeDevice({ id: 'd-low', number: 'N-1', gpsId: 'abc-1' }), NO_ID]);
    await expect(service.update(OPIEKUN, 'd-noid', { gpsId: 'ABC-1' })).resolves.toMatchObject({ gpsId: 'ABC-1' });
  });

  it('a concurrent duplicate ID (P2002 ["gpsId"]) → 409 GPS_DEVICE_GPS_ID_TAKEN', async () => {
    const { service, repo } = setup([FREE, NO_ID]);
    jest.spyOn(repo, 'findByGpsId').mockResolvedValueOnce(null);
    expect(await failure(service.update(OPIEKUN, 'd-noid', { gpsId: '864275049183274' }))).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_GPS_ID_TAKEN',
    });
  });

  it('404 for an unknown device; 404 when it is deleted between read and write', async () => {
    const { service, repo } = setup([FREE]);
    await expect(service.update(OPIEKUN, 'nope', { notes: null })).rejects.toThrow(NotFoundException);
    jest.spyOn(repo, 'updateFields').mockResolvedValueOnce(false);
    await expect(service.update(OPIEKUN, 'd-free', { notes: 'x' })).rejects.toThrow(NotFoundException);
  });
});

describe('GpsDevicesService — update: the number (admin only, owner decision 2026-11-06)', () => {
  /** Spies on every repository read the update could make. */
  function readSpies(repo: InMemoryGpsDevicesRepository) {
    return [
      jest.spyOn(repo, 'findById'),
      jest.spyOn(repo, 'findByNumber'),
      jest.spyOn(repo, 'findByGpsId'),
      jest.spyOn(repo, 'updateFields'),
    ];
  }

  it.each([
    ['a new number', { number: '4412 553 999' }],
    ['the current number', { number: '4412 553 117' }],
    ['a new number with a note', { number: '4412 553 999', notes: 'x' }],
  ])('opiekun sending %s → 403 GPS_DEVICE_RENAME_FORBIDDEN before any read or write', async (_name, dto) => {
    const { service, repo } = setup([FREE]);
    const spies = readSpies(repo);
    const { status, code, ext } = await failure(service.update(OPIEKUN, 'd-free', dto));
    expect({ status, code, ext }).toEqual({
      status: 403,
      code: 'GPS_DEVICE_RENAME_FORBIDDEN',
      ext: { code: 'GPS_DEVICE_RENAME_FORBIDDEN' },
    });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(repo.devices.get('d-free')).toMatchObject({ number: '4412 553 117', notes: 'sprawny, po teście' });
    expect(repo.log).toEqual([]);
  });

  it('the 403 does not reveal whether the device exists (an unknown id → 403, not 404)', async () => {
    const { service } = setup([FREE]);
    expect(await failure(service.update(OPIEKUN, 'nope', { number: '1' }))).toMatchObject({ status: 403 });
  });

  it('keyed on the permission, not on the role: a set with gps_devices.rename passes, admin without it does not', async () => {
    const { service } = setup([FREE]);
    const withRename = makeAuthUser('opiekun', { permissions: new Set<Permission>([...OPIEKUN.permissions, 'gps_devices.rename']) });
    await expect(service.update(withRename, 'd-free', { number: 'N-OP' })).resolves.toMatchObject({ number: 'N-OP' });
    const without = makeAuthUser('admin', {
      permissions: new Set<Permission>([...ADMIN.permissions].filter((p) => p !== 'gps_devices.rename')),
    });
    expect(await failure(service.update(without, 'd-free', { number: 'N-ADM' }))).toMatchObject({
      status: 403,
      code: 'GPS_DEVICE_RENAME_FORBIDDEN',
    });
  });

  it('admin renames: the number changes, nothing else (no status stamp); before-image and the number diff are audited', async () => {
    const { service, repo } = setup([USED]);
    const { out, store } = await audited(() => service.update(ADMIN, 'd-used', { number: '4412 553 199' }));
    expect(out).toMatchObject({
      id: 'd-used',
      number: '4412 553 199',
      gpsId: '864275049183126',
      status: 'uzywany',
      vehicle: { id: 'v-1' },
    });
    expect(repo.devices.get('d-used')).toMatchObject({ number: '4412 553 199', statusChangedAt: EARLIER, vehicleId: 'v-1' });
    expect(store.before).toMatchObject({ id: 'd-used', number: '4412 553 101' });
    expect(store.metadata).toEqual({ changes: { number: { before: '4412 553 101', after: '4412 553 199' } } });
    expect(repo.log).toEqual(['update:d-used']);
    // the vehicle now carries the new number (the device is the only home of it)
    expect(repo.deviceOf('v-1')).toMatchObject({ number: '4412 553 199' });
  });

  it('admin: number, ID and note together — all three in metadata.changes', async () => {
    const { service } = setup([FREE]);
    const { out, store } = await audited(() =>
      service.update(ADMIN, 'd-free', { number: 'N-NEW', gpsId: 'ID-NEW', notes: null }),
    );
    expect(out).toMatchObject({ number: 'N-NEW', gpsId: 'ID-NEW', notes: null });
    expect(store.metadata).toEqual({
      changes: {
        number: { before: '4412 553 117', after: 'N-NEW' },
        gpsId: { before: '864275049183274', after: 'ID-NEW' },
        notes: { before: 'sprawny, po teście', after: null },
      },
    });
  });

  it('admin: the same number → no change (no write, empty changes); with a new note only the note is written', async () => {
    const { service, repo } = setup([FREE]);
    const same = await audited(() => service.update(ADMIN, 'd-free', { number: '4412 553 117' }));
    expect(same.out).toMatchObject({ number: '4412 553 117' });
    expect(same.store.metadata).toEqual({ changes: {} });
    expect(repo.log).toEqual([]);
    const withNote = await audited(() => service.update(ADMIN, 'd-free', { number: '4412 553 117', notes: 'n' }));
    expect(withNote.store.metadata).toEqual({ changes: { notes: { before: 'sprawny, po teście', after: 'n' } } });
  });

  it("another live device's number → 409 GPS_DEVICE_NUMBER_TAKEN with the holder; nothing written", async () => {
    const { service, repo } = setup([FREE, USED]);
    const err = await failure(service.update(ADMIN, 'd-free', { number: '4412 553 101', notes: 'x' }));
    expect(err).toEqual({
      status: 409,
      code: 'GPS_DEVICE_NUMBER_TAKEN',
      ext: {
        code: 'GPS_DEVICE_NUMBER_TAKEN',
        device: { id: 'd-used', number: '4412 553 101', gpsId: '864275049183126', status: 'uzywany' },
      },
    });
    expect(repo.devices.get('d-free')).toMatchObject({ number: '4412 553 117', notes: 'sprawny, po teście' });
    expect(repo.log).toEqual([]);
  });

  it('the number of a DELETED device is free for a rename', async () => {
    const { service } = setup([FREE, fakeDevice({ id: 'd-gone', number: 'N-GONE', deletedAt: EARLIER })]);
    await expect(service.update(ADMIN, 'd-free', { number: 'N-GONE' })).resolves.toMatchObject({ number: 'N-GONE' });
  });

  it("another live device's ID → 409 GPS_DEVICE_NUMBER_IS_GPS_ID with that device; case-sensitive; nothing written", async () => {
    const { service, repo } = setup([FREE, fakeDevice({ id: 'd-abc', number: 'MOB-9', gpsId: 'AbC-77' })]);
    const err = await failure(service.update(ADMIN, 'd-free', { number: 'AbC-77' }));
    expect(err).toEqual({
      status: 409,
      code: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
      ext: {
        code: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
        device: { id: 'd-abc', number: 'MOB-9', gpsId: 'AbC-77', status: 'wolny' },
      },
    });
    expect(repo.log).toEqual([]);
    await expect(service.update(ADMIN, 'd-free', { number: 'abc-77' })).resolves.toMatchObject({ number: 'abc-77' });
  });

  it('a number match wins over an ID match (NUMBER_TAKEN, like create)', async () => {
    const { service } = setup([FREE, USED, fakeDevice({ id: 'd-x', number: 'N-X', gpsId: '4412 553 101' })]);
    expect(await failure(service.update(ADMIN, 'd-free', { number: '4412 553 101' }))).toMatchObject({
      code: 'GPS_DEVICE_NUMBER_TAKEN',
      ext: { device: { id: 'd-used' } },
    });
  });

  it("the device's OWN ID counts as it will be after the PATCH: kept or set → 409, replaced → ok", async () => {
    const { service } = setup([FREE]);
    expect(await failure(service.update(ADMIN, 'd-free', { number: '864275049183274' }))).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
      ext: { device: { id: 'd-free' } },
    });
    expect(await failure(service.update(ADMIN, 'd-free', { number: 'SAME-1', gpsId: 'SAME-1' }))).toMatchObject({
      code: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
      ext: { device: { id: 'd-free' } },
    });
    await expect(
      service.update(ADMIN, 'd-free', { number: '864275049183274', gpsId: 'IMEI-NEW' }),
    ).resolves.toMatchObject({ number: '864275049183274', gpsId: 'IMEI-NEW' });
  });

  it('a concurrent rename to the same number (P2002 ["number"]) → 409 GPS_DEVICE_NUMBER_TAKEN, code only', async () => {
    const { service, repo } = setup([FREE, USED]);
    jest.spyOn(repo, 'findByNumber').mockResolvedValueOnce(null);
    const err = await failure(service.update(ADMIN, 'd-free', { number: '4412 553 101' }));
    expect(err).toEqual({ status: 409, code: 'GPS_DEVICE_NUMBER_TAKEN', ext: { code: 'GPS_DEVICE_NUMBER_TAKEN' } });
    expect(repo.devices.get('d-free')?.number).toBe('4412 553 117');
  });
});

describe('GpsDevicesService — mount', () => {
  it('wolny → uzywany in the vehicle; stamped; locked first', async () => {
    const { service, repo } = setup([FREE]);
    const { out, store } = await audited(() => service.mount(OPIEKUN, 'd-free', { vehicleId: 'v-2', notes: 'zamontowany' }));
    expect(out).toMatchObject({ status: 'uzywany', vehicle: { id: 'v-2', plateNumber: 'WX 22224' }, notes: 'zamontowany' });
    expect(repo.devices.get('d-free')).toMatchObject({ vehicleId: 'v-2', statusChangedById: 'u-op' });
    expect(repo.log.indexOf('lock:v-2')).toBeLessThan(repo.log.indexOf('mount:d-free'));
    expect(store.metadata).toEqual({ vehicle: { id: 'v-2', plateNumber: 'WX 22224', sideNumber: null } });
    expect(store.before).toMatchObject({ status: 'wolny' });
  });

  it('no umowa GPS on the vehicle is NOT a blocker (a web hint, docs/14 §20.9.2)', async () => {
    const { service } = setup([FREE]);
    await expect(service.mount(ADMIN, 'd-free', { vehicleId: 'v-2' })).resolves.toMatchObject({
      hasApprovedGpsContract: false,
    });
  });

  it('serwis → 409 GPS_DEVICE_IN_SERVICE', async () => {
    const { service } = setup([SERVICE]);
    expect(await failure(service.mount(ADMIN, 'd-serwis', { vehicleId: 'v-2' }))).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_IN_SERVICE',
    });
  });

  it('uzywany elsewhere → 409 GPS_DEVICE_MOUNTED_ELSEWHERE with the vehicle; in the same vehicle → idempotent', async () => {
    const { service, repo } = setup([USED]);
    expect(await failure(service.mount(ADMIN, 'd-used', { vehicleId: 'v-2' }))).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_MOUNTED_ELSEWHERE',
      // docs/32 — the side number rides beside the plate; only the identity leaves.
      ext: { vehicle: { id: 'v-1', plateNumber: 'WX 11113', sideNumber: '7' } },
    });
    await expect(service.mount(ADMIN, 'd-used', { vehicleId: 'v-1' })).resolves.toMatchObject({ status: 'uzywany' });
    expect(repo.log).toEqual([]);
  });

  it.each([
    ['v-off', 'wyłączony'],
    ['v-del', 'soft-deleted'],
    ['v-carrier-off', 'carrier not aktywny'],
    ['v-missing', 'missing'],
  ])('vehicle %s (%s) → 422 GPS_DEVICE_VEHICLE_NOT_MOUNTABLE, nothing written', async (vehicleId) => {
    const { service, repo } = setup([FREE]);
    expect(await failure(service.mount(ADMIN, 'd-free', { vehicleId }))).toMatchObject({
      status: 422,
      code: 'GPS_DEVICE_VEHICLE_NOT_MOUNTABLE',
    });
    expect(repo.devices.get('d-free')).toMatchObject({ status: 'wolny', vehicleId: null });
  });

  it('a vehicle that already has a device → 409 GPS_DEVICE_VEHICLE_HAS_DEVICE', async () => {
    const { service } = setup([FREE, USED]);
    expect(await failure(service.mount(ADMIN, 'd-free', { vehicleId: 'v-1' }))).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_VEHICLE_HAS_DEVICE',
      ext: { device: { id: 'd-used' }, vehicle: { id: 'v-1' } },
    });
  });

  it('a concurrent change of the device (conditional update misses) → the 409 of its new state', async () => {
    const { service, repo } = setup([FREE]);
    jest.spyOn(repo, 'mountIfFree').mockImplementationOnce(async () => {
      repo.devices.set('d-free', { ...FREE, status: 'serwis' });
      return false;
    });
    expect(await failure(service.mount(ADMIN, 'd-free', { vehicleId: 'v-2' }))).toMatchObject({ code: 'GPS_DEVICE_IN_SERVICE' });
  });

  it('a concurrent device on the vehicle (P2002 ["vehicleId"]) → 409 GPS_DEVICE_VEHICLE_HAS_DEVICE', async () => {
    const { service, repo } = setup([FREE]);
    jest.spyOn(repo, 'mountIfFree').mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002', meta: { target: ['vehicleId'] } }),
    );
    expect(await failure(service.mount(ADMIN, 'd-free', { vehicleId: 'v-2' }))).toMatchObject({
      code: 'GPS_DEVICE_VEHICLE_HAS_DEVICE',
      ext: { vehicle: { id: 'v-2', plateNumber: 'WX 22224', sideNumber: null } },
    });
  });
});

describe('GpsDevicesService — unmount', () => {
  it.each(['wolny', 'serwis'] as const)('uzywany → %s; the vehicle loses the device', async (to) => {
    const { service, repo } = setup([USED]);
    const { out, store } = await audited(() => service.unmount(OPIEKUN, 'd-used', { to }));
    expect(out).toMatchObject({ status: to, vehicle: null });
    expect(repo.devices.get('d-used')).toMatchObject({ vehicleId: null, statusChangedById: 'u-op' });
    expect(store.metadata).toEqual({ vehicle: { id: 'v-1', plateNumber: 'WX 11113', sideNumber: '7' }, to });
  });

  it.each([['wolny', FREE] as const, ['serwis', SERVICE] as const])('%s (not mounted) → 422 GPS_DEVICE_NOT_MOUNTED', async (_s, device) => {
    const { service } = setup([device]);
    expect(await failure(service.unmount(ADMIN, device.id, { to: 'wolny' }))).toMatchObject({
      status: 422,
      code: 'GPS_DEVICE_NOT_MOUNTED',
    });
  });
});

describe('GpsDevicesService — serwis ⇄ wolny', () => {
  it('wolny → serwis → wolny, each stamped by the caller', async () => {
    const { service, repo } = setup([FREE]);
    await expect(service.toService(OPIEKUN, 'd-free', { notes: 'nie łapie GSM' })).resolves.toMatchObject({
      status: 'serwis',
      notes: 'nie łapie GSM',
    });
    expect(repo.devices.get('d-free')).toMatchObject({ statusChangedById: 'u-op' });
    await expect(service.toFree(ADMIN, 'd-free', {})).resolves.toMatchObject({ status: 'wolny', notes: 'nie łapie GSM' });
    expect(repo.devices.get('d-free')).toMatchObject({ statusChangedById: 'u-admin' });
  });

  it('a mounted device → 409 GPS_DEVICE_NOT_FREE (unmount instead)', async () => {
    const { service } = setup([USED]);
    expect(await failure(service.toService(ADMIN, 'd-used', {}))).toMatchObject({ status: 409, code: 'GPS_DEVICE_NOT_FREE' });
    expect(await failure(service.toFree(ADMIN, 'd-used', {}))).toMatchObject({ status: 409, code: 'GPS_DEVICE_NOT_FREE' });
  });

  it('the same state is a no-op (no stamp) — a given note is still saved', async () => {
    const { service, repo } = setup([SERVICE]);
    await expect(service.toService(ADMIN, 'd-serwis', {})).resolves.toMatchObject({ status: 'serwis' });
    expect(repo.devices.get('d-serwis')?.statusChangedAt).toBe(EARLIER);
    await service.toService(ADMIN, 'd-serwis', { notes: 'czeka na część' });
    expect(repo.devices.get('d-serwis')).toMatchObject({ notes: 'czeka na część', statusChangedAt: EARLIER });
  });
});

describe('GpsDevicesService — delete', () => {
  it.each([['wolny', FREE] as const, ['serwis', SERVICE] as const])('%s → soft-deleted; gone from the list; its number and ID free again', async (_s, device) => {
    const { service } = setup([device]);
    await service.remove(device.id);
    expect((await service.list({})).items).toEqual([]);
    await expect(service.create(ADMIN, { number: device.number, gpsId: device.gpsId ?? 'ID-NEW' })).resolves.toMatchObject({
      status: 'wolny',
    });
  });

  it('a mounted device → 409 GPS_DEVICE_DELETE_FORBIDDEN_STATE', async () => {
    const { service, repo } = setup([USED]);
    expect(await failure(service.remove('d-used'))).toMatchObject({
      status: 409,
      code: 'GPS_DEVICE_DELETE_FORBIDDEN_STATE',
      ext: { vehicle: { id: 'v-1' } },
    });
    expect(repo.devices.get('d-used')?.deletedAt).toBeNull();
  });

  it('404 for an unknown / already deleted device', async () => {
    const { service } = setup([fakeDevice({ id: 'd-gone', number: 'G', deletedAt: EARLIER })]);
    await expect(service.remove('d-gone')).rejects.toThrow(NotFoundException);
  });
});

describe('GpsDevicesService — invariant uzywany ⇔ linked over a full life cycle', () => {
  it('every step keeps (status = uzywany) = (vehicleId set)', async () => {
    const { service, repo } = setup();
    const check = (): void => {
      for (const d of repo.devices.values()) expect(d.status === 'uzywany').toBe(d.vehicleId !== null);
    };
    const created = await service.create(ADMIN, { number: 'L-1', gpsId: 'L-ID' });
    check();
    await service.mount(ADMIN, created.id, { vehicleId: 'v-2' });
    check();
    await service.unmount(ADMIN, created.id, { to: 'serwis' });
    check();
    await service.toFree(ADMIN, created.id, {});
    check();
    await service.mount(ADMIN, created.id, { vehicleId: 'v-1' });
    check();
    await service.unmount(ADMIN, created.id, { to: 'wolny' });
    await service.remove(created.id);
    check();
    expect((await service.list({})).counts).toEqual({ uzywany: 0, wolny: 0, serwis: 0 });
  });
});

describe('GpsDevicesService — «Do uzupełnienia» mark gpsAgreementScan (docs/37 §4.6, §5.2 decision 9)', () => {
  it('unmount re-checks the vehicle\'s non-field marks, after the device left it', async () => {
    const { service, repo, dropStale } = setup([USED]);
    await audited(() => service.unmount(ADMIN, 'd-used', { to: 'wolny' }));
    expect(dropStale).toHaveBeenCalledWith('vehicle', 'v-1');
    expect(repo.devices.get('d-used')).toMatchObject({ vehicleId: null });
  });

  it('a mount syncs the marks of the vehicle AFTER the device is in it (may add gpsAgreementScan)', async () => {
    const { service, repo, dropStale, syncHeld } = setup([FREE]);
    await audited(() => service.mount(ADMIN, 'd-free', { vehicleId: 'v-2' }));
    expect(syncHeld).toHaveBeenCalledTimes(1);
    expect(syncHeld).toHaveBeenCalledWith('vehicle', 'v-2');
    expect(repo.log.indexOf('mount:d-free')).toBeLessThan(repo.log.indexOf('syncHeld'));
    expect(dropStale).not.toHaveBeenCalled();
  });

  it('the idempotent re-mount into the same vehicle syncs nothing', async () => {
    const { service, syncHeld } = setup([USED]);
    await audited(() => service.mount(ADMIN, 'd-used', { vehicleId: 'v-1' }));
    expect(syncHeld).not.toHaveBeenCalled();
  });

  it.each([
    ['in service', 'd-serwis', 'v-2'],
    ['mounted elsewhere', 'd-used', 'v-2'],
    ['vehicle not mountable', 'd-free', 'v-off'],
  ])('a refused mount (%s) syncs nothing', async (_label, deviceId, vehicleId) => {
    const { service, syncHeld } = setup([FREE, USED, SERVICE]);
    await failure(service.mount(ADMIN, deviceId, { vehicleId }));
    expect(syncHeld).not.toHaveBeenCalled();
  });

  it('an unmount stays drop-only (never adds a mark)', async () => {
    const { service, syncHeld } = setup([USED]);
    await audited(() => service.unmount(ADMIN, 'd-used', { to: 'serwis' }));
    expect(syncHeld).not.toHaveBeenCalled();
  });

  it('a refused unmount (not mounted) re-checks nothing', async () => {
    const { service, dropStale } = setup([FREE]);
    await failure(service.unmount(ADMIN, 'd-free', { to: 'wolny' }));
    expect(dropStale).not.toHaveBeenCalled();
  });
});
