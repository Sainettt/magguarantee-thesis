import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { defer, from, lastValueFrom } from 'rxjs';

import type { CarrierDto } from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit/audit-context';
import { AuditInterceptor } from '../../common/audit/audit.interceptor';
import type { AuditWriter } from '../audit/audit.service';
import type { AuditEntryInput } from '../audit/audit.types';
import { PasswordService } from '../auth/password.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { GpsDevicesRepository } from '../gps-devices/gps-devices.repository';
import {
  InMemoryGpsDevicesRepository,
  fakeDevice,
  fakeVehicle,
  type FakeGpsDevice,
} from '../gps-devices/testing/in-memory-gps-devices.repository';
import { VehicleGpsLinkService } from '../gps-devices/vehicle-gps-link.service';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';
import type { UserRow } from '../users/users.repository';
import { UsersRepository } from '../users/users.repository';
import {
  CarriersRepository,
  type CarrierRow,
} from './carriers.repository';
import { CarrierDocumentsService } from './carrier-documents.service';
import { CarriersController } from './carriers.controller';
import { CarriersService } from './carriers.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import {
  DOCS,
  FILES,
  makeCarrierFiles,
  makeGpsLink,
  pdfFile,
} from './testing/carrier-form.fixtures';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';

const NOW = new Date('2026-05-01T10:00:00.000Z');

function makeCarrier(overrides: Partial<CarrierRow> = {}): CarrierRow {
  return {
    pendingFields: [],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    id: 'c-1',
    userId: 'u-c-1',
    login: 'pwz1',
    email: 'p@example.com',
    name: 'Pwz One',
    company: null,
    active: true,
    nip: '0000000000',
    vatId: 'PL0000000000',
    // Required post-phase3_blocks.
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
    // Derived onboarding state — non-zero defaults mean fixtures are
    // considered "fully onboarded" out of the box; tests that exercise
    // partial onboarding override `counts` explicitly.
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
    id: 'u-1',
    login: 'op1',
    email: 'op1@example.com',
    passwordHash: 'hash',
    role: 'opiekun',
    name: 'Op One',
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

function makeCarriersRepo(seed: CarrierRow[] = []): CarriersRepository {
  const rows = new Map<string, CarrierRow>();
  const archived = new Map<string, CarrierRow>();
  for (const r of seed) (r.deletedAt ? archived : rows).set(r.id, r);
  return {
    findById: jest.fn(async (id: string) => rows.get(id) ?? null),
    findByLogin: jest.fn(async (login: string) =>
      [...rows.values()].find((r) => r.login === login) ?? null,
    ),
    list: jest.fn(
      async (filters: {
        opiekunId?: string;
        active?: boolean;
        archived?: boolean;
        q?: string;
        limit: number;
        cursor?: string;
      }) => {
        let arr = [...(filters.archived === true ? archived : rows).values()];
        if (filters.opiekunId)
          arr = arr.filter((r) => r.opiekunId === filters.opiekunId);
        if (typeof filters.active === 'boolean')
          arr = arr.filter((r) => r.active === filters.active);
        return arr.slice(0, filters.limit + 1);
      },
    ),
    create: jest.fn(async (data) => {
      // `users_login_key` counts soft-deleted users — an archived carrier
      // keeps its login taken (docs/39 §4.9); only «Usuń trwale» frees it.
      if ([...rows.values(), ...archived.values()].some((r) => r.login === data.login)) {
        throw Object.assign(new Error('P2002'), {
          code: 'P2002',
          meta: { target: ['login'] },
        });
      }
      const opiekunId = data.opiekunId ?? 'op-fixture';
      const row = makeCarrier({
        id: data.id ?? `c-${rows.size + 1}`,
        userId: `u-c-${rows.size + 1}`,
        login: data.login,
        email: data.email ?? null,
        name: data.name,
        company: data.company ?? null,
        phone: data.phone ?? '+48000000000',
        opiekunId,
        opiekun: { id: opiekunId, login: 'op', name: null },
        cabotageDe: data.cabotageDe ?? false,
        registryKind: data.registryKind ?? 'ceidg',
        registryCountry: data.registryCountry ?? null,
        registryDetails: data.registryDetails ?? null,
      });
      rows.set(row.id, row);
      return row;
    }),
    update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
      const cur = rows.get(id);
      if (!cur) throw new Error('not found');
      const next: CarrierRow = { ...cur, ...(patch as Partial<CarrierRow>) };
      rows.set(id, next);
      return next;
    }),
    setActive: jest.fn(async (id: string, active: boolean) => {
      const cur = rows.get(id);
      if (!cur) throw new Error('not found');
      const next = { ...cur, active };
      rows.set(id, next);
      return next;
    }),
    // docs/39 — archive / restore. `rows` holds live carriers, `archived` the
    // soft-deleted ones (the extension's split).
    findArchivedById: jest.fn(async (id: string) => archived.get(id) ?? null),
    findOpenWork: jest.fn(async () => ({ delegations: [], claims: [] })),
    findArchiveRecords: jest.fn(async () => new Map()),
    findArchivedFleet: jest.fn(async () => ({ vehicles: [], trailers: [], drivers: [] })),
    isLoginOfArchivedCarrier: jest.fn(async (login: string) =>
      [...archived.values()].some((r) => r.login === login),
    ),
    archive: jest.fn(async (id: string, _actorId: string | null, now: Date) => {
      const cur = rows.get(id);
      if (!cur) return null;
      rows.delete(id);
      archived.set(id, { ...cur, active: false, deletedAt: now, counts: { vehicles: 0, trailers: 0, drivers: 0 } });
      return { vehicles: 2, drivers: 1, trailers: 1 };
    }),
    restore: jest.fn(async (id: string) => {
      const cur = archived.get(id);
      if (!cur) return null;
      archived.delete(id);
      rows.set(id, { ...cur, active: true, deletedAt: null });
      return { vehicles: 2, drivers: 1, trailers: 0 };
    }),
    // docs/39 §4.1 — «Usuń trwale». The lock finds any row (live or
    // archived); `purge` removes it from both maps, which frees the login.
    // Default: no history, no files — the delete is allowed.
    lockForHardDelete: jest.fn(async (id: string) => rows.has(id) || archived.has(id)),
    countHistory: jest.fn(async () => ({ delegations: 0, claims: 0, episodes: 0 })),
    listStorageKeys: jest.fn(async () => [] as string[]),
    purge: jest.fn(async (id: string) => {
      if (!rows.delete(id) && !archived.delete(id)) return null;
      return { vehicles: 3, drivers: 2, trailers: 1 };
    }),
    // The service-side transaction of the multipart create / update just runs
    // the callback here (the real one is `PrismaService.inTransaction`).
    transaction: jest.fn(async (fn: () => Promise<unknown>) => fn()),
  } as unknown as CarriersRepository;
}

/** A fake Prisma P2003 (foreign-key violation) — same shape Prisma throws. */
function makeP2003(): Error {
  return Object.assign(new Error('Foreign key constraint failed'), {
    code: 'P2003',
  });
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

/** Asserts the 409 body carries the machine code both top-level and in extensions. */
function expectReferencesCode(err: ConflictException, code: string): void {
  const body = err.getResponse() as {
    code?: string;
    extensions?: { code?: string };
  };
  expect(body.code).toBe(code);
  expect(body.extensions?.code).toBe(code);
}

function makeUsersRepo(seed: UserRow[] = []): UsersRepository {
  const map = new Map<string, UserRow>();
  for (const r of seed) map.set(r.id, r);
  return {
    findById: jest.fn(async (id: string) => map.get(id) ?? null),
  } as unknown as UsersRepository;
}

function makePasswords(): PasswordService {
  return {
    hash: jest.fn(async (s: string) => `hashed:${s}`),
    compareConstantTime: jest.fn(async () => true),
  } as unknown as PasswordService;
}

describe('CarriersService', () => {
  it('admin must specify opiekunId — service rejects when omitted (422)', async () => {
    // Phase 2 migration made Carrier.opiekunId NOT NULL. The schema enforces
    // presence; this test exercises the service-side defense-in-depth path.
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo();
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(
      svc.create(makeAuth('admin', 'a-1'), {
        login: 'pwz-new',
        email: 'p@example.com',
        name: 'Pwz New',
        phone: '+48000000000',
        ...DOCS,
      } as never, FILES),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('opiekun caller auto-assigns opiekunId=self', async () => {
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo();
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    const out = await svc.create(makeAuth('opiekun', 'op-1'), {
      login: 'pwz1',
      email: 'p@example.com',
      name: 'Pwz One',
      phone: '+48000000000',
      ...DOCS,
    } as never, FILES);
    expect(out.opiekunId).toBe('op-1');
  });

  it('opiekun cannot create a carrier under a different opiekun', async () => {
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo();
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(
      svc.create(makeAuth('opiekun', 'op-1'), {
        login: 'pwz1',
        email: 'p@example.com',
        name: 'P',
        phone: '+48000000000',
        opiekunId: 'op-2',
        ...DOCS,
      } as never, FILES),
    ).rejects.toThrow(ForbiddenException);
  });

  // Phase 5.1 — policy choice: when an opiekun specifies a foreign
  // `opiekunId` on create, we reject 403 (the existing test above) instead
  // of silently overriding to `self`. Rationale documented in the change
  // notes: silent overrides hide intent and make the audit log lie — the
  // opiekun should learn that the field is theirs alone to fill (or omit).
  // The "no-opiekunId on create" branch defaults to self — verified next.
  it('opiekun creating with no opiekunId defaults to self', async () => {
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo();
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    const out = await svc.create(makeAuth('opiekun', 'op-1'), {
      login: 'pwz-no-op',
      email: 'p@example.com',
      name: 'P',
      phone: '+48000000000',
      ...DOCS,
    } as never, FILES);
    expect(out.opiekunId).toBe('op-1');
  });

  it('opiekun creating with opiekunId == self is accepted (idempotent)', async () => {
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo();
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    const out = await svc.create(makeAuth('opiekun', 'op-1'), {
      login: 'pwz-self',
      email: 'p@example.com',
      name: 'P',
      phone: '+48000000000',
      opiekunId: 'op-1',
      ...DOCS,
    } as never, FILES);
    expect(out.opiekunId).toBe('op-1');
  });

  // Phase 5.1 — opiekun update cannot reassign a carrier to a different
  // opiekun. Setting `opiekunId == self` is OK (no-op); any other value 403.
  it('opiekun update cannot reassign carrier to a different opiekun', async () => {
    const carrier = makeCarrier({
      id: 'c-mine',
      login: 'pwz-mine',
      opiekunId: 'op-1',
    });
    const carriers = makeCarriersRepo([carrier]);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(
      svc.update(makeAuth('opiekun', 'op-1'), 'c-mine', {
        opiekunId: 'op-2',
      } as never),
    ).rejects.toThrow(ForbiddenException);
  });

  it('opiekun update with opiekunId == self is accepted (no reassignment)', async () => {
    const opiekun = makeUser({ id: 'op-1', role: 'opiekun', active: true });
    const carrier = makeCarrier({
      id: 'c-mine',
      login: 'pwz-mine',
      opiekunId: 'op-1',
    });
    const carriers = makeCarriersRepo([carrier]);
    const svc = new CarriersService(
      carriers,
      makeUsersRepo([opiekun]),
      makePasswords(),
      makeCarrierFiles(),
      makeGpsLink(),
    );
    const out = await svc.update(makeAuth('opiekun', 'op-1'), 'c-mine', {
      opiekunId: 'op-1',
    } as never);
    expect(out.opiekunId).toBe('op-1');
  });

  it('admin update CAN reassign carrier to another opiekun', async () => {
    const op2 = makeUser({ id: 'op-2', role: 'opiekun', active: true });
    const carrier = makeCarrier({
      id: 'c-1',
      login: 'pwz-1',
      opiekunId: 'op-1',
    });
    const carriers = makeCarriersRepo([carrier]);
    const svc = new CarriersService(
      carriers,
      makeUsersRepo([op2]),
      makePasswords(),
      makeCarrierFiles(),
      makeGpsLink(),
    );
    const out = await svc.update(makeAuth('admin', 'a-1'), 'c-1', {
      opiekunId: 'op-2',
    } as never);
    expect(out.opiekunId).toBe('op-2');
  });

  it('admin assigning a non-opiekun user as opiekunId → 422', async () => {
    const wrongRole = makeUser({ id: 'u-x', role: 'planista' });
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo([wrongRole]);
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(
      svc.create(makeAuth('admin', 'a-1'), {
        login: 'pwz1',
        email: 'p@example.com',
        name: 'P',
        phone: '+48000000000',
        opiekunId: 'u-x',
        ...DOCS,
      } as never, FILES),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('admin assigning a missing user as opiekunId → 422', async () => {
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo();
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(
      svc.create(makeAuth('admin', 'a-1'), {
        login: 'pwz1',
        email: 'p@example.com',
        name: 'P',
        phone: '+48000000000',
        opiekunId: 'missing',
        ...DOCS,
      } as never, FILES),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('admin assigning an inactive opiekun → 422', async () => {
    const inactive = makeUser({ id: 'u-x', role: 'opiekun', active: false });
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo([inactive]);
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(
      svc.create(makeAuth('admin', 'a-1'), {
        login: 'pwz1',
        email: 'p@example.com',
        name: 'P',
        phone: '+48000000000',
        opiekunId: 'u-x',
        ...DOCS,
      } as never, FILES),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('admin assigning a valid active opiekun succeeds', async () => {
    const opiekun = makeUser({ id: 'op-1', role: 'opiekun', active: true });
    const carriers = makeCarriersRepo();
    const users = makeUsersRepo([opiekun]);
    const svc = new CarriersService(carriers, users, makePasswords(), makeCarrierFiles(), makeGpsLink());
    const out = await svc.create(makeAuth('admin', 'a-1'), {
      login: 'pwz1',
      email: 'p@example.com',
      name: 'P',
      phone: '+48000000000',
      opiekunId: 'op-1',
      ...DOCS,
    } as never, FILES);
    expect(out.opiekunId).toBe('op-1');
  });

  it('list scopes opiekun caller to their own carriers', async () => {
    const c1 = makeCarrier({ id: 'c-mine', login: 'a', opiekunId: 'op-1' });
    const c2 = makeCarrier({ id: 'c-other', login: 'b', opiekunId: 'op-2' });
    const carriers = makeCarriersRepo([c1, c2]);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    const out = await svc.list(makeAuth('opiekun', 'op-1'), { limit: 50 });
    expect(out.items).toHaveLength(1);
    expect(out.items[0]?.id).toBe('c-mine');
  });

  it('list rejects roles outside admin/opiekun', async () => {
    const carriers = makeCarriersRepo();
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(
      svc.list(makeAuth('przewoznik', 'p-1'), { limit: 50 }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('list rejects pracownik (narrow claims-only role)', async () => {
    // Per docs/03-roles.md#pracownik the pracownik role has no carrier
    // visibility — only claims verification + dashboard.
    const carriers = makeCarriersRepo();
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(
      svc.list(makeAuth('pracownik', 'pr-1'), { limit: 50 }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('duplicate login on create → ConflictException', async () => {
    const dup = makeCarrier({ login: 'taken' });
    const opiekun = makeUser({ id: 'op-1', role: 'opiekun', active: true });
    const carriers = makeCarriersRepo([dup]);
    const svc = new CarriersService(
      carriers,
      makeUsersRepo([opiekun]),
      makePasswords(),
      makeCarrierFiles(),
      makeGpsLink(),
    );
    await expect(
      svc.create(makeAuth('admin', 'a-1'), {
        login: 'taken',
        email: 'b@example.com',
        name: 'B',
        phone: '+48000000000',
        opiekunId: 'op-1',
        ...DOCS,
      } as never, FILES),
    ).rejects.toThrow(ConflictException);
  });

  it('getById on missing carrier → 404', async () => {
    const svc = new CarriersService(
      makeCarriersRepo(),
      makeUsersRepo(),
      makePasswords(),
      makeCarrierFiles(),
      makeGpsLink(),
    );
    await expect(svc.getById('missing')).rejects.toThrow(NotFoundException);
  });

  // ── Derived onboarding block ─────────────────────────────
  // After dropping the `Carrier.onboardingStatus` enum column, onboarding
  // state is derived on every read from the live `_count` of active children.
  // `toDto` is responsible for computing both the booleans and the composite
  // `isComplete` flag from the row's `counts` (populated by the repo's
  // `_count.select`). These tests pin the mapping in both shapes.

  it('toDto carries the onboarding block — all counts > 0 → isComplete true', async () => {
    const carrier = makeCarrier({
      id: 'c-full',
      login: 'pwz-full',
      counts: { vehicles: 2, trailers: 1, drivers: 3 },
    });
    const carriers = makeCarriersRepo([carrier]);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    const out = await svc.getById('c-full');
    expect(out.onboarding).toEqual({
      hasVehicle: true,
      hasTrailer: true,
      hasDriver: true,
      isComplete: true,
    });
  });

  it('toDto carries the onboarding block — vehicle count = 0 → hasVehicle/isComplete false', async () => {
    const carrier = makeCarrier({
      id: 'c-novehicle',
      login: 'pwz-novehicle',
      counts: { vehicles: 0, trailers: 1, drivers: 1 },
    });
    const carriers = makeCarriersRepo([carrier]);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    const out = await svc.getById('c-novehicle');
    expect(out.onboarding).toEqual({
      hasVehicle: false,
      hasTrailer: true,
      hasDriver: true,
      isComplete: false,
    });
  });

  it('list forwards onboardingComplete filter to the repo', async () => {
    const carriers = makeCarriersRepo();
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    await svc.list(makeAuth('admin', 'a-1'), {
      limit: 50,
      onboardingComplete: true,
    });
    expect(carriers.list).toHaveBeenCalledWith(
      expect.objectContaining({ onboardingComplete: true }),
    );
  });

  it('isCarrierOnboardingComplete is the seam for future @RequiresCompleteOnboarding guard', async () => {
    // Three-line helper exposed so a future guard can ask the service "is
    // this carrier fully onboarded?" without re-implementing the rule.
    const complete = makeCarrier({
      id: 'c-complete',
      login: 'a',
      counts: { vehicles: 1, trailers: 1, drivers: 1 },
    });
    const partial = makeCarrier({
      id: 'c-partial',
      login: 'b',
      counts: { vehicles: 1, trailers: 0, drivers: 1 },
    });
    const carriers = makeCarriersRepo([complete, partial]);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    await expect(svc.isCarrierOnboardingComplete('c-complete')).resolves.toBe(
      true,
    );
    await expect(svc.isCarrierOnboardingComplete('c-partial')).resolves.toBe(
      false,
    );
    // Missing carrier → false (defensive — guard must not grant access).
    await expect(svc.isCarrierOnboardingComplete('c-missing')).resolves.toBe(
      false,
    );
  });

});

// ── docs/30 §3 rows 5–7 — mandatory company documents of the carrier form ──
describe('CarriersService — carrier documents (multipart create / update)', () => {
  const opiekun = makeUser({ id: 'op-1', role: 'opiekun', active: true });
  const CREATE = {
    login: 'pwz-docs',
    email: 'docs@example.com',
    name: 'Docs',
    phone: '+48000000000',
    opiekunId: 'op-1',
    ...DOCS,
  };

  function build(seed: CarrierRow[] = []) {
    const carriers = makeCarriersRepo(seed);
    const files = makeCarrierFiles();
    const svc = new CarriersService(
      carriers,
      makeUsersRepo([opiekun]),
      makePasswords(),
      files,
      makeGpsLink(),
    );
    return { svc, carriers, files };
  }

  function categoriesOf(err: unknown): unknown {
    const body = (err as UnprocessableEntityException).getResponse() as {
      extensions?: { code?: string; categories?: unknown };
    };
    return body.extensions;
  }

  it('create without the files → 422 CARRIER_DOCUMENT_REQUIRED listing every missing category, no write', async () => {
    const { svc, carriers, files } = build();
    const err = await svc
      .create(makeAuth('admin', 'a-1'), { ...CREATE, cabotageDe: true, cabotageDeExpiresAt: '2027-01-01' } as never, {})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(categoriesOf(err)).toEqual({
      code: 'CARRIER_DOCUMENT_REQUIRED',
      categories: ['insurance', 'ceidg', 'cabotage_de_insurance'],
    });
    expect(carriers.create).not.toHaveBeenCalled();
    expect(files.stageFiles).not.toHaveBeenCalled();
  });

  it('create stages OCP (with its date) + the registry file, then writes carrier + rows in one transaction', async () => {
    const { svc, carriers, files } = build();
    const out = await svc.create(makeAuth('admin', 'a-1'), CREATE as never, FILES);

    expect(carriers.create).toHaveBeenCalledWith(
      expect.objectContaining({ registryKind: 'ceidg', cabotageDe: false, id: expect.any(String) }),
    );
    const [stagedFor, planned] = files.stageFiles.mock.calls[0]!;
    expect(stagedFor).toBe((carriers.create as jest.Mock).mock.calls[0][0].id);
    expect(planned.map((p) => [p.category, p.expiresAt])).toEqual([
      ['insurance', new Date('2027-03-31T00:00:00.000Z')],
      ['ceidg', null],
    ]);
    expect(carriers.transaction).toHaveBeenCalledTimes(1);
    expect(files.insertStaged).toHaveBeenCalledWith(stagedFor, expect.any(Array), {
      status: 'approved',
      uploadedById: 'a-1',
    });
    expect(out).toMatchObject({ registryKind: 'ceidg', cabotageDe: false });
  });

  it('create with kabotaż DE requires the insurance file + its date', async () => {
    const { svc } = build();
    const noDate = await svc
      .create(
        makeAuth('admin', 'a-1'),
        { ...CREATE, cabotageDe: true } as never,
        { ...FILES, cabotageDeInsurance: pdfFile('kab.pdf') },
      )
      .catch((e: unknown) => e);
    expect(categoriesOf(noDate)).toMatchObject({
      code: 'DOCUMENT_EXPIRY_REQUIRED',
      field: 'cabotageDeExpiresAt',
    });
  });

  it('create: a date without its file → 422 DOCUMENT_EXPIRY_NOT_ALLOWED', async () => {
    const { svc } = build();
    const err = await svc
      .create(
        makeAuth('admin', 'a-1'),
        { ...CREATE, cabotageDeExpiresAt: '2027-01-01' } as never,
        FILES,
      )
      .catch((e: unknown) => e);
    expect(categoriesOf(err)).toMatchObject({
      code: 'DOCUMENT_EXPIRY_NOT_ALLOWED',
      field: 'cabotageDeExpiresAt',
    });
  });

  it('create: a failed DB write removes the staged objects (compensation)', async () => {
    const { svc, carriers, files } = build();
    (carriers.transaction as jest.Mock).mockRejectedValueOnce(new Error('db down'));
    await expect(
      svc.create(makeAuth('admin', 'a-1'), CREATE as never, FILES),
    ).rejects.toThrow('db down');
    expect(files.discardStaged).toHaveBeenCalledTimes(1);
  });

  it('create: a non-unique failure keeps its own error (no silent 409 remap)', async () => {
    const { svc, files } = build();
    files.stageFiles.mockRejectedValueOnce(new Error('minio down'));
    await expect(
      svc.create(makeAuth('admin', 'a-1'), CREATE as never, FILES),
    ).rejects.toThrow('minio down');
  });

  it('update of an old carrier without files is never blocked when no document field changes', async () => {
    const legacy = makeCarrier({ id: 'c-old', registryKind: null, approvedDocuments: [] });
    const { svc, files } = build([legacy]);
    await expect(
      svc.update(makeAuth('admin', 'a-1'), 'c-old', { phone: '+48111111111' } as never),
    ).resolves.toMatchObject({
      phone: '+48111111111',
      missingDocuments: ['insurance', 'registry_unset'],
    });
    expect(files.stageFiles).toHaveBeenCalledWith('c-old', []);
  });

  it('update switching CEIDG → KRS requires a KRS file', async () => {
    const { svc } = build([makeCarrier({ id: 'c-1', registryKind: 'ceidg' })]);
    const err = await svc
      .update(makeAuth('admin', 'a-1'), 'c-1', { registryKind: 'krs' } as never)
      .catch((e: unknown) => e);
    expect(categoriesOf(err)).toEqual({ code: 'CARRIER_DOCUMENT_REQUIRED', categories: ['krs'] });
  });

  it('update switching CEIDG → KRS with the file soft-deletes the CEIDG files in the same transaction', async () => {
    const { svc, carriers, files } = build([makeCarrier({ id: 'c-1', registryKind: 'ceidg' })]);
    const out = await svc.update(
      makeAuth('admin', 'a-1'),
      'c-1',
      { registryKind: 'krs' } as never,
      { registry: pdfFile('krs.pdf') },
    );
    expect(files.softDeleteCategories).toHaveBeenCalledWith('c-1', ['ceidg', 'foreign']);
    const [, planned] = files.stageFiles.mock.calls[0]!;
    expect(planned.map((p) => p.category)).toEqual(['krs']);
    expect(carriers.transaction).toHaveBeenCalledTimes(1);
    expect(out.registryKind).toBe('krs');
  });

  it('update: a registry file on a carrier without any kind → 422 CARRIER_REGISTRY_KIND_MISMATCH', async () => {
    const { svc } = build([makeCarrier({ id: 'c-1', registryKind: null })]);
    const err = await svc
      .update(makeAuth('admin', 'a-1'), 'c-1', {} as never, { registry: pdfFile('x.pdf') })
      .catch((e: unknown) => e);
    expect(categoriesOf(err)).toMatchObject({ code: 'CARRIER_REGISTRY_KIND_MISMATCH' });
  });

  it('update: choosing a kind for an old carrier (null → ceidg) needs its file', async () => {
    const { svc, files } = build([makeCarrier({ id: 'c-1', registryKind: null })]);
    const err = await svc
      .update(makeAuth('admin', 'a-1'), 'c-1', { registryKind: 'ceidg' } as never)
      .catch((e: unknown) => e);
    expect(categoriesOf(err)).toEqual({ code: 'CARRIER_DOCUMENT_REQUIRED', categories: ['ceidg'] });
    await svc.update(makeAuth('admin', 'a-1'), 'c-1', { registryKind: 'ceidg' } as never, {
      registry: pdfFile('ceidg.pdf'),
    });
    expect(files.softDeleteCategories).toHaveBeenCalledWith('c-1', ['krs', 'foreign']);
  });

  it('update switching kabotaż DE on needs a file unless an approved one exists', async () => {
    const without = build([makeCarrier({ id: 'c-1', cabotageDe: false })]);
    const err = await without.svc
      .update(makeAuth('admin', 'a-1'), 'c-1', { cabotageDe: true } as never)
      .catch((e: unknown) => e);
    expect(categoriesOf(err)).toEqual({
      code: 'CARRIER_DOCUMENT_REQUIRED',
      categories: ['cabotage_de_insurance'],
    });

    const withApproved = build([
      makeCarrier({
        id: 'c-1',
        cabotageDe: false,
        approvedDocuments: [
          { category: 'cabotage_de_insurance', status: 'approved', expiresAt: null, createdAt: NOW },
        ],
      }),
    ]);
    await expect(
      withApproved.svc.update(makeAuth('admin', 'a-1'), 'c-1', { cabotageDe: true } as never),
    ).resolves.toMatchObject({ cabotageDe: true });
  });

  it('update switching kabotaż DE off keeps the files and drops the requirement', async () => {
    const { svc, files } = build([makeCarrier({ id: 'c-1', cabotageDe: true })]);
    const out = await svc.update(makeAuth('admin', 'a-1'), 'c-1', { cabotageDe: false } as never);
    expect(out.cabotageDe).toBe(false);
    expect(out.missingDocuments).not.toContain('cabotage_de_insurance');
    expect(files.softDeleteCategories).not.toHaveBeenCalled();
  });

  // ── docs/40 — the foreign register (third kind) ──

  const HRB = 'HRB 19445, Amtsgericht Frankfurt (Oder)';
  const foreignCarrier = (over: Partial<CarrierRow> = {}) =>
    makeCarrier({
      id: 'c-1',
      registryKind: 'foreign',
      registryCountry: 'DE',
      registryDetails: HRB,
      ...over,
    });

  it('create with a foreign register writes kind + country + details and stages the `foreign` file', async () => {
    const { svc, carriers, files } = build();
    const out = await svc.create(
      makeAuth('admin', 'a-1'),
      { ...CREATE, registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB } as never,
      { ...FILES, registry: pdfFile('gewerbe.pdf', 'registry') },
    );
    expect(carriers.create).toHaveBeenCalledWith(
      expect.objectContaining({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB }),
    );
    const [, planned] = files.stageFiles.mock.calls[0]!;
    expect(planned.map((p) => [p.category, p.expiresAt])).toEqual([
      ['insurance', new Date('2027-03-31T00:00:00.000Z')],
      ['foreign', null],
    ]);
    expect(out).toMatchObject({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB });
  });

  it('create with CEIDG writes both detail columns as NULL', async () => {
    const { svc, carriers } = build();
    const out = await svc.create(makeAuth('admin', 'a-1'), CREATE as never, FILES);
    expect(carriers.create).toHaveBeenCalledWith(
      expect.objectContaining({ registryCountry: null, registryDetails: null }),
    );
    expect(out).toMatchObject({ registryCountry: null, registryDetails: null });
  });

  it('update CEIDG → foreign with details + file soft-deletes the CEIDG AND KRS files, writes the details', async () => {
    const { svc, carriers, files } = build([makeCarrier({ id: 'c-1', registryKind: 'ceidg' })]);
    const out = await svc.update(
      makeAuth('admin', 'a-1'),
      'c-1',
      { registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB } as never,
      { registry: pdfFile('gewerbe.pdf') },
    );
    expect(files.softDeleteCategories).toHaveBeenCalledWith('c-1', ['ceidg', 'krs']);
    expect(carriers.update).toHaveBeenCalledWith(
      'c-1',
      expect.objectContaining({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB }),
    );
    expect(out).toMatchObject({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB });
  });

  it('update CEIDG → foreign without the details → 422 CARRIER_REGISTRY_DETAILS_REQUIRED, nothing staged', async () => {
    const { svc, carriers, files } = build([makeCarrier({ id: 'c-1', registryKind: 'ceidg' })]);
    const err = await svc
      .update(makeAuth('admin', 'a-1'), 'c-1', { registryKind: 'foreign', registryCountry: 'DE' } as never, {
        registry: pdfFile('gewerbe.pdf'),
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(categoriesOf(err)).toEqual({
      code: 'CARRIER_REGISTRY_DETAILS_REQUIRED',
      fields: ['registryDetails'],
    });
    expect(files.stageFiles).not.toHaveBeenCalled();
    expect(carriers.update).not.toHaveBeenCalled();
  });

  it('update foreign → KRS with the file nulls both columns and soft-deletes CEIDG + foreign files', async () => {
    const { svc, carriers, files } = build([foreignCarrier()]);
    const out = await svc.update(
      makeAuth('admin', 'a-1'),
      'c-1',
      { registryKind: 'krs' } as never,
      { registry: pdfFile('krs.pdf') },
    );
    expect(carriers.update).toHaveBeenCalledWith(
      'c-1',
      expect.objectContaining({ registryKind: 'krs', registryCountry: null, registryDetails: null }),
    );
    expect(files.softDeleteCategories).toHaveBeenCalledWith('c-1', ['ceidg', 'foreign']);
    expect(carriers.transaction).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ registryKind: 'krs', registryCountry: null, registryDetails: null });
  });

  it('update staying foreign: new details alone need no file and remove nothing', async () => {
    const { svc, carriers, files } = build([foreignCarrier()]);
    const out = await svc.update(makeAuth('opiekun', 'op-1'), 'c-1', {
      registryDetails: 'HRB 19445 B, Amtsgericht Frankfurt (Oder)',
    } as never);
    expect(files.stageFiles).toHaveBeenCalledWith('c-1', []);
    expect(files.softDeleteCategories).not.toHaveBeenCalled();
    const patch = (carriers.update as jest.Mock).mock.calls[0][1] as Record<string, unknown>;
    expect(patch).toMatchObject({ registryDetails: 'HRB 19445 B, Amtsgericht Frankfurt (Oder)' });
    expect(patch).not.toHaveProperty('registryCountry');
    expect(out).toMatchObject({ registryCountry: 'DE', registryDetails: 'HRB 19445 B, Amtsgericht Frankfurt (Oder)' });
  });

  it('update of a CEIDG carrier sending a country → 422 CARRIER_REGISTRY_DETAILS_NOT_ALLOWED, nothing written', async () => {
    const { svc, carriers, files } = build([makeCarrier({ id: 'c-1', registryKind: 'ceidg' })]);
    const err = await svc
      .update(makeAuth('admin', 'a-1'), 'c-1', { registryCountry: 'DE' } as never)
      .catch((e: unknown) => e);
    expect(categoriesOf(err)).toEqual({
      code: 'CARRIER_REGISTRY_DETAILS_NOT_ALLOWED',
      fields: ['registryCountry'],
    });
    expect(files.stageFiles).not.toHaveBeenCalled();
    expect(carriers.update).not.toHaveBeenCalled();
  });

  it('a plain PATCH of a foreign carrier keeps its details untouched', async () => {
    const { svc, carriers } = build([foreignCarrier()]);
    const out = await svc.update(makeAuth('admin', 'a-1'), 'c-1', { phone: '+49 30 1234567' } as never);
    const patch = (carriers.update as jest.Mock).mock.calls[0][1] as Record<string, unknown>;
    expect(patch).not.toHaveProperty('registryCountry');
    expect(patch).not.toHaveProperty('registryDetails');
    expect(out).toMatchObject({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB });
  });

  it('update: a new OCP file needs its date; with it the file is staged and inserted', async () => {
    const { svc, files } = build([makeCarrier({ id: 'c-1' })]);
    const noDate = await svc
      .update(makeAuth('opiekun', 'op-1'), 'c-1', {} as never, { insurance: pdfFile('ocp2.pdf') })
      .catch((e: unknown) => e);
    expect(categoriesOf(noDate)).toMatchObject({ code: 'DOCUMENT_EXPIRY_REQUIRED' });

    await svc.update(
      makeAuth('opiekun', 'op-1'),
      'c-1',
      { insuranceExpiresAt: '2028-01-01' } as never,
      { insurance: pdfFile('ocp2.pdf') },
    );
    expect(files.insertStaged).toHaveBeenCalledWith('c-1', expect.any(Array), {
      status: 'approved',
      uploadedById: 'op-1',
    });
  });
});

describe('CarriersService.toDto — missingDocuments (docs/14 §19.3)', () => {
  const svc = new CarriersService(
    makeCarriersRepo(),
    makeUsersRepo(),
    makePasswords(),
    makeCarrierFiles(),
    makeGpsLink(),
  );
  const approved = (category: 'insurance' | 'ceidg' | 'krs' | 'cabotage_de_insurance') => ({
    category,
    status: 'approved' as const,
    expiresAt: null,
    createdAt: NOW,
  });

  it('nothing missing for a complete carrier; the old expiry columns are gone', () => {
    const dto = svc.toDto(
      makeCarrier({ registryKind: 'ceidg', approvedDocuments: [approved('insurance'), approved('ceidg')] }),
    );
    expect(dto.missingDocuments).toEqual([]);
    expect(dto).not.toHaveProperty('insuranceExpiry');
    expect(dto).not.toHaveProperty('licenseExpiry');
  });

  it('flags the chosen registry kind and kabotaż DE only while the flag is on', () => {
    expect(
      svc.toDto(makeCarrier({ registryKind: 'krs', cabotageDe: true, approvedDocuments: [approved('insurance')] }))
        .missingDocuments,
    ).toEqual(['registry_krs', 'cabotage_de_insurance']);
    expect(
      svc.toDto(makeCarrier({ registryKind: 'krs', cabotageDe: false, approvedDocuments: [approved('insurance')] }))
        .missingDocuments,
    ).toEqual(['registry_krs']);
  });
});

// ── docs/39 §4.1 — «Usuń trwale» at the repository level ──
describe('CarriersRepository — «Usuń trwale» (docs/39 §4.1)', () => {
  // History: a soft-deleted wyjazd / wniosek is hidden from the extension's
  // read filter but is history AND still blocks the RESTRICT FK, so every
  // count opts in via `[INCLUDE_SOFT_DELETED]` (harmless on the non-soft
  // `guaranteeIdleEpisode`). The fleet is NOT counted — it goes with the carrier.
  it('countHistory: wyjazdy, wnioski and episodes of the carrier, each with INCLUDE_SOFT_DELETED; no fleet count', async () => {
    const counts = {
      delegation: jest.fn(async (_args: unknown) => 2),
      claim: jest.fn(async (_args: unknown) => 1),
      guaranteeIdleEpisode: jest.fn(async (_args: unknown) => 4),
    };
    const fleetCount = jest.fn(async (_args: unknown) => 9);
    const prisma = {
      tx: {
        delegation: { count: counts.delegation },
        claim: { count: counts.claim },
        guaranteeIdleEpisode: { count: counts.guaranteeIdleEpisode },
        vehicle: { count: fleetCount },
        driver: { count: fleetCount },
        trailer: { count: fleetCount },
      },
    } as unknown as PrismaService;

    await expect(new CarriersRepository(prisma).countHistory('c-1')).resolves.toEqual({
      delegations: 2,
      claims: 1,
      episodes: 4,
    });
    for (const fn of Object.values(counts)) {
      const arg = fn.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(arg.where).toEqual({ carrierId: 'c-1' });
      expect(arg[INCLUDE_SOFT_DELETED]).toBe(true);
    }
    expect(fleetCount).not.toHaveBeenCalled();
  });

  it('listStorageKeys: the files of the carrier and of its vehicles / drivers / trailers, soft-deleted rows included; distinct, sorted', async () => {
    const files = (keys: string[]) => jest.fn(async (_args: unknown) => keys.map((storageKey) => ({ storageKey })));
    const tx = {
      // The kabotaż file moved from a vehicle keeps its `vehicles/…` key.
      carrierAttachment: { findMany: files(['carriers/c-1/insurance/a.pdf', 'vehicles/v-1/cabotage_de_insurance/k.pdf']) },
      vehicleAttachment: { findMany: files(['vehicles/v-1/oc/b.pdf', 'vehicles/v-2/oc/c.pdf']) },
      driverAttachment: { findMany: files(['drivers/d-1/license/d.pdf']) },
      trailerAttachment: { findMany: files(['trailers/t-1/oc/e.pdf', 'carriers/c-1/insurance/a.pdf']) },
    };

    const keys = await new CarriersRepository({ tx } as unknown as PrismaService).listStorageKeys('c-1');

    expect(keys).toEqual([
      'carriers/c-1/insurance/a.pdf',
      'drivers/d-1/license/d.pdf',
      'trailers/t-1/oc/e.pdf',
      'vehicles/v-1/cabotage_de_insurance/k.pdf',
      'vehicles/v-1/oc/b.pdf',
      'vehicles/v-2/oc/c.pdf',
    ]);
    const where = (m: { findMany: jest.Mock }) => (m.findMany.mock.calls[0]?.[0] as Record<string, unknown>);
    expect(where(tx.carrierAttachment)).toMatchObject({ where: { carrierId: 'c-1' }, [INCLUDE_SOFT_DELETED]: true });
    expect(where(tx.vehicleAttachment)).toMatchObject({
      where: { vehicle: { carrierId: 'c-1' } },
      [INCLUDE_SOFT_DELETED]: true,
    });
    expect(where(tx.driverAttachment)).toMatchObject({ where: { driver: { carrierId: 'c-1' } }, [INCLUDE_SOFT_DELETED]: true });
    expect(where(tx.trailerAttachment)).toMatchObject({
      where: { trailer: { carrierId: 'c-1' } },
      [INCLUDE_SOFT_DELETED]: true,
    });
  });

  function purgeClient(carrier: { userId: string } | null = { userId: 'u-c-1' }) {
    const calls: string[] = [];
    const rec = <T>(op: string, result: T) =>
      jest.fn(async (_args: unknown) => {
        calls.push(op);
        return result;
      });
    const tx = {
      carrier: { findFirst: rec('carrier.findFirst', carrier), deleteMany: rec('carrier.deleteMany', { count: 1 }) },
      vehiclePlannerAssignment: { deleteMany: rec('vehiclePlannerAssignment.deleteMany', { count: 4 }) },
      vehiclePlannerTransfer: { deleteMany: rec('vehiclePlannerTransfer.deleteMany', { count: 2 }) },
      vehicle: { deleteMany: rec('vehicle.deleteMany', { count: 3 }) },
      driver: { deleteMany: rec('driver.deleteMany', { count: 2 }) },
      trailer: { deleteMany: rec('trailer.deleteMany', { count: 1 }) },
      user: { deleteMany: rec('user.deleteMany', { count: 1 }) },
    };
    return { tx, calls, repo: new CarriersRepository({ tx } as unknown as PrismaService) };
  }

  it('purge: an FK-safe order — assignments, transfers (every status), fleet, carrier, User — answering the fleet counts', async () => {
    const { tx, calls, repo } = purgeClient();

    await expect(repo.purge('c-1')).resolves.toEqual({ vehicles: 3, drivers: 2, trailers: 1 });

    expect(calls).toEqual([
      'carrier.findFirst',
      // `vehicle_planner_assignments.transferId` RESTRICTs the transfers…
      'vehiclePlannerAssignment.deleteMany',
      // …and `vehicle_planner_transfers.vehicleId` RESTRICTs the vehicles.
      'vehiclePlannerTransfer.deleteMany',
      'vehicle.deleteMany',
      'driver.deleteMany',
      'trailer.deleteMany',
      'carrier.deleteMany',
      'user.deleteMany',
    ]);
    const arg = (m: { mock: { calls: unknown[][] } }) => m.mock.calls[0]?.[0] as Record<string, unknown>;
    // An archived carrier is found too.
    expect(arg(tx.carrier.findFirst)).toMatchObject({ where: { id: 'c-1' }, [INCLUDE_SOFT_DELETED]: true });
    // Every status of the transfers — no `status` filter.
    expect(arg(tx.vehiclePlannerTransfer.deleteMany)).toEqual({ where: { vehicle: { carrierId: 'c-1' } } });
    expect(arg(tx.vehiclePlannerAssignment.deleteMany)).toEqual({ where: { vehicle: { carrierId: 'c-1' } } });
    // The soft models delete physically only through the escape hatch.
    for (const m of [tx.vehicle, tx.driver, tx.trailer]) {
      expect(arg(m.deleteMany)).toEqual({ where: { carrierId: 'c-1' }, [INCLUDE_SOFT_DELETED]: true });
    }
    expect(arg(tx.carrier.deleteMany)).toEqual({ where: { id: 'c-1' }, [INCLUDE_SOFT_DELETED]: true });
    expect(arg(tx.user.deleteMany)).toEqual({ where: { id: 'u-c-1' }, [INCLUDE_SOFT_DELETED]: true });
  });

  it('purge of a missing carrier → null, nothing deleted', async () => {
    const { calls, repo } = purgeClient(null);

    await expect(repo.purge('c-x')).resolves.toBeNull();
    expect(calls).toEqual(['carrier.findFirst']);
  });

  it('lockForHardDelete: the vehicles (soft-deleted too), then the carrier, FOR UPDATE; false without a carrier row', async () => {
    const sql: string[] = [];
    const queryRaw = jest.fn(async (strings: TemplateStringsArray, ..._values: unknown[]) => {
      const text = strings.join('?').replace(/\s+/g, ' ').trim();
      sql.push(text);
      return text.includes('"carriers"') ? [] : [{ id: 'v-1' }];
    });
    const repo = new CarriersRepository({ tx: { $queryRaw: queryRaw } } as unknown as PrismaService);

    await expect(repo.lockForHardDelete('c-x')).resolves.toBe(false);

    expect(sql).toEqual([
      'SELECT "id" FROM "vehicles" WHERE "carrierId" = ?::uuid ORDER BY "id" FOR UPDATE',
      'SELECT "id" FROM "carriers" WHERE "id" = ?::uuid FOR UPDATE',
    ]);
    expect(queryRaw.mock.calls.map((c) => c[1])).toEqual(['c-x', 'c-x']);
  });
});

// ── docs/39 §4.5 — the archive cascade (one timestamp; the fleet keeps its
// `active`) + docs/29 U6: the fleet's pending planista-transfer requests are
// cancelled in the same transaction, closed by the archiving user.
describe('CarriersRepository.archive — the cascade', () => {
  const AT = new Date('2026-11-24T10:00:00.000Z');

  function cascadeClient() {
    const fleetMany = (count: number) => jest.fn(async (_args: unknown) => ({ count }));
    const tx = {
      carrier: {
        findFirst: jest.fn(async (_args: unknown) => ({ id: 'c-1', userId: 'u-c-1' })),
        update: jest.fn(async (_args: unknown) => ({})),
      },
      vehicle: { updateMany: fleetMany(3) },
      driver: { updateMany: fleetMany(2) },
      trailer: { updateMany: fleetMany(1) },
      user: { update: jest.fn(async (_args: unknown) => ({})) },
      vehiclePlannerTransfer: { updateMany: fleetMany(2) },
    };
    return { tx, prisma: { tx } as unknown as PrismaService };
  }

  it('closes every pending request of the carrier’s vehicles with decidedById = the actor', async () => {
    const { tx, prisma } = cascadeClient();

    await new CarriersRepository(prisma).archive('c-1', 'u-admin', AT);

    const arg = tx.vehiclePlannerTransfer.updateMany.mock.calls[0]?.[0] as {
      where: unknown;
      data: { status: string; decidedById: string; decidedAt: Date };
    };
    expect(arg.where).toEqual({ status: 'pending', vehicle: { carrierId: 'c-1' } });
    expect(arg.data).toEqual({ status: 'cancelled', decidedById: 'u-admin', decidedAt: AT });
  });

  it('the live fleet gets ONLY `deletedAt` — `active` is not touched any more', async () => {
    const { tx, prisma } = cascadeClient();

    await new CarriersRepository(prisma).archive('c-1', 'u-admin', AT);

    for (const many of [tx.vehicle.updateMany, tx.driver.updateMany, tx.trailer.updateMany]) {
      expect(many).toHaveBeenCalledTimes(1);
      expect(many.mock.calls[0]?.[0]).toEqual({
        where: { carrierId: 'c-1', deletedAt: null },
        data: { deletedAt: AT },
      });
    }
  });

  it('ONE timestamp on every row; the carrier and its User closed, the User inactive', async () => {
    const { tx, prisma } = cascadeClient();

    const counts = await new CarriersRepository(prisma).archive('c-1', 'u-admin', AT);

    expect(counts).toEqual({ vehicles: 3, drivers: 2, trailers: 1 });
    expect(tx.carrier.update.mock.calls[0]?.[0]).toEqual({ where: { id: 'c-1' }, data: { deletedAt: AT } });
    expect(tx.user.update.mock.calls[0]?.[0]).toEqual({
      where: { id: 'u-c-1' },
      data: { deletedAt: AT, active: false },
    });
    const stamps = [
      ...[tx.vehicle, tx.driver, tx.trailer].map(
        (m) => (m.updateMany.mock.calls[0]?.[0] as { data: { deletedAt: Date } }).data.deletedAt,
      ),
      (tx.vehiclePlannerTransfer.updateMany.mock.calls[0]?.[0] as { data: { decidedAt: Date } }).data.decidedAt,
      (tx.carrier.update.mock.calls[0]?.[0] as { data: { deletedAt: Date } }).data.deletedAt,
      (tx.user.update.mock.calls[0]?.[0] as { data: { deletedAt: Date } }).data.deletedAt,
    ];
    expect(new Set(stamps)).toEqual(new Set([AT]));
  });

  it('a carrier that is not live → null, nothing written', async () => {
    const { tx, prisma } = cascadeClient();
    tx.carrier.findFirst.mockResolvedValueOnce(null as never);

    await expect(new CarriersRepository(prisma).archive('c-x', 'u-admin', AT)).resolves.toBeNull();

    expect(tx.vehicle.updateMany).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});

// ── docs/39 §4.6 — the restore brings back exactly the fleet archived WITH
// the carrier (equal `deletedAt`); rows deleted one by one earlier stay.
describe('CarriersRepository.restore — exact-timestamp fleet', () => {
  const AT = new Date('2026-11-24T10:00:00.000Z');

  function restoreClient(carrier: { id: string; userId: string; deletedAt: Date | null } | null) {
    const many = (count: number) => jest.fn(async (_args: unknown) => ({ count }));
    const tx = {
      carrier: {
        findFirst: jest.fn(async (_args: unknown) => carrier),
        update: jest.fn(async (_args: unknown) => ({})),
      },
      vehicle: { updateMany: many(2) },
      driver: { updateMany: many(1) },
      trailer: { updateMany: many(0) },
      user: { update: jest.fn(async (_args: unknown) => ({})) },
    };
    return { tx, prisma: { tx } as unknown as PrismaService };
  }

  it('clears `deletedAt` only where it EQUALS the carrier’s — the explicit filter keeps the extension out', async () => {
    const { tx, prisma } = restoreClient({ id: 'c-1', userId: 'u-c-1', deletedAt: AT });

    const counts = await new CarriersRepository(prisma).restore('c-1');

    expect(counts).toEqual({ vehicles: 2, drivers: 1, trailers: 0 });
    expect(tx.carrier.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { id: 'c-1', deletedAt: { not: null } },
    });
    for (const m of [tx.vehicle.updateMany, tx.driver.updateMany, tx.trailer.updateMany]) {
      // Only `deletedAt` — `active` of the fleet is left as it is.
      expect(m.mock.calls[0]?.[0]).toEqual({
        where: { carrierId: 'c-1', deletedAt: AT },
        data: { deletedAt: null },
      });
    }
  });

  it('re-opens the carrier and its User (`deletedAt = null`, `active = true`)', async () => {
    const { tx, prisma } = restoreClient({ id: 'c-1', userId: 'u-c-1', deletedAt: AT });

    await new CarriersRepository(prisma).restore('c-1');

    expect(tx.carrier.update.mock.calls[0]?.[0]).toEqual({ where: { id: 'c-1' }, data: { deletedAt: null } });
    expect(tx.user.update.mock.calls[0]?.[0]).toEqual({
      where: { id: 'u-c-1' },
      data: { deletedAt: null, active: true },
    });
  });

  it('a carrier that is not archived → null, nothing written', async () => {
    const { tx, prisma } = restoreClient(null);

    await expect(new CarriersRepository(prisma).restore('c-1')).resolves.toBeNull();

    expect(tx.vehicle.updateMany).not.toHaveBeenCalled();
    expect(tx.carrier.update).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});

// ── docs/31 §3 п. 28 — deleting a carrier releases the GPS devices mounted in
// its fleet exactly like the vehicle soft-delete does: `wolny`, unlinked,
// stamped by the deleting user, the audit row lists them
// (`releasedGpsDevices`). Deactivation keeps them. Since docs/31 stage 12 the
// release writes nothing to `vehicles` (the old number column is gone).
describe('CarriersService.archive — releases the fleet’s GPS devices (docs/31 §3 п. 28)', () => {
  const ADMIN = 'u-admin';
  const EARLIER = new Date('2026-10-28T09:00:00.000Z');
  const C1 = { id: 'c-1', name: 'Pwz One', enabled: true };
  const C2 = { id: 'c-2', name: 'Inny', enabled: true };
  const mountedA = (): FakeGpsDevice =>
    fakeDevice({ id: 'gps-a', number: 'A-1', status: 'uzywany', vehicleId: 'v-1', statusChangedAt: EARLIER });
  /** Mounted in a vehicle of ANOTHER carrier — never touched. */
  const ELSEWHERE = fakeDevice({ id: 'gps-x', number: 'X-9', status: 'uzywany', vehicleId: 'v-9' });

  /**
   * Carrier c-1 with two vehicles (v-1, v-2), carrier c-2 with v-9.
   * The carriers repo's fleet cascade writes into the registry's log, so the
   * order "fleet first, devices after" is observable.
   */
  function world(devices: FakeGpsDevice[], extraVehicles: ReturnType<typeof fakeVehicle>[] = []) {
    const gps = new InMemoryGpsDevicesRepository({
      vehicles: [
        fakeVehicle({ id: 'v-1', plateNumber: 'WX 11111', carrier: C1 }),
        fakeVehicle({ id: 'v-2', plateNumber: 'WX 22222', carrier: C1 }),
        fakeVehicle({ id: 'v-9', plateNumber: 'WX 99999', carrier: C2 }),
        ...extraVehicles,
      ],
      devices,
    });
    const carriers = makeCarriersRepo([makeCarrier()]);
    (carriers.archive as jest.Mock).mockImplementation(async (id: string) => {
      gps.log.push(`carrierArchive:${id}`);
      return { vehicles: 2, drivers: 0, trailers: 0 };
    });
    const svc = new CarriersService(
      carriers,
      makeUsersRepo(),
      makePasswords(),
      makeCarrierFiles(),
      makeGpsLink(gps),
    );
    return { svc, gps, carriers };
  }

  async function withAudit(fn: () => Promise<unknown>): Promise<AuditContextStore> {
    const store: AuditContextStore = { actor: 'system', ipAddress: null };
    await AuditContext.run(store, fn);
    return store;
  }

  it('two vehicles, one mounted device → `wolny`, unlinked, stamped by the actor, listed in the audit', async () => {
    const { svc, gps, carriers } = world([mountedA(), ELSEWHERE]);

    const store = await withAudit(() => svc.archive('c-1', makeAuth('admin', ADMIN)));

    expect(carriers.archive).toHaveBeenCalledWith('c-1', ADMIN, expect.any(Date));
    const released = gps.devices.get('gps-a');
    expect(released).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: ADMIN, deletedAt: null });
    expect(released?.statusChangedAt).toBeInstanceOf(Date);
    expect(released?.statusChangedAt).not.toEqual(EARLIER);
    expect(store.metadata).toEqual({
      archivedFleet: { vehicles: 2, drivers: 0, trailers: 0 },
      releasedGpsDevices: [{ id: 'gps-a', number: 'A-1', plateNumber: 'WX 11111' }],
    });
    // The other carrier's device is untouched.
    expect(gps.devices.get('gps-x')).toEqual(ELSEWHERE);
    // The fleet rows first (vehicle → device lock order), then the release.
    expect(gps.log).toEqual(['carrierArchive:c-1', 'unmount:gps-a']);
  });

  it('every device of the fleet is released, number ↑ — one in a vehicle deleted earlier included', async () => {
    const { svc, gps } = world(
      [
        fakeDevice({ id: 'gps-b', number: 'B-2', status: 'uzywany', vehicleId: 'v-2' }),
        mountedA(),
        fakeDevice({ id: 'gps-g', number: 'G-7', status: 'uzywany', vehicleId: 'v-old' }),
        ELSEWHERE,
      ],
      [fakeVehicle({ id: 'v-old', plateNumber: 'WX 00000', carrier: C1, deleted: true })],
    );

    const store = await withAudit(() => svc.archive('c-1', makeAuth('admin', ADMIN)));

    for (const id of ['gps-a', 'gps-b', 'gps-g']) {
      expect(gps.devices.get(id)).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: ADMIN });
    }
    expect(store.metadata?.releasedGpsDevices).toEqual([
      { id: 'gps-a', number: 'A-1', plateNumber: 'WX 11111' },
      { id: 'gps-b', number: 'B-2', plateNumber: 'WX 22222' },
      { id: 'gps-g', number: 'G-7', plateNumber: 'WX 00000' },
    ]);
    expect(gps.devices.get('gps-x')).toEqual(ELSEWHERE);
  });

  it('no mounted device → `releasedGpsDevices: []`, nothing else changes', async () => {
    const free = fakeDevice({ id: 'gps-f', number: 'F-1' });
    const inService = fakeDevice({ id: 'gps-s', number: 'S-1', status: 'serwis' });
    const { svc, gps } = world([free, inService, ELSEWHERE]);
    const vehiclesBefore = [...gps.vehicles.values()].map((v) => ({ ...v }));

    const store = await withAudit(() => svc.archive('c-1', makeAuth('admin', ADMIN)));

    expect(store.metadata).toEqual({ archivedFleet: { vehicles: 2, drivers: 0, trailers: 0 }, releasedGpsDevices: [] });
    expect([...gps.devices.values()]).toEqual([free, inService, ELSEWHERE]);
    expect([...gps.vehicles.values()]).toEqual(vehiclesBefore);
    expect(gps.log).toEqual(['carrierArchive:c-1']);
  });

  it('an unknown carrier → 404 before anything is written', async () => {
    const { svc, gps, carriers } = world([mountedA()]);

    await expect(svc.archive('c-missing', makeAuth('admin', ADMIN))).rejects.toThrow(NotFoundException);

    expect(carriers.archive).not.toHaveBeenCalled();
    expect(gps.devices.get('gps-a')).toMatchObject({ status: 'uzywany', vehicleId: 'v-1' });
    expect(gps.log).toEqual([]);
  });

  it('deactivation keeps the devices — only the archive releases them', async () => {
    const { svc, gps } = world([mountedA()]);

    const store = await withAudit(() => svc.deactivate('c-1'));

    expect(gps.devices.get('gps-a')).toMatchObject({ status: 'uzywany', vehicleId: 'v-1' });
    expect(store.metadata?.releasedGpsDevices).toBeUndefined();
    expect(gps.log).toEqual([]);
  });

  it('the release runs on the same ambient `tx` as the fleet cascade, after the vehicle UPDATE', async () => {
    // Real repositories over one fake client. `tx` mirrors `PrismaService.tx`
    // minus the root-client fallback: a query outside the ambient transaction
    // fails the test.
    const calls: string[] = [];
    const rec = <T>(op: string, result: T) =>
      jest.fn(async (_args: unknown) => {
        calls.push(op);
        return result;
      });
    const tx = {
      carrier: {
        findFirst: rec('carrier.findFirst', { id: 'c-1', userId: 'u-c-1' }),
        update: rec('carrier.update', {}),
      },
      vehicle: {
        updateMany: rec('vehicle.updateMany', { count: 2 }),
        update: rec('vehicle.update', { id: 'v-1' }),
      },
      vehiclePlannerTransfer: { updateMany: rec('vehiclePlannerTransfer.updateMany', { count: 0 }) },
      driver: { updateMany: rec('driver.updateMany', { count: 0 }) },
      trailer: { updateMany: rec('trailer.updateMany', { count: 0 }) },
      user: { update: rec('user.update', {}) },
      gpsDevice: {
        findMany: rec('gpsDevice.findMany', [
          { id: 'gps-a', number: 'A-1', vehicleId: 'v-1', vehicle: { plateNumber: 'WX 11111' } },
        ]),
        updateMany: rec('gpsDevice.updateMany', { count: 1 }),
      },
    };
    const prisma = {
      get tx(): unknown {
        const ambient = AuditContext.current()?.tx;
        if (ambient === undefined) throw new Error('query outside the ambient @Audit transaction');
        return ambient;
      },
    } as unknown as PrismaService;
    const realCarriers = new CarriersRepository(prisma);
    const carriers = makeCarriersRepo([makeCarrier()]);
    (carriers.archive as jest.Mock).mockImplementation((id: string, actorId: string | null, now: Date) =>
      realCarriers.archive(id, actorId, now),
    );
    const svc = new CarriersService(
      carriers,
      makeUsersRepo(),
      makePasswords(),
      makeCarrierFiles(),
      new VehicleGpsLinkService(new GpsDevicesRepository(prisma)),
    );

    // What the `@Audit` interceptor does: ONE transaction, exposed as the ambient `tx`.
    const store: AuditContextStore = {
      actor: 'system',
      ipAddress: null,
      tx: tx as unknown as AuditContextStore['tx'],
    };
    await AuditContext.run(store, () => svc.archive('c-1', makeAuth('admin', ADMIN)));

    expect(calls).toEqual([
      'carrier.findFirst',
      'vehicle.updateMany',
      'vehiclePlannerTransfer.updateMany',
      'driver.updateMany',
      'trailer.updateMany',
      'carrier.update',
      'user.update',
      'gpsDevice.findMany',
      'gpsDevice.updateMany',
    ]);
    expect(tx.gpsDevice.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { status: 'uzywany', vehicle: { carrierId: 'c-1' } },
    });
    const release = tx.gpsDevice.updateMany.mock.calls[0]?.[0] as {
      where: unknown;
      data: Record<string, unknown>;
    };
    expect(release.where).toEqual({ id: 'gps-a', status: 'uzywany', vehicleId: 'v-1' });
    expect(release.data).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: ADMIN });
    expect(release.data.statusChangedAt).toBeInstanceOf(Date);
    // docs/31 stage 12 — no per-vehicle write after the release (the old
    // number column and its dual-write are gone).
    expect(tx.vehicle.update).not.toHaveBeenCalled();
    expect(store.metadata).toEqual({
      archivedFleet: { vehicles: 2, drivers: 0, trailers: 0 },
      releasedGpsDevices: [{ id: 'gps-a', number: 'A-1', plateNumber: 'WX 11111' }],
    });
  });
});

// ── docs/39 §4.2–4.6 — the archive / restore service flows ──

describe('CarriersService.archive — open-work guard, audit, response (docs/39 §4.2, §4.5)', () => {
  const ADMIN = 'u-admin';

  function setup(seed: CarrierRow[] = [makeCarrier()]) {
    const carriers = makeCarriersRepo(seed);
    const gps = makeGpsLink();
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), gps);
    return { svc, carriers };
  }

  async function withAudit<T>(fn: () => Promise<T>): Promise<{ store: AuditContextStore; result: T }> {
    const store: AuditContextStore = { actor: 'system', ipAddress: null };
    const result = await AuditContext.run(store, fn);
    return { store, result };
  }

  it('409 CARRIER_HAS_OPEN_WORK with both lists while a wyjazd or a wniosek is open — nothing archived', async () => {
    const { svc, carriers } = setup();
    (carriers.findOpenWork as jest.Mock).mockResolvedValueOnce({
      delegations: [
        {
          id: 'd-1',
          status: 'w_trasie',
          plateNumber: 'WX 11111',
          sideNumber: 'B-7',
          departureAt: new Date('2026-11-20T06:00:00.000Z'),
        },
      ],
      claims: [{ id: 'cl-1', nrZgl: 'GWA/001/11/26', status: 'REKLAMACJA' }],
    });

    const err = await catchConflict(() => svc.archive('c-1', makeAuth('admin', ADMIN)));

    expectReferencesCode(err, 'CARRIER_HAS_OPEN_WORK');
    const body = err.getResponse() as { message: string; extensions: Record<string, unknown> };
    expect(body.message).toMatch(/Nie można zarchiwizować/);
    expect(body.extensions).toEqual({
      code: 'CARRIER_HAS_OPEN_WORK',
      delegations: [
        {
          id: 'd-1',
          status: 'w_trasie',
          plateNumber: 'WX 11111',
          sideNumber: 'B-7',
          departureAt: '2026-11-20T06:00:00.000Z',
        },
      ],
      claims: [{ id: 'cl-1', nrZgl: 'GWA/001/11/26', status: 'REKLAMACJA' }],
    });
    expect(carriers.archive).not.toHaveBeenCalled();
  });

  it('only a wniosek open (no wyjazd) still blocks', async () => {
    const { svc, carriers } = setup();
    (carriers.findOpenWork as jest.Mock).mockResolvedValueOnce({
      delegations: [],
      claims: [{ id: 'cl-2', nrZgl: 'GWA/002/11/26', status: 'OCZEKUJE_NA_AUTORYZACJE' }],
    });

    const err = await catchConflict(() => svc.archive('c-1', makeAuth('admin', ADMIN)));

    expectReferencesCode(err, 'CARRIER_HAS_OPEN_WORK');
    expect(carriers.archive).not.toHaveBeenCalled();
  });

  it('archives with ONE timestamp, stores the reason and the counts, answers the archived carrier', async () => {
    const { svc, carriers } = setup();

    const { store, result } = await withAudit(() =>
      svc.archive('c-1', makeAuth('opiekun', 'op-fixture'), 'Koniec współpracy'),
    );

    expect(carriers.findOpenWork).toHaveBeenCalledWith('c-1');
    const [id, actorId, at] = (carriers.archive as jest.Mock).mock.calls[0] as [string, string, Date];
    expect([id, actorId]).toEqual(['c-1', 'op-fixture']);
    expect(at).toBeInstanceOf(Date);
    expect(store.metadata).toEqual({
      reason: 'Koniec współpracy',
      archivedFleet: { vehicles: 2, drivers: 1, trailers: 1 },
      releasedGpsDevices: [],
    });
    expect((store.before as CarrierDto).archivedAt).toBeNull();
    expect(result.archivedAt).toBe(at.toISOString());
    expect(result.active).toBe(false);
    expect(result.archivedBy).toEqual({ id: 'op-fixture', login: 'actor', name: 'Actor' });
    expect(result.archiveReason).toBe('Koniec współpracy');
  });

  it('no reason → no `reason` key in the audit metadata, `archiveReason: null`', async () => {
    const { svc } = setup();

    const { store, result } = await withAudit(() => svc.archive('c-1', makeAuth('admin', ADMIN)));

    expect(store.metadata).not.toHaveProperty('reason');
    expect(result.archiveReason).toBeNull();
  });

  it('an already archived carrier → 409 CARRIER_ALREADY_ARCHIVED; a missing one → 404', async () => {
    const { svc, carriers } = setup([makeCarrier({ deletedAt: NOW })]);

    expectReferencesCode(
      await catchConflict(() => svc.archive('c-1', makeAuth('admin', ADMIN))),
      'CARRIER_ALREADY_ARCHIVED',
    );
    await expect(svc.archive('c-missing', makeAuth('admin', ADMIN))).rejects.toThrow(NotFoundException);
    expect(carriers.archive).not.toHaveBeenCalled();
  });

  it('DELETE /carriers/:id runs the SAME archive (guard + cascade) — no second cascade', async () => {
    const { svc, carriers } = setup();
    (carriers.findOpenWork as jest.Mock).mockResolvedValueOnce({
      delegations: [
        { id: 'd-1', status: 'zgloszony', plateNumber: 'WX 1', sideNumber: null, departureAt: NOW },
      ],
      claims: [],
    });
    const controller = new CarriersController(svc, {} as CarrierDocumentsService, fakeDataFillMode());

    const err = await catchConflict(() => controller.delete(makeAuth('admin', ADMIN), 'c-1'));
    expectReferencesCode(err, 'CARRIER_HAS_OPEN_WORK');
    expect(carriers.archive).not.toHaveBeenCalled();

    await withAudit(() => controller.delete(makeAuth('admin', ADMIN), 'c-1'));
    expect(carriers.archive).toHaveBeenCalledWith('c-1', ADMIN, expect.any(Date));
  });
});

describe('CarriersService.restore (docs/39 §4.6)', () => {
  const AT = new Date('2026-11-20T08:00:00.000Z');

  function setup(seed: CarrierRow[]) {
    const carriers = makeCarriersRepo(seed);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());
    return { svc, carriers };
  }

  it('restores the archived carrier: counts in the audit, `before` = the archived DTO, the response live', async () => {
    const { svc, carriers } = setup([makeCarrier({ active: false, deletedAt: AT })]);
    (carriers.findArchiveRecords as jest.Mock).mockResolvedValueOnce(
      new Map([['c-1', { by: { id: 'u-a', login: 'admin1', name: null }, reason: 'Pauza' }]]),
    );
    const store: AuditContextStore = { actor: 'system', ipAddress: null };

    const out = await AuditContext.run(store, () => svc.restore('c-1'));

    expect(carriers.restore).toHaveBeenCalledWith('c-1');
    expect(store.metadata).toEqual({ restoredFleet: { vehicles: 2, drivers: 1, trailers: 0 } });
    expect(store.before).toMatchObject({
      archivedAt: AT.toISOString(),
      archivedBy: { id: 'u-a', login: 'admin1', name: null },
      archiveReason: 'Pauza',
    });
    expect(out).toMatchObject({ id: 'c-1', active: true, archivedAt: null, archivedBy: null, archiveReason: null });
    // The mail waits for the commit.
    expect(store.afterCommit).toHaveLength(1);
  });

  it('409 CARRIER_NOT_ARCHIVED for a live carrier; 404 for a missing one — nothing written', async () => {
    const { svc, carriers } = setup([makeCarrier()]);

    expectReferencesCode(await catchConflict(() => svc.restore('c-1')), 'CARRIER_NOT_ARCHIVED');
    await expect(svc.restore('c-missing')).rejects.toThrow(NotFoundException);
    expect(carriers.restore).not.toHaveBeenCalled();
  });
});

// ── docs/39 §3 decision 5, §4.1 — «Usuń trwale» (`DELETE /carriers/:id/hard`) ──

describe('CarriersService.hardDelete — «Usuń trwale» (docs/39 §4.1)', () => {
  const ADMIN = 'u-admin';
  const AT = new Date('2026-11-20T08:00:00.000Z');
  const EARLIER = new Date('2026-10-28T09:00:00.000Z');
  const KEYS = ['carriers/c-1/insurance/a.pdf', 'vehicles/v-1/oc/b.pdf'];
  const C1 = { id: 'c-1', name: 'Pwz One', enabled: true };
  const C2 = { id: 'c-2', name: 'Inny', enabled: true };
  const mountedA = (): FakeGpsDevice =>
    fakeDevice({ id: 'gps-a', number: 'A-1', status: 'uzywany', vehicleId: 'v-1', statusChangedAt: EARLIER });
  /** Mounted in a vehicle of ANOTHER carrier — never touched. */
  const ELSEWHERE = fakeDevice({ id: 'gps-x', number: 'X-9', status: 'uzywany', vehicleId: 'v-9' });

  /**
   * Carrier c-1 with v-1 and an earlier-deleted v-old, carrier c-2 with v-9.
   * The repository steps write into the registry's log, so the order «lock,
   * history, files, GPS release, purge» is observable.
   */
  function setup(seed: CarrierRow[] = [makeCarrier()], devices: FakeGpsDevice[] = []) {
    const gps = new InMemoryGpsDevicesRepository({
      vehicles: [
        fakeVehicle({ id: 'v-1', plateNumber: 'WX 11111', carrier: C1 }),
        fakeVehicle({ id: 'v-old', plateNumber: 'WX 00000', carrier: C1, deleted: true }),
        fakeVehicle({ id: 'v-9', plateNumber: 'WX 99999', carrier: C2 }),
      ],
      devices,
    });
    const carriers = makeCarriersRepo(seed);
    const logged = (name: keyof CarriersRepository) => {
      const fn = carriers[name] as unknown as jest.Mock;
      const impl = fn.getMockImplementation();
      fn.mockImplementation(async (...args: unknown[]) => {
        gps.log.push(String(name));
        return impl?.(...args);
      });
    };
    for (const name of ['lockForHardDelete', 'countHistory', 'listStorageKeys', 'purge'] as const) logged(name);
    (carriers.listStorageKeys as jest.Mock).mockImplementation(async () => {
      gps.log.push('listStorageKeys');
      return KEYS;
    });
    const files = makeCarrierFiles();
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), files, makeGpsLink(gps));
    return { svc, carriers, gps, files };
  }

  async function withAudit(fn: () => Promise<unknown>): Promise<AuditContextStore> {
    const store: AuditContextStore = { actor: 'system', ipAddress: null };
    await AuditContext.run(store, fn);
    return store;
  }

  async function auditedFailure(fn: () => Promise<unknown>): Promise<{ store: AuditContextStore; err: unknown }> {
    const store: AuditContextStore = { actor: 'system', ipAddress: null };
    const err = await AuditContext.run(store, fn).then(
      () => {
        throw new Error('expected a rejection');
      },
      (e: unknown) => e,
    );
    return { store, err };
  }

  it('history → 409 CARRIER_HAS_REFERENCES with the counts in `extensions`; nothing released, deleted or listed', async () => {
    const { svc, carriers, gps, files } = setup([makeCarrier()], [mountedA()]);
    (carriers.countHistory as jest.Mock).mockResolvedValueOnce({ delegations: 2, claims: 1, episodes: 3 });

    const { store, err } = await auditedFailure(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Import'));

    expect(err).toBeInstanceOf(ConflictException);
    const conflict = err as ConflictException;
    expectReferencesCode(conflict, 'CARRIER_HAS_REFERENCES');
    const body = conflict.getResponse() as { message: string; extensions: Record<string, unknown> };
    expect(body.message).toMatch(/Można go tylko zarchiwizować/);
    expect(body.extensions).toEqual({ code: 'CARRIER_HAS_REFERENCES', delegations: 2, claims: 1, episodes: 3 });
    expect(carriers.listStorageKeys).not.toHaveBeenCalled();
    expect(carriers.purge).not.toHaveBeenCalled();
    expect(gps.devices.get('gps-a')).toMatchObject({ status: 'uzywany', vehicleId: 'v-1' });
    expect(store.before).toBeUndefined();
    expect(store.afterCommit).toBeUndefined();
    expect(files.removeStoredObjects).not.toHaveBeenCalled();
  });

  it('only soft-deleted history (one deleted wniosek) of an ARCHIVED carrier still blocks', async () => {
    const { svc, carriers } = setup([makeCarrier({ active: false, deletedAt: AT })]);
    // The repository counts with INCLUDE_SOFT_DELETED (repository spec above).
    (carriers.countHistory as jest.Mock).mockResolvedValueOnce({ delegations: 0, claims: 1, episodes: 0 });

    const err = await catchConflict(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Import'));

    expect((err.getResponse() as { extensions: unknown }).extensions).toEqual({
      code: 'CARRIER_HAS_REFERENCES',
      delegations: 0,
      claims: 1,
      episodes: 0,
    });
    expect(carriers.purge).not.toHaveBeenCalled();
  });

  it('a LIVE carrier without history: GPS of its fleet released by the actor BEFORE the purge; audit before + metadata', async () => {
    const { svc, carriers, gps } = setup(
      [makeCarrier()],
      [
        mountedA(),
        fakeDevice({ id: 'gps-g', number: 'G-7', status: 'uzywany', vehicleId: 'v-old' }),
        ELSEWHERE,
      ],
    );

    const store = await withAudit(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Błąd importu'));

    expect(carriers.lockForHardDelete).toHaveBeenCalledWith('c-1');
    expect(carriers.purge).toHaveBeenCalledWith('c-1');
    for (const id of ['gps-a', 'gps-g']) {
      expect(gps.devices.get(id)).toMatchObject({ status: 'wolny', vehicleId: null, statusChangedById: ADMIN });
    }
    expect(gps.devices.get('gps-x')).toEqual(ELSEWHERE);
    // Lock → history → files → release (vehicle → device order) → purge.
    expect(gps.log).toEqual([
      'lockForHardDelete',
      'countHistory',
      'listStorageKeys',
      'unmount:gps-a',
      'unmount:gps-g',
      'purge',
    ]);
    expect(store.before).toMatchObject({ id: 'c-1', login: 'pwz1', archivedAt: null });
    expect(store.metadata).toEqual({
      reason: 'Błąd importu',
      deletedFleet: { vehicles: 3, drivers: 2, trailers: 1 },
      releasedGpsDevices: [
        { id: 'gps-a', number: 'A-1', plateNumber: 'WX 11111' },
        { id: 'gps-g', number: 'G-7', plateNumber: 'WX 00000' },
      ],
      deletedFiles: 2,
    });
  });

  it('an ARCHIVED carrier without history goes too: `before` = the archived DTO with «kto i dlaczego»; no GPS left to release', async () => {
    const { svc, carriers } = setup([makeCarrier({ active: false, deletedAt: AT })], [ELSEWHERE]);
    (carriers.findArchiveRecords as jest.Mock).mockResolvedValueOnce(
      new Map([['c-1', { by: { id: 'op-fixture', login: 'op', name: null }, reason: 'Pomyłka' }]]),
    );

    const store = await withAudit(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Duplikat'));

    expect(carriers.findArchivedById).toHaveBeenCalledWith('c-1');
    expect(carriers.purge).toHaveBeenCalledWith('c-1');
    expect(store.before).toMatchObject({
      id: 'c-1',
      archivedAt: AT.toISOString(),
      archivedBy: { id: 'op-fixture', login: 'op', name: null },
      archiveReason: 'Pomyłka',
    });
    expect(store.metadata).toMatchObject({ reason: 'Duplikat', releasedGpsDevices: [] });
    await expect(carriers.findArchivedById('c-1')).resolves.toBeNull();
  });

  it('files: the MinIO objects go only AFTER the commit — registered, not run; the callback removes exactly the listed keys', async () => {
    const { svc, files } = setup();

    const store = await withAudit(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Import'));

    expect(files.removeStoredObjects).not.toHaveBeenCalled();
    expect(store.afterCommit).toHaveLength(1);
    for (const fn of store.afterCommit ?? []) fn();
    expect(files.removeStoredObjects).toHaveBeenCalledTimes(1);
    expect(files.removeStoredObjects).toHaveBeenCalledWith(KEYS, { carrierId: 'c-1' });
  });

  it('no files → no after-commit callback, `deletedFiles: 0`', async () => {
    const { svc, carriers, files } = setup();
    (carriers.listStorageKeys as jest.Mock).mockResolvedValueOnce([]);

    const store = await withAudit(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Import'));

    expect(store.metadata).toMatchObject({ deletedFiles: 0 });
    expect(store.afterCommit).toBeUndefined();
    expect(files.removeStoredObjects).not.toHaveBeenCalled();
  });

  it('a failed purge (the transaction rolls back) never touches MinIO', async () => {
    const { svc, carriers, files } = setup();
    (carriers.purge as jest.Mock).mockRejectedValueOnce(new Error('connection lost'));

    const { store, err } = await auditedFailure(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Import'));

    expect((err as Error).message).toBe('connection lost');
    expect(store.afterCommit).toBeUndefined();
    expect(files.removeStoredObjects).not.toHaveBeenCalled();
  });

  it('a late P2003 (a reference the history check does not know) → the same 409, logged; MinIO untouched', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, carriers, files } = setup();
    (carriers.purge as jest.Mock).mockRejectedValueOnce(makeP2003());

    const { store, err } = await auditedFailure(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Import'));

    expect(err).toBeInstanceOf(ConflictException);
    expect(((err as ConflictException).getResponse() as { extensions: unknown }).extensions).toEqual({
      code: 'CARRIER_HAS_REFERENCES',
      delegations: 0,
      claims: 0,
      episodes: 0,
    });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ carrierId: 'c-1' }));
    expect(store.afterCommit).toBeUndefined();
    expect(files.removeStoredObjects).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a missing carrier → 404 before any history / file read', async () => {
    const { svc, carriers } = setup([]);

    await expect(svc.hardDelete('c-missing', makeAuth('admin', ADMIN), 'Import')).rejects.toThrow(NotFoundException);
    expect(carriers.countHistory).not.toHaveBeenCalled();
    expect(carriers.listStorageKeys).not.toHaveBeenCalled();
    expect(carriers.purge).not.toHaveBeenCalled();
  });

  it('the login is free afterwards: archived → 409 CARRIER_LOGIN_ARCHIVED; after «Usuń trwale» the same login is created', async () => {
    const { svc } = setup([makeCarrier({ login: 'pwz1', active: false, deletedAt: AT })]);
    const opiekun = makeAuth('opiekun', 'op-1');
    const dto = { login: 'pwz1', email: 'nowy@example.com', name: 'Pwz', phone: '+48000000000', ...DOCS } as never;

    expectReferencesCode(await catchConflict(() => svc.create(opiekun, dto, FILES)), 'CARRIER_LOGIN_ARCHIVED');

    await withAudit(() => svc.hardDelete('c-1', makeAuth('admin', ADMIN), 'Import'));

    await expect(svc.create(opiekun, dto, FILES)).resolves.toMatchObject({ login: 'pwz1', archivedAt: null });
  });

  describe('through the real AuditInterceptor and the route’s own @Audit config', () => {
    const REQ = {
      user: { sub: ADMIN, role: 'admin' },
      params: { id: 'c-1' },
      body: { reason: 'Import' },
      url: '/api/v1/carriers/c-1/hard',
      method: 'DELETE',
      headers: {},
    };

    function run(opts: { failAuditWrite?: boolean } = {}) {
      const { svc, files, carriers } = setup();
      const controller = new CarriersController(svc, {} as CarrierDocumentsService, fakeDataFillMode());
      const entries: AuditEntryInput[] = [];
      const writer = {
        log: jest.fn(async (entry: AuditEntryInput) => {
          if (opts.failAuditWrite) throw new Error('audit write blew up');
          entries.push(entry);
        }),
      } as unknown as AuditWriter;
      const state = { committed: false, options: undefined as unknown };
      const prisma = {
        $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => {
          state.options = options;
          const out = await fn({ __tx: 'sentinel' });
          state.committed = true;
          return out;
        }),
      } as unknown as PrismaService;
      const interceptor = new AuditInterceptor(new Reflector(), writer, prisma);
      const ctx = {
        switchToHttp: () => ({ getRequest: () => REQ }),
        getHandler: () => CarriersController.prototype.hardDelete,
        getClass: () => CarriersController,
      } as unknown as ExecutionContext;
      const next: CallHandler = {
        handle: () => defer(() => from(controller.hardDelete(makeAuth('admin', ADMIN), 'c-1', { reason: 'Import' }))),
      };
      const removedWhenCommitted: boolean[] = [];
      files.removeStoredObjects.mockImplementation(async (keys: readonly string[]) => {
        removedWhenCommitted.push(state.committed);
        return keys.length;
      });
      return { go: () => lastValueFrom(interceptor.intercept(ctx, next)), entries, state, files, carriers, removedWhenCommitted };
    }

    it('commit: one `hardDeleteCarrier` row with `before` + metadata; the objects go after the commit; 30 s transaction', async () => {
      const t = run();

      await t.go();

      expect(t.state.options).toEqual({ timeout: 30_000 });
      expect(t.entries).toHaveLength(1);
      expect(t.entries[0]).toMatchObject({
        action: 'hardDeleteCarrier',
        targetType: 'Carrier',
        targetKey: 'c-1',
        before: expect.objectContaining({ id: 'c-1', login: 'pwz1' }),
        metadata: expect.objectContaining({
          reason: 'Import',
          deletedFleet: { vehicles: 3, drivers: 2, trailers: 1 },
          releasedGpsDevices: [],
          deletedFiles: 2,
        }),
      });
      expect(t.files.removeStoredObjects).toHaveBeenCalledWith(KEYS, { carrierId: 'c-1' });
      expect(t.removedWhenCommitted).toEqual([true]);
    });

    it('rollback (the audit write fails after the purge): MinIO is never touched', async () => {
      const t = run({ failAuditWrite: true });

      await expect(t.go()).rejects.toThrow('audit write blew up');

      expect(t.carriers.purge).toHaveBeenCalledWith('c-1');
      expect(t.state.committed).toBe(false);
      expect(t.files.removeStoredObjects).not.toHaveBeenCalled();
    });
  });
});

describe('CarriersService — archived reads (docs/39 §4.11)', () => {
  const AT = new Date('2026-11-20T08:00:00.000Z');

  it('GET /carriers?archived=true lists only archived carriers, with «kto i dlaczego» from one batched audit read', async () => {
    const carriers = makeCarriersRepo([
      makeCarrier({ id: 'c-live', login: 'live' }),
      makeCarrier({ id: 'c-arch', login: 'arch', active: false, deletedAt: AT }),
    ]);
    (carriers.findArchiveRecords as jest.Mock).mockResolvedValueOnce(
      new Map([['c-arch', { by: { id: 'u-a', login: 'admin1', name: 'Admin' }, reason: null }]]),
    );
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());

    const out = await svc.list(makeAuth('admin'), { archived: true, limit: 50 });

    expect(out.items.map((c) => c.id)).toEqual(['c-arch']);
    expect(out.items[0]).toMatchObject({
      archivedAt: AT.toISOString(),
      archivedBy: { id: 'u-a', login: 'admin1', name: 'Admin' },
      archiveReason: null,
    });
    expect(carriers.list).toHaveBeenCalledWith(expect.objectContaining({ archived: true }));
    expect(carriers.findArchiveRecords).toHaveBeenCalledTimes(1);
    expect(carriers.findArchiveRecords).toHaveBeenCalledWith(['c-arch']);
  });

  it('the default list stays live-only, without an audit read; the opiekun scope applies to the archive too', async () => {
    const carriers = makeCarriersRepo([
      makeCarrier({ id: 'c-live', login: 'live' }),
      makeCarrier({ id: 'c-arch', login: 'arch', deletedAt: AT }),
      makeCarrier({ id: 'c-other', login: 'other', deletedAt: AT, opiekunId: 'op-2' }),
    ]);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());

    const live = await svc.list(makeAuth('admin'), { limit: 50 });
    expect(live.items.map((c) => c.id)).toEqual(['c-live']);
    expect(live.items[0]).toMatchObject({ archivedAt: null, archivedBy: null, archiveReason: null });
    expect(carriers.findArchiveRecords).not.toHaveBeenCalled();

    const own = await svc.list(makeAuth('opiekun', 'op-fixture'), { archived: true, limit: 50 });
    expect(own.items.map((c) => c.id)).toEqual(['c-arch']);
  });

  it('GET /carriers/:id of an archived carrier — archived fields + the fleet archived with it', async () => {
    const carriers = makeCarriersRepo([makeCarrier({ deletedAt: AT, active: false })]);
    const fleet = {
      vehicles: [{ id: 'v-1', plateNumber: 'WX 1', sideNumber: null, type: 'STD', active: true }],
      trailers: [],
      drivers: [{ id: 'd-1', firstName: 'Jan', lastName: 'Nowak', active: false }],
    };
    (carriers.findArchivedFleet as jest.Mock).mockResolvedValueOnce(fleet);
    (carriers.findArchiveRecords as jest.Mock).mockResolvedValueOnce(
      new Map([['c-1', { by: null, reason: 'Import pomyłkowy' }]]),
    );
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());

    const out = await svc.getById('c-1');

    expect(carriers.findArchivedFleet).toHaveBeenCalledWith('c-1', AT);
    expect(out).toMatchObject({
      id: 'c-1',
      archivedAt: AT.toISOString(),
      archivedBy: null,
      archiveReason: 'Import pomyłkowy',
      archivedFleet: fleet,
    });
  });

  it('GET /carriers/:id of a live carrier — `archivedFleet: null`, no archive reads; a missing one → 404', async () => {
    const carriers = makeCarriersRepo([makeCarrier()]);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());

    await expect(svc.getById('c-1')).resolves.toMatchObject({ archivedAt: null, archivedFleet: null });
    expect(carriers.findArchivedFleet).not.toHaveBeenCalled();
    await expect(svc.getById('c-missing')).rejects.toThrow(NotFoundException);
  });
});

describe('CarriersService.create — login of an archived carrier (docs/39 §4.9)', () => {
  const dto = {
    login: 'pwz1',
    email: 'new@example.com',
    name: 'Pwz',
    phone: '+48000000000',
    ...DOCS,
  } as never;

  it('a login held by an ARCHIVED carrier → 409 CARRIER_LOGIN_ARCHIVED with the docs/39 message', async () => {
    const carriers = makeCarriersRepo([makeCarrier({ login: 'pwz1', deletedAt: NOW })]);
    (carriers.create as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['login'] } }),
    );
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());

    const err = await catchConflict(() => svc.create(makeAuth('opiekun', 'op-1'), dto, FILES));

    expectReferencesCode(err, 'CARRIER_LOGIN_ARCHIVED');
    expect((err.getResponse() as { message: string }).message).toBe(
      'Login należy do zarchiwizowanego przewoźnika — przywróć go albo usuń trwale',
    );
    expect(carriers.isLoginOfArchivedCarrier).toHaveBeenCalledWith('pwz1');
  });

  it('a login held by a LIVE carrier keeps «Login jest już zajęty»', async () => {
    const carriers = makeCarriersRepo([makeCarrier({ login: 'pwz1' })]);
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());

    const err = await catchConflict(() => svc.create(makeAuth('opiekun', 'op-1'), dto, FILES));

    expect(err.message).toBe('Login jest już zajęty');
  });

  it('an e-mail collision is not re-labelled', async () => {
    const carriers = makeCarriersRepo([makeCarrier({ login: 'pwz1', deletedAt: NOW })]);
    (carriers.create as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['email'] } }),
    );
    const svc = new CarriersService(carriers, makeUsersRepo(), makePasswords(), makeCarrierFiles(), makeGpsLink());

    const err = await catchConflict(() => svc.create(makeAuth('opiekun', 'op-1'), dto, FILES));

    expect(err.message).toBe('Email jest już zajęty');
    expect(carriers.isLoginOfArchivedCarrier).not.toHaveBeenCalled();
  });
});

// ── «Do uzupełnienia» (docs/36 §3.1 p. 11, 16, decisions 9, 11) ──

describe('CarriersService — pendingFields', () => {
  const ALL = [
    'email',
    'ordersEmail',
    'nip',
    'contactPerson',
    'phone',
    'accountEur',
    'companyAddress',
    'insuranceValue',
  ];

  /** An imported carrier: every pendable key holds a placeholder. */
  function imported(overrides: Partial<CarrierRow> = {}): CarrierRow {
    return makeCarrier({
      id: 'c-1',
      email: 'brak+pwz1@myfloat.invalid',
      ordersEmail: 'brak+pwz1@myfloat.invalid',
      nip: '',
      contactPerson: '',
      phone: '',
      accountEur: '',
      companyAddress: '',
      insuranceValue: 0,
      pendingFields: [...ALL],
      ...overrides,
    });
  }

  function setup(rows: CarrierRow[] = [imported()]) {
    const carriers = makeCarriersRepo(rows);
    const svc = new CarriersService(
      carriers,
      makeUsersRepo(),
      makePasswords(),
      makeCarrierFiles(),
      makeGpsLink(),
    );
    const controller = new CarriersController(svc, {} as CarrierDocumentsService, fakeDataFillMode());
    return { svc, carriers, controller };
  }

  function patchOf(repo: CarriersRepository): Record<string, unknown> {
    const calls = (repo.update as jest.Mock).mock.calls;
    return calls[calls.length - 1]?.[1] as Record<string, unknown>;
  }

  it('a JSON PATCH clears every key it fills — e-mail (User.email) included, one carrier UPDATE', async () => {
    const { svc, carriers } = setup();
    const out = await svc.update(makeAuth('admin', 'a-1'), 'c-1', {
      email: 'biuro@trans-pol.pl',
      ordersEmail: 'zlecenia@trans-pol.pl',
      nip: '5250001009',
      contactPerson: 'Jan Nowak',
      phone: '+48 600 000 000',
      accountEur: 'PL61 1090 1014 0000 0712 1981 2874',
      companyAddress: 'ul. Prosta 1',
      insuranceValue: 300_000,
    });
    expect(carriers.update).toHaveBeenCalledTimes(1);
    expect(patchOf(carriers)).toMatchObject({
      email: 'biuro@trans-pol.pl',
      pendingFields: [],
    });
    expect(out.pendingFields).toEqual([]);
  });

  it('partial save (decision 9): only the IBAN — the other marks stay', async () => {
    const { svc, carriers } = setup();
    const out = await svc.update(makeAuth('opiekun', 'op-fixture'), 'c-1', {
      accountEur: 'PL61 1090',
    });
    const rest = ALL.filter((k) => k !== 'accountEur');
    expect(patchOf(carriers)).toEqual({ accountEur: 'PL61 1090', pendingFields: rest });
    expect(out.pendingFields).toEqual(rest);
  });

  it('null never clears — and the NOT NULL columns are not written either', async () => {
    const { svc, carriers } = setup();
    await svc.update(makeAuth('admin', 'a-1'), 'c-1', {
      contactPerson: null,
      ordersEmail: null,
      accountEur: null,
      companyAddress: null,
    });
    expect(patchOf(carriers)).toEqual({});
  });

  it('a save that clears nothing leaves pendingFields out of the UPDATE', async () => {
    const { svc, carriers } = setup();
    await svc.update(makeAuth('admin', 'a-1'), 'c-1', { name: 'Trans-Pol' });
    expect(patchOf(carriers)).toEqual({ name: 'Trans-Pol' });
  });

  it('a complete carrier is never written a pendingFields', async () => {
    const { svc, carriers } = setup([makeCarrier({ id: 'c-1' })]);
    await svc.update(makeAuth('admin', 'a-1'), 'c-1', { phone: '+48 601' });
    expect(patchOf(carriers)).toEqual({ phone: '+48 601' });
  });

  it('multipart: the coerced number part clears like its JSON twin; an empty part clears nothing', async () => {
    const { controller, carriers } = setup();
    const out = await controller.update(
      makeAuth('admin', 'a-1'),
      'c-1',
      { insuranceValue: '300000', phone: '+48 600', contactPerson: '' },
      {},
    );
    expect(patchOf(carriers)).toEqual({
      insuranceValue: 300_000,
      phone: '+48 600',
      pendingFields: ALL.filter((k) => k !== 'insuranceValue' && k !== 'phone'),
    });
    expect(out.pendingFields).toContain('contactPerson');
  });

  it('the DTO carries the row marks and the pending-fleet counts', async () => {
    const { svc } = setup([
      imported({ pendingFleet: { vehicles: 2, trailers: 1, drivers: 0 } }),
    ]);
    const out = await svc.getById('c-1');
    expect(out.pendingFields).toEqual(ALL);
    expect(out.pendingFleet).toEqual({ vehicles: 2, trailers: 1, drivers: 0 });
  });
});

// ─── docs/37 — «Tryb uzupełniania danych» ───────────────────

describe('CarriersService.createInFillMode (docs/37 §4.4–4.5)', () => {
  const opiekun = makeUser({ id: 'op-1', role: 'opiekun', active: true });
  const ADMIN = makeAuth('admin', 'a-1');

  function build() {
    const carriers = makeCarriersRepo();
    const files = makeCarrierFiles();
    const svc = new CarriersService(carriers, makeUsersRepo([opiekun]), makePasswords(), files, makeGpsLink());
    return { svc, carriers, files };
  }

  /** The identity minimum (+ the schema defaults) — what the relaxed body parses to. */
  function minimal(overrides: Record<string, unknown> = {}) {
    return {
      login: 'Trans-Pol',
      name: 'Trans-Pol',
      opiekunId: 'op-1',
      paymentTerms: 30,
      cabotageDe: false,
      ...overrides,
    } as Parameters<CarriersService['createInFillMode']>[1];
  }

  function createArgs(repo: CarriersRepository): Record<string, unknown> {
    return (repo.create as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
  }

  function extensionsOf(err: unknown): unknown {
    return ((err as UnprocessableEntityException).getResponse() as { extensions?: unknown }).extensions;
  }

  it('the identity minimum, no files → the docs/36 placeholders + marks, registryKind NULL, no 422', async () => {
    const { svc, carriers, files } = build();
    await svc.createInFillMode(ADMIN, minimal(), {});
    expect(createArgs(carriers)).toMatchObject({
      login: 'Trans-Pol',
      email: 'brak+trans-pol@myfloat.invalid',
      ordersEmail: 'brak+trans-pol@myfloat.invalid',
      nip: '',
      contactPerson: '',
      phone: '',
      accountEur: '',
      companyAddress: '',
      insuranceValue: 0,
      registryKind: null,
      pendingFields: [
        'email',
        'ordersEmail',
        'nip',
        'contactPerson',
        'phone',
        'accountEur',
        'companyAddress',
        'insuranceValue',
      ],
    });
    expect(files.stageFiles).toHaveBeenCalledWith(expect.any(String), []);
  });

  it('a partial body marks only what is empty', async () => {
    const { svc, carriers } = build();
    await svc.createInFillMode(
      ADMIN,
      minimal({ email: 'biuro@trans-pol.pl', nip: '5250001009', insuranceValue: 300_000 }),
      {},
    );
    expect(createArgs(carriers)).toMatchObject({
      email: 'biuro@trans-pol.pl',
      nip: '5250001009',
      insuranceValue: 300_000,
      pendingFields: ['ordersEmail', 'contactPerson', 'phone', 'accountEur', 'companyAddress'],
    });
  });

  it('a registry kind without its file is fine (missingDocuments shows it); files that ARE sent are stored', async () => {
    const { svc, carriers, files } = build();
    await svc.createInFillMode(ADMIN, minimal({ registryKind: 'krs', insuranceExpiresAt: '2027-03-31' }), {
      insurance: pdfFile('ocp.pdf', 'insurance'),
    });
    expect(createArgs(carriers)).toMatchObject({ registryKind: 'krs' });
    const [, planned] = files.stageFiles.mock.calls[0]!;
    expect(planned.map((p) => p.category)).toEqual(['insurance']);
  });

  it('a registry file without registryKind → 422 CARRIER_REGISTRY_KIND_MISMATCH, nothing written', async () => {
    const { svc, carriers } = build();
    const err = await svc
      .createInFillMode(ADMIN, minimal(), { registry: pdfFile('krs.pdf', 'registry') })
      .catch((e: unknown) => e);
    expect(extensionsOf(err)).toMatchObject({ code: 'CARRIER_REGISTRY_KIND_MISMATCH' });
    expect(carriers.create).not.toHaveBeenCalled();
  });

  it('the OCP file still needs its date (422 DOCUMENT_EXPIRY_REQUIRED); a date without the file is refused', async () => {
    const a = build();
    const noDate = await a.svc
      .createInFillMode(ADMIN, minimal(), { insurance: pdfFile('ocp.pdf', 'insurance') })
      .catch((e: unknown) => e);
    expect(extensionsOf(noDate)).toMatchObject({ code: 'DOCUMENT_EXPIRY_REQUIRED' });
    const b = build();
    const noFile = await b.svc
      .createInFillMode(ADMIN, minimal({ insuranceExpiresAt: '2027-03-31' }), {})
      .catch((e: unknown) => e);
    expect(extensionsOf(noFile)).toMatchObject({ code: 'DOCUMENT_EXPIRY_NOT_ALLOWED' });
    expect(a.carriers.create).not.toHaveBeenCalled();
    expect(b.carriers.create).not.toHaveBeenCalled();
  });

  it('kabotaż DE on without its file is fine in the mode (no date demanded)', async () => {
    const { svc, carriers } = build();
    await svc.createInFillMode(ADMIN, minimal({ cabotageDe: true }), {});
    expect(createArgs(carriers)).toMatchObject({ cabotageDe: true });
  });

  it('the strict create is unchanged — the missing files are a 422', async () => {
    const { svc, carriers } = build();
    const err = await svc
      .create(ADMIN, { ...minimal(), email: 'a@b.pl', ...DOCS } as never, {})
      .catch((e: unknown) => e);
    expect(extensionsOf(err)).toMatchObject({ code: 'CARRIER_DOCUMENT_REQUIRED' });
    expect(carriers.create).not.toHaveBeenCalled();
  });

  it('notes the mode on the audit row; the response carries the marks (audit `after`)', async () => {
    const { svc } = build();
    const store: AuditContextStore = { actor: { userId: 'a-1', userRole: 'admin' }, ipAddress: null };
    await AuditContext.run(store, () => svc.createInFillMode(ADMIN, minimal(), {}));
    expect(store.metadata).toMatchObject({ dataFillMode: true });
  });
});
