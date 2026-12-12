import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { AuditContext, type AuditContextStore } from '../../common/audit';
import {
  TeamsRepository,
  type TeamCandidateRow,
  type TeamMemberRow,
  type TeamRow,
} from './teams.repository';
import { TeamsService } from './teams.service';

const NOW = new Date('2026-06-17T10:00:00.000Z');

type TeamFixture = Omit<TeamRow, 'dispatchers' | 'planners'>;

function makeTeam(overrides: Partial<TeamFixture> = {}): TeamFixture {
  return {
    id: 't-1',
    name: '1.1.13',
    active: true,
    vehicleCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

type UserFixture = TeamCandidateRow & {
  login?: string;
  name?: string | null;
  /** T3 — the teams whose DISPATCHER roster he is in (`team_members`, kind=dyspozytor). */
  teams?: string[];
  /** Soft-deleted: `findUsersByIds` does not see him, the rosters still do. */
  deleted?: boolean;
};

/** T2 — a vehicle as the move queries see it. */
interface VehicleFixture {
  id: string;
  plannerId: string;
  dispatchTeamId: string | null;
  /** Soft-deleted — never counted nor moved. */
  deleted?: boolean;
}

/**
 * In-memory TeamsRepository stub. Tracks team rows, dispatcher membership
 * (`team_members` kind=dyspozytor — `UserFixture.teams`, any number of teams,
 * T3) and planista membership (`team_members`, one team per planista) so
 * create / update / sync / move can be asserted on the returned DTO.
 * `findUsersByIds` returns the seeded, non-deleted user fixtures so
 * role/active validation is exercised. T2: `vehicles` back the vehicle-move
 * queries.
 */
function makeRepo(opts: {
  teams?: TeamFixture[];
  users?: UserFixture[];
  /** userId → teamId (`team_members`, kind=planista). */
  plannerTeam?: Record<string, string>;
  membershipRowCount?: number;
  vehicleCount?: number;
  vehicles?: VehicleFixture[];
}) {
  const teams = new Map<string, TeamFixture>();
  for (const t of opts.teams ?? []) teams.set(t.id, t);
  const users = new Map<string, UserFixture>();
  for (const u of opts.users ?? []) users.set(u.id, { ...u });
  const plannerTeam = new Map<string, string>(Object.entries(opts.plannerTeam ?? {}));
  const vehicles = (opts.vehicles ?? []).map((v) => ({ ...v }));
  /** Live vehicles of `plannerIds` outside `teamId` — the repository's WHERE. */
  const outside = (teamId: string | null, plannerIds: readonly string[]): VehicleFixture[] =>
    vehicles.filter(
      (v) =>
        !v.deleted &&
        plannerIds.includes(v.plannerId) &&
        (teamId === null || v.dispatchTeamId !== teamId),
    );

  const member = (u: UserFixture): TeamMemberRow => ({
    id: u.id,
    name: u.name ?? null,
    login: u.login ?? u.id,
    active: u.active && !u.deleted,
  });
  const toRow = (t: TeamFixture): TeamRow => ({
    ...t,
    dispatchers: [...users.values()].filter((u) => u.teams?.includes(t.id)).map(member),
    planners: [...plannerTeam.entries()]
      .filter(([, teamId]) => teamId === t.id)
      .map(([userId]) => member(users.get(userId) ?? { id: userId, role: 'planista', active: true })),
  });

  /** T3 — full replacement of ONE team's dispatcher rows; other teams untouched. */
  const syncDispatchers = jest.fn(async (teamId: string, ids: readonly string[]) => {
    const next = [...new Set(ids)];
    const current = [...users.values()].filter((u) => u.teams?.includes(teamId)).map((u) => u.id);
    const removed = current.filter((id) => !next.includes(id));
    const added = next.filter((id) => !current.includes(id));
    for (const id of removed) {
      const u = users.get(id)!;
      u.teams = (u.teams ?? []).filter((t) => t !== teamId);
    }
    for (const id of added) {
      const u = users.get(id) ?? { id, role: 'dyspozytor', active: true };
      u.teams = [...(u.teams ?? []), teamId];
      users.set(id, u);
    }
    return { removed, added, movedFrom: [] as string[] };
  });
  const syncPlanners = jest.fn(async (teamId: string, ids: readonly string[]) => {
    const next = [...new Set(ids)];
    const current = [...plannerTeam.entries()].filter(([, t]) => t === teamId).map(([u]) => u);
    const removed = current.filter((u) => !next.includes(u));
    const added = next.filter((u) => !current.includes(u));
    const movedFrom = added.filter((u) => plannerTeam.has(u));
    for (const u of removed) plannerTeam.delete(u);
    for (const u of added) plannerTeam.set(u, teamId);
    return { removed, added, movedFrom };
  });

  const repo = {
    findById: jest.fn(async (id: string) => {
      const t = teams.get(id);
      return t ? toRow(t) : null;
    }),
    list: jest.fn(async () => [...teams.values()].map(toRow)),
    create: jest.fn(async (data: { name: string; active?: boolean }) => {
      if ([...teams.values()].some((t) => t.name === data.name)) {
        throw Object.assign(new Error('P2002'), {
          code: 'P2002',
          meta: { target: ['name'] },
        });
      }
      const row = makeTeam({ id: `t-new-${teams.size + 1}`, name: data.name, active: data.active ?? true });
      teams.set(row.id, row);
      return toRow(row);
    }),
    update: jest.fn(async (id: string, data: Partial<TeamFixture>) => {
      const next = { ...teams.get(id)!, ...data };
      teams.set(id, next);
      return toRow(next);
    }),
    hardDelete: jest.fn(async (id: string) => {
      teams.delete(id);
    }),
    findUsersByIds: jest.fn(async (ids: string[]) =>
      ids.map((id) => users.get(id)).filter((u): u is UserFixture => Boolean(u) && !u?.deleted),
    ),
    syncDispatchers,
    syncPlanners,
    findDispatcherTeams: jest.fn(async (ids: readonly string[]) => {
      const out = new Map<string, { id: string; name: string; active: boolean }[]>();
      for (const id of ids) {
        const list = (users.get(id)?.teams ?? [])
          .map((teamId) => teams.get(teamId))
          .filter((t): t is TeamFixture => Boolean(t))
          .map((t) => ({ id: t.id, name: t.name, active: t.active }))
          .sort((a, b) => a.name.localeCompare(b.name));
        if (list.length > 0) out.set(id, list);
      }
      return out;
    }),
    findPlannerTeams: jest.fn(async (ids: readonly string[]) => {
      const out = new Map<string, { id: string; name: string; active: boolean }>();
      for (const id of ids) {
        const teamId = plannerTeam.get(id);
        const t = teamId ? teams.get(teamId) : undefined;
        if (t) out.set(id, { id: t.id, name: t.name, active: t.active });
      }
      return out;
    }),
    countMembershipRows: jest.fn(async () => opts.membershipRowCount ?? 0),
    countVehicles: jest.fn(async () => opts.vehicleCount ?? 0),
    countVehicleMoves: jest.fn(async (teamId: string | null, plannerIds: readonly string[]) => {
      const groups = new Map<string, { plannerId: string; fromTeamId: string | null; vehicleCount: number }>();
      for (const v of outside(teamId, plannerIds)) {
        const key = `${v.plannerId}|${v.dispatchTeamId ?? ''}`;
        const g = groups.get(key) ?? { plannerId: v.plannerId, fromTeamId: v.dispatchTeamId, vehicleCount: 0 };
        g.vehicleCount += 1;
        groups.set(key, g);
      }
      return [...groups.values()];
    }),
    moveVehiclesOfPlanners: jest.fn(async (teamId: string, plannerIds: readonly string[]) => {
      const moving = outside(teamId, plannerIds);
      for (const v of moving) v.dispatchTeamId = teamId;
      return moving.length;
    }),
    findTeamRefs: jest.fn(async (ids: readonly string[]) => {
      const out = new Map<string, { id: string; name: string }>();
      for (const id of ids) {
        const t = teams.get(id);
        if (t) out.set(id, { id: t.id, name: t.name });
      }
      return out;
    }),
    findUserRefs: jest.fn(async (ids: readonly string[]) => {
      const out = new Map<string, { id: string; name: string | null; login: string }>();
      for (const id of ids) {
        const u = users.get(id);
        if (u) out.set(id, { id, name: u.name ?? null, login: u.login ?? id });
      }
      return out;
    }),
  } as unknown as TeamsRepository;

  return { repo, users, plannerTeam, syncDispatchers, syncPlanners, vehicles };
}

const planista = (id: string, over: Partial<UserFixture> = {}): UserFixture => ({
  id,
  role: 'planista',
  active: true,
  login: id,
  ...over,
});
const dyspozytor = (id: string, over: Partial<UserFixture> = {}): UserFixture => ({
  id,
  role: 'dyspozytor',
  active: true,
  login: id,
  ...over,
});

/** Runs `fn` inside an audit store and returns it, so `before` can be read. */
async function audited<T>(fn: () => Promise<T>): Promise<{ result: T; store: AuditContextStore }> {
  const store: AuditContextStore = { actor: 'system', ipAddress: null };
  const result = await AuditContext.run(store, fn);
  return { result, store };
}

const ids = (members: { id: string }[]): string[] => members.map((m) => m.id).sort();

describe('TeamsService.create', () => {
  it('creates a team and attaches valid active dispatchers', async () => {
    const { repo } = makeRepo({ users: [dyspozytor('d-1')] });
    const svc = new TeamsService(repo);
    const out = await svc.create({ name: '2.2.2', dispatcherIds: ['d-1'] });
    expect(out.name).toBe('2.2.2');
    expect(ids(out.dispatchers)).toEqual(['d-1']);
    expect(out.planners).toEqual([]);
  });

  it('translates a duplicate name into 409', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1', name: '1.1.13' })] });
    const svc = new TeamsService(repo);
    await expect(svc.create({ name: '1.1.13' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects a non-dyspozytor dispatcher id with 422 (before any team row)', async () => {
    const { repo } = makeRepo({
      users: [{ id: 'd-x', role: 'opiekun', active: true }],
    });
    const svc = new TeamsService(repo);
    await expect(
      svc.create({ name: '3.3.3', dispatcherIds: ['d-x'] }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('rejects an inactive dispatcher with 422', async () => {
    const { repo } = makeRepo({ users: [dyspozytor('d-1', { active: false })] });
    const svc = new TeamsService(repo);
    await expect(
      svc.create({ name: '3.3.3', dispatcherIds: ['d-1'] }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('a dispatcher already in another team joins and KEEPS that team (T3 — no move, no 422)', async () => {
    const { repo, users } = makeRepo({
      teams: [makeTeam({ id: 't-old', name: '0.0.0' })],
      users: [dyspozytor('d-1', { teams: ['t-old'] })],
    });
    const svc = new TeamsService(repo);
    const out = await svc.create({ name: '4.4.4', dispatcherIds: ['d-1'] });
    expect(ids(out.dispatchers)).toEqual(['d-1']);
    expect(users.get('d-1')?.teams).toEqual(['t-old', out.id]);
    expect(ids((await svc.getById('t-old')).dispatchers)).toEqual(['d-1']);
  });

  it('does not touch the dispatcher rows when dispatcherIds is absent or empty', async () => {
    const { repo, syncDispatchers } = makeRepo({});
    const svc = new TeamsService(repo);
    await svc.create({ name: '4.4.5' });
    await svc.create({ name: '4.4.6', dispatcherIds: [] });
    expect(syncDispatchers).not.toHaveBeenCalled();
  });

  it('creates a team with its planiści roster', async () => {
    const { repo } = makeRepo({ users: [planista('p-1'), planista('p-2')] });
    const svc = new TeamsService(repo);
    const out = await svc.create({ name: '5.5.5', plannerIds: ['p-1', 'p-2', 'p-1'] });
    expect(ids(out.planners)).toEqual(['p-1', 'p-2']);
    expect(out.dispatchers).toEqual([]);
    expect(out.planners[0]).toEqual({ id: 'p-1', name: null, login: 'p-1', active: true });
  });

  it('moves a planista from his current team into the new one', async () => {
    const { repo, plannerTeam } = makeRepo({
      teams: [makeTeam({ id: 't-old', name: '0.0.0' })],
      users: [planista('p-1')],
      plannerTeam: { 'p-1': 't-old' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.create({ name: '6.6.6', plannerIds: ['p-1'] });
    expect(ids(out.planners)).toEqual(['p-1']);
    expect(plannerTeam.get('p-1')).toBe(out.id);
    expect((await svc.getById('t-old')).planners).toEqual([]);
  });

  it.each([
    ['a non-planista', { id: 'x', role: 'dyspozytor', active: true }],
    ['an inactive planista', planista('x', { active: false })],
  ])('rejects %s in plannerIds with 422, before any team row', async (_label, user) => {
    const { repo, syncPlanners } = makeRepo({ users: [user as UserFixture] });
    const svc = new TeamsService(repo);
    await expect(svc.create({ name: '7.7.7', plannerIds: ['x'] })).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(repo.create).not.toHaveBeenCalled();
    expect(syncPlanners).not.toHaveBeenCalled();
  });

  it('rejects an unknown (or soft-deleted) planista id with 422', async () => {
    const { repo } = makeRepo({});
    const svc = new TeamsService(repo);
    await expect(svc.create({ name: '7.7.7', plannerIds: ['ghost'] })).rejects.toThrow(
      /planista \(ghost\) nie istnieje/,
    );
  });

  it('does not touch the planiści membership when plannerIds is absent or empty', async () => {
    const { repo, syncPlanners } = makeRepo({});
    const svc = new TeamsService(repo);
    await svc.create({ name: '8.8.8' });
    await svc.create({ name: '8.8.9', plannerIds: [] });
    expect(syncPlanners).not.toHaveBeenCalled();
  });
});

describe('TeamsService.update — dispatcher roster', () => {
  it('replaces the roster: detaches dropped, attaches added', async () => {
    const { repo, syncDispatchers } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [dyspozytor('d-1', { teams: ['t-1'] }), dyspozytor('d-2')],
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { dispatcherIds: ['d-2'] });
    expect(syncDispatchers).toHaveBeenCalledWith('t-1', ['d-2']);
    expect(ids(out.dispatchers)).toEqual(['d-2']);
  });

  it('[] empties the dispatcher roster', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [dyspozytor('d-1', { teams: ['t-1'] })],
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { dispatcherIds: [] });
    expect(out.dispatchers).toEqual([]);
  });

  it('leaves both rosters untouched when neither key is present', async () => {
    const { repo, syncDispatchers, syncPlanners } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [dyspozytor('d-1', { teams: ['t-1'] }), planista('p-1')],
      plannerTeam: { 'p-1': 't-1' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { name: 'Nowa nazwa' });
    expect(out.name).toBe('Nowa nazwa');
    expect(syncDispatchers).not.toHaveBeenCalled();
    expect(syncPlanners).not.toHaveBeenCalled();
    expect(ids(out.dispatchers)).toEqual(['d-1']);
    expect(ids(out.planners)).toEqual(['p-1']);
  });

  it('updating the dispatchers does not touch the planiści', async () => {
    const { repo, syncPlanners } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [dyspozytor('d-1'), planista('p-1')],
      plannerTeam: { 'p-1': 't-1' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { dispatcherIds: ['d-1'] });
    expect(syncPlanners).not.toHaveBeenCalled();
    expect(ids(out.planners)).toEqual(['p-1']);
  });

  it('translates a duplicate name into 409 on rename', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })] });
    (repo.update as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error('P2002'), {
        code: 'P2002',
        meta: { target: ['name'] },
      }),
    );
    const svc = new TeamsService(repo);
    await expect(svc.update('t-1', { name: '9.9.9' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('404 on a missing team', async () => {
    const { repo } = makeRepo({});
    const svc = new TeamsService(repo);
    await expect(svc.update('nope', { name: 'x' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('TeamsService.update — a dispatcher in several teams (T3, 2026-11-13)', () => {
  const TEAMS = [makeTeam({ id: 't-1', name: '1.2.3' }), makeTeam({ id: 't-2', name: '1.2.5' })];

  it('adding him to a second team does NOT remove him from the first', async () => {
    const { repo, users } = makeRepo({
      teams: TEAMS,
      users: [dyspozytor('d-1', { teams: ['t-1'] })],
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-2', { dispatcherIds: ['d-1'] });
    expect(ids(out.dispatchers)).toEqual(['d-1']);
    expect(ids((await svc.getById('t-1')).dispatchers)).toEqual(['d-1']);
    expect(users.get('d-1')?.teams).toEqual(['t-1', 't-2']);
  });

  it('removing him from one team keeps him in the other', async () => {
    const { repo, users } = makeRepo({
      teams: TEAMS,
      users: [dyspozytor('d-1', { teams: ['t-1', 't-2'] }), dyspozytor('d-2', { teams: ['t-1'] })],
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { dispatcherIds: ['d-2'] });
    expect(ids(out.dispatchers)).toEqual(['d-2']);
    expect(ids((await svc.getById('t-2')).dispatchers)).toEqual(['d-1']);
    expect(users.get('d-1')?.teams).toEqual(['t-2']);
  });

  it('a member of another team is still a JOINER here — validated (inactive → 422)', async () => {
    const { repo, syncDispatchers } = makeRepo({
      teams: TEAMS,
      users: [dyspozytor('d-1', { teams: ['t-1'], active: false })],
    });
    const svc = new TeamsService(repo);
    await expect(svc.update('t-2', { dispatcherIds: ['d-1'] })).rejects.toThrow(/jest nieaktywny/);
    expect(syncDispatchers).not.toHaveBeenCalled();
  });

  it('a SOFT-DELETED dispatcher can be removed from the roster (T1 limitation gone)', async () => {
    const { repo, users } = makeRepo({
      teams: TEAMS,
      users: [
        dyspozytor('d-gone', { teams: ['t-1'], deleted: true }),
        dyspozytor('d-1', { teams: ['t-1'] }),
      ],
    });
    const svc = new TeamsService(repo);
    // Listed with active: false while still a member…
    const before = await svc.getById('t-1');
    expect(before.dispatchers.find((m) => m.id === 'd-gone')?.active).toBe(false);
    // …and gone after a save that leaves him out.
    const out = await svc.update('t-1', { dispatcherIds: ['d-1'] });
    expect(ids(out.dispatchers)).toEqual(['d-1']);
    expect(users.get('d-gone')?.teams).toEqual([]);
  });

  it('a soft-deleted current member re-sent with the roster is kept, not re-validated', async () => {
    const { repo } = makeRepo({
      teams: TEAMS,
      users: [dyspozytor('d-gone', { teams: ['t-1'], deleted: true }), dyspozytor('d-1')],
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { dispatcherIds: ['d-gone', 'd-1'] });
    expect(ids(out.dispatchers)).toEqual(['d-1', 'd-gone']);
    expect(repo.findUsersByIds).toHaveBeenCalledWith(['d-1']);
  });

  it('a P2002 from the dispatcher sync (roster changed under us) is 409', async () => {
    const { repo, syncDispatchers } = makeRepo({ teams: TEAMS, users: [dyspozytor('d-1')] });
    syncDispatchers.mockRejectedValueOnce(
      Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['teamId', 'userId'] } }),
    );
    const svc = new TeamsService(repo);
    await expect(svc.update('t-1', { dispatcherIds: ['d-1'] })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('dispatcherTeams (the /lookups/dyspozytor `teams`) lists every team, by name, inactive too', async () => {
    const { repo } = makeRepo({
      teams: [...TEAMS, makeTeam({ id: 't-0', name: '0.9.9', active: false })],
      users: [dyspozytor('d-1', { teams: ['t-2', 't-0', 't-1'] }), dyspozytor('d-2')],
    });
    const svc = new TeamsService(repo);
    const out = await svc.dispatcherTeams(['d-1', 'd-2']);
    expect(out.get('d-1')).toEqual([
      { id: 't-0', name: '0.9.9', active: false },
      { id: 't-1', name: '1.2.3', active: true },
      { id: 't-2', name: '1.2.5', active: true },
    ]);
    expect(out.has('d-2')).toBe(false);
  });
});

describe('TeamsService.update — planiści roster (2026-11-12)', () => {
  it('replaces the roster: drops the unlisted, adds the new', async () => {
    const { repo, plannerTeam, syncPlanners } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [planista('p-1'), planista('p-2'), planista('p-3')],
      plannerTeam: { 'p-1': 't-1', 'p-2': 't-1' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { plannerIds: ['p-2', 'p-3'] });
    expect(syncPlanners).toHaveBeenCalledWith('t-1', ['p-2', 'p-3']);
    expect(ids(out.planners)).toEqual(['p-2', 'p-3']);
    expect(plannerTeam.has('p-1')).toBe(false);
  });

  it('moves a planista from another team (the other team loses him)', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' }), makeTeam({ id: 't-2', name: '2.2.2' })],
      users: [planista('p-1')],
      plannerTeam: { 'p-1': 't-2' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { plannerIds: ['p-1'] });
    expect(ids(out.planners)).toEqual(['p-1']);
    expect((await svc.getById('t-2')).planners).toEqual([]);
  });

  it('[] empties the roster', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [planista('p-1')],
      plannerTeam: { 'p-1': 't-1' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { plannerIds: [] });
    expect(out.planners).toEqual([]);
  });

  it('updating the planiści does not touch the dispatchers', async () => {
    const { repo, syncDispatchers } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [dyspozytor('d-1', { teams: ['t-1'] }), planista('p-1')],
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { plannerIds: ['p-1'] });
    expect(syncDispatchers).not.toHaveBeenCalled();
    expect(ids(out.dispatchers)).toEqual(['d-1']);
    expect(ids(out.planners)).toEqual(['p-1']);
  });

  it.each([
    ['a dyspozytor', dyspozytor('x')],
    ['an inactive planista', planista('x', { active: false })],
  ])('422 for %s in plannerIds — nothing is written', async (_label, user) => {
    const { repo, syncPlanners } = makeRepo({ teams: [makeTeam({ id: 't-1' })], users: [user] });
    const svc = new TeamsService(repo);
    await expect(
      svc.update('t-1', { name: 'Zmiana', plannerIds: ['x'] }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(repo.update).not.toHaveBeenCalled();
    expect(syncPlanners).not.toHaveBeenCalled();
  });

  it('a planista may be added to an INACTIVE team', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1', active: false })],
      users: [planista('p-1')],
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { plannerIds: ['p-1'] });
    expect(out.active).toBe(false);
    expect(ids(out.planners)).toEqual(['p-1']);
  });

  it('a concurrent move losing on the partial unique (P2002 userId) is 409', async () => {
    const { repo, syncPlanners } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [planista('p-1')],
    });
    syncPlanners.mockRejectedValueOnce(
      Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['userId'] } }),
    );
    const svc = new TeamsService(repo);
    await expect(svc.update('t-1', { plannerIds: ['p-1'] })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('any other error of the sync propagates unchanged', async () => {
    const { repo, syncPlanners } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [planista('p-1')],
    });
    const boom = new Error('db down');
    syncPlanners.mockRejectedValueOnce(boom);
    const svc = new TeamsService(repo);
    await expect(svc.update('t-1', { plannerIds: ['p-1'] })).rejects.toBe(boom);
  });

  it('the audit before → after carries both rosters', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [dyspozytor('d-1', { teams: ['t-1'] }), planista('p-1'), planista('p-2')],
      plannerTeam: { 'p-1': 't-1' },
    });
    const svc = new TeamsService(repo);
    const { result, store } = await audited(() => svc.update('t-1', { plannerIds: ['p-2'] }));
    const before = store.before as { planners: { id: string }[]; dispatchers: { id: string }[] };
    expect(ids(before.planners)).toEqual(['p-1']);
    expect(ids(before.dispatchers)).toEqual(['d-1']);
    expect(ids(result.planners)).toEqual(['p-2']);
    expect(ids(result.dispatchers)).toEqual(['d-1']);
  });
});

describe('TeamsService.update — only JOINING members are validated (docs/14 §7.9.15)', () => {
  it('planiści: an inactive member is kept while an active one is added — 200, both in the roster', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [planista('p-jan', { active: false }), planista('p-anna')],
      plannerTeam: { 'p-jan': 't-1' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { plannerIds: ['p-jan', 'p-anna'] });
    expect(ids(out.planners)).toEqual(['p-anna', 'p-jan']);
    expect(out.planners.find((m) => m.id === 'p-jan')?.active).toBe(false);
    expect(repo.findUsersByIds).toHaveBeenCalledWith(['p-anna']);
  });

  it('dispatchers: an inactive member is kept while an active one is added — 200, both in the roster', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [dyspozytor('d-jan', { teams: ['t-1'], active: false }), dyspozytor('d-anna')],
    });
    const svc = new TeamsService(repo);
    const out = await svc.update('t-1', { dispatcherIds: ['d-jan', 'd-anna'] });
    expect(ids(out.dispatchers)).toEqual(['d-anna', 'd-jan']);
    expect(out.dispatchers.find((m) => m.id === 'd-jan')?.active).toBe(false);
    expect(repo.findUsersByIds).toHaveBeenCalledWith(['d-anna']);
  });

  it('re-sending only current members validates nobody', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [planista('p-jan', { active: false }), dyspozytor('d-jan', { teams: ['t-1'], active: false })],
      plannerTeam: { 'p-jan': 't-1' },
    });
    const svc = new TeamsService(repo);
    await svc.update('t-1', { plannerIds: ['p-jan'], dispatcherIds: ['d-jan'] });
    expect(repo.findUsersByIds).not.toHaveBeenCalled();
  });

  it.each([
    ['planiści', 'plannerIds', planista('x', { active: false })],
    ['dispatchers', 'dispatcherIds', dyspozytor('x', { active: false })],
  ] as const)('%s: a NEW inactive id is still 422 — nothing is written', async (_label, key, joining) => {
    const { repo, syncPlanners, syncDispatchers } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [
        planista('p-jan', { active: false }),
        dyspozytor('d-jan', { teams: ['t-1'], active: false }),
        joining,
      ],
      plannerTeam: { 'p-jan': 't-1' },
    });
    const svc = new TeamsService(repo);
    const current = key === 'plannerIds' ? 'p-jan' : 'd-jan';
    await expect(svc.update('t-1', { [key]: [current, 'x'] })).rejects.toThrow(/jest nieaktywny/);
    expect(repo.update).not.toHaveBeenCalled();
    expect(syncPlanners).not.toHaveBeenCalled();
    expect(syncDispatchers).not.toHaveBeenCalled();
  });

  it.each([
    ['planiści', 'plannerIds', dyspozytor('x')],
    ['dispatchers', 'dispatcherIds', planista('x')],
  ] as const)('%s: a NEW id with another role is 422', async (_label, key, joining) => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })], users: [joining] });
    const svc = new TeamsService(repo);
    await expect(svc.update('t-1', { [key]: ['x'] })).rejects.toThrow(/nie ma roli/);
  });

  it.each(['plannerIds', 'dispatcherIds'] as const)(
    '%s: a NEW id that does not exist is 422',
    async (key) => {
      const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })] });
      const svc = new TeamsService(repo);
      await expect(svc.update('t-1', { [key]: ['ghost'] })).rejects.toThrow(/nie istnieje/);
    },
  );

  it('a member of ANOTHER team counts as joining — validated', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' }), makeTeam({ id: 't-2', name: '2.2.2' })],
      users: [planista('p-x', { active: false })],
      plannerTeam: { 'p-x': 't-2' },
    });
    const svc = new TeamsService(repo);
    await expect(svc.update('t-1', { plannerIds: ['p-x'] })).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('POST still validates every id (all of them are joining)', async () => {
    const { repo } = makeRepo({ users: [planista('p-jan', { active: false })] });
    const svc = new TeamsService(repo);
    await expect(svc.create({ name: '9.9.1', plannerIds: ['p-jan'] })).rejects.toThrow(
      /jest nieaktywny/,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('TeamsService.hardDelete — guarded', () => {
  it('deletes a team with no members and no vehicles', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })] });
    const svc = new TeamsService(repo);
    await expect(svc.hardDelete('t-1')).resolves.toBeUndefined();
    expect(repo.hardDelete).toHaveBeenCalledWith('t-1');
  });

  it('409 when the team still has dispatchers (team_members rows since T3)', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })], membershipRowCount: 2 });
    const svc = new TeamsService(repo);
    await expect(svc.hardDelete('t-1')).rejects.toBeInstanceOf(ConflictException);
    expect(repo.hardDelete).not.toHaveBeenCalled();
  });

  it('the DEPRECATED users.teamId is not consulted — only team_members and vehicles count', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })] });
    const svc = new TeamsService(repo);
    await svc.hardDelete('t-1');
    expect(repo.countMembershipRows).toHaveBeenCalledWith('t-1');
    expect(repo.countVehicles).toHaveBeenCalledWith('t-1');
    expect(repo).not.toHaveProperty('countMembers');
  });

  it('409 when the team still has planiści (team_members rows)', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })], membershipRowCount: 1 });
    const svc = new TeamsService(repo);
    await expect(svc.hardDelete('t-1')).rejects.toBeInstanceOf(ConflictException);
    expect(repo.hardDelete).not.toHaveBeenCalled();
  });

  it('409 when the team still has vehicles', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })], vehicleCount: 3 });
    const svc = new TeamsService(repo);
    await expect(svc.hardDelete('t-1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('a member row slipping in before the delete (P2003) is 409 too', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1' })] });
    (repo.hardDelete as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error('P2003'), { code: 'P2003', meta: { field_name: 'team_members_teamId_fkey' } }),
    );
    const svc = new TeamsService(repo);
    await expect(svc.hardDelete('t-1')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('TeamsService.deactivate / reactivate', () => {
  it('deactivate flips active=false; double-deactivate is 409', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1', active: true })] });
    const svc = new TeamsService(repo);
    const out = await svc.deactivate('t-1');
    expect(out.active).toBe(false);
    await expect(svc.deactivate('t-1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('reactivate flips active=true; double-reactivate is 409', async () => {
    const { repo } = makeRepo({ teams: [makeTeam({ id: 't-1', active: false })] });
    const svc = new TeamsService(repo);
    const out = await svc.reactivate('t-1');
    expect(out.active).toBe(true);
    await expect(svc.reactivate('t-1')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('TeamsService.toDto / lookup', () => {
  it('the admin DTO carries both rosters with the member active flag', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1', vehicleCount: 4 })],
      users: [
        dyspozytor('d-1', { teams: ['t-1'], name: 'D One' }),
        planista('p-1', { active: false, name: 'P One' }),
      ],
      plannerTeam: { 'p-1': 't-1' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.getById('t-1');
    expect(out).toEqual({
      id: 't-1',
      name: '1.1.13',
      active: true,
      dispatchers: [{ id: 'd-1', name: 'D One', login: 'd-1', active: true }],
      planners: [{ id: 'p-1', name: 'P One', login: 'p-1', active: false }],
      vehicleCount: 4,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
  });

  it('lookup returns teams with both rosters incl. the active flag', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' })],
      users: [
        dyspozytor('d-1', { teams: ['t-1'], name: 'D One' }),
        dyspozytor('d-2', { teams: ['t-1'], active: false }),
        planista('p-1', { name: 'P One' }),
      ],
      plannerTeam: { 'p-1': 't-1' },
    });
    const svc = new TeamsService(repo);
    expect(await svc.lookup()).toEqual([
      {
        id: 't-1',
        name: '1.1.13',
        active: true,
        dispatchers: [
          { id: 'd-1', name: 'D One', login: 'd-1', active: true },
          { id: 'd-2', name: null, login: 'd-2', active: false },
        ],
        planners: [{ id: 'p-1', name: 'P One', login: 'p-1', active: true }],
      },
    ]);
  });

  it('plannerTeams maps each planista to his team with its active flag (T2), skipping the teamless', async () => {
    const { repo } = makeRepo({
      teams: [makeTeam({ id: 't-1' }), makeTeam({ id: 't-2', name: '2.2.2', active: false })],
      users: [planista('p-1'), planista('p-2'), planista('p-3')],
      plannerTeam: { 'p-1': 't-1', 'p-3': 't-2' },
    });
    const svc = new TeamsService(repo);
    const out = await svc.plannerTeams(['p-1', 'p-2', 'p-3']);
    expect([...out.entries()]).toEqual([
      ['p-1', { id: 't-1', name: '1.1.13', active: true }],
      ['p-3', { id: 't-2', name: '2.2.2', active: false }],
    ]);
  });
});

// ─── T2 (2026-11-13) — vehicles follow their planista into the team ──

/** `metadata.vehiclesMovedToTeam` of the audit row, or undefined. */
function movedMeta(store: AuditContextStore): unknown {
  return store.metadata?.vehiclesMovedToTeam;
}

/** Team id of each vehicle, by vehicle id. */
function teamsOf(vehicles: VehicleFixture[]): Record<string, string | null> {
  return Object.fromEntries(vehicles.map((v) => [v.id, v.dispatchTeamId]));
}

describe('TeamsService — joining planiści bring their vehicles (T2)', () => {
  const TEAMS = [
    makeTeam({ id: 't-1', name: '1.2.5' }),
    makeTeam({ id: 't-2', name: '1.2.3' }),
    makeTeam({ id: 't-3', name: '1.2.2' }),
    makeTeam({ id: 't-dead', name: '9.9.9', active: false }),
  ];

  it('update: a planista joining moves his live vehicles from every other team (and none) into it', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-anna', { name: 'Anna Nowak' })],
      vehicles: [
        { id: 'v-1', plannerId: 'p-anna', dispatchTeamId: 't-2' },
        { id: 'v-2', plannerId: 'p-anna', dispatchTeamId: 't-2' },
        { id: 'v-3', plannerId: 'p-anna', dispatchTeamId: null },
        { id: 'v-4', plannerId: 'p-anna', dispatchTeamId: 't-1' },
        { id: 'v-del', plannerId: 'p-anna', dispatchTeamId: 't-2', deleted: true },
        { id: 'v-other', plannerId: 'p-other', dispatchTeamId: 't-2' },
      ],
    });
    const svc = new TeamsService(repo);
    const { store } = await audited(() => svc.update('t-1', { plannerIds: ['p-anna'] }));

    expect(teamsOf(vehicles)).toEqual({
      'v-1': 't-1',
      'v-2': 't-1',
      'v-3': 't-1',
      'v-4': 't-1',
      'v-del': 't-2', // soft-deleted — untouched
      'v-other': 't-2', // another planista's — untouched
    });
    expect(movedMeta(store)).toEqual({
      total: 3,
      groups: [
        { plannerId: 'p-anna', fromTeam: { id: 't-2', name: '1.2.3' }, vehicleCount: 2 },
        { plannerId: 'p-anna', fromTeam: null, vehicleCount: 1 },
      ],
    });
  });

  it('update: a planista moved in from another team brings his vehicles from it', async () => {
    const { repo, vehicles, plannerTeam } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      plannerTeam: { 'p-1': 't-2' },
      vehicles: [{ id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' }],
    });
    const svc = new TeamsService(repo);
    await svc.update('t-1', { plannerIds: ['p-1'] });
    expect(plannerTeam.get('p-1')).toBe('t-1');
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-1' });
  });

  it('update: a planista removed (no new team) keeps his vehicles in the last team', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      plannerTeam: { 'p-1': 't-1' },
      vehicles: [{ id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-1' }],
    });
    const svc = new TeamsService(repo);
    const { store } = await audited(() => svc.update('t-1', { plannerIds: [] }));
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-1' });
    expect(repo.moveVehiclesOfPlanners).not.toHaveBeenCalled();
    expect(movedMeta(store)).toBeUndefined();
  });

  it('update: a planista already in the team does not re-pull vehicles parked elsewhere', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1'), planista('p-2')],
      plannerTeam: { 'p-1': 't-1' },
      vehicles: [
        { id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' },
        { id: 'v-2', plannerId: 'p-2', dispatchTeamId: 't-3' },
      ],
    });
    const svc = new TeamsService(repo);
    await svc.update('t-1', { plannerIds: ['p-1', 'p-2'] });
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-2', 'v-2': 't-1' });
  });

  it('update: joining an INACTIVE team moves nothing', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      vehicles: [{ id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' }],
    });
    const svc = new TeamsService(repo);
    await svc.update('t-dead', { plannerIds: ['p-1'] });
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-2' });
    expect(repo.countVehicleMoves).not.toHaveBeenCalled();
  });

  it('update: joiners + active=false in the same PATCH move nothing', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      vehicles: [{ id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' }],
    });
    const svc = new TeamsService(repo);
    await svc.update('t-1', { active: false, plannerIds: ['p-1'] });
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-2' });
  });

  it('update: PATCH active=true of an inactive team pulls the vehicles of ALL its planiści', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1'), planista('p-2')],
      plannerTeam: { 'p-1': 't-dead', 'p-2': 't-dead' },
      vehicles: [
        { id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' },
        { id: 'v-2', plannerId: 'p-2', dispatchTeamId: 't-dead' },
      ],
    });
    const svc = new TeamsService(repo);
    await svc.update('t-dead', { active: true });
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-dead', 'v-2': 't-dead' });
  });

  it('nothing to move (vehicles already there) → no write, no metadata', async () => {
    const { repo } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      vehicles: [{ id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-1' }],
    });
    const svc = new TeamsService(repo);
    const { store } = await audited(() => svc.update('t-1', { plannerIds: ['p-1'] }));
    expect(repo.moveVehiclesOfPlanners).not.toHaveBeenCalled();
    expect(movedMeta(store)).toBeUndefined();
  });

  it('create: the initial planiści bring their vehicles into the new team', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      plannerTeam: { 'p-1': 't-2' },
      vehicles: [{ id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' }],
    });
    const svc = new TeamsService(repo);
    const { result, store } = await audited(() => svc.create({ name: 'Nowy', plannerIds: ['p-1'] }));
    expect(teamsOf(vehicles)).toEqual({ 'v-1': result.id });
    expect(movedMeta(store)).toMatchObject({ total: 1 });
  });

  it('create: an inactive new team moves nothing', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      vehicles: [{ id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' }],
    });
    const svc = new TeamsService(repo);
    await svc.create({ name: 'Nowy', active: false, plannerIds: ['p-1'] });
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-2' });
  });

  it('reactivate: its planiści have a team again → their vehicles move in; audited the same way', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      plannerTeam: { 'p-1': 't-dead' },
      vehicles: [
        { id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' },
        { id: 'v-2', plannerId: 'p-1', dispatchTeamId: 't-dead' },
      ],
    });
    const svc = new TeamsService(repo);
    const { result, store } = await audited(() => svc.reactivate('t-dead'));
    expect(result.active).toBe(true);
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-dead', 'v-2': 't-dead' });
    expect(movedMeta(store)).toEqual({
      total: 1,
      groups: [{ plannerId: 'p-1', fromTeam: { id: 't-2', name: '1.2.3' }, vehicleCount: 1 }],
    });
  });

  it('deactivate moves nothing', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: [planista('p-1')],
      plannerTeam: { 'p-1': 't-1' },
      vehicles: [{ id: 'v-1', plannerId: 'p-1', dispatchTeamId: 't-2' }],
    });
    const svc = new TeamsService(repo);
    await svc.deactivate('t-1');
    expect(teamsOf(vehicles)).toEqual({ 'v-1': 't-2' });
    expect(repo.moveVehiclesOfPlanners).not.toHaveBeenCalled();
  });
});

describe('TeamsService.plannerImpact — the read-only preview (T2)', () => {
  const TEAMS = [
    makeTeam({ id: 't-1', name: '1.2.5' }),
    makeTeam({ id: 't-2', name: '1.2.3' }),
    makeTeam({ id: 't-dead', name: '9.9.9', active: false }),
  ];
  const USERS = [
    planista('p-anna', { name: 'Anna Nowak', login: 'anowak' }),
    planista('p-piotr', { name: 'Piotr Wiśniewski', login: 'pwisniewski' }),
    planista('p-ewa', { name: 'Ewa Zając', login: 'ezajac' }),
  ];
  const VEHICLES: VehicleFixture[] = [
    { id: 'v-1', plannerId: 'p-anna', dispatchTeamId: 't-2' },
    { id: 'v-2', plannerId: 'p-anna', dispatchTeamId: 't-2' },
    { id: 'v-3', plannerId: 'p-anna', dispatchTeamId: null },
    { id: 'v-4', plannerId: 'p-piotr', dispatchTeamId: null },
    { id: 'v-5', plannerId: 'p-ewa', dispatchTeamId: 't-1' },
  ];

  it('existing team: one row per joining planista × source team, sorted; members and vehicles in it skipped', async () => {
    const { repo, vehicles } = makeRepo({
      teams: TEAMS,
      users: USERS,
      plannerTeam: { 'p-ewa': 't-1' },
      vehicles: VEHICLES,
    });
    const svc = new TeamsService(repo);
    const out = await svc.plannerImpact({ teamId: 't-1', plannerIds: ['p-piotr', 'p-ewa', 'p-anna'] });
    expect(out).toEqual([
      { planner: { id: 'p-anna', name: 'Anna Nowak', login: 'anowak' }, fromTeam: { id: 't-2', name: '1.2.3' }, vehicleCount: 2 },
      { planner: { id: 'p-anna', name: 'Anna Nowak', login: 'anowak' }, fromTeam: null, vehicleCount: 1 },
      { planner: { id: 'p-piotr', name: 'Piotr Wiśniewski', login: 'pwisniewski' }, fromTeam: null, vehicleCount: 1 },
    ]);
    // Read-only.
    expect(repo.moveVehiclesOfPlanners).not.toHaveBeenCalled();
    expect(teamsOf(vehicles)['v-1']).toBe('t-2');
  });

  it('a new team (no teamId): every listed planista, every vehicle', async () => {
    const { repo } = makeRepo({ teams: TEAMS, users: USERS, vehicles: VEHICLES });
    const svc = new TeamsService(repo);
    const out = await svc.plannerImpact({ plannerIds: ['p-ewa'] });
    expect(out).toEqual([
      { planner: { id: 'p-ewa', name: 'Ewa Zając', login: 'ezajac' }, fromTeam: { id: 't-1', name: '1.2.5' }, vehicleCount: 1 },
    ]);
    expect(await svc.plannerImpact({})).toEqual([]);
  });

  it('a target that ends up inactive previews nothing', async () => {
    const { repo } = makeRepo({ teams: TEAMS, users: USERS, vehicles: VEHICLES });
    const svc = new TeamsService(repo);
    expect(await svc.plannerImpact({ teamId: 't-dead', plannerIds: ['p-anna'] })).toEqual([]);
    expect(await svc.plannerImpact({ teamId: 't-1', plannerIds: ['p-anna'], active: false })).toEqual([]);
    expect(await svc.plannerImpact({ plannerIds: ['p-anna'], active: false })).toEqual([]);
  });

  it('reactivation preview { teamId, active: true }: the current planiści of the team', async () => {
    const { repo } = makeRepo({
      teams: TEAMS,
      users: USERS,
      plannerTeam: { 'p-piotr': 't-dead' },
      vehicles: VEHICLES,
    });
    const svc = new TeamsService(repo);
    expect(await svc.plannerImpact({ teamId: 't-dead', active: true })).toEqual([
      { planner: { id: 'p-piotr', name: 'Piotr Wiśniewski', login: 'pwisniewski' }, fromTeam: null, vehicleCount: 1 },
    ]);
  });

  it('absent plannerIds on an active team = roster untouched → nothing joins', async () => {
    const { repo } = makeRepo({
      teams: TEAMS,
      users: USERS,
      plannerTeam: { 'p-anna': 't-1' },
      vehicles: VEHICLES,
    });
    const svc = new TeamsService(repo);
    expect(await svc.plannerImpact({ teamId: 't-1' })).toEqual([]);
  });

  it('an unknown team is 404', async () => {
    const { repo } = makeRepo({ teams: TEAMS });
    const svc = new TeamsService(repo);
    await expect(svc.plannerImpact({ teamId: 'nope', plannerIds: [] })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('matches what the save then moves', async () => {
    const { repo, vehicles } = makeRepo({ teams: TEAMS, users: USERS, vehicles: VEHICLES });
    const svc = new TeamsService(repo);
    const preview = await svc.plannerImpact({ teamId: 't-1', plannerIds: ['p-anna', 'p-piotr'] });
    const { store } = await audited(() => svc.update('t-1', { plannerIds: ['p-anna', 'p-piotr'] }));
    const total = preview.reduce((n, r) => n + r.vehicleCount, 0);
    expect(movedMeta(store)).toMatchObject({ total });
    expect(vehicles.filter((v) => v.dispatchTeamId === 't-1').map((v) => v.id).sort()).toEqual(
      ['v-1', 'v-2', 'v-3', 'v-4', 'v-5'],
    );
  });
});
