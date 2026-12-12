// PushRepository — the shape of the Prisma calls (docs/35 decisions 17, 32, 37).
// Real Postgres behaviour (upsert re-bind, the cap, the transaction) is pinned
// by `apps/api/test/push-subscriptions.db.spec.ts`.

import type { PrismaService } from '../prisma/prisma.service';
import { PUSH_MAX_SUBSCRIPTIONS_PER_USER } from './push.constants';
import { PushRepository } from './push.repository';

const NOW = new Date('2026-11-12T10:00:00.000Z');
const ROW = { id: 'sub-new', locale: 'pl', createdAt: NOW, lastSeenAt: NOW, lastSuccessAt: null };

function harness(overflow: Array<{ id: string }> = []) {
  const tx = {
    pushSubscription: {
      upsert: jest.fn(async (_args: unknown) => ROW),
      findMany: jest.fn(async (_args: unknown) => overflow),
    },
    user: { update: jest.fn(async (_args: unknown) => ({ id: 'u-1' })) },
  };
  const $transaction = jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx));
  const root = {
    $transaction,
    pushSubscription: {
      deleteMany: jest.fn(async (_args: unknown) => ({ count: 1 })),
      findMany: jest.fn(async (_args: unknown) => []),
      updateMany: jest.fn(async (_args: unknown) => ({ count: 1 })),
      findUnique: jest.fn(async (_args: unknown) => null),
    },
    delegation: { findFirst: jest.fn(async (_args: unknown) => null as unknown) },
  };
  const prisma = { client: root } as unknown as PrismaService;
  return { repo: new PushRepository(prisma), tx, root, $transaction };
}

const INPUT = {
  userId: 'u-1',
  endpoint: 'https://fcm.googleapis.com/fcm/send/x',
  p256dh: 'BP',
  auth: 'A',
  locale: 'pl',
  userAgent: 'UA',
  now: NOW,
};

describe('PushRepository.upsertForUser', () => {
  it('upserts by endpoint in a transaction; the update re-binds the owner and every field but the endpoint', async () => {
    const h = harness();

    await expect(h.repo.upsertForUser(INPUT)).resolves.toEqual({ row: ROW, evicted: 0 });

    expect(h.$transaction).toHaveBeenCalledTimes(1);
    expect(h.tx.pushSubscription.upsert).toHaveBeenCalledWith({
      where: { endpoint: INPUT.endpoint },
      create: { endpoint: INPUT.endpoint, userId: 'u-1', p256dh: 'BP', auth: 'A', locale: 'pl', userAgent: 'UA', lastSeenAt: NOW },
      update: { userId: 'u-1', p256dh: 'BP', auth: 'A', locale: 'pl', userAgent: 'UA', lastSeenAt: NOW },
      select: { id: true, locale: true, createdAt: true, lastSeenAt: true, lastSuccessAt: true },
    });
  });

  it('looks for the overflow among the OTHER rows of the user, newest re-bind first, past cap − 1', async () => {
    const h = harness();

    await h.repo.upsertForUser(INPUT);

    expect(h.tx.pushSubscription.findMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', id: { not: 'sub-new' } },
      orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: PUSH_MAX_SUBSCRIPTIONS_PER_USER - 1,
      select: { id: true },
    });
    expect(PUSH_MAX_SUBSCRIPTIONS_PER_USER).toBe(10);
    expect(h.tx.user.update).not.toHaveBeenCalled();
  });

  it('evicts the overflow through the owner relation, on the same tx', async () => {
    const h = harness([{ id: 'old-1' }, { id: 'old-2' }]);

    await expect(h.repo.upsertForUser(INPUT)).resolves.toEqual({ row: ROW, evicted: 2 });

    expect(h.tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { pushSubscriptions: { deleteMany: { id: { in: ['old-1', 'old-2'] } } } },
      select: { id: true },
    });
    expect(h.root.pushSubscription.deleteMany).not.toHaveBeenCalled();
  });
});

describe('PushRepository — other access', () => {
  it('deleteOwn: by (endpoint, userId) only, returns the count', async () => {
    const h = harness();

    await expect(h.repo.deleteOwn('u-1', 'https://e')).resolves.toBe(1);

    expect(h.root.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { endpoint: 'https://e', userId: 'u-1' } });
  });

  it('findRecipients: role IN, active, deletedAt null — explicitly, on the relation filter', async () => {
    const h = harness();

    await h.repo.findRecipients(['eksport']);

    expect(h.root.pushSubscription.findMany).toHaveBeenCalledWith({
      where: { user: { role: { in: ['eksport'] }, active: true, deletedAt: null } },
      select: {
        id: true,
        locale: true,
        user: { select: { id: true, role: true, lider: true, extraPermissions: true, deniedPermissions: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  });

  it('markDelivered: updateMany (no error when the row went meanwhile)', async () => {
    const h = harness();
    await h.repo.markDelivered('sub-1', NOW);
    expect(h.root.pushSubscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1' }, data: { lastSuccessAt: NOW } });
  });

  it('findForDelivery selects the keys — they are read here and nowhere near a job', async () => {
    const h = harness();
    await h.repo.findForDelivery('sub-1');
    expect(h.root.pushSubscription.findUnique).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      select: { id: true, userId: true, endpoint: true, p256dh: true, auth: true },
    });
  });

  it('findDelegation maps the carrier login user; a missing row is null', async () => {
    const h = harness();
    await expect(h.repo.findDelegation('d-1')).resolves.toBeNull();

    h.root.delegation.findFirst.mockResolvedValueOnce({
      id: 'd-1',
      status: 'zgloszony',
      departureAt: NOW,
      vehicle: { plateNumber: 'WGM 1', sideNumber: null },
      carrier: { user: { name: null, login: 'tk' } },
    });
    await expect(h.repo.findDelegation('d-1')).resolves.toEqual({
      id: 'd-1',
      status: 'zgloszony',
      departureAt: NOW,
      vehicle: { plateNumber: 'WGM 1', sideNumber: null },
      carrier: { name: null, login: 'tk' },
    });
  });
});
