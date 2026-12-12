/**
 * DB-backed proof of stage T3 «Teams — dyspozytor в нескольких командах»
 * (2026-11-13): the dispatcher roster is `team_members` (kind=dyspozytor), a
 * dispatcher may sit in several teams and sees the vehicles of ALL of them.
 *
 * Covers, through the real extended client (`PrismaService`) and the real
 * repositories / `TeamsService`:
 *   - `UsersRepository.findDispatcherTeams` (what `JwtAccessStrategy` turns into
 *     `AuthUser.teamIds`): every team of the dispatcher, by name, inactive
 *     included; `[]` for a dispatcher in none and for a planista;
 *   - the scope queries with a LIST of teams — `VehiclesRepository.list` /
 *     `listActiveForBoard`, `GpsRepository.findManyForGps`,
 *     `DelegationsRepository.list` — see both teams, never the third one, and
 *     `[]` stays "nothing";
 *   - the vehicle row: dispatchers from `team_members`, `planner.team` = the
 *     planista's raw team (inactive too);
 *   - `TeamsService`: adding a dispatcher to a team keeps his other team,
 *     removing him from one keeps the other, a SOFT-DELETED dispatcher can be
 *     removed, and a team whose only members are dispatchers cannot be
 *     hard-deleted (409, FK RESTRICT behind it);
 *   - `UsersRepository.update(..., { dropDispatcherTeamMemberships })` deletes
 *     every dispatcher row of the user and leaves other users' rows alone.
 *
 * Creates its own rows (unique prefix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database migrated to the
 * worktree's schema (needs `team_members`; does NOT need the T3 backfill — the
 * rows are created here).
 */

import { ConflictException } from '@nestjs/common';

import { prisma } from '@magguarantee/database';

import { DelegationsRepository } from '../src/modules/delegations/delegations.repository';
import { GpsRepository } from '../src/modules/integrations/gps/gps.repository';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { TeamsRepository } from '../src/modules/teams/teams.repository';
import { TeamsService } from '../src/modules/teams/teams.service';
import { UsersRepository } from '../src/modules/users/users.repository';
import { VehiclesRepository } from '../src/modules/vehicles/vehicles.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `T3DB-${RUN}-${s}`;

describeIfDb('dispatcher in several teams — real Postgres (T3)', () => {
  const prismaService = new PrismaService();
  const users = new UsersRepository(prismaService);
  const vehicles = new VehiclesRepository(prismaService);
  const gps = new GpsRepository(prismaService);
  const delegations = new DelegationsRepository(prismaService);
  const teamsRepo = new TeamsRepository(prismaService);
  const teams = new TeamsService(teamsRepo);

  const ids = {
    users: [] as string[],
    teams: [] as string[],
    vehicles: [] as string[],
    carrier: '',
  };
  const t = { a: '', b: '', c: '', dead: '' };
  const v = { a: '', b: '', c: '', none: '' };
  let d1 = '';
  let d2 = '';
  let p1 = '';

  async function user(tag: string, role: 'planista' | 'dyspozytor' | 'opiekun' | 'przewoznik'): Promise<string> {
    const u = await prisma.user.create({
      data: { login: n(tag), email: `${n(tag)}@example.com`, passwordHash: 'x', role, name: tag },
      select: { id: true },
    });
    ids.users.push(u.id);
    return u.id;
  }

  async function team(tag: string, active = true): Promise<string> {
    const row = await prisma.team.create({ data: { name: n(tag), active }, select: { id: true } });
    ids.teams.push(row.id);
    return row.id;
  }

  async function vehicle(tag: string, dispatchTeamId: string | null, plannerId: string | null = null): Promise<string> {
    const row = await prisma.vehicle.create({
      data: {
        carrierId: ids.carrier,
        plateNumber: n(tag),
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        dispatchTeamId,
        plannerId,
      },
      select: { id: true },
    });
    ids.vehicles.push(row.id);
    return row.id;
  }

  const member = (teamId: string, userId: string, kind: 'planista' | 'dyspozytor' = 'dyspozytor') =>
    prisma.teamMember.create({ data: { teamId, userId, kind } });

  const sorted = (...xs: string[]): string[] => [...xs].sort();
  /** The ids of `rows` that belong to this spec. */
  const mine = (rows: readonly { id: string }[]): string[] =>
    rows.map((r) => r.id).filter((id) => ids.vehicles.includes(id)).sort();

  beforeAll(async () => {
    const op = await user('op', 'opiekun');
    const cu = await user('car', 'przewoznik');
    const carrier = await prisma.carrier.create({
      data: {
        userId: cu,
        opiekunId: op,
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

    t.a = await team('a');
    t.b = await team('b');
    t.c = await team('c');
    t.dead = await team('dead', false);

    d1 = await user('d1', 'dyspozytor');
    d2 = await user('d2', 'dyspozytor');
    p1 = await user('p1', 'planista');
    await member(t.a, d1);
    await member(t.b, d1);
    await member(t.c, d2);
    await member(t.dead, p1, 'planista');

    v.a = await vehicle('va', t.a, p1);
    v.b = await vehicle('vb', t.b);
    v.c = await vehicle('vc', t.c);
    v.none = await vehicle('vnone', null);
  });

  afterAll(async () => {
    await prisma.teamMember.deleteMany({
      where: { OR: [{ teamId: { in: ids.teams } }, { userId: { in: ids.users } }] },
    });
    await prisma.vehicle.deleteMany({ where: { id: { in: ids.vehicles } } });
    if (ids.carrier) await prisma.carrier.deleteMany({ where: { id: ids.carrier } });
    await prisma.team.deleteMany({ where: { id: { in: ids.teams } } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('findDispatcherTeams: both teams of d1 by name; [] for a dispatcher-less user', async () => {
    expect(await users.findDispatcherTeams(d1)).toEqual([
      { id: t.a, name: n('a') },
      { id: t.b, name: n('b') },
    ]);
    // A planista's own row is not a dispatcher team.
    expect(await users.findDispatcherTeams(p1)).toEqual([]);
  });

  it('vehicles list / km board: the vehicles of BOTH teams, never the third; [] → nothing', async () => {
    const scope = [t.a, t.b];
    expect(mine(await vehicles.list({ dispatchTeamIds: scope, limit: 500 }))).toEqual(sorted(v.a, v.b));
    expect(
      mine(await vehicles.listActiveForBoard({ dispatchTeamIds: scope, carrierId: ids.carrier })),
    ).toEqual(sorted(v.a, v.b));
    expect(await vehicles.list({ dispatchTeamIds: [], carrierId: ids.carrier, limit: 500 })).toEqual([]);
  });

  it('GPS map and delegations: the IN filter is valid SQL and scoped the same way', async () => {
    const onMap = await gps.findManyForGps({ kind: 'dyspozytor', teamIds: [t.a, t.b] });
    expect(mine(onMap)).toEqual(sorted(v.a, v.b));
    expect(await gps.findManyForGps({ kind: 'dyspozytor', teamIds: [] })).toEqual([]);
    // No outings on these vehicles — the point is the relation IN filter runs.
    await expect(
      delegations.list({ dispatchTeamIds: [t.a, t.b], carrierId: ids.carrier, limit: 50 }),
    ).resolves.toEqual([]);
  });

  it('vehicle row: dispatchers from team_members; planner.team = his raw (inactive) team', async () => {
    const row = await vehicles.findById(v.a);
    expect(row?.dispatchTeam?.dispatchers.map((d) => d.id)).toEqual([d1]);
    expect(row?.planner).toMatchObject({ id: p1, team: { id: t.dead, name: n('dead'), active: false } });
    expect((await vehicles.findById(v.b))?.planner).toBeNull();
  });

  it('TeamsService: joining a third team keeps the others; leaving one keeps the rest', async () => {
    await prismaService.inTransaction(() => teams.update(t.c, { dispatcherIds: [d2, d1] }));
    expect((await users.findDispatcherTeams(d1)).map((x) => x.id)).toEqual([t.a, t.b, t.c]);

    const out = await prismaService.inTransaction(() => teams.update(t.a, { dispatcherIds: [] }));
    expect(out.dispatchers).toEqual([]);
    expect((await users.findDispatcherTeams(d1)).map((x) => x.id)).toEqual([t.b, t.c]);
    // d2 was never touched by the t.a save.
    expect((await users.findDispatcherTeams(d2)).map((x) => x.id)).toEqual([t.c]);
  });

  it('TeamsService: a soft-deleted dispatcher is listed inactive and CAN be removed', async () => {
    const gone = await user('gone', 'dyspozytor');
    await member(t.b, gone);
    await users.softDelete(gone);

    const before = await teams.getById(t.b);
    expect(before.dispatchers.find((m) => m.id === gone)?.active).toBe(false);

    const keep = before.dispatchers.map((m) => m.id).filter((id) => id !== gone);
    const out = await prismaService.inTransaction(() => teams.update(t.b, { dispatcherIds: keep }));
    expect(out.dispatchers.map((m) => m.id)).not.toContain(gone);
    expect(await prisma.teamMember.count({ where: { userId: gone } })).toBe(0);
  });

  it('hard delete: a team whose only members are dispatchers is 409; the FK backs it up', async () => {
    const solo = await team('solo');
    await member(solo, d2);
    await expect(prismaService.inTransaction(() => teams.hardDelete(solo))).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(prismaService.client.team.delete({ where: { id: solo } })).rejects.toMatchObject({
      code: 'P2003',
    });
    await prisma.teamMember.deleteMany({ where: { teamId: solo } });
  });

  it('a role change with dropDispatcherTeamMemberships deletes all of HIS dispatcher rows only', async () => {
    const leaver = await user('leaver', 'dyspozytor');
    await member(t.b, leaver);
    await member(t.c, leaver);

    await users.update(leaver, { role: 'opiekun', dropDispatcherTeamMemberships: true });

    expect(await users.findDispatcherTeams(leaver)).toEqual([]);
    expect((await prisma.user.findUnique({ where: { id: leaver } }))?.role).toBe('opiekun');
    // Another dispatcher of the same teams keeps his rows.
    expect((await users.findDispatcherTeams(d1)).map((x) => x.id)).toEqual([t.b, t.c]);
  });
});
