import { ForbiddenException } from '@nestjs/common';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import {
  CarriersRepository,
  type CarrierLookupFilters,
  type CarrierLookupRow,
} from '../carriers/carriers.repository';
import { TeamsService } from '../teams/teams.service';
import { UsersRepository, type UserRow } from '../users/users.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import { LookupsService } from './lookups.service';
import { makeAuthUser, withoutPermission } from '../../common/testing/make-auth-user';

type TeamRefActive = { id: string; name: string; active: boolean };

/**
 * TeamsService stub — `lookup()`, `plannerTeams()` (the planista's team on
 * `/lookups/planisci`, 2026-11-12) and `dispatcherTeams()` (the dispatcher's
 * teams on `/lookups/dyspozytor`, T3) are what LookupsService uses.
 */
function makeTeamsService(
  teams: Awaited<ReturnType<TeamsService['lookup']>> = [],
  plannerTeams: Record<string, TeamRefActive> = {},
  dispatcherTeams: Record<string, TeamRefActive[]> = {},
): TeamsService {
  return {
    lookup: jest.fn(async () => teams),
    plannerTeams: jest.fn(async (ids: readonly string[]) => {
      const out = new Map<string, TeamRefActive>();
      for (const id of ids) {
        const team = plannerTeams[id];
        if (team) out.set(id, team);
      }
      return out;
    }),
    dispatcherTeams: jest.fn(async (ids: readonly string[]) => {
      const out = new Map<string, TeamRefActive[]>();
      for (const id of ids) {
        const list = dispatcherTeams[id];
        if (list) out.set(id, list);
      }
      return out;
    }),
  } as unknown as TeamsService;
}

const NOW = new Date('2026-05-01T10:00:00.000Z');

function makeUser(overrides: Partial<UserRow> = {}): UserRow {
  return {
    id: 'u-1',
    login: 'user',
    email: 'u@example.com',
    passwordHash: 'hash',
    role: 'opiekun',
    name: 'Name',
    active: true,
    liderId: null,
    mustChangePassword: false,
    passwordChangedAt: null,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    // SSO defaults — a hand-created, locally managed account (docs/24).
    authProvider: 'local',
    managedBy: 'local',
    googleSub: null,
    magspaceEmployeeId: null,
    directorySyncedAt: null,
    roleOverride: null,
    // docs/25 B6 — no per-user overrides.
    extraPermissions: [],
    deniedPermissions: [],
    lider: false,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

/** A picker row plus the carrier's opiekun — the fake repo scopes by it. */
type FakeLookupCarrier = CarrierLookupRow & { opiekunId: string };

function makeCarrier(overrides: Partial<FakeLookupCarrier> = {}): FakeLookupCarrier {
  return {
    id: 'c-1',
    login: 'pwz1',
    name: 'Pwz One',
    company: null,
    nip: '0000000000',
    pendingFields: [],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    opiekunId: 'op-1',
    ...overrides,
  };
}

function makeUsersRepo(
  byRole: Record<UserRow['role'], UserRow[]>,
): UsersRepository {
  return {
    listByRole: jest.fn(async (role: UserRow['role']) => byRole[role] ?? []),
  } as unknown as UsersRepository;
}

function makeEmptyUsersRepo(): UsersRepository {
  return makeUsersRepo({
    admin: [],
    pracownik: [],
    opiekun: [],
    planista: [],
    dyspozytor: [],
    przewoznik: [],
    eksport: [],
    weryfikator: [],
  });
}

/**
 * `listForLookup` fake: scopes by `opiekunId`, matches `q` like the repository
 * (case-insensitive substring of login / name / company / NIP), returns the
 * rows UNCAPPED and in insertion order — ordering and the cap are the
 * service's job.
 */
function makeCarriersRepo(
  rows: FakeLookupCarrier[] = [],
  capturedFilters?: { value?: CarrierLookupFilters },
): CarriersRepository {
  return {
    listForLookup: jest.fn(async (filters: CarrierLookupFilters): Promise<CarrierLookupRow[]> => {
      if (capturedFilters) capturedFilters.value = filters;
      let out = [...rows];
      if (filters.opiekunId) {
        out = out.filter((r) => r.opiekunId === filters.opiekunId);
      }
      if (filters.q) {
        const q = filters.q.toLowerCase();
        out = out.filter((r) =>
          [r.login, r.name, r.company, r.nip].some((t) => (t ?? '').toLowerCase().includes(q)),
        );
      }
      return out.map((r) => ({
        id: r.id,
        login: r.login,
        name: r.name,
        company: r.company,
        nip: r.nip,
        pendingFields: r.pendingFields,
        pendingFleet: r.pendingFleet,
      }));
    }),
  } as unknown as CarriersRepository;
}

function makeAuth(role: AuthUser['role'], sub = 'u-actor'): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: 'actor',
    email: 'actor@example.com',
    name: 'Actor',
    mustChangePassword: false,
  });
}

describe('LookupsService — people pickers', () => {
  it('returns dyspozytor users with id/login/name and their teams (T3) — one batched read', async () => {
    const users = [
      makeUser({ id: 'u-d-1', role: 'dyspozytor', login: 'd1', name: 'D1' }),
      makeUser({ id: 'u-d-2', role: 'dyspozytor', login: 'd2', name: 'D2' }),
    ];
    const both = [
      { id: 't-1', name: '1.2.3', active: true },
      { id: 't-2', name: '1.2.5', active: false },
    ];
    const teams = makeTeamsService([], {}, { 'u-d-1': both });
    const svc = new LookupsService(
      makeUsersRepo({
        dyspozytor: users,
        admin: [],
        pracownik: [],
        opiekun: [],
        planista: [],
        przewoznik: [],
        eksport: [],
        weryfikator: [],
      }),
      makeCarriersRepo(),
      teams,
    );
    const out = await svc.dyspozytor();
    expect(out).toEqual([
      { id: 'u-d-1', login: 'd1', name: 'D1', lider: false, teams: both },
      { id: 'u-d-2', login: 'd2', name: 'D2', lider: false, teams: [] },
    ]);
    expect(teams.dispatcherTeams).toHaveBeenCalledTimes(1);
    expect(teams.dispatcherTeams).toHaveBeenCalledWith(['u-d-1', 'u-d-2']);
  });

  it('returns planisci by role=planista', async () => {
    const u = makeUser({ id: 'u-p-1', role: 'planista', login: 'p1' });
    const svc = new LookupsService(
      makeUsersRepo({
        planista: [u],
        admin: [],
        pracownik: [],
        opiekun: [],
        dyspozytor: [],
        przewoznik: [],
        eksport: [],
        weryfikator: [],
      }),
      makeCarriersRepo(),
      makeTeamsService(),
    );
    const out = await svc.planisci();
    expect(out).toEqual([{ id: 'u-p-1', login: 'p1', name: 'Name', lider: false, team: null }]);
  });

  it('carries each planista’s team with its active flag (T2), null when he is in none — one batched read', async () => {
    const inTeam = makeUser({ id: 'u-p-1', role: 'planista', login: 'p1', name: 'P1' });
    const teamless = makeUser({ id: 'u-p-2', role: 'planista', login: 'p2', name: 'P2' });
    const inDeadTeam = makeUser({ id: 'u-p-3', role: 'planista', login: 'p3', name: 'P3' });
    const teams = makeTeamsService([], {
      'u-p-1': { id: 't-1', name: '1.1.13', active: true },
      'u-p-3': { id: 't-2', name: '2.2.2', active: false },
    });
    const svc = new LookupsService(
      makeUsersRepo({
        planista: [inTeam, teamless, inDeadTeam],
        admin: [],
        pracownik: [],
        opiekun: [],
        dyspozytor: [],
        przewoznik: [],
        eksport: [],
        weryfikator: [],
      }),
      makeCarriersRepo(),
      teams,
    );
    await expect(svc.planisci()).resolves.toEqual([
      {
        id: 'u-p-1',
        login: 'p1',
        name: 'P1',
        lider: false,
        team: { id: 't-1', name: '1.1.13', active: true },
      },
      { id: 'u-p-2', login: 'p2', name: 'P2', lider: false, team: null },
      {
        id: 'u-p-3',
        login: 'p3',
        name: 'P3',
        lider: false,
        team: { id: 't-2', name: '2.2.2', active: false },
      },
    ]);
    expect(teams.plannerTeams).toHaveBeenCalledTimes(1);
    expect(teams.plannerTeams).toHaveBeenCalledWith(['u-p-1', 'u-p-2', 'u-p-3']);
  });

  it('the leader picker stays plain rows (no team key)', async () => {
    const p = makeUser({ id: 'u-p-1', role: 'planista', login: 'p1', lider: true });
    const users = {
      listByRole: jest.fn(async () => [p]),
      listActiveLiderPlanisci: jest.fn(async () => [p]),
    } as unknown as UsersRepository;
    const teams = makeTeamsService([], { 'u-p-1': { id: 't-1', name: '1.1.13', active: true } });
    const svc = new LookupsService(users, makeCarriersRepo(), teams);
    expect((await svc.planistaLiders())[0]).not.toHaveProperty('team');
    expect(teams.plannerTeams).not.toHaveBeenCalled();
  });

  it('returns opiekuni by role=opiekun', async () => {
    const u = makeUser({ id: 'u-o-1', role: 'opiekun' });
    const svc = new LookupsService(
      makeUsersRepo({
        opiekun: [u],
        admin: [],
        pracownik: [],
        planista: [],
        dyspozytor: [],
        przewoznik: [],
        eksport: [],
        weryfikator: [],
      }),
      makeCarriersRepo(),
      makeTeamsService(),
    );
    const out = await svc.opiekuni();
    expect(out).toHaveLength(1);
    expect(out[0]?.id).toBe('u-o-1');
  });

  it('lists a leader as its base role and flags it (docs/28)', async () => {
    const plain = makeUser({ id: 'u-p-1', role: 'planista', login: 'p1', name: 'P1' });
    const lead = makeUser({ id: 'u-p-2', role: 'planista', login: 'plead', name: 'Lead', lider: true });
    const svc = new LookupsService(
      makeUsersRepo({
        planista: [plain, lead],
        admin: [],
        pracownik: [],
        opiekun: [],
        dyspozytor: [],
        przewoznik: [],
        eksport: [],
        weryfikator: [],
      }),
      makeCarriersRepo(),
      makeTeamsService(),
    );
    await expect(svc.planisci()).resolves.toEqual([
      { id: 'u-p-1', login: 'p1', name: 'P1', lider: false, team: null },
      { id: 'u-p-2', login: 'plead', name: 'Lead', lider: true, team: null },
    ]);
  });
});

describe('LookupsService — admin users picker', () => {
  it('maps rows to the compact admin DTO, leader flag included', async () => {
    const rows = [
      makeUser({ id: 'u-1', login: 'eksplead', role: 'eksport', lider: true }),
      makeUser({ id: 'u-2', login: 'wer', role: 'weryfikator', active: false }),
    ];
    const users = {
      searchAdmin: jest.fn(async () => rows),
    } as unknown as UsersRepository;
    const svc = new LookupsService(users, makeCarriersRepo(), makeTeamsService());

    const out = await svc.usersListAdmin(makeAuth('admin'), { q: 'e' });

    expect(users.searchAdmin).toHaveBeenCalledWith({ q: 'e', limit: 100 });
    expect(out).toEqual([
      { id: 'u-1', login: 'eksplead', name: 'Name', role: 'eksport', lider: true, active: true },
      { id: 'u-2', login: 'wer', name: 'Name', role: 'weryfikator', lider: false, active: false },
    ]);
  });

  it('403 for a non-admin caller', async () => {
    const svc = new LookupsService(makeEmptyUsersRepo(), makeCarriersRepo(), makeTeamsService());
    await expect(svc.usersListAdmin(makeAuth('planista'), {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('is decided by users.manage, not by the role: an admin without it gets 403', async () => {
    const svc = new LookupsService(makeEmptyUsersRepo(), makeCarriersRepo(), makeTeamsService());
    await expect(
      svc.usersListAdmin(withoutPermission(makeAuth('admin'), 'users.manage'), {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('LookupsService — carriers picker (Phase 4.4; docs/41 §4.3)', () => {
  function svcWith(
    rows: FakeLookupCarrier[],
    captured?: { value?: CarrierLookupFilters },
  ): LookupsService {
    return new LookupsService(
      makeEmptyUsersRepo(),
      makeCarriersRepo(rows, captured),
      makeTeamsService(),
    );
  }

  /** `n` carriers c-000 … c-(n-1), logins `pwz000` …, own opiekun `op-1`. */
  function many(n: number, extra: Partial<FakeLookupCarrier> = {}): FakeLookupCarrier[] {
    return Array.from({ length: n }, (_, i) => {
      const k = String(i).padStart(3, '0');
      return makeCarrier({ id: `c-${k}`, login: `pwz${k}`, name: `Firma ${k}`, ...extra });
    });
  }

  it('admin sees all carriers (q omitted) — no opiekun scope, no q in the repo filter', async () => {
    const all = [
      makeCarrier({ id: 'c-1', login: 'a', name: 'A' }),
      makeCarrier({ id: 'c-2', login: 'b', name: 'B', opiekunId: 'other' }),
    ];
    const captured: { value?: CarrierLookupFilters } = {};
    const out = await svcWith(all, captured).carriersList(makeAuth('admin'), {});
    expect(out.map((r) => r.id)).toEqual(['c-1', 'c-2']);
    expect(captured.value).toEqual({});
  });

  it('without q: EVERY carrier of the scope, no 100-row cap', async () => {
    const out = await svcWith(many(250)).carriersList(makeAuth('admin'), {});
    expect(out).toHaveLength(250);
  });

  it('pracownik sees all carriers', async () => {
    const all = [makeCarrier({ id: 'c-1' }), makeCarrier({ id: 'c-2', login: 'pwz2', opiekunId: 'x' })];
    const out = await svcWith(all).carriersList(makeAuth('pracownik'), {});
    expect(out).toHaveLength(2);
  });

  it('opiekun sees only carriers under their own ownership — with and without q', async () => {
    const all = [
      makeCarrier({ id: 'c-1', login: 'mine', opiekunId: 'op-self' }),
      makeCarrier({ id: 'c-2', login: 'not-mine', opiekunId: 'op-other' }),
    ];
    const captured: { value?: CarrierLookupFilters } = {};
    const svc = svcWith(all, captured);

    const out = await svc.carriersList(makeAuth('opiekun', 'op-self'), {});
    expect(out.map((r) => r.id)).toEqual(['c-1']);
    // opiekunId filter is wired to the caller's sub.
    expect(captured.value).toEqual({ opiekunId: 'op-self' });

    const searched = await svc.carriersList(makeAuth('opiekun', 'op-self'), { q: 'mine' });
    expect(searched.map((r) => r.id)).toEqual(['c-1']);
    expect(captured.value).toEqual({ opiekunId: 'op-self', q: 'mine' });
  });

  it.each(['planista', 'dyspozytor', 'przewoznik', 'eksport', 'weryfikator'] as const)(
    'rejects role=%s with 403',
    async (role) => {
      const carriers = makeCarriersRepo([]);
      const svc = new LookupsService(makeEmptyUsersRepo(), carriers, makeTeamsService());
      await expect(svc.carriersList(makeAuth(role), {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(carriers.listForLookup).not.toHaveBeenCalled();
    },
  );

  it('forwards q to the repo (substring match)', async () => {
    const all = [
      makeCarrier({ id: 'c-1', login: 'transport-foo', name: 'Foo Sp.' }),
      makeCarrier({ id: 'c-2', login: 'transport-bar', name: 'Bar Sp.' }),
    ];
    const captured: { value?: CarrierLookupFilters } = {};
    const out = await svcWith(all, captured).carriersList(makeAuth('admin'), { q: 'foo' });
    expect(captured.value).toEqual({ q: 'foo' });
    expect(out.map((r) => r.id)).toEqual(['c-1']);
  });

  it('q also finds by firma (company)', async () => {
    const all = [
      makeCarrier({ id: 'c-1', login: 'kowalski', name: 'Jan Kowalski', company: 'TRANS-POL Sp. z o.o.' }),
      makeCarrier({ id: 'c-2', login: 'nowak', name: 'Adam Nowak', company: null }),
    ];
    const out = await svcWith(all).carriersList(makeAuth('admin'), { q: 'trans-pol' });
    expect(out.map((r) => r.id)).toEqual(['c-1']);
  });

  it('with q: at most 100 rows — the FIRST 100 of the label order', async () => {
    // Inserted newest-first (reverse of the label order) so a cap applied
    // before sorting would keep the wrong rows.
    const rows = many(150).reverse();
    const out = await svcWith(rows).carriersList(makeAuth('admin'), { q: 'firma' });
    expect(out).toHaveLength(100);
    expect(out[0]?.login).toBe('pwz000');
    expect(out[99]?.login).toBe('pwz099');
  });

  it('orders by company ?? name ?? login with Polish collation (Ł after L, Ś after S), case-insensitive', async () => {
    const all = [
      makeCarrier({ id: 'c-sw', login: 'swiat', name: null, company: 'Świat Transportu' }),
      makeCarrier({ id: 'c-lu', login: 'lukas', name: 'Łukasz Nowak', company: null }),
      makeCarrier({ id: 'c-zz', login: 'zet', name: null, company: 'Zet Trans' }),
      makeCarrier({ id: 'c-la', login: 'lato', name: 'Lato Sp. j.', company: null }),
      makeCarrier({ id: 'c-st', login: 'stal', name: null, company: 'stal-trans' }),
      makeCarrier({ id: 'c-mm', login: 'mmm', name: null, company: null }),
      makeCarrier({ id: 'c-ab', login: 'zzz-login', name: 'nazwa', company: 'Alfa' }),
    ];
    const out = await svcWith(all).carriersList(makeAuth('admin'), {});
    // Labels: Alfa · Lato Sp. j. · Łukasz Nowak · mmm · stal-trans · Świat Transportu · Zet Trans
    expect(out.map((r) => r.id)).toEqual(['c-ab', 'c-la', 'c-lu', 'c-mm', 'c-st', 'c-sw', 'c-zz']);
  });

  it('the same order with and without q', async () => {
    const all = [
      makeCarrier({ id: 'c-2', login: 'b-trans', name: null, company: 'Świt Trans' }),
      makeCarrier({ id: 'c-1', login: 'a-trans', name: 'Łoś Trans', company: null }),
      makeCarrier({ id: 'c-3', login: 'c-trans', name: 'Las Trans', company: null }),
    ];
    const svc = svcWith(all);
    const plain = (await svc.carriersList(makeAuth('admin'), {})).map((r) => r.id);
    const searched = (await svc.carriersList(makeAuth('admin'), { q: 'trans' })).map((r) => r.id);
    expect(plain).toEqual(['c-3', 'c-1', 'c-2']);
    expect(searched).toEqual(plain);
  });

  it('equal labels are ordered by login', async () => {
    const all = [
      makeCarrier({ id: 'c-2', login: 'trans2', company: 'TRANS' }),
      makeCarrier({ id: 'c-1', login: 'trans1', company: 'Trans' }),
    ];
    const out = await svcWith(all).carriersList(makeAuth('admin'), {});
    expect(out.map((r) => r.login)).toEqual(['trans1', 'trans2']);
  });

  it('maps rows to { id, login, name, company, nip, hasPendingMarks } — no `active`, no raw marks', async () => {
    const all = [
      makeCarrier({
        id: 'c-1',
        login: 'gotowy',
        name: 'Gotowy',
        company: 'Alfa Sp. z o.o.',
        nip: '1234563218',
      }),
      makeCarrier({
        id: 'c-2',
        login: 'import',
        name: 'Import',
        company: null,
        nip: '',
        pendingFields: ['nip', 'accountEur'],
      }),
    ];
    const out = await svcWith(all).carriersList(makeAuth('admin'), {});
    expect(out).toEqual([
      {
        id: 'c-1',
        login: 'gotowy',
        name: 'Gotowy',
        company: 'Alfa Sp. z o.o.',
        nip: '1234563218',
        hasPendingMarks: false,
      },
      { id: 'c-2', login: 'import', name: 'Import', company: null, nip: '', hasPendingMarks: true },
    ]);
    expect(out[0]).not.toHaveProperty('active');
    expect(out[0]).not.toHaveProperty('pendingFields');
    expect(out[0]).not.toHaveProperty('pendingFleet');
  });

  // `hasPendingMarks` lights like the carriers-list badge (CarriersView:
  // `pendingFields.length > 0 || pendingFleetTotal(pendingFleet) > 0`). The
  // repository's `pendingFleet` already counts only ACTIVE, live marked
  // children — an inactive or soft-deleted one arrives as 0 (repository spec).
  it.each([
    ['own marks only → true', ['email'], { vehicles: 0, trailers: 0, drivers: 0 }, true],
    ['a marked vehicle only → true', [], { vehicles: 1, trailers: 0, drivers: 0 }, true],
    ['a marked trailer only → true', [], { vehicles: 0, trailers: 2, drivers: 0 }, true],
    ['a marked driver only → true', [], { vehicles: 0, trailers: 0, drivers: 1 }, true],
    ['own and fleet marks → true', ['nip'], { vehicles: 1, trailers: 1, drivers: 1 }, true],
    ['no marks (an inactive / deleted marked child counts 0) → false', [], { vehicles: 0, trailers: 0, drivers: 0 }, false],
  ] as const)('hasPendingMarks — %s', async (_label, pendingFields, pendingFleet, expected) => {
    const out = await svcWith([
      makeCarrier({ pendingFields: [...pendingFields], pendingFleet: { ...pendingFleet } }),
    ]).carriersList(makeAuth('admin'), {});
    expect(out[0]?.hasPendingMarks).toBe(expected);
  });
});

// ── docs/29 — planista pickers ──────────────────────────────

describe('LookupsService — transfer targets + lider picker (docs/29)', () => {
  const planisci = [
    makeUser({ id: 'p-1', login: 'p1', role: 'planista' }),
    makeUser({ id: 'p-2', login: 'p2', role: 'planista', lider: true }),
    makeUser({ id: 'p-3', login: 'p3', role: 'planista' }),
  ];
  const users = (): UsersRepository =>
    ({
      listByRole: jest.fn(async (role: UserRow['role']) => (role === 'planista' ? planisci : [])),
      listActiveLiderPlanisci: jest.fn(async () => planisci.filter((p) => p.lider)),
    }) as unknown as UsersRepository;
  const vehicles = (plannerId: string | null): VehiclesRepository =>
    ({
      findById: jest.fn(async (id: string) => (id === 'v-1' ? { id, plannerId } : null)),
    }) as unknown as VehiclesRepository;

  it('transfer targets = active planisci minus the vehicle’s current planista (U2)', async () => {
    const svc = new LookupsService(users(), makeCarriersRepo(), makeTeamsService(), vehicles('p-2'));
    const out = await svc.plannerTransferTargets('v-1');
    expect(out.map((u) => u.id)).toEqual(['p-1', 'p-3']);
  });

  it('without a vehicle (or an unknown one) nobody is excluded', async () => {
    const svc = new LookupsService(users(), makeCarriersRepo(), makeTeamsService(), vehicles('p-2'));
    expect((await svc.plannerTransferTargets()).map((u) => u.id)).toEqual(['p-1', 'p-2', 'p-3']);
    expect((await svc.plannerTransferTargets('v-unknown')).map((u) => u.id)).toEqual([
      'p-1',
      'p-2',
      'p-3',
    ]);
  });

  it('each target carries his team like /lookups/planisci (docs/41) — one batched read of the remaining rows', async () => {
    const teams = makeTeamsService([], {
      'p-1': { id: 't-1', name: 'Północ', active: true },
      'p-2': { id: 't-2', name: 'Południe', active: true },
      'p-3': { id: 't-3', name: 'Zachód', active: false },
    });
    const svc = new LookupsService(users(), makeCarriersRepo(), teams, vehicles('p-2'));

    const out = await svc.plannerTransferTargets('v-1');

    expect(out).toEqual([
      {
        id: 'p-1',
        login: 'p1',
        name: 'Name',
        lider: false,
        team: { id: 't-1', name: 'Północ', active: true },
      },
      {
        id: 'p-3',
        login: 'p3',
        name: 'Name',
        lider: false,
        team: { id: 't-3', name: 'Zachód', active: false },
      },
    ]);
    // The excluded current planista is not even looked up.
    expect(teams.plannerTeams).toHaveBeenCalledTimes(1);
    expect(teams.plannerTeams).toHaveBeenCalledWith(['p-1', 'p-3']);
  });

  it('a target in no team gets team: null', async () => {
    const svc = new LookupsService(users(), makeCarriersRepo(), makeTeamsService());
    const out = await svc.plannerTransferTargets();
    expect(out.map((u) => u.team)).toEqual([null, null, null]);
  });

  it('lider picker = active planisci with lider=true (U9)', async () => {
    const svc = new LookupsService(users(), makeCarriersRepo(), makeTeamsService());
    expect(await svc.planistaLiders()).toEqual([
      { id: 'p-2', login: 'p2', name: 'Name', lider: true },
    ]);
  });
});
