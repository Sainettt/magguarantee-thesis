/**
 * DB-backed proof that the soft-delete extension keeps EVERY delete on the
 * client — or interactive transaction — it was called on (bug fixed
 * 2026-11-12, docs/12 §Soft-delete).
 *
 * Before the fix the extension overrode `delete` / `deleteMany` of every model
 * and ran the REAL delete — a model outside `SOFT_DELETE_MODELS`, or the
 * `INCLUDE_SOFT_DELETED` hard delete of a soft one — on the ROOT client
 * captured by its factory: its own connection, outside `tx`. A rollback did
 * not bring the row back, and other connections saw it gone before the
 * commit. Now a non-soft model keeps Prisma's own delete (it continues on
 * `tx` via the `query` hook's `query(args)`), and the hard delete of a soft
 * model goes to `ctx.$parent` — the pre-extension client bound to the same
 * transaction.
 *
 * Covers, through the real extended client (`PrismaService`):
 *   - non-soft model (TrailerType): `tx.delete` / `tx.deleteMany` (with and
 *     without the flag) are undone by a rollback and invisible to other
 *     connections until the commit; a commit keeps them; P2025 survives;
 *   - the same on the ambient `@Audit` path (`inTransaction` → `prisma.tx`);
 *   - soft model (Vehicle): `delete` / `deleteMany` still rewrite to a soft
 *     update inside `tx` (hidden there, the row kept), undone by a rollback;
 *     the escape-hatch hard delete runs inside `tx` too;
 *   - the call sites that leaked: `StanowiskoRoleMappingRepository
 *     .deleteByCode`, `CarriersRepository.hardDelete`,
 *     `VehiclesRepository.hardDelete`.
 *
 * Every rollback is forced by a sentinel error, and each test checks that it
 * WAS the sentinel that ended the transaction — a failing delete must not
 * pass for a rolled-back one.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch or dev database.
 */

import { randomUUID } from 'node:crypto';

import { prisma, type Prisma } from '@magguarantee/database';

import { CarriersRepository } from '../src/modules/carriers/carriers.repository';
import { StanowiskoRoleMappingRepository } from '../src/modules/directory/stanowisko-role-mapping.repository';
import { INCLUDE_SOFT_DELETED } from '../src/modules/prisma/soft-delete.extension';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { VehiclesRepository } from '../src/modules/vehicles/vehicles.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `SDTX-${RUN}-${s}`;

/** The flag spliced onto top-level args — the shape every caller uses. */
function withDeleted<T extends object>(args: T): T {
  return { ...args, [INCLUDE_SOFT_DELETED]: true } as T;
}

/** The sentinel that rolls a transaction back. */
class Rollback extends Error {}

describeIfDb('soft-delete extension — deletes stay on their transaction (real Postgres)', () => {
  const prismaService = new PrismaService();
  const db = prismaService.client;
  const carriers = new CarriersRepository(prismaService);
  const mappings = new StanowiskoRoleMappingRepository(prismaService);
  const vehicles = new VehiclesRepository(prismaService);

  const ids = {
    users: [] as string[],
    carriers: [] as string[],
    trailerTypes: [] as string[],
    mappings: [] as string[],
    opiekun: '',
    fleetCarrier: '',
  };

  /** Runs `fn` on an interactive transaction of the extended client, then rolls it back. */
  async function rolledBack(fn: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<void> {
    await expect(
      db.$transaction(async (tx) => {
        await fn(tx as unknown as Prisma.TransactionClient);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  }

  /** The same on the ambient path of the `@Audit` routes: `inTransaction` → `prismaService.tx`. */
  async function ambientRolledBack(fn: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<void> {
    await expect(
      prismaService.inTransaction(async () => {
        await fn(prismaService.tx as Prisma.TransactionClient);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  }

  // ── fixtures (raw singleton: no extension, own connection) ──

  async function user(tag: string, role: 'opiekun' | 'przewoznik'): Promise<string> {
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
        opiekunId: ids.opiekun,
        nip: '0000000000',
        vatId: 'PL0000000000',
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

  async function trailerType(tag: string): Promise<string> {
    const row = await prisma.trailerType.create({ data: { name: n(tag) }, select: { id: true } });
    ids.trailerTypes.push(row.id);
    return row.id;
  }

  async function vehicle(tag: string): Promise<string> {
    const row = await prisma.vehicle.create({
      data: { carrierId: ids.fleetCarrier, plateNumber: n(tag), certificateL: true, euro: 'VI', type: 'STD' },
      select: { id: true },
    });
    return row.id;
  }

  const trailerTypeExists = async (id: string): Promise<boolean> =>
    (await prisma.trailerType.findUnique({ where: { id } })) !== null;

  /** The physical row as another connection sees it (`null` = gone). */
  const vehicleRow = (id: string) => prisma.vehicle.findUnique({ where: { id }, select: { deletedAt: true } });

  beforeAll(async () => {
    ids.opiekun = await user('op', 'opiekun');
    ids.fleetCarrier = (await carrier('fleet')).id;
  });

  afterAll(async () => {
    await prisma.vehicle.deleteMany({ where: { carrierId: { in: ids.carriers } } });
    await prisma.carrier.deleteMany({ where: { id: { in: ids.carriers } } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.trailerType.deleteMany({ where: { id: { in: ids.trailerTypes } } });
    await prisma.stanowiskoRoleMapping.deleteMany({ where: { id: { in: ids.mappings } } });
    await prisma.$disconnect();
  });

  describe('a model outside SOFT_DELETE_MODELS (TrailerType)', () => {
    it('tx.delete: gone inside the transaction, still there for other connections, back after the rollback', async () => {
      const id = await trailerType('delete');

      await rolledBack(async (tx) => {
        await tx.trailerType.delete({ where: { id } });
        expect(await tx.trailerType.findUnique({ where: { id } })).toBeNull();
        // The bug ran the delete on the root client — committed at once.
        expect(await trailerTypeExists(id)).toBe(true);
      });

      expect(await trailerTypeExists(id)).toBe(true);
    });

    it('tx.deleteMany, without and with the (accepted and ignored) flag: undone by the rollback', async () => {
      const plain = await trailerType('delete-many');
      const flagged = await trailerType('delete-many-flag');

      await rolledBack(async (tx) => {
        expect(await tx.trailerType.deleteMany({ where: { id: plain } })).toEqual({ count: 1 });
        expect(await tx.trailerType.deleteMany(withDeleted({ where: { id: flagged } }))).toEqual({ count: 1 });
        expect(await tx.trailerType.count({ where: { id: { in: [plain, flagged] } } })).toBe(0);
      });

      expect(await trailerTypeExists(plain)).toBe(true);
      expect(await trailerTypeExists(flagged)).toBe(true);
    });

    it('a committed tx.delete removes the row', async () => {
      const id = await trailerType('commit');

      await db.$transaction(async (tx) => {
        await tx.trailerType.delete({ where: { id } });
      });

      expect(await trailerTypeExists(id)).toBe(false);
    });

    it('the ambient transaction (`inTransaction` → `prisma.tx`): undone by the rollback', async () => {
      const id = await trailerType('ambient');

      await ambientRolledBack(async (tx) => {
        await tx.trailerType.delete({ where: { id } });
        expect(await trailerTypeExists(id)).toBe(true);
      });

      expect(await trailerTypeExists(id)).toBe(true);
    });

    it('keeps Prisma error codes: P2025 for a missing row', async () => {
      await expect(
        db.$transaction((tx) => tx.trailerType.delete({ where: { id: randomUUID() } })),
      ).rejects.toMatchObject({ code: 'P2025' });
    });
  });

  describe('a soft model (Vehicle)', () => {
    it('tx.delete stays a soft delete: hidden inside, the row kept with deletedAt, live outside until the commit, undone by the rollback', async () => {
      const id = await vehicle('soft');

      await rolledBack(async (tx) => {
        await tx.vehicle.delete({ where: { id } });
        expect(await tx.vehicle.findFirst({ where: { id } })).toBeNull();
        const inside = await tx.vehicle.findUnique(withDeleted({ where: { id }, select: { deletedAt: true } }));
        expect(inside?.deletedAt).toBeInstanceOf(Date);
        expect(await vehicleRow(id)).toEqual({ deletedAt: null });
      });

      expect(await vehicleRow(id)).toEqual({ deletedAt: null });
    });

    it('tx.deleteMany stays a soft delete, undone by the rollback', async () => {
      const a = await vehicle('soft-many-a');
      const b = await vehicle('soft-many-b');

      await rolledBack(async (tx) => {
        expect(await tx.vehicle.deleteMany({ where: { id: { in: [a, b] } } })).toEqual({ count: 2 });
        expect(await tx.vehicle.count({ where: { id: { in: [a, b] } } })).toBe(0);
        expect(await tx.vehicle.count(withDeleted({ where: { id: { in: [a, b] } } }))).toBe(2);
      });

      expect(await vehicleRow(a)).toEqual({ deletedAt: null });
      expect(await vehicleRow(b)).toEqual({ deletedAt: null });
    });

    it('a committed soft delete stamps deletedAt and keeps the row', async () => {
      const id = await vehicle('soft-commit');

      await db.$transaction(async (tx) => {
        await tx.vehicle.delete({ where: { id } });
      });

      expect((await vehicleRow(id))?.deletedAt).toBeInstanceOf(Date);
    });

    it('the INCLUDE_SOFT_DELETED hard delete (delete and deleteMany) runs inside the transaction', async () => {
      const one = await vehicle('hard-one');
      const many = await vehicle('hard-many');

      await rolledBack(async (tx) => {
        await tx.vehicle.delete(withDeleted({ where: { id: one } }));
        expect(await tx.vehicle.deleteMany(withDeleted({ where: { id: many } }))).toEqual({ count: 1 });
        // Physically gone inside — not merely soft-deleted…
        expect(await tx.vehicle.count(withDeleted({ where: { id: { in: [one, many] } } }))).toBe(0);
        // …and untouched for other connections.
        expect(await vehicleRow(one)).toEqual({ deletedAt: null });
      });

      expect(await vehicleRow(one)).toEqual({ deletedAt: null });
      expect(await vehicleRow(many)).toEqual({ deletedAt: null });
    });

    it('a committed hard delete removes the row; P2025 for a missing one', async () => {
      const id = await vehicle('hard-commit');

      await db.$transaction(async (tx) => {
        await tx.vehicle.delete(withDeleted({ where: { id } }));
      });

      expect(await vehicleRow(id)).toBeNull();
      await expect(
        db.$transaction((tx) => tx.vehicle.delete(withDeleted({ where: { id: randomUUID() } }))),
      ).rejects.toMatchObject({ code: 'P2025' });
    });
  });

  describe('the call sites that leaked, on the ambient transaction', () => {
    it('StanowiskoRoleMappingRepository.deleteByCode', async () => {
      const code = n('POSITION').toUpperCase().replace(/-/g, '_');
      const row = await prisma.stanowiskoRoleMapping.create({
        data: { stanowiskoCode: code, stanowiskoName: 'Planista testowy', role: 'planista', lider: false },
        select: { id: true },
      });
      ids.mappings.push(row.id);

      await ambientRolledBack(async () => {
        await expect(mappings.deleteByCode(code)).resolves.toBe(true);
      });

      expect(await prisma.stanowiskoRoleMapping.findUnique({ where: { id: row.id } })).not.toBeNull();
    });

    it('CarriersRepository.purge — the carrier and its user both stay', async () => {
      const c = await carrier('hard');

      await ambientRolledBack(async (tx) => {
        await carriers.purge(c.id);
        expect(await tx.carrier.count(withDeleted({ where: { id: c.id } }))).toBe(0);
        expect(await tx.user.count(withDeleted({ where: { id: c.userId } }))).toBe(0);
      });

      expect(await prisma.carrier.findUnique({ where: { id: c.id } })).not.toBeNull();
      expect(await prisma.user.findUnique({ where: { id: c.userId } })).not.toBeNull();
    });

    it('VehiclesRepository.hardDelete', async () => {
      const id = await vehicle('repo-hard');

      await ambientRolledBack(async (tx) => {
        await vehicles.hardDelete(id);
        expect(await tx.vehicle.count(withDeleted({ where: { id } }))).toBe(0);
      });

      expect(await vehicleRow(id)).toEqual({ deletedAt: null });
    });
  });
});
