// Who may delete a fleet document (docs/13 «Vehicles» / «Trailers» /
// «Drivers»), over HTTP:
//
//   DELETE /vehicles/:id/attachments/:attachmentId   carrier_documents.delete
//   DELETE /trailers/:id/attachments/:attachmentId   carrier_documents.delete
//   DELETE /drivers/:id/attachments/:attachmentId    carrier_documents.delete
//   PATCH  /vehicles|trailers|drivers/:id            fleet.write — and a
//          non-empty `removeAttachmentIds` also needs carrier_documents.delete
//          (service check, 403 ATTACHMENT_REMOVE_FORBIDDEN; introduced by the
//          customer decision 2026-11-04, docs/30 §6 «Доработка (2026-11-04)»)
//
// admin and the carrier's opiekun (customer decision 2026-11-12, reverting
// 2026-11-04 when it was admin-only): an opiekun deletes on his OWN carriers
// (plain and as lider), gets 403 from `@OpiekunOwns` on another opiekun's and
// 403 once `.delete` is revoked for him (B6 denial); pracownik and przewoznik
// (with or without the B6 read / add grant, a hand-stored `.delete` is inert)
// get 403. Same chain as `fleet-attachment-expiry.access.spec.ts` — the REAL
// `JwtAccessStrategy.validate`, `PermissionsGuard` (APP_GUARD) and the
// controllers' REAL ownership guards — but here the REAL services run too,
// over in-memory repositories and storage: the PATCH check sits in the
// service, so the spec proves that a refused removal lands before any lookup,
// storage put or write, while the same revoked opiekun's PATCH that only ADDS
// a file still succeeds.

import 'reflect-metadata';

import { Readable } from 'node:stream';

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

import {
  ATTACHMENT_REMOVE_FORBIDDEN,
  ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE,
  type Role,
} from '@magguarantee/shared';

import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import type { Env } from '../../config/env.schema';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { JwtAccessStrategy } from '../auth/strategies/jwt-access.strategy';
import type {
  DriverAttachmentRow,
  DriverAttachmentsRepository,
} from '../drivers/driver-attachments.repository';
import { DriversController } from '../drivers/drivers.controller';
import type { DriverRow, DriversRepository } from '../drivers/drivers.repository';
import { DriversService } from '../drivers/drivers.service';
import { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { TeamsRepository } from '../teams/teams.repository';
import type { TrailerTypesRepository } from '../trailer-types/trailer-types.repository';
import type {
  TrailerAttachmentRow,
  TrailerAttachmentsRepository,
} from '../trailers/trailer-attachments.repository';
import { TrailersController } from '../trailers/trailers.controller';
import type { TrailerRow, TrailersRepository } from '../trailers/trailers.repository';
import { TrailersService } from '../trailers/trailers.service';
import type { UserRow, UsersRepository } from '../users/users.repository';
import type { UsersService } from '../users/users.service';
import type {
  VehicleAttachmentRow,
  VehicleAttachmentsRepository,
} from '../vehicles/vehicle-attachments.repository';
import { VehicleDailyKmService } from '../vehicles/vehicle-daily-km.service';
import { VehiclesController } from '../vehicles/vehicles.controller';
import type { VehicleRow, VehiclesRepository } from '../vehicles/vehicles.repository';
import { VehiclesService } from '../vehicles/vehicles.service';
import type { GpsDevicesRepository } from '../gps-devices/gps-devices.repository';
import { InMemoryGpsDevicesRepository } from '../gps-devices/testing/in-memory-gps-devices.repository';
import { VehicleGpsLinkService } from '../gps-devices/vehicle-gps-link.service';
import type { CarriersRepository } from './carriers.repository';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';

const NOW = new Date('2026-11-04T09:00:00.000Z');
const CARRIER_X = '1b0c6a52-8c33-4f0e-9d7e-2b1a6f3c4d01';
const CARRIER_Y = '2c1d7b63-9d44-4a1f-8e8f-3c2b7a4d5e02';
/** The vehicle / trailer / driver of carrier X (one id, every table). */
const ENTITY_X = '4e3f9d85-bf66-4c31-8a01-5e4d9c6f7a04';
/** … of carrier Y. */
const ENTITY_Y = '5f4a0e96-c077-4d42-9b12-6f5e0d7a8b05';
/** The file of ENTITY_X / ENTITY_Y (one id per entity, every table). */
const ATT_X = '3d2e8c74-ae55-4b20-9f90-4d3c8b5e6f03';
const ATT_Y = '6a5b1fa7-d188-4e53-8c23-7a6f1e8b9c06';
const NEW_DATE = '2028-01-31';

// ─── users + ownership (as in fleet-attachment-expiry.access.spec.ts) ────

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
  'opiekun-lider': userRow('opiekun-lider', 'opiekun', { lider: true }),
  'opiekun-other': userRow('opiekun-other', 'opiekun'),
  // Looks after X, but an admin revoked `.delete` for him (B6 denial).
  'opiekun-revoked-delete': userRow('opiekun-revoked-delete', 'opiekun', {
    deniedPermissions: ['carrier_documents.delete'],
  }),
  pracownik: userRow('pracownik', 'pracownik'),
  'carrier-plain': userRow('carrier-plain', 'przewoznik'),
  // The B6 grant (read / add) — never `.delete`.
  'carrier-granted': userRow('carrier-granted', 'przewoznik', {
    extraPermissions: ['carrier_documents.read', 'carrier_documents.add'],
  }),
  // The B6 grant plus a hand-stored `.delete` — the latter is inert.
  'carrier-stored-delete': userRow('carrier-stored-delete', 'przewoznik', {
    extraPermissions: ['carrier_documents.read', 'carrier_documents.add', 'carrier_documents.delete'],
  }),
};

/** X belongs to the carrier users and is looked after by every "own" opiekun. */
const CARRIERS = [
  {
    id: CARRIER_X,
    userIds: ['carrier-plain', 'carrier-granted', 'carrier-stored-delete'],
    opiekunIds: ['opiekun-own', 'opiekun-lider', 'opiekun-revoked-delete'],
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
        // A real row has ONE opiekun; this fake lets several test opiekuni look after X.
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

// ─── fleet rows ────────────────────────────────────────────

function vehicleRow(id: string, carrierId: string): VehicleRow {
  return {
    pendingFields: [],
    id,
    carrierId,
    plateNumber: `WA${id.slice(0, 4)}`,
    active: true,
    notes: null,
    certificateL: true,
    euro: 'VI',
    fuelCard: false,
    fuelCardNumber: null,
    fuelCardExpiry: null,
    fuelCardPin: null,
    type: 'STD',
    gb: true,
    it: true,
    fr: false,
    agreement: null,
    rateDe: 0.5,
    rateUe: 0.5,
    rateExport: 0.5,
    rateImport: 0.5,
    ratesPlusTolls: false,
    wasteAllowed: false,
    wasteCountries: [],
    adr: false,
    adrClasses: [],
    gpsDevice: null,
    sideNumber: null,
    lastDroveAt: null,
    plannerId: null,
    planner: null,
    dispatchTeamId: null,
    dispatchTeam: null,
    carrier: { id: carrierId, login: 'pwz', name: null },
    opiekun: null,
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

function trailerRow(id: string, carrierId: string): TrailerRow {
  return {
    pendingFields: [],
    id,
    carrierId,
    plateNumber: `NA${id.slice(0, 4)}`,
    active: true,
    trailerTypeId: 'tt-fixture',
    trailerType: { id: 'tt-fixture', name: 'Firanka', shortCode: null, active: true },
    belts: null,
    beltsCount: null,
    mats: null,
    matsCount: null,
    beams: null,
    beamsCount: null,
    innerLength: null,
    innerWidth: null,
    innerHeight: null,
    capacity: null,
    sideClearance: 0.6,
    liftingRoof: false,
    slidingRoof: false,
    edscha: null,
    palletBox: false,
    certXl: null,
    certXlValid: null,
    multilock: null,
    notes: null,
    carrier: { id: carrierId, login: 'pwz', name: null },
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

function driverRow(id: string, carrierId: string): DriverRow {
  return {
    pendingFields: [],
    id,
    carrierId,
    loginSlug: `jan.${id.slice(0, 4)}`,
    firstName: 'Jan',
    lastName: 'Kowalski',
    phone: '+48000000000',
    phone2: null,
    email: 'driver@example.com',
    idDocumentNumber: 'LIC-000',
    licenseExpiry: NOW,
    notes: null,
    active: true,
    adr: false,
    nationality: 'PL',
    languages: ['PL'],
    adrClasses: [],
    carrier: { id: carrierId, login: 'pwz', name: null },
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

/** The lifecycle half every attachment row shares. */
function fileFields(id: string, storageKey: string, input: Record<string, unknown> = {}) {
  return {
    id,
    storageKey,
    fileName: 'scan.pdf',
    mimeType: 'application/pdf',
    size: 8,
    uploadedById: typeof input.uploadedById === 'string' ? input.uploadedById : null,
    uploadedBy: null,
    expiresAt: input.expiresAt instanceof Date ? input.expiresAt : new Date('2027-01-31T00:00:00.000Z'),
    status: 'approved' as const,
    reviewedAt: null,
    rejectReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

function vehicleFile(id: string, vehicleId: string, input: Record<string, unknown> = {}): VehicleAttachmentRow {
  // A vehicle file has no expiry since 2026-11-12.
  return {
    ...fileFields(id, `vehicles/${vehicleId}/agreement/${id}.pdf`, input),
    expiresAt: null,
    vehicleId,
    category: 'agreement',
  };
}

function trailerFile(id: string, trailerId: string, input: Record<string, unknown> = {}): TrailerAttachmentRow {
  return { ...fileFields(id, `trailers/${trailerId}/cert_xl/${id}.pdf`, input), trailerId, category: 'cert_xl' };
}

function driverFile(id: string, driverId: string, input: Record<string, unknown> = {}): DriverAttachmentRow {
  return { ...fileFields(id, `drivers/${driverId}/adr/${id}.pdf`, input), driverId, category: 'adr' };
}

// ─── in-memory repositories ────────────────────────────────

interface FleetFakes {
  entityRepo: { findById: jest.Mock; update: jest.Mock };
  attachmentRepo: { findById: jest.Mock; create: jest.Mock; softDelete: jest.Mock; hardDelete: jest.Mock };
  /** Back to the seed rows (ENTITY_X + ATT_X, ENTITY_Y + ATT_Y). */
  reset: () => void;
}

function fleetFakes<E extends { id: string }, A extends { id: string; deletedAt: Date | null }>(
  seedEntities: () => E[],
  seedFiles: () => A[],
  newFile: (input: Record<string, unknown>, n: number) => A,
): FleetFakes {
  const rows = new Map<string, E>();
  const files = new Map<string, A>();
  let created = 0;
  const reset = (): void => {
    rows.clear();
    files.clear();
    created = 0;
    for (const e of seedEntities()) rows.set(e.id, e);
    for (const f of seedFiles()) files.set(f.id, f);
  };
  reset();
  return {
    entityRepo: {
      findById: jest.fn(async (id: string) => rows.get(id) ?? null),
      update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
        const current = rows.get(id);
        if (current === undefined) throw new Error(`no row ${id}`);
        const next = { ...current, ...patch } as E;
        rows.set(id, next);
        return next;
      }),
    },
    attachmentRepo: {
      findById: jest.fn(async (id: string) => {
        const file = files.get(id);
        return file !== undefined && file.deletedAt === null ? file : null;
      }),
      create: jest.fn(async (input: Record<string, unknown>) => {
        created += 1;
        const file = newFile(input, created);
        files.set(file.id, file);
        return file;
      }),
      softDelete: jest.fn(async (id: string) => {
        const file = files.get(id);
        if (file !== undefined) files.set(id, { ...file, deletedAt: NOW });
      }),
      hardDelete: jest.fn(async (id: string) => {
        files.delete(id);
      }),
    },
    reset,
  };
}

const newId = (n: number): string => `7b6c2ab8-e299-4f64-9d34-8b7a2f9c0d${String(n).padStart(2, '0')}`;

const FAKES: Record<'vehicles' | 'trailers' | 'drivers', FleetFakes> = {
  vehicles: fleetFakes(
    () => [vehicleRow(ENTITY_X, CARRIER_X), vehicleRow(ENTITY_Y, CARRIER_Y)],
    () => [vehicleFile(ATT_X, ENTITY_X), vehicleFile(ATT_Y, ENTITY_Y)],
    (input, n) => vehicleFile(newId(n), String(input.vehicleId), input),
  ),
  trailers: fleetFakes(
    () => [trailerRow(ENTITY_X, CARRIER_X), trailerRow(ENTITY_Y, CARRIER_Y)],
    () => [trailerFile(ATT_X, ENTITY_X), trailerFile(ATT_Y, ENTITY_Y)],
    (input, n) => trailerFile(newId(n), String(input.trailerId), input),
  ),
  drivers: fleetFakes(
    () => [driverRow(ENTITY_X, CARRIER_X), driverRow(ENTITY_Y, CARRIER_Y)],
    () => [driverFile(ATT_X, ENTITY_X), driverFile(ATT_Y, ENTITY_Y)],
    (input, n) => driverFile(newId(n), String(input.driverId), input),
  ),
};

const storage = {
  put: jest.fn(async () => undefined),
  delete: jest.fn(async () => undefined),
  getObject: jest.fn(async () => ({
    body: Readable.from([Buffer.from('%PDF')]),
    contentType: 'application/pdf',
    contentLength: 4,
  })),
};

type FleetPath = keyof typeof FAKES;
const PATHS: FleetPath[] = ['vehicles', 'trailers', 'drivers'];

/**
 * The form's file part + its expiry part (`null` — a vehicle file has no
 * expiry since 2026-11-12, a certyfikat XL none since 2026-11-23). No path
 * removes the storage object on a delete — user deletes keep it (decision
 * 2026-11-04).
 */
const FORM: Record<FleetPath, { file: string; date: string | null }> = {
  vehicles: { file: 'agreement', date: null },
  trailers: { file: 'certXl', date: null },
  drivers: { file: 'adr', date: 'adrExpiresAt' },
};

function storageKeyOf(path: FleetPath, id: string): string {
  if (path === 'vehicles') return vehicleFile(id, ENTITY_X).storageKey;
  if (path === 'trailers') return trailerFile(id, ENTITY_X).storageKey;
  return driverFile(id, ENTITY_X).storageKey;
}

async function boot(): Promise<INestApplication> {
  Logger.overrideLogger(false);
  const asStorage = storage as unknown as StorageService;
  const vehiclesService = new VehiclesService(
    FAKES.vehicles.entityRepo as unknown as VehiclesRepository,
    {} as UsersRepository,
    {} as CarriersRepository,
    FAKES.vehicles.attachmentRepo as unknown as VehicleAttachmentsRepository,
    asStorage,
    {} as TeamsRepository,
    new VehicleGpsLinkService(new InMemoryGpsDevicesRepository() as unknown as GpsDevicesRepository),
  );
  const trailersService = new TrailersService(
    FAKES.trailers.entityRepo as unknown as TrailersRepository,
    {} as CarriersRepository,
    {} as TrailerTypesRepository,
    FAKES.trailers.attachmentRepo as unknown as TrailerAttachmentsRepository,
    asStorage,
  );
  const driversService = new DriversService(
    FAKES.drivers.entityRepo as unknown as DriversRepository,
    {} as CarriersRepository,
    FAKES.drivers.attachmentRepo as unknown as DriverAttachmentsRepository,
    asStorage,
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [VehiclesController, TrailersController, DriversController],
    providers: [
      { provide: VehiclesService, useValue: vehiclesService },
      { provide: VehicleDailyKmService, useValue: {} },
      { provide: TrailersService, useValue: trailersService },
      { provide: DriversService, useValue: driversService },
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

/** `DELETE /<path>/:id/attachments/:attachmentId`. */
function del(
  app: INestApplication,
  path: FleetPath,
  user: string | undefined,
  entityId = ENTITY_X,
  attachmentId = ATT_X,
): request.Test {
  let t = request(app.getHttpServer()).delete(`/api/v1/${path}/${entityId}/attachments/${attachmentId}`);
  if (user) t = t.set('x-test-user', user);
  return t;
}

/** Multipart `PATCH /<path>/:id` as the web form sends it. */
function patchForm(
  app: INestApplication,
  path: FleetPath,
  user: string,
  parts: { notes?: string; removeAttachmentIds?: string[]; withFile?: boolean },
): request.Test {
  let t = request(app.getHttpServer()).patch(`/api/v1/${path}/${ENTITY_X}`).set('x-test-user', user);
  if (parts.notes !== undefined) t = t.field('notes', parts.notes);
  if (parts.removeAttachmentIds !== undefined) {
    t = t.field('removeAttachmentIds', JSON.stringify(parts.removeAttachmentIds));
  }
  if (parts.withFile) {
    const dateField = FORM[path].date;
    if (dateField !== null) t = t.field(dateField, NEW_DATE);
    t = t.attach(FORM[path].file, Buffer.from('%PDF-1.4'), { filename: 'nowy.pdf', contentType: 'application/pdf' });
  }
  return t;
}

/** Nothing was read past the guards, nothing written — for one path. */
function expectUntouched(path: FleetPath): void {
  const { entityRepo, attachmentRepo } = FAKES[path];
  expect(entityRepo.findById).not.toHaveBeenCalled();
  expect(entityRepo.update).not.toHaveBeenCalled();
  expect(attachmentRepo.findById).not.toHaveBeenCalled();
  expect(attachmentRepo.create).not.toHaveBeenCalled();
  expect(attachmentRepo.softDelete).not.toHaveBeenCalled();
  expect(storage.put).not.toHaveBeenCalled();
  expect(storage.delete).not.toHaveBeenCalled();
}

/** Opiekuni of carrier X who hold `.delete` (plain and as lider). */
const OWN_OPIEKUNI = ['opiekun-own', 'opiekun-lider'] as const;

/** Refused on ENTITY_X: by the right (revoked, roles without it) or by ownership (opiekun-other). */
const REFUSED_USERS = [
  'opiekun-revoked-delete',
  'opiekun-other',
  'pracownik',
  'carrier-plain',
  'carrier-granted',
  'carrier-stored-delete',
] as const;

const byPathAndOwnOpiekun = PATHS.flatMap((path) => OWN_OPIEKUNI.map((user) => [path, user] as const));

describe('fleet attachment delete — admin and the carrier’s opiekun over HTTP (carrier_documents.delete, 2026-11-12)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await boot();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    for (const fakes of Object.values(FAKES)) fakes.reset();
  });

  describe('DELETE /<entity>/:id/attachments/:attachmentId', () => {
    it.each(PATHS)('%s: admin on any carrier → 204, the file is soft-deleted, the object kept', async (path) => {
      await del(app, path, 'admin').expect(204);
      await del(app, path, 'admin', ENTITY_Y, ATT_Y).expect(204);

      expect(FAKES[path].attachmentRepo.softDelete.mock.calls).toEqual([[ATT_X], [ATT_Y]]);
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it.each(byPathAndOwnOpiekun)(
      '%s: %s on his own carrier → 204, the file is soft-deleted, the object kept',
      async (path, user) => {
        await del(app, path, user).expect(204);

        expect(FAKES[path].attachmentRepo.softDelete.mock.calls).toEqual([[ATT_X]]);
        expect(storage.delete).not.toHaveBeenCalled();
      },
    );

    it.each(byPathAndOwnOpiekun)(
      '%s: %s on another opiekun’s carrier → 403 (@OpiekunOwns), the service is never reached',
      async (path, user) => {
        await del(app, path, user, ENTITY_Y, ATT_Y).expect(403);

        expectUntouched(path);
      },
    );

    it.each(PATHS)('%s: opiekun on an entity that does not exist → 404, the service is never reached', async (path) => {
      await del(app, path, 'opiekun-own', newId(98), ATT_X).expect(404);

      expectUntouched(path);
    });

    it.each(PATHS)(
      '%s: opiekun naming a file of another entity → 404 from the service, nothing soft-deleted',
      async (path) => {
        await del(app, path, 'opiekun-own', ENTITY_X, ATT_Y).expect(404);

        expect(FAKES[path].attachmentRepo.findById).toHaveBeenCalledWith(ATT_Y);
        expect(FAKES[path].attachmentRepo.softDelete).not.toHaveBeenCalled();
      },
    );

    it.each(PATHS.flatMap((path) => REFUSED_USERS.map((user) => [path, user] as const)))(
      '%s as %s → 403, the service is never reached',
      async (path, user) => {
        await del(app, path, user).expect(403);

        expectUntouched(path);
      },
    );

    it.each(PATHS)(
      '%s: control — the revoked opiekun downloads that file → 200 (ownership passes; the 403 is the right)',
      async (path) => {
        await request(app.getHttpServer())
          .get(`/api/v1/${path}/${ENTITY_X}/attachments/${ATT_X}/download`)
          .set('x-test-user', 'opiekun-revoked-delete')
          .expect(200);

        expect(storage.getObject).toHaveBeenCalledWith(storageKeyOf(path, ATT_X));
      },
    );

    it.each(PATHS)('%s: 401 without a session', async (path) => {
      await del(app, path, undefined).expect(401);

      expectUntouched(path);
    });
  });

  describe('PATCH /<entity>/:id — removeAttachmentIds', () => {
    it.each(byPathAndOwnOpiekun)(
      '%s: %s on his own carrier + removeAttachmentIds + a new file → 200, old file soft-deleted, new one stored',
      async (path, user) => {
        await patchForm(app, path, user, {
          notes: 'zmiana',
          removeAttachmentIds: [ATT_X],
          withFile: true,
        }).expect(200);

        const { entityRepo, attachmentRepo } = FAKES[path];
        expect(entityRepo.update).toHaveBeenCalledWith(ENTITY_X, expect.objectContaining({ notes: 'zmiana' }));
        expect(attachmentRepo.softDelete.mock.calls).toEqual([[ATT_X]]);
        expect(storage.put).toHaveBeenCalledTimes(1);
        expect(attachmentRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({ uploadedById: user, status: 'approved' }),
        );
        expect(storage.delete).not.toHaveBeenCalled();
      },
    );

    it.each(PATHS)('%s: opiekun removing a file only → 200, the file is soft-deleted, the object kept', async (path) => {
      await patchForm(app, path, 'opiekun-own', { removeAttachmentIds: [ATT_X] }).expect(200);

      expect(FAKES[path].attachmentRepo.softDelete.mock.calls).toEqual([[ATT_X]]);
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it.each(PATHS)('%s: opiekun removing an id of another entity → 404 (the lookup is reached)', async (path) => {
      await patchForm(app, path, 'opiekun-own', { removeAttachmentIds: [ATT_Y] }).expect(404);

      expect(FAKES[path].attachmentRepo.softDelete).not.toHaveBeenCalled();
      expect(FAKES[path].entityRepo.update).not.toHaveBeenCalled();
    });

    it.each(PATHS)(
      '%s: another opiekun’s carrier + removeAttachmentIds → 403 from @OpiekunOwns (not the removal check), nothing touched',
      async (path) => {
        const res = await patchForm(app, path, 'opiekun-other', { removeAttachmentIds: [ATT_X] }).expect(403);

        expect(res.body.extensions?.code).not.toBe(ATTACHMENT_REMOVE_FORBIDDEN);
        expectUntouched(path);
      },
    );

    it.each(PATHS)(
      '%s: revoked opiekun on his own carrier + removeAttachmentIds → 403 ATTACHMENT_REMOVE_FORBIDDEN, nothing read or written',
      async (path) => {
        const res = await patchForm(app, path, 'opiekun-revoked-delete', {
          notes: 'zmiana',
          removeAttachmentIds: [ATT_X],
          withFile: true,
        }).expect(403);

        expect(res.body.extensions).toEqual({ code: ATTACHMENT_REMOVE_FORBIDDEN });
        expect(res.body.detail).toBe(ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE);
        expectUntouched(path);
      },
    );

    it.each(PATHS)('%s: an id that does not exist is the same 403 for a revoked opiekun, never a 404', async (path) => {
      const res = await patchForm(app, path, 'opiekun-revoked-delete', { removeAttachmentIds: [newId(99)] }).expect(
        403,
      );

      expect(res.body.extensions).toEqual({ code: ATTACHMENT_REMOVE_FORBIDDEN });
      expectUntouched(path);
    });

    it.each(PATHS)(
      '%s: revoked opiekun adding a new file (empty removal list) → 200, the file is stored',
      async (path) => {
        await patchForm(app, path, 'opiekun-revoked-delete', {
          notes: 'zmiana',
          removeAttachmentIds: [],
          withFile: true,
        }).expect(200);

        const { entityRepo, attachmentRepo } = FAKES[path];
        expect(entityRepo.update).toHaveBeenCalledWith(ENTITY_X, expect.objectContaining({ notes: 'zmiana' }));
        expect(storage.put).toHaveBeenCalledTimes(1);
        expect(attachmentRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({ uploadedById: 'opiekun-revoked-delete', status: 'approved' }),
        );
        expect(attachmentRepo.softDelete).not.toHaveBeenCalled();
      },
    );

    it.each(PATHS.flatMap((path) => (['pracownik', 'carrier-stored-delete'] as const).map((user) => [path, user] as const)))(
      '%s: %s + removeAttachmentIds → 403 (no fleet.write), nothing touched',
      async (path, user) => {
        await patchForm(app, path, user, { removeAttachmentIds: [ATT_X] }).expect(403);

        expectUntouched(path);
      },
    );

    it.each(PATHS)('%s: admin removes a file → 200, the file is soft-deleted, the object kept', async (path) => {
      await patchForm(app, path, 'admin', { removeAttachmentIds: [ATT_X] }).expect(200);

      expect(FAKES[path].attachmentRepo.softDelete).toHaveBeenCalledWith(ATT_X);
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it.each(PATHS)('%s: admin removing an id of another entity → 404 (the lookup is reached)', async (path) => {
      await patchForm(app, path, 'admin', { removeAttachmentIds: [ATT_Y] }).expect(404);

      expect(FAKES[path].attachmentRepo.softDelete).not.toHaveBeenCalled();
    });
  });
});
