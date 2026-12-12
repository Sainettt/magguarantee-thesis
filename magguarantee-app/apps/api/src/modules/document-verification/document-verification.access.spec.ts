// Who reaches the five `/document-verification` routes (docs/30 §3 row 11,
// docs/13 «Document verification»), over HTTP:
//
//   GET  /document-verification                                carrier_documents.verify
//   GET  /document-verification/count                          carrier_documents.verify
//   GET  /document-verification/:kind/:attachmentId/download   carrier_documents.verify
//   POST /document-verification/:kind/:attachmentId/approve    carrier_documents.verify
//   POST /document-verification/:kind/:attachmentId/reject     carrier_documents.verify
//
// The chain is the production one from the user row on: the REAL
// `JwtAccessStrategy.validate` builds `req.user` (B6 overrides through
// `effectivePermissions`), then the REAL `PermissionsGuard`. The service is a
// fake. Also pinned here: the pipes (`:kind` / uuid → 400, short reason →
// 422 `DOCUMENT_REJECT_REASON_REQUIRED`, missing reason → 400), the 409 shape
// and the download headers.

import 'reflect-metadata';

import { Readable } from 'node:stream';

import {
  CanActivate,
  ConflictException,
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

import { DOCUMENT_NOT_PENDING, type Role } from '@magguarantee/shared';

import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import type { Env } from '../../config/env.schema';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { JwtAccessStrategy } from '../auth/strategies/jwt-access.strategy';
import type { UserRow } from '../users/users.repository';
import type { UsersService } from '../users/users.service';
import { DocumentVerificationController } from './document-verification.controller';
import { DocumentVerificationService } from './document-verification.service';

const NOW = new Date('2026-10-30T09:00:00.000Z');
const ATT = '3d2e8c74-ae55-4b20-9f90-4d3c8b5e6f03';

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
  pracownik: userRow('pracownik', 'pracownik'),
  'pracownik-lider': userRow('pracownik-lider', 'pracownik', { lider: true }),
  admin: userRow('admin', 'admin'),
  // A pracownik whose verify right was revoked (B6 denial).
  'pracownik-denied': userRow('pracownik-denied', 'pracownik', {
    deniedPermissions: ['carrier_documents.verify'],
  }),
  opiekun: userRow('opiekun', 'opiekun'),
  // A carrier with the full B6 grant AND a stored (inert) verify — still out.
  'carrier-granted': userRow('carrier-granted', 'przewoznik', {
    extraPermissions: ['carrier_documents.read', 'carrier_documents.add', 'carrier_documents.verify'],
  }),
  planista: userRow('planista', 'planista'),
  weryfikator: userRow('weryfikator', 'weryfikator'),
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

const verification = {
  list: jest.fn(async () => ({ items: [], total: 0 })),
  count: jest.fn(async () => ({ pending: 3 })),
  download: jest.fn(async () => ({
    object: { body: Readable.from([Buffer.from('%PDF')]), contentType: 'application/pdf', contentLength: 4 },
    fileName: 'umowa "GPS".pdf',
    mimeType: 'application/pdf',
    category: 'gps',
    carrierId: 'c-1',
  })),
  approve: jest.fn(async (_u: unknown, kind: string, attachmentId: string) => ({ kind, attachmentId, status: 'approved' })),
  reject: jest.fn(async (_u: unknown, kind: string, attachmentId: string, reason: string) => ({
    kind,
    attachmentId,
    status: 'rejected',
    rejectReason: reason,
  })),
};

async function boot(): Promise<INestApplication> {
  Logger.overrideLogger(false);
  const moduleRef = await Test.createTestingModule({
    controllers: [DocumentVerificationController],
    providers: [
      { provide: DocumentVerificationService, useValue: verification },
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

type Call = (app: INestApplication, user?: string) => request.Test;

function as(t: request.Test, user?: string): request.Test {
  return user ? t.set('x-test-user', user) : t;
}

const ROUTES: Record<'list' | 'count' | 'download' | 'approve' | 'reject', Call> = {
  list: (app, user) => as(request(app.getHttpServer()).get('/api/v1/document-verification'), user),
  count: (app, user) => as(request(app.getHttpServer()).get('/api/v1/document-verification/count'), user),
  download: (app, user) =>
    as(request(app.getHttpServer()).get(`/api/v1/document-verification/vehicle/${ATT}/download`), user),
  approve: (app, user) =>
    as(request(app.getHttpServer()).post(`/api/v1/document-verification/vehicle/${ATT}/approve`), user),
  reject: (app, user) =>
    as(request(app.getHttpServer()).post(`/api/v1/document-verification/driver/${ATT}/reject`), user).send({
      reason: '  Nieczytelny skan  ',
    }),
};

const ALL = Object.keys(ROUTES) as Array<keyof typeof ROUTES>;

describe('document verification — access over HTTP (docs/30 §3 row 11)', () => {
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

  it.each(ALL.flatMap((r) => ['pracownik', 'pracownik-lider', 'admin'].map((u) => [r, u] as const)))(
    '%s as %s → 200',
    async (route, user) => {
      await ROUTES[route](app, user).expect(200);
    },
  );

  it.each(
    ALL.flatMap((r) =>
      ['opiekun', 'carrier-granted', 'planista', 'weryfikator', 'pracownik-denied'].map((u) => [r, u] as const),
    ),
  )('%s as %s → 403, the service is never reached', async (route, user) => {
    await ROUTES[route](app, user).expect(403);
    for (const fn of Object.values(verification)) expect(fn).not.toHaveBeenCalled();
  });

  it.each(ALL)('%s without a session → 401', async (route) => {
    await ROUTES[route](app).expect(401);
  });

  it('list passes the filters; empty values count as absent', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/document-verification?carrierId=${ATT}&kind=trailer`)
      .set('x-test-user', 'pracownik')
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/document-verification?carrierId=&kind=')
      .set('x-test-user', 'pracownik')
      .expect(200);

    expect(verification.list).toHaveBeenNthCalledWith(1, { carrierId: ATT, kind: 'trailer' });
    expect(verification.list).toHaveBeenNthCalledWith(2, { carrierId: undefined, kind: undefined });
  });

  it('list with a bad filter → 400', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/document-verification?kind=company')
      .set('x-test-user', 'pracownik')
      .expect(400);
    expect(verification.list).not.toHaveBeenCalled();
  });

  it('count returns the pill number', async () => {
    const res = await ROUTES.count(app, 'pracownik').expect(200);
    expect(res.body).toEqual({ pending: 3 });
  });

  it('download streams with the per-entity headers (sanitised name)', async () => {
    const res = await ROUTES.download(app, 'pracownik').expect(200);

    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('inline; filename="umowa _GPS_.pdf"');
    expect(verification.download).toHaveBeenCalledWith('vehicle', ATT);
  });

  it.each(['company', 'vehicles', 'VEHICLE'])('unknown :kind %s → 400', async (kind) => {
    await request(app.getHttpServer())
      .post(`/api/v1/document-verification/${kind}/${ATT}/approve`)
      .set('x-test-user', 'pracownik')
      .expect(400);
    expect(verification.approve).not.toHaveBeenCalled();
  });

  it('non-uuid :attachmentId → 400', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/document-verification/carrier/123/download')
      .set('x-test-user', 'pracownik')
      .expect(400);
  });

  it('approve reaches the service with the caller, kind and id', async () => {
    const res = await ROUTES.approve(app, 'pracownik').expect(200);

    expect(res.body).toEqual({ kind: 'vehicle', attachmentId: ATT, status: 'approved' });
    expect(verification.approve).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'pracownik', role: 'pracownik' }),
      'vehicle',
      ATT,
    );
  });

  it('reject trims the reason before the service', async () => {
    await ROUTES.reject(app, 'admin').expect(200);

    expect(verification.reject).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'admin' }),
      'driver',
      ATT,
      'Nieczytelny skan',
    );
  });

  it.each(['', '  ', 'ab'])('reject with reason %j → 422 DOCUMENT_REJECT_REASON_REQUIRED', async (reason) => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/document-verification/carrier/${ATT}/reject`)
      .set('x-test-user', 'pracownik')
      .send({ reason })
      .expect(422);

    expect(res.body.extensions).toEqual({ code: 'DOCUMENT_REJECT_REASON_REQUIRED' });
    expect(verification.reject).not.toHaveBeenCalled();
  });

  it.each([{}, { reason: 7 }, { reason: 'x'.repeat(501) }])('reject with body %j → 400', async (body) => {
    await request(app.getHttpServer())
      .post(`/api/v1/document-verification/carrier/${ATT}/reject`)
      .set('x-test-user', 'pracownik')
      .send(body)
      .expect(400);
    expect(verification.reject).not.toHaveBeenCalled();
  });

  it('a decided file → 409 with extensions.code DOCUMENT_NOT_PENDING', async () => {
    verification.approve.mockRejectedValueOnce(
      new ConflictException({
        code: DOCUMENT_NOT_PENDING,
        message: 'Ten plik został już rozpatrzony.',
        extensions: { code: DOCUMENT_NOT_PENDING, status: 'approved' },
      }),
    );

    const res = await ROUTES.approve(app, 'pracownik').expect(409);

    expect(res.body.extensions).toEqual({ code: DOCUMENT_NOT_PENDING, status: 'approved' });
  });
});
