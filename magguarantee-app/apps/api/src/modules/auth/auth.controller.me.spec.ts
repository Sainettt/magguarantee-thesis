// GET /auth/me (docs/13 «Auth», docs/25 §3 B4). The body is the request user
// serialised: `permissions` is the set JwtAccessStrategy built for THIS request
// — the one PermissionsGuard admitted it with — listed in catalog order. It is
// never recomputed from the role here, so the web cannot see rights the guards
// would not grant (or miss ones they would).
//
// Last block (docs/25 B5): the real session-only handlers of this controller
// through the real PermissionsGuard. The guard denies by default, so these
// routes reach every role only because they carry `@AuthenticatedOnly`.

import { ExecutionContext, ForbiddenException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';

import { permissionsFor, RoleSchema, UserDto, type Permission } from '@magguarantee/shared';

import { toPermissionList } from '../../common/authz/effective-permissions';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { Env } from '../../config/env.schema';
import type { AuthUser } from './decorators/current-user.decorator';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PermissionsGuard } from './guards/permissions.guard';

const DECIDE: Permission = 'vehicles.planner_transfer.decide';

/**
 * The carrier lookup behind `UserDto.carrierId` (docs/25 B6): the REAL
 * `AuthService.ownCarrierId`, run against a fake `UsersService`, so the "no
 * query for a non-carrier" branch is the production one.
 */
const findOwnCarrierId = jest.fn(async (_userId: string): Promise<string | null> => 'car-own-1');
/** The membership lookup behind `UserDto.teams` (T3) — the REAL `ownTeams`. */
const findDispatcherTeams = jest.fn(
  async (_userId: string): Promise<Array<{ id: string; name: string }>> => [],
);

function me(user: AuthUser): Promise<UserDto> {
  const auth = {
    users: { findOwnCarrierId, findDispatcherTeams },
    ownCarrierId: AuthService.prototype.ownCarrierId,
    ownTeams: AuthService.prototype.ownTeams,
  };
  const controller = new AuthController(
    auth as unknown as AuthService,
    {} as unknown as ConfigService<Env, true>,
  );
  return controller.me(user);
}

beforeEach(() => {
  findOwnCarrierId.mockClear();
  findDispatcherTeams.mockClear();
});

describe('GET /auth/me — permissions (docs/25 B4)', () => {
  it.each([false, true])(
    'planista lider=%s → toPermissionList(permissionsFor(planista, lider))',
    async (lider) => {
      const body = await me(makeAuthUser('planista', { lider }));

      expect(body.permissions).toEqual(toPermissionList(new Set(permissionsFor('planista', lider))));
    },
  );

  it('only the lider planista lists vehicles.planner_transfer.decide', async () => {
    const plain = await me(makeAuthUser('planista', { lider: false }));
    const lead = await me(makeAuthUser('planista', { lider: true }));

    expect(plain.permissions).not.toContain(DECIDE);
    expect(lead.permissions).toContain(DECIDE);
    // Leader only adds: everything a plain planista may do is still listed.
    expect(lead.permissions).toEqual(expect.arrayContaining(plain.permissions));
  });

  it('serialises the request set, not the role (B6 overrides land in the set)', async () => {
    // Built out of catalog order on purpose.
    const user = makeAuthUser('przewoznik', {
      permissions: new Set<Permission>(['users.manage', 'claims.read']),
    });

    const body = await me(user);

    expect(body.permissions).toEqual(['claims.read', 'users.manage']);
  });

  it('an empty set lists nothing', async () => {
    const body = await me(makeAuthUser('admin', { permissions: new Set() }));

    expect(body.permissions).toEqual([]);
  });

  it('the whole body: every UserDto field, valid against the shared schema', async () => {
    const user = makeAuthUser('planista', {
      sub: '3f9a7c2e-6b1d-4e8a-9c0f-2d5b7e1a4c63',
      login: 'planistalider1',
      email: 'planistalider1@example.com',
      name: 'Planista lider 1',
      lider: true,
    });

    const body = await me(user);

    expect(body).toEqual({
      id: '3f9a7c2e-6b1d-4e8a-9c0f-2d5b7e1a4c63',
      login: 'planistalider1',
      email: 'planistalider1@example.com',
      name: 'Planista lider 1',
      role: 'planista',
      mustChangePassword: false,
      lider: true,
      permissions: [...permissionsFor('planista', true)],
      carrierId: null,
      teams: [],
    });
    // `z.object` strips unknown keys — equality after parse means none leaked.
    expect(UserDto.parse(body)).toEqual(body);
  });
});

describe('GET /auth/me — teams (T3, 2026-11-13)', () => {
  it('a dyspozytor in two teams gets both { id, name }, looked up by his user id', async () => {
    const teams = [
      { id: '0b8f6a2e-1c3d-4e5f-8a9b-0c1d2e3f4a5b', name: '1.2.3' },
      { id: '3f1e2d3c-4b5a-4c7d-8e9f-a0b1c2d3e4f5', name: '1.2.5' },
    ];
    findDispatcherTeams.mockResolvedValueOnce(teams);

    const body = await me(makeAuthUser('dyspozytor', { sub: 'u-dys-1', teamIds: teams.map((t) => t.id) }));

    expect(body.teams).toEqual(teams);
    expect(findDispatcherTeams).toHaveBeenCalledWith('u-dys-1');
    expect(UserDto.shape.teams.parse(body.teams)).toEqual(teams);
  });

  it('a dyspozytor in no team gets []', async () => {
    const body = await me(makeAuthUser('dyspozytor'));

    expect(body.teams).toEqual([]);
  });

  it.each(RoleSchema.options.filter((r) => r !== 'dyspozytor'))(
    '%s: [], without a membership lookup (a planista team is not about visibility)',
    async (role) => {
      const body = await me(makeAuthUser(role));

      expect(body.teams).toEqual([]);
      expect(findDispatcherTeams).not.toHaveBeenCalled();
    },
  );
});

describe('GET /auth/me — carrierId (docs/25 B6, decision Q2)', () => {
  it('a przewoznik gets his own Carrier.id, looked up by his user id', async () => {
    const body = await me(makeAuthUser('przewoznik', { sub: 'u-carrier-7' }));

    expect(body.carrierId).toBe('car-own-1');
    expect(findOwnCarrierId).toHaveBeenCalledWith('u-carrier-7');
  });

  it('a przewoznik without a live Carrier row gets null', async () => {
    findOwnCarrierId.mockResolvedValueOnce(null);

    const body = await me(makeAuthUser('przewoznik'));

    expect(body.carrierId).toBeNull();
  });

  it.each(RoleSchema.options.filter((r) => r !== 'przewoznik'))(
    '%s: null, without a carrier lookup',
    async (role) => {
      const body = await me(makeAuthUser(role));

      expect(body.carrierId).toBeNull();
      expect(findOwnCarrierId).not.toHaveBeenCalled();
    },
  );

  it('a carrier holding the B6 grant: the body lists it next to his carrierId', async () => {
    const granted = new Set<Permission>([
      ...permissionsFor('przewoznik'),
      'carrier_documents.read',
      'carrier_documents.add',
    ]);

    const body = await me(makeAuthUser('przewoznik', { permissions: granted }));

    expect(body.permissions).toEqual(expect.arrayContaining(['carrier_documents.read', 'carrier_documents.add']));
    expect(body.permissions).not.toContain('carrier_documents.delete');
    expect(body.carrierId).toBe('car-own-1');
  });
});

describe('AuthController session-only routes through PermissionsGuard (docs/25 B5)', () => {
  type SessionHandler = 'me' | 'logout' | 'changePassword';
  const HANDLERS: readonly SessionHandler[] = ['me', 'logout', 'changePassword'];
  const guard = new PermissionsGuard(new Reflector());

  function guardContext(handler: SessionHandler, user?: AuthUser): ExecutionContext {
    const req = user === undefined ? {} : { user };
    return {
      getHandler: () => AuthController.prototype[handler],
      getClass: () => AuthController,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(HANDLERS.flatMap((handler) => RoleSchema.options.map((role) => [handler, role] as const)))(
    '%s admits %s',
    (handler, role) => {
      expect(guard.canActivate(guardContext(handler, makeAuthUser(role)))).toBe(true);
    },
  );

  it.each(HANDLERS)('%s admits a session holding no permission at all', (handler) => {
    const user = makeAuthUser('przewoznik', { permissions: new Set() });
    expect(guard.canActivate(guardContext(handler, user))).toBe(true);
  });

  it.each(HANDLERS)('%s: 403 without a request user', (handler) => {
    expect(() => guard.canActivate(guardContext(handler))).toThrow(ForbiddenException);
  });
});
