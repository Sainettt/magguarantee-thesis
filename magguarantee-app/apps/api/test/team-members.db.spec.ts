/**
 * DB-backed proof of the planiści roster of a company-wide team (2026-11-12,
 * stage T1, migration `20261112160000_team_members`).
 *
 * Covers, through the real extended client (`PrismaService`) and the real
 * repositories / `TeamsService`:
 *   - `TeamsRepository.syncPlanners`: full replacement, and the MOVE of a
 *     planista from another team (old row deleted + new row inserted in one
 *     transaction) — committed, and undone together by a rollback on the
 *     ambient `@Audit` path (`inTransaction` → `prisma.tx`);
 *   - the partial unique `TeamMember_planista_one_team_key` surfaces as P2002
 *     with `meta.target = ["userId"]`, the (team, user) primary key as P2002
 *     `["teamId","userId"]`; a concurrent move that loses on it is a 409 from
 *     `TeamsService` (the other transaction's row was invisible to the move's
 *     read, so only the index catches it);
 *   - hard delete: `TeamsService` answers 409 for a team with planiści, and the
 *     FK `team_members_teamId_fkey` (ON DELETE RESTRICT) backs it up with P2003;
 *   - `UsersRepository`: `dropPlannerTeamMembership` deletes the row in the
 *     user's own UPDATE; deactivation and soft-delete keep it, and the roster
 *     then reports the member `active: false`.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database migrated to the
 * worktree's schema (`team_members` must exist).
 */

import { ConflictException } from '@nestjs/common';

import { prisma } from '@magguarantee/database';

import { PrismaService } from '../src/modules/prisma/prisma.service';
import { TeamsRepository } from '../src/modules/teams/teams.repository';
import { TeamsService } from '../src/modules/teams/teams.service';
import { UsersRepository } from '../src/modules/users/users.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `TMDB-${RUN}-${s}`;

/** The sentinel that rolls a transaction back. */
class Rollback extends Error {}

describeIfDb('team_members — planiści roster (real Postgres)', () => {
  const prismaService = new PrismaService();
  const teamsRepo = new TeamsRepository(prismaService);
  const teams = new TeamsService(teamsRepo);
  const users = new UsersRepository(prismaService);

  const ids = { users: [] as string[], teams: [] as string[] };

  async function user(tag: string, role: 'planista' | 'dyspozytor' = 'planista'): Promise<string> {
    const u = await prisma.user.create({
      data: { login: n(tag), email: `${n(tag)}@example.com`, passwordHash: 'x', role, name: tag },
      select: { id: true },
    });
    ids.users.push(u.id);
    return u.id;
  }

  async function team(tag: string): Promise<string> {
    const t = await prisma.team.create({ data: { name: n(tag) }, select: { id: true } });
    ids.teams.push(t.id);
    return t.id;
  }

  /** userIds of the planiści roster of `teamId`, as another connection sees it. */
  async function roster(teamId: string): Promise<string[]> {
    const rows = await prisma.teamMember.findMany({
      where: { teamId, kind: 'planista' },
      select: { userId: true },
    });
    return rows.map((r) => r.userId).sort();
  }

  const sorted = (...xs: string[]): string[] => [...xs].sort();

  afterAll(async () => {
    await prisma.teamMember.deleteMany({
      where: { OR: [{ teamId: { in: ids.teams } }, { userId: { in: ids.users } }] },
    });
    await prisma.team.deleteMany({ where: { id: { in: ids.teams } } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('syncPlanners replaces the roster and MOVES a planista out of his other team', async () => {
    const [a, b] = [await team('sync-a'), await team('sync-b')];
    const [p1, p2, p3] = [await user('sync-p1'), await user('sync-p2'), await user('sync-p3')];

    await teamsRepo.syncPlanners(a, [p1, p2]);
    expect(await roster(a)).toEqual(sorted(p1, p2));

    const result = await teamsRepo.syncPlanners(b, [p2, p3]);
    expect(result).toEqual({ removed: [], added: [p2, p3], movedFrom: [p2] });
    expect(await roster(b)).toEqual(sorted(p2, p3));
    expect(await roster(a)).toEqual([p1]);

    await teamsRepo.syncPlanners(a, []);
    expect(await roster(a)).toEqual([]);
    expect(await roster(b)).toEqual(sorted(p2, p3));
  });

  it('TeamsService.update on the ambient path: the move commits as a whole, the DTO carries the roster', async () => {
    const [a, b] = [await team('svc-a'), await team('svc-b')];
    const p1 = await user('svc-p1');
    const d1 = await user('svc-d1', 'dyspozytor');
    // T3 — the dispatcher roster is `team_members` (kind=dyspozytor).
    await prisma.teamMember.create({ data: { teamId: b, userId: d1, kind: 'dyspozytor' } });
    await teamsRepo.syncPlanners(a, [p1]);

    const out = await prismaService.inTransaction(() => teams.update(b, { plannerIds: [p1] }));

    expect(out.planners.map((m) => m.id)).toEqual([p1]);
    expect(out.dispatchers.map((m) => m.id)).toEqual([d1]);
    expect(await roster(b)).toEqual([p1]);
    expect(await roster(a)).toEqual([]);
  });

  it('a deactivated member is kept while an active one joins (only joiners are validated)', async () => {
    const a = await team('keep-a');
    const [jan, anna] = [await user('keep-jan'), await user('keep-anna')];
    const [dJan, dAnna] = [await user('keep-djan', 'dyspozytor'), await user('keep-danna', 'dyspozytor')];
    await teamsRepo.syncPlanners(a, [jan]);
    await prisma.teamMember.create({ data: { teamId: a, userId: dJan, kind: 'dyspozytor' } });
    await prisma.user.updateMany({ where: { id: { in: [jan, dJan] } }, data: { active: false } });

    const out = await prismaService.inTransaction(() =>
      teams.update(a, { plannerIds: [jan, anna], dispatcherIds: [dJan, dAnna] }),
    );

    expect(out.planners.map((m) => [m.id, m.active]).sort()).toEqual(
      [
        [jan, false],
        [anna, true],
      ].sort(),
    );
    expect(out.dispatchers.map((m) => [m.id, m.active]).sort()).toEqual(
      [
        [dJan, false],
        [dAnna, true],
      ].sort(),
    );
  });

  it('a rollback undoes the move entirely — the old row is back, the new one gone', async () => {
    const [a, b] = [await team('rb-a'), await team('rb-b')];
    const p1 = await user('rb-p1');
    await teamsRepo.syncPlanners(a, [p1]);

    await expect(
      prismaService.inTransaction(async () => {
        await teams.update(b, { plannerIds: [p1] });
        // Invisible to other connections until the commit.
        expect(await roster(a)).toEqual([p1]);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(await roster(a)).toEqual([p1]);
    expect(await roster(b)).toEqual([]);
  });

  it('the partial unique answers a second planista row with P2002 ["userId"], the pair with ["teamId","userId"]', async () => {
    const [a, b] = [await team('uq-a'), await team('uq-b')];
    const p1 = await user('uq-p1');
    await prisma.teamMember.create({ data: { teamId: a, userId: p1, kind: 'planista' } });

    await expect(
      prismaService.client.teamMember.create({ data: { teamId: b, userId: p1, kind: 'planista' } }),
    ).rejects.toMatchObject({ code: 'P2002', meta: { target: ['userId'] } });
    await expect(
      prismaService.client.teamMember.create({ data: { teamId: a, userId: p1, kind: 'planista' } }),
    ).rejects.toMatchObject({ code: 'P2002', meta: { target: ['teamId', 'userId'] } });
  });

  it('a concurrent move losing on the partial unique is a 409, and nothing of it is kept', async () => {
    const [a, b] = [await team('race-a'), await team('race-b')];
    const p1 = await user('race-p1');

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Transaction 1 puts p1 into team A and holds the row uncommitted.
    const first = prismaService.client.$transaction(
      async (tx) => {
        await tx.teamMember.create({ data: { teamId: a, userId: p1, kind: 'planista' } });
        await released;
      },
      { timeout: 15_000 },
    );
    // Wait until transaction 1 has really written its row.
    await waitFor(async () => (await lockedTeamMemberInserts()) > 0);

    // Transaction 2 moves p1 into team B: it cannot see the uncommitted row, so
    // it deletes nothing and its insert waits on the unique index.
    const second = prismaService.inTransaction(() => teams.update(b, { plannerIds: [p1] }));
    await waitFor(async () => (await backendsWaitingOnLocks()) > 0);
    release();

    await first;
    await expect(second).rejects.toBeInstanceOf(ConflictException);
    expect(await roster(a)).toEqual([p1]);
    expect(await roster(b)).toEqual([]);
  });

  it('hard delete: TeamsService answers 409 for a team with planiści; the FK backs it up with P2003', async () => {
    const a = await team('del-a');
    const p1 = await user('del-p1');
    await teamsRepo.syncPlanners(a, [p1]);

    await expect(prismaService.inTransaction(() => teams.hardDelete(a))).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(prismaService.client.team.delete({ where: { id: a } })).rejects.toMatchObject({
      code: 'P2003',
    });

    await teamsRepo.syncPlanners(a, []);
    await prismaService.inTransaction(() => teams.hardDelete(a));
    expect(await prisma.team.findUnique({ where: { id: a } })).toBeNull();
  });

  it('UsersRepository: the role-change flag deletes the row; deactivation and soft-delete keep it', async () => {
    const a = await team('usr-a');
    const [leaver, keeper, deleted] = [await user('usr-l'), await user('usr-k'), await user('usr-d')];
    await teamsRepo.syncPlanners(a, [leaver, keeper, deleted]);
    const teamRef = { id: a, name: n('usr-a') };

    expect(await users.findPlannerTeam(leaver)).toEqual(teamRef);
    await users.update(leaver, { role: 'opiekun', dropPlannerTeamMembership: true });
    expect(await users.findPlannerTeam(leaver)).toBeNull();
    expect((await prisma.user.findUnique({ where: { id: leaver } }))?.role).toBe('opiekun');

    await users.updateAndDropPushSubscriptions(keeper, { active: false });
    await users.softDelete(deleted);
    expect(await users.findPlannerTeam(keeper)).toEqual(teamRef);
    expect(await users.findPlannerTeam(deleted)).toEqual(teamRef);

    const dto = await teams.getById(a);
    expect(dto.planners.map((m) => [m.id, m.active]).sort()).toEqual(
      [
        [keeper, false],
        [deleted, false],
      ].sort(),
    );
    const lookup = await teams.plannerTeams([leaver, keeper]);
    expect([...lookup.keys()]).toEqual([keeper]);
  });
});

/** Polls `check` every 50 ms for up to 5 s. */
async function waitFor(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('waitFor: condition not met within 5 s');
}

/** Row-exclusive locks currently held on `team_members` by an open transaction. */
async function lockedTeamMemberInserts(): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM pg_locks l
      JOIN pg_class c ON c.oid = l.relation
     WHERE c.relname = 'team_members' AND l.mode = 'RowExclusiveLock' AND l.granted`;
  return Number(rows[0]?.n ?? 0);
}

/** Backends of this database blocked on a lock right now. */
async function backendsWaitingOnLocks(): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return Number(rows[0]?.n ?? 0);
}
