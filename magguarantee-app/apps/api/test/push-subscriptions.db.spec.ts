/**
 * DB-backed checks of the Web Push storage (docs/35 stage 5, decisions 17,
 * 31, 32, 36, 37) through the real extended client (`PrismaService`):
 *
 *   - upsert by endpoint re-binds a browser's row to the new user (decision 17);
 *   - the cap of 10 per user evicts the least recently re-bound (decision 37);
 *   - DELETE removes only the caller's own row (decision 36);
 *   - recipients: role, active, not soft-deleted (decision 32);
 *   - deactivation and soft delete drop the user's rows (decision 31);
 *   - deletes inside an interactive transaction roll back with it: the nested
 *     relation delete the repositories use, a delegate `deleteMany` (it escaped
 *     the transaction until the soft-delete extension fix of 2026-11-12 —
 *     `soft-delete-transactions.db.spec.ts`) and the soft delete.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch or dev database.
 */

import { prisma } from '@magguarantee/database';

import { PrismaService } from '../src/modules/prisma/prisma.service';
import { PushRepository } from '../src/modules/push/push.repository';
import { UsersRepository } from '../src/modules/users/users.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `PUSH-${RUN}-${s}`;
const endpoint = (s: string): string => `https://fcm.googleapis.com/fcm/send/${RUN}-${s}`;
const P256DH = `B${'A'.repeat(86)}`;
const AUTH = 'A'.repeat(22);

describeIfDb('Web Push storage (real Postgres)', () => {
  const prismaService = new PrismaService();
  const push = new PushRepository(prismaService);
  const users = new UsersRepository(prismaService);
  const ids: string[] = [];

  async function user(tag: string, role: 'eksport' | 'weryfikator' | 'przewoznik', extra: object = {}): Promise<string> {
    const u = await prisma.user.create({
      data: { login: n(tag), email: `${n(tag)}@example.com`, passwordHash: 'x', role, name: tag, ...extra },
    });
    ids.push(u.id);
    return u.id;
  }

  async function subscribe(userId: string, tag: string, at: Date, locale = 'pl') {
    return push.upsertForUser({ userId, endpoint: endpoint(tag), p256dh: P256DH, auth: AUTH, locale, userAgent: 'UA', now: at });
  }

  const countFor = (userId: string): Promise<number> => prisma.pushSubscription.count({ where: { userId } });

  afterAll(async () => {
    await prisma.pushSubscription.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  it('upsert by endpoint: one row per browser, re-bound to the last user who opened a panel', async () => {
    const a = await user('rebind-a', 'eksport');
    const b = await user('rebind-b', 'weryfikator');

    const first = await subscribe(a, 'shared', new Date('2026-11-01T08:00:00.000Z'));
    const second = await push.upsertForUser({
      userId: b,
      endpoint: endpoint('shared'),
      p256dh: `B${'C'.repeat(86)}`,
      auth: 'C'.repeat(22),
      locale: 'en',
      userAgent: null,
      now: new Date('2026-11-02T08:00:00.000Z'),
    });

    expect(second.row.id).toBe(first.row.id);
    const stored = await prisma.pushSubscription.findUniqueOrThrow({ where: { endpoint: endpoint('shared') } });
    expect(stored).toMatchObject({
      userId: b,
      p256dh: `B${'C'.repeat(86)}`,
      locale: 'en',
      userAgent: null,
      lastSeenAt: new Date('2026-11-02T08:00:00.000Z'),
    });
    expect(await countFor(a)).toBe(0);
  });

  it('at most 10 per user — the 11th evicts the least recently re-bound, in the same transaction', async () => {
    const u = await user('cap', 'eksport');
    for (let i = 0; i < 10; i += 1) {
      await subscribe(u, `cap-${i}`, new Date(Date.UTC(2026, 10, 1, 8, i)));
    }
    // Re-bind the oldest: it becomes the newest and survives.
    await subscribe(u, 'cap-0', new Date(Date.UTC(2026, 10, 2, 8, 0)));

    const result = await subscribe(u, 'cap-new', new Date(Date.UTC(2026, 10, 3, 8, 0)));

    expect(result.evicted).toBe(1);
    expect(await countFor(u)).toBe(10);
    const left = await prisma.pushSubscription.findMany({ where: { userId: u }, select: { endpoint: true } });
    const endpoints = left.map((r) => r.endpoint);
    expect(endpoints).toContain(endpoint('cap-0'));
    expect(endpoints).toContain(endpoint('cap-new'));
    // cap-1 was the oldest after the re-bind.
    expect(endpoints).not.toContain(endpoint('cap-1'));
  });

  it('deleteOwn removes only the caller’s own row', async () => {
    const owner = await user('own-a', 'eksport');
    const other = await user('own-b', 'eksport');
    await subscribe(owner, 'own', new Date());

    await expect(push.deleteOwn(other, endpoint('own'))).resolves.toBe(0);
    expect(await countFor(owner)).toBe(1);
    await expect(push.deleteOwn(owner, endpoint('own'))).resolves.toBe(1);
    expect(await countFor(owner)).toBe(0);
    await expect(push.deleteOwn(owner, endpoint('never-existed'))).resolves.toBe(0);
  });

  it('findRecipients: the role, active, not soft-deleted', async () => {
    const live = await user('rcpt-live', 'eksport');
    const inactive = await user('rcpt-inactive', 'eksport', { active: false });
    const deleted = await user('rcpt-deleted', 'eksport', { deletedAt: new Date('2026-11-01T00:00:00.000Z') });
    const wer = await user('rcpt-wer', 'weryfikator');
    for (const [u, tag] of [
      [live, 'rcpt-live'],
      [inactive, 'rcpt-inactive'],
      [deleted, 'rcpt-deleted'],
      [wer, 'rcpt-wer'],
    ] as const) {
      await prisma.pushSubscription.create({
        data: { userId: u, endpoint: endpoint(tag), p256dh: P256DH, auth: AUTH, locale: 'pl' },
      });
    }

    const rows = await push.findRecipients(['eksport']);
    const mine = rows.filter((r) => [live, inactive, deleted, wer].includes(r.user.id));

    expect(mine.map((r) => r.user.id)).toEqual([live]);
    expect(mine[0]?.user).toEqual({
      id: live,
      role: 'eksport',
      lider: false,
      extraPermissions: [],
      deniedPermissions: [],
    });
  });

  it('delivery bookkeeping: findForDelivery, markDelivered, deleteById (a missing row is no error)', async () => {
    const u = await user('deliver', 'weryfikator');
    const { row } = await subscribe(u, 'deliver', new Date());

    await expect(push.findForDelivery(row.id)).resolves.toEqual({
      id: row.id,
      userId: u,
      endpoint: endpoint('deliver'),
      p256dh: P256DH,
      auth: AUTH,
    });
    const at = new Date('2026-11-12T10:00:00.000Z');
    await push.markDelivered(row.id, at);
    expect((await prisma.pushSubscription.findUniqueOrThrow({ where: { id: row.id } })).lastSuccessAt).toEqual(at);

    await expect(push.deleteById(row.id)).resolves.toBe(1);
    await expect(push.deleteById(row.id)).resolves.toBe(0);
    await expect(push.markDelivered(row.id, at)).resolves.toBeUndefined();
    await expect(push.findForDelivery(row.id)).resolves.toBeNull();
  });

  describe('decision 31 — the account takes its subscriptions with it', () => {
    it('updateAndDropPushSubscriptions (deactivate / update active=false / deprovision)', async () => {
      const u = await user('deact', 'eksport');
      await subscribe(u, 'deact-1', new Date());
      await subscribe(u, 'deact-2', new Date());

      const updated = await users.updateAndDropPushSubscriptions(u, { active: false });

      expect(updated.active).toBe(false);
      expect(await countFor(u)).toBe(0);
    });

    it('softDelete: deletedAt set, subscriptions gone', async () => {
      const u = await user('softdel', 'weryfikator');
      await subscribe(u, 'softdel', new Date());

      await users.softDelete(u);

      const row = await prisma.user.findUniqueOrThrow({ where: { id: u } });
      expect(row.deletedAt).toBeInstanceOf(Date);
      expect(await countFor(u)).toBe(0);
    });

    it('the plain update keeps them', async () => {
      const u = await user('keep', 'eksport');
      await subscribe(u, 'keep', new Date());

      await users.update(u, { name: 'Renamed' });

      expect(await countFor(u)).toBe(1);
    });
  });

  describe('deletes inside an interactive transaction roll back with it', () => {
    it('a nested relation deleteMany rolls back with the interactive transaction', async () => {
      const u = await user('tx-nested', 'eksport');
      await subscribe(u, 'tx-nested', new Date());

      await prismaService.client
        .$transaction(async (tx) => {
          await tx.user.update({ where: { id: u }, data: { pushSubscriptions: { deleteMany: {} } } });
          throw new Error('rollback');
        })
        .catch(() => undefined);

      expect(await countFor(u)).toBe(1);
    });

    it('a delegate deleteMany of the non-soft model too (escaped the transaction before the soft-delete extension fix of 2026-11-12)', async () => {
      const u = await user('tx-delegate', 'eksport');
      await subscribe(u, 'tx-delegate', new Date());

      await prismaService.client
        .$transaction(async (tx) => {
          await tx.pushSubscription.deleteMany({ where: { userId: u } });
          throw new Error('rollback');
        })
        .catch(() => undefined);

      expect(await countFor(u)).toBe(1);
    });

    it('the soft delete inside the transaction rolls back too', async () => {
      const u = await user('tx-soft', 'eksport');

      await prismaService.client
        .$transaction(async (tx) => {
          await tx.user.delete({ where: { id: u } });
          throw new Error('rollback');
        })
        .catch(() => undefined);

      expect((await prisma.user.findUniqueOrThrow({ where: { id: u } })).deletedAt).toBeNull();
    });
  });
});
