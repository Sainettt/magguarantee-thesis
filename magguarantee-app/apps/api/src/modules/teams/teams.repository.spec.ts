// TeamsRepository — the dispatcher roster in `team_members` (T3, 2026-11-13).
// The real Postgres behaviour (both rosters, two teams per dispatcher, FK
// RESTRICT) is pinned by `test/team-members.db.spec.ts`; this spec pins the
// queries the repository issues, without a database.

import type { PrismaService } from '../prisma/prisma.service';
import { TeamsRepository } from './teams.repository';

const NOW = new Date('2026-11-13T10:00:00.000Z');

type MemberRow = { teamId: string; userId: string; kind: 'planista' | 'dyspozytor' };

/** An in-memory `team_members` behind the delegate methods the sync uses. */
function harness(initial: MemberRow[] = []) {
  let rows = [...initial];
  const matches = (where: Record<string, unknown>) => (r: MemberRow) => {
    if (where.teamId !== undefined && r.teamId !== where.teamId) return false;
    if (where.kind !== undefined && r.kind !== where.kind) return false;
    const userId = where.userId as { in?: string[] } | undefined;
    if (userId?.in && !userId.in.includes(r.userId)) return false;
    return true;
  };
  const teamMember = {
    findMany: jest.fn(async (args: { where: Record<string, unknown> }) =>
      rows.filter(matches(args.where)).map((r) => ({ userId: r.userId })),
    ),
    deleteMany: jest.fn(async (args: { where: Record<string, unknown> }) => {
      const before = rows.length;
      rows = rows.filter((r) => !matches(args.where)(r));
      return { count: before - rows.length };
    }),
    createMany: jest.fn(async (args: { data: MemberRow[] }) => {
      rows.push(...args.data);
      return { count: args.data.length };
    }),
  };
  const prisma = {
    tx: { teamMember },
    inTransaction: jest.fn(async <T>(fn: () => Promise<T>) => fn()),
  } as unknown as PrismaService;
  return { repo: new TeamsRepository(prisma), teamMember, rows: () => rows };
}

describe('TeamsRepository.syncDispatchers (T3)', () => {
  it('replaces THIS team’s dispatcher rows; the same dispatcher in another team is untouched', async () => {
    const h = harness([
      { teamId: 't-1', userId: 'd-1', kind: 'dyspozytor' },
      { teamId: 't-2', userId: 'd-1', kind: 'dyspozytor' },
      { teamId: 't-1', userId: 'd-2', kind: 'dyspozytor' },
      { teamId: 't-1', userId: 'p-1', kind: 'planista' },
    ]);

    const out = await h.repo.syncDispatchers('t-1', ['d-2', 'd-3', 'd-3']);

    expect(out).toEqual({ removed: ['d-1'], added: ['d-3'], movedFrom: [] });
    expect(h.rows()).toEqual(
      expect.arrayContaining([
        { teamId: 't-2', userId: 'd-1', kind: 'dyspozytor' },
        { teamId: 't-1', userId: 'd-2', kind: 'dyspozytor' },
        { teamId: 't-1', userId: 'd-3', kind: 'dyspozytor' },
        { teamId: 't-1', userId: 'p-1', kind: 'planista' },
      ]),
    );
    expect(h.rows()).toHaveLength(4);
    // Deletes are scoped to (team, kind, leavers) — never another team's rows.
    expect(h.teamMember.deleteMany).toHaveBeenCalledWith({
      where: { teamId: 't-1', kind: 'dyspozytor', userId: { in: ['d-1'] } },
    });
  });

  it('a joiner already in another team simply gets a second row (no move)', async () => {
    const h = harness([{ teamId: 't-2', userId: 'd-1', kind: 'dyspozytor' }]);

    await h.repo.syncDispatchers('t-1', ['d-1']);

    expect(h.rows()).toEqual([
      { teamId: 't-2', userId: 'd-1', kind: 'dyspozytor' },
      { teamId: 't-1', userId: 'd-1', kind: 'dyspozytor' },
    ]);
    expect(h.teamMember.deleteMany).not.toHaveBeenCalled();
  });

  it('[] empties the roster; nothing to add → no createMany', async () => {
    const h = harness([{ teamId: 't-1', userId: 'd-1', kind: 'dyspozytor' }]);

    await h.repo.syncDispatchers('t-1', []);

    expect(h.rows()).toEqual([]);
    expect(h.teamMember.createMany).not.toHaveBeenCalled();
  });
});

describe('TeamsRepository rosters (T3) — one nested members read, split by kind', () => {
  it('dispatchers and planiści both come from team_members, each by login; soft-deleted → inactive', async () => {
    const member = (id: string, login: string, over: Record<string, unknown> = {}) => ({
      id,
      name: null,
      login,
      active: true,
      deletedAt: null,
      ...over,
    });
    const findUnique = jest.fn(async (_a: unknown) => ({
      id: 't-1',
      name: '1.2.3',
      active: true,
      members: [
        { kind: 'dyspozytor', user: member('d-2', 'zofia') },
        { kind: 'planista', user: member('p-1', 'piotr') },
        { kind: 'dyspozytor', user: member('d-1', 'adam', { deletedAt: NOW }) },
      ],
      _count: { vehicles: 2 },
      createdAt: NOW,
      updatedAt: NOW,
    }));
    const repo = new TeamsRepository({ tx: { team: { findUnique } } } as unknown as PrismaService);

    const row = await repo.findById('t-1');

    const include = (findUnique.mock.calls[0]![0] as { include: Record<string, unknown> }).include;
    expect(include).not.toHaveProperty('dispatchers');
    expect(include).toHaveProperty('members');
    expect(row?.dispatchers).toEqual([
      { id: 'd-1', name: null, login: 'adam', active: false },
      { id: 'd-2', name: null, login: 'zofia', active: true },
    ]);
    expect(row?.planners).toEqual([{ id: 'p-1', name: null, login: 'piotr', active: true }]);
  });

  it('findDispatcherTeams groups each dispatcher’s teams, sorted by name', async () => {
    const findMany = jest.fn(async (_a: unknown) => [
      { userId: 'd-1', team: { id: 't-2', name: '1.2.5', active: true } },
      { userId: 'd-1', team: { id: 't-1', name: '1.2.3', active: false } },
      { userId: 'd-2', team: { id: 't-2', name: '1.2.5', active: true } },
    ]);
    const repo = new TeamsRepository({ tx: { teamMember: { findMany } } } as unknown as PrismaService);

    const out = await repo.findDispatcherTeams(['d-1', 'd-2', 'd-3']);

    expect(findMany).toHaveBeenCalledWith({
      where: { kind: 'dyspozytor', userId: { in: ['d-1', 'd-2', 'd-3'] } },
      select: { userId: true, team: { select: { id: true, name: true, active: true } } },
    });
    expect(out.get('d-1')).toEqual([
      { id: 't-1', name: '1.2.3', active: false },
      { id: 't-2', name: '1.2.5', active: true },
    ]);
    expect(out.get('d-2')).toEqual([{ id: 't-2', name: '1.2.5', active: true }]);
    expect(out.has('d-3')).toBe(false);
    await expect(repo.findDispatcherTeams([])).resolves.toEqual(new Map());
  });
});

// docs/39 §5 — the team's `vehicleCount` is a NESTED `_count`, which the
// soft-delete extension does not filter: a vehicle deleted one by one, or
// archived with its carrier (it keeps `active`), must not count.
describe('TeamsRepository — vehicleCount counts live vehicles only (docs/39 §5)', () => {
  const shape = (findUnique: jest.Mock) =>
    (findUnique.mock.calls[0]![0] as { include: { _count: unknown } }).include._count;

  it('the nested `_count.vehicles` filters `deletedAt: null` (switched-off vehicles still count)', async () => {
    const findUnique = jest.fn(async (_a: unknown) => ({
      id: 't-1',
      name: 'A',
      active: true,
      members: [],
      _count: { vehicles: 3 },
      createdAt: NOW,
      updatedAt: NOW,
    }));
    const repo = new TeamsRepository({ tx: { team: { findUnique } } } as unknown as PrismaService);

    const row = await repo.findById('t-1');

    expect(shape(findUnique)).toEqual({ select: { vehicles: { where: { deletedAt: null } } } });
    expect(row?.vehicleCount).toBe(3);
  });

  it('the list uses the same shape', async () => {
    const findMany = jest.fn(async (_a: unknown) => []);
    const repo = new TeamsRepository({ tx: { team: { findMany } } } as unknown as PrismaService);

    await repo.list({});

    expect((findMany.mock.calls[0]![0] as { include: { _count: unknown } }).include._count).toEqual({
      select: { vehicles: { where: { deletedAt: null } } },
    });
  });
});
