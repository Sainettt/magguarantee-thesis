// docs/42 stage 2 (docs/14 §27.12, §27.13) — «Moja firma», `GET /carriers/me`.
//
//   GET /carriers/me   carriers.read_own (przewoznik role right, never granted
//                      per user) — the caller's OWN carrier from the session
//
// HTTP layer: the REAL `JwtAccessStrategy.validate` builds `req.user` (B6
// overrides included), the REAL `PermissionsGuard`, `OpiekunOwnershipGuard`
// (class-level, no metadata on this route), `CarriersService` and the global
// `ProblemDetailsFilter`; only the repository is a fake. Then the repository's
// narrow `select` and the DTO mapping (opiekun `null` cases, excluded fields).

import 'reflect-metadata';

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { MyCarrierDtoSchema } from '@magguarantee/shared';

import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { Env } from '../../config/env.schema';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import type { PasswordService } from '../auth/password.service';
import { JwtAccessStrategy } from '../auth/strategies/jwt-access.strategy';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';
import type { VehicleGpsLinkService } from '../gps-devices/vehicle-gps-link.service';
import { PrismaService } from '../prisma/prisma.service';
import type { UserRow, UsersRepository } from '../users/users.repository';
import type { UsersService } from '../users/users.service';
import type { CarrierAttachmentsService } from './carrier-attachments.service';
import { CarrierDocumentsService } from './carrier-documents.service';
import { CarriersController } from './carriers.controller';
import {
  CarriersRepository,
  type CarrierOwnProfileRow,
} from './carriers.repository';
import { CarriersService } from './carriers.service';

const NOW = new Date('2026-12-10T09:00:00.000Z');
const CARRIER_ID = '1b0c6a52-8c33-4f0e-9d7e-2b1a6f3c4d01';

/** Exactly the «Moja firma» keys (docs/14 §27.12) — nothing more. */
const MY_CARRIER_KEYS = [
  'accountEur',
  'accountPln',
  'company',
  'companyAddress',
  'contactPerson',
  'email',
  'fleet',
  'insuranceValue',
  'name',
  'nip',
  'opiekun',
  'ordersEmail',
  'pendingFields',
  'pendingFleet',
  'phone',
  'registryCountry',
  'registryDetails',
  'registryKind',
  'vatId',
];

function userRow(id: string, over: Partial<UserRow>): UserRow {
  return {
    id,
    login: id,
    email: `${id}@example.com`,
    passwordHash: 'hash',
    role: 'przewoznik',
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
  przewoznik: userRow('przewoznik', {}),
  // A przewoznik account without a live carrier (mis-provisioned).
  'przewoznik-orphan': userRow('przewoznik-orphan', {}),
  // An admin revoked «Moja firma» for him (B6 denial).
  'przewoznik-revoked': userRow('przewoznik-revoked', { deniedPermissions: ['carriers.read_own'] }),
  admin: userRow('admin', { role: 'admin' }),
  opiekun: userRow('opiekun', { role: 'opiekun' }),
  pracownik: userRow('pracownik', { role: 'pracownik' }),
  // `carriers.read_own` stored by hand — inert, never grantable.
  'planista-stored': userRow('planista-stored', { role: 'planista', extraPermissions: ['carriers.read_own'] }),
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

function profile(over: Partial<CarrierOwnProfileRow> = {}): CarrierOwnProfileRow {
  return {
    company: 'Trans-Pol Sp. z o.o.',
    name: 'Trans-Pol',
    email: 'biuro@trans-pol.pl',
    nip: '5250001009',
    vatId: 'PL5250001009',
    companyAddress: 'ul. Długa 1, 00-001 Warszawa',
    registryKind: 'krs',
    registryCountry: null,
    registryDetails: null,
    contactPerson: 'Jan Nowak',
    phone: '+48600000000',
    ordersEmail: 'zlecenia@trans-pol.pl',
    accountEur: 'PL61109010140000071219812874',
    accountPln: null,
    insuranceValue: 300_000,
    fleet: { vehicles: 3, trailers: 2, drivers: 4 },
    pendingFields: ['accountEur'],
    pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 },
    opiekun: { name: 'Anna Opiekun', email: 'anna@example.com', active: true, deletedAt: null },
    ...over,
  };
}

const repo = {
  findIdByUserId: jest.fn(async (userId: string) => (userId === 'przewoznik' ? CARRIER_ID : null)),
  findOwnProfile: jest.fn(async (id: string) => (id === CARRIER_ID ? profile() : null)),
  findById: jest.fn(async () => null),
  findArchivedById: jest.fn(async () => null),
};

async function boot(): Promise<INestApplication> {
  Logger.overrideLogger(false);
  const service = new CarriersService(
    repo as unknown as CarriersRepository,
    {} as UsersRepository,
    {} as PasswordService,
    {} as CarrierAttachmentsService,
    {} as VehicleGpsLinkService,
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [CarriersController],
    providers: [
      { provide: CarriersService, useValue: service },
      { provide: CarrierDocumentsService, useValue: {} },
      { provide: DataFillModeService, useValue: fakeDataFillMode() },
      { provide: PrismaService, useValue: { client: {} } },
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

describe('GET /carriers/me — «Moja firma» over HTTP (docs/42 stage 2)', () => {
  let app: INestApplication;
  const me = (user: string | null) => {
    const req = request(app.getHttpServer()).get('/api/v1/carriers/me');
    return user ? req.set('x-test-user', user) : req;
  };

  beforeAll(async () => {
    app = await boot();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => jest.clearAllMocks());

  it('przewoznik → 200, his own carrier resolved from the session, the narrow DTO', async () => {
    const res = await me('przewoznik').expect(200);
    expect(repo.findIdByUserId).toHaveBeenCalledWith('przewoznik');
    expect(repo.findOwnProfile).toHaveBeenCalledWith(CARRIER_ID);
    // Never routed to `:id` (that one validates a UUID and reads `findById`).
    expect(repo.findById).not.toHaveBeenCalled();
    expect(Object.keys(res.body).sort()).toEqual(MY_CARRIER_KEYS);
    expect(MyCarrierDtoSchema.safeParse(res.body).success).toBe(true);
    expect(res.body).toMatchObject({
      company: 'Trans-Pol Sp. z o.o.',
      fleet: { vehicles: 3, trailers: 2, drivers: 4 },
      pendingFields: ['accountEur'],
      pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 },
      opiekun: { name: 'Anna Opiekun', email: 'anna@example.com' },
    });
  });

  it('no token → 401', async () => {
    await me(null).expect(401);
  });

  it.each(['admin', 'opiekun', 'pracownik', 'planista-stored', 'przewoznik-revoked'])(
    '%s → 403 (no carriers.read_own — not admin, stored grants inert, the B6 denial takes it away)',
    async (user) => {
      await me(user).expect(403);
      expect(repo.findOwnProfile).not.toHaveBeenCalled();
    },
  );

  it('a przewoznik without a live carrier → 403, like every other carrier route', async () => {
    const res = await me('przewoznik-orphan').expect(403);
    expect(res.body.detail).toBe('Brak profilu przewoźnika');
    expect(repo.findOwnProfile).not.toHaveBeenCalled();
  });
});

describe('CarriersService.getMine — mapping (docs/14 §27.12, §27.13)', () => {
  const CARRIER = makeAuthUser('przewoznik', { sub: 'przewoznik' });

  function serviceOver(row: CarrierOwnProfileRow | null) {
    const carriers = {
      findIdByUserId: jest.fn(async () => CARRIER_ID),
      findOwnProfile: jest.fn(async () => row),
    } as unknown as CarriersRepository;
    return new CarriersService(
      carriers,
      {} as UsersRepository,
      {} as PasswordService,
      {} as CarrierAttachmentsService,
      {} as VehicleGpsLinkService,
    );
  }

  it('excluded fields are absent: no id / login / paymentTerms / numberOfVehicle / cabotageDe / onboarding / missingDocuments / archive', async () => {
    const out = await serviceOver(profile()).getMine(CARRIER);
    expect(Object.keys(out).sort()).toEqual(MY_CARRIER_KEYS);
    for (const key of [
      'id',
      'userId',
      'login',
      'active',
      'paymentTerms',
      'numberOfVehicle',
      'cabotageDe',
      'onboarding',
      'missingDocuments',
      'opiekunId',
      'archivedAt',
      'archivedBy',
      'archiveReason',
      'createdAt',
      'updatedAt',
    ]) {
      expect(out).not.toHaveProperty(key);
    }
    // The opiekun mini carries name + e-mail only.
    expect(Object.keys(out.opiekun ?? {}).sort()).toEqual(['email', 'name']);
  });

  it.each([
    ['deactivated', { name: 'Anna', email: 'anna@example.com', active: false, deletedAt: null }],
    ['soft-deleted', { name: 'Anna', email: 'anna@example.com', active: true, deletedAt: NOW }],
    ['missing', null],
  ] as const)('opiekun %s → null, no fallback address (Y6)', async (_label, opiekun) => {
    const out = await serviceOver(profile({ opiekun })).getMine(CARRIER);
    expect(out.opiekun).toBeNull();
  });

  it('an opiekun without a name keeps the e-mail (name null)', async () => {
    const out = await serviceOver(
      profile({ opiekun: { name: null, email: 'op@example.com', active: true, deletedAt: null } }),
    ).getMine(CARRIER);
    expect(out.opiekun).toEqual({ name: null, email: 'op@example.com' });
  });

  it('a non-przewoznik caller is refused before any read (defence in depth)', async () => {
    const svc = serviceOver(profile());
    await expect(svc.getMine(makeAuthUser('admin'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an archived / missing carrier row → 403 «Brak profilu przewoźnika»', async () => {
    await expect(serviceOver(null).getMine(CARRIER)).rejects.toThrow('Brak profilu przewoźnika');
  });
});

describe('CarriersRepository.findOwnProfile — the narrow read', () => {
  function repoOver(raw: unknown): { repo: CarriersRepository; findFirst: jest.Mock } {
    const findFirst = jest.fn(async () => raw);
    const prisma = { tx: { carrier: { findFirst } } } as unknown as PrismaService;
    return { repo: new CarriersRepository(prisma), findFirst };
  }

  const RAW = {
    company: null,
    nip: '5250001009',
    vatId: null,
    companyAddress: 'ul. Długa 1',
    registryKind: 'foreign',
    registryCountry: 'DE',
    registryDetails: 'Handelsregister HRB 1',
    contactPerson: 'Jan',
    phone: '+48600000000',
    ordersEmail: 'z@example.com',
    accountEur: 'DE00',
    accountPln: 'PL00',
    insuranceValue: { toNumber: () => 250_000.5 },
    pendingFields: [],
    user: { name: 'Trans-Pol', email: 'biuro@example.com' },
    opiekun: { name: 'Anna', email: 'anna@example.com', active: true, deletedAt: null },
    vehicles: [{ id: 'v-1' }],
    trailers: [],
    drivers: [{ id: 'd-1' }, { id: 'd-2' }],
    _count: { vehicles: 5, trailers: 1, drivers: 6 },
  };

  it('reads a LIVE carrier by id, selects no credential / internal column', async () => {
    const { repo, findFirst } = repoOver(RAW);
    await repo.findOwnProfile(CARRIER_ID);
    const args = (findFirst.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(args.where).toEqual({ id: CARRIER_ID, deletedAt: null });
    const select = args.select as Record<string, unknown>;
    for (const hidden of ['paymentTerms', 'numberOfVehicle', 'cabotageDe', 'opiekunId', 'userId', 'id']) {
      expect(select).not.toHaveProperty(hidden);
    }
    expect(select.user).toEqual({ select: { name: true, email: true } });
    expect(select.opiekun).toEqual({ select: { name: true, email: true, active: true, deletedAt: true } });
  });

  it('fleet = live records the «Flota» tab lists (active or not); pendingFleet = active live ones with marks', async () => {
    const { repo, findFirst } = repoOver(RAW);
    const row = await repo.findOwnProfile(CARRIER_ID);
    const select = (findFirst.mock.calls[0] as unknown as [{ select: Record<string, unknown> }])[0].select;
    expect(select._count).toEqual({
      select: {
        vehicles: { where: { deletedAt: null } },
        trailers: { where: { deletedAt: null } },
        drivers: { where: { deletedAt: null } },
      },
    });
    expect(select.vehicles).toEqual({
      where: { active: true, deletedAt: null, pendingFields: { isEmpty: false } },
      select: { id: true },
    });
    expect(row).toMatchObject({
      name: 'Trans-Pol',
      email: 'biuro@example.com',
      insuranceValue: 250_000.5,
      registryKind: 'foreign',
      registryCountry: 'DE',
      fleet: { vehicles: 5, trailers: 1, drivers: 6 },
      pendingFleet: { vehicles: 1, trailers: 0, drivers: 2 },
    });
  });

  it('no live carrier → null', async () => {
    const { repo } = repoOver(null);
    await expect(repo.findOwnProfile(CARRIER_ID)).resolves.toBeNull();
  });
});
