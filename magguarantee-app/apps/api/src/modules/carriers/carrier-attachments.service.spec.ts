import {
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type {
  CarrierAttachmentCategory,
  CarrierRegistryKind,
} from '@magguarantee/shared';

import type { UploadedFile } from '../../common/attachments';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { StorageService } from '../storage/storage.service';
import { CarrierAttachmentsService } from './carrier-attachments.service';
import type {
  CarrierAttachmentRow,
  CarrierAttachmentsRepository,
} from './carrier-attachments.repository';
import type { CarriersRepository } from './carriers.repository';
import { makeAuthUser } from '../../common/testing/make-auth-user';

/**
 * Service-layer tests for `CarrierAttachmentsService` (docs/30 §3 rows 1–5):
 * upload (expiry rule, status by uploader role, CEIDG / KRS must match the
 * carrier's kind, MinIO put → row insert with compensation), the staff expiry
 * edit, and the staging primitives of the multipart carrier form. The repos /
 * storage are jest-fn doubles, mirroring `carriers.service.spec.ts`.
 */

const NOW = new Date('2026-07-09T10:00:00.000Z');
const CARRIER_ID = 'c-1';

function opiekun(): AuthUser {
  return makeAuthUser('opiekun', {
    sub: 'u-actor',
    login: 'op1',
    email: 'op1@example.com',
    name: 'Op One',
    mustChangePassword: false,
  });
}

function przewoznik(): AuthUser {
  return makeAuthUser('przewoznik', {
    sub: 'u-carrier',
    login: 'trans',
    email: 'trans@example.com',
    name: 'Trans',
    mustChangePassword: false,
  });
}

function makeFile(overrides: Partial<UploadedFile> = {}): UploadedFile {
  return {
    fieldname: 'file',
    originalname: 'ocp-policy.pdf',
    mimetype: 'application/pdf',
    size: 1024,
    buffer: Buffer.from('bytes'),
    ...overrides,
  };
}

function makeAttachmentRow(
  category: CarrierAttachmentCategory,
  overrides: Partial<CarrierAttachmentRow> = {},
): CarrierAttachmentRow {
  return {
    id: 'att-1',
    carrierId: CARRIER_ID,
    category,
    storageKey: `carriers/${CARRIER_ID}/${category}/file.pdf`,
    fileName: 'ocp-policy.pdf',
    mimeType: 'application/pdf',
    size: 1024,
    uploadedById: 'u-actor',
    uploadedBy: { id: 'u-actor', login: 'op1', name: 'Op One' },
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

interface Mocks {
  service: CarrierAttachmentsService;
  carriers: { findById: jest.Mock };
  attachments: {
    create: jest.Mock;
    findById: jest.Mock;
    updateExpiry: jest.Mock;
    softDeleteCategories: jest.Mock;
    softDelete: jest.Mock;
  };
  storage: { put: jest.Mock; delete: jest.Mock; getObject: jest.Mock };
}

function setup(
  opts: {
    carrierExists?: boolean;
    registryKind?: CarrierRegistryKind | null;
    existing?: CarrierAttachmentRow;
  } = {},
): Mocks {
  const { carrierExists = true, registryKind = 'ceidg' } = opts;

  const carriers = {
    findById: jest.fn(async () =>
      carrierExists ? { id: CARRIER_ID, registryKind } : null,
    ),
  };
  const attachments = {
    create: jest.fn(
      async (input: {
        category: CarrierAttachmentCategory;
        expiresAt: Date | null;
        status: CarrierAttachmentRow['status'];
        uploadedById: string | null;
        storageKey: string;
      }) =>
        makeAttachmentRow(input.category, {
          expiresAt: input.expiresAt,
          status: input.status,
          uploadedById: input.uploadedById,
          storageKey: input.storageKey,
        }),
    ),
    findById: jest.fn(async () => opts.existing ?? null),
    updateExpiry: jest.fn(async (_id: string, expiresAt: Date | null) => ({
      ...(opts.existing ?? makeAttachmentRow('insurance')),
      expiresAt,
    })),
    softDeleteCategories: jest.fn(async () => 2),
    softDelete: jest.fn(async () => undefined),
  };
  const storage = {
    put: jest.fn(async () => undefined),
    delete: jest.fn(async () => undefined),
    getObject: jest.fn(async () => ({
      body: undefined as never,
      contentType: 'application/pdf',
      contentLength: 1,
    })),
  };

  const service = new CarrierAttachmentsService(
    carriers as unknown as CarriersRepository,
    attachments as unknown as CarrierAttachmentsRepository,
    storage as unknown as StorageService,
  );

  return { service, carriers, attachments, storage };
}

const OCP = { category: 'insurance' as const, expiresAt: '2027-03-31' };

describe('CarrierAttachmentsService.upload', () => {
  it('uploads a document: puts to MinIO then inserts the row with its expiry', async () => {
    const { service, attachments, storage } = setup();

    const dto = await service.upload(opiekun(), CARRIER_ID, OCP, makeFile());

    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(attachments.create).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'insurance',
        expiresAt: new Date('2027-03-31T00:00:00.000Z'),
        uploadedById: 'u-actor',
      }),
    );
    expect(dto).toMatchObject({ category: 'insurance', expiresAt: '2027-03-31' });
  });

  it('a staff upload is approved, a carrier upload waits for verification (pending)', async () => {
    const staff = setup();
    const staffDto = await staff.service.upload(opiekun(), CARRIER_ID, OCP, makeFile());
    expect(staff.attachments.create).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'approved' }),
    );
    expect(staffDto.status).toBe('approved');

    const carrier = setup();
    const carrierDto = await carrier.service.upload(przewoznik(), CARRIER_ID, OCP, makeFile());
    expect(carrier.attachments.create).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending', uploadedById: 'u-carrier' }),
    );
    expect(carrierDto.status).toBe('pending');
    // A pending file never signals — even with an expired date.
    expect(carrierDto.expirySeverity).toBeNull();
  });

  it('allows MULTIPLE documents in the same category (no single-doc rule)', async () => {
    const { service, attachments, storage } = setup();

    await service.upload(opiekun(), CARRIER_ID, OCP, makeFile());
    await service.upload(opiekun(), CARRIER_ID, OCP, makeFile({ originalname: 'ocp-2.pdf' }));

    expect(storage.put).toHaveBeenCalledTimes(2);
    expect(attachments.create).toHaveBeenCalledTimes(2);
  });

  it.each(['insurance', 'license', 'kreptd', 'cabotage_de_insurance'] as const)(
    'required-date category %s without a date → 422 DOCUMENT_EXPIRY_REQUIRED, no MinIO write',
    async (category) => {
      const { service, storage } = setup();
      const err = await service
        .upload(opiekun(), CARRIER_ID, { category, expiresAt: null }, makeFile())
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(extensions(err)).toMatchObject({ code: 'DOCUMENT_EXPIRY_REQUIRED', category });
      expect(storage.put).not.toHaveBeenCalled();
    },
  );

  it('optional-date category (other) accepts no date', async () => {
    const { service, attachments } = setup();
    await service.upload(opiekun(), CARRIER_ID, { category: 'other', expiresAt: null }, makeFile());
    expect(attachments.create).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'other', expiresAt: null }),
    );
  });

  it('a date on CEIDG / KRS → 422 DOCUMENT_EXPIRY_NOT_ALLOWED', async () => {
    const { service } = setup({ registryKind: 'krs' });
    const err = await service
      .upload(opiekun(), CARRIER_ID, { category: 'krs', expiresAt: '2027-01-01' }, makeFile())
      .catch((e: unknown) => e);
    expect(extensions(err)).toMatchObject({ code: 'DOCUMENT_EXPIRY_NOT_ALLOWED' });
  });

  it('a registry file of the carrier kind is stored without a date', async () => {
    const { service, attachments } = setup({ registryKind: 'krs' });
    await service.upload(przewoznik(), CARRIER_ID, { category: 'krs', expiresAt: null }, makeFile());
    expect(attachments.create).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'krs', expiresAt: null, status: 'pending' }),
    );
  });

  it.each([
    ['a foreign carrier (staff)', opiekun, 'approved'],
    ['a foreign carrier (the carrier itself)', przewoznik, 'pending'],
  ] as const)('a foreign-register file on %s is stored without a date (docs/40)', async (_label, who, status) => {
    const { service, attachments } = setup({ registryKind: 'foreign' });
    await service.upload(who(), CARRIER_ID, { category: 'foreign', expiresAt: null }, makeFile());
    expect(attachments.create).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'foreign', expiresAt: null, status }),
    );
  });

  it('a date on the foreign-register file → 422 DOCUMENT_EXPIRY_NOT_ALLOWED (rule none)', async () => {
    const { service, storage } = setup({ registryKind: 'foreign' });
    const err = await service
      .upload(opiekun(), CARRIER_ID, { category: 'foreign', expiresAt: '2027-01-01' }, makeFile())
      .catch((e: unknown) => e);
    expect(extensions(err)).toMatchObject({ code: 'DOCUMENT_EXPIRY_NOT_ALLOWED' });
    expect(storage.put).not.toHaveBeenCalled();
  });

  it.each([
    ['the other kind', 'ceidg' as const, 'krs' as const],
    ['no kind chosen yet', null, 'ceidg' as const],
    ['a foreign file on a KRS carrier', 'krs' as const, 'foreign' as const],
    ['a foreign file on a carrier without a kind', null, 'foreign' as const],
    ['a CEIDG file on a foreign carrier', 'foreign' as const, 'ceidg' as const],
  ])(
    'a registry file for %s → 422 CARRIER_REGISTRY_KIND_MISMATCH, no MinIO write',
    async (_label, registryKind, category) => {
      const { service, storage } = setup({ registryKind });
      const err = await service
        .upload(opiekun(), CARRIER_ID, { category, expiresAt: null }, makeFile())
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(extensions(err)).toMatchObject({ code: 'CARRIER_REGISTRY_KIND_MISMATCH' });
      expect(storage.put).not.toHaveBeenCalled();
    },
  );

  it('404 when the carrier does not exist (before any MinIO write)', async () => {
    const { service, storage } = setup({ carrierExists: false });

    await expect(
      service.upload(opiekun(), CARRIER_ID, OCP, makeFile()),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(storage.put).not.toHaveBeenCalled();
  });

  it('rejects a missing file with 404 and no MinIO write', async () => {
    const { service, storage, attachments } = setup();

    await expect(
      service.upload(opiekun(), CARRIER_ID, OCP, undefined),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(storage.put).not.toHaveBeenCalled();
    expect(attachments.create).not.toHaveBeenCalled();
  });

  it('removes the orphan object when the row insert fails', async () => {
    const { service, attachments, storage } = setup();
    attachments.create.mockRejectedValueOnce(new Error('db down'));

    await expect(
      service.upload(opiekun(), CARRIER_ID, OCP, makeFile()),
    ).rejects.toThrow('db down');

    expect(storage.put).toHaveBeenCalledTimes(1);
    // Compensating delete of the just-uploaded object.
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });

  it('a failed compensating delete is logged as ONE structured object and the original error still surfaces', async () => {
    // 2026-08-14 logging audit, item 21: no pino-style `(obj, 'msg')` call.
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { service, attachments, storage } = setup();
    attachments.create.mockRejectedValueOnce(new Error('db down'));
    storage.delete.mockRejectedValueOnce(new Error('minio down'));

    await expect(
      service.upload(opiekun(), CARRIER_ID, OCP, makeFile()),
    ).rejects.toThrow('db down');

    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toHaveLength(1);
    expect(error.mock.calls[0]![0]).toEqual({
      msg: 'failed to remove carrier attachment storage object',
      key: expect.stringMatching(/^carriers\//),
      err: { name: 'Error', message: 'minio down', stack: expect.any(String) },
    });
    error.mockRestore();
  });
});

describe('CarrierAttachmentsService.updateExpiry', () => {
  it('sets a new date on a required category', async () => {
    const existing = makeAttachmentRow('insurance', { expiresAt: new Date('2026-01-01T00:00:00Z') });
    const { service, attachments } = setup({ existing });
    const dto = await service.updateExpiry(CARRIER_ID, 'att-1', '2027-01-01');
    expect(attachments.updateExpiry).toHaveBeenCalledWith(
      'att-1',
      new Date('2027-01-01T00:00:00.000Z'),
    );
    expect(dto.expiresAt).toBe('2027-01-01');
  });

  it('clears the date of an optional category (other)', async () => {
    const existing = makeAttachmentRow('other', { expiresAt: new Date('2027-01-01T00:00:00Z') });
    const { service, attachments } = setup({ existing });
    await service.updateExpiry(CARRIER_ID, 'att-1', null);
    expect(attachments.updateExpiry).toHaveBeenCalledWith('att-1', null);
  });

  it('refuses null on a required category and any date on CEIDG / KRS', async () => {
    const required = setup({ existing: makeAttachmentRow('license') });
    expect(
      extensions(await required.service.updateExpiry(CARRIER_ID, 'att-1', null).catch((e: unknown) => e)),
    ).toMatchObject({ code: 'DOCUMENT_EXPIRY_REQUIRED' });

    const none = setup({ existing: makeAttachmentRow('ceidg') });
    expect(
      extensions(
        await none.service.updateExpiry(CARRIER_ID, 'att-1', '2027-01-01').catch((e: unknown) => e),
      ),
    ).toMatchObject({ code: 'DOCUMENT_EXPIRY_NOT_ALLOWED' });
    expect(none.attachments.updateExpiry).not.toHaveBeenCalled();
  });

  it('404 for an attachment of another carrier', async () => {
    const { service } = setup({
      existing: makeAttachmentRow('insurance', { carrierId: 'c-other' }),
    });
    await expect(
      service.updateExpiry(CARRIER_ID, 'att-1', '2027-01-01'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('CarrierAttachmentsService — moved kabotaż files keep their vehicle key', () => {
  it('download uses the row storageKey, never a rebuilt carrier path', async () => {
    const existing = makeAttachmentRow('cabotage_de_insurance', {
      storageKey: 'vehicles/v-9/cabotage_de_insurance/legacy.pdf',
    });
    const { service, storage } = setup({ existing });

    await service.download(CARRIER_ID, 'att-1');
    expect(storage.getObject).toHaveBeenCalledWith(
      'vehicles/v-9/cabotage_de_insurance/legacy.pdf',
    );
  });
});

// Decision 2026-11-04: a user delete never removes the MinIO object — the row
// is soft-deleted and the object stays under its storageKey (restorable).
describe('CarrierAttachmentsService.delete', () => {
  it('soft-deletes the row and keeps the storage object', async () => {
    const existing = makeAttachmentRow('cabotage_de_insurance', {
      storageKey: 'vehicles/v-9/cabotage_de_insurance/legacy.pdf',
    });
    const { service, attachments, storage } = setup({ existing });

    await service.delete(CARRIER_ID, 'att-1');

    expect(attachments.softDelete).toHaveBeenCalledWith('att-1');
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('404 for an attachment of another carrier — nothing is deleted', async () => {
    const { service, attachments, storage } = setup({
      existing: makeAttachmentRow('insurance', { carrierId: 'c-other' }),
    });

    await expect(service.delete(CARRIER_ID, 'att-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(attachments.softDelete).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });
});

describe('CarrierAttachmentsService — staging for the carrier form', () => {
  it('stageFiles puts every object; a midway failure removes the ones already stored', async () => {
    const { service, storage } = setup();
    storage.put
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('minio down'));
    await expect(
      service.stageFiles(CARRIER_ID, [
        { category: 'insurance', file: makeFile(), expiresAt: null },
        { category: 'ceidg', file: makeFile(), expiresAt: null },
      ]),
    ).rejects.toThrow('minio down');
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });

  it('insertStaged writes one row per staged file with the provenance', async () => {
    const { service, attachments } = setup();
    const staged = await service.stageFiles(CARRIER_ID, [
      { category: 'insurance', file: makeFile(), expiresAt: new Date('2027-01-01T00:00:00Z') },
    ]);
    await service.insertStaged(CARRIER_ID, staged, { status: 'approved', uploadedById: 'u-actor' });
    expect(attachments.create).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'insurance',
        storageKey: expect.stringMatching(/^carriers\/c-1\/insurance\//),
        status: 'approved',
        uploadedById: 'u-actor',
      }),
    );
  });
});

function extensions(err: unknown): Record<string, unknown> {
  if (!(err instanceof UnprocessableEntityException)) return {};
  const body = err.getResponse() as { extensions?: Record<string, unknown> };
  return body.extensions ?? {};
}
