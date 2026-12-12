// UsersRepository — the writes that take a user's Web Push subscriptions with
// them (docs/35 decision 31). Unit level: the shape of the Prisma calls. The
// transaction semantics against real Postgres (the nested delete rolls back
// with the transaction) are pinned by
// `apps/api/test/push-subscriptions.db.spec.ts`.

import type { PrismaService } from '../prisma/prisma.service';
import { UsersRepository } from './users.repository';

type Call = [op: string, args: unknown];

function harness() {
  const calls: Call[] = [];
  const delegate = (scope: string) => ({
    update: jest.fn(async (args: unknown) => {
      calls.push([`${scope}.user.update`, args]);
      return { id: 'u-1' };
    }),
    delete: jest.fn(async (args: unknown) => {
      calls.push([`${scope}.user.delete`, args]);
      return { id: 'u-1' };
    }),
  });
  const root = delegate('root');
  const tx = { user: delegate('tx') };
  const $transaction = jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
    calls.push(['$transaction', null]);
    return fn(tx);
  });
  const prisma = { user: root, client: { $transaction, user: root } } as unknown as PrismaService;
  return { repo: new UsersRepository(prisma), calls, $transaction };
}

describe('UsersRepository — Web Push subscriptions (docs/35 decision 31)', () => {
  it('updateAndDropPushSubscriptions: one UPDATE carrying the data and a nested deleteMany of every subscription', async () => {
    const h = harness();

    await h.repo.updateAndDropPushSubscriptions('u-1', { active: false, directorySyncedAt: new Date(0) });

    expect(h.calls).toEqual([
      [
        'root.user.update',
        {
          where: { id: 'u-1' },
          data: { active: false, directorySyncedAt: new Date(0), pushSubscriptions: { deleteMany: {} } },
        },
      ],
    ]);
  });

  it('update leaves the subscriptions alone', async () => {
    const h = harness();

    await h.repo.update('u-1', { role: 'weryfikator' });

    expect(h.calls).toEqual([['root.user.update', { where: { id: 'u-1' }, data: { role: 'weryfikator' } }]]);
  });

  it('softDelete keeps the planista team membership — no team_members write', async () => {
    const h = harness();

    await h.repo.softDelete('u-1');

    for (const [, args] of h.calls) {
      expect(JSON.stringify(args ?? {})).not.toContain('teamMemberships');
    }
  });

  it('softDelete: one transaction — nested deleteMany of the subscriptions, then the soft delete, both on tx', async () => {
    const h = harness();

    await h.repo.softDelete('u-1');

    expect(h.$transaction).toHaveBeenCalledTimes(1);
    expect(h.calls).toEqual([
      ['$transaction', null],
      [
        'tx.user.update',
        { where: { id: 'u-1' }, data: { pushSubscriptions: { deleteMany: {} } }, select: { id: true } },
      ],
      ['tx.user.delete', { where: { id: 'u-1' } }],
    ]);
  });
});

// 2026-11-12 — leaving the planista role leaves his team, in the same UPDATE.
describe('UsersRepository — planista team membership (company-wide teams, T1)', () => {
  it('dropPlannerTeamMembership becomes a nested deleteMany of his planista row — not a column', async () => {
    const h = harness();

    await h.repo.update('u-1', { role: 'opiekun', dropPlannerTeamMembership: true });

    expect(h.calls).toEqual([
      [
        'root.user.update',
        {
          where: { id: 'u-1' },
          data: { role: 'opiekun', teamMemberships: { deleteMany: { kind: 'planista' } } },
        },
      ],
    ]);
  });

  it('…and rides along with the push-subscription drop of a deactivating write', async () => {
    const h = harness();

    await h.repo.updateAndDropPushSubscriptions('u-1', {
      role: 'opiekun',
      active: false,
      dropPlannerTeamMembership: true,
    });

    expect(h.calls).toEqual([
      [
        'root.user.update',
        {
          where: { id: 'u-1' },
          data: {
            role: 'opiekun',
            active: false,
            teamMemberships: { deleteMany: { kind: 'planista' } },
            pushSubscriptions: { deleteMany: {} },
          },
        },
      ],
    ]);
  });

  it('findPlannerTeam reads his planista row and returns the team, or null', async () => {
    const findFirst = jest
      .fn()
      .mockResolvedValueOnce({ team: { id: 't-1', name: '1.1.13' } })
      .mockResolvedValueOnce(null);
    const prisma = { client: { teamMember: { findFirst } } } as unknown as PrismaService;
    const repo = new UsersRepository(prisma);

    await expect(repo.findPlannerTeam('u-1')).resolves.toEqual({ id: 't-1', name: '1.1.13' });
    await expect(repo.findPlannerTeam('u-2')).resolves.toBeNull();
    expect(findFirst).toHaveBeenCalledWith({
      where: { userId: 'u-1', kind: 'planista' },
      select: { team: { select: { id: true, name: true } } },
    });
  });
});

// T3 (2026-11-13) — the dispatcher roster lives in team_members too.
describe('UsersRepository — dispatcher team memberships (T3)', () => {
  it('dropDispatcherTeamMemberships becomes a nested deleteMany of ALL his dyspozytor rows', async () => {
    const h = harness();

    await h.repo.update('u-1', { role: 'opiekun', dropDispatcherTeamMemberships: true });

    expect(h.calls).toEqual([
      [
        'root.user.update',
        {
          where: { id: 'u-1' },
          data: { role: 'opiekun', teamMemberships: { deleteMany: { kind: 'dyspozytor' } } },
        },
      ],
    ]);
  });

  it('both flags at once → one deleteMany over both kinds', async () => {
    const h = harness();

    await h.repo.update('u-1', {
      role: 'opiekun',
      dropPlannerTeamMembership: true,
      dropDispatcherTeamMemberships: true,
    });

    expect(h.calls).toEqual([
      [
        'root.user.update',
        {
          where: { id: 'u-1' },
          data: {
            role: 'opiekun',
            teamMemberships: { deleteMany: { kind: { in: ['planista', 'dyspozytor'] } } },
          },
        },
      ],
    ]);
  });

  it('findDispatcherTeams: one query — teams with his dyspozytor row, by name', async () => {
    const findMany = jest.fn(async () => [
      { id: 't-1', name: '1.2.3' },
      { id: 't-2', name: '1.2.5' },
    ]);
    const prisma = { client: { team: { findMany } } } as unknown as PrismaService;
    const repo = new UsersRepository(prisma);

    await expect(repo.findDispatcherTeams('u-1')).resolves.toEqual([
      { id: 't-1', name: '1.2.3' },
      { id: 't-2', name: '1.2.5' },
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: { members: { some: { userId: 'u-1', kind: 'dyspozytor' } } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  });
});

// docs/36 §3.1 p. 11 — the `email` mark of a przewoźnik lives on his carrier
// row; an e-mail change through PATCH /users/:id writes the cleared list in
// the SAME user UPDATE (nested relation write), never as a user column.
describe('UsersRepository — carrier pendingFields (docs/36)', () => {
  it('carrierPendingFields becomes a nested update of the carrier — not a column', async () => {
    const h = harness();

    await h.repo.update('u-1', { email: 'biuro@trans-pol.pl', carrierPendingFields: ['nip'] });

    expect(h.calls).toEqual([
      [
        'root.user.update',
        {
          where: { id: 'u-1' },
          data: {
            email: 'biuro@trans-pol.pl',
            carrierProfile: { update: { pendingFields: ['nip'] } },
          },
        },
      ],
    ]);
  });

  it('findOwnCarrierPendingFields reads the live carrier of the user, or null', async () => {
    const findFirst = jest
      .fn()
      .mockResolvedValueOnce({ pendingFields: ['email', 'nip'] })
      .mockResolvedValueOnce(null);
    const prisma = { tx: { carrier: { findFirst } } } as unknown as PrismaService;
    const repo = new UsersRepository(prisma);

    await expect(repo.findOwnCarrierPendingFields('u-c-1')).resolves.toEqual(['email', 'nip']);
    await expect(repo.findOwnCarrierPendingFields('u-x')).resolves.toBeNull();
    expect(findFirst).toHaveBeenCalledWith({
      where: { userId: 'u-c-1', deletedAt: null },
      select: { pendingFields: true },
    });
  });
});
