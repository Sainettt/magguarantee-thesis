import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  ATTACHMENT_REMOVE_FORBIDDEN,
  DOCUMENT_EXPIRY_NOT_ALLOWED,
  KONTROLA_DEFAULTS,
  computeKontrola,
  startOfBusinessTodayUtc,
} from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarrierRow } from '../carriers/carriers.repository';
import type { GpsDevicesRepository } from '../gps-devices/gps-devices.repository';
import {
  InMemoryGpsDevicesRepository,
  fakeDevice,
  fakeVehicle,
} from '../gps-devices/testing/in-memory-gps-devices.repository';
import { VehicleGpsLinkService } from '../gps-devices/vehicle-gps-link.service';
import { CarriersRepository } from '../carriers/carriers.repository';
import type { GuaranteeWatchdogService } from '../guarantee-watchdog/guarantee-watchdog.service';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';
import { TeamsRepository, type TeamRow } from '../teams/teams.repository';
import { UsersRepository, type UserRow } from '../users/users.repository';
import type { CategorizedUpload } from './attachment-validation';
import { VehicleDelegationStatusRepository } from './vehicle-delegation-status.repository';
import {
  VehicleAttachmentsRepository,
  type VehicleAttachmentRow,
} from './vehicle-attachments.repository';
import {
  VehiclesRepository,
  type VehicleRow,
  type VehicleRowAttachment,
} from './vehicles.repository';
import { VehicleDailyKmService } from './vehicle-daily-km.service';
import { VehiclesController } from './vehicles.controller';
import { VehiclesService } from './vehicles.service';
import { StorageService } from '../storage/storage.service';
import { collectAndValidateUploads } from './attachment-validation';
import { makeAuthUser, withoutPermission } from '../../common/testing/make-auth-user';
import { AuditContext, type AuditContextStore } from '../../common/audit/audit-context';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';

const NOW = new Date('2026-05-01T10:00:00.000Z');

function makeVehicle(overrides: Partial<VehicleRow> = {}): VehicleRow {
  return {
    pendingFields: [],
    id: 'v-1',
    carrierId: 'c-1',
    plateNumber: 'WA0001',
    active: true,
    notes: null,
    // Required post-phase3_blocks. `certificateL` was collapsed enum→boolean
    // in 20260515130307_vehicle_certificate_l_to_boolean.
    certificateL: true,
    // EuroNorm is now a single value { VI } — legacy III/IV/V removed.
    euro: 'VI',
    fuelCard: false,
    fuelCardNumber: null,
    fuelCardExpiry: null,
    fuelCardPin: null,
    type: 'STD',
    // min-2-of-{gb,it,fr} invariant satisfied by default (gb + it true).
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
    carrier: { id: 'c-1', login: 'pwz1', name: 'Pwz One' },
    opiekun: null,
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makeRowAttachment(
  overrides: Partial<VehicleRowAttachment> = {},
): VehicleRowAttachment {
  return {
    id: 'att-1',
    vehicleId: 'v-1',
    category: 'agreement',
    storageKey: 'vehicles/v-1/agreement/file.pdf',
    fileName: 'porozumienie.pdf',
    mimeType: 'application/pdf',
    size: 1024,
    uploadedById: 'u-actor',
    createdAt: NOW,
    expiresAt: null,
    status: 'approved',
    reviewedAt: null,
    rejectReason: null,
    uploadedBy: null,
    ...overrides,
  };
}

function makeCarrier(overrides: Partial<CarrierRow> = {}): CarrierRow {
  return {
    pendingFields: [],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    id: 'c-1',
    userId: 'u-c-1',
    login: 'pwz1',
    email: 'carrier@example.com',
    name: 'Pwz One',
    company: null,
    active: true,
    nip: '0000000000',
    vatId: 'PL0000000000',
    contactPerson: 'Jan Kontakt',
    phone: '+48000000000',
    ordersEmail: 'zlecenia@example.com',
    accountEur: 'PL00 0000 0000 0000',
    accountPln: null,
    paymentTerms: 30,
    insuranceValue: 100000,
    cabotageDe: false,
    registryKind: 'ceidg',
    registryCountry: null,
    registryDetails: null,
    approvedDocuments: [],
    numberOfVehicle: null,
    companyAddress: 'ul. Testowa 1',
    counts: { vehicles: 1, trailers: 1, drivers: 1 },
    opiekunId: 'op-fixture',
    opiekun: { id: 'op-fixture', login: 'op', name: null },
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makeUser(overrides: Partial<UserRow> = {}): UserRow {
  return {
    id: 'u-pl-1',
    login: 'plan',
    email: 'plan@example.com',
    passwordHash: 'hash',
    role: 'planista',
    name: 'Plan',
    active: true,
    liderId: null,
    mustChangePassword: false,
    passwordChangedAt: null,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    // SSO defaults — a hand-created, locally managed account (docs/24).
    authProvider: 'local',
    managedBy: 'local',
    googleSub: null,
    magspaceEmployeeId: null,
    directorySyncedAt: null,
    roleOverride: null,
    // docs/25 B6 — no per-user overrides.
    extraPermissions: [],
    deniedPermissions: [],
    lider: false,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makeAuth(role: AuthUser['role'], sub = 'u-actor'): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: 'actor',
    email: 'actor@example.com',
    name: 'Actor',
    mustChangePassword: false,
  });
}

/**
 * The vehicle side of the GPS world (docs/31 stage 10): with `gps`, the fake
 * vehicles repo reads `gpsDevice` from the in-memory registry (the
 * `Vehicle.gpsDevice` relation), the
 * vehicle INSERT / soft-delete are mirrored into it, and a hard delete of a
 * vehicle that still has a device row fails like the RESTRICT FK (P2003).
 */
function withGpsOf(
  row: VehicleRow,
  gps: InMemoryGpsDevicesRepository | undefined,
): VehicleRow {
  if (!gps) return row;
  return {
    ...row,
    gpsDevice: gps.deviceOf(row.id),
  };
}

function makeVehiclesRepo(
  seed: VehicleRow[] = [],
  gps?: InMemoryGpsDevicesRepository,
): VehiclesRepository {
  const rows = new Map<string, VehicleRow>();
  for (const r of seed) rows.set(r.id, r);
  const mirror = (r: VehicleRow): void => {
    if (!gps || gps.vehicles.has(r.id)) return;
    gps.vehicles.set(r.id, {
      id: r.id,
      plateNumber: r.plateNumber,
      sideNumber: r.sideNumber,
      active: r.active,
      deleted: r.deletedAt !== null,
      carrier: { id: r.carrierId, name: r.carrier?.name ?? 'Pwz One', enabled: true },
      gpsScans: [],
    });
  };
  for (const r of seed) mirror(r);
  return {
    findById: jest.fn(async (id: string) => {
      const r = rows.get(id);
      return r ? withGpsOf(r, gps) : null;
    }),
    list: jest.fn(
      async (filters: {
        limit: number;
        active?: boolean;
        carrierId?: string;
        carrierIds?: string[];
        plannerId?: string;
        dispatchTeamId?: string;
        dispatchTeamIds?: readonly string[];
      }) => {
        let arr = [...rows.values()];
        if (typeof filters.active === 'boolean') {
          arr = arr.filter((r) => r.active === filters.active);
        }
        if (filters.plannerId) arr = arr.filter((r) => r.plannerId === filters.plannerId);
        // Mirrors the repository: `dispatchTeamIds` (the dyspozytor scope, `[]`
        // → nothing) wins over the admin's single `dispatchTeamId`.
        const teamIds = filters.dispatchTeamIds;
        if (teamIds) {
          arr = arr.filter((r) => r.dispatchTeamId !== null && teamIds.includes(r.dispatchTeamId));
        } else if (filters.dispatchTeamId) {
          arr = arr.filter((r) => r.dispatchTeamId === filters.dispatchTeamId);
        }
        if (filters.carrierId) {
          arr = arr.filter((r) => r.carrierId === filters.carrierId);
        } else if (filters.carrierIds) {
          if (filters.carrierIds.length === 0) {
            arr = [];
          } else {
            const set = new Set(filters.carrierIds);
            arr = arr.filter((r) => set.has(r.carrierId));
          }
        }
        return arr.slice(0, filters.limit + 1);
      },
    ),
    create: jest.fn(async (data) => {
      // Composite unique (carrierId, plateNumber).
      if (
        [...rows.values()].some(
          (r) =>
            r.carrierId === data.carrierId && r.plateNumber === data.plateNumber,
        )
      ) {
        throw Object.assign(new Error('P2002'), {
          code: 'P2002',
          meta: { target: ['carrierId', 'plateNumber'] },
        });
      }
      const row = makeVehicle({
        id: `v-${rows.size + 1}`,
        carrierId: data.carrierId,
        plateNumber: data.plateNumber,
        plannerId: data.plannerId ?? null,
        dispatchTeamId: data.dispatchTeamId ?? null,
        adr: data.adr ?? false,
      });
      rows.set(row.id, row);
      mirror(row);
      gps?.log.push(`vehicleCreate:${row.id}`);
      return row;
    }),
    update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
      const cur = rows.get(id);
      if (!cur) throw new Error('not found');
      const next: VehicleRow = { ...cur, ...(patch as Partial<VehicleRow>) };
      rows.set(id, next);
      return next;
    }),
    // Stage A (2026-11-13) — the conditional first-planista write: matches
    // only a vehicle without a planista (the real `WHERE "plannerId" IS NULL`).
    assignFirstPlanner: jest.fn(
      async (id: string, data: { plannerId: string; actorId: string | null; at: Date }) => {
        const cur = rows.get(id);
        if (!cur || cur.plannerId !== null) return false;
        rows.set(id, {
          ...cur,
          plannerId: data.plannerId,
          planner: { id: data.plannerId, login: 'plan', name: 'Plan', team: null },
        });
        return true;
      },
    ),
    setActive: jest.fn(async (id: string, active: boolean) => {
      const cur = rows.get(id);
      if (!cur) throw new Error('not found');
      const next = { ...cur, active };
      rows.set(id, next);
      return next;
    }),
    softDelete: jest.fn(async (id: string) => {
      const cur = rows.get(id);
      if (cur) rows.set(id, { ...cur, deletedAt: NOW });
      const v = gps?.vehicles.get(id);
      if (gps && v) gps.vehicles.set(id, { ...v, deleted: true });
      gps?.log.push(`vehicleSoftDelete:${id}`);
    }),
    hardDelete: jest.fn(async (id: string) => {
      // `gps_devices.vehicleId` is ON DELETE RESTRICT (docs/12).
      if (gps && [...gps.devices.values()].some((d) => d.vehicleId === id)) {
        throw Object.assign(new Error('Foreign key constraint violated'), { code: 'P2003' });
      }
      rows.delete(id);
      gps?.log.push(`vehicleHardDelete:${id}`);
    }),
    // Default: no soft-deleted tombstone for the (carrierId, plateNumber) —
    // create is allowed. The anti-abuse test overrides this per-case.
    findSoftDeletedByCarrierAndPlate: jest.fn(async () => null),
  } as unknown as VehiclesRepository;
}

/**
 * Invokes `fn`, asserts it rejected with a `ConflictException`, and returns it
 * so the caller can inspect the RFC-7807 envelope (`code` + `extensions.code`).
 */
async function catchConflict(
  fn: () => Promise<unknown>,
): Promise<ConflictException> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof ConflictException) return e;
    throw e;
  }
  throw new Error('expected ConflictException, but none was thrown');
}

/** Invokes `fn`, asserts it rejected with a 422, and returns it. */
async function catchUnprocessable(
  fn: () => Promise<unknown>,
): Promise<UnprocessableEntityException> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof UnprocessableEntityException) return e;
    throw e;
  }
  throw new Error('expected UnprocessableEntityException, but none was thrown');
}

/** The RFC-7807 `extensions` bag of an HttpException body. */
function extensionsOf(err: UnprocessableEntityException): Record<string, unknown> {
  const body = err.getResponse() as { extensions?: Record<string, unknown> };
  return body.extensions ?? {};
}

/** Asserts the 409 body carries the machine code both top-level and in extensions. */
function expectReferencesCode(err: ConflictException, code: string): void {
  const body = err.getResponse() as {
    code?: string;
    extensions?: { code?: string };
  };
  expect(body.code).toBe(code);
  expect(body.extensions?.code).toBe(code);
}

function makeCarriersRepo(seed: CarrierRow[] = []): CarriersRepository {
  const rows = new Map<string, CarrierRow>();
  for (const r of seed) rows.set(r.id, r);
  return {
    findById: jest.fn(async (id: string) => rows.get(id) ?? null),
    // «My carrier» by the JWT sub — never a scan of `list` (docs/39 §2).
    findIdByUserId: jest.fn(
      async (userId: string) =>
        [...rows.values()].find((r) => r.userId === userId)?.id ?? null,
    ),
    // The opiekun's whole set, uncapped (docs/39 stage 0).
    listIdsForOpiekun: jest.fn(async (opiekunId: string) =>
      [...rows.values()].filter((r) => r.opiekunId === opiekunId).map((r) => r.id),
    ),
    list: jest.fn(async (filters: { limit: number; opiekunId?: string }) => {
      let arr = [...rows.values()];
      if (filters.opiekunId)
        arr = arr.filter((r) => r.opiekunId === filters.opiekunId);
      return arr.slice(0, filters.limit + 1);
    }),
  } as unknown as CarriersRepository;
}

function makeUsersRepo(seed: UserRow[] = []): UsersRepository {
  const map = new Map<string, UserRow>();
  for (const u of seed) map.set(u.id, u);
  return {
    findById: jest.fn(async (id: string) => map.get(id) ?? null),
  } as unknown as UsersRepository;
}

function makeTeam(overrides: Partial<TeamRow> = {}): TeamRow {
  return {
    id: 't-1',
    name: '1.1.13',
    active: true,
    dispatchers: [],
    planners: [],
    vehicleCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/**
 * `plannerTeams` — T2: planista id → team id (`team_members`, kind=planista);
 * `findPlannerTeam` answers the team with its `active` flag, like the real
 * repository (the service reduces it with `effectivePlannerTeam`).
 */
function makeTeamsRepo(
  seed: TeamRow[] = [makeTeam()],
  plannerTeams: Record<string, string> = {},
): TeamsRepository {
  const map = new Map<string, TeamRow>();
  for (const t of seed) map.set(t.id, t);
  return {
    findById: jest.fn(async (id: string) => map.get(id) ?? null),
    findPlannerTeam: jest.fn(async (userId: string) => {
      const team = map.get(plannerTeams[userId] ?? '');
      return team ? { id: team.id, name: team.name, active: team.active } : null;
    }),
  } as unknown as TeamsRepository;
}

function makeAttachmentsRepo(
  seed: VehicleAttachmentRow[] = [],
): VehicleAttachmentsRepository {
  const rows = new Map<string, VehicleAttachmentRow>();
  for (const r of seed) rows.set(r.id, r);
  let counter = rows.size;
  return {
    listByVehicle: jest.fn(async (vehicleId: string) =>
      [...rows.values()].filter(
        (r) => r.vehicleId === vehicleId && r.deletedAt === null,
      ),
    ),
    findById: jest.fn(
      async (id: string) => {
        const r = rows.get(id);
        return r && r.deletedAt === null ? r : null;
      },
    ),
    create: jest.fn(async (input) => {
      counter += 1;
      const row: VehicleAttachmentRow = makeAttachmentRow({
        id: `att-new-${counter}`,
        vehicleId: input.vehicleId,
        category: input.category,
        storageKey: input.storageKey,
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: input.size,
        uploadedById: input.uploadedById,
        // Like the real repository: a vehicle file never carries a date.
        expiresAt: null,
        status: input.status,
      });
      rows.set(row.id, row);
      return row;
    }),
    updateExpiry: jest.fn(async (id: string, expiresAt: Date | null) => {
      const r = rows.get(id);
      if (!r) throw new Error('not found');
      const next = { ...r, expiresAt };
      rows.set(id, next);
      return next;
    }),
    softDelete: jest.fn(async (id: string) => {
      const r = rows.get(id);
      if (r) rows.set(id, { ...r, deletedAt: NOW });
    }),
    hardDelete: jest.fn(async (id: string) => {
      rows.delete(id);
    }),
  } as unknown as VehicleAttachmentsRepository;
}

function makeAttachmentRow(
  overrides: Partial<VehicleAttachmentRow> = {},
): VehicleAttachmentRow {
  return {
    id: 'att-1',
    vehicleId: 'v-1',
    category: 'agreement',
    storageKey: 'vehicles/v-1/agreement/file.pdf',
    fileName: 'porozumienie.pdf',
    mimeType: 'application/pdf',
    size: 1024,
    uploadedById: 'u-actor',
    uploadedBy: null,
    expiresAt: null,
    status: 'approved',
    reviewedAt: null,
    rejectReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makeStorage(): StorageService {
  return {
    put: jest.fn(async () => undefined),
    getObject: jest.fn(async () => ({
      body: undefined as never,
      contentType: 'application/pdf',
      contentLength: 1024,
    })),
    delete: jest.fn(async () => undefined),
  } as unknown as StorageService;
}

/** A valid in-memory uploaded file of the given category. */
function makeUpload(
  category: CategorizedUpload['category'],
  overrides: Partial<CategorizedUpload['file']> = {},
): CategorizedUpload {
  return {
    category,
    file: {
      fieldname: category,
      originalname: 'scan.pdf',
      mimetype: 'application/pdf',
      size: 2048,
      buffer: Buffer.from('pdf-bytes'),
      ...overrides,
    },
  };
}

/** The real device-link service over an in-memory registry. */
function makeGpsLink(
  gps: InMemoryGpsDevicesRepository = new InMemoryGpsDevicesRepository(),
): VehicleGpsLinkService {
  return new VehicleGpsLinkService(gps as unknown as GpsDevicesRepository);
}

function buildService(opts: {
  vehicles?: VehicleRow[];
  carriers?: CarrierRow[];
  users?: UserRow[];
  attachments?: VehicleAttachmentRow[];
  storage?: StorageService;
  teams?: TeamRow[];
  /** T2 — planista id → team id (his `team_members` row). */
  plannerTeams?: Record<string, string>;
  /** Guarantee Watchdog stub — the agreement-lost hook (docs/31 §4.5). */
  guaranteeWatchdog?: GuaranteeWatchdogService;
  /** The GPS device registry (docs/31 stage 10); a fresh empty one by default. */
  gps?: InMemoryGpsDevicesRepository;
}): {
  svc: VehiclesService;
  storage: StorageService;
  attachmentsRepo: VehicleAttachmentsRepository;
  vehiclesRepo: VehiclesRepository;
  carriersRepo: CarriersRepository;
} {
  const storage = opts.storage ?? makeStorage();
  const attachmentsRepo = makeAttachmentsRepo(opts.attachments ?? []);
  const gps = opts.gps ?? new InMemoryGpsDevicesRepository();
  const vehiclesRepo = makeVehiclesRepo(opts.vehicles ?? [], gps);
  const carriersRepo = makeCarriersRepo(opts.carriers ?? []);
  const svc = new VehiclesService(
    vehiclesRepo,
    makeUsersRepo(opts.users ?? []),
    carriersRepo,
    attachmentsRepo,
    storage,
    makeTeamsRepo(opts.teams ?? [makeTeam()], opts.plannerTeams),
    makeGpsLink(gps),
    opts.guaranteeWatchdog,
  );
  return { svc, storage, attachmentsRepo, vehiclesRepo, carriersRepo };
}

/** Minimal payload required by the post-phase3_blocks schema. */
const REQUIRED_VEHICLE_FIELDS = {
  certificateL: true,
  euro: 'VI' as const,
  type: 'STD' as const,
  plannerId: 'u-pl',
  // Phase 11 — vehicle is assigned to a dispatch Team (default fixture t-1).
  dispatchTeamId: 't-1',
  // gpsDeviceNumber deliberately OMITTED — it is optional; omitting it means
  // no `gps` attachment is required. min-2-of-{gb,it,fr} satisfied via gb+it
  // below.
  gb: true,
  it: true,
  rateDe: 0.5,
  rateUe: 0.5,
  rateExport: 0.5,
  rateImport: 0.5,
};

/** Base scalar DTO for create — no attachments / flags requiring files. */
function createDto(overrides: Record<string, unknown> = {}) {
  return {
    carrierId: 'c-1',
    plateNumber: 'WA0002',
    fuelCard: false,
    wasteAllowed: false,
    adr: false,
    ...REQUIRED_VEHICLE_FIELDS,
    ...overrides,
  } as Parameters<VehiclesService['create']>[1];
}

function makeValidPeople(): UserRow[] {
  return [makeUser({ id: 'u-pl', role: 'planista' })];
}

describe('VehiclesService', () => {
  // ── Create — scalar / role / conflict (existing coverage) ──

  it('admin can create with valid plannerId/dispatchTeamId', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    const out = await svc.create(makeAuth('admin', 'a-1'), createDto(), []);
    expect(out.plateNumber).toBe('WA0002');
    expect(out.plannerId).toBe('u-pl');
  });

  it('rejects wrong role for plannerId (422)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: [
        makeUser({ id: 'u-x', role: 'opiekun' }),
        makeUser({ id: 'u-dy', role: 'dyspozytor' }),
      ],
    });
    await expect(
      svc.create(makeAuth('admin', 'a-1'), createDto({ plannerId: 'u-x' }), []),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects a non-existent dispatchTeamId (422)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
      teams: [makeTeam({ id: 't-1' })],
    });
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ dispatchTeamId: 't-missing' }),
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects an inactive dispatchTeamId (422)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
      teams: [makeTeam({ id: 't-1', active: false })],
    });
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ dispatchTeamId: 't-1' }),
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  // ── T2 (2026-11-13) — the vehicle's team follows its planista ──

  describe('the team follows the planista (T2)', () => {
    const PLAN_TEAM = makeTeam({ id: 't-plan', name: '1.2.5' });
    const DEAD_TEAM = makeTeam({ id: 't-dead', name: '9.9.9', active: false });
    const teams = [makeTeam({ id: 't-1' }), PLAN_TEAM, DEAD_TEAM];

    async function inAudit<T>(fn: () => Promise<T>): Promise<{ out: T; store: AuditContextStore }> {
      const store: AuditContextStore = { actor: 'system', ipAddress: null };
      const out = await AuditContext.run(store, fn);
      return { out, store };
    }

    it('create: a planista with an active team → his team, the sent one ignored (not even validated)', async () => {
      const { svc, vehiclesRepo } = buildService({
        carriers: [makeCarrier()],
        users: makeValidPeople(),
        teams,
        plannerTeams: { 'u-pl': 't-plan' },
      });
      const { out, store } = await inAudit(() =>
        // A stale tab sends a manually picked team — here one that does not exist.
        svc.create(makeAuth('admin', 'a-1'), createDto({ dispatchTeamId: 't-missing' }), []),
      );
      expect(out.dispatchTeamId).toBe('t-plan');
      expect(vehiclesRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ dispatchTeamId: 't-plan', plannerId: 'u-pl' }),
      );
      expect(store.metadata).toMatchObject({ ignoredDispatchTeamId: 't-missing' });
    });

    it('create: the sent team equal to the planista team is not reported as ignored', async () => {
      const { svc } = buildService({
        carriers: [makeCarrier()],
        users: makeValidPeople(),
        teams,
        plannerTeams: { 'u-pl': 't-plan' },
      });
      const { out, store } = await inAudit(() =>
        svc.create(makeAuth('admin', 'a-1'), createDto({ dispatchTeamId: 't-plan' }), []),
      );
      expect(out.dispatchTeamId).toBe('t-plan');
      expect(store.metadata ?? {}).not.toHaveProperty('ignoredDispatchTeamId');
    });

    it('create: a planista without a team → the manual choice is stored', async () => {
      const { svc } = buildService({ carriers: [makeCarrier()], users: makeValidPeople(), teams });
      const out = await svc.create(makeAuth('opiekun', 'op-fixture'), createDto({ dispatchTeamId: 't-1' }), []);
      expect(out.dispatchTeamId).toBe('t-1');
    });

    it('create: a planista in an INACTIVE team counts as without a team — manual choice, validated', async () => {
      const { svc } = buildService({
        carriers: [makeCarrier()],
        users: makeValidPeople(),
        teams,
        plannerTeams: { 'u-pl': 't-dead' },
      });
      const out = await svc.create(makeAuth('admin', 'a-1'), createDto({ dispatchTeamId: 't-1' }), []);
      expect(out.dispatchTeamId).toBe('t-1');
      await expect(
        svc.create(
          makeAuth('admin', 'a-1'),
          createDto({ plateNumber: 'WA0003', dispatchTeamId: 't-dead' }),
          [],
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('update: a planista with a team → the sent team is ignored (no 422 for a bogus one)', async () => {
      const { svc } = buildService({
        vehicles: [makeVehicle({ plannerId: 'u-pl', dispatchTeamId: 't-plan' })],
        teams,
        plannerTeams: { 'u-pl': 't-plan' },
      });
      const { out, store } = await inAudit(() =>
        svc.update('v-1', { dispatchTeamId: 't-missing' }, [], makeAuth('admin', 'a-1')),
      );
      expect(out.dispatchTeamId).toBe('t-plan');
      expect(store.metadata).toMatchObject({ ignoredDispatchTeamId: 't-missing' });
    });

    it.each([
      ['another team', 't-1'],
      ['no team', null],
    ])('update: a vehicle drifted to %s is brought back to the planista team by any save', async (_label, current) => {
      const { svc, vehiclesRepo } = buildService({
        vehicles: [makeVehicle({ plannerId: 'u-pl', dispatchTeamId: current })],
        teams,
        plannerTeams: { 'u-pl': 't-plan' },
      });
      const out = await svc.update('v-1', { notes: 'x' }, [], makeAuth('admin', 'a-1'));
      expect(out.dispatchTeamId).toBe('t-plan');
      expect(vehiclesRepo.update).toHaveBeenCalledWith(
        'v-1',
        expect.objectContaining({ dispatchTeamId: 't-plan', notes: 'x' }),
      );
    });

    it('update: a vehicle already in the planista team gets no team write', async () => {
      const { svc, vehiclesRepo } = buildService({
        vehicles: [makeVehicle({ plannerId: 'u-pl', dispatchTeamId: 't-plan' })],
        teams,
        plannerTeams: { 'u-pl': 't-plan' },
      });
      await svc.update('v-1', { notes: 'x' }, [], makeAuth('admin', 'a-1'));
      const patch = (vehiclesRepo.update as jest.Mock).mock.calls[0]?.[1] as Record<string, unknown>;
      expect(patch).not.toHaveProperty('dispatchTeamId');
    });

    it.each([
      ['without a team', {}],
      ['in an INACTIVE team', { 'u-pl': 't-dead' }],
    ])('update: a planista %s → the sent team works as before (validated)', async (_label, plannerTeams) => {
      const { svc } = buildService({
        vehicles: [makeVehicle({ plannerId: 'u-pl', dispatchTeamId: 't-1' })],
        teams,
        plannerTeams,
      });
      const out = await svc.update('v-1', { dispatchTeamId: 't-plan' }, [], makeAuth('admin', 'a-1'));
      expect(out.dispatchTeamId).toBe('t-plan');
      await expect(
        svc.update('v-1', { dispatchTeamId: 't-dead' }, [], makeAuth('admin', 'a-1')),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('update: a planista without a team and no team in the PATCH → the team is untouched', async () => {
      const { svc, vehiclesRepo } = buildService({
        vehicles: [makeVehicle({ plannerId: 'u-pl', dispatchTeamId: 't-1' })],
        teams,
      });
      const out = await svc.update('v-1', { notes: 'x' }, [], makeAuth('admin', 'a-1'));
      expect(out.dispatchTeamId).toBe('t-1');
      const patch = (vehiclesRepo.update as jest.Mock).mock.calls[0]?.[1] as Record<string, unknown>;
      expect(patch).not.toHaveProperty('dispatchTeamId');
    });

    it('update: a vehicle without a planista → the sent team is applied', async () => {
      const { svc } = buildService({
        vehicles: [makeVehicle({ plannerId: null, dispatchTeamId: 't-1' })],
        teams,
      });
      const out = await svc.update('v-1', { dispatchTeamId: 't-plan' }, [], makeAuth('admin', 'a-1'));
      expect(out.dispatchTeamId).toBe('t-plan');
    });
  });

  // ── Stage A (2026-11-13) — a vehicle without a planista and a team ──

  describe('a vehicle without a planista / team (stage A)', () => {
    const PLAN_TEAM = makeTeam({ id: 't-plan', name: '1.2.5' });
    const DEAD_TEAM = makeTeam({ id: 't-dead', name: '9.9.9', active: false });
    const teams = [makeTeam({ id: 't-1' }), PLAN_TEAM, DEAD_TEAM];
    const ADMIN = makeAuth('admin', 'a-1');

    async function inAudit<T>(fn: () => Promise<T>): Promise<{ out: T; store: AuditContextStore }> {
      const store: AuditContextStore = { actor: 'system', ipAddress: null };
      const out = await AuditContext.run(store, fn);
      return { out, store };
    }

    async function rejection(promise: Promise<unknown>): Promise<unknown> {
      return promise.then(
        () => null,
        (e: unknown) => e,
      );
    }

    function codeOf(err: unknown): unknown {
      const body = (err as { getResponse(): unknown }).getResponse() as {
        extensions?: { code?: unknown };
      };
      return body.extensions?.code;
    }

    describe('create', () => {
      it.each([
        ['both null («na razie brak»)', { plannerId: null, dispatchTeamId: null }],
        ['both absent', { plannerId: undefined, dispatchTeamId: undefined }],
      ])('%s → no planista, no team, no role lookup; awaitingAssignment', async (_label, fields) => {
        const users = makeUsersRepo([]);
        const vehiclesRepo = makeVehiclesRepo([]);
        const svc = new VehiclesService(
          vehiclesRepo,
          users,
          makeCarriersRepo([makeCarrier()]),
          makeAttachmentsRepo(),
          makeStorage(),
          makeTeamsRepo(teams),
          makeGpsLink(),
        );
        const out = await svc.create(ADMIN, createDto(fields), []);
        // `plannerId: null` → the repository writes no `create` journal row
        // (VehiclesRepository.create — vehicles.planner-transfer.spec).
        expect(vehiclesRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({ plannerId: null, dispatchTeamId: null }),
        );
        expect(users.findById).not.toHaveBeenCalled();
        expect(out).toMatchObject({ plannerId: null, dispatchTeamId: null, awaitingAssignment: true });
      });

      it('no planista + a manual team → that team (validated: inactive → 422)', async () => {
        const { svc } = buildService({ carriers: [makeCarrier()], teams });
        const out = await svc.create(ADMIN, createDto({ plannerId: null, dispatchTeamId: 't-1' }), []);
        expect(out).toMatchObject({ plannerId: null, dispatchTeamId: 't-1', awaitingAssignment: true });
        await expect(
          svc.create(ADMIN, createDto({ plateNumber: 'WA0003', plannerId: null, dispatchTeamId: 't-dead' }), []),
        ).rejects.toThrow(UnprocessableEntityException);
      });

      it.each([
        ['without a team', {}],
        ['in an INACTIVE team', { 'u-pl': 't-dead' }],
      ])('a planista %s + «Bez zespołu» (null) → planista set, team null', async (_label, plannerTeams) => {
        const { svc } = buildService({ carriers: [makeCarrier()], users: makeValidPeople(), teams, plannerTeams });
        const out = await svc.create(ADMIN, createDto({ dispatchTeamId: null }), []);
        expect(out).toMatchObject({ plannerId: 'u-pl', dispatchTeamId: null, awaitingAssignment: true });
      });

      it('a planista WITH an active team + null → his team (T2 wins), assigned', async () => {
        const { svc } = buildService({
          carriers: [makeCarrier()],
          users: makeValidPeople(),
          teams,
          plannerTeams: { 'u-pl': 't-plan' },
        });
        const out = await svc.create(ADMIN, createDto({ dispatchTeamId: null }), []);
        expect(out).toMatchObject({ plannerId: 'u-pl', dispatchTeamId: 't-plan', awaitingAssignment: false });
      });
    });

    describe('first planista via PATCH', () => {
      it('success: conditional write + journal by the caller; his active team comes along; audited', async () => {
        const { svc, vehiclesRepo } = buildService({
          vehicles: [makeVehicle({ plannerId: null, dispatchTeamId: null })],
          users: makeValidPeople(),
          teams,
          plannerTeams: { 'u-pl': 't-plan' },
        });
        // The real repository re-reads the team relation with the row.
        const realUpdate = (vehiclesRepo.update as jest.Mock).getMockImplementation()!;
        (vehiclesRepo.update as jest.Mock).mockImplementation(
          async (id: string, patch: Record<string, unknown>) => {
            const row = (await realUpdate(id, patch)) as VehicleRow;
            return patch.dispatchTeamId === 't-plan'
              ? { ...row, dispatchTeam: { id: 't-plan', name: '1.2.5', active: true, dispatchers: [] } }
              : row;
          },
        );
        // A stale «Zespół» value next to it is ignored — the planista's team wins.
        const { out, store } = await inAudit(() =>
          svc.update('v-1', { plannerId: 'u-pl', dispatchTeamId: 't-1' }, [], ADMIN),
        );
        expect(vehiclesRepo.assignFirstPlanner).toHaveBeenCalledWith('v-1', {
          plannerId: 'u-pl',
          actorId: 'a-1',
          at: expect.any(Date),
        });
        expect(vehiclesRepo.update).toHaveBeenCalledWith('v-1', expect.objectContaining({ dispatchTeamId: 't-plan' }));
        const patch = (vehiclesRepo.update as jest.Mock).mock.calls[0]?.[1] as Record<string, unknown>;
        expect(patch).not.toHaveProperty('plannerId');
        expect(out).toMatchObject({ plannerId: 'u-pl', dispatchTeamId: 't-plan', awaitingAssignment: false });
        expect(store.metadata).toMatchObject({
          plannerAssignment: { source: 'assign', plannerId: 'u-pl', plannerLogin: 'plan', plannerName: 'Plan' },
          dispatchTeamChange: { from: null, to: { id: 't-plan', name: '1.2.5' } },
          ignoredDispatchTeamId: 't-1',
        });
      });

      it('a planista without an active team → the team stays manual (untouched / from the PATCH)', async () => {
        const { svc, vehiclesRepo } = buildService({
          vehicles: [makeVehicle({ plannerId: null, dispatchTeamId: 't-1' })],
          users: makeValidPeople(),
          teams,
        });
        const { out, store } = await inAudit(() => svc.update('v-1', { plannerId: 'u-pl' }, [], ADMIN));
        expect(out).toMatchObject({ plannerId: 'u-pl', dispatchTeamId: 't-1', awaitingAssignment: false });
        const patch = (vehiclesRepo.update as jest.Mock).mock.calls[0]?.[1] as Record<string, unknown>;
        expect(patch).not.toHaveProperty('dispatchTeamId');
        expect(store.metadata ?? {}).not.toHaveProperty('dispatchTeamChange');
      });

      it('a planista without a team, a vehicle without a team → still awaiting (no team)', async () => {
        const { svc } = buildService({
          vehicles: [makeVehicle({ plannerId: null, dispatchTeamId: null })],
          users: makeValidPeople(),
          teams,
        });
        const out = await svc.update('v-1', { plannerId: 'u-pl', dispatchTeamId: null }, [], ADMIN);
        expect(out).toMatchObject({ plannerId: 'u-pl', dispatchTeamId: null, awaitingAssignment: true });
      });

      it('lost race (the conditional write matched nothing) → 409 VEHICLE_PLANNER_ALREADY_ASSIGNED, nothing else written', async () => {
        const { svc, vehiclesRepo } = buildService({
          vehicles: [makeVehicle({ plannerId: null })],
          users: makeValidPeople(),
          teams,
        });
        (vehiclesRepo.assignFirstPlanner as jest.Mock).mockResolvedValueOnce(false);
        const err = await rejection(svc.update('v-1', { plannerId: 'u-pl', notes: 'x' }, [], ADMIN));
        expect(err).toBeInstanceOf(ConflictException);
        expect(codeOf(err)).toBe('VEHICLE_PLANNER_ALREADY_ASSIGNED');
        expect(vehiclesRepo.update).not.toHaveBeenCalled();
      });

      it('a leftover open journal row (P2002 on the partial unique) → the same 409', async () => {
        const { svc, vehiclesRepo } = buildService({
          vehicles: [makeVehicle({ plannerId: null })],
          users: makeValidPeople(),
          teams,
        });
        (vehiclesRepo.assignFirstPlanner as jest.Mock).mockRejectedValueOnce(
          Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['vehicleId'] } }),
        );
        const err = await rejection(svc.update('v-1', { plannerId: 'u-pl' }, [], ADMIN));
        expect(codeOf(err)).toBe('VEHICLE_PLANNER_ALREADY_ASSIGNED');
      });

      it.each([
        ['not a planista', [makeUser({ id: 'u-x', role: 'opiekun' })]],
        ['an inactive planista', [makeUser({ id: 'u-x', active: false })]],
        ['an unknown user', []],
      ])('%s → 422 like on create, nothing written', async (_label, users) => {
        const { svc, vehiclesRepo } = buildService({
          vehicles: [makeVehicle({ plannerId: null })],
          users,
          teams,
        });
        await expect(svc.update('v-1', { plannerId: 'u-x' }, [], ADMIN)).rejects.toThrow(
          UnprocessableEntityException,
        );
        expect(vehiclesRepo.assignFirstPlanner).not.toHaveBeenCalled();
        expect(vehiclesRepo.update).not.toHaveBeenCalled();
      });

      it.each([
        ['another planista', 'u-pl'],
        ['the same planista', 'u-cur'],
        ['null (taking him off is stage B)', null],
      ])(
        'a vehicle WITH a planista: %s → the old 422 VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER, nothing written',
        async (_label, plannerId) => {
          const { svc, vehiclesRepo } = buildService({
            vehicles: [makeVehicle({ plannerId: 'u-cur', dispatchTeamId: 't-1' })],
            users: [...makeValidPeople(), makeUser({ id: 'u-cur' })],
            teams,
          });
          const err = await rejection(svc.update('v-1', { plannerId, notes: 'x' }, [], ADMIN));
          expect(err).toBeInstanceOf(UnprocessableEntityException);
          expect(codeOf(err)).toBe('VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER');
          expect(vehiclesRepo.assignFirstPlanner).not.toHaveBeenCalled();
          expect(vehiclesRepo.update).not.toHaveBeenCalled();
        },
      );

      it('plannerId null on a vehicle WITHOUT a planista → no-op, the rest of the PATCH applies', async () => {
        const { svc, vehiclesRepo } = buildService({
          vehicles: [makeVehicle({ plannerId: null, dispatchTeamId: 't-1' })],
          teams,
        });
        const out = await svc.update('v-1', { plannerId: null, notes: 'x' }, [], ADMIN);
        expect(vehiclesRepo.assignFirstPlanner).not.toHaveBeenCalled();
        expect(out).toMatchObject({ plannerId: null, notes: 'x' });
      });
    });

    describe('dispatchTeamId: null in PATCH', () => {
      it.each([
        ['no planista', null, {}],
        ['a planista without a team', 'u-pl', {}],
        ['a planista in an INACTIVE team', 'u-pl', { 'u-pl': 't-dead' }],
      ])('manual mode (%s) → the team is cleared', async (_label, plannerId, plannerTeams) => {
        const { svc, vehiclesRepo } = buildService({
          vehicles: [makeVehicle({ plannerId, dispatchTeamId: 't-1' })],
          teams,
          plannerTeams,
        });
        const out = await svc.update('v-1', { dispatchTeamId: null }, [], ADMIN);
        expect(vehiclesRepo.update).toHaveBeenCalledWith('v-1', expect.objectContaining({ dispatchTeamId: null }));
        expect(out).toMatchObject({ dispatchTeamId: null, awaitingAssignment: true });
      });

      it('a planista WITH an active team → null is ignored, the team stays', async () => {
        const { svc, vehiclesRepo } = buildService({
          vehicles: [makeVehicle({ plannerId: 'u-pl', dispatchTeamId: 't-plan' })],
          teams,
          plannerTeams: { 'u-pl': 't-plan' },
        });
        const out = await svc.update('v-1', { dispatchTeamId: null }, [], ADMIN);
        const patch = (vehiclesRepo.update as jest.Mock).mock.calls[0]?.[1] as Record<string, unknown>;
        expect(patch).not.toHaveProperty('dispatchTeamId');
        expect(out).toMatchObject({ dispatchTeamId: 't-plan', awaitingAssignment: false });
      });
    });

    describe('awaitingAssignment on the read DTO', () => {
      const TEAM_REF = { id: 't-1', name: '1.1.13', active: true, dispatchers: [] };
      const PLANNER_REF = { id: 'u-pl', login: 'plan', name: 'Plan', team: null };

      async function readAs(viewer: AuthUser, row: Partial<VehicleRow>) {
        const { svc } = buildService({ vehicles: [makeVehicle(row)] });
        return svc.getById(viewer, 'v-1');
      }

      it.each([
        ['no planista', { plannerId: null, planner: null, dispatchTeamId: 't-1', dispatchTeam: TEAM_REF }],
        ['no team', { plannerId: 'u-pl', planner: PLANNER_REF, dispatchTeamId: null, dispatchTeam: null }],
      ])('carrier, %s → the flag only: planista and team blanked', async (_label, row) => {
        const dto = await readAs(makeAuth('przewoznik', 'u-c-1'), row);
        expect(dto).toMatchObject({
          awaitingAssignment: true,
          plannerId: null,
          planner: null,
          dispatchTeamId: null,
          dispatchTeam: null,
        });
      });

      it('staff see the same vehicle as it is', async () => {
        const dto = await readAs(makeAuth('admin', 'a-1'), {
          plannerId: null,
          planner: null,
          dispatchTeamId: 't-1',
          dispatchTeam: TEAM_REF,
        });
        expect(dto).toMatchObject({ awaitingAssignment: true, plannerId: null, dispatchTeamId: 't-1' });
        expect(dto.dispatchTeam).toEqual(TEAM_REF);
      });

      it('an assigned vehicle (even in an INACTIVE team) is not awaiting; the carrier sees it unchanged', async () => {
        const dto = await readAs(makeAuth('przewoznik', 'u-c-1'), {
          plannerId: 'u-pl',
          planner: PLANNER_REF,
          dispatchTeamId: 't-1',
          dispatchTeam: { ...TEAM_REF, active: false },
        });
        expect(dto).toMatchObject({ awaitingAssignment: false, plannerId: 'u-pl', dispatchTeamId: 't-1' });
        expect(dto.planner).toEqual(PLANNER_REF);
      });
    });
  });

  it('translates duplicate (carrierId, plateNumber) into 409', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ carrierId: 'c-1', plateNumber: 'WA0001' })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ plateNumber: 'WA0001' }),
        // No required attachment for a base create — the flow reaches the
        // duplicate-detection step and returns 409, not 422.
        [],
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('opiekun cannot write to a carrier they do not own', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier({ id: 'c-other', opiekunId: 'op-2' })],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(
        makeAuth('opiekun', 'op-1'),
        createDto({ carrierId: 'c-other' }),
        [],
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('przewoznik can create only on their own carrier', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier({ id: 'c-mine', userId: 'u-self' })],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(
        makeAuth('przewoznik', 'u-self'),
        createDto({ carrierId: 'c-mine' }),
        [],
      ),
    ).resolves.toMatchObject({ plateNumber: 'WA0002' });
  });

  // ── Create — HARD fuelCard ⇒ agreement cross-field rule ────
  // A fuel card mandates the porozumienie FLAG (save-blocking, 422). This is
  // the HARD gate on the FLAG only — UNRELATED to the soft, derived
  // `fuelCardBlocked` badge (missing porozumienie SCAN), which is left
  // untouched. Keep the Zod refine message and the service message aligned:
  // 'Karta paliwowa wymaga zaznaczenia porozumienia'.

  it('create with fuelCard=true and agreement=false → 422 (karta paliwowa wymaga porozumienia)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({
          fuelCard: true,
          fuelCardNumber: '1234567890123456',
          fuelCardExpiry: '2030-01-01',
          fuelCardPin: '1234',
          agreement: false,
        }),
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('create with fuelCard=true and agreement omitted → 422 (absent counts as false)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({
          fuelCard: true,
          fuelCardNumber: '1234567890123456',
          fuelCardExpiry: '2030-01-01',
          fuelCardPin: '1234',
        }),
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('create with fuelCard=true and agreement=true succeeds', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({
          fuelCard: true,
          fuelCardNumber: '1234567890123456',
          fuelCardExpiry: '2030-01-01',
          fuelCardPin: '1234',
          agreement: true,
        }),
        [],
      ),
      // The create passing (no throw) is the assertion — the in-memory mock
      // repo echoes a fixed fixture row and doesn't round-trip fuelCard, so we
      // assert on plateNumber only (mirrors the neighboring create tests).
    ).resolves.toMatchObject({ plateNumber: 'WA0002' });
  });

  // ── Update — HARD fuelCard ⇒ agreement over the effective post-patch state ──

  it('update setting fuelCard=true on an agreement=false vehicle → 422 (agreement absent from payload)', async () => {
    const { svc } = buildService({
      vehicles: [
        makeVehicle({ id: 'v-1', fuelCard: false, agreement: false }),
      ],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.update(
        'v-1',
        {
          fuelCard: true,
          fuelCardNumber: '1234567890123456',
          fuelCardExpiry: '2030-01-01',
          fuelCardPin: '1234',
        },
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('update setting fuelCard=true on an agreement=null vehicle → 422 (null counts as false)', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1', fuelCard: false, agreement: null })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.update(
        'v-1',
        {
          fuelCard: true,
          fuelCardNumber: '1234567890123456',
          fuelCardExpiry: '2030-01-01',
          fuelCardPin: '1234',
        },
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('update setting agreement=false on a fuelCard=true vehicle → 422 (inverse edit, fuelCard absent)', async () => {
    const { svc } = buildService({
      vehicles: [
        makeVehicle({
          id: 'v-1',
          fuelCard: true,
          fuelCardNumber: '1234567890123456',
          fuelCardExpiry: NOW,
          fuelCardPin: '1234',
          agreement: true,
        }),
      ],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.update('v-1', { agreement: false }, []),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('update setting fuelCard=false on an agreement=false vehicle → ok (no card, no porozumienie needed)', async () => {
    const { svc } = buildService({
      vehicles: [
        makeVehicle({
          id: 'v-1',
          fuelCard: true,
          fuelCardNumber: '1234567890123456',
          fuelCardExpiry: NOW,
          fuelCardPin: '1234',
          agreement: false,
        }),
      ],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.update('v-1', { fuelCard: false }, []),
    ).resolves.toMatchObject({ id: 'v-1', fuelCard: false });
  });

  // ── Create — required-attachment rule ──────────────────────

  // NOTE (2026-07): the `contract` (umowa) attachment — and the `contract`
  // category itself — was removed; porozumienie (category `agreement`, SOFT)
  // never blocks a save. NOTE (2026-10-29, docs/30 §3 row 6): kabotaż left the
  // vehicle — no `cabotageDe` flag, no `cabotage_de_insurance` scan rule. A
  // base create needs NO attachment; only gps-when-device is conditional.
  // NOTE (2026-11-12): vehicle files have NO expiry (`DOCUMENT_EXPIRY_RULE.vehicle`
  // = `none`) — no `gpsExpiresAt` / `agreementExpiresAt` in the DTO any more
  // (the controller's coercion drops a stale tab's legacy parts).

  it('create with an attachment uploads it to storage without an expiry, approved, by the actor', async () => {
    const { svc, storage, attachmentsRepo } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    const out = await svc.create(makeAuth('admin', 'a-1'), createDto(), [makeUpload('agreement')]);
    expect(out.plateNumber).toBe('WA0002');
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(attachmentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'agreement',
        status: 'approved',
        uploadedById: 'a-1',
      }),
    );
    // The repository input carries no date at all (the row keeps NULL).
    const input = (attachmentsRepo.create as jest.Mock).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input).not.toHaveProperty('expiresAt');
  });

  it('create with NO attachment succeeds (no unconditional attachment rule)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(makeAuth('admin', 'a-1'), createDto(), []),
    ).resolves.toMatchObject({ plateNumber: 'WA0002' });
  });

  it('the vehicle DTO no longer carries the kabotaż flags (docs/30 §3 row 6)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    const out = await svc.create(makeAuth('admin', 'a-1'), createDto(), []);
    expect(Object.keys(out)).not.toContain('cabotageDe');
    expect(Object.keys(out)).not.toContain('cabotageFr');
  });

  it('a gps + an agreement file without any date part are stored (no DOCUMENT_EXPIRY_REQUIRED any more)', async () => {
    const { svc, attachmentsRepo } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(makeAuth('admin', 'a-1'), createDto({ gpsDeviceNumber: '+48600100200' }), [
        makeUpload('gps'),
        makeUpload('agreement'),
      ]),
    ).resolves.toMatchObject({ plateNumber: 'WA0002' });
    expect(attachmentsRepo.create).toHaveBeenCalledTimes(2);
  });

  it('gpsDeviceNumber set ⇒ requires a gps attachment (422 when missing)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ gpsDeviceNumber: '+48600100200' }),
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('gpsDeviceNumber + gps file succeeds', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ gpsDeviceNumber: '+48600100200' }),
        [makeUpload('gps')],
      ),
    ).resolves.toMatchObject({ plateNumber: 'WA0002' });
  });

  it('required-attachment rule is checked BEFORE the vehicle is created', async () => {
    const vehiclesRepo = makeVehiclesRepo([]);
    const svc = new VehiclesService(
      vehiclesRepo,
      makeUsersRepo(makeValidPeople()),
      makeCarriersRepo([makeCarrier()]),
      makeAttachmentsRepo([]),
      makeStorage(),
      makeTeamsRepo(),
      makeGpsLink(),
    );
    // gpsDeviceNumber set but no `gps` attachment → must 422 before any vehicle
    // row is created.
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ gpsDeviceNumber: '+48600100200' }),
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(vehiclesRepo.create).not.toHaveBeenCalled();
  });

  it('rolls back the vehicle + uploaded objects when an attachment insert fails', async () => {
    const storage = makeStorage();
    const vehiclesRepo = makeVehiclesRepo([]);
    const attachmentsRepo = makeAttachmentsRepo([]);
    (attachmentsRepo.create as jest.Mock).mockRejectedValueOnce(
      new Error('db down'),
    );
    const svc = new VehiclesService(
      vehiclesRepo,
      makeUsersRepo(makeValidPeople()),
      makeCarriersRepo([makeCarrier()]),
      attachmentsRepo,
      storage,
      makeTeamsRepo(),
      makeGpsLink(),
    );
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ gpsDeviceNumber: '+48600100200' }),
        // umowa GPS scan: passes the required-attachment assert so we reach the
        // attachment-insert step that the mock rejects.
        [makeUpload('gps')],
      ),
    ).rejects.toThrow('db down');
    // first upload's object cleaned up, vehicle row removed.
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(vehiclesRepo.hardDelete).toHaveBeenCalledTimes(1);
  });

  it('logs failed rollback steps as single structured objects (no pino-style second arg)', async () => {
    // 2026-08-14 logging audit, item 21.
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const storage = makeStorage();
    (storage.delete as jest.Mock).mockRejectedValueOnce(new Error('minio down'));
    const vehiclesRepo = makeVehiclesRepo([]);
    (vehiclesRepo.hardDelete as jest.Mock).mockRejectedValueOnce('fk blocked');
    const attachmentsRepo = makeAttachmentsRepo([]);
    (attachmentsRepo.create as jest.Mock).mockRejectedValueOnce(
      new Error('db down'),
    );
    const svc = new VehiclesService(
      vehiclesRepo,
      makeUsersRepo(makeValidPeople()),
      makeCarriersRepo([makeCarrier()]),
      attachmentsRepo,
      storage,
      makeTeamsRepo(),
      makeGpsLink(),
    );
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ gpsDeviceNumber: '+48600100200' }),
        [makeUpload('gps')],
      ),
    ).rejects.toThrow('db down');

    expect(error.mock.calls.map((c) => c.length)).toEqual([1, 1]);
    expect(error.mock.calls[0]![0]).toEqual({
      msg: 'rollback: failed to remove vehicle attachment storage object',
      key: expect.stringMatching(/^vehicles\//),
      err: { name: 'Error', message: 'minio down', stack: expect.any(String) },
    });
    // A non-Error rejection is still serialised, never dropped.
    expect(error.mock.calls[1]![0]).toEqual({
      msg: 'rollback: failed to remove vehicle row',
      vehicleId: expect.any(String),
      err: { name: 'NonError', message: 'fk blocked' },
    });
    error.mockRestore();
  });

  // ── File-type / size validation (collectAndValidateUploads) ──

  it('rejects a disallowed MIME type with 422', () => {
    expect(() =>
      collectAndValidateUploads({
        agreement: [
          {
            fieldname: 'agreement',
            originalname: 'evil.exe',
            mimetype: 'application/x-msdownload',
            size: 10,
            buffer: Buffer.from('x'),
          },
        ],
      }),
    ).toThrow(UnprocessableEntityException);
  });

  it('rejects an oversized file (>10 MB) with 422', () => {
    expect(() =>
      collectAndValidateUploads({
        agreement: [
          {
            fieldname: 'agreement',
            originalname: 'huge.pdf',
            mimetype: 'application/pdf',
            size: 11 * 1024 * 1024,
            buffer: Buffer.alloc(0),
          },
        ],
      }),
    ).toThrow(UnprocessableEntityException);
  });

  it('accepts jpeg / png / webp / pdf and tags them by category; ignores the removed kabotaż field', () => {
    const uploads = collectAndValidateUploads({
      agreement: [
        {
          fieldname: 'agreement',
          originalname: 'a.jpg',
          mimetype: 'image/jpeg',
          size: 10,
          buffer: Buffer.from('x'),
        },
      ],
      gps: [
        {
          fieldname: 'gps',
          originalname: 'g.webp',
          mimetype: 'image/webp',
          size: 10,
          buffer: Buffer.from('x'),
        },
      ],
      cabotageDeInsurance: [
        {
          fieldname: 'cabotageDeInsurance',
          originalname: 'c.pdf',
          mimetype: 'application/pdf',
          size: 10,
          buffer: Buffer.from('x'),
        },
      ],
    });
    expect(uploads.map((u) => u.category).sort()).toEqual(['agreement', 'gps']);
  });

  // ── Update — required-attachment rule over the post-update set ──

  // NOTE: on update only gps-when-device triggers a required attachment, over
  // the APPROVED live files (docs/30 §3 row 3).

  it('update setting gpsDeviceNumber with only a PENDING gps file → 422', async () => {
    const pending = makeRowAttachment({ id: 'att-p', category: 'gps', status: 'pending' });
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1', attachments: [pending] })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.update('v-1', { gpsDeviceNumber: '+48600100200' }, []),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('update setting gpsDeviceNumber is satisfied by an APPROVED live gps file', async () => {
    const approved = makeRowAttachment({ id: 'att-a', category: 'gps' });
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1', attachments: [approved] })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.update('v-1', { gpsDeviceNumber: '+48600100200' }, []),
    ).resolves.toMatchObject({ id: 'v-1', gpsDevice: { number: '+48600100200', status: 'uzywany' } });
  });

  it('update rejects removing the only approved gps file while the device stays (422)', async () => {
    const att = makeRowAttachment({ id: 'att-1', category: 'gps' });
    const gps = new InMemoryGpsDevicesRepository({
      devices: [fakeDevice({ id: 'gps-1', number: 'TRK-1', status: 'uzywany', vehicleId: 'v-1' })],
    });
    const { svc } = buildService({
      vehicles: [
        makeVehicle({ id: 'v-1', attachments: [att] }),
      ],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
      attachments: [makeAttachmentRow({ id: 'att-1', category: 'gps' })],
      gps,
    });
    await expect(
      svc.update('v-1', { removeAttachmentIds: ['att-1'] }, [], makeAuth('admin')),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('a vehicle without a registry device needs no umowa; the DTO has no gpsMobilePhone key (docs/31 stage 12)', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    const out = await svc.update('v-1', { notes: 'x' }, [], makeAuth('admin'));
    expect(out.gpsDevice).toBeNull();
    expect(out).not.toHaveProperty('gpsMobilePhone');
  });

  it('«+ opłaty drogowe» is a plain passthrough on PATCH — ticked and unticked again', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    expect((await svc.update('v-1', { ratesPlusTolls: true }, [], makeAuth('admin'))).ratesPlusTolls).toBe(true);
    expect((await svc.update('v-1', { ratesPlusTolls: false }, [], makeAuth('admin'))).ratesPlusTolls).toBe(false);
  });

  it('update records the uploader of new files (PATCH no longer loses uploadedById); no expiry', async () => {
    const { svc, attachmentsRepo } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await svc.update('v-1', {}, [makeUpload('agreement')], makeAuth('opiekun', 'op-7'));
    expect(attachmentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadedById: 'op-7',
        status: 'approved',
      }),
    );
    const input = (attachmentsRepo.create as jest.Mock).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input).not.toHaveProperty('expiresAt');
  });

  it('update allows removing an attachment when a new one is uploaded in the same request', async () => {
    const att = makeRowAttachment({ id: 'att-1', category: 'agreement' });
    const { svc, attachmentsRepo } = buildService({
      vehicles: [makeVehicle({ id: 'v-1', attachments: [att] })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
      attachments: [makeAttachmentRow({ id: 'att-1', category: 'agreement' })],
    });
    await expect(
      svc.update(
        'v-1',
        { removeAttachmentIds: ['att-1'] },
        [makeUpload('agreement')],
        makeAuth('admin'),
      ),
    ).resolves.toMatchObject({ id: 'v-1' });
    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith('att-1');
    expect(attachmentsRepo.create).toHaveBeenCalledTimes(1);
  });

  it('update rejects a removeAttachmentId that is not on this vehicle (404)', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
      attachments: [
        makeAttachmentRow({ id: 'att-other', vehicleId: 'v-OTHER' }),
      ],
    });
    await expect(
      svc.update('v-1', { removeAttachmentIds: ['att-other'] }, [], makeAuth('admin')),
    ).rejects.toThrow(NotFoundException);
  });

  // ── removeAttachmentIds needs carrier_documents.delete (admin and the carrier's opiekun since 2026-11-12) ──

  /** A vehicle with one approved agreement file — what the removal tests aim at. */
  function removalFixture() {
    const att = makeRowAttachment({ id: 'att-1', category: 'agreement' });
    return buildService({
      vehicles: [makeVehicle({ id: 'v-1', attachments: [att] })],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
      attachments: [makeAttachmentRow({ id: 'att-1', category: 'agreement' })],
    });
  }

  /** Runs the update, expects the 403 ATTACHMENT_REMOVE_FORBIDDEN, returns nothing. */
  async function expectRemoveForbidden(run: () => Promise<unknown>): Promise<void> {
    const err = await run().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      extensions: { code: ATTACHMENT_REMOVE_FORBIDDEN },
    });
  }

  it('update: an opiekun with carrier_documents.delete revoked (B6) + removeAttachmentIds → 403 before anything is read or written', async () => {
    const { svc, storage, attachmentsRepo, vehiclesRepo } = removalFixture();

    await expectRemoveForbidden(() =>
      svc.update(
        'v-1',
        { notes: 'zmiana', removeAttachmentIds: ['att-1'] },
        [makeUpload('agreement')],
        withoutPermission(makeAuth('opiekun', 'op-7'), 'carrier_documents.delete'),
      ),
    );

    expect(vehiclesRepo.findById).not.toHaveBeenCalled();
    expect(attachmentsRepo.findById).not.toHaveBeenCalled();
    expect(vehiclesRepo.update).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(attachmentsRepo.create).not.toHaveBeenCalled();
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('update: a non-holder naming an id that does not exist gets the same 403, never a 404', async () => {
    const { svc, attachmentsRepo } = removalFixture();

    await expectRemoveForbidden(() =>
      svc.update(
        'v-1',
        { removeAttachmentIds: ['att-missing'] },
        [],
        withoutPermission(makeAuth('opiekun'), 'carrier_documents.delete'),
      ),
    );
    expect(attachmentsRepo.findById).not.toHaveBeenCalled();
  });

  it('update: the check reads the permission, not the role — an admin without carrier_documents.delete is refused', async () => {
    const { svc, attachmentsRepo } = removalFixture();

    await expectRemoveForbidden(() =>
      svc.update(
        'v-1',
        { removeAttachmentIds: ['att-1'] },
        [],
        withoutPermission(makeAuth('admin'), 'carrier_documents.delete'),
      ),
    );
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('update: without an actor a removal fails closed (403)', async () => {
    const { svc, attachmentsRepo } = removalFixture();

    await expectRemoveForbidden(() => svc.update('v-1', { removeAttachmentIds: ['att-1'] }, []));
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('update: opiekun adding a new file with no (or an empty) removal list still works', async () => {
    const { svc, attachmentsRepo } = removalFixture();

    await expect(
      svc.update(
        'v-1',
        { removeAttachmentIds: [] },
        [makeUpload('agreement')],
        makeAuth('opiekun', 'op-7'),
      ),
    ).resolves.toMatchObject({ id: 'v-1' });
    expect(attachmentsRepo.create).toHaveBeenCalledTimes(1);
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('update: opiekun (holder since 2026-11-12) removes and adds a new file — old one soft-deleted, new one stored', async () => {
    const { svc, storage, attachmentsRepo, vehiclesRepo } = removalFixture();

    await expect(
      svc.update(
        'v-1',
        { notes: 'zmiana', removeAttachmentIds: ['att-1'] },
        [makeUpload('agreement')],
        makeAuth('opiekun', 'op-7'),
      ),
    ).resolves.toMatchObject({ id: 'v-1' });
    expect(vehiclesRepo.update).toHaveBeenCalledWith('v-1', expect.objectContaining({ notes: 'zmiana' }));
    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith('att-1');
    expect(attachmentsRepo.create).toHaveBeenCalledTimes(1);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('update: admin (holder) removes — the file is soft-deleted', async () => {
    const { svc, attachmentsRepo } = removalFixture();

    await expect(
      svc.update('v-1', { removeAttachmentIds: ['att-1'] }, [], makeAuth('admin')),
    ).resolves.toMatchObject({ id: 'v-1' });
    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith('att-1');
  });


  // ── Attachment endpoints ──────────────────────────────────

  it('listAttachments returns DTOs without the internal storageKey', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      attachments: [makeAttachmentRow({ id: 'att-1', vehicleId: 'v-1' })],
    });
    const list = await svc.listAttachments('v-1');
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('storageKey');
    expect(list[0]?.id).toBe('att-1');
  });

  it('downloadAttachment streams via storage and rejects a foreign attachment', async () => {
    const storage = makeStorage();
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      attachments: [makeAttachmentRow({ id: 'att-1', vehicleId: 'v-1' })],
      storage,
    });
    const res = await svc.downloadAttachment('v-1', 'att-1');
    expect(res.fileName).toBe('porozumienie.pdf');
    expect(storage.getObject).toHaveBeenCalledWith(
      'vehicles/v-1/agreement/file.pdf',
    );
    await expect(
      svc.downloadAttachment('v-1', 'att-missing'),
    ).rejects.toThrow(NotFoundException);
  });

  it('deleteAttachment soft-deletes the row and keeps the storage object (the rule for every user delete, decision 2026-11-04)', async () => {
    const storage = makeStorage();
    const { svc, attachmentsRepo } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      attachments: [makeAttachmentRow({ id: 'att-1', vehicleId: 'v-1' })],
      storage,
    });
    await svc.deleteAttachment('v-1', 'att-1');
    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith('att-1');
    expect(storage.delete).not.toHaveBeenCalled();
  });

  // ── Attachment expiry edit + attachFile (docs/30 §3 rows 2, 10) ──
  // Vehicle documents have no expiry since 2026-11-12 (rule `none`).

  it.each(['gps', 'agreement'] as const)(
    'updateAttachmentExpiry refuses a date on %s — 422 DOCUMENT_EXPIRY_NOT_ALLOWED, nothing written',
    async (category) => {
      const { svc, attachmentsRepo } = buildService({
        vehicles: [makeVehicle({ id: 'v-1' })],
        attachments: [makeAttachmentRow({ id: 'att-1', vehicleId: 'v-1', category })],
      });
      const err = await catchUnprocessable(() =>
        svc.updateAttachmentExpiry('v-1', 'att-1', '2027-12-31'),
      );
      expect(extensionsOf(err)).toEqual({
        code: DOCUMENT_EXPIRY_NOT_ALLOWED,
        category,
        field: 'expiresAt',
      });
      expect(attachmentsRepo.updateExpiry).not.toHaveBeenCalled();
    },
  );

  it('updateAttachmentExpiry with null clears a date left over on an old row', async () => {
    const { svc, attachmentsRepo } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      attachments: [
        makeAttachmentRow({
          id: 'att-1',
          vehicleId: 'v-1',
          category: 'agreement',
          expiresAt: new Date('2027-01-31T00:00:00.000Z'),
        }),
      ],
    });
    const out = await svc.updateAttachmentExpiry('v-1', 'att-1', null);
    expect(attachmentsRepo.updateExpiry).toHaveBeenCalledWith('att-1', null);
    expect(out).toMatchObject({ id: 'att-1', expiresAt: null, expirySeverity: null });
  });

  it('updateAttachmentExpiry 404s an attachment of another vehicle', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
      attachments: [makeAttachmentRow({ id: 'att-1', vehicleId: 'v-9' })],
    });
    await expect(
      svc.updateAttachmentExpiry('v-1', 'att-1', '2027-01-01'),
    ).rejects.toThrow(NotFoundException);
  });

  it('attachFile stores one file with the given status / uploader and no expiry', async () => {
    const { svc, storage, attachmentsRepo } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
    });
    const out = await svc.attachFile('v-1', 'agreement', makeUpload('agreement').file, {
      status: 'pending',
      uploadedById: 'u-carrier',
    });
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(attachmentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending', uploadedById: 'u-carrier' }),
    );
    expect(out).toMatchObject({ status: 'pending', expiresAt: null, expirySeverity: null });
  });

  it('attachFile removes the stored object when the row insert fails', async () => {
    const { svc, storage, attachmentsRepo } = buildService({
      vehicles: [makeVehicle({ id: 'v-1' })],
    });
    (attachmentsRepo.create as jest.Mock).mockRejectedValueOnce(new Error('db down'));
    await expect(
      svc.attachFile('v-1', 'gps', makeUpload('gps').file, {
        status: 'approved',
        uploadedById: 'a-1',
      }),
    ).rejects.toThrow('db down');
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });

  // ── List / read / lifecycle (existing coverage) ────────────

  it('list for przewoznik forces carrierId=their own', async () => {
    const { svc } = buildService({
      vehicles: [
        makeVehicle({ id: 'v-1', carrierId: 'c-mine' }),
        makeVehicle({ id: 'v-2', carrierId: 'c-other' }),
      ],
      carriers: [makeCarrier({ id: 'c-mine', userId: 'u-self' })],
    });
    const out = await svc.list(makeAuth('przewoznik', 'u-self'), { limit: 50 });
    expect(out.items).toHaveLength(1);
    expect(out.items[0]?.id).toBe('v-1');
  });

  // docs/39 §2 bug B (2026-11-24) — the fake `list` stops at `limit + 1` rows
  // like the repository; with 250 carriers and ours last, the old
  // `list({ limit: 200 }).find(...)` scan answered «Brak profilu przewoźnika».
  it('list for przewoznik resolves a carrier beyond the first 200 (lookup by userId)', async () => {
    const others = Array.from({ length: 249 }, (_, i) =>
      makeCarrier({ id: `c-${i}`, userId: `u-${i}`, login: `pwz-${i}` }),
    );
    const { svc } = buildService({
      vehicles: [
        makeVehicle({ id: 'v-1', carrierId: 'c-old' }),
        makeVehicle({ id: 'v-2', carrierId: 'c-0' }),
      ],
      carriers: [...others, makeCarrier({ id: 'c-old', userId: 'u-old' })],
    });
    const out = await svc.list(makeAuth('przewoznik', 'u-old'), { limit: 50 });
    expect(out.items.map((v) => v.id)).toEqual(['v-1']);
  });

  it('list for przewoznik without a live carrier → 403 «Brak profilu przewoźnika»', async () => {
    const { svc } = buildService({ carriers: [makeCarrier({ id: 'c-mine', userId: 'u-self' })] });
    await expect(
      svc.list(makeAuth('przewoznik', 'u-nobody'), { limit: 50 }),
    ).rejects.toThrow(new ForbiddenException('Brak profilu przewoźnika'));
  });

  // ── T3 (2026-11-13) — dyspozytor in several teams ──────────
  // A dyspozytor sees the vehicles of EVERY team of his dispatcher roster
  // (`AuthUser.teamIds`); none → nothing; a planista's teams change nothing.

  describe('dyspozytor team scope (T3)', () => {
    const FLEET = [
      makeVehicle({ id: 'v-t1', dispatchTeamId: 't-1' }),
      makeVehicle({ id: 'v-t2', dispatchTeamId: 't-2' }),
      makeVehicle({ id: 'v-t3', dispatchTeamId: 't-3' }),
      makeVehicle({ id: 'v-none', dispatchTeamId: null }),
    ];
    const dys = (teamIds: string[]): AuthUser =>
      makeAuthUser('dyspozytor', { sub: 'u-dys', teamIds });

    it('list: two teams → the vehicles of both', async () => {
      const { svc, vehiclesRepo } = buildService({ vehicles: FLEET });
      const out = await svc.list(dys(['t-1', 't-2']), { limit: 50 });
      expect(out.items.map((v) => v.id).sort()).toEqual(['v-t1', 'v-t2']);
      expect(vehiclesRepo.list).toHaveBeenCalledWith(
        expect.objectContaining({ dispatchTeamIds: ['t-1', 't-2'] }),
      );
    });

    it('list: no team → empty, never "all"', async () => {
      const { svc } = buildService({ vehicles: FLEET });
      const out = await svc.list(dys([]), { limit: 50 });
      expect(out.items).toEqual([]);
    });

    it('list: a client dispatchTeamId only narrows inside his teams', async () => {
      const { svc } = buildService({ vehicles: FLEET });
      const mine = await svc.list(dys(['t-1', 't-2']), { limit: 50, dispatchTeamId: 't-2' });
      expect(mine.items.map((v) => v.id)).toEqual(['v-t2']);
      const foreign = await svc.list(dys(['t-1', 't-2']), { limit: 50, dispatchTeamId: 't-3' });
      expect(foreign.items).toEqual([]);
    });

    it('getById: a vehicle of either team is readable; another team / no team → 403', async () => {
      const { svc } = buildService({ vehicles: FLEET });
      await expect(svc.getById(dys(['t-1', 't-2']), 'v-t1')).resolves.toMatchObject({ id: 'v-t1' });
      await expect(svc.getById(dys(['t-1', 't-2']), 'v-t2')).resolves.toMatchObject({ id: 'v-t2' });
      await expect(svc.getById(dys(['t-1', 't-2']), 'v-t3')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.getById(dys(['t-1', 't-2']), 'v-none')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.getById(dys([]), 'v-t1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('a planista in a team still sees only his own vehicles', async () => {
      const { svc } = buildService({
        vehicles: [
          makeVehicle({ id: 'v-own', plannerId: 'u-pl', dispatchTeamId: 't-1' }),
          makeVehicle({ id: 'v-team', plannerId: 'u-other', dispatchTeamId: 't-1' }),
        ],
      });
      const planista = makeAuthUser('planista', { sub: 'u-pl', teamIds: ['t-1'] });
      const out = await svc.list(planista, { limit: 50 });
      expect(out.items.map((v) => v.id)).toEqual(['v-own']);
      await expect(svc.getById(planista, 'v-team')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  it('VehicleDto.planner.team carries the raw planista team — inactive too (T3)', async () => {
    const team = { id: 't-dead', name: '9.9.9', active: false };
    const { svc } = buildService({
      vehicles: [
        makeVehicle({
          id: 'v-1',
          plannerId: 'u-pl',
          planner: { id: 'u-pl', login: 'pl', name: 'Pl', team },
        }),
        makeVehicle({
          id: 'v-2',
          plannerId: 'u-pl2',
          planner: { id: 'u-pl2', login: 'pl2', name: null, team: null },
        }),
      ],
    });
    const admin = makeAuth('admin');
    expect((await svc.getById(admin, 'v-1')).planner).toEqual({ id: 'u-pl', login: 'pl', name: 'Pl', team });
    expect((await svc.getById(admin, 'v-2')).planner?.team).toBeNull();
  });

  // ── Phase 5.1 — opiekun list scoping ────────────────────────
  // Per docs/03-roles.md#opiekun an opiekun sees vehicles of carriers they
  // own. Before Phase 5.1 we required them to pass `carrierId` explicitly
  // (422 stub). The fix: narrow by the union of their owned carriers.

  it('opiekun list without carrierId returns vehicles of all their carriers (no 422)', async () => {
    const cA = makeCarrier({ id: 'c-A', login: 'a', opiekunId: 'op-1' });
    const cB = makeCarrier({ id: 'c-B', login: 'b', opiekunId: 'op-1' });
    const cX = makeCarrier({ id: 'c-X', login: 'x', opiekunId: 'op-other' });
    const { svc } = buildService({
      vehicles: [
        makeVehicle({ id: 'v-A1', carrierId: 'c-A' }),
        makeVehicle({ id: 'v-B1', carrierId: 'c-B' }),
        makeVehicle({ id: 'v-X1', carrierId: 'c-X' }),
      ],
      carriers: [cA, cB, cX],
    });
    const out = await svc.list(makeAuth('opiekun', 'op-1'), { limit: 50 });
    const ids = out.items.map((v) => v.id).sort();
    expect(ids).toEqual(['v-A1', 'v-B1']);
  });

  it('opiekun list with carrierId in their set keeps the narrow filter', async () => {
    const cA = makeCarrier({ id: 'c-A', login: 'a', opiekunId: 'op-1' });
    const cB = makeCarrier({ id: 'c-B', login: 'b', opiekunId: 'op-1' });
    const { svc } = buildService({
      vehicles: [
        makeVehicle({ id: 'v-A1', carrierId: 'c-A' }),
        makeVehicle({ id: 'v-B1', carrierId: 'c-B' }),
      ],
      carriers: [cA, cB],
    });
    const out = await svc.list(makeAuth('opiekun', 'op-1'), {
      limit: 50,
      carrierId: 'c-A',
    });
    expect(out.items.map((v) => v.id)).toEqual(['v-A1']);
  });

  it('opiekun list with carrierId NOT in their set → 403', async () => {
    const cA = makeCarrier({ id: 'c-A', login: 'a', opiekunId: 'op-1' });
    const cX = makeCarrier({ id: 'c-X', login: 'x', opiekunId: 'op-other' });
    const { svc } = buildService({
      vehicles: [
        makeVehicle({ id: 'v-A1', carrierId: 'c-A' }),
        makeVehicle({ id: 'v-X1', carrierId: 'c-X' }),
      ],
      carriers: [cA, cX],
    });
    await expect(
      svc.list(makeAuth('opiekun', 'op-1'), { limit: 50, carrierId: 'c-X' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('opiekun with more than 200 carriers can narrow to the oldest one (docs/39 stage 0)', async () => {
    // 250 owned carriers; the capped `list` page (limit 200 + 1) would miss
    // c-249. The scope reads the whole set instead.
    const carriers = Array.from({ length: 250 }, (_, i) =>
      makeCarrier({ id: `c-${i}`, login: `l${i}`, opiekunId: 'op-1' }),
    );
    const { svc, carriersRepo } = buildService({
      vehicles: [makeVehicle({ id: 'v-old', carrierId: 'c-249' })],
      carriers,
    });
    const out = await svc.list(makeAuth('opiekun', 'op-1'), {
      limit: 50,
      carrierId: 'c-249',
    });
    expect(out.items.map((v) => v.id)).toEqual(['v-old']);
    expect(carriersRepo.listIdsForOpiekun).toHaveBeenCalledWith('op-1');
    expect(carriersRepo.list).not.toHaveBeenCalled();
  });

  it('opiekun with zero owned carriers gets an empty list (not 422)', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ id: 'v-X1', carrierId: 'c-X' })],
      carriers: [
        makeCarrier({ id: 'c-X', login: 'x', opiekunId: 'op-other' }),
      ],
    });
    const out = await svc.list(makeAuth('opiekun', 'op-1'), { limit: 50 });
    expect(out.items).toEqual([]);
    expect(out.nextCursor).toBeNull();
  });

  it('getById 404 for missing vehicle', async () => {
    const { svc } = buildService({});
    await expect(svc.getById(makeAuth('admin'), 'missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('deactivate flips active=false and rejects double-deactivate', async () => {
    const { svc } = buildService({
      vehicles: [makeVehicle({ active: true })],
    });
    const out = await svc.deactivate('v-1');
    expect(out.active).toBe(false);
    await expect(svc.deactivate('v-1')).rejects.toThrow(ConflictException);
  });

  // ── Anti-abuse: same-plate recreate of a soft-deleted vehicle (409) ─
  // A carrier could delete a vehicle and re-add it under the same plate to reset
  // the idle clock. `create` looks up any SOFT-DELETED tombstone for the
  // (carrierId, plateNumber) FIRST and refuses with a DISTINCT machine code
  // (VEHICLE_PLATE_SOFT_DELETED) — self-explanatory, unlike the generic
  // unique-index "już istnieje" an ACTIVE duplicate gets.

  it('create with a soft-deleted tombstone for the same plate → 409 VEHICLE_PLATE_SOFT_DELETED', async () => {
    const repo = makeVehiclesRepo([]);
    (repo.findSoftDeletedByCarrierAndPlate as jest.Mock).mockResolvedValueOnce({
      id: 'v-dead',
    });
    const svc = new VehiclesService(
      repo,
      makeUsersRepo(makeValidPeople()),
      makeCarriersRepo([makeCarrier()]),
      makeAttachmentsRepo([]),
      makeStorage(),
      makeTeamsRepo(),
      makeGpsLink(),
    );
    const err = await catchConflict(() =>
      svc.create(makeAuth('admin', 'a-1'), createDto({ plateNumber: 'WA0002' }), []),
    );
    expectReferencesCode(err, 'VEHICLE_PLATE_SOFT_DELETED');
    // The tombstone guard fires BEFORE any insert.
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.findSoftDeletedByCarrierAndPlate).toHaveBeenCalledWith(
      'c-1',
      'WA0002',
    );
  });

  it('create succeeds when no tombstone exists (default guard returns null)', async () => {
    const { svc } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    await expect(
      svc.create(makeAuth('admin', 'a-1'), createDto(), []),
    ).resolves.toMatchObject({ plateNumber: 'WA0002' });
  });

  // ── Lifecycle status on the DTO (delegation-driven) ────────
  // `toDto` surfaces the DERIVED `lifecycleStatus`/`daysSinceReturn` from a
  // batched delegation-status lookup (`VehicleDelegationStatusRepository`).

  function stubDelegationStatusRepo(
    config: Record<
      string,
      { hasActiveDelegation?: boolean; lastReturnAt?: Date | null }
    > = {},
  ): VehicleDelegationStatusRepository {
    return {
      getByVehicleIds: jest.fn(async (ids: string[]) => {
        const map = new Map<
          string,
          { hasActiveDelegation: boolean; lastReturnAt: Date | null }
        >();
        for (const id of ids) {
          const c = config[id];
          map.set(id, {
            hasActiveDelegation: c?.hasActiveDelegation ?? false,
            lastReturnAt: c?.lastReturnAt ?? null,
          });
        }
        return map;
      }),
    } as unknown as VehicleDelegationStatusRepository;
  }

  function buildServiceWithLifecycle(
    vehicles: VehicleRow[],
    delegation: Record<
      string,
      { hasActiveDelegation?: boolean; lastReturnAt?: Date | null }
    >,
  ): VehiclesService {
    return new VehiclesService(
      makeVehiclesRepo(vehicles),
      makeUsersRepo(),
      makeCarriersRepo(),
      makeAttachmentsRepo([]),
      makeStorage(),
      makeTeamsRepo(),
      makeGpsLink(),
      undefined, // guaranteeWatchdog (optional)
      stubDelegationStatusRepo(delegation),
    );
  }

  it('getById surfaces lifecycleStatus=aktywna (active delegation → daysSinceReturn null)', async () => {
    const svc = buildServiceWithLifecycle([makeVehicle({ id: 'v-1', active: true })], {
      'v-1': { hasActiveDelegation: true },
    });
    const dto = await svc.getById(makeAuth('admin'), 'v-1');
    expect(dto.lifecycleStatus).toBe('aktywna');
    expect(dto.daysSinceReturn).toBeNull();
  });

  it('getById surfaces lifecycleStatus=wylaczona for a deactivated vehicle', async () => {
    const svc = buildServiceWithLifecycle(
      [makeVehicle({ id: 'v-1', active: false })],
      {},
    );
    const dto = await svc.getById(makeAuth('admin'), 'v-1');
    expect(dto.lifecycleStatus).toBe('wylaczona');
    expect(dto.daysSinceReturn).toBeNull();
  });

  // 2026-11-12: the idle clock starts at the FIRST zjechał — never at
  // `createdAt`. A truck added long ago that never drove is `bez_wyjazdu`.
  it('getById: active, never returned (created 60 days ago) → bez_wyjazdu, daysSinceReturn null', async () => {
    const svc = buildServiceWithLifecycle(
      [makeVehicle({ id: 'v-1', active: true, createdAt: new Date(Date.now() - 60 * 86_400_000) })],
      {},
    );
    const dto = await svc.getById(makeAuth('admin'), 'v-1');
    expect(dto.lifecycleStatus).toBe('bez_wyjazdu');
    expect(dto.daysSinceReturn).toBeNull();
  });

  it('getById: the clock counts from the last zjechał (wall-clock day), not from createdAt', async () => {
    const svc = buildServiceWithLifecycle(
      [makeVehicle({ id: 'v-1', active: true, createdAt: new Date(Date.now() - 90 * 86_400_000) })],
      { 'v-1': { lastReturnAt: new Date(Date.now() - 5 * 86_400_000) } },
    );
    const dto = await svc.getById(makeAuth('admin'), 'v-1');
    expect(dto.lifecycleStatus).toBe('stojaca');
    // 5 calendar days back (±1 around Warsaw midnight vs the UTC label).
    expect(dto.daysSinceReturn).toBeGreaterThanOrEqual(4);
    expect(dto.daysSinceReturn).toBeLessThanOrEqual(6);
  });

  it('list batches the delegation lookup once for the whole page', async () => {
    const repo = stubDelegationStatusRepo({
      'v-1': { hasActiveDelegation: true },
    });
    const svc = new VehiclesService(
      makeVehiclesRepo([
        makeVehicle({ id: 'v-1', carrierId: 'c-mine', active: true }),
        makeVehicle({ id: 'v-2', carrierId: 'c-mine', active: false }),
      ]),
      makeUsersRepo(),
      makeCarriersRepo([makeCarrier({ id: 'c-mine', userId: 'u-self' })]),
      makeAttachmentsRepo([]),
      makeStorage(),
      makeTeamsRepo(),
      makeGpsLink(),
      undefined,
      repo,
    );
    const out = await svc.list(makeAuth('przewoznik', 'u-self'), { limit: 50 });
    const byId = new Map(out.items.map((v) => [v.id, v.lifecycleStatus]));
    expect(byId.get('v-1')).toBe('aktywna');
    expect(byId.get('v-2')).toBe('wylaczona');
    // ONE batched call for the page (no N+1).
    expect(repo.getByVehicleIds).toHaveBeenCalledTimes(1);
  });

  // ── `?lifecycleStatus=` — the KPI-tile drill-down filter ────────────────
  //
  // `wylaczona` rides the STORED `active` column (plain SQL path); the other
  // buckets are derived at read time, so the service scans the scoped active
  // set, classifies it, and pages in memory. Anchors (the last zjechał — the
  // only idle anchor since 2026-11-12) are expressed as offsets from the REAL
  // clock (the classifier reads `startOfBusinessTodayUtc()`), never absolute
  // dates, so the fixtures can't rot as the calendar moves. Every vehicle is
  // created long ago, so `createdAt` could not explain any bucket.
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

  function buildLifecycleFleet(): VehiclesService {
    const longAgo = daysAgo(120);
    return buildServiceWithLifecycle(
      [
        makeVehicle({ id: 'v-out', plateNumber: 'WA1000', createdAt: longAgo }),
        makeVehicle({ id: 'v-new', plateNumber: 'WA1005', createdAt: longAgo }),
        makeVehicle({ id: 'v-parked', plateNumber: 'WA1001', createdAt: longAgo }),
        makeVehicle({ id: 'v-long', plateNumber: 'WA1002', createdAt: longAgo }),
        makeVehicle({ id: 'v-gone', plateNumber: 'WA1003', createdAt: longAgo }),
        makeVehicle({ id: 'v-off', plateNumber: 'WA1004', active: false }),
      ],
      {
        'v-out': { hasActiveDelegation: true },
        // v-new: never returned → bez_wyjazdu.
        'v-parked': { lastReturnAt: daysAgo(3) },
        'v-long': { lastReturnAt: daysAgo(20) },
        'v-gone': { lastReturnAt: daysAgo(40) },
      },
    );
  }

  it.each([
    ['aktywna', 'v-out'],
    ['bez_wyjazdu', 'v-new'],
    ['stojaca', 'v-parked'],
    ['nieaktywna', 'v-long'],
    ['do_usuniecia', 'v-gone'],
    ['wylaczona', 'v-off'],
  ] as const)(
    'lifecycleStatus=%s narrows the list to exactly that bucket',
    async (lifecycleStatus, expectedId) => {
      const out = await buildLifecycleFleet().list(makeAuth('admin'), {
        limit: 50,
        lifecycleStatus,
      });
      expect(out.items.map((v) => v.id)).toEqual([expectedId]);
      expect(out.items[0]?.lifecycleStatus).toBe(lifecycleStatus);
    },
  );

  it('lifecycleStatus=bez_wyjazdu carries no day count and leaves Stojące alone', async () => {
    const fleet = buildLifecycleFleet();
    const bez = await fleet.list(makeAuth('admin'), { limit: 50, lifecycleStatus: 'bez_wyjazdu' });
    expect(bez.items).toEqual([
      expect.objectContaining({ id: 'v-new', lifecycleStatus: 'bez_wyjazdu', daysSinceReturn: null }),
    ]);
    const stojace = await fleet.list(makeAuth('admin'), { limit: 50, lifecycleStatus: 'stojaca' });
    expect(stojace.items.map((v) => v.id)).toEqual(['v-parked']);
  });

  it('lifecycleStatus=wylaczona narrows in SQL (active=false), no scan', async () => {
    const repo = makeVehiclesRepo([
      makeVehicle({ id: 'v-on', active: true }),
      makeVehicle({ id: 'v-off', plateNumber: 'WA1004', active: false }),
    ]);
    const svc = new VehiclesService(
      repo,
      makeUsersRepo(),
      makeCarriersRepo(),
      makeAttachmentsRepo([]),
      makeStorage(),
      makeTeamsRepo(),
      makeGpsLink(),
      undefined,
      stubDelegationStatusRepo({}),
    );
    const out = await svc.list(makeAuth('admin'), {
      limit: 50,
      lifecycleStatus: 'wylaczona',
    });
    expect(out.items.map((v) => v.id)).toEqual(['v-off']);
    expect(repo.list).toHaveBeenCalledWith(
      expect.objectContaining({ active: false, limit: 50 }),
    );
  });

  it('a contradictory active + lifecycleStatus matches nothing, without a query', async () => {
    const repo = makeVehiclesRepo([makeVehicle({ id: 'v-off', active: false })]);
    const svc = new VehiclesService(
      repo,
      makeUsersRepo(),
      makeCarriersRepo(),
      makeAttachmentsRepo([]),
      makeStorage(),
      makeTeamsRepo(),
      makeGpsLink(),
      undefined,
      stubDelegationStatusRepo({}),
    );
    const out = await svc.list(makeAuth('admin'), {
      limit: 50,
      active: true,
      lifecycleStatus: 'wylaczona',
    });
    expect(out).toEqual({ items: [], nextCursor: null });
    expect(repo.list).not.toHaveBeenCalled();
  });

  it('pages the derived filter in memory (limit + cursor over the filtered set)', async () => {
    const svc = buildServiceWithLifecycle(
      [1, 2, 3].map((n) =>
        makeVehicle({
          id: `v-${n}`,
          plateNumber: `WA200${n}`,
        }),
      ),
      Object.fromEntries([1, 2, 3].map((n) => [`v-${n}`, { lastReturnAt: daysAgo(40) }])),
    );
    const first = await svc.list(makeAuth('admin'), {
      limit: 2,
      lifecycleStatus: 'do_usuniecia',
    });
    expect(first.items.map((v) => v.id)).toEqual(['v-1', 'v-2']);
    expect(first.nextCursor).toBe('v-2');

    const second = await svc.list(makeAuth('admin'), {
      limit: 2,
      lifecycleStatus: 'do_usuniecia',
      cursor: first.nextCursor as string,
    });
    expect(second.items.map((v) => v.id)).toEqual(['v-3']);
    expect(second.nextCursor).toBeNull();
  });
});

// ── Capability scrub on the read wire (docs/25 §3 B3) ──────────────
// `_scrubForViewer` reads two independent capabilities through `can()`:
// `vehicles.fuel_card.read` (fuel-card number + PIN) and `vehicles.rates.read`
// (the four km rates). The matrix pins the outcome for every role that reaches
// `GET /vehicles/:id`; the last case proves the flags, not the role, decide.
describe('VehiclesService.getById — fuel card / rates scrub', () => {
  const SENSITIVE: Partial<VehicleRow> = {
    fuelCard: true,
    fuelCardNumber: '1234567890123456',
    fuelCardPin: '1234',
    rateDe: 0.9,
    rateUe: 0.8,
    rateExport: 0.7,
    rateImport: 0.6,
    ratesPlusTolls: true,
    // Lets the planista / dyspozytor single-vehicle scope pass.
    plannerId: 'u-viewer',
    dispatchTeamId: 't-1',
  };

  async function read(viewer: AuthUser) {
    const { svc } = buildService({ vehicles: [makeVehicle({ id: 'v-1', ...SENSITIVE })] });
    return svc.getById(viewer, 'v-1');
  }

  it.each([
    ['admin', true, true],
    ['opiekun', true, true],
    ['przewoznik', true, true],
    ['planista', false, true],
    ['dyspozytor', false, false],
  ] as const)('%s → fuel card visible: %s, rates visible: %s', async (role, fuelCard, rates) => {
    const dto = await read(makeAuthUser(role, { sub: 'u-viewer', teamIds: ['t-1'] }));
    expect(dto.fuelCardNumber).toBe(fuelCard ? '1234567890123456' : null);
    expect(dto.fuelCardPin).toBe(fuelCard ? '1234' : null);
    expect(dto.rateDe).toBe(rates ? 0.9 : null);
    expect(dto.rateImport).toBe(rates ? 0.6 : null);
    // «+ opłaty drogowe» rides with the rates (scrubbed to null with them).
    expect(dto.ratesPlusTolls).toBe(rates ? true : null);
  });

  it('the flags are independent and decided by can(): an admin without vehicles.fuel_card.read keeps the rates', async () => {
    const admin = makeAuthUser('admin', { sub: 'u-viewer' });
    const dto = await read(withoutPermission(admin, 'vehicles.fuel_card.read'));
    expect(dto.fuelCardNumber).toBeNull();
    expect(dto.fuelCardPin).toBeNull();
    expect(dto.rateDe).toBe(0.9);
    expect(dto.rateUe).toBe(0.8);
  });
});

// ── Repository-level proof: the tombstone lookup uses the escape hatch ──
// A soft-deleted vehicle is hidden from the soft-delete extension's read
// filter, so the anti-abuse lookup MUST opt in via `[INCLUDE_SOFT_DELETED]`
// AND filter `deletedAt: { not: null }` so it returns ONLY tombstones. This
// test drives the real repository over a fake Prisma delegate surface and
// asserts the flag + filter land on the query.
describe('VehiclesRepository.findSoftDeletedByCarrierAndPlate', () => {
  it('queries deletedAt-not-null with INCLUDE_SOFT_DELETED and returns the id', async () => {
    const findFirst = jest.fn(async (_args: unknown) => ({ id: 'v-dead' }));
    const prisma = {
      tx: { vehicle: { findFirst } },
    } as unknown as PrismaService;
    const repo = new VehiclesRepository(prisma);

    const out = await repo.findSoftDeletedByCarrierAndPlate('c-1', 'WA0001');

    expect(out).toEqual({ id: 'v-dead' });
    const arg = findFirst.mock.calls[0]?.[0] as Record<
      string | symbol,
      unknown
    >;
    expect(arg.where).toEqual({
      carrierId: 'c-1',
      plateNumber: 'WA0001',
      deletedAt: { not: null },
    });
    expect(arg[INCLUDE_SOFT_DELETED]).toBe(true);
  });

  it('returns null when no tombstone exists', async () => {
    const findFirst = jest.fn(async (_args: unknown) => null);
    const prisma = {
      tx: { vehicle: { findFirst } },
    } as unknown as PrismaService;
    const repo = new VehiclesRepository(prisma);

    await expect(
      repo.findSoftDeletedByCarrierAndPlate('c-1', 'WA0001'),
    ).resolves.toBeNull();
  });
});

// ── Guarantee Watchdog agreement-lost hook (docs/31 §4.5, 2026-11-04) ──────
// The vehicle stops being «na porozumieniu» (flag + approved live porozumienie
// scan, shared `isAgreementEffective`) on a request path → the watchdog closes
// its open idle episode (`onAgreementLost`, reason agreement_off). The fake
// repository does not sync attachments into the vehicle row, so each test
// hands `findById` the before-row first and the post-change row after.
describe('VehiclesService — guarantee watchdog agreement-lost hook', () => {
  function makeWatchdog(): { onAgreementLost: jest.Mock } {
    return { onAgreementLost: jest.fn(async () => undefined) };
  }

  function fixture(before: VehicleRow, after: VehicleRow, attachments: VehicleAttachmentRow[]) {
    const watchdog = makeWatchdog();
    const built = buildService({
      vehicles: [before],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
      attachments,
      guaranteeWatchdog: watchdog as unknown as GuaranteeWatchdogService,
    });
    (built.vehiclesRepo.findById as jest.Mock)
      .mockResolvedValueOnce(before)
      .mockResolvedValue(after);
    return { ...built, watchdog };
  }

  const scanA = makeRowAttachment({ id: 'att-a', category: 'agreement' });
  const scanB = makeRowAttachment({ id: 'att-b', category: 'agreement' });

  it('PATCH removing the last approved porozumienie scan (flag on) closes the episode', async () => {
    const { svc, watchdog } = fixture(
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanA] }),
      makeVehicle({ id: 'v-1', agreement: true, attachments: [] }),
      [makeAttachmentRow({ id: 'att-a', category: 'agreement' })],
    );

    await svc.update('v-1', { removeAttachmentIds: ['att-a'] }, [], makeAuth('admin'));

    expect(watchdog.onAgreementLost).toHaveBeenCalledWith('v-1');
  });

  it('PATCH removing one of two approved scans keeps the guarantee — no hook', async () => {
    const { svc, watchdog } = fixture(
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanA, scanB] }),
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanB] }),
      [makeAttachmentRow({ id: 'att-a', category: 'agreement' })],
    );

    await svc.update('v-1', { removeAttachmentIds: ['att-a'] }, [], makeAuth('admin'));

    expect(watchdog.onAgreementLost).not.toHaveBeenCalled();
  });

  it('PATCH replacing the scan by a staff upload keeps the guarantee — no hook', async () => {
    const staffUpload = makeRowAttachment({ id: 'att-new', category: 'agreement' });
    const { svc, watchdog } = fixture(
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanA] }),
      makeVehicle({ id: 'v-1', agreement: true, attachments: [staffUpload] }),
      [makeAttachmentRow({ id: 'att-a', category: 'agreement' })],
    );

    await svc.update(
      'v-1',
      { removeAttachmentIds: ['att-a'] },
      [makeUpload('agreement')],
      makeAuth('admin'),
    );

    expect(watchdog.onAgreementLost).not.toHaveBeenCalled();
  });

  it('PATCH agreement true → false closes the episode (toggle hook, unchanged)', async () => {
    const { svc, watchdog, vehiclesRepo } = fixture(
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanA] }),
      makeVehicle({ id: 'v-1', agreement: false, attachments: [scanA] }),
      [],
    );

    await svc.update('v-1', { agreement: false }, [], makeAuth('admin'));

    expect(vehiclesRepo.update).toHaveBeenCalledWith(
      'v-1',
      expect.objectContaining({ agreement: false, agreementSince: null }),
    );
    expect(watchdog.onAgreementLost).toHaveBeenCalledWith('v-1');
  });

  it('PATCH on a vehicle that was never «na porozumieniu» (flag on, no approved scan) → no hook', async () => {
    const pending = makeRowAttachment({ id: 'att-p', category: 'agreement', status: 'pending' });
    const { svc, watchdog } = fixture(
      makeVehicle({ id: 'v-1', agreement: true, attachments: [pending] }),
      makeVehicle({ id: 'v-1', agreement: true, notes: 'x', attachments: [pending] }),
      [],
    );

    await svc.update('v-1', { notes: 'x' }, [], makeAuth('admin'));

    expect(watchdog.onAgreementLost).not.toHaveBeenCalled();
  });

  it('DELETE of the last approved porozumienie scan closes the episode', async () => {
    const { svc, watchdog, attachmentsRepo } = fixture(
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanA] }),
      makeVehicle({ id: 'v-1', agreement: true, attachments: [] }),
      [makeAttachmentRow({ id: 'att-a', category: 'agreement' })],
    );

    await svc.deleteAttachment('v-1', 'att-a');

    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith('att-a');
    expect(watchdog.onAgreementLost).toHaveBeenCalledWith('v-1');
  });

  it('DELETE of an approved scan while another approved one remains → no hook', async () => {
    const { svc, watchdog } = fixture(
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanA, scanB] }),
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanB] }),
      [makeAttachmentRow({ id: 'att-a', category: 'agreement' })],
    );

    await svc.deleteAttachment('v-1', 'att-a');

    expect(watchdog.onAgreementLost).not.toHaveBeenCalled();
  });

  it('DELETE of a pending / rejected scan or a GPS file never fires the hook (they never counted)', async () => {
    for (const row of [
      makeAttachmentRow({ id: 'att-x', category: 'agreement', status: 'pending' }),
      makeAttachmentRow({ id: 'att-x', category: 'agreement', status: 'rejected' }),
      makeAttachmentRow({ id: 'att-x', category: 'gps' }),
    ]) {
      const { svc, watchdog, vehiclesRepo } = fixture(
        makeVehicle({ id: 'v-1', agreement: true, attachments: [] }),
        makeVehicle({ id: 'v-1', agreement: true, attachments: [] }),
        [row],
      );

      await svc.deleteAttachment('v-1', 'att-x');

      expect(watchdog.onAgreementLost).not.toHaveBeenCalled();
      // The ownership lookup + ONE post-delete re-read (the stale-mark rule
      // runs on every state change, docs/37 §4.6) — the hook uses the same row.
      expect(vehiclesRepo.findById).toHaveBeenCalledTimes(2);
    }
  });

  it('a hook failure never breaks the request', async () => {
    const { svc, watchdog } = fixture(
      makeVehicle({ id: 'v-1', agreement: true, attachments: [scanA] }),
      makeVehicle({ id: 'v-1', agreement: true, attachments: [] }),
      [makeAttachmentRow({ id: 'att-a', category: 'agreement' })],
    );
    watchdog.onAgreementLost.mockRejectedValueOnce(new Error('db down'));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await expect(svc.deleteAttachment('v-1', 'att-a')).resolves.toBeUndefined();
    await new Promise((resolve) => setImmediate(resolve));
    jest.restoreAllMocks();
  });
});

// ── POST /vehicles stamps agreementSince (docs/31, 2026-11-04) ──────────────
// A vehicle created WITH the guarantee is watched from its creation, exactly
// like one toggled on later by PATCH: `agreementSince` = business-today (the
// Warsaw calendar date as UTC midnight, `startOfBusinessTodayUtc`).
describe('VehiclesService.create — agreementSince', () => {
  // 23:30 UTC on Wed 04.11.2026 is 00:30 on Thu 05.11 in Warsaw (CET, UTC+1):
  // the stamp must be the WARSAW date, not the UTC one. Only `Date` is faked.
  const LATE_EVENING_UTC = new Date('2026-11-04T23:30:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers({
      now: LATE_EVENING_UTC,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function createWith(agreement: boolean | undefined) {
    const { svc, vehiclesRepo } = buildService({
      carriers: [makeCarrier()],
      users: makeValidPeople(),
    });
    const dto = createDto(agreement === undefined ? {} : { agreement });
    return { run: () => svc.create(makeAuth('admin'), dto, []), vehiclesRepo };
  }

  it('agreement=true ⇒ agreementSince = today (Warsaw date, UTC midnight)', async () => {
    const { run, vehiclesRepo } = createWith(true);

    await run();

    expect(vehiclesRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        agreement: true,
        agreementSince: new Date('2026-11-05T00:00:00.000Z'),
      }),
    );
  });

  it('agreement=false ⇒ agreementSince null', async () => {
    const { run, vehiclesRepo } = createWith(false);

    await run();

    expect(vehiclesRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ agreement: false, agreementSince: null }),
    );
  });

  it('agreement absent ⇒ agreementSince null', async () => {
    const { run, vehiclesRepo } = createWith(undefined);

    await run();

    expect(vehiclesRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ agreement: null, agreementSince: null }),
    );
  });
});

// ── `?inRoute=` / `?gps=` / `?agreement=` — the Kontrola drill-down ─────────
//
// docs/31 §4.2: a comparison cell `n / total` (A1 / A2 / A3) links to the
// vehicle list with one of these flags. The list must hold exactly the
// vehicles the cell counts — so it reads the same flags (`kontrolaVehicleFlags`
// over the same `w_trasie` read) on the same «włączone» set. The last test
// runs the shared aggregator on the same fleet and checks the two agree.
describe('VehiclesService.list — Kontrola drill-down filters (docs/31 §4.2)', () => {
  const approvedScan = (category: 'gps' | 'agreement', id: string) =>
    makeRowAttachment({ id, category, status: 'approved' });

  const FLEET: VehicleRow[] = [
    makeVehicle({ id: 'v-route', plateNumber: 'WA3001' }),
    makeVehicle({
      id: 'v-gps',
      plateNumber: 'WA3002',
      gpsDevice: { id: 'gps-1', number: '600100200', gpsId: null, status: 'uzywany' },
      attachments: [approvedScan('gps', 'a-gps')],
    }),
    makeVehicle({
      id: 'v-gps-pending',
      plateNumber: 'WA3003',
      gpsDevice: { id: 'gps-2', number: '600100201', gpsId: null, status: 'uzywany' },
      attachments: [makeRowAttachment({ id: 'a-gps-p', category: 'gps', status: 'pending' })],
    }),
    // docs/31 stage 10 — an approved umowa but NO registry device is not
    // «z GPS» (the old free-text number column is gone since stage 12).
    makeVehicle({
      id: 'v-legacy-number',
      plateNumber: 'WA3008',
      attachments: [approvedScan('gps', 'a-gps-l')],
    }),
    makeVehicle({
      id: 'v-por',
      plateNumber: 'WA3004',
      agreement: true,
      attachments: [approvedScan('agreement', 'a-por')],
    }),
    makeVehicle({ id: 'v-flag-only', plateNumber: 'WA3005', agreement: true }),
    makeVehicle({ id: 'v-zgl', plateNumber: 'WA3006' }),
    makeVehicle({ id: 'v-off', plateNumber: 'WA3007', active: false }),
  ];
  const IN_ROUTE = new Set(['v-route']);
  const ACTIVE_OUTING = new Set(['v-route', 'v-zgl']); // v-zgl: zgłoszony, not w_trasie

  function build(fleet: VehicleRow[] = FLEET) {
    const repo = makeVehiclesRepo(fleet);
    const delegation = {
      getByVehicleIds: jest.fn(async (ids: string[]) => {
        const map = new Map<string, { hasActiveDelegation: boolean; lastReturnAt: Date | null }>();
        for (const id of ids) map.set(id, { hasActiveDelegation: ACTIVE_OUTING.has(id), lastReturnAt: null });
        return map;
      }),
      vehicleIdsInRoute: jest.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => IN_ROUTE.has(id)))),
    };
    const svc = new VehiclesService(
      repo,
      makeUsersRepo(),
      makeCarriersRepo(),
      makeAttachmentsRepo([]),
      makeStorage(),
      makeTeamsRepo(),
      makeGpsLink(),
      undefined,
      delegation as unknown as VehicleDelegationStatusRepository,
    );
    return { svc, repo, delegation };
  }

  const ids = (page: { items: Array<{ id: string }> }) => page.items.map((v) => v.id).sort();

  it('inRoute=1 → strictly w_trasie; inRoute=0 → the other włączone vehicles (zgłoszony included)', async () => {
    const { svc, delegation } = build();
    expect(ids(await svc.list(makeAuth('admin'), { limit: 50, inRoute: true }))).toEqual(['v-route']);
    expect(ids(await svc.list(makeAuth('admin'), { limit: 50, inRoute: false }))).toEqual(
      ['v-flag-only', 'v-gps', 'v-gps-pending', 'v-legacy-number', 'v-por', 'v-zgl'],
    );
    // One `w_trasie` read per list call, over the scanned page.
    expect(delegation.vehicleIdsInRoute).toHaveBeenCalledTimes(2);
  });

  it('gps=1 → a mounted registry device, umowa GPS or not (docs/37 decision 8); gps=0 → the rest', async () => {
    const { svc } = build();
    // v-gps-pending: a device with only a PENDING umowa — «z GPS» since 2026-11-20.
    expect(ids(await svc.list(makeAuth('admin'), { limit: 50, gps: true }))).toEqual(['v-gps', 'v-gps-pending']);
    expect(ids(await svc.list(makeAuth('admin'), { limit: 50, gps: false }))).toEqual(
      ['v-flag-only', 'v-legacy-number', 'v-por', 'v-route', 'v-zgl'],
    );
  });

  it('agreement=1 → «na porozumieniu» (flag + approved scan); the flag alone is agreement=0', async () => {
    const { svc } = build();
    expect(ids(await svc.list(makeAuth('admin'), { limit: 50, agreement: true }))).toEqual(['v-por']);
    expect(ids(await svc.list(makeAuth('admin'), { limit: 50, agreement: false }))).toContain('v-flag-only');
  });

  it('a Kontrola filter narrows to «włączone» in SQL (active + live aktywny carrier) and skips the w_trasie read when unused', async () => {
    const { svc, repo, delegation } = build();
    const out = await svc.list(makeAuth('admin'), { limit: 50, gps: false });
    expect(out.items.map((v) => v.id)).not.toContain('v-off');
    expect(repo.list).toHaveBeenCalledWith(expect.objectContaining({ active: true, enabledOnly: true }));
    expect(delegation.vehicleIdsInRoute).not.toHaveBeenCalled();
  });

  it('without a Kontrola filter the list is unchanged (no enabledOnly, no w_trasie read)', async () => {
    const { svc, repo, delegation } = build();
    const out = await svc.list(makeAuth('admin'), { limit: 50 });
    expect(out.items).toHaveLength(FLEET.length);
    expect(repo.list).toHaveBeenCalledWith(expect.not.objectContaining({ enabledOnly: true }));
    expect(delegation.vehicleIdsInRoute).not.toHaveBeenCalled();
  });

  it('filters combine (AND), also with lifecycleStatus', async () => {
    const { svc } = build();
    expect(
      ids(await svc.list(makeAuth('admin'), { limit: 50, inRoute: false, agreement: false, gps: false })),
    ).toEqual(['v-flag-only', 'v-legacy-number', 'v-zgl']);
    expect(
      ids(await svc.list(makeAuth('admin'), { limit: 50, lifecycleStatus: 'aktywna', inRoute: false })),
    ).toEqual(['v-zgl']);
  });

  it('a contradictory active=false or lifecycleStatus=wylaczona matches nothing, without a query', async () => {
    const { svc, repo } = build();
    await expect(svc.list(makeAuth('admin'), { limit: 50, active: false, gps: true })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(
      svc.list(makeAuth('admin'), { limit: 50, lifecycleStatus: 'wylaczona', agreement: false }),
    ).resolves.toEqual({ items: [], nextCursor: null });
    expect(repo.list).not.toHaveBeenCalled();
  });

  it('pages the filtered set in memory (limit + cursor)', async () => {
    const { svc } = build();
    const first = await svc.list(makeAuth('admin'), { limit: 2, gps: false });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBe(first.items[1]!.id);
    const rest = await svc.list(makeAuth('admin'), { limit: 50, gps: false, cursor: first.nextCursor! });
    expect(rest.items).toHaveLength(3);
    expect(rest.nextCursor).toBeNull();
  });

  it('a comparison cell and its drill-down agree: n for =1, total − n for =0', async () => {
    const { svc } = build();
    const enabled = FLEET.filter((v) => v.active);
    const kontrola = computeKontrola({
      today: startOfBusinessTodayUtc(),
      thresholds: { ...KONTROLA_DEFAULTS },
      week: { key: '2026-W45', start: '2026-11-02', end: '2026-11-08', isCurrent: true, kmFilledThrough: null },
      carriers: [{ id: 'c-1', login: 'pwz1', name: 'Pwz One', active: true, deleted: false, opiekun: null }],
      vehicles: enabled.map((v) => ({
        id: v.id,
        carrierId: v.carrierId,
        plateNumber: v.plateNumber,
        sideNumber: v.sideNumber,
        active: v.active,
        deleted: false,
        planner: null,
        agreement: v.agreement,
        gpsDevice: v.gpsDevice,
        attachments: v.attachments,
        hasActiveDelegation: ACTIVE_OUTING.has(v.id),
        inRoute: IN_ROUTE.has(v.id),
        lastReturnAt: null,
      })),
      days: [],
      guaranteeDays: new Map(),
      watchdogOf: () => ({ state: 'inactive', deadlineAt: null, daysLeft: null }),
      filters: {},
      withOpiekun: false,
    });
    const cells = [
      ['inRoute', kontrola.totals.obsadzenie],
      ['gps', kontrola.totals.gps],
      ['agreement', kontrola.totals.porozumienie],
    ] as const;
    for (const [flag, cell] of cells) {
      const yes = await svc.list(makeAuth('admin'), { limit: 50, [flag]: true });
      const no = await svc.list(makeAuth('admin'), { limit: 50, [flag]: false });
      expect(yes.items).toHaveLength(cell.count);
      expect(no.items).toHaveLength(cell.total - cell.count);
    }
  });
});


// ── GPS device link (docs/31 §3 п. 19, 28; §6.2 — stage 10) ─────────────────
//
// The form's device number is linked to the registry «Urządzenia GPS»: a known
// `wolny` device is mounted, an unknown number creates one `uzywany`, a device
// mounted elsewhere / in `serwis` is a 409 with nothing written; clearing /
// replacing returns the previous device to `wolny`; nothing is written to the
// vehicle row for the number (docs/31 stage 12); the create rollback undoes the link
// BEFORE the vehicle hard delete (RESTRICT FK); a soft-deleted vehicle releases
// its device, a deactivated one keeps it.
describe('VehiclesService — GPS device link (docs/31 stage 10)', () => {
  const ACTOR = 'u-actor';
  const umowa = () => makeRowAttachment({ id: 'att-umowa', category: 'gps', status: 'approved' });

  function world(seed: { devices?: Parameters<typeof fakeDevice>[0][]; vehicles?: VehicleRow[] } = {}) {
    const gps = new InMemoryGpsDevicesRepository({
      devices: (seed.devices ?? []).map((d) => fakeDevice(d)),
      vehicles: [fakeVehicle({ id: 'v-other', plateNumber: 'WX 99999' })],
    });
    const built = buildService({
      vehicles: seed.vehicles ?? [],
      carriers: [makeCarrier()],
      users: makeValidPeople(),
      gps,
    });
    return { ...built, gps };
  }

  async function withAudit<T>(fn: () => Promise<T>): Promise<{ out: T; store: AuditContextStore }> {
    const store: AuditContextStore = { actor: 'system', ipAddress: null };
    const out = await AuditContext.run(store, fn);
    return { out, store };
  }

  function codeOf(err: unknown): unknown {
    const body = (err as { getResponse(): { extensions?: Record<string, unknown> } }).getResponse();
    return body.extensions?.code;
  }

  async function rejection(p: Promise<unknown>): Promise<unknown> {
    try {
      await p;
    } catch (e) {
      return e;
    }
    throw new Error('expected a rejection');
  }

  describe('create', () => {
    it('an unknown number → a new device `uzywany` on the vehicle, stamped by the caller', async () => {
      const { svc, gps } = world();
      const { out, store } = await withAudit(() =>
        svc.create(
          makeAuth('admin', ACTOR),
          createDto({ gpsDeviceNumber: '4412 553 120' }),
          [makeUpload('gps')],
        ),
      );
      expect(out.gpsDevice).toEqual({ id: expect.any(String), number: '4412 553 120', gpsId: null, status: 'uzywany' });
      const device = [...gps.devices.values()].find((d) => d.number === '4412 553 120')!;
      expect(device).toMatchObject({ status: 'uzywany', vehicleId: out.id, statusChangedById: ACTOR });
      expect(store.metadata).toMatchObject({
        gpsDevice: { created: { id: device.id, number: '4412 553 120' }, mounted: null, released: null },
      });
      // the vehicle INSERT and the link share one transaction
      expect(gps.log.indexOf('tx')).toBeLessThan(gps.log.indexOf(`vehicleCreate:${out.id}`));
    });

    it('a known `wolny` number → that device is mounted', async () => {
      const { svc, gps } = world({ devices: [{ id: 'gps-free', number: '4412 553 117' }] });
      const out = await svc.create(
        makeAuth('admin', ACTOR),
        createDto({ gpsDeviceNumber: '4412 553 117' }),
        [makeUpload('gps')],
      );
      expect(out.gpsDevice).toEqual({ id: 'gps-free', number: '4412 553 117', gpsId: null, status: 'uzywany' });
      expect(gps.devices.get('gps-free')).toMatchObject({ vehicleId: out.id, statusChangedById: ACTOR });
      expect(gps.devices.size).toBe(1);
    });

    it('a number mounted in another vehicle → 409 GPS_DEVICE_MOUNTED_ELSEWHERE with its plate, nothing written', async () => {
      const { svc, gps, vehiclesRepo, storage } = world({
        devices: [{ id: 'gps-used', number: '4412 553 101', status: 'uzywany', vehicleId: 'v-other' }],
      });
      const err = await rejection(
        svc.create(
          makeAuth('admin', ACTOR),
          createDto({ gpsDeviceNumber: '4412 553 101' }),
          [makeUpload('gps')],
        ),
      );
      expect(err).toBeInstanceOf(ConflictException);
      expect(codeOf(err)).toBe('GPS_DEVICE_MOUNTED_ELSEWHERE');
      expect((err as ConflictException).getResponse()).toMatchObject({
        extensions: { vehicle: { id: 'v-other', plateNumber: 'WX 99999' }, device: { id: 'gps-used' } },
      });
      expect(vehiclesRepo.create).not.toHaveBeenCalled();
      expect(storage.put).not.toHaveBeenCalled();
      expect(gps.log).toEqual([]);
    });

    it('a number in serwis → 409 GPS_DEVICE_IN_SERVICE, nothing written', async () => {
      const { svc, vehiclesRepo } = world({ devices: [{ id: 'gps-s', number: '130', status: 'serwis' }] });
      const err = await rejection(
        svc.create(makeAuth('admin', ACTOR), createDto({ gpsDeviceNumber: '130' }), [
          makeUpload('gps'),
        ]),
      );
      expect(codeOf(err)).toBe('GPS_DEVICE_IN_SERVICE');
      expect(vehiclesRepo.create).not.toHaveBeenCalled();
    });

    it("no device by number, but it is a live device's ID → 409 GPS_DEVICE_NUMBER_IS_GPS_ID with that device, nothing written (docs/31 stage 16)", async () => {
      const { svc, gps, vehiclesRepo, storage } = world({
        devices: [{ id: 'gps-id', number: 'MOB-77', gpsId: '864275049183274' }],
      });
      const err = await rejection(
        svc.create(
          makeAuth('admin', ACTOR),
          createDto({ gpsDeviceNumber: '864275049183274' }),
          [makeUpload('gps')],
        ),
      );
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({
        extensions: {
          code: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
          device: { id: 'gps-id', number: 'MOB-77', gpsId: '864275049183274', status: 'wolny' },
        },
      });
      expect(vehiclesRepo.create).not.toHaveBeenCalled();
      expect(storage.put).not.toHaveBeenCalled();
      expect(gps.log).toEqual([]);
      expect(gps.devices.size).toBe(1);
    });

    it('a number without an umowa GPS file → 422 before any write (no device created)', async () => {
      const { svc, gps, vehiclesRepo } = world();
      await expect(
        svc.create(makeAuth('admin', ACTOR), createDto({ gpsDeviceNumber: '4412' }), []),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(vehiclesRepo.create).not.toHaveBeenCalled();
      expect(gps.devices.size).toBe(0);
    });

    it('no number → no device, no link writes', async () => {
      const { svc, gps } = world();
      const out = await svc.create(makeAuth('admin', ACTOR), createDto(), []);
      expect(out.gpsDevice).toBeNull();
      expect(gps.log.filter((l) => !l.startsWith('tx') && !l.startsWith('vehicleCreate'))).toEqual([]);
    });

    it('a concurrent create of the same number (P2002 ["number"]) → 409 GPS_DEVICE_NUMBER_TAKEN', async () => {
      const { svc, gps } = world({ devices: [{ id: 'gps-race', number: '777' }] });
      // The plan saw no device (the other request had not committed yet).
      jest.spyOn(gps, 'findByNumber').mockResolvedValueOnce(null);
      const err = await rejection(
        svc.create(makeAuth('admin', ACTOR), createDto({ gpsDeviceNumber: '777' }), [
          makeUpload('gps'),
        ]),
      );
      expect(codeOf(err)).toBe('GPS_DEVICE_NUMBER_TAKEN');
    });

    it('rollback: a device CREATED in the request is removed BEFORE the vehicle row (RESTRICT FK)', async () => {
      const { svc, gps, vehiclesRepo, attachmentsRepo } = world();
      (attachmentsRepo.create as jest.Mock).mockRejectedValueOnce(new Error('db down'));
      await expect(
        svc.create(
          makeAuth('admin', ACTOR),
          createDto({ gpsDeviceNumber: '4412 553 120' }),
          [makeUpload('gps')],
        ),
      ).rejects.toThrow('db down');
      expect(gps.devices.size).toBe(0);
      const created = gps.log.find((l) => l.startsWith('create:'))!.slice('create:'.length);
      expect(gps.log.indexOf(`hardDelete:${created}`)).toBeLessThan(
        gps.log.findIndex((l) => l.startsWith('vehicleHardDelete:')),
      );
      expect(vehiclesRepo.hardDelete).toHaveBeenCalledTimes(1);
      await expect(vehiclesRepo.findById('v-1')).resolves.toBeNull();
    });

    it('rollback: a mounted pre-existing `wolny` device is restored with its previous stamp, then the vehicle goes', async () => {
      const before = new Date('2026-10-28T09:00:00.000Z');
      const { svc, gps, attachmentsRepo } = world({
        devices: [{ id: 'gps-free', number: '117', statusChangedAt: before, statusChangedById: 'u-old', notes: 'po teście' }],
      });
      (attachmentsRepo.create as jest.Mock).mockRejectedValueOnce(new Error('db down'));
      await expect(
        svc.create(makeAuth('admin', ACTOR), createDto({ gpsDeviceNumber: '117' }), [
          makeUpload('gps'),
        ]),
      ).rejects.toThrow('db down');
      expect(gps.devices.get('gps-free')).toMatchObject({
        status: 'wolny',
        vehicleId: null,
        statusChangedAt: before,
        statusChangedById: 'u-old',
        notes: 'po teście',
      });
      expect(gps.log.indexOf('restore:gps-free')).toBeLessThan(
        gps.log.findIndex((l) => l.startsWith('vehicleHardDelete:')),
      );
    });
  });

  describe('update', () => {
    const MOUNTED = { id: 'gps-a', number: 'A-1', status: 'uzywany' as const, vehicleId: 'v-1' };
    const vehicle = () => makeVehicle({ id: 'v-1', attachments: [umowa()] });

    it('the same number (whitespace aside — Zod trims) → no-op: no link writes', async () => {
      const { svc, gps } = world({ devices: [MOUNTED], vehicles: [vehicle()] });
      const out = await svc.update('v-1', { gpsDeviceNumber: 'A-1', notes: 'x' }, [], makeAuth('admin', ACTOR));
      expect(out.gpsDevice).toEqual({ id: 'gps-a', number: 'A-1', gpsId: null, status: 'uzywany' });
      expect(gps.log.filter((l) => l !== 'tx')).toEqual([]);
    });

    it('absent number → unchanged; an untouched device no longer requires the umowa (decision 2026-11-18)', async () => {
      const { svc, gps } = world({
        devices: [MOUNTED],
        vehicles: [makeVehicle({ id: 'v-1' })],
      });
      const out = await svc.update('v-1', { notes: 'x' }, [], makeAuth('admin', ACTOR));
      expect(out).toMatchObject({ notes: 'x', gpsDevice: { id: 'gps-a', number: 'A-1' } });
      expect(gps.log.filter((l) => l !== 'tx')).toEqual([]);
    });

    it('replace with an unknown number → the previous device returns to `wolny`, a new one is mounted', async () => {
      const { svc, gps } = world({ devices: [MOUNTED], vehicles: [vehicle()] });
      const { out, store } = await withAudit(() =>
        svc.update('v-1', { gpsDeviceNumber: 'B-2' }, [], makeAuth('opiekun', ACTOR)),
      );
      expect(gps.devices.get('gps-a')).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: ACTOR });
      expect(out.gpsDevice).toMatchObject({ number: 'B-2', status: 'uzywany' });
      expect(store.metadata).toMatchObject({
        gpsDevice: { released: { id: 'gps-a', number: 'A-1', status: 'wolny' }, created: { number: 'B-2' } },
      });
      // release before mount (UNIQUE vehicleId), inside the lock
      expect(gps.log.indexOf('lock:v-1')).toBeLessThan(gps.log.indexOf('unmount:gps-a'));
    });

    it('replace with a known `wolny` device → mounted; the old one is free', async () => {
      const { svc, gps } = world({
        devices: [MOUNTED, { id: 'gps-b', number: 'B-2' }],
        vehicles: [vehicle()],
      });
      const out = await svc.update('v-1', { gpsDeviceNumber: 'B-2' }, [], makeAuth('admin', ACTOR));
      expect(out.gpsDevice).toEqual({ id: 'gps-b', number: 'B-2', gpsId: null, status: 'uzywany' });
      expect(gps.devices.get('gps-a')?.status).toBe('wolny');
      expect(gps.devices.size).toBe(2);
    });

    it('clear (null) → the device returns to `wolny`, the umowa is no longer required', async () => {
      const { svc, gps } = world({
        devices: [MOUNTED],
        vehicles: [makeVehicle({ id: 'v-1' })],
      });
      const out = await svc.update('v-1', { gpsDeviceNumber: null }, [], makeAuth('admin', ACTOR));
      expect(out.gpsDevice).toBeNull();
      expect(gps.devices.get('gps-a')).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: ACTOR });
    });

    it('a number mounted in another vehicle → 409, the current device untouched', async () => {
      const { svc, gps } = world({
        devices: [MOUNTED, { id: 'gps-x', number: 'X-9', status: 'uzywany', vehicleId: 'v-other' }],
        vehicles: [vehicle()],
      });
      const err = await rejection(svc.update('v-1', { gpsDeviceNumber: 'X-9' }, [], makeAuth('admin', ACTOR)));
      expect(codeOf(err)).toBe('GPS_DEVICE_MOUNTED_ELSEWHERE');
      expect(gps.devices.get('gps-a')).toMatchObject({ status: 'uzywany', vehicleId: 'v-1' });
      expect(gps.log).toEqual([]);
    });

    it('a number in serwis → 409 GPS_DEVICE_IN_SERVICE', async () => {
      const { svc } = world({
        devices: [MOUNTED, { id: 'gps-s', number: 'S-1', status: 'serwis' }],
        vehicles: [vehicle()],
      });
      expect(codeOf(await rejection(svc.update('v-1', { gpsDeviceNumber: 'S-1' }, [], makeAuth('admin'))))).toBe(
        'GPS_DEVICE_IN_SERVICE',
      );
    });

    it("a device's ID typed as the number → 409 GPS_DEVICE_NUMBER_IS_GPS_ID; the current device untouched (docs/31 stage 16)", async () => {
      const { svc, gps } = world({
        devices: [MOUNTED, { id: 'gps-id', number: 'MOB-77', gpsId: 'IMEI-77' }],
        vehicles: [vehicle()],
      });
      const err = await rejection(svc.update('v-1', { gpsDeviceNumber: 'IMEI-77' }, [], makeAuth('opiekun', ACTOR)));
      expect(codeOf(err)).toBe('GPS_DEVICE_NUMBER_IS_GPS_ID');
      expect((err as ConflictException).getResponse()).toMatchObject({
        extensions: { device: { id: 'gps-id', number: 'MOB-77', gpsId: 'IMEI-77' } },
      });
      expect(gps.devices.get('gps-a')).toMatchObject({ status: 'uzywany', vehicleId: 'v-1' });
      expect(gps.devices.size).toBe(2);
      expect(gps.log).toEqual([]);
    });

    it('adding a number to a vehicle without a device needs the umowa (422) — a registry mount does not', async () => {
      const { svc } = world({ vehicles: [makeVehicle({ id: 'v-1' })] });
      await expect(svc.update('v-1', { gpsDeviceNumber: 'N-1' }, [], makeAuth('admin'))).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('a deactivated vehicle keeps its device (docs/31 §3 п. 28)', async () => {
      const { svc, gps } = world({ devices: [MOUNTED], vehicles: [vehicle()] });
      const out = await svc.update('v-1', { active: false }, [], makeAuth('admin', ACTOR));
      expect(out.gpsDevice).toEqual({ id: 'gps-a', number: 'A-1', gpsId: null, status: 'uzywany' });
      expect(gps.devices.get('gps-a')?.vehicleId).toBe('v-1');
      await svc.deactivate('v-1', makeAuth('admin', ACTOR)).catch(() => undefined);
      expect(gps.devices.get('gps-a')?.vehicleId).toBe('v-1');
    });
  });

  // User decision 2026-11-18 (docs/36 §3 p. 14): imported vehicles arrive with
  // a device number but without the umowa GPS scan. The scan is required only
  // when the save sets or changes the device; a PATCH that keeps the device
  // (number absent or re-sent unchanged) saves its other fields. Removing the
  // last approved umowa of a device that stays is still 422.
  describe('umowa GPS only when the device is set or changed (decision 2026-11-18)', () => {
    const MOUNTED = { id: 'gps-a', number: 'A-1', status: 'uzywany' as const, vehicleId: 'v-1' };
    const opiekun = makeAuth('opiekun', 'op-fixture');
    /** An imported vehicle: a device, no umowa, Certyfikat L still to fill in. */
    const imported = (attachments: VehicleRowAttachment[] = []) =>
      makeVehicle({ id: 'v-1', certificateL: false, pendingFields: ['certificateL'], attachments });

    function withController(seed: Parameters<typeof world>[0]) {
      const built = world(seed);
      const controller = new VehiclesController(built.svc, {} as VehicleDailyKmService, fakeDataFillMode());
      return { ...built, controller };
    }

    it.each([
      ['JSON, no number', { certificateL: true }],
      ['JSON, the same number re-sent', { certificateL: true, gpsDeviceNumber: 'A-1' }],
      ['multipart, no number', { certificateL: 'true' }],
      ['multipart, the same number re-sent (whitespace trimmed)', { certificateL: 'true', gpsDeviceNumber: ' A-1 ' }],
    ])('PATCH %s of a device-without-umowa vehicle → saved, mark cleared, device untouched', async (_l, body) => {
      const { controller, gps } = withController({ devices: [MOUNTED], vehicles: [imported()] });
      const out = await controller.update(opiekun, 'v-1', body, {});
      expect(out).toMatchObject({
        certificateL: true,
        pendingFields: [],
        gpsDevice: { id: 'gps-a', number: 'A-1', status: 'uzywany' },
      });
      expect(gps.log.filter((l) => l !== 'tx')).toEqual([]);
    });

    it.each([
      ['JSON, an unknown number', { certificateL: true, gpsDeviceNumber: 'B-2' }],
      ['JSON, a free registry device', { certificateL: true, gpsDeviceNumber: 'F-3' }],
      ['multipart, an unknown number', { certificateL: 'true', gpsDeviceNumber: 'B-2' }],
      ['multipart, a free registry device', { certificateL: 'true', gpsDeviceNumber: 'F-3' }],
    ])('PATCH changing the device (%s) without an umowa → 422, nothing written', async (_l, body) => {
      const { controller, gps, vehiclesRepo } = withController({
        devices: [MOUNTED, { id: 'gps-f', number: 'F-3' }],
        vehicles: [imported()],
      });
      const err = await catchUnprocessable(() => controller.update(opiekun, 'v-1', body, {}));
      expect(err.getResponse()).toMatchObject({
        violations: ['Wymagany skan umowy GPS (gps) gdy pojazd ma urządzenie GPS'],
      });
      expect(vehiclesRepo.update).not.toHaveBeenCalled();
      expect(gps.devices.get('gps-a')).toMatchObject({ status: 'uzywany', vehicleId: 'v-1' });
      expect(gps.devices.get('gps-f')).toMatchObject({ status: 'wolny', vehicleId: null });
      expect(gps.log).toEqual([]);
    });

    it('PATCH changing the device with the umowa uploaded in the same request → saved', async () => {
      const { svc } = world({ devices: [MOUNTED], vehicles: [imported()] });
      const out = await svc.update('v-1', { gpsDeviceNumber: 'B-2' }, [makeUpload('gps')], opiekun);
      expect(out.gpsDevice).toMatchObject({ number: 'B-2', status: 'uzywany' });
    });

    it('a pending umowa does not satisfy a device change (docs/30 §3 row 3)', async () => {
      const pending = makeRowAttachment({ id: 'att-p', category: 'gps', status: 'pending' });
      const { svc } = world({ devices: [MOUNTED], vehicles: [imported([pending])] });
      await expect(svc.update('v-1', { gpsDeviceNumber: 'B-2' }, [], opiekun)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('removing the last approved umowa while the device stays → still 422 (multipart)', async () => {
      // `removeAttachmentIds` is a UUID array in the schema.
      const ATT = '3b0c6e1e-5d2f-4c1a-9e7b-2f4d8a6c0b11';
      const umowaRow = makeRowAttachment({ id: ATT, category: 'gps' });
      const gps = new InMemoryGpsDevicesRepository({ devices: [fakeDevice(MOUNTED)] });
      const built = buildService({
        vehicles: [imported([umowaRow])],
        carriers: [makeCarrier()],
        users: makeValidPeople(),
        attachments: [makeAttachmentRow({ id: ATT, category: 'gps' })],
        gps,
      });
      const controller = new VehiclesController(built.svc, {} as VehicleDailyKmService, fakeDataFillMode());
      await expect(
        controller.update(makeAuth('admin'), 'v-1', { removeAttachmentIds: JSON.stringify([ATT]) }, {}),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(built.attachmentsRepo.softDelete).not.toHaveBeenCalled();
    });

    it('removing one of two approved umowy, or replacing the last one in the same request → saved', async () => {
      const a1 = makeRowAttachment({ id: 'att-1', category: 'gps' });
      const a2 = makeRowAttachment({ id: 'att-2', category: 'gps' });
      const build = (attachments: VehicleRowAttachment[]) =>
        buildService({
          vehicles: [imported(attachments)],
          carriers: [makeCarrier()],
          users: makeValidPeople(),
          attachments: attachments.map((a) => makeAttachmentRow({ id: a.id, category: 'gps' })),
          gps: new InMemoryGpsDevicesRepository({ devices: [fakeDevice(MOUNTED)] }),
        });
      const two = build([a1, a2]);
      await expect(
        two.svc.update('v-1', { removeAttachmentIds: ['att-1'] }, [], makeAuth('admin')),
      ).resolves.toMatchObject({ id: 'v-1' });
      const one = build([a1]);
      await expect(
        one.svc.update('v-1', { removeAttachmentIds: ['att-1'] }, [makeUpload('gps')], makeAuth('admin')),
      ).resolves.toMatchObject({ id: 'v-1' });
      expect(one.attachmentsRepo.softDelete).toHaveBeenCalledWith('att-1');
    });

    it('removing a PENDING umowa of a device without an approved one → saved (no approved scan is lost)', async () => {
      const pending = makeRowAttachment({ id: 'att-p', category: 'gps', status: 'pending' });
      const built = buildService({
        vehicles: [imported([pending])],
        carriers: [makeCarrier()],
        users: makeValidPeople(),
        attachments: [makeAttachmentRow({ id: 'att-p', category: 'gps', status: 'pending' })],
        gps: new InMemoryGpsDevicesRepository({ devices: [fakeDevice(MOUNTED)] }),
      });
      await expect(
        built.svc.update('v-1', { removeAttachmentIds: ['att-p'] }, [], makeAuth('admin')),
      ).resolves.toMatchObject({ id: 'v-1' });
    });

    it('create is unchanged: a device without an umowa → 422', async () => {
      const { svc } = world();
      await expect(
        svc.create(makeAuth('admin'), createDto({ gpsDeviceNumber: 'N-1' }), []),
      ).rejects.toThrow(UnprocessableEntityException);
    });
  });

  describe('soft-delete', () => {
    it('releases the device to `wolny`, stamped by the caller — after the vehicle row', async () => {
      const { svc, gps } = world({
        devices: [{ id: 'gps-a', number: 'A-1', status: 'uzywany', vehicleId: 'v-1' }],
        vehicles: [makeVehicle({ id: 'v-1' })],
      });
      const { store } = await withAudit(() => svc.softDelete('v-1', makeAuth('opiekun', ACTOR)));
      expect(gps.devices.get('gps-a')).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: ACTOR });
      expect(store.metadata).toMatchObject({ releasedGpsDevice: { id: 'gps-a', number: 'A-1' } });
      expect(gps.log.indexOf('vehicleSoftDelete:v-1')).toBeLessThan(gps.log.indexOf('unmount:gps-a'));
    });

    it('a vehicle without a device: nothing to release', async () => {
      const { svc, gps } = world({ vehicles: [makeVehicle({ id: 'v-1' })] });
      const { store } = await withAudit(() => svc.softDelete('v-1', makeAuth('admin', ACTOR)));
      expect(store.metadata?.releasedGpsDevice).toBeUndefined();
      expect(gps.log).toEqual(['vehicleSoftDelete:v-1']);
    });
  });

  describe('DTO', () => {
    it('the device number is gpsDevice.number; the DTO has no gpsMobilePhone key (docs/31 stage 12)', async () => {
      const { svc } = world({
        devices: [{ id: 'gps-a', number: 'A-1', status: 'uzywany', vehicleId: 'v-1' }],
        vehicles: [makeVehicle({ id: 'v-1' })],
      });
      const out = await svc.getById(makeAuth('admin'), 'v-1');
      expect(out).toMatchObject({ gpsDevice: { id: 'gps-a', number: 'A-1', status: 'uzywany' } });
      expect(out).not.toHaveProperty('gpsMobilePhone');
    });

    it('gpsDevice carries the device ID «ID urządzenia» (docs/31 stage 16); null when the device has none', async () => {
      const { svc } = world({
        devices: [
          { id: 'gps-a', number: 'A-1', gpsId: '864275049183126', status: 'uzywany', vehicleId: 'v-1' },
          { id: 'gps-b', number: 'B-2', status: 'uzywany', vehicleId: 'v-2' },
        ],
        vehicles: [makeVehicle({ id: 'v-1' }), makeVehicle({ id: 'v-2', plateNumber: 'WX 22224' })],
      });
      expect((await svc.getById(makeAuth('admin'), 'v-1')).gpsDevice).toEqual({
        id: 'gps-a',
        number: 'A-1',
        gpsId: '864275049183126',
        status: 'uzywany',
      });
      expect((await svc.getById(makeAuth('admin'), 'v-2')).gpsDevice).toEqual({
        id: 'gps-b',
        number: 'B-2',
        gpsId: null,
        status: 'uzywany',
      });
    });
  });
});

// ── «Do uzupełnienia» (docs/36 §3.1 p. 11, 12, decisions 9, 11) ──

describe('VehiclesService — pendingFields', () => {
  /** An imported vehicle: certificateL false + type STD are placeholders. */
  function imported(overrides: Partial<VehicleRow> = {}): VehicleRow {
    return makeVehicle({
      id: 'v-1',
      certificateL: false,
      type: 'STD',
      pendingFields: ['certificateL', 'type'],
      ...overrides,
    });
  }

  function setup(rows: VehicleRow[] = [imported()]) {
    const built = buildService({ vehicles: rows, carriers: [makeCarrier()] });
    const controller = new VehiclesController(built.svc, {} as VehicleDailyKmService, fakeDataFillMode());
    return { ...built, controller };
  }

  function patchOf(repo: VehiclesRepository): Record<string, unknown> {
    const calls = (repo.update as jest.Mock).mock.calls;
    return calls[calls.length - 1]?.[1] as Record<string, unknown>;
  }

  it('a JSON PATCH clears a flag by presence — false is a real answer (§3.1 p. 11)', async () => {
    const { svc, vehiclesRepo } = setup();
    const out = await svc.update('v-1', { certificateL: false }, [], makeAuth('admin'));
    expect(patchOf(vehiclesRepo)).toMatchObject({
      certificateL: false,
      pendingFields: ['type'],
    });
    expect(out.pendingFields).toEqual(['type']);
  });

  it('partial save (decision 9): another field only — the marks stay, pendingFields not written', async () => {
    const { svc, vehiclesRepo } = setup();
    const out = await svc.update('v-1', { notes: 'tylko notatka' }, [], makeAuth('admin'));
    expect(patchOf(vehiclesRepo)).not.toHaveProperty('pendingFields');
    expect(out.pendingFields).toEqual(['certificateL', 'type']);
  });

  it('a complete vehicle is never written a pendingFields', async () => {
    const { svc, vehiclesRepo } = setup([makeVehicle({ id: 'v-1' })]);
    await svc.update('v-1', { certificateL: true, type: 'MEGA' }, [], makeAuth('admin'));
    expect(patchOf(vehiclesRepo)).not.toHaveProperty('pendingFields');
  });

  it('multipart: the coerced boolean / enum parts clear like their JSON twins', async () => {
    const { controller, vehiclesRepo } = setup();
    const out = await controller.update(
      makeAuth('opiekun', 'op-fixture'),
      'v-1',
      { certificateL: 'false', type: 'STD' },
      {},
    );
    expect(patchOf(vehiclesRepo)).toMatchObject({
      certificateL: false,
      type: 'STD',
      pendingFields: [],
    });
    expect(out.pendingFields).toEqual([]);
  });

  it('decision 11: a przewoźnik sees no marks on list and detail; staff do', async () => {
    const { svc } = setup();
    const carrier = makeAuth('przewoznik', 'u-c-1');
    expect((await svc.list(carrier, { limit: 50 })).items.map((v) => v.pendingFields)).toEqual([
      [],
    ]);
    expect((await svc.getById(carrier, 'v-1')).pendingFields).toEqual([]);
    expect((await svc.getById(makeAuth('admin'), 'v-1')).pendingFields).toEqual([
      'certificateL',
      'type',
    ]);
  });

  it('a staff role scrubbed for another reason (dyspozytor: no rates) keeps the marks', async () => {
    const { svc } = setup([imported({ dispatchTeamId: 't-1', plannerId: 'u-pl' })]);
    const dysp = makeAuthUser('dyspozytor', { sub: 'u-d', teamIds: ['t-1'] });
    const [row] = (await svc.list(dysp, { limit: 50 })).items;
    expect(row?.rateDe).toBeNull();
    expect(row?.pendingFields).toEqual(['certificateL', 'type']);
  });

  it('decision 11 on the carrier-scrubbed path: hidden next to the assignment blanking', async () => {
    // A vehicle «czeka na przypisanie» goes through the second branch of
    // `_scrubForViewer` — the marks must be hidden there too.
    const { svc } = setup([imported({ plannerId: null, dispatchTeamId: null })]);
    const out = await svc.getById(makeAuth('przewoznik', 'u-c-1'), 'v-1');
    expect(out.awaitingAssignment).toBe(true);
    expect(out.pendingFields).toEqual([]);
  });
});

// ── Decision 15 — rates left NULL by the import are pendable ──

describe('VehiclesService — pending rates (docs/36 decision 15)', () => {
  const RATES = ['rateDe', 'rateUe', 'rateExport', 'rateImport'];

  /** An imported vehicle: certificateL placeholder + four rates left NULL. */
  function importedNoRates(overrides: Partial<VehicleRow> = {}): VehicleRow {
    return makeVehicle({
      id: 'v-1',
      certificateL: false,
      rateDe: null,
      rateUe: null,
      rateExport: null,
      rateImport: null,
      pendingFields: ['certificateL', ...RATES],
      dispatchTeamId: 't-1',
      plannerId: 'u-pl',
      ...overrides,
    });
  }

  function setup(rows: VehicleRow[] = [importedNoRates()]) {
    const built = buildService({ vehicles: rows, carriers: [makeCarrier()] });
    const controller = new VehiclesController(built.svc, {} as VehicleDailyKmService, fakeDataFillMode());
    return { ...built, controller };
  }

  function patchOf(repo: VehiclesRepository): Record<string, unknown> {
    const calls = (repo.update as jest.Mock).mock.calls;
    return calls[calls.length - 1]?.[1] as Record<string, unknown>;
  }

  it('a JSON PATCH with rate 0 clears that rate — 0 is a valid rate', async () => {
    const { svc, vehiclesRepo } = setup();
    const out = await svc.update('v-1', { rateDe: 0, rateUe: 1.15 }, [], makeAuth('admin'));
    expect(patchOf(vehiclesRepo)).toMatchObject({
      rateDe: 0,
      rateUe: 1.15,
      pendingFields: ['certificateL', 'rateExport', 'rateImport'],
    });
    expect(out.pendingFields).toEqual(['certificateL', 'rateExport', 'rateImport']);
  });

  it('partial save (decision 9): no rate in the PATCH — no rule demands one, marks stay', async () => {
    const { svc, vehiclesRepo } = setup();
    const out = await svc.update('v-1', { certificateL: true }, [], makeAuth('opiekun', 'op-fixture'));
    const patch = patchOf(vehiclesRepo);
    expect(patch).toMatchObject({ certificateL: true, pendingFields: RATES });
    for (const k of RATES) expect(patch).not.toHaveProperty(k);
    expect(out.pendingFields).toEqual(RATES);
  });

  it('multipart: numeric rate parts (incl. "0") clear like their JSON twins; an empty part does not', async () => {
    const { controller, vehiclesRepo } = setup();
    const out = await controller.update(
      makeAuth('opiekun', 'op-fixture'),
      'v-1',
      { rateDe: '0', rateUe: '1.2', rateExport: '0.95', rateImport: '' },
      {},
    );
    expect(patchOf(vehiclesRepo)).toMatchObject({
      rateDe: 0,
      rateUe: 1.2,
      rateExport: 0.95,
      pendingFields: ['certificateL', 'rateImport'],
    });
    expect(patchOf(vehiclesRepo)).not.toHaveProperty('rateImport');
    expect(out.pendingFields).toEqual(['certificateL', 'rateImport']);
  });

  it('all four rates saved → the rate marks are gone', async () => {
    const { svc, vehiclesRepo } = setup([importedNoRates({ pendingFields: [...RATES] })]);
    const out = await svc.update(
      'v-1',
      { rateDe: 1, rateUe: 1, rateExport: 1, rateImport: 1 },
      [],
      makeAuth('admin'),
    );
    expect(patchOf(vehiclesRepo)).toMatchObject({ pendingFields: [] });
    expect(out.pendingFields).toEqual([]);
  });

  it('the rate keys reach only a viewer with vehicles.rates.read (list + detail)', async () => {
    const { svc } = setup();
    const dysp = makeAuthUser('dyspozytor', { sub: 'u-d', teamIds: ['t-1'] });
    const [row] = (await svc.list(dysp, { limit: 50 })).items;
    expect(row?.rateDe).toBeNull();
    expect(row?.pendingFields).toEqual(['certificateL']);
    expect((await svc.getById(dysp, 'v-1')).pendingFields).toEqual(['certificateL']);
    for (const viewer of [makeAuth('admin'), makeAuth('opiekun', 'op-fixture')]) {
      expect((await svc.getById(viewer, 'v-1')).pendingFields).toEqual([
        'certificateL',
        ...RATES,
      ]);
    }
    const planista = makeAuthUser('planista', { sub: 'u-pl' });
    expect((await svc.getById(planista, 'v-1')).pendingFields).toEqual([
      'certificateL',
      ...RATES,
    ]);
  });

  it('the strip follows the capability, not the role: a planista without vehicles.rates.read', async () => {
    const { svc } = setup();
    const noRates = withoutPermission(
      makeAuthUser('planista', { sub: 'u-pl' }),
      'vehicles.rates.read',
    );
    const out = await svc.getById(noRates, 'v-1');
    expect(out.rateDe).toBeNull();
    expect(out.pendingFields).toEqual(['certificateL']);
  });

  it('a dyspozytor whose vehicle has only rate marks sees none', async () => {
    const { svc } = setup([importedNoRates({ pendingFields: [...RATES] })]);
    const dysp = makeAuthUser('dyspozytor', { sub: 'u-d', teamIds: ['t-1'] });
    expect((await svc.getById(dysp, 'v-1')).pendingFields).toEqual([]);
  });

  it('a carrier still gets [] (decision 11 wins)', async () => {
    const { svc } = setup();
    expect((await svc.getById(makeAuth('przewoznik', 'u-c-1'), 'v-1')).pendingFields).toEqual([]);
  });
});

// ─── docs/37 — «Tryb uzupełniania danych» ───────────────────

describe('VehiclesService — data-fill mode (docs/37 §4.4–4.7)', () => {
  const ADMIN = makeAuth('admin');
  const UMOWA = makeRowAttachment({ id: 'att-gps', category: 'gps', status: 'approved' });
  const NUMBER = '4412 553 101';
  const NO_PEOPLE = { plannerId: undefined, dispatchTeamId: undefined };

  /** The identity minimum (+ the schema defaults) — what the relaxed body parses to. */
  function fillMinimal(
    overrides: Record<string, unknown> = {},
  ): Parameters<VehiclesService['createInFillMode']>[1] {
    return {
      carrierId: 'c-1',
      plateNumber: 'WA0009',
      euro: 'VI',
      fuelCard: false,
      ...overrides,
    } as Parameters<VehiclesService['createInFillMode']>[1];
  }

  function mountedRegistry(): InMemoryGpsDevicesRepository {
    return new InMemoryGpsDevicesRepository({
      devices: [fakeDevice({ id: 'd-1', number: NUMBER, status: 'uzywany', vehicleId: 'v-1' })],
    });
  }

  function createArgs(repo: VehiclesRepository): Record<string, unknown> {
    return (repo.create as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
  }

  function writtenMarks(repo: VehiclesRepository): unknown[] {
    return (repo.update as jest.Mock).mock.calls
      .map((call) => (call[1] as Record<string, unknown>).pendingFields)
      .filter((v) => v !== undefined);
  }

  describe('createInFillMode', () => {
    it('empty certificateL / type / rates → the docs/36 placeholders + marks; < 2 of GB / IT / FR → `countries`, no 422', async () => {
      const { svc, vehiclesRepo } = buildService({ carriers: [makeCarrier()] });
      await svc.createInFillMode(ADMIN, fillMinimal({ gb: true }), []);
      expect(createArgs(vehiclesRepo)).toMatchObject({
        certificateL: false,
        type: 'STD',
        rateDe: null,
        rateUe: null,
        rateExport: null,
        rateImport: null,
        pendingFields: [
          'certificateL',
          'type',
          'rateDe',
          'rateUe',
          'rateExport',
          'rateImport',
          'countries',
        ],
      });
    });

    it('a device without the umowa GPS file part → mark `gpsAgreementScan` (no 422); the device is linked', async () => {
      const gps = new InMemoryGpsDevicesRepository();
      const { svc, vehiclesRepo } = buildService({ carriers: [makeCarrier()], gps });
      await svc.createInFillMode(
        ADMIN,
        fillMinimal({ ...REQUIRED_VEHICLE_FIELDS, ...NO_PEOPLE, gpsDeviceNumber: NUMBER }),
        [],
      );
      expect(createArgs(vehiclesRepo).pendingFields).toEqual(['gpsAgreementScan']);
      expect(gps.deviceOf('v-1')).toMatchObject({ number: NUMBER, status: 'uzywany' });
    });

    it('the device WITH the umowa file part → no mark', async () => {
      const { svc, vehiclesRepo } = buildService({ carriers: [makeCarrier()] });
      await svc.createInFillMode(
        ADMIN,
        fillMinimal({ ...REQUIRED_VEHICLE_FIELDS, ...NO_PEOPLE, gpsDeviceNumber: NUMBER }),
        [makeUpload('gps')],
      );
      expect(createArgs(vehiclesRepo).pendingFields).toEqual([]);
    });

    it('a complete body → no mark and no placeholder (the values go through)', async () => {
      const { svc, vehiclesRepo } = buildService({ carriers: [makeCarrier()] });
      await svc.createInFillMode(
        ADMIN,
        fillMinimal({ ...REQUIRED_VEHICLE_FIELDS, ...NO_PEOPLE, certificateL: false, rateDe: 0 }),
        [],
      );
      expect(createArgs(vehiclesRepo)).toMatchObject({ certificateL: false, rateDe: 0, pendingFields: [] });
    });

    it('«data under a checkbox» stays a 422: fuel card without the porozumienie flag', async () => {
      const { svc, vehiclesRepo } = buildService({ carriers: [makeCarrier()] });
      await expect(
        svc.createInFillMode(
          ADMIN,
          fillMinimal({
            fuelCard: true,
            agreement: false,
            fuelCardNumber: '1234567890123456',
            fuelCardExpiry: '2030-01-01',
            fuelCardPin: '1234',
          }),
          [],
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(vehiclesRepo.create).not.toHaveBeenCalled();
    });

    it('the strict create is unchanged: a device without the umowa and one country are 422s', async () => {
      const { svc, vehiclesRepo } = buildService({ carriers: [makeCarrier()], users: makeValidPeople() });
      await expect(svc.create(ADMIN, createDto({ gpsDeviceNumber: NUMBER }), [])).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      await expect(svc.create(ADMIN, createDto({ it: false }), [])).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      expect(vehiclesRepo.create).not.toHaveBeenCalled();
    });

    it('notes the mode on the audit row', async () => {
      const { svc } = buildService({ carriers: [makeCarrier()] });
      const store: AuditContextStore = { actor: { userId: ADMIN.sub, userRole: 'admin' }, ipAddress: null };
      await AuditContext.run(store, () =>
        svc.createInFillMode(ADMIN, fillMinimal({ gb: true, it: true }), []),
      );
      expect(store.metadata).toMatchObject({ dataFillMode: true });
    });
  });

  describe('PATCH tolerance by mark (§4.7)', () => {
    const ONE_COUNTRY = { gb: true, it: false, fr: false };

    it('«min. 2 z 3» is not checked while the `countries` mark stands', async () => {
      const { svc } = buildService({
        vehicles: [makeVehicle({ ...ONE_COUNTRY, pendingFields: ['countries'] })],
      });
      const dto = await svc.update('v-1', { notes: 'uzupełniam' }, [], ADMIN);
      expect(dto.pendingFields).toEqual(['countries']);
    });

    it('without the mark the service refuses it (422 — the rule left the PATCH schema)', async () => {
      const { svc } = buildService({ vehicles: [makeVehicle(ONE_COUNTRY)] });
      const err = await catchUnprocessable(() => svc.update('v-1', { notes: 'x' }, [], ADMIN));
      expect(err.getResponse()).toMatchObject({
        violations: ['Wymagane min. 2 z 3 dostępów: gb / it / fr'],
      });
    });

    it('a CHANGE of the device still needs the umowa GPS, mark or not', async () => {
      const { svc } = buildService({
        vehicles: [makeVehicle({ pendingFields: ['gpsAgreementScan'] })],
        gps: mountedRegistry(),
      });
      await expect(
        svc.update('v-1', { gpsDeviceNumber: '4412 553 999' }, [], ADMIN),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });
  });

  describe('clearing by state (§4.6)', () => {
    it('PATCH (JSON): the second country drops `countries`; other marks stay', async () => {
      const { svc, vehiclesRepo } = buildService({
        vehicles: [
          makeVehicle({ gb: true, it: false, fr: false, pendingFields: ['rateDe', 'countries'] }),
        ],
      });
      const dto = await svc.update('v-1', { it: true }, [], ADMIN);
      expect(dto.pendingFields).toEqual(['rateDe']);
      expect(writtenMarks(vehiclesRepo)).toContainEqual(['rateDe']);
    });

    it('PATCH: taking the device off drops `gpsAgreementScan`', async () => {
      const gps = mountedRegistry();
      const { svc } = buildService({
        vehicles: [makeVehicle({ pendingFields: ['gpsAgreementScan', 'type'] })],
        gps,
      });
      const dto = await svc.update('v-1', { gpsDeviceNumber: null }, [], ADMIN);
      expect(gps.deviceOf('v-1')).toBeNull();
      expect(dto.pendingFields).toEqual(['type']);
    });

    it('PATCH keeping the device without a file keeps `gpsAgreementScan` (nothing written for it)', async () => {
      const { svc, vehiclesRepo } = buildService({
        vehicles: [makeVehicle({ pendingFields: ['gpsAgreementScan'] })],
        gps: mountedRegistry(),
      });
      const dto = await svc.update('v-1', { notes: 'x', gpsDeviceNumber: NUMBER }, [], ADMIN);
      expect(dto.pendingFields).toEqual(['gpsAgreementScan']);
      expect(writtenMarks(vehiclesRepo)).toEqual([]);
    });

    it('PATCH (multipart) with the umowa GPS part: the approved upload drops `gpsAgreementScan`', async () => {
      const gps = mountedRegistry();
      const before = makeVehicle({ pendingFields: ['gpsAgreementScan'] });
      const { svc, vehiclesRepo, attachmentsRepo } = buildService({ vehicles: [before], gps });
      (vehiclesRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        gpsDevice: gps.deviceOf('v-1'),
        attachments: (attachmentsRepo.create as jest.Mock).mock.calls.length > 0 ? [UMOWA] : [],
      }));
      const controller = new VehiclesController(svc, {} as VehicleDailyKmService, fakeDataFillMode());
      const dto = await controller.update(ADMIN, 'v-1', { notes: 'skan' }, {
        gps: [makeUpload('gps').file as Express.Multer.File],
      });
      expect(dto.pendingFields).toEqual([]);
      expect(writtenMarks(vehiclesRepo)).toContainEqual([]);
    });

    it('PATCH (multipart): GB / IT / FR as text parts drop `countries`', async () => {
      const { svc } = buildService({
        vehicles: [makeVehicle({ gb: true, it: false, fr: false, pendingFields: ['countries'] })],
      });
      const controller = new VehiclesController(svc, {} as VehicleDailyKmService, fakeDataFillMode());
      const dto = await controller.update(ADMIN, 'v-1', { gb: 'true', it: 'false', fr: 'true' }, {});
      expect(dto.pendingFields).toEqual([]);
    });

    it.each([
      ['an approved (staff) upload drops the mark', 'approved' as const, [[]]],
      ['a pending (carrier) upload keeps it', 'pending' as const, []],
    ])('attachment upload («Dokumenty» tab): %s', async (_label, status, expected) => {
      const gps = mountedRegistry();
      const before = makeVehicle({ pendingFields: ['gpsAgreementScan'] });
      const { svc, vehiclesRepo, attachmentsRepo } = buildService({ vehicles: [before], gps });
      (vehiclesRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        gpsDevice: gps.deviceOf('v-1'),
        attachments:
          (attachmentsRepo.create as jest.Mock).mock.calls.length > 0 ? [{ ...UMOWA, status }] : [],
      }));
      await svc.attachFile('v-1', 'gps', makeUpload('gps').file, { status, uploadedById: 'u-actor' });
      expect(writtenMarks(vehiclesRepo)).toEqual(expected);
    });

    it('attachment delete of another category keeps a standing mark — nothing written', async () => {
      const { svc, vehiclesRepo } = buildService({
        vehicles: [makeVehicle({ pendingFields: ['gpsAgreementScan'] })],
        attachments: [makeAttachmentRow({ id: 'att-a', category: 'agreement' })],
        gps: mountedRegistry(),
      });
      await svc.deleteAttachment('v-1', 'att-a');
      expect(writtenMarks(vehiclesRepo)).toEqual([]);
    });

    // docs/37 §5.2 decision 9 — the DELETE route does not refuse the last
    // approved umowa of a vehicle whose device stays; the vehicle gets the mark.
    describe('attachment delete of the umowa GPS (decision 9)', () => {
      function deleting(opts: { remaining: VehicleRow['attachments']; device: boolean; pendingFields?: string[] }) {
        const gps = opts.device ? mountedRegistry() : new InMemoryGpsDevicesRepository();
        const before = makeVehicle({ pendingFields: opts.pendingFields ?? ['rateDe'] });
        const built = buildService({
          vehicles: [before],
          attachments: [makeAttachmentRow({ id: 'att-gps', category: 'gps', status: 'approved' })],
          gps,
        });
        (built.vehiclesRepo.findById as jest.Mock).mockImplementation(async () => ({
          ...before,
          gpsDevice: gps.deviceOf('v-1'),
          // Before the soft-delete the umowa is there; after it only `remaining`.
          attachments:
            (built.attachmentsRepo.softDelete as jest.Mock).mock.calls.length > 0
              ? opts.remaining
              : [UMOWA, ...opts.remaining],
        }));
        return built;
      }

      it('the last approved umowa of a mounted device → `gpsAgreementScan` ADDED, noted on the audit row', async () => {
        const { svc, vehiclesRepo } = deleting({ remaining: [], device: true });
        const store: AuditContextStore = { actor: { userId: ADMIN.sub, userRole: 'admin' }, ipAddress: null };
        await AuditContext.run(store, () => svc.deleteAttachment('v-1', 'att-gps'));
        expect(writtenMarks(vehiclesRepo)).toEqual([['rateDe', 'gpsAgreementScan']]);
        expect(store.metadata).toEqual({
          pendingMarksAdded: {
            entity: 'vehicle',
            id: 'v-1',
            keys: ['gpsAgreementScan'],
            pendingFields: ['rateDe', 'gpsAgreementScan'],
          },
        });
      });

      it('only a PENDING umowa left → the mark is added too (pending files do not count)', async () => {
        const pending = makeRowAttachment({ id: 'att-gps-p', category: 'gps', status: 'pending' });
        const { svc, vehiclesRepo } = deleting({ remaining: [pending], device: true, pendingFields: [] });
        await svc.deleteAttachment('v-1', 'att-gps');
        expect(writtenMarks(vehiclesRepo)).toEqual([['gpsAgreementScan']]);
      });

      it('another approved umowa remains → no mark, nothing written', async () => {
        const other = makeRowAttachment({ id: 'att-gps-2', category: 'gps', status: 'approved' });
        const { svc, vehiclesRepo } = deleting({ remaining: [other], device: true });
        await svc.deleteAttachment('v-1', 'att-gps');
        expect(writtenMarks(vehiclesRepo)).toEqual([]);
      });

      it('no device mounted → no mark, nothing written', async () => {
        const { svc, vehiclesRepo } = deleting({ remaining: [], device: false });
        await svc.deleteAttachment('v-1', 'att-gps');
        expect(writtenMarks(vehiclesRepo)).toEqual([]);
      });

      it('the mark already stands → nothing written (no duplicate)', async () => {
        const { svc, vehiclesRepo } = deleting({
          remaining: [],
          device: true,
          pendingFields: ['gpsAgreementScan'],
        });
        await svc.deleteAttachment('v-1', 'att-gps');
        expect(writtenMarks(vehiclesRepo)).toEqual([]);
      });
    });

    it('a staff upload stays drop-only — it never ADDS a mark (decision 9 covers delete / mount only)', async () => {
      const gps = mountedRegistry();
      const before = makeVehicle({ pendingFields: [] });
      const { svc, vehiclesRepo } = buildService({ vehicles: [before], gps });
      (vehiclesRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        gpsDevice: gps.deviceOf('v-1'),
        attachments: [],
      }));
      await svc.attachFile('v-1', 'agreement', makeUpload('agreement').file, {
        status: 'approved',
        uploadedById: 'u-actor',
      });
      expect(writtenMarks(vehiclesRepo)).toEqual([]);
    });

    it('departureBlocked follows the FULL marks; the carrier gets the flag without the keys (docs/37 decisions 7, 12)', async () => {
      const { svc } = buildService({
        vehicles: [
          makeVehicle({ pendingFields: ['rateDe'], dispatchTeamId: 't-1' }),
          makeVehicle({ id: 'v-2', plateNumber: 'WA0002' }),
        ],
      });
      const staff = await svc.getById(ADMIN, 'v-1');
      expect(staff).toMatchObject({ pendingFields: ['rateDe'], departureBlocked: true });
      const clean = await svc.getById(ADMIN, 'v-2');
      expect(clean).toMatchObject({ pendingFields: [], departureBlocked: false });
      // The carrier: no key, but the flag (a rate key alone is enough).
      const carrier = await svc.getById(makeAuth('przewoznik', 'u-c-1'), 'v-1');
      expect(carrier).toMatchObject({ pendingFields: [], departureBlocked: true });
      // A viewer without the rates: the rate key is stripped, the flag stays.
      const dysp = makeAuthUser('dyspozytor', { sub: 'u-d', teamIds: ['t-1'] });
      expect(await svc.getById(dysp, 'v-1')).toMatchObject({ pendingFields: [], departureBlocked: true });
    });

    it('records the dropped marks on the audit row', async () => {
      const { svc } = buildService({
        vehicles: [makeVehicle({ gb: true, it: false, fr: false, pendingFields: ['countries'] })],
      });
      const store: AuditContextStore = { actor: { userId: ADMIN.sub, userRole: 'admin' }, ipAddress: null };
      await AuditContext.run(store, () => svc.update('v-1', { fr: true }, [], ADMIN));
      expect(store.metadata).toMatchObject({
        staleMarksDropped: { entity: 'vehicle', id: 'v-1', pendingFields: [] },
      });
    });
  });
});
