import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { ATTACHMENT_REMOVE_FORBIDDEN, type DriverLanguage } from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarrierRow } from '../carriers/carriers.repository';
import { CarriersRepository } from '../carriers/carriers.repository';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';
import type { CategorizedUpload, UploadedFile } from './attachment-validation';
import {
  DriverAttachmentsRepository,
  type DriverAttachmentRow,
} from './driver-attachments.repository';
import {
  DriversRepository,
  type DriverRow,
} from './drivers.repository';
import { DriversController } from './drivers.controller';
import { DriversService } from './drivers.service';
import { StorageService } from '../storage/storage.service';
import { makeAuthUser, withoutPermission } from '../../common/testing/make-auth-user';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';
import { AuditContext, type AuditContextStore } from '../../common/audit/audit-context';

const NOW = new Date('2026-05-01T10:00:00.000Z');

function makeDriver(overrides: Partial<DriverRow> = {}): DriverRow {
  return {
    pendingFields: [],
    id: 'd-1',
    carrierId: 'c-1',
    loginSlug: 'jan.kowalski',
    firstName: 'Jan',
    lastName: 'Kowalski',
    phone: '+48000000000',
    phone2: null,
    // Nullable since phase3_blocks_audit_revert; set in the fixture.
    email: 'driver@example.com',
    idDocumentNumber: 'LIC-000',
    licenseExpiry: NOW,
    notes: null,
    active: true,
    adr: false,
    nationality: 'PL',
    languages: ['PL'],
    adrClasses: [],
    carrier: { id: 'c-1', login: 'pwz1', name: null },
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

/** A minimal in-memory uploaded ADR file for required-attachment tests. */
function makeAdrUpload(): CategorizedUpload {
  const file: UploadedFile = {
    fieldname: 'adr',
    originalname: 'adr.pdf',
    mimetype: 'application/pdf',
    size: 1024,
    buffer: Buffer.from('pdf'),
  };
  return { category: 'adr', file };
}

/** Stub StorageService — put/getObject/delete all resolve. */
function makeStorage(): StorageService {
  return {
    put: jest.fn(async () => undefined),
    delete: jest.fn(async () => undefined),
    getObject: jest.fn(async () => ({
      body: undefined,
      contentType: 'application/pdf',
      contentLength: 1024,
    })),
  } as unknown as StorageService;
}

/** Stub DriverAttachmentsRepository — minimal in-memory behaviour. */
function makeAttachmentsRepo(): DriverAttachmentsRepository {
  let n = 0;
  return {
    listByDriver: jest.fn(async () => []),
    findById: jest.fn(async () => null),
    create: jest.fn(
      async (input: {
        driverId: string;
        category: string;
        expiresAt?: Date | null;
        status?: string;
        uploadedById?: string | null;
      }) => {
        n += 1;
        return {
          id: `att-${n}`,
          driverId: input.driverId,
          category: input.category,
          storageKey: `drivers/${input.driverId}/adr/${n}.pdf`,
          fileName: 'adr.pdf',
          mimeType: 'application/pdf',
          size: 1024,
          uploadedById: input.uploadedById ?? null,
          uploadedBy: null,
          expiresAt: input.expiresAt ?? null,
          status: input.status ?? 'approved',
          reviewedAt: null,
          rejectReason: null,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        };
      },
    ),
    softDelete: jest.fn(async () => undefined),
    hardDelete: jest.fn(async () => undefined),
  } as unknown as DriverAttachmentsRepository;
}

function makeCarrier(overrides: Partial<CarrierRow> = {}): CarrierRow {
  return {
    pendingFields: [],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    id: 'c-1',
    userId: 'u-c-1',
    login: 'pwz1',
    // Required post-phase3_blocks.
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

function makeAuth(role: AuthUser['role'], sub = 'u-actor'): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: 'actor',
    email: 'actor@example.com',
    name: 'Actor',
    mustChangePassword: false,
  });
}

function makeDriversRepo(seed: DriverRow[] = []): DriversRepository {
  const rows = new Map<string, DriverRow>();
  const slugs = new Set<string>(seed.map((d) => d.loginSlug));
  for (const d of seed) rows.set(d.id, d);
  return {
    findById: jest.fn(async (id: string) => rows.get(id) ?? null),
    findByLoginSlug: jest.fn(async (slug: string) =>
      [...rows.values()].find((d) => d.loginSlug === slug) ?? null,
    ),
    existsLoginSlug: jest.fn(async (slug: string) => slugs.has(slug)),
    list: jest.fn(async (filters: { limit: number; carrierId?: string }) => {
      let arr = [...rows.values()];
      if (filters.carrierId)
        arr = arr.filter((r) => r.carrierId === filters.carrierId);
      return arr.slice(0, filters.limit + 1);
    }),
    create: jest.fn(async (data) => {
      if (slugs.has(data.loginSlug)) {
        throw Object.assign(new Error('P2002'), {
          code: 'P2002',
          meta: { target: ['loginSlug'] },
        });
      }
      slugs.add(data.loginSlug);
      const row = makeDriver({
        id: `d-${rows.size + 1}`,
        carrierId: data.carrierId,
        loginSlug: data.loginSlug,
        firstName: data.firstName,
        lastName: data.lastName,
      });
      rows.set(row.id, row);
      return row;
    }),
    update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
      const cur = rows.get(id);
      if (!cur) throw new Error('not found');
      const next = { ...cur, ...(patch as Partial<DriverRow>) };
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
    softDelete: jest.fn(async (id: string) => {
      const cur = rows.get(id);
      if (cur) rows.set(id, { ...cur, deletedAt: NOW });
    }),
    hardDelete: jest.fn(async (id: string) => {
      rows.delete(id);
    }),
    // Default: no referencing delegations — hard-delete is allowed. The
    // reference-guard tests override this per-case.
    countReferencingRows: jest.fn(async () => 0),
  } as unknown as DriversRepository;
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

/** Minimal payload required by the post-phase3_blocks schema. */
const REQUIRED_DRIVER_FIELDS = {
  phone: '+48111222333',
  idDocumentNumber: 'LIC-001',
  email: 'driver@example.com',
  licenseExpiry: '2027-01-01',
  nationality: 'PL' as const,
  languages: ['PL'] as DriverLanguage[],
};

/**
 * Builds a `DriversService` with the two storage-side deps stubbed. Tests
 * that don't touch attachments simply ignore them.
 */
function buildSvc(
  driversRepo: DriversRepository,
  carriersRepo: CarriersRepository,
  attachmentsRepo: DriverAttachmentsRepository = makeAttachmentsRepo(),
  storage: StorageService = makeStorage(),
): DriversService {
  return new DriversService(
    driversRepo,
    carriersRepo,
    attachmentsRepo,
    storage,
  );
}

describe('DriversService', () => {
  it('generates loginSlug from firstName.lastName on create', async () => {
    const carrier = makeCarrier();
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo([carrier]));
    const out = await svc.create(
      makeAuth('admin', 'a-1'),
      {
        carrierId: 'c-1',
        firstName: 'Jan',
        lastName: 'Kowalski',
        adr: false,
        ...REQUIRED_DRIVER_FIELDS,
      },
      [],
    );
    expect(out.loginSlug).toBe('jan.kowalski');
  });

  it('appends -2 when the base slug collides', async () => {
    const existing = makeDriver({ loginSlug: 'jan.kowalski' });
    const carrier = makeCarrier();
    const svc = buildSvc(makeDriversRepo([existing]), makeCarriersRepo([carrier]));
    const out = await svc.create(
      makeAuth('admin', 'a-1'),
      {
        carrierId: 'c-1',
        firstName: 'Jan',
        lastName: 'Kowalski',
        adr: false,
        ...REQUIRED_DRIVER_FIELDS,
      },
      [],
    );
    expect(out.loginSlug).toBe('jan.kowalski-2');
  });

  it('appends -3 when -2 is also taken', async () => {
    const a = makeDriver({ id: 'd-a', loginSlug: 'jan.kowalski' });
    const b = makeDriver({ id: 'd-b', loginSlug: 'jan.kowalski-2' });
    const svc = buildSvc(makeDriversRepo([a, b]), makeCarriersRepo([makeCarrier()]));
    const out = await svc.create(
      makeAuth('admin', 'a-1'),
      {
        carrierId: 'c-1',
        firstName: 'Jan',
        lastName: 'Kowalski',
        adr: false,
        ...REQUIRED_DRIVER_FIELDS,
      },
      [],
    );
    expect(out.loginSlug).toBe('jan.kowalski-3');
  });

  it('strips Polish diacritics in the slug', async () => {
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo([makeCarrier()]));
    const out = await svc.create(
      makeAuth('admin', 'a-1'),
      {
        carrierId: 'c-1',
        firstName: 'Łukasz',
        lastName: 'Żółć',
        adr: false,
        ...REQUIRED_DRIVER_FIELDS,
      },
      [],
    );
    expect(out.loginSlug).toBe('lukasz.zolc');
  });

  it('falls back to user.carrierProfile.id when przewoznik omits carrierId', async () => {
    const carrier = makeCarrier({ id: 'c-mine', userId: 'u-self' });
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo([carrier]));
    const out = await svc.create(
      makeAuth('przewoznik', 'u-self'),
      {
        firstName: 'Anna',
        lastName: 'Nowak',
        adr: false,
        ...REQUIRED_DRIVER_FIELDS,
      },
      [],
    );
    expect(out.carrierId).toBe('c-mine');
  });

  // docs/39 §2 bug B — the fake `list` stops at `limit + 1` rows like the
  // repository; the old `list({ limit: 200 }).find(...)` missed carrier #251.
  it('falls back to the own carrier even beyond the first 200 carriers (lookup by userId)', async () => {
    const others = Array.from({ length: 250 }, (_, i) =>
      makeCarrier({ id: `c-${i}`, userId: `u-${i}` }),
    );
    const carriersRepo = makeCarriersRepo([...others, makeCarrier({ id: 'c-old', userId: 'u-old' })]);
    const svc = buildSvc(makeDriversRepo(), carriersRepo);
    const out = await svc.create(
      makeAuth('przewoznik', 'u-old'),
      { firstName: 'Anna', lastName: 'Nowak', adr: false, ...REQUIRED_DRIVER_FIELDS },
      [],
    );
    expect(out.carrierId).toBe('c-old');
    expect(carriersRepo.findIdByUserId).toHaveBeenCalledWith('u-old');
    expect(carriersRepo.list).not.toHaveBeenCalled();
  });

  it('przewoznik without a live carrier omitting carrierId → 422 (unchanged)', async () => {
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo([makeCarrier({ id: 'c-mine', userId: 'u-self' })]));
    await expect(
      svc.create(
        makeAuth('przewoznik', 'u-nobody'),
        { firstName: 'Anna', lastName: 'Nowak', adr: false, ...REQUIRED_DRIVER_FIELDS },
        [],
      ),
    ).rejects.toThrow(
      new UnprocessableEntityException('Brak profilu przewoźnika dla bieżącego użytkownika'),
    );
  });

  it('admin without carrierId in body → 422', async () => {
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo());
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        {
          firstName: 'Anna',
          lastName: 'Nowak',
          adr: false,
          ...REQUIRED_DRIVER_FIELDS,
        },
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('opiekun writing on non-owned carrier → 403', async () => {
    const carrier = makeCarrier({ id: 'c-other', opiekunId: 'op-2' });
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo([carrier]));
    await expect(
      svc.create(
        makeAuth('opiekun', 'op-1'),
        {
          carrierId: 'c-other',
          firstName: 'Jan',
          lastName: 'Kowalski',
          adr: false,
          ...REQUIRED_DRIVER_FIELDS,
        },
        [],
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('przewoznik writing under another carrier → 403', async () => {
    const carrier = makeCarrier({ id: 'c-other', userId: 'u-other' });
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo([carrier]));
    await expect(
      svc.create(
        makeAuth('przewoznik', 'u-self'),
        {
          carrierId: 'c-other',
          firstName: 'Jan',
          lastName: 'Kowalski',
          adr: false,
          ...REQUIRED_DRIVER_FIELDS,
        },
        [],
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('getById 404 on missing', async () => {
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo());
    await expect(svc.getById(makeAuth('admin'), 'missing')).rejects.toThrow(NotFoundException);
  });

  it('softDelete is idempotent in the sense that re-fetching returns null', async () => {
    const d = makeDriver({ id: 'd-1', loginSlug: 'a.b' });
    const repo = makeDriversRepo([d]);
    const svc = buildSvc(repo, makeCarriersRepo());
    await svc.softDelete('d-1');
    expect(repo.softDelete).toHaveBeenCalledWith('d-1');
  });

  it('deactivate then reactivate cycles active', async () => {
    const d = makeDriver({ id: 'd-1', active: true });
    const svc = buildSvc(makeDriversRepo([d]), makeCarriersRepo());
    await svc.deactivate('d-1');
    await expect(svc.deactivate('d-1')).rejects.toThrow(ConflictException);
  });

  // ── ADR required-attachment rule ─────────────────────────

  it('create with adr=true and NO adr upload → 422 (no slug burned)', async () => {
    const driversRepo = makeDriversRepo();
    const svc = buildSvc(driversRepo, makeCarriersRepo([makeCarrier()]));
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        {
          carrierId: 'c-1',
          firstName: 'Jan',
          lastName: 'Kowalski',
          adr: true,
          ...REQUIRED_DRIVER_FIELDS,
        },
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    // Rule is checked before any DB write — the driver is never created.
    expect(driversRepo.create).not.toHaveBeenCalled();
  });

  it('create with adr=true AND an adr upload succeeds and persists the attachment', async () => {
    const attachmentsRepo = makeAttachmentsRepo();
    const storage = makeStorage();
    const svc = buildSvc(
      makeDriversRepo(),
      makeCarriersRepo([makeCarrier()]),
      attachmentsRepo,
      storage,
    );
    const out = await svc.create(
      makeAuth('admin', 'a-1'),
      {
        carrierId: 'c-1',
        firstName: 'Jan',
        lastName: 'Kowalski',
        adr: true,
        adrExpiresAt: '2028-05-31',
        ...REQUIRED_DRIVER_FIELDS,
      },
      [makeAdrUpload()],
    );
    expect(out.loginSlug).toBe('jan.kowalski');
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(attachmentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'adr',
        expiresAt: new Date('2028-05-31T00:00:00.000Z'),
        status: 'approved',
        uploadedById: 'a-1',
      }),
    );
  });

  it('an adr upload without adrExpiresAt → 422 DOCUMENT_EXPIRY_REQUIRED before any write', async () => {
    const storage = makeStorage();
    const driversRepo = makeDriversRepo();
    const svc = buildSvc(
      driversRepo,
      makeCarriersRepo([makeCarrier()]),
      makeAttachmentsRepo(),
      storage,
    );
    const err = await svc
      .create(
        makeAuth('admin', 'a-1'),
        { carrierId: 'c-1', firstName: 'Jan', lastName: 'Nowak', adr: true, ...REQUIRED_DRIVER_FIELDS },
        [makeAdrUpload()],
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(
      ((err as UnprocessableEntityException).getResponse() as { extensions?: { code?: string } })
        .extensions?.code,
    ).toBe('DOCUMENT_EXPIRY_REQUIRED');
    expect(storage.put).not.toHaveBeenCalled();
    expect(driversRepo.create).not.toHaveBeenCalled();
  });

  it('update toggling adr=true with no existing/new adr attachment → 422', async () => {
    const d = makeDriver({ id: 'd-1', adr: false, attachments: [] });
    const svc = buildSvc(makeDriversRepo([d]), makeCarriersRepo());
    await expect(
      svc.update('d-1', { adr: true }, []),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  // NOTE: the old advance-onboardingStatus side-effect tests were removed
  // alongside migration `20260519142043_drop_carrier_onboarding_status`.
  // Onboarding state is derived on read from the live `_count` of active
  // children — see `carriers.service.spec.ts`.

  // ── Hard-delete reference guard (409 DRIVER_HAS_REFERENCES) ──
  // `Delegation.driverId` is ON DELETE RESTRICT (incl. soft-deleted). Hard-delete
  // must refuse deterministically with a 409 instead of a bubbling P2003 → 500.

  it('hardDelete with referencing rows → 409 DRIVER_HAS_REFERENCES', async () => {
    const repo = makeDriversRepo([makeDriver({ id: 'd-1' })]);
    (repo.countReferencingRows as jest.Mock).mockResolvedValueOnce(3);
    const svc = buildSvc(repo, makeCarriersRepo());
    const err = await catchConflict(() => svc.hardDelete('d-1', 'reason'));
    expectReferencesCode(err, 'DRIVER_HAS_REFERENCES');
    expect(repo.hardDelete).not.toHaveBeenCalled();
  });

  it('hardDelete with ONLY soft-deleted referencing rows → still 409 (count uses INCLUDE_SOFT_DELETED)', async () => {
    const repo = makeDriversRepo([makeDriver({ id: 'd-1' })]);
    (repo.countReferencingRows as jest.Mock).mockResolvedValueOnce(1);
    const svc = buildSvc(repo, makeCarriersRepo());
    const err = await catchConflict(() => svc.hardDelete('d-1', 'reason'));
    expectReferencesCode(err, 'DRIVER_HAS_REFERENCES');
    expect(repo.hardDelete).not.toHaveBeenCalled();
  });

  it('hardDelete on an unreferenced driver succeeds (repo.hardDelete called)', async () => {
    const repo = makeDriversRepo([makeDriver({ id: 'd-1' })]);
    const svc = buildSvc(repo, makeCarriersRepo());
    await expect(svc.hardDelete('d-1', 'reason')).resolves.toBeUndefined();
    expect(repo.hardDelete).toHaveBeenCalledWith('d-1');
  });

  it('hardDelete translates a late repo P2003 into the same 409 (TOCTOU)', async () => {
    const repo = makeDriversRepo([makeDriver({ id: 'd-1' })]);
    (repo.hardDelete as jest.Mock).mockRejectedValueOnce(makeP2003());
    const svc = buildSvc(repo, makeCarriersRepo());
    const err = await catchConflict(() => svc.hardDelete('d-1', 'reason'));
    expectReferencesCode(err, 'DRIVER_HAS_REFERENCES');
  });

  it('hardDelete on a missing driver → 404', async () => {
    const svc = buildSvc(makeDriversRepo(), makeCarriersRepo());
    await expect(svc.hardDelete('missing', 'reason')).rejects.toThrow(
      NotFoundException,
    );
  });
});

// ── Repository-level proof that the reference count passes the escape hatch ──
// A soft-deleted delegation is hidden from the soft-delete extension's read
// filter but STILL physically blocks the RESTRICT FK, so the count MUST opt in
// via `[INCLUDE_SOFT_DELETED]`.
describe('DriversRepository.countReferencingRows', () => {
  it('counts delegations by driverId and passes INCLUDE_SOFT_DELETED', async () => {
    const delegationCount = jest.fn(async (_args: unknown) => 4);
    const prisma = {
      tx: { delegation: { count: delegationCount } },
    } as unknown as PrismaService;
    const repo = new DriversRepository(prisma);

    const total = await repo.countReferencingRows('d-1');

    expect(total).toBe(4);
    const arg = delegationCount.mock.calls[0]?.[0] as Record<
      string | symbol,
      unknown
    >;
    expect(arg.where).toEqual({ driverId: 'd-1' });
    expect(arg[INCLUDE_SOFT_DELETED]).toBe(true);
  });
});

// docs/30 §3 rows 2, 13 — staff edit the expiry of an existing świadectwo ADR.
describe('DriversService.updateAttachmentExpiry', () => {
  function withAttachment(driverId: string) {
    const row = {
      id: 'att-9',
      driverId,
      category: 'adr' as const,
      storageKey: `drivers/${driverId}/adr/9.pdf`,
      fileName: 'adr.pdf',
      mimeType: 'application/pdf',
      size: 1,
      uploadedById: null,
      uploadedBy: null,
      expiresAt: null,
      status: 'approved' as const,
      reviewedAt: null,
      rejectReason: null,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };
    const repo = {
      ...makeAttachmentsRepo(),
      findById: jest.fn(async () => row),
      updateExpiry: jest.fn(async (_id: string, expiresAt: Date | null) => ({ ...row, expiresAt })),
    } as unknown as DriverAttachmentsRepository;
    return { repo, row };
  }

  it('sets the date and returns the lifecycle fields', async () => {
    const { repo } = withAttachment('d-1');
    const svc = buildSvc(makeDriversRepo([makeDriver({ id: 'd-1' })]), makeCarriersRepo(), repo);
    const out = await svc.updateAttachmentExpiry('d-1', 'att-9', '2028-02-29');
    expect(out).toMatchObject({ id: 'att-9', expiresAt: '2028-02-29', status: 'approved' });
  });

  it('refuses null (the category requires a date) and a file of another driver', async () => {
    const own = withAttachment('d-1');
    const svc = buildSvc(makeDriversRepo([makeDriver({ id: 'd-1' })]), makeCarriersRepo(), own.repo);
    await expect(svc.updateAttachmentExpiry('d-1', 'att-9', null)).rejects.toThrow(
      UnprocessableEntityException,
    );

    const foreign = withAttachment('d-other');
    const svc2 = buildSvc(
      makeDriversRepo([makeDriver({ id: 'd-1' })]),
      makeCarriersRepo(),
      foreign.repo,
    );
    await expect(svc2.updateAttachmentExpiry('d-1', 'att-9', '2028-01-01')).rejects.toThrow(
      NotFoundException,
    );
  });
});

// ── removeAttachmentIds needs carrier_documents.delete (admin and the carrier's opiekun since 2026-11-12) ──

describe('DriversService.update — removeAttachmentIds (carrier_documents.delete: admin + opiekun, 2026-11-12)', () => {
  const ATT = 'att-old';

  function attachmentRow(): DriverAttachmentRow {
    return {
      id: ATT,
      driverId: 'd-1',
      category: 'adr',
      storageKey: 'drivers/d-1/adr/old.pdf',
      fileName: 'old.pdf',
      mimeType: 'application/pdf',
      size: 1,
      uploadedById: null,
      uploadedBy: null,
      expiresAt: new Date('2027-01-31T00:00:00.000Z'),
      status: 'approved',
      reviewedAt: null,
      rejectReason: null,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };
  }

  function setup() {
    const driversRepo = makeDriversRepo([makeDriver({ id: 'd-1' })]);
    const attachmentsRepo = makeAttachmentsRepo();
    (attachmentsRepo.findById as jest.Mock).mockImplementation(async (id: string) =>
      id === ATT ? attachmentRow() : null,
    );
    const storage = makeStorage();
    const svc = buildSvc(driversRepo, makeCarriersRepo([makeCarrier()]), attachmentsRepo, storage);
    return { svc, driversRepo, attachmentsRepo, storage };
  }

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

  it('an opiekun with carrier_documents.delete revoked (B6) → 403 before anything is read or written', async () => {
    const { svc, driversRepo, attachmentsRepo, storage } = setup();

    await expectRemoveForbidden(() =>
      svc.update(
        'd-1',
        { notes: 'zmiana', removeAttachmentIds: [ATT], adrExpiresAt: '2029-01-31' },
        [makeAdrUpload()],
        withoutPermission(makeAuth('opiekun', 'op-3'), 'carrier_documents.delete'),
      ),
    );

    expect(driversRepo.findById).not.toHaveBeenCalled();
    expect(attachmentsRepo.findById).not.toHaveBeenCalled();
    expect(driversRepo.update).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(attachmentsRepo.create).not.toHaveBeenCalled();
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('an unknown id from a non-holder is the same 403, never a 404', async () => {
    const { svc, attachmentsRepo } = setup();

    await expectRemoveForbidden(() =>
      svc.update(
        'd-1',
        { removeAttachmentIds: ['att-missing'] },
        [],
        withoutPermission(makeAuth('opiekun'), 'carrier_documents.delete'),
      ),
    );
    expect(attachmentsRepo.findById).not.toHaveBeenCalled();
  });

  it('reads the permission, not the role: an admin without it is refused; no actor fails closed', async () => {
    const { svc, attachmentsRepo } = setup();

    await expectRemoveForbidden(() =>
      svc.update(
        'd-1',
        { removeAttachmentIds: [ATT] },
        [],
        withoutPermission(makeAuth('admin'), 'carrier_documents.delete'),
      ),
    );
    await expectRemoveForbidden(() => svc.update('d-1', { removeAttachmentIds: [ATT] }, []));
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('opiekun adding a new file with an empty removal list still works', async () => {
    const { svc, attachmentsRepo } = setup();

    await expect(
      svc.update(
        'd-1',
        { removeAttachmentIds: [], adrExpiresAt: '2029-01-31' },
        [makeAdrUpload()],
        makeAuth('opiekun', 'op-3'),
      ),
    ).resolves.toMatchObject({ id: 'd-1' });
    expect(attachmentsRepo.create).toHaveBeenCalledTimes(1);
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('opiekun (holder since 2026-11-12) removes and adds a new file — old row soft-deleted, new one stored, object kept', async () => {
    const { svc, driversRepo, attachmentsRepo, storage } = setup();

    await expect(
      svc.update(
        'd-1',
        { notes: 'zmiana', removeAttachmentIds: [ATT], adrExpiresAt: '2029-01-31' },
        [makeAdrUpload()],
        makeAuth('opiekun', 'op-3'),
      ),
    ).resolves.toMatchObject({ id: 'd-1' });
    expect(driversRepo.update).toHaveBeenCalledWith('d-1', expect.objectContaining({ notes: 'zmiana' }));
    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith(ATT);
    expect(attachmentsRepo.create).toHaveBeenCalledTimes(1);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('admin (holder) removes — row soft-deleted, storage object kept (decision 2026-11-04)', async () => {
    const { svc, attachmentsRepo, storage } = setup();

    await expect(
      svc.update('d-1', { removeAttachmentIds: [ATT] }, [], makeAuth('admin')),
    ).resolves.toMatchObject({ id: 'd-1' });
    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith(ATT);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('deleteAttachment (the standalone DELETE) — row soft-deleted, storage object kept (decision 2026-11-04)', async () => {
    const { svc, attachmentsRepo, storage } = setup();

    await svc.deleteAttachment('d-1', ATT);

    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith(ATT);
    expect(storage.delete).not.toHaveBeenCalled();
  });
});

// ── «Do uzupełnienia» (docs/36 §3.1 p. 11, decisions 9, 11, 13, 15) ──

describe('DriversService — pendingFields', () => {
  /** An imported driver: all four pendable keys hold placeholders. */
  function imported(overrides: Partial<DriverRow> = {}): DriverRow {
    return makeDriver({
      id: 'd-1',
      phone: '',
      idDocumentNumber: '',
      nationality: 'OTHER',
      languages: [],
      pendingFields: ['phone', 'idDocumentNumber', 'nationality', 'languages'],
      ...overrides,
    });
  }

  function setup(rows: DriverRow[] = [imported()]) {
    const driversRepo = makeDriversRepo(rows);
    const svc = buildSvc(driversRepo, makeCarriersRepo([makeCarrier()]));
    const controller = new DriversController(svc, fakeDataFillMode());
    return { svc, driversRepo, controller };
  }

  function patchOf(repo: DriversRepository): Record<string, unknown> {
    const calls = (repo.update as jest.Mock).mock.calls;
    return calls[calls.length - 1]?.[1] as Record<string, unknown>;
  }

  it('a JSON PATCH clears the keys it fills, in the same UPDATE as the values', async () => {
    const { svc, driversRepo } = setup();
    const out = await svc.update(
      'd-1',
      { phone: '+48 600 100 200', idDocumentNumber: 'DL-123', languages: ['PL'] },
      [],
      makeAuth('opiekun', 'op-fixture'),
    );
    expect(patchOf(driversRepo)).toEqual({
      phone: '+48 600 100 200',
      idDocumentNumber: 'DL-123',
      languages: ['PL'],
      pendingFields: ['nationality'],
    });
    expect(out.pendingFields).toEqual(['nationality']);
  });

  it('nationality clears by presence — OTHER is a real answer too', async () => {
    const { svc, driversRepo } = setup([
      imported({ languages: ['PL'], pendingFields: ['nationality'] }),
    ]);
    const out = await svc.update('d-1', { nationality: 'OTHER' }, [], makeAuth('admin'));
    expect(patchOf(driversRepo)).toMatchObject({ pendingFields: [] });
    expect(out.pendingFields).toEqual([]);
  });

  it('partial save (decision 9): only the phone — languages stays pending, no 422 for the empty list', async () => {
    const { svc, driversRepo } = setup();
    const out = await svc.update('d-1', { phone: '+48 600' }, [], makeAuth('admin'));
    expect(patchOf(driversRepo)).toEqual({
      phone: '+48 600',
      pendingFields: ['idDocumentNumber', 'nationality', 'languages'],
    });
    expect(out.pendingFields).toEqual(['idDocumentNumber', 'nationality', 'languages']);
  });

  it('the languages ≥1 rule still holds on a driver whose languages are NOT pending', async () => {
    const { svc, driversRepo } = setup([makeDriver({ id: 'd-1', languages: [] })]);
    await expect(
      svc.update('d-1', { notes: 'x' }, [], makeAuth('admin')),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(driversRepo.update).not.toHaveBeenCalled();
  });

  it('a save that clears nothing leaves pendingFields out of the UPDATE', async () => {
    const { svc, driversRepo } = setup();
    await svc.update('d-1', { notes: 'bez zmian w brakach' }, [], makeAuth('admin'));
    expect(patchOf(driversRepo)).toEqual({ notes: 'bez zmian w brakach' });
  });

  it('a complete driver is never written a pendingFields', async () => {
    const { svc, driversRepo } = setup([makeDriver({ id: 'd-1' })]);
    await svc.update('d-1', { phone: '+48 601' }, [], makeAuth('admin'));
    expect(patchOf(driversRepo)).toEqual({ phone: '+48 601' });
  });

  it('multipart: the coerced JSON-array / string parts clear like their JSON twins', async () => {
    const { controller, driversRepo } = setup();
    const out = await controller.update(
      makeAuth('admin'),
      'd-1',
      { languages: '["PL","DE"]', nationality: 'UA', idDocumentNumber: 'DL-9' },
      {},
    );
    expect(patchOf(driversRepo)).toEqual({
      languages: ['PL', 'DE'],
      nationality: 'UA',
      idDocumentNumber: 'DL-9',
      pendingFields: ['phone'],
    });
    expect(out.pendingFields).toEqual(['phone']);
  });

  it('multipart: an empty part is «not sent» and clears nothing', async () => {
    const { controller, driversRepo } = setup();
    await controller.update(makeAuth('admin'), 'd-1', { phone: '', notes: 'n' }, {});
    expect(patchOf(driversRepo)).toEqual({ notes: 'n' });
  });

  it('decision 11: a przewoźnik sees no marks on list and detail; staff do', async () => {
    const { svc } = setup();
    const carrier = makeAuth('przewoznik', 'u-c-1');
    const list = await svc.list(carrier, { limit: 50 });
    expect(list.items.map((d) => d.pendingFields)).toEqual([[]]);
    expect((await svc.getById(carrier, 'd-1')).pendingFields).toEqual([]);
    expect((await svc.getById(makeAuth('opiekun', 'op-fixture'), 'd-1')).pendingFields).toEqual([
      'phone',
      'idDocumentNumber',
      'nationality',
      'languages',
    ]);
    const staffList = await svc.list(makeAuth('admin'), { limit: 50 });
    expect(staffList.items[0]?.pendingFields).toHaveLength(4);
  });
});

// ── opiekun scope reads every owned carrier, not a capped page (docs/39 stage 0) ──

describe('DriversService — opiekun scope', () => {
  const carriers = Array.from({ length: 250 }, (_, i) =>
    makeCarrier({ id: `c-${i}`, userId: `u-${i}`, login: `l${i}`, opiekunId: 'op-1' }),
  );

  it('an opiekun with more than 200 carriers can narrow to the oldest one', async () => {
    const driversRepo = makeDriversRepo([makeDriver({ id: 'd-old', carrierId: 'c-249' })]);
    const carriersRepo = makeCarriersRepo(carriers);
    const svc = buildSvc(driversRepo, carriersRepo);
    const out = await svc.list(makeAuth('opiekun', 'op-1'), { limit: 50, carrierId: 'c-249' });
    expect(out.items.map((d) => d.id)).toEqual(['d-old']);
    expect(carriersRepo.listIdsForOpiekun).toHaveBeenCalledWith('op-1');
    expect(carriersRepo.list).not.toHaveBeenCalled();
  });

  it('a carrier of another opiekun is still 403', async () => {
    const svc = buildSvc(
      makeDriversRepo([]),
      makeCarriersRepo([...carriers, makeCarrier({ id: 'c-x', userId: 'u-x', opiekunId: 'op-2' })]),
    );
    await expect(
      svc.list(makeAuth('opiekun', 'op-1'), { limit: 50, carrierId: 'c-x' }),
    ).rejects.toThrow(ForbiddenException);
  });
});

// ── Decision 15 — licence expiry left NULL by the import is pendable ──

describe('DriversService — pending licenseExpiry (docs/36 decision 15)', () => {
  /** An imported driver without a licence expiry (NULL + mark) and a placeholder phone. */
  function importedNoLicence(overrides: Partial<DriverRow> = {}): DriverRow {
    return makeDriver({
      id: 'd-1',
      phone: '',
      licenseExpiry: null,
      pendingFields: ['phone', 'licenseExpiry'],
      ...overrides,
    });
  }

  function setup(rows: DriverRow[] = [importedNoLicence()]) {
    const driversRepo = makeDriversRepo(rows);
    const svc = buildSvc(driversRepo, makeCarriersRepo([makeCarrier()]));
    const controller = new DriversController(svc, fakeDataFillMode());
    return { svc, driversRepo, controller };
  }

  function patchOf(repo: DriversRepository): Record<string, unknown> {
    const calls = (repo.update as jest.Mock).mock.calls;
    return calls[calls.length - 1]?.[1] as Record<string, unknown>;
  }

  it('a JSON PATCH with a date clears the mark, in the same UPDATE as the date', async () => {
    const { svc, driversRepo } = setup();
    const out = await svc.update(
      'd-1',
      { licenseExpiry: '2027-03-31' },
      [],
      makeAuth('opiekun', 'op-fixture'),
    );
    expect(patchOf(driversRepo)).toEqual({
      licenseExpiry: new Date('2027-03-31'),
      pendingFields: ['phone'],
    });
    expect(out.pendingFields).toEqual(['phone']);
  });

  it('partial save (decision 9): no date in the PATCH — no rule demands it, the mark stays', async () => {
    const { svc, driversRepo } = setup();
    const out = await svc.update('d-1', { phone: '+48 600 100 200' }, [], makeAuth('admin'));
    expect(patchOf(driversRepo)).toEqual({
      phone: '+48 600 100 200',
      pendingFields: ['licenseExpiry'],
    });
    expect(out.licenseExpiry).toBeNull();
    expect(out.pendingFields).toEqual(['licenseExpiry']);
  });

  it('a NULL licenseExpiry without the mark does not block a save either (no post-patch rule)', async () => {
    const { svc, driversRepo } = setup([makeDriver({ id: 'd-1', licenseExpiry: null })]);
    await svc.update('d-1', { notes: 'x' }, [], makeAuth('admin'));
    expect(patchOf(driversRepo)).toEqual({ notes: 'x' });
  });

  it('multipart: a date part clears; an empty part is «not sent» and clears nothing', async () => {
    const { controller, driversRepo } = setup();
    const out = await controller.update(
      makeAuth('admin'),
      'd-1',
      { licenseExpiry: '2028-01-15', phone: '' },
      {},
    );
    expect(patchOf(driversRepo)).toEqual({
      licenseExpiry: new Date('2028-01-15'),
      pendingFields: ['phone'],
    });
    expect(out.pendingFields).toEqual(['phone']);

    await controller.update(makeAuth('admin'), 'd-1', { licenseExpiry: '', notes: 'n' }, {});
    expect(patchOf(driversRepo)).toEqual({ notes: 'n' });
  });

  it('decision 11: the mark is staff-only', async () => {
    const { svc } = setup();
    expect((await svc.getById(makeAuth('przewoznik', 'u-c-1'), 'd-1')).pendingFields).toEqual([]);
    expect((await svc.getById(makeAuth('opiekun', 'op-fixture'), 'd-1')).pendingFields).toEqual([
      'phone',
      'licenseExpiry',
    ]);
  });
});

// ─── docs/37 — «Tryb uzupełniania danych» ───────────────────

describe('DriversService — data-fill mode (docs/37 §4.4–4.7)', () => {
  const ADMIN = makeAuth('admin');
  const ADR = {
    id: 'att-adr',
    driverId: 'd-1',
    category: 'adr' as const,
    storageKey: 'drivers/d-1/adr/1.pdf',
    fileName: 'adr.pdf',
    mimeType: 'application/pdf',
    size: 1024,
    uploadedById: 'u-actor',
    uploadedBy: null,
    expiresAt: new Date('2028-01-01T00:00:00.000Z'),
    status: 'approved' as const,
    reviewedAt: null,
    rejectReason: null,
    createdAt: NOW,
  };

  function setup(rows: DriverRow[] = []) {
    const driversRepo = makeDriversRepo(rows);
    const attachmentsRepo = makeAttachmentsRepo();
    const svc = buildSvc(driversRepo, makeCarriersRepo([makeCarrier()]), attachmentsRepo);
    return { svc, driversRepo, attachmentsRepo };
  }

  function minimal(overrides: Record<string, unknown> = {}) {
    return {
      carrierId: 'c-1',
      firstName: 'Anna',
      lastName: 'Nowak',
      adr: false,
      ...overrides,
    } as Parameters<DriversService['createInFillMode']>[1];
  }

  function createArgs(repo: DriversRepository): Record<string, unknown> {
    return (repo.create as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
  }

  function writtenMarks(repo: DriversRepository): unknown[] {
    return (repo.update as jest.Mock).mock.calls
      .map((call) => (call[1] as Record<string, unknown>).pendingFields)
      .filter((v) => v !== undefined);
  }

  describe('createInFillMode', () => {
    it('empty fields → the docs/36 placeholders (\'\', OTHER, [], NULL) + marks', async () => {
      const { svc, driversRepo } = setup();
      await svc.createInFillMode(ADMIN, minimal(), []);
      expect(createArgs(driversRepo)).toMatchObject({
        phone: '',
        idDocumentNumber: '',
        nationality: 'OTHER',
        languages: [],
        licenseExpiry: null,
        pendingFields: ['phone', 'idDocumentNumber', 'nationality', 'languages', 'licenseExpiry'],
      });
    });

    it('adr without the świadectwo file part → mark `adrCertificateFile` (no 422); with it → no mark', async () => {
      const a = setup();
      await a.svc.createInFillMode(ADMIN, minimal({ ...REQUIRED_DRIVER_FIELDS, adr: true, adrClasses: ['3'] }), []);
      expect(createArgs(a.driversRepo).pendingFields).toEqual(['adrCertificateFile']);
      const b = setup();
      await b.svc.createInFillMode(
        ADMIN,
        minimal({ ...REQUIRED_DRIVER_FIELDS, adr: true, adrClasses: ['3'], adrExpiresAt: '2028-01-01' }),
        [makeAdrUpload()],
      );
      expect(createArgs(b.driversRepo).pendingFields).toEqual([]);
    });

    it('carrierId stays required from staff (422), as in strict', async () => {
      const { svc, driversRepo } = setup();
      await expect(
        svc.createInFillMode(ADMIN, minimal({ carrierId: undefined }), []),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(driversRepo.create).not.toHaveBeenCalled();
    });

    it('the strict create is unchanged: adr without the file is a 422', async () => {
      const { svc, driversRepo } = setup();
      await expect(
        svc.create(
          ADMIN,
          { carrierId: 'c-1', firstName: 'Anna', lastName: 'Nowak', ...REQUIRED_DRIVER_FIELDS, adr: true, adrClasses: ['3'] },
          [],
        ),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(driversRepo.create).not.toHaveBeenCalled();
    });
  });

  describe('PATCH tolerance by mark (§4.7)', () => {
    it('adr without the świadectwo saves while `adrCertificateFile` stands', async () => {
      const { svc } = setup([makeDriver({ adr: true, adrClasses: ['3'], pendingFields: ['adrCertificateFile'] })]);
      const dto = await svc.update('d-1', { notes: 'x' }, [], ADMIN);
      expect(dto.pendingFields).toEqual(['adrCertificateFile']);
    });

    it('without the mark it is the usual 422', async () => {
      const { svc } = setup([makeDriver({ adr: true, adrClasses: ['3'] })]);
      await expect(svc.update('d-1', { notes: 'x' }, [], ADMIN)).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
    });
  });

  describe('clearing by state (§4.6)', () => {
    it('PATCH (JSON) adr=false drops `adrCertificateFile`; other marks stay', async () => {
      const { svc, driversRepo } = setup([
        makeDriver({ adr: true, adrClasses: ['3'], pendingFields: ['phone', 'adrCertificateFile'] }),
      ]);
      const dto = await svc.update('d-1', { adr: false }, [], ADMIN);
      expect(dto.pendingFields).toEqual(['phone']);
      expect(writtenMarks(driversRepo)).toContainEqual(['phone']);
    });

    it('PATCH (multipart) adr part «false» drops it too', async () => {
      const { svc } = setup([
        makeDriver({ adr: true, adrClasses: ['3'], pendingFields: ['adrCertificateFile'] }),
      ]);
      const controller = new DriversController(svc, fakeDataFillMode());
      const dto = await controller.update(ADMIN, 'd-1', { adr: 'false' }, {});
      expect(dto.pendingFields).toEqual([]);
    });

    it('PATCH with the świadectwo upload: the approved file drops the mark', async () => {
      const before = makeDriver({ adr: true, adrClasses: ['3'], pendingFields: ['adrCertificateFile'] });
      const { svc, driversRepo, attachmentsRepo } = setup([before]);
      (driversRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        attachments: (attachmentsRepo.create as jest.Mock).mock.calls.length > 0 ? [ADR] : [],
      }));
      const dto = await svc.update('d-1', { adrExpiresAt: '2028-01-01' }, [makeAdrUpload()], ADMIN);
      expect(dto.pendingFields).toEqual([]);
    });

    it.each([
      ['an approved (staff) upload drops the mark', 'approved' as const, [[]]],
      ['a pending (carrier) upload keeps it', 'pending' as const, []],
    ])('attachment upload («Dokumenty» tab): %s', async (_label, status, expected) => {
      const before = makeDriver({ adr: true, adrClasses: ['3'], pendingFields: ['adrCertificateFile'] });
      const { svc, driversRepo, attachmentsRepo } = setup([before]);
      (driversRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        attachments:
          (attachmentsRepo.create as jest.Mock).mock.calls.length > 0 ? [{ ...ADR, status }] : [],
      }));
      await svc.attachFile('d-1', 'adr', makeAdrUpload().file, {
        status,
        uploadedById: 'u-actor',
        expiresAt: new Date('2028-01-01T00:00:00.000Z'),
      });
      expect(writtenMarks(driversRepo)).toEqual(expected);
    });

    it('attachment delete keeps the mark', async () => {
      const { svc, driversRepo, attachmentsRepo } = setup([
        makeDriver({ adr: true, adrClasses: ['3'], pendingFields: ['adrCertificateFile'] }),
      ]);
      (attachmentsRepo.findById as jest.Mock).mockResolvedValue({ ...ADR, status: 'pending' });
      await svc.deleteAttachment('d-1', 'att-adr');
      expect(writtenMarks(driversRepo)).toEqual([]);
    });
  });

  // docs/37 §5.2 decision 13 — the DELETE route does not refuse the last
  // approved świadectwo ADR while `adr` stays on; the driver gets the mark.
  describe('attachment delete of the świadectwo ADR (decision 13)', () => {
    function deleting(opts: { adr: boolean; remaining: DriverRow['attachments']; pendingFields?: string[] }) {
      const before = makeDriver({
        adr: opts.adr,
        adrClasses: opts.adr ? ['3'] : [],
        pendingFields: opts.pendingFields ?? ['phone'],
      });
      const built = setup([before]);
      (built.attachmentsRepo.findById as jest.Mock).mockResolvedValue(ADR);
      (built.driversRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        attachments:
          (built.attachmentsRepo.softDelete as jest.Mock).mock.calls.length > 0
            ? opts.remaining
            : [ADR, ...opts.remaining],
      }));
      return built;
    }

    it('the last approved świadectwo while adr stays → `adrCertificateFile` ADDED, noted on the audit row', async () => {
      const { svc, driversRepo } = deleting({ adr: true, remaining: [] });
      const store: AuditContextStore = { actor: { userId: ADMIN.sub, userRole: 'admin' }, ipAddress: null };
      await AuditContext.run(store, () => svc.deleteAttachment('d-1', 'att-adr'));
      expect(writtenMarks(driversRepo)).toEqual([['phone', 'adrCertificateFile']]);
      expect(store.metadata).toEqual({
        pendingMarksAdded: {
          entity: 'driver',
          id: 'd-1',
          keys: ['adrCertificateFile'],
          pendingFields: ['phone', 'adrCertificateFile'],
        },
      });
    });

    it('another approved świadectwo remains → nothing written', async () => {
      const { svc, driversRepo } = deleting({ adr: true, remaining: [{ ...ADR, id: 'att-adr-2' }] });
      await svc.deleteAttachment('d-1', 'att-adr');
      expect(writtenMarks(driversRepo)).toEqual([]);
    });

    it('adr off → nothing written', async () => {
      const { svc, driversRepo } = deleting({ adr: false, remaining: [] });
      await svc.deleteAttachment('d-1', 'att-adr');
      expect(writtenMarks(driversRepo)).toEqual([]);
    });
  });

  it('departureBlocked = any mark on the FULL list; the carrier keeps the flag, not the keys (docs/37 decisions 7, 12)', async () => {
    const { svc } = setup([makeDriver({ pendingFields: ['licenseExpiry'] })]);
    expect(await svc.getById(ADMIN, 'd-1')).toMatchObject({
      pendingFields: ['licenseExpiry'],
      departureBlocked: true,
    });
    expect(await svc.getById(makeAuth('przewoznik'), 'd-1')).toMatchObject({
      pendingFields: [],
      departureBlocked: true,
    });
    expect(svc.toDto(makeDriver({ pendingFields: [] }))).toMatchObject({ departureBlocked: false });
  });
});
