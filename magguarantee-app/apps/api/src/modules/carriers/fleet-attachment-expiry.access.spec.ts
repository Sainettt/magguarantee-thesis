// Who may change the expiry of an ALREADY uploaded fleet file (customer
// decision 2026-11-03, docs/30 §6 «Доработка (2026-11-03)»; docs/13), over
// HTTP:
//
//   PATCH /vehicles/:id/attachments/:attachmentId   carrier_documents.edit_expiry
//   PATCH /trailers/:id/attachments/:attachmentId   carrier_documents.edit_expiry
//   PATCH /drivers/:id/attachments/:attachmentId    carrier_documents.edit_expiry
//
// admin only — opiekun (even on his own carrier), pracownik and przewoznik get
// 403, and a stored `.edit_expiry` override is inert (not grantable). Same
// chain as `carrier-documents.access.spec.ts`: the REAL
// `JwtAccessStrategy.validate` (B6 overrides), the REAL `PermissionsGuard`
// (APP_GUARD) and the controllers' REAL `OpiekunOwnershipGuard` /
// `CarrierOwnershipGuard`; the services and Prisma are fakes. The opiekun here
// DOES look after the entity's carrier: the control case (GET of the entity's
// attachment list, `<entity>.read`) passes, so the 403 on PATCH is the
// permission, not ownership. (Deleting that file is a different right,
// `carrier_documents.delete`, which the same opiekun holds — customer
// decision 2026-11-12, reverting 2026-11-04; the full matrix is
// `fleet-attachment-delete.access.spec.ts`.) Setting a date
// together with a NEW file (the `<field>ExpiresAt` parts of POST / PATCH
// /trailers|drivers) is not affected. The services are fakes here, so this is
// about WHO passes the gate only: for a vehicle file the real service answers
// an admin's date with 422 `DOCUMENT_EXPIRY_NOT_ALLOWED` (umowa GPS /
// porozumienie have no expiry since 2026-11-12 — `vehicles.service.spec.ts`).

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
import { DriversController } from '../drivers/drivers.controller';
import { DriversService } from '../drivers/drivers.service';
import { PrismaService } from '../prisma/prisma.service';
import { TrailersController } from '../trailers/trailers.controller';
import { TrailersService } from '../trailers/trailers.service';
import type { UserRow } from '../users/users.repository';
import type { UsersService } from '../users/users.service';
import { VehicleDailyKmService } from '../vehicles/vehicle-daily-km.service';
import { VehiclesController } from '../vehicles/vehicles.controller';
import { VehiclesService } from '../vehicles/vehicles.service';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';

const NOW = new Date('2026-11-03T09:00:00.000Z');
const CARRIER_X = '1b0c6a52-8c33-4f0e-9d7e-2b1a6f3c4d01';
const CARRIER_Y = '2c1d7b63-9d44-4a1f-8e8f-3c2b7a4d5e02';
/** The vehicle / trailer / driver of carrier X (one id, every table). */
const ENTITY_X = '4e3f9d85-bf66-4c31-8a01-5e4d9c6f7a04';
/** … of carrier Y. */
const ENTITY_Y = '5f4a0e96-c077-4d42-9b12-6f5e0d7a8b05';
const ATTACHMENT = '3d2e8c74-ae55-4b20-9f90-4d3c8b5e6f03';
const DATE = '2028-01-31';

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
  'opiekun-own': userRow('opiekun-own', 'opiekun'),
  'opiekun-other': userRow('opiekun-other', 'opiekun'),
  // `.edit_expiry` stored by hand — inert: GRANTABLE_EXTRA has no opiekun entry.
  'opiekun-stored-edit-expiry': userRow('opiekun-stored-edit-expiry', 'opiekun', {
    extraPermissions: ['carrier_documents.edit_expiry'],
  }),
  pracownik: userRow('pracownik', 'pracownik'),
  'carrier-plain': userRow('carrier-plain', 'przewoznik'),
  // The B6 grant plus a hand-stored `.edit_expiry` — the latter is inert.
  'carrier-granted': userRow('carrier-granted', 'przewoznik', {
    extraPermissions: ['carrier_documents.read', 'carrier_documents.add', 'carrier_documents.edit_expiry'],
  }),
};

/** Carrier rows: X belongs to the carrier users and is looked after by both "own" opiekuni. */
const CARRIERS = [
  {
    id: CARRIER_X,
    userIds: ['carrier-plain', 'carrier-granted'],
    opiekunIds: ['opiekun-own', 'opiekun-stored-edit-expiry'],
  },
  { id: CARRIER_Y, userIds: ['someone-else'], opiekunIds: ['opiekun-other'] },
];

const ENTITY_CARRIER: Record<string, string> = { [ENTITY_X]: CARRIER_X, [ENTITY_Y]: CARRIER_Y };

/** Who is calling — read by the fake carrier row (opiekun ownership). */
let currentUserId = '';

/** `OpiekunOwnershipGuard` resolves vehicle / trailer / driver → `carrierId`. */
const entityLookup = jest.fn(async (args: { where: { id: string } }) => {
  const carrierId = ENTITY_CARRIER[args.where.id];
  return carrierId === undefined ? null : { carrierId };
});

const fakePrisma = {
  client: {
    carrier: {
      findFirst: jest.fn(async (args: { where: { id?: string; userId?: string } }) => {
        const { id, userId } = args.where;
        if (userId !== undefined) {
          const own = CARRIERS.find((c) => c.userIds.includes(userId));
          return own ? { id: own.id } : null;
        }
        const row = CARRIERS.find((c) => c.id === id);
        if (row === undefined) return null;
        // A real row has ONE opiekun; this fake lets two test opiekuni look after X.
        const opiekunId = row.opiekunIds.includes(currentUserId) ? currentUserId : row.opiekunIds[0];
        return { id: row.id, opiekunId };
      }),
    },
    vehicle: { findFirst: entityLookup },
    trailer: { findFirst: entityLookup },
    driver: { findFirst: entityLookup },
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
    currentUserId = row.id;
    req.user = await this.strategy.validate({ sub: row.id, role: row.role });
    return true;
  }
}

interface FleetServiceFake {
  updateAttachmentExpiry: jest.Mock;
  deleteAttachment: jest.Mock;
  listAttachments: jest.Mock;
}

function fleetService(): FleetServiceFake {
  return {
    updateAttachmentExpiry: jest.fn(async (entityId: string, attachmentId: string, expiresAt: string | null) => ({
      id: attachmentId,
      entityId,
      expiresAt,
    })),
    deleteAttachment: jest.fn(async () => undefined),
    listAttachments: jest.fn(async (entityId: string) => [{ id: ATTACHMENT, entityId }]),
  };
}

const SERVICES: Record<'vehicles' | 'trailers' | 'drivers', FleetServiceFake> = {
  vehicles: fleetService(),
  trailers: fleetService(),
  drivers: fleetService(),
};
type FleetPath = keyof typeof SERVICES;
const PATHS: FleetPath[] = ['vehicles', 'trailers', 'drivers'];

async function boot(): Promise<INestApplication> {
  Logger.overrideLogger(false);
  const moduleRef = await Test.createTestingModule({
    controllers: [VehiclesController, TrailersController, DriversController],
    providers: [
      { provide: VehiclesService, useValue: SERVICES.vehicles },
      { provide: VehicleDailyKmService, useValue: {} },
      { provide: TrailersService, useValue: SERVICES.trailers },
      { provide: DriversService, useValue: SERVICES.drivers },
      { provide: DataFillModeService, useValue: fakeDataFillMode() },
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

/** `PATCH /<path>/:id/attachments/:attachmentId` `{ expiresAt }`. */
function patchExpiry(
  app: INestApplication,
  path: FleetPath,
  user: string | undefined,
  entityId: string,
): request.Test {
  let t = request(app.getHttpServer()).patch(`/api/v1/${path}/${entityId}/attachments/${ATTACHMENT}`);
  if (user) t = t.set('x-test-user', user);
  return t.send({ expiresAt: DATE });
}

function noExpiryCalls(): void {
  for (const service of Object.values(SERVICES)) {
    expect(service.updateAttachmentExpiry).not.toHaveBeenCalled();
  }
}

const REFUSED_USERS = [
  'opiekun-other',
  'opiekun-stored-edit-expiry',
  'pracownik',
  'carrier-plain',
  'carrier-granted',
] as const;

describe('fleet attachment expiry — admin only over HTTP (carrier_documents.edit_expiry, 2026-11-03)', () => {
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

  it.each(PATHS)('%s: admin on any carrier → 200, the service gets entity, attachment and date', async (path) => {
    const res = await patchExpiry(app, path, 'admin', ENTITY_X).expect(200);
    expect(res.body).toEqual({ id: ATTACHMENT, entityId: ENTITY_X, expiresAt: DATE });
    expect(SERVICES[path].updateAttachmentExpiry).toHaveBeenCalledWith(ENTITY_X, ATTACHMENT, DATE);

    await patchExpiry(app, path, 'admin', ENTITY_Y).expect(200);
    expect(SERVICES[path].updateAttachmentExpiry).toHaveBeenCalledTimes(2);
  });

  it.each(PATHS)('%s: opiekun on his OWN carrier → 403, the service is never reached', async (path) => {
    await patchExpiry(app, path, 'opiekun-own', ENTITY_X).expect(403);

    noExpiryCalls();
  });

  it.each(PATHS)('%s: control — the same opiekun lists its attachments → 200 (ownership passes)', async (path) => {
    await request(app.getHttpServer())
      .get(`/api/v1/${path}/${ENTITY_X}/attachments`)
      .set('x-test-user', 'opiekun-own')
      .expect(200);

    expect(SERVICES[path].listAttachments).toHaveBeenCalledWith(ENTITY_X);
  });

  it.each(PATHS)(
    '%s: the same opiekun may delete that attachment (carrier_documents.delete, 2026-11-12) → 204, expiry untouched',
    async (path) => {
      await request(app.getHttpServer())
        .delete(`/api/v1/${path}/${ENTITY_X}/attachments/${ATTACHMENT}`)
        .set('x-test-user', 'opiekun-own')
        .expect(204);

      expect(SERVICES[path].deleteAttachment).toHaveBeenCalledWith(ENTITY_X, ATTACHMENT);
      noExpiryCalls();
    },
  );

  it.each(PATHS.flatMap((path) => REFUSED_USERS.map((user) => [path, user] as const)))(
    '%s as %s → 403',
    async (path, user) => {
      await patchExpiry(app, path, user, ENTITY_X).expect(403);

      noExpiryCalls();
    },
  );

  it.each(PATHS)('%s: 401 without a session', async (path) => {
    await patchExpiry(app, path, undefined, ENTITY_X).expect(401);

    noExpiryCalls();
  });
});
