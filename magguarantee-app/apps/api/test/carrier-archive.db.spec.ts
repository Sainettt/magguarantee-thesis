/**
 * docs/39 stage 1 — the carrier archive against real Postgres.
 *
 *   - the open-work guard reads live wyjazdy / wnioski (409 with the lists);
 *   - the cascade: ONE `deletedAt` on the carrier, its User (+ `active = false`)
 *     and the LIVE fleet; the fleet keeps its own `active` (a switched-off
 *     vehicle stays switched off); a vehicle deleted one by one earlier keeps
 *     its own, older `deletedAt`; the pending planista transfer is cancelled;
 *   - the reads that must not show the archived carrier / fleet (docs/39 §5):
 *     the live carrier list, the opiekun's live id set, the team vehicle count
 *     (a nested `_count`), the watchdog episode list; the archive list, the
 *     login lookup and the «archived together» fleet do show it;
 *   - the restore: exactly the fleet with an EQUAL `deletedAt` comes back
 *     (timestamp equality survives the round trip through `timestamp(3)`), the
 *     earlier-deleted vehicle stays deleted, `active` of each record is as it
 *     was, the User is active again.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database migrated to the
 * worktree's schema.
 */

import { prisma } from '@magguarantee/database';

import { makeAuthUser } from '../src/common/testing/make-auth-user';
import type { PasswordService } from '../src/modules/auth/password.service';
import type { CarrierAttachmentsService } from '../src/modules/carriers/carrier-attachments.service';
import { CarriersRepository } from '../src/modules/carriers/carriers.repository';
import { CarriersService } from '../src/modules/carriers/carriers.service';
import { GpsDevicesRepository } from '../src/modules/gps-devices/gps-devices.repository';
import { VehicleGpsLinkService } from '../src/modules/gps-devices/vehicle-gps-link.service';
import { GuaranteeWatchdogRepository } from '../src/modules/guarantee-watchdog/guarantee-watchdog.repository';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { TeamsRepository } from '../src/modules/teams/teams.repository';
import type { UsersRepository } from '../src/modules/users/users.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `ARDB-${RUN}-${s}`;

describeIfDb('carrier archive (real Postgres, docs/39 stage 1)', () => {
  const prismaService = new PrismaService();
  const carriersRepo = new CarriersRepository(prismaService);
  const teamsRepo = new TeamsRepository(prismaService);
  const watchdogRepo = new GuaranteeWatchdogRepository(prismaService);
  const svc = new CarriersService(
    carriersRepo,
    {} as UsersRepository,
    {} as PasswordService,
    {} as CarrierAttachmentsService,
    new VehicleGpsLinkService(new GpsDevicesRepository(prismaService)),
  );

  const ids = {
    users: [] as string[],
    carriers: [] as string[],
    vehicles: [] as string[],
    trailerType: '',
    team: '',
    delegations: [] as string[],
  };
  const who = { op: '', p1: '', car: '', admin: '' };
  /** The carrier under test and its records. */
  const c = {
    id: '',
    vActive: '',
    vOff: '',
    vEarlier: '',
    driver: '',
    trailer: '',
    transfer: '',
    episode: '',
  };
  const EARLIER = new Date('2026-10-01T10:00:00.123Z');

  const tx = <T>(fn: () => Promise<T>): Promise<T> => prismaService.inTransaction(fn);

  async function user(tag: string, role: 'opiekun' | 'przewoznik' | 'admin' | 'planista'): Promise<string> {
    const u = await prisma.user.create({
      data: { login: n(tag), email: `${n(tag)}@example.com`, passwordHash: 'x', role, name: tag },
      select: { id: true },
    });
    ids.users.push(u.id);
    return u.id;
  }

  async function vehicle(tag: string, over: { active?: boolean; deletedAt?: Date } = {}): Promise<string> {
    const v = await prisma.vehicle.create({
      data: {
        carrierId: c.id,
        plateNumber: n(tag),
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        gb: true,
        it: true,
        plannerId: who.p1,
        dispatchTeamId: ids.team,
        ...over,
      },
      select: { id: true },
    });
    ids.vehicles.push(v.id);
    return v.id;
  }

  beforeAll(async () => {
    who.op = await user('op', 'opiekun');
    who.p1 = await user('p1', 'planista');
    who.car = await user('car', 'przewoznik');
    who.admin = await user('admin', 'admin');
    const carrier = await prisma.carrier.create({
      data: {
        userId: who.car,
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
    c.id = carrier.id;
    ids.carriers.push(carrier.id);
    ids.team = (await prisma.team.create({ data: { name: n('team') }, select: { id: true } })).id;
    ids.trailerType = (await prisma.trailerType.create({ data: { name: n('type') }, select: { id: true } })).id;

    c.vActive = await vehicle('ACT');
    c.vOff = await vehicle('OFF', { active: false });
    c.vEarlier = await vehicle('EARLY', { deletedAt: EARLIER });
    c.trailer = (
      await prisma.trailer.create({
        data: { carrierId: c.id, trailerTypeId: ids.trailerType, plateNumber: n('TR'), sideClearance: 2.5 },
        select: { id: true },
      })
    ).id;
    c.driver = (
      await prisma.driver.create({
        data: {
          carrierId: c.id,
          loginSlug: n('drv'),
          firstName: 'Jan',
          lastName: 'Testowy',
          phone: '+48000000000',
          idDocumentNumber: 'X',
          nationality: 'PL',
        },
        select: { id: true },
      })
    ).id;
    c.transfer = (
      await prisma.vehiclePlannerTransfer.create({
        data: {
          vehicleId: c.vActive,
          kind: 'resignation',
          fromPlannerId: who.p1,
          requestedById: who.p1,
          reason: 'Test',
          status: 'pending',
        },
        select: { id: true },
      })
    ).id;
    c.episode = (
      await prisma.guaranteeIdleEpisode.create({
        data: {
          vehicleId: c.vActive,
          carrierId: c.id,
          anchorAt: new Date('2026-11-01T00:00:00.000Z'),
          anchorSource: 'zjechal',
          deadlineAt: new Date('2026-11-14T00:00:00.000Z'),
          state: 'resolved',
          resolvedAt: new Date('2026-11-10T00:00:00.000Z'),
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.guaranteeIdleEpisode.deleteMany({ where: { carrierId: { in: ids.carriers } } });
    await prisma.delegation.deleteMany({ where: { id: { in: ids.delegations } } });
    await prisma.vehiclePlannerTransfer.deleteMany({ where: { vehicleId: { in: ids.vehicles } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: ids.vehicles } } });
    await prisma.driver.deleteMany({ where: { carrierId: { in: ids.carriers } } });
    await prisma.trailer.deleteMany({ where: { carrierId: { in: ids.carriers } } });
    if (ids.trailerType) await prisma.trailerType.deleteMany({ where: { id: ids.trailerType } });
    if (ids.team) await prisma.team.deleteMany({ where: { id: ids.team } });
    await prisma.carrier.deleteMany({ where: { id: { in: ids.carriers } } });
    // No audit rows: the service runs without the interceptor here.
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('open work blocks: a live `zgloszony` wyjazd → 409 CARRIER_HAS_OPEN_WORK listing it, nothing archived', async () => {
    const d = await prisma.delegation.create({
      data: {
        vehicleId: c.vActive,
        trailerId: c.trailer,
        driverId: c.driver,
        carrierId: c.id,
        plannerId: who.p1,
        departureAt: new Date(Date.now() + 86_400_000),
        departureCountry: 'PL',
        departurePostalCode: '00-001',
        plannedReturnAt: new Date(Date.now() + 5 * 86_400_000),
        returnCountry: 'PL',
        returnPostalCode: '00-001',
        status: 'zgloszony',
      },
      select: { id: true },
    });
    ids.delegations.push(d.id);

    const err = (await tx(() => svc.archive(c.id, makeAuthUser('admin', { sub: who.admin }))).catch(
      (e: unknown) => e,
    )) as { getStatus(): number; getResponse(): { extensions: { code: string; delegations: Array<{ id: string }> } } };

    expect(err.getStatus()).toBe(409);
    expect(err.getResponse().extensions.code).toBe('CARRIER_HAS_OPEN_WORK');
    expect(err.getResponse().extensions.delegations.map((x) => x.id)).toEqual([d.id]);
    expect((await prisma.carrier.findUniqueOrThrow({ where: { id: c.id } })).deletedAt).toBeNull();

    // A cancelled trip is not open work any more.
    await prisma.delegation.update({
      where: { id: d.id },
      data: { status: 'anulowany', cancelReason: 'manual', cancelledAt: new Date() },
    });
  });

  it('the cascade: one timestamp; the fleet keeps `active`; the earlier-deleted vehicle keeps its own stamp; the transfer is cancelled', async () => {
    const out = await tx(() => svc.archive(c.id, makeAuthUser('admin', { sub: who.admin }), 'Test archiwum'));

    const carrier = await prisma.carrier.findUniqueOrThrow({ where: { id: c.id } });
    const at = carrier.deletedAt;
    expect(at).toBeInstanceOf(Date);
    expect(out.archivedAt).toBe(at!.toISOString());

    const user = await prisma.user.findUniqueOrThrow({ where: { id: who.car } });
    expect(user).toMatchObject({ deletedAt: at, active: false });

    const vehicles = await prisma.vehicle.findMany({
      where: { id: { in: [c.vActive, c.vOff, c.vEarlier] } },
      select: { id: true, active: true, deletedAt: true },
    });
    const byId = new Map(vehicles.map((v) => [v.id, v]));
    expect(byId.get(c.vActive)).toMatchObject({ active: true, deletedAt: at });
    expect(byId.get(c.vOff)).toMatchObject({ active: false, deletedAt: at });
    expect(byId.get(c.vEarlier)?.deletedAt).toEqual(EARLIER);
    expect(await prisma.driver.findUniqueOrThrow({ where: { id: c.driver } })).toMatchObject({
      active: true,
      deletedAt: at,
    });
    expect(await prisma.trailer.findUniqueOrThrow({ where: { id: c.trailer } })).toMatchObject({
      active: true,
      deletedAt: at,
    });
    expect(await prisma.vehiclePlannerTransfer.findUniqueOrThrow({ where: { id: c.transfer } })).toMatchObject({
      status: 'cancelled',
      decidedById: who.admin,
      decidedAt: at,
    });
  });

  it('docs/39 §5 — the archived carrier and its fleet are gone from the live reads', async () => {
    const liveList = await carriersRepo.list({ opiekunId: who.op, limit: 50 });
    expect(liveList.map((r) => r.id)).not.toContain(c.id);
    expect(await carriersRepo.listIdsForOpiekun(who.op)).not.toContain(c.id);
    // The fleet kept `active = true` — the nested `_count` must still not see it.
    expect((await teamsRepo.findById(ids.team))?.vehicleCount).toBe(0);
    const episodes = await watchdogRepo.listEpisodes({ carrierId: c.id, limit: 50 });
    expect(episodes).toEqual([]);
  });

  it('…and present in the archive reads', async () => {
    const archive = await carriersRepo.list({ opiekunId: who.op, archived: true, limit: 50 });
    expect(archive.map((r) => r.id)).toEqual([c.id]);
    expect(await carriersRepo.listIdsForOpiekun(who.op, { includeArchived: true })).toEqual([c.id]);
    expect(await carriersRepo.isLoginOfArchivedCarrier(n('car'))).toBe(true);

    const card = await svc.getById(c.id);
    expect(card.archivedFleet?.vehicles.map((v) => v.id).sort()).toEqual([c.vActive, c.vOff].sort());
    expect(card.archivedFleet?.drivers.map((d) => d.id)).toEqual([c.driver]);
    expect(card.archivedFleet?.trailers.map((t) => t.id)).toEqual([c.trailer]);
  });

  it('restore: exactly the fleet archived with it comes back, `active` as before; the earlier-deleted one stays', async () => {
    const out = await tx(() => svc.restore(c.id));

    expect(out).toMatchObject({ id: c.id, active: true, archivedAt: null });
    expect((await prisma.carrier.findUniqueOrThrow({ where: { id: c.id } })).deletedAt).toBeNull();
    expect(await prisma.user.findUniqueOrThrow({ where: { id: who.car } })).toMatchObject({
      deletedAt: null,
      active: true,
    });
    const vehicles = await prisma.vehicle.findMany({
      where: { id: { in: [c.vActive, c.vOff, c.vEarlier] } },
      select: { id: true, active: true, deletedAt: true },
    });
    const byId = new Map(vehicles.map((v) => [v.id, v]));
    expect(byId.get(c.vActive)).toMatchObject({ active: true, deletedAt: null });
    expect(byId.get(c.vOff)).toMatchObject({ active: false, deletedAt: null });
    expect(byId.get(c.vEarlier)?.deletedAt).toEqual(EARLIER);
    expect((await prisma.driver.findUniqueOrThrow({ where: { id: c.driver } })).deletedAt).toBeNull();
    expect((await prisma.trailer.findUniqueOrThrow({ where: { id: c.trailer } })).deletedAt).toBeNull();
    // The cancelled transfer is not revived; the team counts the two live vehicles again.
    expect((await prisma.vehiclePlannerTransfer.findUniqueOrThrow({ where: { id: c.transfer } })).status).toBe(
      'cancelled',
    );
    expect((await teamsRepo.findById(ids.team))?.vehicleCount).toBe(2);
  });

  it('restore of a live carrier → 409 CARRIER_NOT_ARCHIVED', async () => {
    const err = (await tx(() => svc.restore(c.id)).catch((e: unknown) => e)) as {
      getStatus(): number;
      getResponse(): { code: string };
    };
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse().code).toBe('CARRIER_NOT_ARCHIVED');
  });
});
