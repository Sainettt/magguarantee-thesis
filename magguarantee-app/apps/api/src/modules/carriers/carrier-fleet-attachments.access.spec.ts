// Who reaches the three carrier-scoped fleet uploads (docs/30 §3 row 10,
// docs/13 «Carriers»), over HTTP — and what the multipart parsing hands the
// service:
//
//   POST /carriers/:id/vehicles/:vehicleId/attachments   carrier_documents.add
//   POST /carriers/:id/trailers/:trailerId/attachments   carrier_documents.add
//   POST /carriers/:id/drivers/:driverId/attachments     carrier_documents.add
//
// Same chain as `carrier-documents.access.spec.ts`: the REAL
// `JwtAccessStrategy.validate` (B6 overrides), `PermissionsGuard`,
// `OpiekunOwnershipGuard` and `CarrierOwnershipGuard`; the service and Prisma
// are fakes. Ownership of the ENTITY (vehicle of `:id`) is the service's
// (carrier-fleet-attachments.service.spec.ts).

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
import { CarrierFleetAttachmentsController } from './carrier-fleet-attachments.controller';
import { CarrierFleetAttachmentsService } from './carrier-fleet-attachments.service';

const NOW = new Date('2026-10-30T09:00:00.000Z');
const CARRIER_X = '1b0c6a52-8c33-4f0e-9d7e-2b1a6f3c4d01';
const CARRIER_Y = '2c1d7b63-9d44-4a1f-8e8f-3c2b7a4d5e02';
const ENTITY = '4e3f9d85-bf66-4c31-8a01-5e4d9c6f7a04';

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
  'carrier-granted': userRow('carrier-granted', 'przewoznik', {
    extraPermissions: ['carrier_documents.read', 'carrier_documents.add'],
  }),
  'carrier-read-only': userRow('carrier-read-only', 'przewoznik', {
    extraPermissions: ['carrier_documents.read'],
  }),
  'carrier-plain': userRow('carrier-plain', 'przewoznik'),
  admin: userRow('admin', 'admin'),
  'opiekun-own': userRow('opiekun-own', 'opiekun'),
  'opiekun-other': userRow('opiekun-other', 'opiekun'),
  pracownik: userRow('pracownik', 'pracownik'),
};

const CARRIERS = [
  { id: CARRIER_X, userIds: ['carrier-granted', 'carrier-read-only', 'carrier-plain'], opiekunId: 'opiekun-own' },
  { id: CARRIER_Y, userIds: ['someone-else'], opiekunId: 'opiekun-other' },
];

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
        return row ? { id: row.id, opiekunId: row.opiekunId } : null;
      }),
    },
  },
};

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

const fleetFiles = {
  uploadToVehicle: jest.fn(async () => ({ id: 'att-v', status: 'pending' })),
  uploadToTrailer: jest.fn(async () => ({ id: 'att-t', status: 'pending' })),
  uploadToDriver: jest.fn(async () => ({ id: 'att-d', status: 'pending' })),
};

async function boot(): Promise<INestApplication> {
  Logger.overrideLogger(false);
  const moduleRef = await Test.createTestingModule({
    controllers: [CarrierFleetAttachmentsController],
    providers: [
      { provide: CarrierFleetAttachmentsService, useValue: fleetFiles },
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

/**
 * Per kind: the category, the service method, the text parts of a valid
 * upload and the body the service gets — a vehicle file has no `expiresAt`
 * since 2026-11-12, a certyfikat XL none since 2026-11-23 (its schema still
 * answers `expiresAt: null`).
 */
const KINDS = {
  vehicles: { category: 'gps', method: 'uploadToVehicle', parts: { category: 'gps' }, parsed: { category: 'gps' } },
  trailers: {
    category: 'cert_xl',
    method: 'uploadToTrailer',
    parts: { category: 'cert_xl' },
    parsed: { category: 'cert_xl', expiresAt: null },
  },
  drivers: {
    category: 'adr',
    method: 'uploadToDriver',
    parts: { category: 'adr', expiresAt: '2027-03-31' },
    parsed: { category: 'adr', expiresAt: '2027-03-31' },
  },
} as const;
type KindPath = keyof typeof KINDS;
const PATHS = Object.keys(KINDS) as KindPath[];
/** The kinds whose files carry a date (the driver ADR only since 2026-11-23). */
const DATED_PATHS: KindPath[] = ['drivers'];

function upload(
  app: INestApplication,
  path: KindPath,
  user: string | undefined,
  carrierId: string,
  parts: Record<string, string> = KINDS[path].parts,
): request.Test {
  let t = request(app.getHttpServer()).post(`/api/v1/carriers/${carrierId}/${path}/${ENTITY}/attachments`);
  if (user) t = t.set('x-test-user', user);
  for (const [k, v] of Object.entries(parts)) t = t.field(k, v);
  return t.attach('file', Buffer.from('%PDF-1.4'), { filename: 'skan.pdf', contentType: 'application/pdf' });
}

function noServiceCalls(): void {
  for (const fn of Object.values(fleetFiles)) expect(fn).not.toHaveBeenCalled();
}

describe('carrier-scoped fleet uploads — access over HTTP (docs/30 §3 row 10)', () => {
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

  it.each(PATHS.flatMap((p) => ['carrier-granted', 'admin', 'opiekun-own'].map((u) => [p, u] as const)))(
    '%s as %s on carrier X → 201',
    async (path, user) => {
      await upload(app, path, user, CARRIER_X).expect(201);
    },
  );

  it.each(PATHS)('%s: the multipart parts reach the service parsed (caller, ids, body, file)', async (path) => {
    const res = await upload(app, path, 'carrier-granted', CARRIER_X).expect(201);

    expect(res.body).toMatchObject({ status: 'pending' });
    const method = fleetFiles[KINDS[path].method];
    expect(method).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'carrier-granted', role: 'przewoznik' }),
      CARRIER_X,
      ENTITY,
      KINDS[path].parsed,
      expect.objectContaining({ originalname: 'skan.pdf', mimetype: 'application/pdf' }),
    );
  });

  // 2026-11-23 — certyfikat XL has no expiry: the generic rule of the upload
  // schema refuses a date (422, never reaches the service); an empty part is
  // «no date».
  it('trailers: a date → 422 DOCUMENT_EXPIRY_NOT_ALLOWED, service not reached', async () => {
    const res = await upload(app, 'trailers', 'opiekun-own', CARRIER_X, {
      category: 'cert_xl',
      expiresAt: '2027-03-31',
    }).expect(422);

    expect(res.body.extensions).toEqual({ code: 'DOCUMENT_EXPIRY_NOT_ALLOWED' });
    noServiceCalls();
  });

  it('trailers: an empty expiresAt part is «no date» → 201, the service gets expiresAt null', async () => {
    await upload(app, 'trailers', 'admin', CARRIER_X, { category: 'cert_xl', expiresAt: '' }).expect(201);

    expect(fleetFiles.uploadToTrailer).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'admin' }),
      CARRIER_X,
      ENTITY,
      { category: 'cert_xl', expiresAt: null },
      expect.objectContaining({ originalname: 'skan.pdf' }),
    );
  });

  // 2026-11-12 — umowa GPS / porozumienie have no expiry. A tab opened before
  // the release still sends `expiresAt` with the file: the upload goes through
  // (201, never 400 / 422) and the service gets the category alone.
  it.each([
    ['a valid date', '2027-03-31'],
    ['a malformed date', '31.03.2027'],
    ['an empty part', ''],
  ])('vehicles: a legacy expiresAt part (%s) is ignored — 201, the service gets { category } only', async (_label, value) => {
    await upload(app, 'vehicles', 'opiekun-own', CARRIER_X, { category: 'agreement', expiresAt: value }).expect(201);

    expect(fleetFiles.uploadToVehicle).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'opiekun-own' }),
      CARRIER_X,
      ENTITY,
      { category: 'agreement' },
      expect.objectContaining({ originalname: 'skan.pdf' }),
    );
  });

  it('vehicles: other unknown parts are still refused (strict) → 400', async () => {
    await upload(app, 'vehicles', 'admin', CARRIER_X, { category: 'gps', status: 'approved' }).expect(400);
    noServiceCalls();
  });

  it.each(
    PATHS.flatMap((p) =>
      (
        [
          ['carrier-granted', CARRIER_Y],
          ['opiekun-other', CARRIER_X],
        ] as const
      ).map(([u, c]) => [p, u, c] as const),
    ),
  )('%s as %s on a carrier that is not his (%s) → 403, the service is never reached', async (path, user, carrierId) => {
    await upload(app, path, user, carrierId).expect(403);
    noServiceCalls();
  });

  it.each(PATHS)('%s as opiekun-other on HIS carrier Y → 201', async (path) => {
    await upload(app, path, 'opiekun-other', CARRIER_Y).expect(201);
  });

  it.each(PATHS.flatMap((p) => ['carrier-plain', 'carrier-read-only', 'pracownik'].map((u) => [p, u] as const)))(
    '%s as %s (no carrier_documents.add) → 403',
    async (path, user) => {
      await upload(app, path, user, CARRIER_X).expect(403);
      noServiceCalls();
    },
  );

  it.each(PATHS)('%s without a session → 401', async (path) => {
    await upload(app, path, undefined, CARRIER_X).expect(401);
  });

  it.each(DATED_PATHS)('%s without the date → 422 DOCUMENT_EXPIRY_REQUIRED, service not reached', async (path) => {
    const res = await upload(app, path, 'carrier-granted', CARRIER_X, { category: KINDS[path].category }).expect(422);

    expect(res.body.extensions).toEqual({ code: 'DOCUMENT_EXPIRY_REQUIRED' });
    noServiceCalls();
  });

  it('a category of another kind → 400', async () => {
    await upload(app, 'vehicles', 'admin', CARRIER_X, { category: 'adr' }).expect(400);
    await upload(app, 'vehicles', 'admin', CARRIER_X, { category: 'adr', expiresAt: '2027-03-31' }).expect(400);
    noServiceCalls();
  });

  it('a non-uuid entity id → 400', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/carriers/${CARRIER_X}/drivers/42/attachments`)
      .set('x-test-user', 'admin')
      .field('category', 'adr')
      .field('expiresAt', '2027-03-31')
      .attach('file', Buffer.from('%PDF-1.4'), { filename: 'adr.pdf', contentType: 'application/pdf' })
      .expect(400);
    noServiceCalls();
  });
});
