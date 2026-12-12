/**
 * docs/39 stage 2 — «Usuń trwale» of a carrier against real Postgres.
 *
 *   - a LIVE carrier without history goes for good with everything of it,
 *     soft-deleted rows included: vehicles (one soft-deleted), drivers (one
 *     soft-deleted), a trailer, the attachments of all four kinds (soft-deleted
 *     rows too), daily km, planista transfers of every status AND the
 *     assignment journal that RESTRICTs them, the User with its refresh token
 *     and push subscription; the GPS device mounted in its fleet is `wolny`,
 *     stamped by the actor; an audit row of the carrier's User survives with
 *     `userId = NULL` (the append-only trigger lets exactly that through); the
 *     MinIO keys reach the cleanup only after the commit; the login is free;
 *   - an ARCHIVED carrier without history goes too (its GPS was released by
 *     the archive already); its login stops being «archived»;
 *   - a carrier whose only history is a SOFT-DELETED wyjazd → 409
 *     `CARRIER_HAS_REFERENCES` with the counts, nothing deleted.
 *
 * Creates its own rows (unique suffix) and removes what survives. Skipped
 * when `DATABASE_URL` is not set. Run it against a scratch database migrated
 * to the worktree's schema (audit rows stay behind — the table is
 * append-only).
 */

import { prisma } from '@magguarantee/database';

import { AuditContext, type AuditContextStore } from '../src/common/audit/audit-context';
import { makeAuthUser } from '../src/common/testing/make-auth-user';
import type { PasswordService } from '../src/modules/auth/password.service';
import type { CarrierAttachmentsService } from '../src/modules/carriers/carrier-attachments.service';
import { CarriersRepository } from '../src/modules/carriers/carriers.repository';
import { CarriersService } from '../src/modules/carriers/carriers.service';
import { GpsDevicesRepository } from '../src/modules/gps-devices/gps-devices.repository';
import { VehicleGpsLinkService } from '../src/modules/gps-devices/vehicle-gps-link.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { UsersRepository } from '../src/modules/users/users.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `HDDB-${RUN}-${s}`;
const GONE = new Date('2026-10-01T10:00:00.000Z');

describeIfDb('carrier «Usuń trwale» (real Postgres, docs/39 stage 2)', () => {
  const prismaService = new PrismaService();
  const carriersRepo = new CarriersRepository(prismaService);
  /** The after-commit MinIO cleanup — records what it was asked to remove. */
  const removed: Array<{ keys: readonly string[]; carrierId: string }> = [];
  const carrierFiles = {
    removeStoredObjects: async (keys: readonly string[], ctx: { carrierId: string }) => {
      removed.push({ keys, carrierId: ctx.carrierId });
      return keys.length;
    },
  } as unknown as CarrierAttachmentsService;
  const svc = new CarriersService(
    carriersRepo,
    {} as UsersRepository,
    {} as PasswordService,
    carrierFiles,
    new VehicleGpsLinkService(new GpsDevicesRepository(prismaService)),
  );

  const ids = {
    users: [] as string[],
    carriers: [] as string[],
    trailerTypes: [] as string[],
    gps: [] as string[],
  };
  const who = { op: '', p1: '', p2: '', admin: '' };
  /** Carrier A — live, no history, the full fixture. */
  const a = {
    id: '',
    userId: '',
    vLive: '',
    vGone: '',
    dLive: '',
    dGone: '',
    trailer: '',
    gps: '',
    auditRow: '',
    keys: [] as string[],
  };
  /** Carrier B — archived (through the service), no history. */
  const b = { id: '', userId: '', vehicle: '', gps: '' };
  /** Carrier C — its only history is a soft-deleted wyjazd. */
  const c = { id: '', vehicle: '', driver: '', trailer: '', delegation: '' };

  async function user(tag: string, role: 'opiekun' | 'przewoznik' | 'admin' | 'planista'): Promise<string> {
    const u = await prisma.user.create({
      data: { login: n(tag), email: `${n(tag)}@example.com`, passwordHash: 'x', role, name: tag },
      select: { id: true },
    });
    ids.users.push(u.id);
    return u.id;
  }

  async function carrier(tag: string): Promise<{ id: string; userId: string }> {
    const userId = await user(tag, 'przewoznik');
    const row = await prisma.carrier.create({
      data: {
        userId,
        opiekunId: who.op,
        nip: '0000000000',
        contactPerson: 'T',
        phone: '+480000',
        ordersEmail: 'o@example.com',
        accountEur: 'PL00',
        insuranceValue: 1,
        companyAddress: 'ul. Testowa 1',
      },
      select: { id: true },
    });
    ids.carriers.push(row.id);
    return { id: row.id, userId };
  }

  async function vehicle(carrierId: string, tag: string, deletedAt: Date | null = null): Promise<string> {
    const v = await prisma.vehicle.create({
      data: {
        carrierId,
        plateNumber: n(tag),
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        plannerId: who.p1,
        deletedAt,
      },
      select: { id: true },
    });
    return v.id;
  }

  async function driver(carrierId: string, tag: string, deletedAt: Date | null = null): Promise<string> {
    const d = await prisma.driver.create({
      data: {
        carrierId,
        loginSlug: n(tag),
        firstName: 'Jan',
        lastName: 'Testowy',
        phone: '+48000000000',
        idDocumentNumber: 'X',
        nationality: 'PL',
        deletedAt,
      },
      select: { id: true },
    });
    return d.id;
  }

  async function trailer(carrierId: string, tag: string): Promise<string> {
    const t = await prisma.trailer.create({
      data: { carrierId, trailerTypeId: ids.trailerTypes[0]!, plateNumber: n(tag), sideClearance: 2.5 },
      select: { id: true },
    });
    return t.id;
  }

  async function gpsDevice(tag: string, vehicleId: string): Promise<string> {
    const g = await prisma.gpsDevice.create({
      data: { number: n(tag), status: 'uzywany', vehicleId },
      select: { id: true },
    });
    ids.gps.push(g.id);
    return g.id;
  }

  const file = (key: string) => ({
    storageKey: key,
    fileName: 'x.pdf',
    mimeType: 'application/pdf',
    size: 1,
  });

  /** What the `@Audit` interceptor does: one transaction, callbacks after the commit. */
  async function audited(fn: () => Promise<unknown>): Promise<AuditContextStore> {
    const store: AuditContextStore = { actor: 'system', ipAddress: null, afterCommit: [] };
    await AuditContext.run(store, () => prismaService.inTransaction(fn));
    for (const cb of store.afterCommit ?? []) cb();
    return store;
  }

  beforeAll(async () => {
    who.op = await user('op', 'opiekun');
    who.p1 = await user('p1', 'planista');
    who.p2 = await user('p2', 'planista');
    who.admin = await user('admin', 'admin');
    ids.trailerTypes.push(
      (await prisma.trailerType.create({ data: { name: n('type') }, select: { id: true } })).id,
    );

    // ── Carrier A ──
    ({ id: a.id, userId: a.userId } = await carrier('carA'));
    a.vLive = await vehicle(a.id, 'A-LIVE');
    a.vGone = await vehicle(a.id, 'A-GONE', GONE);
    a.dLive = await driver(a.id, 'a-drv');
    a.dGone = await driver(a.id, 'a-drv-gone', GONE);
    a.trailer = await trailer(a.id, 'A-TR');
    a.gps = await gpsDevice('GA', a.vLive);

    const kA = (s: string) => `${s}/${a.id}/${RUN}.pdf`;
    a.keys = [
      kA('carriers/insurance'),
      kA('carriers/kreptd-deleted'),
      kA('vehicles/agreement'),
      kA('vehicles/gps-of-deleted-vehicle'),
      kA('drivers/adr-of-deleted-driver'),
      kA('trailers/cert-xl'),
    ];
    await prisma.carrierAttachment.create({ data: { carrierId: a.id, category: 'insurance', ...file(a.keys[0]!) } });
    await prisma.carrierAttachment.create({
      data: { carrierId: a.id, category: 'kreptd', ...file(a.keys[1]!), deletedAt: GONE },
    });
    await prisma.vehicleAttachment.create({ data: { vehicleId: a.vLive, category: 'agreement', ...file(a.keys[2]!) } });
    await prisma.vehicleAttachment.create({
      data: { vehicleId: a.vGone, category: 'gps', ...file(a.keys[3]!), deletedAt: GONE },
    });
    await prisma.driverAttachment.create({ data: { driverId: a.dGone, category: 'adr', ...file(a.keys[4]!) } });
    await prisma.trailerAttachment.create({ data: { trailerId: a.trailer, category: 'cert_xl', ...file(a.keys[5]!) } });

    await prisma.vehicleDailyKm.createMany({
      data: [
        { vehicleId: a.vLive, date: new Date('2026-11-02'), state: 'drove', km: 412.5, source: 'gps_import' },
        { vehicleId: a.vGone, date: new Date('2026-09-30'), state: 'idle' },
      ],
    });

    // A decided transfer p1 → p2 with the assignment journal pointing at it
    // (`transferId` / `endTransferId` RESTRICT the transfer), plus a pending
    // resignation — every status goes.
    const decidedAt = new Date('2026-11-03T10:00:00.000Z');
    const t1 = await prisma.vehiclePlannerTransfer.create({
      data: {
        vehicleId: a.vLive,
        kind: 'transfer',
        fromPlannerId: who.p1,
        toPlannerId: who.p2,
        requestedById: who.p1,
        reason: 'Test',
        status: 'approved',
        decidedAt,
        decidedById: who.admin,
      },
      select: { id: true },
    });
    await prisma.vehiclePlannerAssignment.create({
      data: {
        vehicleId: a.vLive,
        plannerId: who.p1,
        validFrom: new Date('2026-10-01T00:00:00.000Z'),
        validTo: decidedAt,
        source: 'create',
        endReason: 'Przekazanie',
        endTransferId: t1.id,
      },
    });
    await prisma.vehiclePlannerAssignment.create({
      data: { vehicleId: a.vLive, plannerId: who.p2, validFrom: decidedAt, source: 'transfer', transferId: t1.id },
    });
    await prisma.vehiclePlannerTransfer.create({
      data: {
        vehicleId: a.vLive,
        kind: 'resignation',
        fromPlannerId: who.p2,
        requestedById: who.p2,
        reason: 'Rezygnacja',
        status: 'pending',
      },
    });

    await prisma.refreshToken.create({
      data: { userId: a.userId, tokenHash: n('token'), expiresAt: new Date(Date.now() + 86_400_000) },
    });
    await prisma.pushSubscription.create({
      data: { userId: a.userId, endpoint: `https://push.example.com/${n('ep')}`, p256dh: 'k', auth: 'a', locale: 'pl' },
    });
    a.auditRow = (
      await prisma.auditLog.create({
        data: { userId: a.userId, userRole: 'przewoznik', action: 'uploadVehicleAttachment', targetType: 'Vehicle' },
        select: { id: true },
      })
    ).id;

    // ── Carrier B — archived with its fleet; the archive released its GPS ──
    ({ id: b.id, userId: b.userId } = await carrier('carB'));
    b.vehicle = await vehicle(b.id, 'B-1');
    b.gps = await gpsDevice('GB', b.vehicle);
    await audited(() => svc.archive(b.id, makeAuthUser('admin', { sub: who.admin })));

    // ── Carrier C — history: one SOFT-DELETED wyjazd ──
    ({ id: c.id } = await carrier('carC'));
    c.vehicle = await vehicle(c.id, 'C-1');
    c.driver = await driver(c.id, 'c-drv');
    c.trailer = await trailer(c.id, 'C-TR');
    c.delegation = (
      await prisma.delegation.create({
        data: {
          vehicleId: c.vehicle,
          trailerId: c.trailer,
          driverId: c.driver,
          carrierId: c.id,
          departureAt: new Date('2026-10-20T08:00:00.000Z'),
          departureCountry: 'PL',
          departurePostalCode: '00-001',
          plannedReturnAt: new Date('2026-10-25T00:00:00.000Z'),
          returnCountry: 'PL',
          returnPostalCode: '00-001',
          status: 'zgloszony',
          deletedAt: GONE,
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    // Raw singleton — not extended, so these are real deletes of whatever survived.
    const carrierIds = ids.carriers;
    await prisma.delegation.deleteMany({ where: { carrierId: { in: carrierIds } } });
    await prisma.gpsDevice.deleteMany({ where: { id: { in: ids.gps } } });
    await prisma.vehiclePlannerAssignment.deleteMany({ where: { vehicle: { carrierId: { in: carrierIds } } } });
    await prisma.vehiclePlannerTransfer.deleteMany({ where: { vehicle: { carrierId: { in: carrierIds } } } });
    await prisma.vehicle.deleteMany({ where: { carrierId: { in: carrierIds } } });
    await prisma.driver.deleteMany({ where: { carrierId: { in: carrierIds } } });
    await prisma.trailer.deleteMany({ where: { carrierId: { in: carrierIds } } });
    await prisma.trailerType.deleteMany({ where: { id: { in: ids.trailerTypes } } });
    await prisma.carrier.deleteMany({ where: { id: { in: carrierIds } } });
    // The audit rows of the archive / this spec stay (append-only); their
    // `userId` FK is SET NULL, which the trigger allows.
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('history: a carrier whose only wyjazd is SOFT-DELETED → 409 CARRIER_HAS_REFERENCES with the counts, nothing deleted', async () => {
    const err = (await audited(() =>
      svc.hardDelete(c.id, makeAuthUser('admin', { sub: who.admin }), 'Błąd importu'),
    ).catch((e: unknown) => e)) as {
      getStatus(): number;
      getResponse(): { code: string; extensions: Record<string, unknown> };
    };

    expect(err.getStatus()).toBe(409);
    expect(err.getResponse().code).toBe('CARRIER_HAS_REFERENCES');
    expect(err.getResponse().extensions).toEqual({
      code: 'CARRIER_HAS_REFERENCES',
      delegations: 1,
      claims: 0,
      episodes: 0,
    });
    expect(await prisma.carrier.count({ where: { id: c.id } })).toBe(1);
    expect(await prisma.vehicle.count({ where: { carrierId: c.id } })).toBe(1);
    expect(await prisma.delegation.count({ where: { id: c.delegation } })).toBe(1);
    expect(removed).toEqual([]);
  });

  it('a LIVE carrier without history goes for good with its whole fleet, soft-deleted rows included', async () => {
    const vehicles = [a.vLive, a.vGone];
    const store = await audited(() =>
      svc.hardDelete(a.id, makeAuthUser('admin', { sub: who.admin }), 'Błąd importu'),
    );

    // Nothing of the carrier remains.
    expect(await prisma.carrier.count({ where: { id: a.id } })).toBe(0);
    expect(await prisma.user.count({ where: { id: a.userId } })).toBe(0);
    expect(await prisma.vehicle.count({ where: { carrierId: a.id } })).toBe(0);
    expect(await prisma.driver.count({ where: { carrierId: a.id } })).toBe(0);
    expect(await prisma.trailer.count({ where: { carrierId: a.id } })).toBe(0);
    expect(await prisma.carrierAttachment.count({ where: { carrierId: a.id } })).toBe(0);
    expect(await prisma.vehicleAttachment.count({ where: { vehicleId: { in: vehicles } } })).toBe(0);
    expect(await prisma.driverAttachment.count({ where: { driverId: { in: [a.dLive, a.dGone] } } })).toBe(0);
    expect(await prisma.trailerAttachment.count({ where: { trailerId: a.trailer } })).toBe(0);
    expect(await prisma.vehicleDailyKm.count({ where: { vehicleId: { in: vehicles } } })).toBe(0);
    expect(await prisma.vehiclePlannerTransfer.count({ where: { vehicleId: { in: vehicles } } })).toBe(0);
    expect(await prisma.vehiclePlannerAssignment.count({ where: { vehicleId: { in: vehicles } } })).toBe(0);
    expect(await prisma.refreshToken.count({ where: { userId: a.userId } })).toBe(0);
    expect(await prisma.pushSubscription.count({ where: { userId: a.userId } })).toBe(0);

    // The GPS device is back in the registry as `wolny`, stamped by the actor.
    expect(await prisma.gpsDevice.findUniqueOrThrow({ where: { id: a.gps } })).toMatchObject({
      status: 'wolny',
      vehicleId: null,
      statusChangedById: who.admin,
      deletedAt: null,
    });
    // The audit trail of its User survives, anonymised by the FK action.
    expect(await prisma.auditLog.findUniqueOrThrow({ where: { id: a.auditRow } })).toMatchObject({
      userId: null,
      action: 'uploadVehicleAttachment',
    });
    // The planistas stay.
    expect(await prisma.user.count({ where: { id: { in: [who.p1, who.p2] } } })).toBe(2);

    expect(store.before).toMatchObject({ id: a.id, login: n('carA'), archivedAt: null });
    expect(store.metadata).toEqual({
      reason: 'Błąd importu',
      deletedFleet: { vehicles: 2, drivers: 2, trailers: 1 },
      releasedGpsDevices: [{ id: a.gps, number: n('GA'), plateNumber: n('A-LIVE') }],
      deletedFiles: 6,
    });
    // The MinIO keys — every attachment row, soft-deleted ones included —
    // reached the cleanup, after the commit.
    expect(removed).toEqual([{ keys: [...a.keys].sort(), carrierId: a.id }]);
  });

  it('…and its login is free: a new carrier is created with it', async () => {
    const created = await prismaService.inTransaction(() =>
      carriersRepo.create({
        login: n('carA'),
        email: `${n('carA')}-new@example.com`,
        name: 'Nowy',
        passwordHash: 'x',
        nip: '0000000000',
        contactPerson: 'T',
        phone: '+480000',
        ordersEmail: 'o@example.com',
        accountEur: 'PL00',
        insuranceValue: 1,
        companyAddress: 'ul. Testowa 1',
        opiekunId: who.op,
        cabotageDe: false,
        registryKind: 'ceidg',
      }),
    );
    ids.carriers.push(created.id);
    ids.users.push(created.userId);

    expect(created).toMatchObject({ login: n('carA'), deletedAt: null });
  });

  it('an ARCHIVED carrier without history goes too; its GPS (released by the archive) stays `wolny`; the login is no longer «archived»', async () => {
    expect(await prisma.carrier.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({
      deletedAt: expect.any(Date),
    });
    expect(await carriersRepo.isLoginOfArchivedCarrier(n('carB'))).toBe(true);
    removed.length = 0;

    const store = await audited(() => svc.hardDelete(b.id, makeAuthUser('admin', { sub: who.admin }), 'Duplikat'));

    expect(await prisma.carrier.count({ where: { id: b.id } })).toBe(0);
    expect(await prisma.user.count({ where: { id: b.userId } })).toBe(0);
    expect(await prisma.vehicle.count({ where: { id: b.vehicle } })).toBe(0);
    expect(await prisma.gpsDevice.findUniqueOrThrow({ where: { id: b.gps } })).toMatchObject({
      status: 'wolny',
      vehicleId: null,
    });
    expect(store.before).toMatchObject({ id: b.id, archivedAt: expect.any(String) });
    expect(store.metadata).toMatchObject({
      reason: 'Duplikat',
      deletedFleet: { vehicles: 1, drivers: 0, trailers: 0 },
      releasedGpsDevices: [],
      deletedFiles: 0,
    });
    expect(removed).toEqual([]);
    expect(await carriersRepo.isLoginOfArchivedCarrier(n('carB'))).toBe(false);
  });
});
