/**
 * DB-backed checks of the GPS device registry's real Prisma queries (docs/31
 * stage 10) — the unit specs run the services over an in-memory fake, this one
 * runs `GpsDevicesRepository`, `VehicleGpsLinkService`, `GpsDevicesService`
 * and the readers that switched to the device (`VehiclesRepository`,
 * `KontrolaRepository`) against Postgres with the stage-9 migration:
 *   - P2002 targets of the partial unique live number / unique `vehicleId`
 *     and their 409 mapping;
 *   - the soft-delete extension on `GpsDevice` (`SOFT_DELETE_MODELS`):
 *     live-only reads and counts, a deleted number is free again;
 *   - conditional transitions, `FOR UPDATE` inside a transaction (the
 *     stage-10 dual-write into the old vehicle column `gpsMobilePhone` ended
 *     with the column — docs/31 stage 12, migration
 *     `20261105150000_drop_vehicle_gps_mobile_phone`; a test pins the drop);
 *   - the mount dialog's vehicle filter and the registry list join;
 *   - stage 16 — the device ID `gpsId`: P2002 `["gpsId"]` of the live partial
 *     unique on create AND update, case-sensitivity, the `?q=` match, the ID
 *     in `VehicleRow.gpsDevice`, the vehicle form's NUMBER_IS_GPS_ID guard;
 *   - 2026-11-06 — the admin rename: P2002 `["number"]` on update, the
 *     service writes the new number.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database.
 */

import { prisma } from '@magguarantee/database';

import { gpsUniqueViolation } from '../src/modules/gps-devices/gps-devices.errors';
import { GpsDevicesRepository } from '../src/modules/gps-devices/gps-devices.repository';
import { GpsDevicesService } from '../src/modules/gps-devices/gps-devices.service';
import { VehicleGpsLinkService } from '../src/modules/gps-devices/vehicle-gps-link.service';
import { KontrolaRepository } from '../src/modules/opiekun/kontrola.repository';
import { PendingMarksRepository } from '../src/modules/pending-marks/pending-marks.repository';
import { PendingMarksService } from '../src/modules/pending-marks/pending-marks.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { VehiclesRepository } from '../src/modules/vehicles/vehicles.repository';
import { makeAuthUser } from '../src/common/testing/make-auth-user';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `T10-${RUN}-${s}`;

function httpCode(err: unknown): unknown {
  return (err as { getResponse?: () => { extensions?: { code?: unknown } } }).getResponse?.().extensions?.code;
}

function httpExtensions(err: unknown): Record<string, unknown> | undefined {
  return (err as { getResponse?: () => { extensions?: Record<string, unknown> } }).getResponse?.().extensions;
}

async function rejectionOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describeIfDb('GPS device registry — real Prisma queries (docs/31 stage 10)', () => {
  const prismaService = new PrismaService();
  const repo = new GpsDevicesRepository(prismaService);
  const link = new VehicleGpsLinkService(repo);
  const service = new GpsDevicesService(
    repo,
    new PendingMarksService(new PendingMarksRepository(prismaService)),
  );
  const vehicles = new VehiclesRepository(prismaService);
  const kontrola = new KontrolaRepository(prismaService);

  const ids = { users: [] as string[], carrier: '', vA: '', vB: '', vOff: '' };
  let actor: ReturnType<typeof makeAuthUser>;

  async function vehicle(plate: string, active = true): Promise<string> {
    const v = await prisma.vehicle.create({
      data: {
        carrierId: ids.carrier,
        plateNumber: n(plate),
        active,
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        rateDe: 0.5,
        rateUe: 0.5,
        rateExport: 0.5,
        rateImport: 0.5,
      },
    });
    return v.id;
  }

  beforeAll(async () => {
    const op = await prisma.user.create({
      data: { login: n('op'), email: `${n('op')}@example.com`, passwordHash: 'x', role: 'opiekun', name: 'Op T10' },
    });
    const cu = await prisma.user.create({
      data: { login: n('car'), email: `${n('car')}@example.com`, passwordHash: 'x', role: 'przewoznik', name: 'Carrier T10' },
    });
    ids.users.push(op.id, cu.id);
    actor = makeAuthUser('opiekun', { sub: op.id });
    const carrier = await prisma.carrier.create({
      data: {
        userId: cu.id,
        opiekunId: op.id,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'T',
        phone: '+480000',
        ordersEmail: 'o@example.com',
        accountEur: 'PL00',
        insuranceValue: 1,
        companyAddress: 'ul. Testowa 1',
      },
    });
    ids.carrier = carrier.id;
    ids.vA = await vehicle('A');
    ids.vB = await vehicle('B');
    ids.vOff = await vehicle('OFF', false);
    await prisma.vehicleAttachment.create({
      data: {
        vehicleId: ids.vA,
        category: 'gps',
        storageKey: `t10/${RUN}/a.pdf`,
        fileName: 'umowa.pdf',
        mimeType: 'application/pdf',
        size: 1,
        status: 'approved',
        // A stale past date (umowa GPS has no expiry since 2026-11-12): the
        // predicate never reads it — approved + live counts.
        expiresAt: new Date('2020-01-01T00:00:00.000Z'),
      },
    });
  });

  afterAll(async () => {
    const vehicleIds = [ids.vA, ids.vB, ids.vOff].filter(Boolean);
    await prisma.gpsDevice.deleteMany({ where: { number: { startsWith: `T10-${RUN}-` } } });
    await prisma.vehicleAttachment.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
    if (ids.carrier) await prisma.carrier.deleteMany({ where: { id: ids.carrier } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('docs/31 stage 12 — the vehicles table has no device-number column any more (the registry is the only home)', async () => {
    const cols = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'vehicles' AND column_name = 'gpsMobilePhone'`;
    expect(cols).toEqual([]);
  });

  it('create + duplicate live number → P2002 ["number"] → GPS_DEVICE_NUMBER_TAKEN', async () => {
    const d = await repo.create({
      number: n('FREE'),
      gpsId: n('ID-FREE'),
      status: 'wolny',
      vehicleId: null,
      notes: 'sprawny',
      stamp: { at: new Date(), byId: actor.sub },
    });
    expect(d).toMatchObject({
      gpsId: n('ID-FREE'),
      status: 'wolny',
      vehicle: null,
      statusChangedBy: { id: actor.sub, name: 'Op T10' },
    });
    const caught = await rejectionOf(
      repo.create({ number: n('FREE'), gpsId: null, status: 'wolny', vehicleId: null, notes: null, stamp: { at: new Date(), byId: null } }),
    );
    expect(httpCode(gpsUniqueViolation(caught))).toBe('GPS_DEVICE_NUMBER_TAKEN');
    await expect(service.create(actor, { number: n('FREE'), gpsId: n('ID-NEW') })).rejects.toMatchObject({ status: 409 });
  });

  it('device ID: P2002 ["gpsId"] on create AND update → GPS_DEVICE_GPS_ID_TAKEN; case-sensitive; pre-check names the holder; ?q= matches it', async () => {
    const stamp = { at: new Date(), byId: null };
    const dup = await rejectionOf(
      repo.create({ number: n('DUP-ID'), gpsId: n('ID-FREE'), status: 'wolny', vehicleId: null, notes: null, stamp }),
    );
    expect((dup as { meta?: { target?: unknown } }).meta?.target).toEqual(['gpsId']);
    expect(httpCode(gpsUniqueViolation(dup))).toBe('GPS_DEVICE_GPS_ID_TAKEN');

    // another casing is another ID
    const other = await repo.create({ number: n('OTHER'), gpsId: n('id-free'), status: 'wolny', vehicleId: null, notes: null, stamp });
    expect(other.gpsId).toBe(n('id-free'));

    const upd = await rejectionOf(repo.updateFields(other.id, { gpsId: n('ID-FREE') }));
    expect((upd as { meta?: { target?: unknown } }).meta?.target).toEqual(['gpsId']);
    expect(httpCode(gpsUniqueViolation(upd))).toBe('GPS_DEVICE_GPS_ID_TAKEN');

    // the admin rename (2026-11-06): a live number on update → P2002 → GPS_DEVICE_NUMBER_TAKEN
    const ren = await rejectionOf(repo.updateFields(other.id, { number: n('FREE') }));
    expect(httpCode(gpsUniqueViolation(ren))).toBe('GPS_DEVICE_NUMBER_TAKEN');

    const holder = (await repo.findByNumber(n('FREE')))!;
    const pre = await rejectionOf(service.create(actor, { number: n('DUP-ID'), gpsId: n('ID-FREE') }));
    expect(httpExtensions(pre)).toEqual({
      code: 'GPS_DEVICE_GPS_ID_TAKEN',
      device: { id: holder.id, number: n('FREE'), gpsId: n('ID-FREE'), status: 'wolny' },
    });
    expect(await repo.findByGpsId(n('ID-FREE'))).toMatchObject({ id: holder.id });
    expect(await repo.findByGpsId(n('Id-Free'))).toBeNull();

    // the service update through the real query, inside a transaction
    await prismaService.inTransaction(() => service.update(actor, other.id, { gpsId: n('ID-OTHER'), notes: 'z ID' }));
    expect(await repo.findById(other.id)).toMatchObject({ gpsId: n('ID-OTHER'), notes: 'z ID', statusChangedAt: other.statusChangedAt });
    await prismaService.inTransaction(() => service.update(makeAuthUser('admin'), other.id, { number: n('OTHER-R') }));
    expect(await repo.findById(other.id)).toMatchObject({ number: n('OTHER-R'), gpsId: n('ID-OTHER') });
    const { items } = await service.list({ q: `${RUN}-id-oth` });
    expect(items.map((d) => d.id)).toEqual([other.id]);

    expect(await repo.softDeleteIfUnmounted(other.id)).toBe(true);
  });

  it('vehicle form link: create `uzywany` in one transaction with FOR UPDATE; VehicleRow.gpsDevice', async () => {
    const plan = await link.plan(null, n('A-DEV'));
    expect(plan.kind).toBe('create');
    await link.transaction(async () => {
      const row = (await vehicles.findById(ids.vA))!;
      await link.apply(row, plan, actor.sub);
    });
    const row = await vehicles.findById(ids.vA);
    expect(row?.gpsDevice).toMatchObject({ number: n('A-DEV'), gpsId: null, status: 'uzywany' });
    expect(row).not.toHaveProperty('gpsMobilePhone');
  });

  it('the ID set in the registry reaches VehicleRow.gpsDevice; the form refuses that ID typed as a number', async () => {
    const dev = (await repo.findByNumber(n('A-DEV')))!;
    await prismaService.inTransaction(() => service.update(actor, dev.id, { gpsId: n('ID-A') }));
    expect((await vehicles.findById(ids.vA))?.gpsDevice).toEqual({
      id: dev.id,
      number: n('A-DEV'),
      gpsId: n('ID-A'),
      status: 'uzywany',
    });
    const err = await rejectionOf(link.plan(null, n('ID-A')));
    expect(httpExtensions(err)).toMatchObject({ code: 'GPS_DEVICE_NUMBER_IS_GPS_ID', device: { id: dev.id, number: n('A-DEV') } });
  });

  it('a second device on the same vehicle → P2002 ["vehicleId"] → GPS_DEVICE_VEHICLE_HAS_DEVICE', async () => {
    const free = await repo.findByNumber(n('FREE'));
    let caught: unknown;
    try {
      await repo.mountIfFree(free!.id, ids.vA, { at: new Date(), byId: null });
    } catch (e) {
      caught = e;
    }
    expect(httpCode(gpsUniqueViolation(caught, { vehicle: { id: ids.vA, plateNumber: 'A', sideNumber: null } }))).toBe(
      'GPS_DEVICE_VEHICLE_HAS_DEVICE',
    );
    expect((await repo.findById(free!.id))?.status).toBe('wolny');
  });

  it('the registry list joins the vehicle, carrier and the approved (expired) umowa; counts are live-only', async () => {
    const { items, counts } = await service.list({ q: n('A') });
    const a = items.find((d) => d.number === n('A-DEV'));
    expect(a).toMatchObject({
      vehicle: { id: ids.vA, plateNumber: n('A'), active: true, carrier: { id: ids.carrier, name: 'Carrier T10' } },
      hasApprovedGpsContract: true,
    });
    expect(counts.uzywany).toBeGreaterThanOrEqual(1);
    expect(counts.wolny).toBeGreaterThanOrEqual(1);
  });

  it('mountable vehicles: włączone, without a device (A has one, OFF is wyłączony)', async () => {
    const { items } = await service.mountableVehicles({ q: `T10-${RUN}`, limit: 50 });
    expect(items.map((v) => v.id)).toEqual([ids.vB]);
  });

  it('registry mount → unmount → serwis ⇄ wolny inside a transaction (FOR UPDATE)', async () => {
    const free = (await repo.findByNumber(n('FREE')))!;
    await prismaService.inTransaction(() => service.mount(actor, free.id, { vehicleId: ids.vB }));
    const mounted = await vehicles.findById(ids.vB);
    expect(mounted?.gpsDevice).toMatchObject({ id: free.id, number: n('FREE'), status: 'uzywany' });
    // docs/37 decision 9 — B has no umowa GPS: the mount adds the mark (same transaction).
    expect(mounted?.pendingFields).toEqual(['gpsAgreementScan']);
    await prismaService.inTransaction(() => service.unmount(actor, free.id, { to: 'serwis' }));
    const unmounted = await vehicles.findById(ids.vB);
    expect(unmounted?.gpsDevice).toBeNull();
    // …and the unmount drops it again (docs/37 §4.6).
    expect(unmounted?.pendingFields).toEqual([]);
    await expect(prismaService.inTransaction(() => service.toFree(actor, free.id, {}))).resolves.toMatchObject({
      status: 'wolny',
    });
    await expect(
      prismaService.inTransaction(() => service.mount(actor, free.id, { vehicleId: ids.vOff })),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('Kontrola reads the device status and counts free devices (soft-deleted excluded)', async () => {
    const before = await kontrola.countFreeGpsDevices();
    const extra = await repo.create({ number: n('EXTRA'), gpsId: null, status: 'wolny', vehicleId: null, notes: null, stamp: { at: new Date(), byId: null } });
    expect(await kontrola.countFreeGpsDevices()).toBe(before + 1);
    expect(await repo.softDeleteIfUnmounted(extra.id)).toBe(true);
    expect(await kontrola.countFreeGpsDevices()).toBe(before);
    const rows = await kontrola.listVehicles({ opiekunId: actor.sub });
    expect(rows.find((r) => r.id === ids.vA)?.gpsDevice).toEqual({ status: 'uzywany' });
    expect(rows.find((r) => r.id === ids.vB)?.gpsDevice).toBeNull();
    // docs/37 decision 8 — A2 reads only the device: A's umowa GPS is no longer loaded.
    expect(rows.find((r) => r.id === ids.vA)?.attachments).toEqual([]);
  });

  it('soft delete: a mounted device cannot be deleted; a deleted number and ID can be created again', async () => {
    const mounted = (await repo.findByNumber(n('A-DEV')))!;
    expect(await repo.softDeleteIfUnmounted(mounted.id)).toBe(false);
    const free = (await repo.findByNumber(n('FREE')))!;
    await prismaService.inTransaction(() => service.remove(free.id));
    expect(await repo.findByNumber(n('FREE'))).toBeNull();
    expect(await repo.findByGpsId(n('ID-FREE'))).toBeNull();
    await expect(service.create(actor, { number: n('FREE'), gpsId: n('ID-FREE') })).resolves.toMatchObject({
      status: 'wolny',
      gpsId: n('ID-FREE'),
    });
  });

  it('vehicle soft-delete release, then the create-rollback helpers (restore / hard delete)', async () => {
    const released = await link.releaseForDeletedVehicle(ids.vA, actor.sub);
    expect(released).toMatchObject({ number: n('A-DEV'), status: 'wolny' });
    expect((await vehicles.findById(ids.vA))?.gpsDevice).toBeNull();

    const dev = (await repo.findByNumber(n('A-DEV')))!;
    const stamp = { at: dev.statusChangedAt, byId: dev.statusChangedById };
    const applied = await link.transaction(async () =>
      link.apply((await vehicles.findById(ids.vB))!, await link.plan(null, n('A-DEV')), actor.sub),
    );
    expect(applied.mounted?.id).toBe(dev.id);
    await link.undo(applied);
    expect(await repo.findById(dev.id)).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedAt: stamp.at });

    const created = await link.transaction(async () =>
      link.apply((await vehicles.findById(ids.vB))!, await link.plan(null, n('ROLLBACK')), actor.sub),
    );
    await link.undo(created);
    expect(await prisma.gpsDevice.count({ where: { number: n('ROLLBACK') } })).toBe(0);
  });
});
