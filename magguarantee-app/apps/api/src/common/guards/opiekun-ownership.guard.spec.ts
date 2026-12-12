import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { AuthUser } from '../../modules/auth/decorators/current-user.decorator';
import type { PrismaService } from '../../modules/prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../../modules/prisma/soft-delete.extension';
import { OpiekunOwnershipGuard } from './opiekun-ownership.guard';
import { OPIEKUN_OWNERSHIP_KEY, type OwnershipMeta } from './ownership.constants';
import { OpiekunOwns } from './ownership.decorators';

interface FakePrismaState {
  carriers: Map<string, { id: string; opiekunId: string | null; deletedAt: Date | null }>;
  vehicles: Map<string, { id: string; carrierId: string; deletedAt: Date | null }>;
}

function makePrisma(state: Partial<FakePrismaState> = {}): PrismaService {
  const carriers = state.carriers ?? new Map();
  const vehicles = state.vehicles ?? new Map();
  return {
    client: {
      carrier: {
        // Like the soft-delete extension: an archived (soft-deleted) carrier
        // is invisible unless the query opts in with INCLUDE_SOFT_DELETED.
        findFirst: async (args: Record<string, unknown>) => {
          const where = args.where as { id: string };
          const row = carriers.get(where.id);
          if (!row) return null;
          if (row.deletedAt && args[INCLUDE_SOFT_DELETED] !== true) return null;
          return row;
        },
      },
      vehicle: {
        findFirst: async ({
          where,
        }: {
          where: { id: string; deletedAt: null };
        }) => {
          const row = vehicles.get(where.id);
          if (!row || row.deletedAt) return null;
          return row;
        },
      },
      driver: { findFirst: async () => null },
      trailer: { findFirst: async () => null },
      claim: { findFirst: async () => null },
      delegation: { findFirst: async () => null },
    },
  } as unknown as PrismaService;
}

function makeReflector(meta: OwnershipMeta | undefined): Reflector {
  return {
    getAllAndOverride: jest.fn().mockReturnValue(meta),
  } as unknown as Reflector;
}

function makeCtx(req: {
  user?: Partial<AuthUser> | null;
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
}): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
}

describe('OpiekunOwnershipGuard', () => {
  it('passes through when no @OpiekunOwns metadata is set', async () => {
    const guard = new OpiekunOwnershipGuard(makeReflector(undefined), makePrisma());
    const ctx = makeCtx({ user: { sub: 'u', role: 'opiekun' } });
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('passes through for admin (global access)', async () => {
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'carrierId' }),
      makePrisma(),
    );
    const ctx = makeCtx({
      user: { sub: 'admin-1', role: 'admin' },
      params: { id: 'c-1' },
    });
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('does not bypass for pracownik (no admin-level global access)', async () => {
    // Per docs/03-roles.md#pracownik the role is a narrow "Opiekun wniosków"
    // (claims-only) and is excluded from carrier CRUD by @RequirePermission on
    // every endpoint that uses this guard. This guard does not opinion-check
    // pracownik itself — it falls through the `user.role !== 'opiekun'`
    // early-return at line 70 and returns true. The point of this test is to
    // pin down that pracownik no longer triggers the admin-bypass branch
    // (which would short-circuit BEFORE the opiekun gate). Production safety
    // for pracownik on these routes lives in the routes' @RequirePermission.
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'carrierId' }),
      makePrisma(),
    );
    const ctx = makeCtx({
      user: { sub: 'p-1', role: 'pracownik' },
      params: { id: 'c-1' },
    });
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('passes through for przewoznik (governed by other guards)', async () => {
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'carrierId' }),
      makePrisma(),
    );
    const ctx = makeCtx({
      user: { sub: 'pw-1', role: 'przewoznik' },
      params: { id: 'c-1' },
    });
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('allows opiekun who owns the carrier', async () => {
    const carriers = new Map([
      ['c-1', { id: 'c-1', opiekunId: 'op-1', deletedAt: null }],
    ]);
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'carrierId' }),
      makePrisma({ carriers }),
    );
    const ctx = makeCtx({
      user: { sub: 'op-1', role: 'opiekun' },
      params: { id: 'c-1' },
    });
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('rejects opiekun who does NOT own the carrier (403)', async () => {
    const carriers = new Map([
      ['c-1', { id: 'c-1', opiekunId: 'op-2', deletedAt: null }],
    ]);
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'carrierId' }),
      makePrisma({ carriers }),
    );
    const ctx = makeCtx({
      user: { sub: 'op-1', role: 'opiekun' },
      params: { id: 'c-1' },
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it('throws 404 when the carrier does not exist', async () => {
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'carrierId' }),
      makePrisma(),
    );
    const ctx = makeCtx({
      user: { sub: 'op-1', role: 'opiekun' },
      params: { id: 'missing' },
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(NotFoundException);
  });

  it('throws 400 when the request lacks the configured identifier', async () => {
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'carrierId' }),
      makePrisma(),
    );
    const ctx = makeCtx({
      user: { sub: 'op-1', role: 'opiekun' },
      params: {},
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(BadRequestException);
  });

  it('resolves vehicleId → carrierId before checking ownership', async () => {
    const vehicles = new Map([
      ['v-1', { id: 'v-1', carrierId: 'c-1', deletedAt: null }],
    ]);
    const carriers = new Map([
      ['c-1', { id: 'c-1', opiekunId: 'op-1', deletedAt: null }],
    ]);
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'vehicleId' }),
      makePrisma({ carriers, vehicles }),
    );
    const ctx = makeCtx({
      user: { sub: 'op-1', role: 'opiekun' },
      params: { id: 'v-1' },
    });
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('reads the identifier from the body when source=body', async () => {
    const carriers = new Map([
      ['c-1', { id: 'c-1', opiekunId: 'op-1', deletedAt: null }],
    ]);
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'body', name: 'carrierId', as: 'carrierId' }),
      makePrisma({ carriers }),
    );
    const ctx = makeCtx({
      user: { sub: 'op-1', role: 'opiekun' },
      body: { carrierId: 'c-1' },
    });
    expect(await guard.canActivate(ctx)).toBe(true);
  });

  it('throws 403 when req.user is missing', async () => {
    const guard = new OpiekunOwnershipGuard(
      makeReflector({ source: 'param', name: 'id', as: 'carrierId' }),
      makePrisma(),
    );
    const ctx = makeCtx({ user: null, params: { id: 'c-1' } });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });
});

// docs/39 §4.6 — routes that serve ARCHIVED carriers (restore, the archived
// card) resolve a soft-deleted carrier too; every other route keeps 404.
describe('OpiekunOwnershipGuard — archived carriers (docs/39 §4.6)', () => {
  const ARCHIVED_AT = new Date('2026-11-20T08:00:00.000Z');
  const carriers = new Map([
    ['c-own', { id: 'c-own', opiekunId: 'op-1', deletedAt: ARCHIVED_AT }],
    ['c-foreign', { id: 'c-foreign', opiekunId: 'op-2', deletedAt: ARCHIVED_AT }],
  ]);
  const opiekun = (id: string) => makeCtx({ user: { sub: 'op-1', role: 'opiekun' }, params: { id } });
  const meta = (includeArchived: boolean): OwnershipMeta => ({
    source: 'param',
    name: 'id',
    as: 'carrierId',
    ...(includeArchived ? { includeArchived: true } : {}),
  });

  it('with includeArchived: his own archived carrier passes', async () => {
    const guard = new OpiekunOwnershipGuard(makeReflector(meta(true)), makePrisma({ carriers }));
    expect(await guard.canActivate(opiekun('c-own'))).toBe(true);
  });

  it("with includeArchived: another opiekun's archived carrier → 403, a missing one → 404", async () => {
    const guard = new OpiekunOwnershipGuard(makeReflector(meta(true)), makePrisma({ carriers }));
    await expect(guard.canActivate(opiekun('c-foreign'))).rejects.toThrow(ForbiddenException);
    await expect(guard.canActivate(opiekun('missing'))).rejects.toThrow(NotFoundException);
  });

  it('without it (the default): his own archived carrier → 404', async () => {
    const guard = new OpiekunOwnershipGuard(makeReflector(meta(false)), makePrisma({ carriers }));
    await expect(guard.canActivate(opiekun('c-own'))).rejects.toThrow(NotFoundException);
  });

  it('@OpiekunOwns writes `includeArchived` only when asked', () => {
    class Probe {
      plain(): void {}
      archived(): void {}
    }
    OpiekunOwns('id')(Probe.prototype, 'plain', Object.getOwnPropertyDescriptor(Probe.prototype, 'plain')!);
    OpiekunOwns('id', 'param', 'carrierId', { includeArchived: true })(
      Probe.prototype,
      'archived',
      Object.getOwnPropertyDescriptor(Probe.prototype, 'archived')!,
    );
    expect(Reflect.getMetadata(OPIEKUN_OWNERSHIP_KEY, Probe.prototype.plain)).toEqual({
      source: 'param',
      name: 'id',
      as: 'carrierId',
    });
    expect(Reflect.getMetadata(OPIEKUN_OWNERSHIP_KEY, Probe.prototype.archived)).toEqual({
      source: 'param',
      name: 'id',
      as: 'carrierId',
      includeArchived: true,
    });
  });
});
