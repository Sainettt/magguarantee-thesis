// docs/39 stage 1 — who reaches the carrier archive over HTTP:
//
//   POST /carriers/:id/archive   carriers.archive  + @OpiekunOwns (live carriers only)
//   POST /carriers/:id/restore   carriers.archive  + @OpiekunOwns({ includeArchived })
//   GET  /carriers/:id           carriers.read     + @OpiekunOwns({ includeArchived })
//   GET  /carriers?archived=true carriers.read     (scope in the service)
//   DELETE /carriers/:id         carriers.delete   (admin; = the archive until stage 4)
//   DELETE /carriers/:id/hard    carriers.delete   (admin; stage 2 — live or archived, no history)
//
// The chain is the production one from the user row on: the REAL
// `JwtAccessStrategy.validate` builds `req.user` (B6 overrides included), the
// REAL `PermissionsGuard`, the REAL `OpiekunOwnershipGuard`, the REAL
// `CarriersService` and the global `ProblemDetailsFilter`. Only the
// repository, the GPS link and Prisma are fakes; the fake Prisma behaves like
// the soft-delete extension (an archived carrier is invisible unless the
// query opts in with `INCLUDE_SOFT_DELETED`).
//
// Acceptance (docs/39 §3 decision 3, §4.4, §4.6): admin and the carrier's
// opiekun archive (200) and restore (200); another opiekun gets 403; the own
// opiekun reads his ARCHIVED carrier (200, archived fields) and restores it,
// but archiving it again is the guard's 404; pracownik, planista, przewoznik
// get 403; a stored per-user grant is inert; a B6 denial takes it away; no
// token → 401. Open work → 409 `CARRIER_HAS_OPEN_WORK` with the lists in
// `extensions`; restore of a live carrier → 409 `CARRIER_NOT_ARCHIVED`.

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

import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';
import type { Env } from '../../config/env.schema';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import type { PasswordService } from '../auth/password.service';
import { JwtAccessStrategy } from '../auth/strategies/jwt-access.strategy';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';
import type { VehicleGpsLinkService } from '../gps-devices/vehicle-gps-link.service';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';
import type { UserRow, UsersRepository } from '../users/users.repository';
import type { UsersService } from '../users/users.service';
import type { CarrierAttachmentsService } from './carrier-attachments.service';
import { CarrierDocumentsService } from './carrier-documents.service';
import { CarriersController } from './carriers.controller';
import type { CarrierRow, CarriersRepository } from './carriers.repository';
import { CarriersService } from './carriers.service';

const NOW = new Date('2026-11-24T09:00:00.000Z');
const ARCHIVED_AT = new Date('2026-11-20T08:00:00.000Z');
/** Live, looked after by `opiekun-own`. */
const LIVE = '1b0c6a52-8c33-4f0e-9d7e-2b1a6f3c4d01';
/** Archived, looked after by `opiekun-own`. */
const ARCHIVED = '2c1d7b63-9d44-4a1f-8e8f-3c2b7a4d5e02';
/** Live, looked after by `opiekun-other`. */
const FOREIGN_LIVE = '3d2e8c74-ae55-4b20-9f90-4d3c8b5e6f03';
/** Archived, looked after by `opiekun-other`. */
const FOREIGN_ARCHIVED = '4e3f9d85-bf66-4c31-8fa1-5e4d9c6f7a04';
const MISSING = '5f40ae96-c077-4d42-9fb2-6f5ead7a8b05';

function userRow(id: string, over: Partial<UserRow>): UserRow {
  return {
    id,
    login: id,
    email: `${id}@example.com`,
    passwordHash: 'hash',
    role: 'opiekun',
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
  admin: userRow('admin', { role: 'admin' }),
  'opiekun-own': userRow('opiekun-own', {}),
  'opiekun-lider': userRow('opiekun-lider', { lider: true }),
  'opiekun-other': userRow('opiekun-other', {}),
  // An admin revoked the archive for him (B6 denial).
  'opiekun-revoked': userRow('opiekun-revoked', { deniedPermissions: ['carriers.archive'] }),
  pracownik: userRow('pracownik', { role: 'pracownik' }),
  // `carriers.archive` stored by hand — inert, never grantable.
  'planista-stored': userRow('planista-stored', { role: 'planista', extraPermissions: ['carriers.archive'] }),
  przewoznik: userRow('przewoznik', { role: 'przewoznik', extraPermissions: ['carriers.archive'] }),
};

/** Carrier rows of the fake world — `opiekunIds` lets several test opiekuni look after one carrier. */
const CARRIERS = [
  { id: LIVE, opiekunIds: ['opiekun-own', 'opiekun-lider', 'opiekun-revoked'], deletedAt: null },
  { id: ARCHIVED, opiekunIds: ['opiekun-own', 'opiekun-lider', 'opiekun-revoked'], deletedAt: ARCHIVED_AT },
  { id: FOREIGN_LIVE, opiekunIds: ['opiekun-other'], deletedAt: null },
  { id: FOREIGN_ARCHIVED, opiekunIds: ['opiekun-other'], deletedAt: ARCHIVED_AT },
] as const;

/** Who is calling — read by the fake carrier lookup of the ownership guard. */
let currentUserId = '';

/** The ownership guard's Prisma, with the soft-delete extension's read rule. */
const fakePrisma = {
  client: {
    carrier: {
      findFirst: jest.fn(async (args: Record<string, unknown>) => {
        const where = args.where as { id: string };
        const row = CARRIERS.find((c) => c.id === where.id);
        if (!row) return null;
        if (row.deletedAt !== null && args[INCLUDE_SOFT_DELETED] !== true) return null;
        const opiekunId = (row.opiekunIds as readonly string[]).includes(currentUserId)
          ? currentUserId
          : row.opiekunIds[0];
        return { id: row.id, opiekunId };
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
    currentUserId = row.id;
    return true;
  }
}

function carrierRow(id: string, deletedAt: Date | null): CarrierRow {
  return {
    id,
    userId: `u-${id}`,
    login: `login-${id.slice(0, 4)}`,
    email: 'p@example.com',
    name: 'Pwz',
    company: null,
    active: deletedAt === null,
    nip: '0000000000',
    vatId: null,
    contactPerson: 'Jan',
    phone: '+48000000000',
    ordersEmail: 'z@example.com',
    accountEur: 'PL00',
    accountPln: null,
    paymentTerms: 30,
    insuranceValue: 300000,
    numberOfVehicle: null,
    companyAddress: 'ul. 1',
    cabotageDe: false,
    registryKind: 'ceidg',
    registryCountry: null,
    registryDetails: null,
    approvedDocuments: [],
    counts: { vehicles: 0, trailers: 0, drivers: 0 },
    pendingFields: [],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    opiekunId: 'opiekun-own',
    opiekun: { id: 'opiekun-own', login: 'opiekun-own', name: null },
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt,
  };
}

/** The repository world: live / archived rows, open work per carrier. */
const live = new Map<string, CarrierRow>();
const archived = new Map<string, CarrierRow>();
let openWork: Awaited<ReturnType<CarriersRepository['findOpenWork']>> = { delegations: [], claims: [] };
/** «Usuń trwale» (docs/39 §4.1) — the history of the carrier under test. */
let history = { delegations: 0, claims: 0, episodes: 0 };

function reset(): void {
  live.clear();
  archived.clear();
  for (const c of CARRIERS) (c.deletedAt ? archived : live).set(c.id, carrierRow(c.id, c.deletedAt));
  openWork = { delegations: [], claims: [] };
  history = { delegations: 0, claims: 0, episodes: 0 };
}

const repo = {
  findById: jest.fn(async (id: string) => live.get(id) ?? null),
  findArchivedById: jest.fn(async (id: string) => archived.get(id) ?? null),
  findOpenWork: jest.fn(async () => openWork),
  findArchiveRecords: jest.fn(async () => new Map()),
  findArchivedFleet: jest.fn(async () => ({ vehicles: [], trailers: [], drivers: [] })),
  archive: jest.fn(async (id: string, _actor: string | null, now: Date) => {
    const row = live.get(id);
    if (!row) return null;
    live.delete(id);
    archived.set(id, { ...row, active: false, deletedAt: now });
    return { vehicles: 1, drivers: 1, trailers: 1 };
  }),
  restore: jest.fn(async (id: string) => {
    const row = archived.get(id);
    if (!row) return null;
    archived.delete(id);
    live.set(id, { ...row, active: true, deletedAt: null });
    return { vehicles: 1, drivers: 1, trailers: 1 };
  }),
  list: jest.fn(async (filters: { archived?: boolean; opiekunId?: string }) =>
    [...(filters.archived ? archived : live).values()],
  ),
  lockForHardDelete: jest.fn(async (id: string) => live.has(id) || archived.has(id)),
  countHistory: jest.fn(async () => history),
  listStorageKeys: jest.fn(async () => ['carriers/x/insurance/a.pdf']),
  purge: jest.fn(async (id: string) => {
    if (!live.delete(id) && !archived.delete(id)) return null;
    return { vehicles: 1, drivers: 1, trailers: 1 };
  }),
};

/** The after-commit MinIO cleanup — outside an audited request it runs at once. */
const carrierFiles = { removeStoredObjects: jest.fn(async (keys: readonly string[]) => keys.length) };

async function boot(): Promise<INestApplication> {
  Logger.overrideLogger(false);
  const service = new CarriersService(
    repo as unknown as CarriersRepository,
    {} as UsersRepository,
    {} as PasswordService,
    carrierFiles as unknown as CarrierAttachmentsService,
    { releaseForDeletedCarrier: async () => [] } as unknown as VehicleGpsLinkService,
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [CarriersController],
    providers: [
      { provide: CarriersService, useValue: service },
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

describe('carrier archive — access over HTTP (docs/39 stage 1)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const archive = (user: string | null, id: string, body: object = {}) => {
    const req = http().post(`/api/v1/carriers/${id}/archive`).send(body);
    return user ? req.set('x-test-user', user) : req;
  };
  const restore = (user: string, id: string) =>
    http().post(`/api/v1/carriers/${id}/restore`).set('x-test-user', user);
  const read = (user: string, id: string) => http().get(`/api/v1/carriers/${id}`).set('x-test-user', user);

  beforeAll(async () => {
    app = await boot();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    reset();
  });

  describe('POST /carriers/:id/archive', () => {
    it.each(['admin', 'opiekun-own', 'opiekun-lider'])('%s archives the live carrier → 200, archived DTO', async (user) => {
      const res = await archive(user, LIVE, { reason: ' Koniec współpracy ' }).expect(200);

      expect(res.body).toMatchObject({
        id: LIVE,
        active: false,
        archivedAt: expect.any(String),
        archivedBy: { id: user, login: user },
        archiveReason: 'Koniec współpracy',
      });
      expect(repo.archive).toHaveBeenCalledWith(LIVE, user, expect.any(Date));
    });

    it("another opiekun's carrier → 403, nothing archived", async () => {
      await archive('opiekun-other', LIVE).expect(403);
      expect(repo.archive).not.toHaveBeenCalled();
    });

    it.each(['pracownik', 'planista-stored', 'przewoznik', 'opiekun-revoked'])(
      '%s → 403 (no carriers.archive — stored grants are inert, the B6 denial takes it away)',
      async (user) => {
        await archive(user, LIVE).expect(403);
        expect(repo.archive).not.toHaveBeenCalled();
      },
    );

    it('no token → 401', async () => {
      await archive(null, LIVE).expect(401);
    });

    it('the own opiekun on an ARCHIVED carrier → 404 (the archive route is live-only); admin → 409 CARRIER_ALREADY_ARCHIVED', async () => {
      await archive('opiekun-own', ARCHIVED).expect(404);
      const res = await archive('admin', ARCHIVED).expect(409);
      expect(res.body.extensions).toEqual({ code: 'CARRIER_ALREADY_ARCHIVED' });
    });

    it('open work → 409 CARRIER_HAS_OPEN_WORK, the lists in `extensions`, nothing archived', async () => {
      openWork = {
        delegations: [
          {
            id: 'd-1',
            status: 'gotowy',
            plateNumber: 'WX 1',
            sideNumber: null,
            departureAt: new Date('2026-11-25T06:00:00.000Z'),
          },
        ],
        claims: [{ id: 'c-1', nrZgl: 'GWA/001/11/26', status: 'NA_WERYFIKACJI' }],
      };

      const res = await archive('opiekun-own', LIVE).expect(409);

      expect(res.body.detail).toMatch(/Nie można zarchiwizować/);
      expect(res.body.extensions).toEqual({
        code: 'CARRIER_HAS_OPEN_WORK',
        delegations: [
          { id: 'd-1', status: 'gotowy', plateNumber: 'WX 1', sideNumber: null, departureAt: '2026-11-25T06:00:00.000Z' },
        ],
        claims: [{ id: 'c-1', nrZgl: 'GWA/001/11/26', status: 'NA_WERYFIKACJI' }],
      });
      expect(repo.archive).not.toHaveBeenCalled();
    });

    it('a reason over 500 characters or an unknown key → 400, service not reached', async () => {
      await archive('admin', LIVE, { reason: 'x'.repeat(501) }).expect(400);
      await archive('admin', LIVE, { force: true }).expect(400);
      expect(repo.archive).not.toHaveBeenCalled();
    });

    it('DELETE /carriers/:id (admin, until stage 4) runs the same archive → 204; an opiekun → 403', async () => {
      await http().delete(`/api/v1/carriers/${LIVE}`).set('x-test-user', 'opiekun-own').expect(403);
      await http().delete(`/api/v1/carriers/${LIVE}`).set('x-test-user', 'admin').expect(204);
      expect(repo.findOpenWork).toHaveBeenCalledWith(LIVE);
      expect(repo.archive).toHaveBeenCalledWith(LIVE, 'admin', expect.any(Date));
    });
  });

  describe('POST /carriers/:id/restore', () => {
    it.each(['admin', 'opiekun-own'])('%s restores the archived carrier → 200, live DTO', async (user) => {
      const res = await restore(user, ARCHIVED).expect(200);

      expect(res.body).toMatchObject({ id: ARCHIVED, active: true, archivedAt: null });
      expect(repo.restore).toHaveBeenCalledWith(ARCHIVED);
    });

    it("another opiekun's archived carrier → 403", async () => {
      await restore('opiekun-own', FOREIGN_ARCHIVED).expect(403);
      expect(repo.restore).not.toHaveBeenCalled();
    });

    it.each(['pracownik', 'planista-stored', 'przewoznik', 'opiekun-revoked'])('%s → 403', async (user) => {
      await restore(user, ARCHIVED).expect(403);
    });

    it('a live carrier → 409 CARRIER_NOT_ARCHIVED; a missing one → 404', async () => {
      const res = await restore('opiekun-own', LIVE).expect(409);
      expect(res.body.extensions).toEqual({ code: 'CARRIER_NOT_ARCHIVED' });
      await restore('admin', MISSING).expect(404);
      expect(repo.restore).not.toHaveBeenCalled();
    });
  });

  describe('archived reads', () => {
    it('GET /carriers/:id — the own opiekun reads his ARCHIVED carrier (200, archived fields + fleet)', async () => {
      const res = await read('opiekun-own', ARCHIVED).expect(200);

      expect(res.body).toMatchObject({
        id: ARCHIVED,
        archivedAt: ARCHIVED_AT.toISOString(),
        archivedFleet: { vehicles: [], trailers: [], drivers: [] },
      });
    });

    it("GET /carriers/:id — another opiekun's archived carrier → 403; admin reads it", async () => {
      await read('opiekun-own', FOREIGN_ARCHIVED).expect(403);
      await read('admin', FOREIGN_ARCHIVED).expect(200);
    });

    it('GET /carriers?archived=true — the archive list; a pracownik → 403', async () => {
      const res = await http().get('/api/v1/carriers?archived=true').set('x-test-user', 'admin').expect(200);
      expect(res.body.items.map((c: { id: string }) => c.id).sort()).toEqual([ARCHIVED, FOREIGN_ARCHIVED].sort());
      expect(repo.list).toHaveBeenCalledWith(expect.objectContaining({ archived: true }));

      await http().get('/api/v1/carriers?archived=true').set('x-test-user', 'pracownik').expect(403);
    });

    it('`archived` must be the string true / false → 400', async () => {
      await http().get('/api/v1/carriers?archived=1').set('x-test-user', 'admin').expect(400);
    });
  });

  // docs/39 stage 2 — «Usuń trwale»: `carriers.delete` (admin only), a live
  // OR archived carrier without history; with history → 409 with the counts.
  describe('DELETE /carriers/:id/hard', () => {
    const hard = (user: string | null, id: string, body: object = { reason: 'Błąd importu' }) => {
      const req = http().delete(`/api/v1/carriers/${id}/hard`).send(body);
      return user ? req.set('x-test-user', user) : req;
    };

    it.each([
      ['a live', LIVE],
      ['an archived', ARCHIVED],
      ["another opiekun's archived", FOREIGN_ARCHIVED],
    ])('admin deletes %s carrier without history → 204, its files removed', async (_label, id) => {
      await hard('admin', id).expect(204);

      expect(repo.purge).toHaveBeenCalledWith(id);
      expect(live.has(id) || archived.has(id)).toBe(false);
      expect(carrierFiles.removeStoredObjects).toHaveBeenCalledWith(['carriers/x/insurance/a.pdf'], { carrierId: id });
    });

    it('history → 409 CARRIER_HAS_REFERENCES, the counts in `extensions`, the Polish detail names the archive', async () => {
      history = { delegations: 3, claims: 2, episodes: 1 };

      const res = await hard('admin', ARCHIVED).expect(409);

      expect(res.body.detail).toMatch(/Można go tylko zarchiwizować/);
      expect(res.body.extensions).toEqual({ code: 'CARRIER_HAS_REFERENCES', delegations: 3, claims: 2, episodes: 1 });
      expect(repo.purge).not.toHaveBeenCalled();
      expect(carrierFiles.removeStoredObjects).not.toHaveBeenCalled();
    });

    it.each(['opiekun-own', 'opiekun-lider', 'pracownik', 'planista-stored', 'przewoznik'])(
      '%s → 403 (carriers.delete is admin only), nothing read',
      async (user) => {
        await hard(user, LIVE).expect(403);
        expect(repo.lockForHardDelete).not.toHaveBeenCalled();
      },
    );

    it('no token → 401', async () => {
      await hard(null, LIVE).expect(401);
    });

    it('a missing carrier → 404; no reason → 400, service not reached', async () => {
      await hard('admin', MISSING).expect(404);
      expect(repo.purge).not.toHaveBeenCalled();
      jest.clearAllMocks();
      await hard('admin', LIVE, {}).expect(400);
      expect(repo.lockForHardDelete).not.toHaveBeenCalled();
    });
  });
});
