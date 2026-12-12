import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { ATTACHMENT_REMOVE_FORBIDDEN, CARRIER_OWNED_FIELD_FORBIDDEN } from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarrierRow } from '../carriers/carriers.repository';
import { CarriersRepository } from '../carriers/carriers.repository';
import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';
import { StorageService } from '../storage/storage.service';
import {
  TrailerTypesRepository,
  type TrailerTypeRow,
} from '../trailer-types/trailer-types.repository';
import type { CategorizedUpload } from './attachment-validation';
import {
  TrailerAttachmentsRepository,
  type TrailerAttachmentRow,
} from './trailer-attachments.repository';
import { TrailersRepository, type TrailerRow } from './trailers.repository';
import { TrailersController } from './trailers.controller';
import { TrailersService } from './trailers.service';
import { makeAuthUser, withoutPermission } from '../../common/testing/make-auth-user';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';
import { AuditContext, type AuditContextStore } from '../../common/audit/audit-context';

const NOW = new Date('2026-05-01T10:00:00.000Z');

function makeTrailer(overrides: Partial<TrailerRow> = {}): TrailerRow {
  return {
    pendingFields: [],
    id: 't-1',
    carrierId: 'c-1',
    plateNumber: 'NA0001',
    active: true,
    trailerTypeId: 'tt-fixture',
    trailerType: {
      id: 'tt-fixture',
      name: 'Firanka',
      shortCode: null,
      active: true,
    },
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
    carrier: { id: 'c-1', login: 'pwz1', name: null },
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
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

function makeType(overrides: Partial<TrailerTypeRow> = {}): TrailerTypeRow {
  return {
    id: 'tt-1',
    name: 'Firanka',
    shortCode: null,
    description: null,
    active: true,
    createdAt: NOW,
    updatedAt: NOW,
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

function makeTrailersRepo(seed: TrailerRow[] = []): TrailersRepository {
  const rows = new Map<string, TrailerRow>();
  for (const r of seed) rows.set(r.id, r);
  return {
    findById: jest.fn(async (id: string) => rows.get(id) ?? null),
    list: jest.fn(async (filters: { limit: number; carrierId?: string }) => {
      let arr = [...rows.values()];
      if (filters.carrierId)
        arr = arr.filter((r) => r.carrierId === filters.carrierId);
      return arr.slice(0, filters.limit + 1);
    }),
    create: jest.fn(async (data) => {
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
      const trailerTypeId = data.trailerTypeId ?? 'tt-fixture';
      const row = makeTrailer({
        id: `t-${rows.size + 1}`,
        carrierId: data.carrierId,
        plateNumber: data.plateNumber,
        certXl: data.certXl ?? null,
        certXlValid: data.certXlValid ?? null,
        trailerTypeId,
        trailerType: {
          id: trailerTypeId,
          name: 'Firanka',
          shortCode: null,
          active: true,
        },
      });
      rows.set(row.id, row);
      return row;
    }),
    update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
      const cur = rows.get(id);
      if (!cur) throw new Error('not found');
      const next = { ...cur, ...(patch as Partial<TrailerRow>) };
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
    // The conditional «nieważny» → «ważny» UPDATE (2026-11-23).
    markCertXlValid: jest.fn(async (id: string) => {
      const cur = rows.get(id);
      if (!cur || cur.certXl !== true || cur.certXlValid !== false) return false;
      rows.set(id, { ...cur, certXlValid: true });
      return true;
    }),
    transaction: jest.fn(async <T>(fn: () => Promise<T>) => fn()),
  } as unknown as TrailersRepository;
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

function makeTypesRepo(seed: TrailerTypeRow[] = []): TrailerTypesRepository {
  const map = new Map<string, TrailerTypeRow>();
  for (const t of seed) map.set(t.id, t);
  return {
    findById: jest.fn(async (id: string) => map.get(id) ?? null),
  } as unknown as TrailerTypesRepository;
}

function makeAttachmentsRepo(): TrailerAttachmentsRepository {
  return {
    listByTrailer: jest.fn(async () => []),
    findById: jest.fn(async () => null),
    create: jest.fn(
      async (input: {
        trailerId: string;
        expiresAt?: Date | null;
        status?: string;
        uploadedById?: string | null;
      }) => ({
        id: 'att-new',
        trailerId: input.trailerId,
        category: 'cert_xl',
        storageKey: 'trailers/x/cert_xl/f.pdf',
        fileName: 'cert.pdf',
        mimeType: 'application/pdf',
        size: 1,
        uploadedById: input.uploadedById ?? null,
        uploadedBy: null,
        expiresAt: input.expiresAt ?? null,
        status: input.status ?? 'approved',
        reviewedAt: null,
        rejectReason: null,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      }),
    ),
    updateExpiry: jest.fn(async () => undefined),
    softDelete: jest.fn(async () => undefined),
    hardDelete: jest.fn(async () => undefined),
  } as unknown as TrailerAttachmentsRepository;
}

function makeStorage(): StorageService {
  return {
    put: jest.fn(async () => undefined),
    delete: jest.fn(async () => undefined),
    getObject: jest.fn(async () => ({
      body: undefined,
      contentType: 'application/pdf',
      contentLength: 1,
    })),
  } as unknown as StorageService;
}

/** Builds a service with the two storage-side deps stubbed. */
function build(
  trailersRepo: TrailersRepository,
  carriersRepo: CarriersRepository,
  typesRepo: TrailerTypesRepository,
  attachmentsRepo: TrailerAttachmentsRepository = makeAttachmentsRepo(),
  storage: StorageService = makeStorage(),
): TrailersService {
  return new TrailersService(
    trailersRepo,
    carriersRepo,
    typesRepo,
    attachmentsRepo,
    storage,
  );
}

/** A valid in-memory cert_xl (PDF) upload. */
function makeCertXlUpload(): CategorizedUpload {
  return {
    category: 'cert_xl',
    file: {
      fieldname: 'certXl',
      originalname: 'cert.pdf',
      mimetype: 'application/pdf',
      size: 2048,
      buffer: Buffer.from('pdf'),
    },
  };
}

/** Base create dto — sideClearance (metres) is REQUIRED. */
function createDto(overrides: Record<string, unknown> = {}) {
  return {
    carrierId: 'c-1',
    plateNumber: 'NA0002',
    trailerTypeId: 'tt-1',
    sideClearance: 0.6,
    ...overrides,
  } as Parameters<TrailersService['create']>[1];
}

describe('TrailersService', () => {
  it('admin creates trailer with valid active trailerTypeId', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    const out = await svc.create(makeAuth('admin', 'a-1'), createDto(), []);
    expect(out.plateNumber).toBe('NA0002');
    expect(out.trailerTypeId).toBe('tt-1');
  });

  it('rejects creation with inactive trailerTypeId (422)', async () => {
    const t = makeType({ id: 'tt-1', active: false });
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    await expect(
      svc.create(makeAuth('admin', 'a-1'), createDto(), []),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects creation with missing trailerTypeId (422)', async () => {
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo(),
    );
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ trailerTypeId: 'tt-missing' }),
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('translates duplicate (carrierId, plateNumber) into 409', async () => {
    const dup = makeTrailer({ carrierId: 'c-1', plateNumber: 'NA0001' });
    const t = makeType({ id: 'tt-1', active: true });
    const svc = build(
      makeTrailersRepo([dup]),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    await expect(
      svc.create(makeAuth('admin', 'a-1'), createDto({ plateNumber: 'NA0001' }), []),
    ).rejects.toThrow(ConflictException);
  });

  it('opiekun cannot create on non-owned carrier (403)', async () => {
    const carrier = makeCarrier({ id: 'c-other', opiekunId: 'op-2' });
    const t = makeType({ id: 'tt-1', active: true });
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([carrier]),
      makeTypesRepo([t]),
    );
    await expect(
      svc.create(
        makeAuth('opiekun', 'op-1'),
        createDto({ carrierId: 'c-other', plateNumber: 'NA0009' }),
        [],
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('getById 404 on missing trailer', async () => {
    const svc = build(makeTrailersRepo(), makeCarriersRepo(), makeTypesRepo());
    await expect(svc.getById(makeAuth('admin'), 'missing')).rejects.toThrow(NotFoundException);
  });

  // ── cert_xl required-attachment rule ──────────────────────

  it.each([true, false])('certXl=true (certXlValid %s) without a cert_xl upload → 422 — the scan is required for both «Jest»', async (certXlValid) => {
    const t = makeType({ id: 'tt-1', active: true });
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    const err = await svc
      .create(makeAuth('admin', 'a-1'), createDto({ certXl: true, certXlValid }), [])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      violations: ['Wymagany skan certyfikatu XL (PDF) gdy certXl=true'],
    });
  });

  it('certXl=true WITH a cert_xl PDF upload succeeds — the file has no date (2026-11-23)', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const attachmentsRepo = makeAttachmentsRepo();
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
      attachmentsRepo,
    );
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ certXl: true, certXlValid: true }),
        [makeCertXlUpload()],
      ),
    ).resolves.toMatchObject({ plateNumber: 'NA0002', certXl: true, certXlValid: true });
    expect(attachmentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'cert_xl', status: 'approved', expiresAt: null }),
    );
  });

  it('update stores a new cert_xl file approved, without a date, with the uploader', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const attachmentsRepo = makeAttachmentsRepo();
    const existing = makeTrailer({ id: 'tr-1' });
    const svc = build(
      makeTrailersRepo([existing]),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
      attachmentsRepo,
    );
    await svc.update(
      'tr-1',
      { certXl: true, certXlValid: false },
      [makeCertXlUpload()],
      makeAuth('opiekun', 'op-3'),
    );
    expect(attachmentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'approved', uploadedById: 'op-3', expiresAt: null }),
    );
  });

  // ── securing counts (ticked ⇒ ≥ 1, docs/37 §5.3) + edscha ─

  it('belts=true with beltsCount 0 → 422 «beltsCount musi być ≥1», nothing written', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const trailersRepo = makeTrailersRepo();
    const svc = build(
      trailersRepo,
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    const err = await svc
      .create(makeAuth('admin', 'a-1'), createDto({ belts: true, beltsCount: 0 }), [])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      violations: ['beltsCount musi być ≥1'],
    });
    expect(trailersRepo.create).not.toHaveBeenCalled();
  });

  it('mats=true without matsCount → 422 «matsCount wymagany gdy mats=true»', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    const err = await svc
      .create(makeAuth('admin', 'a-1'), createDto({ mats: true }), [])
      .catch((e: unknown) => e);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      violations: ['matsCount wymagany gdy mats=true'],
    });
  });

  it('1 or 2 belts / mats / beams save on create, with no mark (the shortfall is only shown)', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const trailersRepo = makeTrailersRepo();
    const svc = build(
      trailersRepo,
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    await svc.create(
      makeAuth('admin', 'a-1'),
      createDto({ belts: true, beltsCount: 2, mats: true, matsCount: 1, beams: true, beamsCount: 2 }),
      [],
    );
    expect(trailersRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        belts: true,
        beltsCount: 2,
        mats: true,
        matsCount: 1,
        beams: true,
        beamsCount: 2,
        pendingFields: [],
      }),
    );
  });

  it('PATCH lowers beamsCount 3 → 2 (merged row passes)', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const existing = makeTrailer({ id: 'tr-1', beams: true, beamsCount: 3 });
    const svc = build(
      makeTrailersRepo([existing]),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    await expect(
      svc.update('tr-1', { beamsCount: 2 }, [], makeAuth('admin', 'a-1')),
    ).resolves.toMatchObject({ beams: true, beamsCount: 2 });
  });

  it('PATCH ticks beams on a row without a count → 422 on the merged row', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const existing = makeTrailer({ id: 'tr-1' });
    const svc = build(
      makeTrailersRepo([existing]),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    const err = await svc
      .update('tr-1', { beams: true }, [], makeAuth('admin', 'a-1'))
      .catch((e: unknown) => e);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      violations: ['beamsCount wymagany gdy beams=true'],
    });
  });

  it('beams=true with beamsCount≥3 succeeds', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ beams: true, beamsCount: 3 }),
        [],
      ),
    ).resolves.toMatchObject({ plateNumber: 'NA0002' });
  });

  it('slidingRoof=true without edscha → 422', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ slidingRoof: true }),
        [],
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('slidingRoof=true with edscha set succeeds', async () => {
    const t = makeType({ id: 'tt-1', active: true });
    const svc = build(
      makeTrailersRepo(),
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([t]),
    );
    await expect(
      svc.create(
        makeAuth('admin', 'a-1'),
        createDto({ slidingRoof: true, edscha: true }),
        [],
      ),
    ).resolves.toMatchObject({ plateNumber: 'NA0002' });
  });

  // ── Hard-delete reference guard (409 TRAILER_HAS_REFERENCES) ─
  // `Delegation.trailerId` is ON DELETE RESTRICT (incl. soft-deleted).
  // Hard-delete must refuse deterministically with a 409, not a P2003 → 500.

  it('hardDelete with referencing rows → 409 TRAILER_HAS_REFERENCES', async () => {
    const repo = makeTrailersRepo([makeTrailer({ id: 't-1' })]);
    (repo.countReferencingRows as jest.Mock).mockResolvedValueOnce(2);
    const svc = build(repo, makeCarriersRepo(), makeTypesRepo());
    const err = await catchConflict(() => svc.hardDelete('t-1', 'reason'));
    expectReferencesCode(err, 'TRAILER_HAS_REFERENCES');
    expect(repo.hardDelete).not.toHaveBeenCalled();
  });

  it('hardDelete with ONLY soft-deleted referencing rows → still 409 (count uses INCLUDE_SOFT_DELETED)', async () => {
    const repo = makeTrailersRepo([makeTrailer({ id: 't-1' })]);
    (repo.countReferencingRows as jest.Mock).mockResolvedValueOnce(1);
    const svc = build(repo, makeCarriersRepo(), makeTypesRepo());
    const err = await catchConflict(() => svc.hardDelete('t-1', 'reason'));
    expectReferencesCode(err, 'TRAILER_HAS_REFERENCES');
    expect(repo.hardDelete).not.toHaveBeenCalled();
  });

  it('hardDelete on an unreferenced trailer succeeds (repo.hardDelete called)', async () => {
    const repo = makeTrailersRepo([makeTrailer({ id: 't-1' })]);
    const svc = build(repo, makeCarriersRepo(), makeTypesRepo());
    await expect(svc.hardDelete('t-1', 'reason')).resolves.toBeUndefined();
    expect(repo.hardDelete).toHaveBeenCalledWith('t-1');
  });

  it('hardDelete translates a late repo P2003 into the same 409 (TOCTOU)', async () => {
    const repo = makeTrailersRepo([makeTrailer({ id: 't-1' })]);
    (repo.hardDelete as jest.Mock).mockRejectedValueOnce(makeP2003());
    const svc = build(repo, makeCarriersRepo(), makeTypesRepo());
    const err = await catchConflict(() => svc.hardDelete('t-1', 'reason'));
    expectReferencesCode(err, 'TRAILER_HAS_REFERENCES');
  });

  it('hardDelete on a missing trailer → 404', async () => {
    const svc = build(makeTrailersRepo(), makeCarriersRepo(), makeTypesRepo());
    await expect(svc.hardDelete('missing', 'reason')).rejects.toThrow(
      NotFoundException,
    );
  });
});

// ── sideClearance in METRES (stage 14, 2026-11-05; was sideClearanceCm) ──
// Range / decimals are Zod's (multipart-coerce.spec.ts, shared
// trailers-schema.test.ts); the service passes the value through and never
// re-checks the stored one — a row above the 5.00 m form limit stays editable.

describe('TrailersService — sideClearance (metres)', () => {
  function setup(existing: TrailerRow[] = []) {
    const trailersRepo = makeTrailersRepo(existing);
    const svc = build(
      trailersRepo,
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([makeType({ id: 'tt-1', active: true })]),
    );
    return { svc, trailersRepo };
  }

  it('create forwards sideClearance (metres) to the repository', async () => {
    const { svc, trailersRepo } = setup();
    await svc.create(makeAuth('admin', 'a-1'), createDto({ sideClearance: 2.7 }), []);
    expect(trailersRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ sideClearance: 2.7 }),
    );
    const data = (trailersRepo.create as jest.Mock).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(data).not.toHaveProperty('sideClearanceCm');
  });

  it('PATCH with sideClearance puts it in the (audited) patch and the response', async () => {
    const { svc, trailersRepo } = setup([makeTrailer({ id: 'tr-1', sideClearance: 2.7 })]);
    const out = await svc.update('tr-1', { sideClearance: 5 }, [], makeAuth('admin'));
    expect(trailersRepo.update).toHaveBeenCalledWith('tr-1', { sideClearance: 5 });
    expect(out.sideClearance).toBe(5);
  });

  it('PATCH without sideClearance on a row stored at 6.00 m passes and leaves it alone', async () => {
    const { svc, trailersRepo } = setup([makeTrailer({ id: 'tr-1', sideClearance: 6 })]);
    const out = await svc.update('tr-1', { notes: 'nowa notatka' }, [], makeAuth('admin'));
    expect(trailersRepo.update).toHaveBeenCalledWith('tr-1', { notes: 'nowa notatka' });
    expect(out.sideClearance).toBe(6);
    expect(out.notes).toBe('nowa notatka');
  });

  it('the DTO carries sideClearance as a number and no sideClearanceCm', async () => {
    const { svc } = setup([makeTrailer({ id: 'tr-1', sideClearance: 12.5 })]);
    const dto = await svc.getById(makeAuth('admin'), 'tr-1');
    expect(dto.sideClearance).toBe(12.5);
    expect(dto).not.toHaveProperty('sideClearanceCm');
  });
});

// ── Repository: Decimal(8,2) ⇄ number for sideClearance ──

describe('TrailersRepository — sideClearance Decimal mapping', () => {
  /** A Prisma row as `include: includeShape()` returns it; Decimals are fakes with toNumber(). */
  function prismaRow(sideClearance: { toNumber(): number }) {
    const decimal = (n: number) => ({ toNumber: () => n });
    return {
      id: 't-1',
      carrierId: 'c-1',
      plateNumber: 'NA0001',
      active: true,
      trailerTypeId: 'tt-1',
      trailerType: { id: 'tt-1', name: 'Firanka', shortCode: null, active: true },
      belts: null,
      beltsCount: null,
      mats: null,
      matsCount: null,
      beams: null,
      beamsCount: null,
      innerLength: decimal(13.6),
      innerWidth: null,
      innerHeight: null,
      capacity: null,
      sideClearance,
      liftingRoof: false,
      slidingRoof: false,
      edscha: null,
      palletBox: false,
      certXl: null,
      multilock: null,
      notes: null,
      carrier: { id: 'c-1', user: { login: 'pwz1', name: null } },
      attachments: [],
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };
  }

  it('reads the Decimal through decimalToNumber, like innerLength', async () => {
    const findFirst = jest.fn(async () => prismaRow({ toNumber: () => 2.7 }));
    const repo = new TrailersRepository({ tx: { trailer: { findFirst } } } as unknown as PrismaService);

    const row = await repo.findById('t-1');

    expect(row?.sideClearance).toBe(2.7);
    expect(row?.innerLength).toBe(13.6);
    expect(row).not.toHaveProperty('sideClearanceCm');
  });

  it('create writes sideClearance (metres), not sideClearanceCm', async () => {
    const create = jest.fn(async (_args: unknown) => prismaRow({ toNumber: () => 2.7 }));
    const repo = new TrailersRepository({ tx: { trailer: { create } } } as unknown as PrismaService);

    await repo.create({ carrierId: 'c-1', plateNumber: 'NA0001', trailerTypeId: 'tt-1', sideClearance: 2.7 });

    const data = (create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(data.sideClearance).toBe(2.7);
    expect(data).not.toHaveProperty('sideClearanceCm');
  });
});

// 2026-11-23 — «Certyfikat XL» three states at the repository edge.
describe('TrailersRepository — certXlValid', () => {
  it('create writes certXlValid in the same statement as certXl (DB CHECK); omitted → null', async () => {
    const create = jest.fn(async (args: { data: Record<string, unknown> }) => ({
      ...args.data,
      id: 't-1',
      trailerType: { id: 'tt-1', name: 'Firanka', shortCode: null, active: true },
      carrier: null,
      attachments: [],
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    }));
    const repo = new TrailersRepository({ tx: { trailer: { create } } } as unknown as PrismaService);

    const row = await repo.create({
      carrierId: 'c-1',
      plateNumber: 'NA0001',
      trailerTypeId: 'tt-1',
      sideClearance: 2.7,
      certXl: true,
      certXlValid: false,
    });
    expect(create.mock.calls[0]![0].data).toMatchObject({ certXl: true, certXlValid: false });
    expect(row).toMatchObject({ certXl: true, certXlValid: false });

    await repo.create({ carrierId: 'c-1', plateNumber: 'NA0002', trailerTypeId: 'tt-1', sideClearance: 2.7 });
    expect(create.mock.calls[1]![0].data).toMatchObject({ certXl: null, certXlValid: null });
  });

  it('markCertXlValid: one conditional UPDATE (live, certXl true, certXlValid false) → true; certXl untouched', async () => {
    const updateMany = jest.fn(async (_args: unknown) => ({ count: 1 }));
    const repo = new TrailersRepository({ tx: { trailer: { updateMany } } } as unknown as PrismaService);

    await expect(repo.markCertXlValid('t-1')).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 't-1', deletedAt: null, certXl: true, certXlValid: false },
      data: { certXlValid: true },
    });

    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(repo.markCertXlValid('t-1')).resolves.toBe(false);
  });
});

// ── Repository-level proof that the reference count passes the escape hatch ──
// A soft-deleted delegation is hidden from the soft-delete extension's read
// filter but STILL physically blocks the RESTRICT FK, so the count MUST opt in
// via `[INCLUDE_SOFT_DELETED]`.
describe('TrailersRepository.countReferencingRows', () => {
  it('counts delegations by trailerId and passes INCLUDE_SOFT_DELETED', async () => {
    const delegationCount = jest.fn(async (_args: unknown) => 5);
    const prisma = {
      tx: { delegation: { count: delegationCount } },
    } as unknown as PrismaService;
    const repo = new TrailersRepository(prisma);

    const total = await repo.countReferencingRows('t-1');

    expect(total).toBe(5);
    const arg = delegationCount.mock.calls[0]?.[0] as Record<
      string | symbol,
      unknown
    >;
    expect(arg.where).toEqual({ trailerId: 't-1' });
    expect(arg[INCLUDE_SOFT_DELETED]).toBe(true);
  });
});

// docs/30 §3 rows 2, 13 — the expiry-edit route of an existing certyfikat XL.
// Since 2026-11-23 the certificate has no expiry (rule `none`), like the
// vehicle documents since 2026-11-12.
describe('TrailersService.updateAttachmentExpiry', () => {
  function attachmentsWith(trailerId: string): TrailerAttachmentsRepository {
    const row = {
      id: 'att-x',
      trailerId,
      category: 'cert_xl' as const,
      storageKey: `trailers/${trailerId}/cert_xl/x.pdf`,
      fileName: 'xl.pdf',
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
    return {
      ...makeAttachmentsRepo(),
      findById: jest.fn(async () => row),
      updateExpiry: jest.fn(async (_id: string, expiresAt: Date | null) => ({ ...row, expiresAt })),
    } as unknown as TrailerAttachmentsRepository;
  }

  it('a date → 422 DOCUMENT_EXPIRY_NOT_ALLOWED, nothing written; null clears; another trailer’s file is 404', async () => {
    const trailers = makeTrailersRepo([makeTrailer({ id: 't-1' })]);
    const attachments = attachmentsWith('t-1');
    const svc = build(trailers, makeCarriersRepo(), makeTypesRepo(), attachments);
    const err = await svc.updateAttachmentExpiry('t-1', 'att-x', '2030-06-30').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      extensions: { code: 'DOCUMENT_EXPIRY_NOT_ALLOWED', category: 'cert_xl' },
    });
    expect(attachments.updateExpiry).not.toHaveBeenCalled();

    await expect(svc.updateAttachmentExpiry('t-1', 'att-x', null)).resolves.toMatchObject({ expiresAt: null });
    expect(attachments.updateExpiry).toHaveBeenCalledWith('att-x', null);

    const other = build(trailers, makeCarriersRepo(), makeTypesRepo(), attachmentsWith('t-9'));
    await expect(other.updateAttachmentExpiry('t-1', 'att-x', null)).rejects.toThrow(NotFoundException);
  });
});

// ── removeAttachmentIds needs carrier_documents.delete (admin and the carrier's opiekun since 2026-11-12) ──

describe('TrailersService.update — removeAttachmentIds (carrier_documents.delete: admin + opiekun, 2026-11-12)', () => {
  const ATT = 'att-1';

  function attachmentRow(): TrailerAttachmentRow {
    return {
      id: ATT,
      trailerId: 'tr-1',
      category: 'cert_xl',
      storageKey: 'trailers/tr-1/cert_xl/old.pdf',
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
    const trailersRepo = makeTrailersRepo([makeTrailer({ id: 'tr-1' })]);
    const attachmentsRepo = makeAttachmentsRepo();
    (attachmentsRepo.findById as jest.Mock).mockImplementation(async (id: string) =>
      id === ATT ? attachmentRow() : null,
    );
    const storage = makeStorage();
    const svc = build(
      trailersRepo,
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([makeType({ id: 'tt-1', active: true })]),
      attachmentsRepo,
      storage,
    );
    return { svc, trailersRepo, attachmentsRepo, storage };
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
    const { svc, trailersRepo, attachmentsRepo, storage } = setup();

    await expectRemoveForbidden(() =>
      svc.update(
        'tr-1',
        { notes: 'zmiana', removeAttachmentIds: [ATT] },
        [makeCertXlUpload()],
        withoutPermission(makeAuth('opiekun', 'op-3'), 'carrier_documents.delete'),
      ),
    );

    expect(trailersRepo.findById).not.toHaveBeenCalled();
    expect(attachmentsRepo.findById).not.toHaveBeenCalled();
    expect(trailersRepo.update).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(attachmentsRepo.create).not.toHaveBeenCalled();
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('an unknown id from a non-holder is the same 403, never a 404', async () => {
    const { svc, attachmentsRepo } = setup();

    await expectRemoveForbidden(() =>
      svc.update(
        'tr-1',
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
        'tr-1',
        { removeAttachmentIds: [ATT] },
        [],
        withoutPermission(makeAuth('admin'), 'carrier_documents.delete'),
      ),
    );
    await expectRemoveForbidden(() => svc.update('tr-1', { removeAttachmentIds: [ATT] }, []));
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('opiekun adding a new file with an empty removal list still works', async () => {
    const { svc, attachmentsRepo } = setup();

    await expect(
      svc.update(
        'tr-1',
        { removeAttachmentIds: [] },
        [makeCertXlUpload()],
        makeAuth('opiekun', 'op-3'),
      ),
    ).resolves.toMatchObject({ id: 'tr-1' });
    expect(attachmentsRepo.create).toHaveBeenCalledTimes(1);
    expect(attachmentsRepo.softDelete).not.toHaveBeenCalled();
  });

  it('opiekun (holder since 2026-11-12) removes and adds a new file — old row soft-deleted, new one stored, object kept', async () => {
    const { svc, trailersRepo, attachmentsRepo, storage } = setup();

    await expect(
      svc.update(
        'tr-1',
        { notes: 'zmiana', removeAttachmentIds: [ATT] },
        [makeCertXlUpload()],
        makeAuth('opiekun', 'op-3'),
      ),
    ).resolves.toMatchObject({ id: 'tr-1' });
    expect(trailersRepo.update).toHaveBeenCalledWith('tr-1', expect.objectContaining({ notes: 'zmiana' }));
    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith(ATT);
    expect(attachmentsRepo.create).toHaveBeenCalledTimes(1);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('admin (holder) removes — row soft-deleted, storage object kept (decision 2026-11-04)', async () => {
    const { svc, attachmentsRepo, storage } = setup();

    await expect(
      svc.update('tr-1', { removeAttachmentIds: [ATT] }, [], makeAuth('admin')),
    ).resolves.toMatchObject({ id: 'tr-1' });
    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith(ATT);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('deleteAttachment (the standalone DELETE) — row soft-deleted, storage object kept (decision 2026-11-04)', async () => {
    const { svc, attachmentsRepo, storage } = setup();

    await svc.deleteAttachment('tr-1', ATT);

    expect(attachmentsRepo.softDelete).toHaveBeenCalledWith(ATT);
    expect(storage.delete).not.toHaveBeenCalled();
  });
});

// ── «Do uzupełnienia» (docs/36 §3.1 p. 11, decisions 9, 11) ──

describe('TrailersService — pendingFields', () => {
  /** A real UUID — the PATCH schema validates `trailerTypeId` as one. */
  const MEGA = '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';

  /** An imported trailer: type STD + side clearance 0 are placeholders. */
  function imported(overrides: Partial<TrailerRow> = {}): TrailerRow {
    return makeTrailer({
      id: 'tr-1',
      sideClearance: 0,
      pendingFields: ['trailerTypeId', 'sideClearance'],
      ...overrides,
    });
  }

  function setup(rows: TrailerRow[] = [imported()]) {
    const trailersRepo = makeTrailersRepo(rows);
    const svc = build(
      trailersRepo,
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([makeType({ id: MEGA, active: true })]),
    );
    return { svc, trailersRepo, controller: new TrailersController(svc, fakeDataFillMode()) };
  }

  function patchOf(repo: TrailersRepository): Record<string, unknown> {
    const calls = (repo.update as jest.Mock).mock.calls;
    return calls[calls.length - 1]?.[1] as Record<string, unknown>;
  }

  it('a JSON PATCH clears the keys it sends, in the same UPDATE as the values', async () => {
    const { svc, trailersRepo } = setup();
    const out = await svc.update('tr-1', { trailerTypeId: MEGA }, [], makeAuth('admin'));
    expect(patchOf(trailersRepo)).toEqual({
      trailerTypeId: MEGA,
      pendingFields: ['sideClearance'],
    });
    expect(out.pendingFields).toEqual(['sideClearance']);
  });

  it('sideClearance 0 is a real answer — presence clears it', async () => {
    const { svc, trailersRepo } = setup([imported({ pendingFields: ['sideClearance'] })]);
    const out = await svc.update('tr-1', { sideClearance: 0 }, [], makeAuth('admin'));
    expect(patchOf(trailersRepo)).toEqual({ sideClearance: 0, pendingFields: [] });
    expect(out.pendingFields).toEqual([]);
  });

  it('partial save (decision 9): another field only — both marks stay, nothing written to them', async () => {
    const { svc, trailersRepo } = setup();
    const out = await svc.update('tr-1', { notes: 'tylko notatka' }, [], makeAuth('admin'));
    expect(patchOf(trailersRepo)).toEqual({ notes: 'tylko notatka' });
    expect(out.pendingFields).toEqual(['trailerTypeId', 'sideClearance']);
  });

  it('multipart: the coerced number part clears like its JSON twin', async () => {
    const { controller, trailersRepo } = setup();
    const out = await controller.update(
      makeAuth('opiekun', 'op-fixture'),
      'tr-1',
      { sideClearance: '0', trailerTypeId: MEGA },
      {},
    );
    expect(patchOf(trailersRepo)).toEqual({
      sideClearance: 0,
      trailerTypeId: MEGA,
      pendingFields: [],
    });
    expect(out.pendingFields).toEqual([]);
  });

  it('decision 11: a przewoźnik sees no marks on list and detail; staff do', async () => {
    const { svc } = setup();
    const carrier = makeAuth('przewoznik', 'u-c-1');
    expect((await svc.list(carrier, { limit: 50 })).items.map((t) => t.pendingFields)).toEqual([
      [],
    ]);
    expect((await svc.getById(carrier, 'tr-1')).pendingFields).toEqual([]);
    expect((await svc.getById(makeAuth('admin'), 'tr-1')).pendingFields).toEqual([
      'trailerTypeId',
      'sideClearance',
    ]);
  });
});

// ─── docs/37 — «Tryb uzupełniania danych» ───────────────────

describe('TrailersService — data-fill mode (docs/37 §4.4–4.8)', () => {
  const ADMIN = makeAuth('admin');
  const STD = makeType({ id: 'tt-std', name: 'STD', active: true });
  const CERT = {
    id: 'att-cert',
    trailerId: 't-1',
    category: 'cert_xl' as const,
    storageKey: 'trailers/t-1/cert_xl/f.pdf',
    fileName: 'cert.pdf',
    mimeType: 'application/pdf',
    size: 1,
    uploadedById: 'u-actor',
    uploadedBy: null,
    // No date since 2026-11-23 (DOCUMENT_EXPIRY_RULE.trailer.cert_xl = none).
    expiresAt: null,
    status: 'approved' as const,
    reviewedAt: null,
    rejectReason: null,
    createdAt: NOW,
  };

  /** Types by id AND by name (the STD placeholder is looked up by name). */
  function typesRepo(seed: TrailerTypeRow[]): TrailerTypesRepository {
    return {
      findById: jest.fn(async (id: string) => seed.find((t) => t.id === id) ?? null),
      findByName: jest.fn(async (name: string) => seed.find((t) => t.name === name) ?? null),
    } as unknown as TrailerTypesRepository;
  }

  function setup(opts: { trailers?: TrailerRow[]; types?: TrailerTypeRow[] } = {}) {
    const trailersRepo = makeTrailersRepo(opts.trailers ?? []);
    const types = typesRepo(opts.types ?? [STD, makeType({ id: 'tt-1' })]);
    const attachmentsRepo = makeAttachmentsRepo();
    const svc = build(trailersRepo, makeCarriersRepo([makeCarrier()]), types, attachmentsRepo);
    return { svc, trailersRepo, types, attachmentsRepo };
  }

  function minimal(overrides: Record<string, unknown> = {}) {
    return { carrierId: 'c-1', plateNumber: 'NA0009', ...overrides } as Parameters<
      TrailersService['createInFillMode']
    >[1];
  }

  function createArgs(repo: TrailersRepository): Record<string, unknown> {
    return (repo.create as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
  }

  function writtenMarks(repo: TrailersRepository): unknown[] {
    return (repo.update as jest.Mock).mock.calls
      .map((call) => (call[1] as Record<string, unknown>).pendingFields)
      .filter((v) => v !== undefined);
  }

  describe('createInFillMode', () => {
    it('no type → the ACTIVE `STD` type (by name), sideClearance 0, both marked', async () => {
      const { svc, trailersRepo } = setup();
      await svc.createInFillMode(ADMIN, minimal(), []);
      expect(createArgs(trailersRepo)).toMatchObject({
        trailerTypeId: 'tt-std',
        sideClearance: 0,
        pendingFields: ['trailerTypeId', 'sideClearance'],
      });
    });

    it.each([
      ['no type named STD', [makeType({ id: 'tt-1' })]],
      ['STD inactive', [makeType({ id: 'tt-std', name: 'STD', active: false })]],
    ])('422 TRAILER_STD_TYPE_MISSING when %s — nothing written', async (_label, types) => {
      const { svc, trailersRepo } = setup({ types });
      const err = await svc.createInFillMode(ADMIN, minimal(), []).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const body = (err as UnprocessableEntityException).getResponse() as { extensions?: unknown };
      expect(body.extensions).toEqual({ code: 'TRAILER_STD_TYPE_MISSING', field: 'trailerTypeId' });
      expect(trailersRepo.create).not.toHaveBeenCalled();
    });

    it('a chosen type is used as is (STD is not even looked up)', async () => {
      const { svc, trailersRepo, types } = setup();
      await svc.createInFillMode(ADMIN, minimal({ trailerTypeId: 'tt-1', sideClearance: 0 }), []);
      expect(createArgs(trailersRepo)).toMatchObject({ trailerTypeId: 'tt-1', sideClearance: 0, pendingFields: [] });
      expect(types.findByName).not.toHaveBeenCalled();
    });

    it('certXl without its file part → mark `certXlFile` (no 422); with it → no mark', async () => {
      const a = setup();
      await a.svc.createInFillMode(
        ADMIN,
        minimal({ trailerTypeId: 'tt-1', sideClearance: 1, certXl: true, certXlValid: false }),
        [],
      );
      expect(createArgs(a.trailersRepo).pendingFields).toEqual(['certXlFile']);
      const b = setup();
      await b.svc.createInFillMode(
        ADMIN,
        minimal({ trailerTypeId: 'tt-1', sideClearance: 1, certXl: true, certXlValid: true }),
        [makeCertXlUpload()],
      );
      expect(createArgs(b.trailersRepo).pendingFields).toEqual([]);
    });

    it('the strict create is unchanged: certXl without the file is a 422', async () => {
      const { svc, trailersRepo } = setup();
      await expect(
        svc.create(ADMIN, createDto({ certXl: true, certXlValid: true }), []),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(trailersRepo.create).not.toHaveBeenCalled();
    });

    it('the counts rule stays in the mode (belts with 0 → 422)', async () => {
      const { svc, trailersRepo } = setup();
      await expect(
        svc.createInFillMode(ADMIN, minimal({ belts: true, beltsCount: 0 }), []),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(trailersRepo.create).not.toHaveBeenCalled();
    });

    it('belts with 2 saves in the mode too, and is not a mark (docs/37 §5.3)', async () => {
      const { svc, trailersRepo } = setup();
      await svc.createInFillMode(
        ADMIN,
        minimal({ trailerTypeId: 'tt-1', sideClearance: 1, belts: true, beltsCount: 2 }),
        [],
      );
      expect(createArgs(trailersRepo)).toMatchObject({ beltsCount: 2, pendingFields: [] });
    });
  });

  describe('PATCH tolerance by mark (§4.7)', () => {
    it('certXl without the certificate saves while `certXlFile` stands', async () => {
      const { svc } = setup({ trailers: [makeTrailer({ certXl: true, pendingFields: ['certXlFile'] })] });
      const dto = await svc.update('t-1', { notes: 'x' }, [], ADMIN);
      expect(dto.pendingFields).toEqual(['certXlFile']);
    });

    it('without the mark it is the usual 422', async () => {
      const { svc } = setup({ trailers: [makeTrailer({ certXl: true })] });
      await expect(svc.update('t-1', { notes: 'x' }, [], ADMIN)).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
    });
  });

  describe('clearing by state (§4.6)', () => {
    it('PATCH (JSON) certXl=false drops `certXlFile`; other marks stay', async () => {
      const { svc, trailersRepo } = setup({
        trailers: [makeTrailer({ certXl: true, pendingFields: ['sideClearance', 'certXlFile'] })],
      });
      const dto = await svc.update('t-1', { certXl: false }, [], ADMIN);
      expect(dto.pendingFields).toEqual(['sideClearance']);
      expect(writtenMarks(trailersRepo)).toContainEqual(['sideClearance']);
    });

    it('PATCH (multipart) certXl part «false» drops it too', async () => {
      const { svc } = setup({ trailers: [makeTrailer({ certXl: true, pendingFields: ['certXlFile'] })] });
      const controller = new TrailersController(svc, fakeDataFillMode());
      const dto = await controller.update(ADMIN, 't-1', { certXl: 'false' }, {});
      expect(dto.pendingFields).toEqual([]);
    });

    it('PATCH with the certificate upload: the approved file drops the mark', async () => {
      const before = makeTrailer({ certXl: true, pendingFields: ['certXlFile'] });
      const { svc, trailersRepo, attachmentsRepo } = setup({ trailers: [before] });
      (trailersRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        attachments: (attachmentsRepo.create as jest.Mock).mock.calls.length > 0 ? [CERT] : [],
      }));
      const dto = await svc.update('t-1', {}, [makeCertXlUpload()], ADMIN);
      expect(dto.pendingFields).toEqual([]);
    });

    it.each([
      ['an approved (staff) upload drops the mark', 'approved' as const, [[]]],
      ['a pending (carrier) upload keeps it', 'pending' as const, []],
    ])('attachment upload («Dokumenty» tab): %s', async (_label, status, expected) => {
      const before = makeTrailer({ certXl: true, pendingFields: ['certXlFile'] });
      const { svc, trailersRepo, attachmentsRepo } = setup({ trailers: [before] });
      (trailersRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        attachments:
          (attachmentsRepo.create as jest.Mock).mock.calls.length > 0 ? [{ ...CERT, status }] : [],
      }));
      await svc.attachFile('t-1', 'cert_xl', makeCertXlUpload().file, {
        status,
        uploadedById: 'u-actor',
        expiresAt: null,
      });
      expect(writtenMarks(trailersRepo)).toEqual(expected);
    });

    it('attachment delete keeps the mark', async () => {
      const { svc, trailersRepo, attachmentsRepo } = setup({
        trailers: [makeTrailer({ certXl: true, pendingFields: ['certXlFile'] })],
      });
      (attachmentsRepo.findById as jest.Mock).mockResolvedValue({ ...CERT, status: 'pending' });
      await svc.deleteAttachment('t-1', 'att-cert');
      expect(writtenMarks(trailersRepo)).toEqual([]);
    });
  });

  // docs/37 §5.2 decision 13 — the DELETE route does not refuse the last
  // approved certyfikat XL while `certXl` stays on; the trailer gets the mark.
  describe('attachment delete of the XL certificate (decision 13)', () => {
    function deleting(opts: { certXl: boolean | null; remaining: TrailerRow['attachments']; pendingFields?: string[] }) {
      const before = makeTrailer({ certXl: opts.certXl, pendingFields: opts.pendingFields ?? ['sideClearance'] });
      const built = setup({ trailers: [before] });
      (built.attachmentsRepo.findById as jest.Mock).mockResolvedValue(CERT);
      (built.trailersRepo.findById as jest.Mock).mockImplementation(async () => ({
        ...before,
        attachments:
          (built.attachmentsRepo.softDelete as jest.Mock).mock.calls.length > 0
            ? opts.remaining
            : [CERT, ...opts.remaining],
      }));
      return built;
    }

    it('the last approved certificate while certXl stays → `certXlFile` ADDED, noted on the audit row', async () => {
      const { svc, trailersRepo } = deleting({ certXl: true, remaining: [] });
      const store: AuditContextStore = { actor: { userId: ADMIN.sub, userRole: 'admin' }, ipAddress: null };
      await AuditContext.run(store, () => svc.deleteAttachment('t-1', 'att-cert'));
      expect(writtenMarks(trailersRepo)).toEqual([['sideClearance', 'certXlFile']]);
      expect(store.metadata).toEqual({
        pendingMarksAdded: {
          entity: 'trailer',
          id: 't-1',
          keys: ['certXlFile'],
          pendingFields: ['sideClearance', 'certXlFile'],
        },
      });
    });

    it('another approved certificate remains → nothing written', async () => {
      const { svc, trailersRepo } = deleting({ certXl: true, remaining: [{ ...CERT, id: 'att-cert-2' }] });
      await svc.deleteAttachment('t-1', 'att-cert');
      expect(writtenMarks(trailersRepo)).toEqual([]);
    });

    it.each([false, null])('certXl = %s → nothing written', async (certXl) => {
      const { svc, trailersRepo } = deleting({ certXl, remaining: [] });
      await svc.deleteAttachment('t-1', 'att-cert');
      expect(writtenMarks(trailersRepo)).toEqual([]);
    });
  });

  it('departureBlocked = any mark on the FULL list; the carrier keeps the flag, not the keys (docs/37 decisions 7, 12)', async () => {
    const { svc } = setup({ trailers: [makeTrailer({ pendingFields: ['certXlFile'] })] });
    expect(await svc.getById(ADMIN, 't-1')).toMatchObject({
      pendingFields: ['certXlFile'],
      departureBlocked: true,
    });
    expect(await svc.getById(makeAuth('przewoznik'), 't-1')).toMatchObject({
      pendingFields: [],
      departureBlocked: true,
    });
    expect(svc.toDto(makeTrailer({ pendingFields: [] }))).toMatchObject({ departureBlocked: false });
  });
});

describe('TrailersService — carrier-owned mats (docs/38)', () => {
  const ADMIN = makeAuth('admin', 'a-1');
  /** Looks after carrier c-1 (`makeCarrier().opiekunId`). */
  const OPIEKUN = makeAuth('opiekun', 'op-fixture');
  const CARRIER = makeAuth('przewoznik', 'u-c-1');

  function setup(trailers: TrailerRow[] = [makeTrailer()]) {
    const trailersRepo = makeTrailersRepo(trailers);
    const carriersRepo = makeCarriersRepo([makeCarrier()]);
    const types = makeTypesRepo([makeType({ id: 'tt-1' }), makeType({ id: 'tt-fixture' })]);
    const svc = build(trailersRepo, carriersRepo, types);
    return { svc, trailersRepo, carriersRepo };
  }

  function forbiddenCode(err: unknown): unknown {
    expect(err).toBeInstanceOf(ForbiddenException);
    return ((err as ForbiddenException).getResponse() as { extensions?: { code?: string } }).extensions?.code;
  }

  function firstPatch(repo: TrailersRepository): Record<string, unknown> {
    const calls = (repo.update as jest.Mock).mock.calls;
    return calls[0]![1] as Record<string, unknown>;
  }

  function createArgs(repo: TrailersRepository): Record<string, unknown> {
    return (repo.create as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
  }

  describe('POST / PATCH /trailers — the gate (§4.4)', () => {
    it('opiekun PATCH with mats → 403 CARRIER_OWNED_FIELD_FORBIDDEN before any read or write', async () => {
      const { svc, trailersRepo } = setup();
      const err = await svc.update('t-1', { mats: false }, [], OPIEKUN).catch((e: unknown) => e);
      expect(forbiddenCode(err)).toBe(CARRIER_OWNED_FIELD_FORBIDDEN);
      expect(trailersRepo.findById).not.toHaveBeenCalled();
      expect(trailersRepo.update).not.toHaveBeenCalled();
    });

    it('opiekun PATCH without mats → saves as before', async () => {
      const { svc, trailersRepo } = setup();
      await svc.update('t-1', { notes: 'nowa notatka' }, [], OPIEKUN);
      expect(firstPatch(trailersRepo)).toEqual({ notes: 'nowa notatka' });
    });

    it('a PATCH without an actor and with mats fails closed', async () => {
      const { svc } = setup();
      const err = await svc.update('t-1', { mats: true, matsCount: 4 }, []).catch((e: unknown) => e);
      expect(forbiddenCode(err)).toBe(CARRIER_OWNED_FIELD_FORBIDDEN);
    });

    it('admin PATCH with mats → written (decision 2)', async () => {
      const { svc, trailersRepo } = setup();
      const out = await svc.update('t-1', { mats: true, matsCount: 4 }, [], ADMIN);
      expect(firstPatch(trailersRepo)).toEqual({ mats: true, matsCount: 4 });
      expect(out.mats).toBe(true);
      expect(out.matsCount).toBe(4);
    });

    it('admin unticking mats drops the stored count (§4.5)', async () => {
      const { svc, trailersRepo } = setup([makeTrailer({ mats: true, matsCount: 6 })]);
      await svc.update('t-1', { mats: false }, [], ADMIN);
      expect(firstPatch(trailersRepo)).toEqual({ mats: false, matsCount: null });
    });

    it('opiekun create with mats → 403 before the carrier lookup; nothing created', async () => {
      const { svc, trailersRepo, carriersRepo } = setup([]);
      const err = await svc.create(OPIEKUN, createDto({ mats: false }), []).catch((e: unknown) => e);
      expect(forbiddenCode(err)).toBe(CARRIER_OWNED_FIELD_FORBIDDEN);
      expect(carriersRepo.findById).not.toHaveBeenCalled();
      expect(trailersRepo.create).not.toHaveBeenCalled();
    });

    it('opiekun create without mats → mats stay unfilled (null) for the carrier', async () => {
      const { svc, trailersRepo } = setup([]);
      await svc.create(OPIEKUN, createDto(), []);
      expect(createArgs(trailersRepo)).toMatchObject({ mats: null, matsCount: null });
    });

    it('opiekun data-fill mode create with mats → 403 too, nothing created', async () => {
      const { svc, trailersRepo } = setup([]);
      const dto = { carrierId: 'c-1', plateNumber: 'NA0009', mats: true, matsCount: 3 } as Parameters<
        TrailersService['createInFillMode']
      >[1];
      const err = await svc.createInFillMode(OPIEKUN, dto, []).catch((e: unknown) => e);
      expect(forbiddenCode(err)).toBe(CARRIER_OWNED_FIELD_FORBIDDEN);
      expect(trailersRepo.create).not.toHaveBeenCalled();
    });

    it('admin create: a count only under ticked mats', async () => {
      const { svc, trailersRepo } = setup([]);
      await svc.create(ADMIN, createDto({ mats: false, matsCount: 5 }), []);
      expect(createArgs(trailersRepo)).toMatchObject({ mats: false, matsCount: null });
    });
  });

  describe('the count rule only with mat keys (§4.5)', () => {
    /** A stored pair the rule refuses — ticked, no count. */
    const BROKEN = makeTrailer({ mats: true, matsCount: null });

    it('opiekun saving other fields of such a trailer is not blocked', async () => {
      const { svc, trailersRepo } = setup([BROKEN]);
      await svc.update('t-1', { notes: 'x' }, [], OPIEKUN);
      expect(trailersRepo.update).toHaveBeenCalled();
    });

    it('admin sending mats is checked on the merged row → 422, nothing written', async () => {
      const { svc, trailersRepo } = setup([BROKEN]);
      await expect(svc.update('t-1', { mats: true }, [], ADMIN)).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(trailersRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('updateCarrierFields — PATCH /carriers/:id/trailers/:trailerId/carrier-fields', () => {
    it('the carrier sets mats on his trailer → exactly both columns written', async () => {
      const { svc, trailersRepo } = setup();
      const out = await svc.updateCarrierFields('c-1', 't-1', { mats: true, matsCount: 3 }, CARRIER);
      expect(trailersRepo.update).toHaveBeenCalledTimes(1);
      expect(trailersRepo.update).toHaveBeenCalledWith('t-1', { mats: true, matsCount: 3 });
      expect(out).toMatchObject({ id: 't-1', mats: true, matsCount: 3 });
    });

    it('«Nie» is written as false with no count', async () => {
      const { svc, trailersRepo } = setup([makeTrailer({ mats: true, matsCount: 5 })]);
      const out = await svc.updateCarrierFields('c-1', 't-1', { mats: false, matsCount: null }, CARRIER);
      expect(trailersRepo.update).toHaveBeenCalledWith('t-1', { mats: false, matsCount: null });
      expect(out).toMatchObject({ mats: false, matsCount: null });
    });

    it('a trailer of another carrier → 404, nothing written', async () => {
      const { svc, trailersRepo } = setup([makeTrailer({ carrierId: 'c-other' })]);
      await expect(
        svc.updateCarrierFields('c-1', 't-1', { mats: false, matsCount: null }, CARRIER),
      ).rejects.toThrow(NotFoundException);
      expect(trailersRepo.update).not.toHaveBeenCalled();
    });

    it('a missing (or deleted) trailer → 404', async () => {
      const { svc, trailersRepo } = setup([]);
      await expect(
        svc.updateCarrierFields('c-1', 't-x', { mats: false, matsCount: null }, CARRIER),
      ).rejects.toThrow(NotFoundException);
      expect(trailersRepo.update).not.toHaveBeenCalled();
    });

    it('an inactive trailer may be filled in too (§4.7)', async () => {
      const { svc, trailersRepo } = setup([makeTrailer({ active: false })]);
      await svc.updateCarrierFields('c-1', 't-1', { mats: true, matsCount: 4 }, CARRIER);
      expect(trailersRepo.update).toHaveBeenCalled();
    });

    it('the carrier never sees «Do uzupełnienia» marks in the answer (docs/36 decision 11)', async () => {
      const { svc } = setup([makeTrailer({ pendingFields: ['sideClearance'] })]);
      const out = await svc.updateCarrierFields('c-1', 't-1', { mats: false, matsCount: null }, CARRIER);
      expect(out.pendingFields).toEqual([]);
      const staff = await svc.updateCarrierFields('c-1', 't-1', { mats: false, matsCount: null }, ADMIN);
      expect(staff.pendingFields).toEqual(['sideClearance']);
    });
  });
});

// ─── «Certyfikat XL» — three states (owner decisions 2026-11-23) ────────────

describe('TrailersService — certXlValid («Brak» / «Jest, ważny» / «Jest, nieważny»)', () => {
  const ADMIN = makeAuth('admin');

  function setup(trailers: TrailerRow[] = []) {
    const trailersRepo = makeTrailersRepo(trailers);
    const attachmentsRepo = makeAttachmentsRepo();
    const storage = makeStorage();
    const svc = build(
      trailersRepo,
      makeCarriersRepo([makeCarrier()]),
      makeTypesRepo([makeType({ id: 'tt-1', active: true })]),
      attachmentsRepo,
      storage,
    );
    return { svc, trailersRepo, attachmentsRepo, storage };
  }

  /** The 422 `extensions` of a rejected call. */
  async function extensionsOf(p: Promise<unknown>): Promise<unknown> {
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    return ((err as UnprocessableEntityException).getResponse() as { extensions?: unknown }).extensions;
  }

  function updatePatch(repo: TrailersRepository): Record<string, unknown> {
    return (repo.update as jest.Mock).mock.calls[0]![1] as Record<string, unknown>;
  }

  describe('create', () => {
    it.each([
      ['«Jest, ważny»', { certXl: true, certXlValid: true }, { certXl: true, certXlValid: true }],
      ['«Jest, nieważny»', { certXl: true, certXlValid: false }, { certXl: true, certXlValid: false }],
      ['«Brak»', { certXl: false }, { certXl: false, certXlValid: null }],
      ['«Brak» with an explicit null', { certXl: false, certXlValid: null }, { certXl: false, certXlValid: null }],
      ['not answered', {}, { certXl: null, certXlValid: null }],
    ])('%s → stored pair', async (_label, body, stored) => {
      const { svc, trailersRepo } = setup();
      const uploads = (body as { certXl?: boolean }).certXl === true ? [makeCertXlUpload()] : [];
      const dto = await svc.create(ADMIN, createDto(body), uploads);
      expect((trailersRepo.create as jest.Mock).mock.calls[0]![0]).toMatchObject(stored);
      expect(dto).toMatchObject(stored);
    });

    it('the DTO answer wins over the approved scan of the same request (no automatic «ważny» on create)', async () => {
      const { svc, trailersRepo } = setup();
      const dto = await svc.create(ADMIN, createDto({ certXl: true, certXlValid: false }), [makeCertXlUpload()]);
      expect(dto.certXlValid).toBe(false);
      expect(trailersRepo.markCertXlValid).not.toHaveBeenCalled();
      expect(trailersRepo.transaction).not.toHaveBeenCalled();
    });

    it.each([
      [{ certXl: true }, 'TRAILER_CERT_XL_VALID_REQUIRED'],
      [{ certXl: true, certXlValid: null }, 'TRAILER_CERT_XL_VALID_REQUIRED'],
      [{ certXl: false, certXlValid: true }, 'TRAILER_CERT_XL_VALID_NOT_ALLOWED'],
      [{ certXlValid: false }, 'TRAILER_CERT_XL_VALID_NOT_ALLOWED'],
    ])('a body past Zod with %p → 422 %s, nothing written', async (body, code) => {
      const { svc, trailersRepo, storage } = setup();
      await expect(extensionsOf(svc.create(ADMIN, createDto(body), [makeCertXlUpload()]))).resolves.toEqual({
        code,
        field: 'certXlValid',
      });
      expect(trailersRepo.create).not.toHaveBeenCalled();
      expect(storage.put).not.toHaveBeenCalled();
    });

    it('data-fill mode: an unanswered certXl stores null / null', async () => {
      const trailersRepo = makeTrailersRepo();
      const types = {
        findById: jest.fn(async () => makeType({ id: 'tt-1' })),
        findByName: jest.fn(async () => null),
      } as unknown as TrailerTypesRepository;
      const svc = build(trailersRepo, makeCarriersRepo([makeCarrier()]), types);
      await svc.createInFillMode(
        ADMIN,
        { carrierId: 'c-1', plateNumber: 'NA0010', trailerTypeId: 'tt-1', sideClearance: 1 } as Parameters<
          TrailersService['createInFillMode']
        >[1],
        [],
      );
      expect((trailersRepo.create as jest.Mock).mock.calls[0]![0]).toMatchObject({ certXl: null, certXlValid: null });
    });
  });

  describe('update — merged with the stored row', () => {
    const VALID = makeTrailer({ id: 't-1', certXl: true, certXlValid: true });
    const INVALID = makeTrailer({ id: 't-1', certXl: true, certXlValid: false });
    const NONE = makeTrailer({ id: 't-1', certXl: false, certXlValid: null });
    // The stored rows carry an approved certificate, so the scan rule holds.
    const CERT_ROW = {
      id: 'att-old',
      trailerId: 't-1',
      category: 'cert_xl' as const,
      storageKey: 'trailers/t-1/cert_xl/old.pdf',
      fileName: 'old.pdf',
      mimeType: 'application/pdf',
      size: 1,
      uploadedById: null,
      uploadedBy: null,
      expiresAt: null,
      status: 'approved' as const,
      reviewedAt: null,
      rejectReason: null,
      createdAt: NOW,
    };
    const withCert = (t: TrailerRow): TrailerRow => ({ ...t, attachments: [CERT_ROW] });

    it.each([
      ['ważny → nieważny (certXlValid alone)', withCert(VALID), { certXlValid: false }, { certXl: true, certXlValid: false }],
      ['nieważny → ważny (certXlValid alone)', withCert(INVALID), { certXlValid: true }, { certXl: true, certXlValid: true }],
      ['Jest → Brak writes certXlValid null', withCert(VALID), { certXl: false }, { certXl: false, certXlValid: null }],
      ['Jest → reset (null) writes certXlValid null', withCert(INVALID), { certXl: null }, { certXl: null, certXlValid: null }],
      ['Brak → Jest, nieważny', withCert(NONE), { certXl: true, certXlValid: false }, { certXl: true, certXlValid: false }],
      ['certXl true re-sent keeps the stored answer', withCert(INVALID), { certXl: true }, { certXl: true, certXlValid: false }],
      ['null alone on «Brak» is a no-op pair', NONE, { certXlValid: null }, { certXl: false, certXlValid: null }],
    ])('%s', async (_label, stored, body, written) => {
      const { svc, trailersRepo } = setup([stored]);
      const dto = await svc.update('t-1', body, [], ADMIN);
      expect(updatePatch(trailersRepo)).toMatchObject(written);
      expect(dto).toMatchObject(written);
    });

    it('a PATCH without certXl / certXlValid does not write the pair', async () => {
      const { svc, trailersRepo } = setup([withCert(INVALID)]);
      await svc.update('t-1', { notes: 'x' }, [], ADMIN);
      const patch = updatePatch(trailersRepo);
      expect(patch).not.toHaveProperty('certXl');
      expect(patch).not.toHaveProperty('certXlValid');
    });

    it.each([
      ['Brak → Jest without an answer', NONE, { certXl: true }, 'TRAILER_CERT_XL_VALID_REQUIRED'],
      ['Jest with an explicit null', withCert(VALID), { certXlValid: null }, 'TRAILER_CERT_XL_VALID_REQUIRED'],
      ['Jest, certXl true + null', withCert(VALID), { certXl: true, certXlValid: null }, 'TRAILER_CERT_XL_VALID_REQUIRED'],
      ['certXlValid alone on «Brak»', NONE, { certXlValid: true }, 'TRAILER_CERT_XL_VALID_NOT_ALLOWED'],
      ['Jest → Brak with an answer', withCert(VALID), { certXl: false, certXlValid: false }, 'TRAILER_CERT_XL_VALID_NOT_ALLOWED'],
    ])('%s → 422 %s, nothing written', async (_label, stored, body, code) => {
      const { svc, trailersRepo, storage } = setup([stored]);
      await expect(extensionsOf(svc.update('t-1', body, [makeCertXlUpload()], ADMIN))).resolves.toEqual({
        code,
        field: 'certXlValid',
      });
      expect(trailersRepo.update).not.toHaveBeenCalled();
      expect(storage.put).not.toHaveBeenCalled();
    });

    it('the multipart PATCH «Brak» (certXl part only) clears certXlValid', async () => {
      const { svc, trailersRepo } = setup([withCert(VALID)]);
      const controller = new TrailersController(svc, fakeDataFillMode());
      const dto = await controller.update(ADMIN, 't-1', { certXl: 'false', certXlExpiresAt: '2027-01-01' }, {});
      expect(updatePatch(trailersRepo)).toMatchObject({ certXl: false, certXlValid: null });
      expect(dto).toMatchObject({ certXl: false, certXlValid: null });
    });
  });

  // Decision (e): a NEW staff-approved certificate turns «nieważny» into «ważny».
  describe('a new approved certificate → «Jest, ważny»', () => {
    const INVALID = makeTrailer({ id: 't-1', certXl: true, certXlValid: false });

    function lastAudit(store: AuditContextStore): Record<string, unknown> | undefined {
      return store.metadata;
    }

    it('PATCH as staff with a new file and no certXlValid → flipped in the transaction of the row, audited', async () => {
      const { svc, trailersRepo, attachmentsRepo } = setup([INVALID]);
      const store: AuditContextStore = { actor: { userId: 'u-actor', userRole: 'admin' }, ipAddress: null };
      const dto = await AuditContext.run(store, () =>
        svc.update('t-1', { notes: 'nowy skan' }, [makeCertXlUpload()], makeAuth('opiekun', 'op-1')),
      );
      expect(dto.certXlValid).toBe(true);
      expect(trailersRepo.transaction).toHaveBeenCalledTimes(1);
      expect(trailersRepo.markCertXlValid).toHaveBeenCalledWith('t-1');
      // The row insert ran inside the same transaction callback as the flip.
      const createOrder = (attachmentsRepo.create as jest.Mock).mock.invocationCallOrder[0]!;
      const flipOrder = (trailersRepo.markCertXlValid as jest.Mock).mock.invocationCallOrder[0]!;
      expect(createOrder).toBeLessThan(flipOrder);
      expect(lastAudit(store)).toMatchObject({
        certXlMarkedValid: { trailerId: 't-1', certXlValid: { before: false, after: true } },
      });
    });

    it('PATCH that sends certXlValid: false keeps «nieważny» — the form wins', async () => {
      const { svc, trailersRepo } = setup([INVALID]);
      const dto = await svc.update('t-1', { certXlValid: false }, [makeCertXlUpload()], ADMIN);
      expect(dto.certXlValid).toBe(false);
      expect(trailersRepo.markCertXlValid).not.toHaveBeenCalled();
    });

    it('PATCH by a carrier (pending file) does not flip', async () => {
      const { svc, trailersRepo } = setup([INVALID]);
      const dto = await svc.update('t-1', {}, [makeCertXlUpload()], makeAuth('przewoznik', 'u-c-1'));
      expect(dto.certXlValid).toBe(false);
      expect(trailersRepo.markCertXlValid).not.toHaveBeenCalled();
    });

    it('PATCH that turns certXl off and uploads a file does not flip («Brak» stays)', async () => {
      const { svc, trailersRepo } = setup([INVALID]);
      const dto = await svc.update('t-1', { certXl: false }, [makeCertXlUpload()], ADMIN);
      expect(dto).toMatchObject({ certXl: false, certXlValid: null });
      expect(trailersRepo.markCertXlValid).not.toHaveBeenCalled();
    });

    it('PATCH with two files flips once, on the LAST row', async () => {
      const { svc, trailersRepo, attachmentsRepo } = setup([INVALID]);
      await svc.update('t-1', {}, [makeCertXlUpload(), makeCertXlUpload()], ADMIN);
      expect(attachmentsRepo.create).toHaveBeenCalledTimes(2);
      expect(trailersRepo.transaction).toHaveBeenCalledTimes(1);
      const secondCreate = (attachmentsRepo.create as jest.Mock).mock.invocationCallOrder[1]!;
      const flip = (trailersRepo.markCertXlValid as jest.Mock).mock.invocationCallOrder[0]!;
      expect(secondCreate).toBeLessThan(flip);
    });

    it('a failed row insert rolls the flip back with it (same transaction) and removes the object', async () => {
      const { svc, trailersRepo, attachmentsRepo, storage } = setup([INVALID]);
      (attachmentsRepo.create as jest.Mock).mockRejectedValueOnce(new Error('insert failed'));
      await expect(svc.update('t-1', {}, [makeCertXlUpload()], ADMIN)).rejects.toThrow('insert failed');
      expect(trailersRepo.markCertXlValid).not.toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['«Jest, ważny» already', makeTrailer({ id: 't-1', certXl: true, certXlValid: true })],
      ['«Brak»', makeTrailer({ id: 't-1', certXl: false, certXlValid: null })],
    ])('PATCH on %s: no transaction, no flip', async (_label, stored) => {
      const { svc, trailersRepo } = setup([stored]);
      await svc.update('t-1', {}, [makeCertXlUpload()], ADMIN);
      expect(trailersRepo.transaction).not.toHaveBeenCalled();
      expect(trailersRepo.markCertXlValid).not.toHaveBeenCalled();
    });

    it('attachFile by staff (approved, «Dokumenty» tab) → «ważny», in one transaction with the row', async () => {
      const { svc, trailersRepo, attachmentsRepo } = setup([INVALID]);
      const store: AuditContextStore = { actor: { userId: 'u-actor', userRole: 'admin' }, ipAddress: null };
      await AuditContext.run(store, () =>
        svc.attachFile('t-1', 'cert_xl', makeCertXlUpload().file, {
          status: 'approved',
          uploadedById: 'u-actor',
          expiresAt: null,
        }),
      );
      expect(trailersRepo.transaction).toHaveBeenCalledTimes(1);
      expect(attachmentsRepo.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'approved', expiresAt: null }));
      expect(trailersRepo.markCertXlValid).toHaveBeenCalledWith('t-1');
      expect((await trailersRepo.findById('t-1'))?.certXlValid).toBe(true);
      expect(store.metadata).toMatchObject({ certXlMarkedValid: { trailerId: 't-1' } });
    });

    it('attachFile by a carrier (pending) does not flip — the verification approve will', async () => {
      const { svc, trailersRepo } = setup([INVALID]);
      await svc.attachFile('t-1', 'cert_xl', makeCertXlUpload().file, {
        status: 'pending',
        uploadedById: 'u-c-1',
        expiresAt: null,
      });
      expect(trailersRepo.transaction).not.toHaveBeenCalled();
      expect(trailersRepo.markCertXlValid).not.toHaveBeenCalled();
      expect((await trailersRepo.findById('t-1'))?.certXlValid).toBe(false);
    });
  });
});

// ── opiekun scope reads every owned carrier, not a capped page (docs/39 stage 0) ──

describe('TrailersService — opiekun scope', () => {
  const carriers = Array.from({ length: 250 }, (_, i) =>
    makeCarrier({ id: `c-${i}`, userId: `u-${i}`, login: `l${i}`, opiekunId: 'op-1' }),
  );

  it('an opiekun with more than 200 carriers can narrow to the oldest one', async () => {
    const trailersRepo = makeTrailersRepo([makeTrailer({ id: 't-old', carrierId: 'c-249' })]);
    const carriersRepo = makeCarriersRepo(carriers);
    const svc = build(trailersRepo, carriersRepo, makeTypesRepo());
    const out = await svc.list(makeAuth('opiekun', 'op-1'), { limit: 50, carrierId: 'c-249' });
    expect(out.items.map((t) => t.id)).toEqual(['t-old']);
    expect(carriersRepo.listIdsForOpiekun).toHaveBeenCalledWith('op-1');
    expect(carriersRepo.list).not.toHaveBeenCalled();
  });

  it('a carrier of another opiekun is still 403', async () => {
    const svc = build(
      makeTrailersRepo([]),
      makeCarriersRepo([...carriers, makeCarrier({ id: 'c-x', userId: 'u-x', opiekunId: 'op-2' })]),
      makeTypesRepo(),
    );
    await expect(
      svc.list(makeAuth('opiekun', 'op-1'), { limit: 50, carrierId: 'c-x' }),
    ).rejects.toThrow(ForbiddenException);
  });
});
