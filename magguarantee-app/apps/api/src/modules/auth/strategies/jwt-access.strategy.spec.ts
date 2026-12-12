// JwtAccessStrategy.validate builds `req.user` from the DATABASE row, not from
// the token: `mustChangePassword`, `teamIds` (T3 — the dyspozytor's
// `team_members` rows) and — docs/28 — the leader flag.
// `lider` is deliberately not a JWT claim (the edge gating never depends on
// it), so the only way it can reach guards, services and `/auth/me` is here.
//
// docs/25 B2: the same call also fills `permissions` — once, from that DB row
// via `effectivePermissions` (today `permissionsFor(role, lider)`; B4 builds
// `UserDto.permissions` with the same helper). It is the only place the
// request's set is built; PermissionsGuard and `can()` never recompute it.

import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { permissionsFor } from '@magguarantee/shared';

import { effectivePermissions } from '../../../common/authz/effective-permissions';
import type { Env } from '../../../config/env.schema';
import type { UserRow } from '../../users/users.repository';
import type { UsersService } from '../../users/users.service';
import { JwtAccessStrategy } from './jwt-access.strategy';

const NOW = new Date('2026-09-25T10:00:00.000Z');

function makeUser(over: Partial<UserRow> = {}): UserRow {
  return {
    id: 'u-1',
    login: 'planistalider1',
    email: 'planistalider1@example.com',
    passwordHash: 'hash',
    role: 'planista',
    name: 'Planista lider 1',
    active: true,
    liderId: null,
    mustChangePassword: false,
    passwordChangedAt: null,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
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
    ...over,
  };
}

function makeStrategy(
  row: UserRow | null,
  dispatcherTeams: Array<{ id: string; name: string }> = [],
): { strategy: JwtAccessStrategy; findById: jest.Mock; findDispatcherTeams: jest.Mock } {
  const findById = jest.fn(async () => row);
  const findDispatcherTeams = jest.fn(async () => dispatcherTeams);
  const users = { findById, findDispatcherTeams } as unknown as UsersService;
  const config = {
    get: (key: keyof Env) => (key === 'JWT_ACCESS_SECRET' ? 'a'.repeat(32) : undefined),
  } as unknown as ConfigService<Env, true>;
  return { strategy: new JwtAccessStrategy(config, users), findById, findDispatcherTeams };
}

describe('JwtAccessStrategy.validate', () => {
  it('puts the leader flag from the database on the AuthUser', async () => {
    const { strategy, findById } = makeStrategy(makeUser({ lider: true }));

    const user = await strategy.validate({ sub: 'u-1', role: 'planista' });

    expect(findById).toHaveBeenCalledWith('u-1');
    expect(user).toMatchObject({ sub: 'u-1', role: 'planista', lider: true });
  });

  it('always sets it — false for a non-leader, never undefined', async () => {
    const { strategy } = makeStrategy(makeUser({ lider: false }));

    const user = await strategy.validate({ sub: 'u-1', role: 'planista' });

    expect(user.lider).toBe(false);
  });

  it('reads the flag like teamIds — same request, DB-sourced', async () => {
    const { strategy } = makeStrategy(makeUser({ role: 'dyspozytor', lider: true }), [
      { id: 'team-1', name: '1.1.1' },
    ]);

    const user = await strategy.validate({ sub: 'u-1', role: 'dyspozytor' });

    expect(user).toMatchObject({ role: 'dyspozytor', teamIds: ['team-1'], lider: true });
  });

  describe('teamIds (T3, 2026-11-13)', () => {
    it('a dyspozytor in two teams gets both ids, from his roster rows', async () => {
      const { strategy, findDispatcherTeams } = makeStrategy(makeUser({ role: 'dyspozytor' }), [
        { id: 'team-1', name: '1.1.1' },
        { id: 'team-2', name: '1.1.2' },
      ]);

      const user = await strategy.validate({ sub: 'u-1', role: 'dyspozytor' });

      expect(findDispatcherTeams).toHaveBeenCalledWith('u-1');
      expect(user.teamIds).toEqual(['team-1', 'team-2']);
    });

    it('a dyspozytor in no team gets [] (empty scope)', async () => {
      const { strategy } = makeStrategy(makeUser({ role: 'dyspozytor' }), []);

      const user = await strategy.validate({ sub: 'u-1', role: 'dyspozytor' });

      expect(user.teamIds).toEqual([]);
    });

    it.each(['planista', 'admin', 'opiekun', 'przewoznik'] as const)(
      '%s gets [] WITHOUT a membership query',
      async (role) => {
        const { strategy, findDispatcherTeams } = makeStrategy(makeUser({ role }), [
          { id: 'team-1', name: '1.1.1' },
        ]);

        const user = await strategy.validate({ sub: 'u-1', role });

        expect(user.teamIds).toEqual([]);
        expect(findDispatcherTeams).not.toHaveBeenCalled();
      },
    );

    it('follows the DB role: a former dyspozytor (now opiekun) gets []', async () => {
      const { strategy } = makeStrategy(makeUser({ role: 'opiekun' }), [{ id: 'team-1', name: '1' }]);

      const user = await strategy.validate({ sub: 'u-1', role: 'dyspozytor' });

      expect(user.teamIds).toEqual([]);
    });
  });

  it('a demotion bites on the next request — the token carries no flag to go stale', async () => {
    // The token below was minted while the user was a leader; nothing in it
    // says so, and the row now says otherwise.
    const { strategy } = makeStrategy(makeUser({ lider: false }));

    const user = await strategy.validate({ sub: 'u-1', role: 'planista', iat: 1 });

    expect(user.lider).toBe(false);
  });

  it('still refuses an inactive account (unchanged)', async () => {
    const { strategy } = makeStrategy(makeUser({ active: false, lider: true }));

    await expect(strategy.validate({ sub: 'u-1', role: 'planista' })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  describe('permissions (docs/25 B2)', () => {
    it('a lider planista holds vehicles.planner_transfer.decide', async () => {
      const { strategy } = makeStrategy(makeUser({ role: 'planista', lider: true }));

      const user = await strategy.validate({ sub: 'u-1', role: 'planista' });

      expect(user.permissions.has('vehicles.planner_transfer.decide')).toBe(true);
      expect([...user.permissions]).toEqual(permissionsFor('planista', true));
    });

    it('a plain planista does not — the flag is what grants it', async () => {
      const { strategy } = makeStrategy(makeUser({ role: 'planista', lider: false }));

      const user = await strategy.validate({ sub: 'u-1', role: 'planista' });

      expect(user.permissions.has('vehicles.planner_transfer.decide')).toBe(false);
      // Everything else a planista may do is still there.
      expect(user.permissions.has('vehicles.planner_transfer.request')).toBe(true);
      expect([...user.permissions]).toEqual(permissionsFor('planista', false));
    });

    it('follows the DB role, not the role claim of the token', async () => {
      // Role changed by an admin after the token was minted.
      const { strategy } = makeStrategy(makeUser({ role: 'admin', lider: false }));

      const user = await strategy.validate({ sub: 'u-1', role: 'planista' });

      expect(user.role).toBe('admin');
      expect([...user.permissions]).toEqual(permissionsFor('admin', false));
    });

    it('is exactly effectivePermissions(row) — the helper UserDto.permissions uses (B4)', async () => {
      for (const lider of [false, true]) {
        const row = makeUser({ role: 'planista', lider });
        const { strategy } = makeStrategy(row);

        const user = await strategy.validate({ sub: 'u-1', role: 'planista' });

        expect([...user.permissions]).toEqual([...effectivePermissions(row)]);
      }
    });

    it('a demotion from lider drops the leader permission on the next request', async () => {
      const { strategy } = makeStrategy(makeUser({ role: 'planista', lider: false }));

      const user = await strategy.validate({ sub: 'u-1', role: 'planista', iat: 1 });

      expect(user.permissions.has('vehicles.planner_transfer.decide')).toBe(false);
    });
  });

  describe('per-user overrides (docs/25 B6)', () => {
    it('a granted right lands in the set — from the same row, no second query', async () => {
      const { strategy, findById } = makeStrategy(
        makeUser({ role: 'przewoznik', extraPermissions: ['carrier_documents.read', 'carrier_documents.add'] }),
      );

      const user = await strategy.validate({ sub: 'u-1', role: 'przewoznik' });

      expect(user.permissions.has('carrier_documents.read')).toBe(true);
      expect(user.permissions.has('carrier_documents.add')).toBe(true);
      expect(user.permissions.has('carrier_documents.delete')).toBe(false);
      // One row read; a przewoznik needs no membership lookup either.
      expect(findById).toHaveBeenCalledTimes(1);
    });

    it('a revocation bites on the next request', async () => {
      const { strategy } = makeStrategy(makeUser({ role: 'opiekun', deniedPermissions: ['carrier_documents.add'] }));

      const user = await strategy.validate({ sub: 'u-1', role: 'opiekun', iat: 1 });

      expect(user.permissions.has('carrier_documents.add')).toBe(false);
      expect([...user.permissions]).toEqual(permissionsFor('opiekun').filter((p) => p !== 'carrier_documents.add'));
    });

    it('a non-grantable extra never widens the set', async () => {
      const { strategy } = makeStrategy(makeUser({ role: 'planista', extraPermissions: ['claims.verify', 'users.manage'] }));

      const user = await strategy.validate({ sub: 'u-1', role: 'planista' });

      expect([...user.permissions]).toEqual(permissionsFor('planista'));
    });

    it('is exactly effectivePermissions(row) for a row with overrides', async () => {
      const row = makeUser({
        role: 'przewoznik',
        extraPermissions: ['carrier_documents.add', 'gone.permission'],
        deniedPermissions: ['delegations.cancel'],
      });
      const { strategy } = makeStrategy(row);

      const user = await strategy.validate({ sub: 'u-1', role: 'przewoznik' });

      expect([...user.permissions]).toEqual([...effectivePermissions(row)]);
    });
  });

  // docs/35 decision 11 — the live stream ends at the access token's expiry.
  // `validate` gets the payload passport-jwt verified, whether the token came
  // from the `mt_access` cookie or the Bearer header, so this is the one place.
  describe('exp (docs/35 decision 11)', () => {
    it('copies the token exp onto the AuthUser', async () => {
      const { strategy } = makeStrategy(makeUser());

      const user = await strategy.validate({ sub: 'u-1', role: 'planista', iat: 1_000, exp: 1_900 });

      expect(user.exp).toBe(1_900);
    });

    it('leaves it out for a token without exp', async () => {
      const { strategy } = makeStrategy(makeUser());

      const user = await strategy.validate({ sub: 'u-1', role: 'planista' });

      expect(user).not.toHaveProperty('exp');
    });
  });
});
