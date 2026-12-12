/**
 * DB-backed checks of the soft-delete extension's opt-out flag
 * `[INCLUDE_SOFT_DELETED]: true` on READS (bug reported 2026-11-09,
 * docs/19 §17).
 *
 * Before the fix the flag was a Symbol key. Prisma 5 deep-clones the args of
 * every query-extension hook with a `for…in` loop, which skips Symbol keys, so
 * the read hooks never saw the flag and still added `deletedAt: null`. Only the
 * `delete` / `deleteMany` model overrides (they get the caller's args as-is)
 * worked. The visible damage: the hard-delete pre-flights
 * (`countReferencingRows`, for carriers `countHistory` since docs/39 stage 2)
 * did not count soft-deleted children, so the
 * physical DELETE failed late on the `ON DELETE RESTRICT` FK instead of a
 * clean 409 — and the users-directory login / e-mail probes missed
 * soft-deleted holders of a UNIQUE value. The driver login-slug probe never
 * used the flag at all and had the same miss (fixed alongside).
 *
 * Covers, through the real extended client (`PrismaService`):
 *   - findMany / count / findFirst / findFirstOrThrow / findUnique /
 *     findUniqueOrThrow / updateMany: hidden by default, returned with the flag;
 *   - the flag inside an interactive transaction (`inTransaction` → `tx`);
 *   - the flag on a model outside `SOFT_DELETE_MODELS` is accepted and ignored;
 *   - every repository caller of the flag on a read;
 *   - the hard-delete escape hatch on `deleteMany` still deletes physically.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database.
 */

import { prisma, type Prisma } from '@magguarantee/database';

import { CarriersRepository } from '../src/modules/carriers/carriers.repository';
import { DriversRepository } from '../src/modules/drivers/drivers.repository';
import { INCLUDE_SOFT_DELETED } from '../src/modules/prisma/soft-delete.extension';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { TrailersRepository } from '../src/modules/trailers/trailers.repository';
import { UsersRepository } from '../src/modules/users/users.repository';
import { VehiclesRepository } from '../src/modules/vehicles/vehicles.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `SD-${RUN}-${s}`;
const GONE = new Date('2026-11-01T00:00:00.000Z');

/** The flag spliced onto top-level args — the shape every caller uses. */
function withDeleted<T extends object>(args: T): T {
  return { ...args, [INCLUDE_SOFT_DELETED]: true } as T;
}

describeIfDb('soft-delete extension — INCLUDE_SOFT_DELETED on reads (real Postgres)', () => {
  const prismaService = new PrismaService();
  const db = prismaService.client;
  const carriers = new CarriersRepository(prismaService);
  const drivers = new DriversRepository(prismaService);
  const trailers = new TrailersRepository(prismaService);
  const users = new UsersRepository(prismaService);
  const vehicles = new VehiclesRepository(prismaService);

  const ids = {
    users: [] as string[],
    deletedUser: '',
    carrier: '',
    trailerType: '',
    liveVehicle: '',
    deletedVehicle: '',
    deletedDriver: '',
    deletedTrailer: '',
    deletedDelegation: '',
  };

  beforeAll(async () => {
    const op = await prisma.user.create({
      data: { login: n('op'), email: `${n('op')}@example.com`, passwordHash: 'x', role: 'opiekun', name: 'Op SD' },
    });
    const cu = await prisma.user.create({
      data: { login: n('car'), email: `${n('car')}@example.com`, passwordHash: 'x', role: 'przewoznik', name: 'Carrier SD' },
    });
    const gone = await prisma.user.create({
      data: {
        login: n('gone'),
        email: `${n('gone')}@example.com`,
        passwordHash: 'x',
        role: 'planista',
        name: 'Gone SD',
        deletedAt: GONE,
      },
    });
    ids.users.push(op.id, cu.id, gone.id);
    ids.deletedUser = gone.id;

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

    const vehicle = (plate: string, deleted: boolean) =>
      prisma.vehicle.create({
        data: {
          carrierId: carrier.id,
          plateNumber: n(plate),
          certificateL: true,
          euro: 'VI',
          type: 'STD',
          active: !deleted,
          deletedAt: deleted ? GONE : null,
        },
      });
    ids.liveVehicle = (await vehicle('LIVE', false)).id;
    ids.deletedVehicle = (await vehicle('GONE', true)).id;

    const type = await prisma.trailerType.create({ data: { name: n('type') } });
    ids.trailerType = type.id;
    ids.deletedTrailer = (
      await prisma.trailer.create({
        data: {
          carrierId: carrier.id,
          trailerTypeId: type.id,
          plateNumber: n('TR'),
          sideClearance: 2.5,
          active: false,
          deletedAt: GONE,
        },
      })
    ).id;
    ids.deletedDriver = (
      await prisma.driver.create({
        data: {
          carrierId: carrier.id,
          loginSlug: n('drv'),
          firstName: 'Jan',
          lastName: 'Testowy',
          phone: '+48000000000',
          idDocumentNumber: 'X',
          nationality: 'PL',
          active: false,
          deletedAt: GONE,
        },
      })
    ).id;
    ids.deletedDelegation = (
      await prisma.delegation.create({
        data: {
          vehicleId: ids.deletedVehicle,
          trailerId: ids.deletedTrailer,
          driverId: ids.deletedDriver,
          carrierId: carrier.id,
          departureAt: new Date('2026-10-20T08:00:00.000Z'),
          departureCountry: 'PL',
          departurePostalCode: '00-001',
          plannedReturnAt: new Date('2026-10-25T00:00:00.000Z'),
          returnCountry: 'PL',
          returnPostalCode: '00-001',
          status: 'zgloszony',
          deletedAt: GONE,
        },
      })
    ).id;
  });

  afterAll(async () => {
    // Raw singleton — not extended, so these are real deletes.
    if (ids.deletedDelegation) await prisma.delegation.deleteMany({ where: { id: ids.deletedDelegation } });
    if (ids.carrier) await prisma.vehicle.deleteMany({ where: { carrierId: ids.carrier } });
    if (ids.carrier) await prisma.driver.deleteMany({ where: { carrierId: ids.carrier } });
    if (ids.carrier) await prisma.trailer.deleteMany({ where: { carrierId: ids.carrier } });
    if (ids.trailerType) await prisma.trailerType.deleteMany({ where: { id: ids.trailerType } });
    if (ids.carrier) await prisma.carrier.deleteMany({ where: { id: ids.carrier } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  describe('extension surface', () => {
    const byCarrier = () => ({ where: { carrierId: ids.carrier } });

    it('findMany hides the soft-deleted row by default and returns it with the flag', async () => {
      const live = await db.vehicle.findMany({ ...byCarrier(), select: { id: true } });
      expect(live.map((r) => r.id)).toEqual([ids.liveVehicle]);

      const all = await db.vehicle.findMany(withDeleted({ ...byCarrier(), select: { id: true } }));
      expect(new Set(all.map((r) => r.id))).toEqual(new Set([ids.liveVehicle, ids.deletedVehicle]));
    });

    it('count hides the soft-deleted row by default and counts it with the flag', async () => {
      expect(await db.vehicle.count(byCarrier())).toBe(1);
      expect(await db.vehicle.count(withDeleted(byCarrier()))).toBe(2);
    });

    it('findFirst / findFirstOrThrow return the soft-deleted row only with the flag', async () => {
      const where = { where: { id: ids.deletedVehicle } };
      expect(await db.vehicle.findFirst(where)).toBeNull();
      expect((await db.vehicle.findFirst(withDeleted(where)))?.id).toBe(ids.deletedVehicle);
      await expect(db.vehicle.findFirstOrThrow(where)).rejects.toThrow();
      expect((await db.vehicle.findFirstOrThrow(withDeleted(where))).id).toBe(ids.deletedVehicle);
    });

    it('findUnique / findUniqueOrThrow return the soft-deleted row only with the flag', async () => {
      const where = { where: { id: ids.deletedVehicle } };
      expect(await db.vehicle.findUnique(where)).toBeNull();
      expect((await db.vehicle.findUnique(withDeleted(where)))?.id).toBe(ids.deletedVehicle);
      await expect(db.vehicle.findUniqueOrThrow(where)).rejects.toThrow();
      expect((await db.vehicle.findUniqueOrThrow(withDeleted(where))).id).toBe(ids.deletedVehicle);
    });

    it('updateMany skips the soft-deleted row by default and reaches it with the flag', async () => {
      const where = { where: { id: ids.deletedVehicle }, data: { notes: n('touched') } };
      expect((await db.vehicle.updateMany(where)).count).toBe(0);
      expect((await db.vehicle.updateMany(withDeleted(where))).count).toBe(1);
      const raw = await prisma.vehicle.findUnique({ where: { id: ids.deletedVehicle } });
      expect(raw?.notes).toBe(n('touched'));
      expect(raw?.deletedAt).toEqual(GONE); // still soft-deleted
    });

    it('works on the interactive-transaction client (`inTransaction` → `tx`)', async () => {
      const counted = await prismaService.inTransaction(() =>
        (prismaService.tx as Prisma.TransactionClient).vehicle.count(withDeleted(byCarrier())),
      );
      expect(counted).toBe(2);
    });

    it('is accepted and ignored on a model outside SOFT_DELETE_MODELS', async () => {
      await expect(
        db.trailerType.count(withDeleted({ where: { id: ids.trailerType } })),
      ).resolves.toBe(1);
      await expect(
        db.guaranteeIdleEpisode.count(withDeleted({ where: { carrierId: ids.carrier } })),
      ).resolves.toBe(0);
    });

    it('the hard-delete escape hatch on deleteMany still removes the row physically', async () => {
      const probe = await prisma.vehicle.create({
        data: { carrierId: ids.carrier, plateNumber: n('PROBE'), certificateL: true, euro: 'VI', type: 'STD' },
      });
      await vehicles.hardDelete(probe.id);
      expect(await prisma.vehicle.findUnique({ where: { id: probe.id } })).toBeNull();
    });
  });

  describe('repository callers', () => {
    it('CarriersRepository.countHistory counts the soft-deleted delegation (docs/39 §4.1)', async () => {
      expect(await carriers.countHistory(ids.carrier)).toEqual({ delegations: 1, claims: 0, episodes: 0 });
    });

    it('…and that soft-deleted delegation really does block the physical purge (P2003)', async () => {
      // Why the pre-flight must count it: Postgres knows nothing about
      // `deletedAt`, the RESTRICT FK refuses the delete. In a transaction, so
      // nothing of the attempt survives.
      await expect(prismaService.inTransaction(() => carriers.purge(ids.carrier))).rejects.toMatchObject({
        code: 'P2003',
      });
      expect(await prisma.carrier.findUnique({ where: { id: ids.carrier } })).not.toBeNull();
      expect(await prisma.vehicle.count({ where: { carrierId: ids.carrier } })).toBe(2);
    });

    it('DriversRepository / TrailersRepository.countReferencingRows count a soft-deleted delegation', async () => {
      expect(await drivers.countReferencingRows(ids.deletedDriver)).toBe(1);
      expect(await trailers.countReferencingRows(ids.deletedTrailer)).toBe(1);
    });

    it('DriversRepository.existsLoginSlug treats a soft-deleted driver’s slug as taken', async () => {
      // `loginSlug` is UNIQUE regardless of `deletedAt` — proven by the insert below.
      expect(await drivers.existsLoginSlug(n('drv'))).toBe(true);
      expect(await drivers.existsLoginSlug(n('drv-free'))).toBe(false);
      await expect(
        prisma.driver.create({
          data: {
            carrierId: ids.carrier,
            loginSlug: n('drv'),
            firstName: 'Jan',
            lastName: 'Testowy',
            phone: '+48000000000',
            idDocumentNumber: 'X',
            nationality: 'PL',
          },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('UsersRepository probes see a soft-deleted user', async () => {
      expect(await users.existsLogin(n('gone'))).toBe(true);
      expect((await users.findByEmailIncludingDeleted(`${n('gone')}@EXAMPLE.com`))?.id).toBe(ids.deletedUser);
      expect((await users.findByIdIncludingDeleted(ids.deletedUser))?.id).toBe(ids.deletedUser);
      const minis = await users.findLiderMinis([ids.deletedUser]);
      expect(minis.get(ids.deletedUser)).toMatchObject({ id: ids.deletedUser, active: false });
    });

    it('VehiclesRepository.findSoftDeletedByCarrierAndPlate finds the tombstone only', async () => {
      expect(await vehicles.findSoftDeletedByCarrierAndPlate(ids.carrier, n('GONE'))).toEqual({
        id: ids.deletedVehicle,
      });
      expect(await vehicles.findSoftDeletedByCarrierAndPlate(ids.carrier, n('LIVE'))).toBeNull();
    });
  });
});
