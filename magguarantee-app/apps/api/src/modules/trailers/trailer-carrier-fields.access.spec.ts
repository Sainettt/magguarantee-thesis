// Who may fill in a trailer's mats over HTTP (docs/38, customer decision
// 2026-11-13):
//
//   PATCH /carriers/:id/trailers/:trailerId/carrier-fields   fleet.carrier_fields.write
//
// przewoznik on his OWN carrier and admin pass; another carrier's przewoznik
// is stopped by `@CarrierOwns` (403); the opiekun (even of this carrier),
// pracownik and a stored per-user grant of the right to an opiekun get 403 —
// the right is przewoznik / admin by role only (decision 7). The body is
// exactly `{ mats, matsCount? }` (`.strict()` → 400 on any other field, 400 on
// a ticked box without a usable count). Same chain as
// `fleet-attachment-expiry.access.spec.ts`: the REAL `JwtAccessStrategy.validate`
// (B6 overrides), the REAL `PermissionsGuard` (APP_GUARD) and the controller's
// REAL `CarrierOwnershipGuard`; the service and Prisma are fakes. «Is the
// trailer one of THIS carrier's» is the service's 404 — `trailers.service.spec.ts`.

import 'reflect-metadata';

import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import type { Role } from '@magguarantee/shared';

import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import type { Env } from '../../config/env.schema';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { JwtAccessStrategy } from '../auth/strategies/jwt-access.strategy';
import { PrismaService } from '../prisma/prisma.service';
import type { UserRow } from '../users/users.repository';
import type { UsersService } from '../users/users.service';
import { TrailerCarrierFieldsController } from './trailer-carrier-fields.controller';
import { TrailersService } from './trailers.service';

const NOW = new Date('2026-11-20T09:00:00.000Z');
const CARRIER_X = '1b0c6a52-8c33-4f0e-9d7e-2b1a6f3c4d01';
const CARRIER_Y = '2c1d7b63-9d44-4a1f-8e8f-3c2b7a4d5e02';
const TRAILER = '4e3f9d85-bf66-4c31-8a01-5e4d9c6f7a04';

function userRow(id: string, role: Role, over: Partial<UserRow> = {}): UserRow {
  return {
    id,
    login: id,
    email: `${id}@example.com`,
    passwordHash: 'hash',
    role,
    name: id,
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
    lider: false,
    extraPermissions: [],
    deniedPermissions: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...over,
  };
}

const USERS: Record<string, UserRow> = {
  admin: userRow('admin', 'admin'),
  'carrier-x': userRow('carrier-x', 'przewoznik'),
  'carrier-y': userRow('carrier-y', 'przewoznik'),
  // The B6 documents grant changes nothing here — the right is a role right.
  'carrier-x-granted': userRow('carrier-x-granted', 'przewoznik', {
    extraPermissions: ['carrier_documents.read', 'carrier_documents.add'],
  }),
  'opiekun-x': userRow('opiekun-x', 'opiekun'),
  // Stored by hand — inert: GRANTABLE_EXTRA has no opiekun entry.
  'opiekun-stored-grant': userRow('opiekun-stored-grant', 'opiekun', {
    extraPermissions: ['fleet.carrier_fields.write'],
  }),
  pracownik: userRow('pracownik', 'pracownik'),
};

const CARRIER_OF_USER: Record<string, string> = {
  'carrier-x': CARRIER_X,
  'carrier-x-granted': CARRIER_X,
  'carrier-y': CARRIER_Y,
};

const fakePrisma = {
  client: {
    carrier: {
      findFirst: jest.fn(async (args: { where: { userId?: string } }) => {
        const id = args.where.userId === undefined ? undefined : CARRIER_OF_USER[args.where.userId];
        return id === undefined ? null : { id };
      }),
    },
  },
};

/** Stand-in for the global JwtAuthGuard: `x-test-user` names a row, the REAL strategy builds `req.user`. */
@Injectable()
class HeaderJwtGuard implements CanActivate {
  private readonly strategy = new JwtAccessStrategy(
    { get: () => 'a'.repeat(32) } as unknown as ConfigService<Env, true>,
    { findById: async (id: string) => USERS[id] ?? null } as unknown as UsersService,
  );

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; user?: unknown }>();
    const id = req.headers['x-test-user'];
    const row = id ? USERS[id] : undefined;
    if (!row) throw new UnauthorizedException();
    req.user = await this.strategy.validate({ sub: row.id, role: row.role });
    return true;
  }
}

const service = {
  updateCarrierFields: jest.fn(
    async (carrierId: string, trailerId: string, dto: { mats: boolean; matsCount: number | null }) => ({
      id: trailerId,
      carrierId,
      ...dto,
    }),
  ),
};

async function boot(): Promise<INestApplication> {
  Logger.overrideLogger(false);
  const moduleRef = await Test.createTestingModule({
    controllers: [TrailerCarrierFieldsController],
    providers: [
      { provide: TrailersService, useValue: service },
      { provide: PrismaService, useValue: fakePrisma },
      { provide: APP_GUARD, useClass: HeaderJwtGuard },
      { provide: APP_GUARD, useClass: PermissionsGuard },
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.init();
  return app;
}

function patch(
  app: INestApplication,
  user: string | undefined,
  carrierId: string,
  body: Record<string, unknown> = { mats: true, matsCount: 4 },
): request.Test {
  let t = request(app.getHttpServer()).patch(
    `/api/v1/carriers/${carrierId}/trailers/${TRAILER}/carrier-fields`,
  );
  if (user) t = t.set('x-test-user', user);
  return t.send(body);
}

describe('PATCH /carriers/:id/trailers/:trailerId/carrier-fields — who passes (docs/38)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await boot();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('the carrier on his own carrier → 200, the service gets carrier, trailer, the parsed body and him', async () => {
    const res = await patch(app, 'carrier-x', CARRIER_X).expect(200);
    expect(res.body).toEqual({ id: TRAILER, carrierId: CARRIER_X, mats: true, matsCount: 4 });
    expect(service.updateCarrierFields).toHaveBeenCalledWith(
      CARRIER_X,
      TRAILER,
      { mats: true, matsCount: 4 },
      expect.objectContaining({ sub: 'carrier-x', role: 'przewoznik' }),
    );
  });

  it('«Nie»: unticked mats reach the service with matsCount null, whatever was sent', async () => {
    await patch(app, 'carrier-x', CARRIER_X, { mats: false, matsCount: 9 }).expect(200);
    expect(service.updateCarrierFields).toHaveBeenCalledWith(
      CARRIER_X,
      TRAILER,
      { mats: false, matsCount: null },
      expect.anything(),
    );
  });

  it('a carrier with the documents grant passes the same way (role right, not the grant)', async () => {
    await patch(app, 'carrier-x-granted', CARRIER_X).expect(200);
  });

  it('admin on any carrier → 200', async () => {
    await patch(app, 'admin', CARRIER_X).expect(200);
    await patch(app, 'admin', CARRIER_Y).expect(200);
    expect(service.updateCarrierFields).toHaveBeenCalledTimes(2);
  });

  it('a carrier on ANOTHER carrier → 403 (@CarrierOwns), the service is never reached', async () => {
    await patch(app, 'carrier-y', CARRIER_X).expect(403);
    expect(service.updateCarrierFields).not.toHaveBeenCalled();
  });

  it.each(['opiekun-x', 'opiekun-stored-grant', 'pracownik'])('%s → 403', async (user) => {
    await patch(app, user, CARRIER_X).expect(403);
    expect(service.updateCarrierFields).not.toHaveBeenCalled();
  });

  it('401 without a session', async () => {
    await patch(app, undefined, CARRIER_X).expect(401);
    expect(service.updateCarrierFields).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, unknown>]>([
    ['another trailer field', { mats: false, plateNumber: 'NA 1' }],
    ['belts next to mats', { mats: true, matsCount: 3, belts: true, beltsCount: 3 }],
    ['pendingFields', { mats: false, pendingFields: [] }],
    ['no mats answer', { matsCount: 4 }],
    ['null («not filled» again)', { mats: null }],
    ['ticked without a count', { mats: true }],
    ['ticked with 0', { mats: true, matsCount: 0 }],
  ])('400 on %s — nothing written', async (_label, body) => {
    await patch(app, 'carrier-x', CARRIER_X, body).expect(400);
    expect(service.updateCarrierFields).not.toHaveBeenCalled();
  });

  it('400 on a malformed carrier id', async () => {
    await patch(app, 'admin', 'not-a-uuid').expect(400);
    expect(service.updateCarrierFields).not.toHaveBeenCalled();
  });
});
