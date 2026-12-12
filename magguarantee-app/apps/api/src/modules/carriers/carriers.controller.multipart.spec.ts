// POST /carriers and PATCH /carriers/:id as multipart (docs/30 §5, docs/14
// §19.2), over HTTP: the text parts are coerced and validated by the shared
// schemas, the three file fields are collected (one file each, MIME / size
// checked) and handed to the service; the role gate is `carriers.write`
// (admin / opiekun — never a przewoznik). The service is a fake: the document
// rules themselves are covered in carriers.service.spec.ts.

import 'reflect-metadata';

import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { CarrierDocumentsService } from './carrier-documents.service';
import { CarriersController } from './carriers.controller';
import { CarriersService } from './carriers.service';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';

const CARRIER = '1b0c6a52-8c33-4f0e-9d7e-2b1a6f3c4d01';
const OPIEKUN = '5e4f9d85-bf66-4c31-8aa1-5e4d9c6f7a04';

const USERS: Record<string, AuthUser> = {
  admin: makeAuthUser('admin', { sub: 'u-admin' }),
  opiekun: makeAuthUser('opiekun', { sub: OPIEKUN }),
  przewoznik: makeAuthUser('przewoznik', { sub: 'u-carrier' }),
};

/** Stand-in for the global JwtAuthGuard: `x-test-user` picks the caller. */
@Injectable()
class HeaderJwtGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; user?: unknown }>();
    const user = USERS[req.headers['x-test-user'] ?? ''];
    if (!user) throw new UnauthorizedException();
    req.user = user;
    return true;
  }
}

type Files = Record<string, { originalname: string }>;

const carriersService = {
  create: jest.fn(async (_user: unknown, dto: Record<string, unknown>, _files: Files) => ({
    id: CARRIER,
    temporaryPassword: 'x',
    echo: dto,
  })),
  update: jest.fn(
    async (_user: unknown, id: string, dto: Record<string, unknown>, _files: Files) => ({
      id,
      echo: dto,
    }),
  ),
};

/** OpiekunOwnershipGuard reads the carrier's opiekun through Prisma. */
const fakePrisma = {
  client: {
    carrier: {
      findFirst: jest.fn(async () => ({ id: CARRIER, opiekunId: OPIEKUN })),
    },
  },
};

async function boot(): Promise<INestApplication> {
  Logger.overrideLogger(false);
  const moduleRef = await Test.createTestingModule({
    controllers: [CarriersController],
    providers: [
      { provide: CarriersService, useValue: carriersService },
      { provide: CarrierDocumentsService, useValue: {} },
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

const PDF = Buffer.from('%PDF-1.4');

/** A complete multipart create with the two mandatory files. */
function createRequest(
  app: INestApplication,
  user: string,
  registryKind: 'ceidg' | 'krs' | 'foreign' = 'krs',
): request.Test {
  return request(app.getHttpServer())
    .post('/api/v1/carriers')
    .set('x-test-user', user)
    .field('login', 'trans-pol')
    .field('email', 'biuro@trans-pol.pl')
    .field('name', 'Trans-Pol')
    .field('nip', '5250001009')
    .field('contactPerson', 'Jan Nowak')
    .field('phone', '+48600000000')
    .field('ordersEmail', 'zlecenia@trans-pol.pl')
    .field('accountEur', 'PL61109010140000071219812874')
    .field('insuranceValue', '300000')
    .field('paymentTerms', '45')
    .field('companyAddress', 'ul. Prosta 1')
    .field('opiekunId', OPIEKUN)
    .field('registryKind', registryKind)
    .field('insuranceExpiresAt', '2027-03-31')
    .attach('insurance', PDF, { filename: 'ocp.pdf', contentType: 'application/pdf' })
    .attach('registry', PDF, { filename: `${registryKind}.pdf`, contentType: 'application/pdf' });
}

const HRB = 'HRB 19445, Amtsgericht Frankfurt (Oder)';

describe('POST /carriers + PATCH /carriers/:id — multipart (docs/30 §5)', () => {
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

  it('create: coerces the text parts and hands the collected files to the service', async () => {
    const res = await createRequest(app, 'admin').expect(201);

    expect(res.body.echo).toMatchObject({
      registryKind: 'krs',
      insuranceExpiresAt: '2027-03-31',
      insuranceValue: 300000,
      paymentTerms: 45,
      cabotageDe: false,
    });
    const files = carriersService.create.mock.calls[0]![2];
    expect(Object.keys(files).sort()).toEqual(['insurance', 'registry']);
    expect(files.registry?.originalname).toBe('krs.pdf');
  });

  it('create: cabotageDe=true without its date → 422 DOCUMENT_EXPIRY_REQUIRED, service not reached', async () => {
    const res = await createRequest(app, 'admin').field('cabotageDe', 'true').expect(422);

    expect(res.body.extensions).toEqual({ code: 'DOCUMENT_EXPIRY_REQUIRED' });
    expect(carriersService.create).not.toHaveBeenCalled();
  });

  it('create: the removed insuranceExpiry column is refused (strict schema → 400)', async () => {
    await createRequest(app, 'admin').field('insuranceExpiry', '2027-01-01').expect(400);
    expect(carriersService.create).not.toHaveBeenCalled();
  });

  it('create: a disallowed file type → 422 before the service', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/carriers')
      .set('x-test-user', 'admin')
      .field('login', 'x1')
      .field('email', 'x@example.com')
      .field('name', 'X')
      .field('nip', '5250001009')
      .field('contactPerson', 'X')
      .field('phone', '1')
      .field('ordersEmail', 'x@example.com')
      .field('accountEur', 'PL1')
      .field('insuranceValue', '300000')
      .field('companyAddress', 'A')
      .field('opiekunId', OPIEKUN)
      .field('registryKind', 'ceidg')
      .field('insuranceExpiresAt', '2027-03-31')
      .attach('insurance', Buffer.from('MZ'), { filename: 'evil.exe', contentType: 'application/x-msdownload' })
      .expect(422);
    expect(carriersService.create).not.toHaveBeenCalled();
  });

  it('create: a przewoznik is refused (carriers.write) → 403', async () => {
    await createRequest(app, 'przewoznik').expect(403);
    expect(carriersService.create).not.toHaveBeenCalled();
  });

  it('create: 401 without a session', async () => {
    await request(app.getHttpServer()).post('/api/v1/carriers').expect(401);
  });

  it('update: multipart with a registry switch + file reaches the service', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/api/v1/carriers/${CARRIER}`)
      .set('x-test-user', 'opiekun')
      .field('registryKind', 'krs')
      .field('cabotageDe', 'false')
      .attach('registry', PDF, { filename: 'krs.pdf', contentType: 'application/pdf' })
      .expect(200);

    expect(res.body.echo).toEqual({ registryKind: 'krs', cabotageDe: false });
    const files = carriersService.update.mock.calls[0]![3];
    expect(Object.keys(files)).toEqual(['registry']);
  });

  it('update: a plain JSON body without files is still accepted (and keeps JSON null)', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/api/v1/carriers/${CARRIER}`)
      .set('x-test-user', 'admin')
      .send({ phone: '+48111111111', numberOfVehicle: null })
      .expect(200);

    expect(res.body.echo).toEqual({ phone: '+48111111111', numberOfVehicle: null });
    expect(carriersService.update.mock.calls[0]![3]).toEqual({});
  });

  it('update: a malformed boolean part → 400', async () => {
    await request(app.getHttpServer())
      .patch(`/api/v1/carriers/${CARRIER}`)
      .set('x-test-user', 'admin')
      .field('cabotageDe', 'yes')
      .expect(400);
  });

  it('update: a przewoznik → 403', async () => {
    await request(app.getHttpServer())
      .patch(`/api/v1/carriers/${CARRIER}`)
      .set('x-test-user', 'przewoznik')
      .send({ phone: '1' })
      .expect(403);
  });

  // ── docs/40 — the foreign register's text parts ──

  it('create foreign: registryCountry + registryDetails ride as text parts (trimmed) to the service', async () => {
    const res = await createRequest(app, 'admin', 'foreign')
      .field('registryCountry', 'DE')
      .field('registryDetails', ` ${HRB} `)
      .expect(201);
    expect(res.body.echo).toMatchObject({
      registryKind: 'foreign',
      registryCountry: 'DE',
      registryDetails: HRB,
    });
    expect(carriersService.create.mock.calls[0]![2].registry?.originalname).toBe('foreign.pdf');
  });

  it('create foreign without the details → 422 CARRIER_REGISTRY_DETAILS_REQUIRED, service not reached', async () => {
    const res = await createRequest(app, 'admin', 'foreign').field('registryCountry', 'DE').expect(422);
    expect(res.body.extensions).toEqual({ code: 'CARRIER_REGISTRY_DETAILS_REQUIRED' });
    expect(carriersService.create).not.toHaveBeenCalled();
  });

  it('create KRS with a country part → 422 CARRIER_REGISTRY_DETAILS_NOT_ALLOWED', async () => {
    const res = await createRequest(app, 'opiekun', 'krs').field('registryCountry', 'DE').expect(422);
    expect(res.body.extensions).toEqual({ code: 'CARRIER_REGISTRY_DETAILS_NOT_ALLOWED' });
    expect(carriersService.create).not.toHaveBeenCalled();
  });

  it('create foreign with PL → 400 (shape)', async () => {
    await createRequest(app, 'admin', 'foreign')
      .field('registryCountry', 'PL')
      .field('registryDetails', HRB)
      .expect(400);
    expect(carriersService.create).not.toHaveBeenCalled();
  });

  it('update: the details alone reach the service (the final-kind rule is the service’s)', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/api/v1/carriers/${CARRIER}`)
      .set('x-test-user', 'opiekun')
      .field('registryDetails', HRB)
      .expect(200);
    expect(res.body.echo).toEqual({ registryDetails: HRB });
  });

  it('a przewoznik cannot set the foreign register → 403', async () => {
    await request(app.getHttpServer())
      .patch(`/api/v1/carriers/${CARRIER}`)
      .set('x-test-user', 'przewoznik')
      .field('registryKind', 'foreign')
      .field('registryCountry', 'DE')
      .field('registryDetails', HRB)
      .expect(403);
    expect(carriersService.update).not.toHaveBeenCalled();
  });
});
