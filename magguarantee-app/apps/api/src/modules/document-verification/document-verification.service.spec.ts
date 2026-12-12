// DocumentVerificationService (docs/30 §3 rows 3, 11, 14, decision A;
// docs/14 §19.4): queue order + filters pass-through, count, download of any
// status, approve / reject (conditional update, 409 incl. the lost race, 404),
// the audit context of a decision, and the rejection mail (CTA by the
// carrier's effective permissions, skipped without a mailbox).

import { Readable } from 'node:stream';

import {
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { DOCUMENT_NOT_PENDING } from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { Env } from '../../config/env.schema';
import type { MailService } from '../mail/mail.service';
import type { PendingMarksService } from '../pending-marks/pending-marks.service';
import type { StorageService } from '../storage/storage.service';
import type {
  CarrierRecipientRow,
  DocumentVerificationRepository,
  DocumentVerificationRow,
} from './document-verification.repository';
import { DocumentVerificationService } from './document-verification.service';

const VERIFIER = makeAuthUser('pracownik', { sub: 'u-verifier' });
const CARRIER_ID = 'c-1';

function row(overrides: Partial<DocumentVerificationRow> = {}): DocumentVerificationRow {
  return {
    kind: 'vehicle',
    id: 'att-v1',
    category: 'gps',
    entity: { kind: 'vehicle', id: 'veh-1', registration: 'WX 11113', sideNumber: '117' },
    storageKey: 'vehicles/veh-1/gps/f.pdf',
    fileName: 'umowa.pdf',
    mimeType: 'application/pdf',
    size: 2048,
    expiresAt: new Date('2027-12-31T00:00:00.000Z'),
    status: 'pending',
    reviewedAt: null,
    rejectReason: null,
    createdAt: new Date('2026-10-27T08:14:00.000Z'),
    uploadedBy: { id: 'u-carrier', login: 'TRANSPOL01', name: 'Jan Nowak' },
    carrier: { id: CARRIER_ID, company: 'Trans-Pol Sp. z o.o.', userName: 'Trans-Pol', login: 'TRANSPOL01' },
    ...overrides,
  } as DocumentVerificationRow;
}

function companyRow(overrides: Partial<DocumentVerificationRow> = {}): DocumentVerificationRow {
  return row({
    kind: 'carrier',
    id: 'att-c1',
    category: 'krs',
    entity: { kind: 'company' },
    expiresAt: null,
    storageKey: 'carriers/c-1/krs/f.pdf',
    ...overrides,
  } as Partial<DocumentVerificationRow>);
}

function recipient(overrides: Partial<CarrierRecipientRow> = {}): CarrierRecipientRow {
  return {
    userId: 'u-carrier',
    email: 'biuro@trans-pol.pl',
    role: 'przewoznik',
    lider: false,
    extraPermissions: [],
    deniedPermissions: [],
    ...overrides,
  };
}

function harness(opts: { mail?: boolean } = {}) {
  const repo = {
    listPending: jest.fn(async (): Promise<DocumentVerificationRow[]> => []),
    countPending: jest.fn(async () => 0),
    findVisible: jest.fn(async (): Promise<DocumentVerificationRow | null> => null),
    decide: jest.fn(async () => 1),
    carrierRecipient: jest.fn(async (): Promise<CarrierRecipientRow | null> => recipient()),
    // 2026-11-23 — «nieważny» → «ważny»; default: the trailer was «nieważny».
    markTrailerCertXlValid: jest.fn(async (_trailerId: string) => true),
  };
  const object = { body: Readable.from([Buffer.from('%PDF')]), contentType: 'application/pdf', contentLength: 4 };
  const storage = { getObject: jest.fn(async () => object) };
  const enqueue = jest.fn(async () => undefined);
  const mail = { enqueueDocumentRejectedCarrier: enqueue };
  const config = { get: jest.fn(() => 'https://app.example.com/') };
  const dropStale = jest.fn(async (): Promise<string[] | null> => null);
  const service = new DocumentVerificationService(
    repo as unknown as DocumentVerificationRepository,
    storage as unknown as StorageService,
    { dropStale } as unknown as PendingMarksService,
    opts.mail === false ? undefined : (mail as unknown as MailService),
    config as unknown as ConfigService<Env, true>,
  );
  return { service, repo, storage, enqueue, object, dropStale };
}

/** Runs `fn` inside an audit context like the interceptor would, returns the store. */
async function audited<T>(fn: () => Promise<T>): Promise<{ result: T; store: AuditContextStore }> {
  const store: AuditContextStore = { actor: { userId: VERIFIER.sub, userRole: 'pracownik' }, ipAddress: null };
  const result = await AuditContext.run(store, fn);
  return { result, store };
}

/** Flushes the fire-and-forget enqueue continuation. */
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

beforeAll(() => {
  Logger.overrideLogger(false);
});

describe('list / count', () => {
  it('passes the filters through and sorts all tables oldest first, then id', async () => {
    const h = harness();
    const late = row({ id: 'b', createdAt: new Date('2026-10-28T10:00:00Z') });
    const early = companyRow({ id: 'z', createdAt: new Date('2026-10-26T10:00:00Z') });
    const sameA = row({ id: 'a', createdAt: new Date('2026-10-27T10:00:00Z') });
    const sameC = row({ id: 'c', createdAt: new Date('2026-10-27T10:00:00Z') });
    h.repo.listPending.mockResolvedValue([late, sameC, early, sameA]);

    const out = await h.service.list({ carrierId: CARRIER_ID, kind: undefined });

    expect(h.repo.listPending).toHaveBeenCalledWith({ carrierId: CARRIER_ID, kind: undefined });
    expect(out.items.map((i) => i.attachmentId)).toEqual(['z', 'a', 'c', 'b']);
    expect(out.total).toBe(4);
  });

  it('maps a row to the wire item (carrier label, entity, lifecycle, uploadedAt)', async () => {
    const h = harness();
    h.repo.listPending.mockResolvedValue([row()]);

    const { items } = await h.service.list({});

    expect(items[0]).toEqual({
      kind: 'vehicle',
      attachmentId: 'att-v1',
      category: 'gps',
      fileName: 'umowa.pdf',
      size: 2048,
      mimeType: 'application/pdf',
      uploadedAt: '2026-10-27T08:14:00.000Z',
      carrier: { id: CARRIER_ID, name: 'Trans-Pol', login: 'TRANSPOL01' },
      entity: { kind: 'vehicle', id: 'veh-1', registration: 'WX 11113', sideNumber: '117' },
      expiresAt: '2027-12-31',
      status: 'pending',
      reviewedAt: null,
      rejectReason: null,
      // Alert severity is for approved files only.
      expirySeverity: null,
      uploadedBy: { id: 'u-carrier', login: 'TRANSPOL01', name: 'Jan Nowak' },
    });
  });

  it('carrier name falls back to the company, then null (login stays separate)', async () => {
    const h = harness();
    h.repo.listPending.mockResolvedValue([
      row({ id: '1', carrier: { id: 'c', company: 'Firma', userName: null, login: 'L1' } }),
      row({ id: '2', carrier: { id: 'c', company: null, userName: null, login: 'L2' } }),
    ]);

    const { items } = await h.service.list({});

    expect(items.map((i) => i.carrier)).toEqual([
      { id: 'c', name: 'Firma', login: 'L1' },
      { id: 'c', name: null, login: 'L2' },
    ]);
  });

  it('count is the repository count of every pending file', async () => {
    const h = harness();
    h.repo.countPending.mockResolvedValue(12);

    await expect(h.service.count()).resolves.toEqual({ pending: 12 });
  });
});

describe('download', () => {
  it('streams a visible file of any status by its storageKey', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValue(row({ status: 'approved', storageKey: 'vehicles/old/key.pdf' }));

    const out = await h.service.download('vehicle', 'att-v1');

    expect(h.repo.findVisible).toHaveBeenCalledWith('vehicle', 'att-v1');
    expect(h.storage.getObject).toHaveBeenCalledWith('vehicles/old/key.pdf');
    expect(out).toMatchObject({ fileName: 'umowa.pdf', mimeType: 'application/pdf', category: 'gps', carrierId: CARRIER_ID });
  });

  it('404 for an unknown / deleted file', async () => {
    const h = harness();
    await expect(h.service.download('driver', 'nope')).rejects.toBeInstanceOf(NotFoundException);
    expect(h.storage.getObject).not.toHaveBeenCalled();
  });
});

describe('approve', () => {
  it('writes the decision conditionally and returns the approved item', async () => {
    const h = harness();
    h.repo.findVisible
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(row({ status: 'approved', reviewedAt: new Date('2026-10-30T09:00:00Z') }));

    const { result } = await audited(() => h.service.approve(VERIFIER, 'vehicle', 'att-v1'));

    expect(h.repo.decide).toHaveBeenCalledWith('vehicle', 'att-v1', {
      status: 'approved',
      reviewedById: 'u-verifier',
      reviewedAt: expect.any(Date),
      rejectReason: null,
    });
    expect(result).toMatchObject({ attachmentId: 'att-v1', status: 'approved', reviewedAt: '2026-10-30T09:00:00.000Z' });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('audit context: target model of the kind, lifecycle before, { kind, carrierId, category }', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(companyRow()).mockResolvedValueOnce(companyRow({ status: 'approved' }));

    const { store } = await audited(() => h.service.approve(VERIFIER, 'carrier', 'att-c1'));

    expect(store.targetType).toBe('CarrierAttachment');
    expect(store.before).toEqual({
      attachmentId: 'att-c1',
      status: 'pending',
      reviewedAt: null,
      rejectReason: null,
      expiresAt: null,
    });
    expect(store.metadata).toEqual({ kind: 'carrier', carrierId: CARRIER_ID, category: 'krs' });
  });

  it.each(['approved', 'rejected'] as const)('409 DOCUMENT_NOT_PENDING on a %s file, nothing written', async (status) => {
    const h = harness();
    h.repo.findVisible.mockResolvedValue(row({ status }));

    const err = await h.service.approve(VERIFIER, 'vehicle', 'att-v1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      extensions: { code: DOCUMENT_NOT_PENDING, status },
    });
    expect(h.repo.decide).not.toHaveBeenCalled();
  });

  it('409 when the conditional update loses the race (0 rows changed)', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValue(row());
    h.repo.decide.mockResolvedValue(0);

    const err = await h.service.approve(VERIFIER, 'vehicle', 'att-v1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ extensions: { code: DOCUMENT_NOT_PENDING } });
  });

  it('404 for an unknown / deleted file', async () => {
    const h = harness();
    await expect(h.service.approve(VERIFIER, 'trailer', 'nope')).rejects.toBeInstanceOf(NotFoundException);
    expect(h.repo.decide).not.toHaveBeenCalled();
  });
});

describe('reject', () => {
  function rejectedOnce(h: ReturnType<typeof harness>, base: DocumentVerificationRow): void {
    h.repo.findVisible
      .mockResolvedValueOnce(base)
      .mockResolvedValueOnce({ ...base, status: 'rejected', rejectReason: 'Nieczytelny skan', reviewedAt: new Date('2026-10-30T09:00:00Z') } as DocumentVerificationRow);
  }

  it('writes rejected + reason, returns the item, audit metadata carries the reason', async () => {
    const h = harness();
    rejectedOnce(h, row());

    const { result, store } = await audited(() =>
      h.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan'),
    );

    expect(h.repo.decide).toHaveBeenCalledWith('vehicle', 'att-v1', {
      status: 'rejected',
      reviewedById: 'u-verifier',
      reviewedAt: expect.any(Date),
      rejectReason: 'Nieczytelny skan',
    });
    expect(result).toMatchObject({ status: 'rejected', rejectReason: 'Nieczytelny skan' });
    expect(store.targetType).toBe('VehicleAttachment');
    expect(store.metadata).toEqual({
      kind: 'vehicle',
      carrierId: CARRIER_ID,
      category: 'gps',
      reason: 'Nieczytelny skan',
    });
  });

  it('carrier WITH carrier_documents.add (B6 grant) → mail with the CTA to /carrier/dokumenty', async () => {
    const h = harness();
    rejectedOnce(h, row());
    h.repo.carrierRecipient.mockResolvedValue(
      recipient({ extraPermissions: ['carrier_documents.read', 'carrier_documents.add'] }),
    );

    await h.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan');
    await flush();

    expect(h.repo.carrierRecipient).toHaveBeenCalledWith(CARRIER_ID);
    expect(h.enqueue).toHaveBeenCalledWith(
      'biuro@trans-pol.pl',
      {
        documentLabel: 'Umowa GPS',
        // docs/32 — the tractor by `formatVehicleLabel`, the carrier sees it too.
        entity: { label: 'Ciągnik', value: 'WX 11113 · 117' },
        fileName: 'umowa.pdf',
        expiresAt: '31.12.2027',
        // 08:14 UTC = 09:14 Warsaw, same day.
        uploadedAt: '27.10.2026',
        reason: 'Nieczytelny skan',
        uploadUrl: 'https://app.example.com/carrier/dokumenty',
      },
      { triggeredById: 'u-verifier', target: { type: 'VehicleAttachment', key: 'att-v1' } },
    );
  });

  it('a tractor without a side number is named by its plate alone (docs/32)', async () => {
    const h = harness();
    rejectedOnce(
      h,
      row({ entity: { kind: 'vehicle', id: 'veh-1', registration: 'WX 11113', sideNumber: null } }),
    );
    h.repo.carrierRecipient.mockResolvedValue(recipient());

    await h.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan');
    await flush();

    const props = (h.enqueue.mock.calls[0] as unknown as [string, { entity: unknown }])[1];
    expect(props.entity).toEqual({ label: 'Ciągnik', value: 'WX 11113' });
  });

  it('carrier WITHOUT the add right (or with it denied) → no CTA, the opiekun note branch', async () => {
    for (const r of [
      recipient(),
      recipient({ extraPermissions: ['carrier_documents.read'] }),
      recipient({ extraPermissions: ['carrier_documents.add'], deniedPermissions: ['carrier_documents.add'] }),
    ]) {
      const h = harness();
      rejectedOnce(h, companyRow());
      h.repo.carrierRecipient.mockResolvedValue(r);

      await h.service.reject(VERIFIER, 'carrier', 'att-c1', 'To nie jest odpis KRS');
      await flush();

      const props = (h.enqueue.mock.calls[0] as unknown as [string, { uploadUrl: string | null; entity: unknown; expiresAt: unknown; documentLabel: string }])[1];
      expect(props.uploadUrl).toBeNull();
      expect(props.entity).toBeNull();
      expect(props.expiresAt).toBeNull();
      expect(props.documentLabel).toBe('KRS');
    }
  });

  it('upload day is the Warsaw calendar day (late-evening UTC upload)', async () => {
    const h = harness();
    // 2026-10-27 23:30 UTC = 2026-10-28 00:30 Warsaw (CET after the 25.10 switch).
    rejectedOnce(h, row({ createdAt: new Date('2026-10-27T23:30:00Z') }));

    await h.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan');
    await flush();

    const props = (h.enqueue.mock.calls[0] as unknown as [string, { uploadedAt: string }])[1];
    expect(props.uploadedAt).toBe('28.10.2026');
  });

  it('no mailbox → warn, no mail, the rejection still stands', async () => {
    for (const r of [null, recipient({ email: 'not-an-email' })]) {
      const h = harness();
      rejectedOnce(h, row());
      h.repo.carrierRecipient.mockResolvedValue(r);

      const out = await h.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan');

      expect(out.status).toBe('rejected');
      expect(h.repo.decide).toHaveBeenCalledTimes(1);
      expect(h.enqueue).not.toHaveBeenCalled();
    }
  });

  it('a failing enqueue is logged, never thrown — the decision stands', async () => {
    const h = harness();
    rejectedOnce(h, row());
    h.enqueue.mockRejectedValue(new Error('redis down'));

    await expect(h.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan')).resolves.toMatchObject({
      status: 'rejected',
    });
    await flush();
  });

  it('without a MailService (unit wiring) the reject still works', async () => {
    const h = harness({ mail: false });
    rejectedOnce(h, row());

    await expect(h.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan')).resolves.toMatchObject({
      status: 'rejected',
    });
    expect(h.repo.carrierRecipient).not.toHaveBeenCalled();
  });

  it('409 on a non-pending file and on a lost race — no mail', async () => {
    const h1 = harness();
    h1.repo.findVisible.mockResolvedValue(row({ status: 'approved' }));
    await expect(h1.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan')).rejects.toBeInstanceOf(ConflictException);

    const h2 = harness();
    h2.repo.findVisible.mockResolvedValue(row());
    h2.repo.decide.mockResolvedValue(0);
    await expect(h2.service.reject(VERIFIER, 'vehicle', 'att-v1', 'Nieczytelny skan')).rejects.toBeInstanceOf(ConflictException);

    await flush();
    expect(h1.enqueue).not.toHaveBeenCalled();
    expect(h2.enqueue).not.toHaveBeenCalled();
  });

  it('404 for an unknown / deleted file', async () => {
    const h = harness();
    await expect(h.service.reject(VERIFIER, 'driver', 'nope', 'Nieczytelny skan')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('approve / reject — «Do uzupełnienia» file marks (docs/37 §4.6)', () => {
  it.each([
    ['vehicle', row(), 'veh-1'],
    [
      'trailer',
      row({ kind: 'trailer', category: 'cert_xl', entity: { kind: 'trailer', id: 'tr-1', registration: 'NA 1' } } as Partial<DocumentVerificationRow>),
      'tr-1',
    ],
    [
      'driver',
      row({ kind: 'driver', category: 'adr', entity: { kind: 'driver', id: 'dr-1', fullName: 'Jan Nowak' } } as Partial<DocumentVerificationRow>),
      'dr-1',
    ],
  ] as const)('approving a %s file re-checks that record\'s non-field marks, after the decision', async (kind, pending, entityId) => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...pending, status: 'approved' } as DocumentVerificationRow);
    await audited(() => h.service.approve(VERIFIER, kind, pending.id));
    expect(h.dropStale).toHaveBeenCalledWith(kind, entityId);
    expect(h.repo.decide.mock.invocationCallOrder[0]!).toBeLessThan(h.dropStale.mock.invocationCallOrder[0]!);
  });

  it('a company file has no non-field marks — nothing re-checked', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(companyRow()).mockResolvedValueOnce(companyRow({ status: 'approved' }));
    await audited(() => h.service.approve(VERIFIER, 'carrier', 'att-c1'));
    expect(h.dropStale).not.toHaveBeenCalled();
  });

  it('a rejection never drops a mark (a rejected file never counts)', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(row()).mockResolvedValueOnce(row({ status: 'rejected', rejectReason: 'nieczytelny' }));
    await audited(() => h.service.reject(VERIFIER, 'vehicle', 'att-v1', 'nieczytelny'));
    expect(h.dropStale).not.toHaveBeenCalled();
  });

  it('a decision lost to another verifier (409) re-checks nothing', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(row());
    h.repo.decide.mockResolvedValueOnce(0);
    await expect(audited(() => h.service.approve(VERIFIER, 'vehicle', 'att-v1'))).rejects.toBeDefined();
    expect(h.dropStale).not.toHaveBeenCalled();
  });
});

// Owner decision 2026-11-23 (e): an approved certyfikat XL turns its trailer
// «Jest, nieważny» into «Jest, ważny» — in the approve transaction, before the
// marks re-check; noted on the audit row. Never on a rejection, never for
// another kind.
describe('approve — certyfikat XL → «Jest, ważny» (2026-11-23)', () => {
  const XL = row({
    kind: 'trailer',
    id: 'att-xl',
    category: 'cert_xl',
    entity: { kind: 'trailer', id: 'tr-1', registration: 'NA 1' },
    expiresAt: null,
  } as Partial<DocumentVerificationRow>);

  it('flips the trailer after the decision, before the marks re-check, and audits it', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(XL).mockResolvedValueOnce({ ...XL, status: 'approved' } as DocumentVerificationRow);
    const { store } = await audited(() => h.service.approve(VERIFIER, 'trailer', 'att-xl'));
    expect(h.repo.markTrailerCertXlValid).toHaveBeenCalledWith('tr-1');
    const decide = h.repo.decide.mock.invocationCallOrder[0]!;
    const flip = h.repo.markTrailerCertXlValid.mock.invocationCallOrder[0]!;
    const marks = h.dropStale.mock.invocationCallOrder[0]!;
    expect(decide).toBeLessThan(flip);
    expect(flip).toBeLessThan(marks);
    expect(store.metadata).toMatchObject({
      kind: 'trailer',
      category: 'cert_xl',
      certXlMarkedValid: { trailerId: 'tr-1', certXlValid: { before: false, after: true } },
    });
  });

  it('a trailer already «ważny» or on «Brak» (no row changed) → no audit note', async () => {
    const h = harness();
    h.repo.markTrailerCertXlValid.mockResolvedValueOnce(false);
    h.repo.findVisible.mockResolvedValueOnce(XL).mockResolvedValueOnce({ ...XL, status: 'approved' } as DocumentVerificationRow);
    const { store } = await audited(() => h.service.approve(VERIFIER, 'trailer', 'att-xl'));
    expect(h.repo.markTrailerCertXlValid).toHaveBeenCalledWith('tr-1');
    expect(store.metadata).not.toHaveProperty('certXlMarkedValid');
  });

  it('a rejected certyfikat XL never flips', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(XL).mockResolvedValueOnce({ ...XL, status: 'rejected', rejectReason: 'zły plik' } as DocumentVerificationRow);
    await audited(() => h.service.reject(VERIFIER, 'trailer', 'att-xl', 'zły plik'));
    expect(h.repo.markTrailerCertXlValid).not.toHaveBeenCalled();
  });

  it('a decision lost to another verifier (409) flips nothing', async () => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(XL);
    h.repo.decide.mockResolvedValueOnce(0);
    await expect(audited(() => h.service.approve(VERIFIER, 'trailer', 'att-xl'))).rejects.toBeInstanceOf(ConflictException);
    expect(h.repo.markTrailerCertXlValid).not.toHaveBeenCalled();
  });

  it.each([
    ['vehicle', row()],
    ['driver', row({ kind: 'driver', category: 'adr', entity: { kind: 'driver', id: 'dr-1', fullName: 'Jan Nowak' } } as Partial<DocumentVerificationRow>)],
    ['carrier', companyRow()],
  ] as const)('approving a %s file never touches a trailer', async (kind, pending) => {
    const h = harness();
    h.repo.findVisible.mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...pending, status: 'approved' } as DocumentVerificationRow);
    await audited(() => h.service.approve(VERIFIER, kind, pending.id));
    expect(h.repo.markTrailerCertXlValid).not.toHaveBeenCalled();
  });
});
