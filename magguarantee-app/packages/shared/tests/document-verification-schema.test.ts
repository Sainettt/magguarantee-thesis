// docs/30 stage 4 — the document verification contracts (queue item, list,
// count, filters, path target, reject body) and the carrier-scoped fleet
// upload bodies (docs/30 §3 rows 10, 11, 14; docs/14 §18.4).

import { describe, expect, it } from 'vitest';

import * as shared from '../src';
import {
  DOCUMENT_EXPIRY_NOT_ALLOWED,
  DOCUMENT_EXPIRY_REQUIRED,
  DOCUMENT_KINDS,
} from '../src/domain/document-expiry';
import {
  DOCUMENT_NOT_PENDING,
  DOCUMENT_REJECT_REASON_MAX,
  DOCUMENT_REJECT_REASON_MIN,
  DOCUMENT_REJECT_REASON_REQUIRED,
  DocumentVerificationCountSchema,
  DocumentVerificationFiltersSchema,
  DocumentVerificationItemSchema,
  DocumentVerificationListSchema,
  DocumentVerificationTargetSchema,
  RejectDocumentSchema,
} from '../src/schemas/document-verification';
import { DocumentKindSchema } from '../src/schemas/documents';
import { UploadDriverAttachmentSchema } from '../src/schemas/drivers';
import { UploadTrailerAttachmentSchema } from '../src/schemas/trailers';
import { UploadVehicleAttachmentSchema } from '../src/schemas/vehicles';

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';

function codesOf(r: { success: boolean; error?: { issues: unknown[] } }): unknown[] {
  if (r.success || !r.error) return [];
  return r.error.issues.map(
    (i) => (i as { params?: Record<string, unknown> }).params?.code,
  );
}

function item(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'vehicle',
    attachmentId: UUID,
    category: 'gps',
    fileName: 'umowa.pdf',
    size: 1024,
    mimeType: 'application/pdf',
    uploadedAt: '2026-10-27T09:14:00.000Z',
    carrier: { id: UUID2, name: 'Trans-Pol', login: 'TRANSPOL01' },
    entity: { kind: 'vehicle', id: UUID2, registration: 'WX 11113', sideNumber: '117' },
    // Vehicle documents have no expiry since 2026-11-12.
    expiresAt: null,
    status: 'pending',
    reviewedAt: null,
    rejectReason: null,
    expirySeverity: null,
    uploadedBy: { id: UUID2, login: 'TRANSPOL01', name: 'Jan Nowak' },
    ...overrides,
  };
}

describe('DocumentKindSchema', () => {
  it('is exactly DOCUMENT_KINDS', () => {
    expect(DocumentKindSchema.options).toEqual([...DOCUMENT_KINDS]);
    expect(DocumentKindSchema.safeParse('company').success).toBe(false);
  });
});

describe('DocumentVerificationItemSchema', () => {
  it('accepts a vehicle file with the vehicle entity', () => {
    expect(DocumentVerificationItemSchema.safeParse(item()).success).toBe(true);
  });

  it('the vehicle entity carries the side number (docs/32): null when unset, required on the wire', () => {
    const entity = { kind: 'vehicle', id: UUID2, registration: 'WX 11113' };
    expect(
      DocumentVerificationItemSchema.safeParse(item({ entity: { ...entity, sideNumber: null } })).success,
    ).toBe(true);
    expect(DocumentVerificationItemSchema.safeParse(item({ entity })).success).toBe(false);
  });

  it('accepts a company file (kind carrier, entity company) with a null carrier name', () => {
    const r = DocumentVerificationItemSchema.safeParse(
      item({
        kind: 'carrier',
        category: 'insurance',
        entity: { kind: 'company' },
        carrier: { id: UUID2, name: null, login: 'KOWAL' },
      }),
    );
    expect(r.success).toBe(true);
  });

  it('accepts trailer and driver files', () => {
    expect(
      DocumentVerificationItemSchema.safeParse(
        item({ kind: 'trailer', category: 'cert_xl', entity: { kind: 'trailer', id: UUID2, registration: 'WX 1234A' } }),
      ).success,
    ).toBe(true);
    expect(
      DocumentVerificationItemSchema.safeParse(
        item({ kind: 'driver', category: 'adr', entity: { kind: 'driver', id: UUID2, fullName: 'Jan Kowalski' } }),
      ).success,
    ).toBe(true);
  });

  it('rejects a category of another kind', () => {
    expect(DocumentVerificationItemSchema.safeParse(item({ category: 'insurance' })).success).toBe(false);
    expect(
      DocumentVerificationItemSchema.safeParse(
        item({ kind: 'carrier', category: 'gps', entity: { kind: 'company' } }),
      ).success,
    ).toBe(false);
  });

  it('rejects an entity that does not match the kind', () => {
    expect(DocumentVerificationItemSchema.safeParse(item({ entity: { kind: 'company' } })).success).toBe(false);
  });

  it('list + count envelopes', () => {
    expect(DocumentVerificationListSchema.safeParse({ items: [item()], total: 1 }).success).toBe(true);
    expect(DocumentVerificationCountSchema.safeParse({ pending: 0 }).success).toBe(true);
    expect(DocumentVerificationCountSchema.safeParse({ pending: -1 }).success).toBe(false);
  });
});

describe('DocumentVerificationFiltersSchema', () => {
  it('both filters optional; empty values count as absent', () => {
    expect(DocumentVerificationFiltersSchema.parse({})).toEqual({});
    expect(DocumentVerificationFiltersSchema.parse({ carrierId: '', kind: '' })).toEqual({
      carrierId: undefined,
      kind: undefined,
    });
    expect(DocumentVerificationFiltersSchema.parse({ carrierId: UUID, kind: 'driver' })).toEqual({
      carrierId: UUID,
      kind: 'driver',
    });
  });

  it('rejects a bad uuid, an unknown kind and unknown parameters', () => {
    expect(DocumentVerificationFiltersSchema.safeParse({ carrierId: 'x' }).success).toBe(false);
    expect(DocumentVerificationFiltersSchema.safeParse({ kind: 'company' }).success).toBe(false);
    expect(DocumentVerificationFiltersSchema.safeParse({ limit: '10' }).success).toBe(false);
  });
});

describe('DocumentVerificationTargetSchema', () => {
  it('kind ∈ DOCUMENT_KINDS, attachmentId uuid', () => {
    expect(DocumentVerificationTargetSchema.safeParse({ kind: 'trailer', attachmentId: UUID }).success).toBe(true);
    expect(DocumentVerificationTargetSchema.safeParse({ kind: 'trailers', attachmentId: UUID }).success).toBe(false);
    expect(DocumentVerificationTargetSchema.safeParse({ kind: 'trailer', attachmentId: '1' }).success).toBe(false);
  });
});

describe('RejectDocumentSchema', () => {
  it('trims the reason', () => {
    expect(RejectDocumentSchema.parse({ reason: '  Nieczytelny skan  ' })).toEqual({
      reason: 'Nieczytelny skan',
    });
  });

  it('keeps inner line breaks (the mail renders them pre-line)', () => {
    expect(RejectDocumentSchema.parse({ reason: 'Linia 1\nLinia 2' }).reason).toBe('Linia 1\nLinia 2');
  });

  it.each(['', '  ', 'ab', '  ab  '])('%j → business rule DOCUMENT_REJECT_REASON_REQUIRED', (reason) => {
    const r = RejectDocumentSchema.safeParse({ reason });
    expect(r.success).toBe(false);
    expect(codesOf(r)).toEqual([DOCUMENT_REJECT_REASON_REQUIRED]);
  });

  it('exactly the bounds are accepted', () => {
    expect(RejectDocumentSchema.safeParse({ reason: 'x'.repeat(DOCUMENT_REJECT_REASON_MIN) }).success).toBe(true);
    expect(RejectDocumentSchema.safeParse({ reason: 'x'.repeat(DOCUMENT_REJECT_REASON_MAX) }).success).toBe(true);
    expect(DOCUMENT_REJECT_REASON_MIN).toBe(3);
    expect(DOCUMENT_REJECT_REASON_MAX).toBe(500);
  });

  it('over the max is a shape issue (no params.code → 400)', () => {
    const r = RejectDocumentSchema.safeParse({ reason: 'x'.repeat(DOCUMENT_REJECT_REASON_MAX + 1) });
    expect(r.success).toBe(false);
    expect(codesOf(r)).toEqual([undefined]);
  });

  it('missing / non-string reason and unknown keys are shape issues', () => {
    for (const body of [{}, { reason: 42 }, { reason: null }]) {
      const r = RejectDocumentSchema.safeParse(body);
      expect(r.success).toBe(false);
      expect(codesOf(r)).not.toContain(DOCUMENT_REJECT_REASON_REQUIRED);
    }
    const extra = RejectDocumentSchema.safeParse({ reason: 'ok reason', extra: 1 });
    expect(extra.success).toBe(false);
  });
});

describe('carrier-scoped fleet upload bodies (docs/30 §3 row 10)', () => {
  it('driver/adr: a date is required (422 code), an empty part counts as absent', () => {
    const category = 'adr';
    expect(UploadDriverAttachmentSchema.parse({ category, expiresAt: '2027-03-31' })).toEqual({
      category,
      expiresAt: '2027-03-31',
    });
    for (const expiresAt of [undefined, null, '']) {
      const r = UploadDriverAttachmentSchema.safeParse({ category, expiresAt });
      expect(r.success).toBe(false);
      expect(codesOf(r)).toEqual([DOCUMENT_EXPIRY_REQUIRED]);
    }
  });

  // 2026-11-23 — certyfikat XL has no expiry (rule `none`): the generic rule
  // refuses a date (422 code), no date (absent / null / empty part) → null.
  it('trailer/cert_xl: no date since 2026-11-23 — blank → null, a date → 422 DOCUMENT_EXPIRY_NOT_ALLOWED', () => {
    const category = 'cert_xl';
    for (const expiresAt of [undefined, null, '']) {
      expect(UploadTrailerAttachmentSchema.parse({ category, expiresAt })).toEqual({ category, expiresAt: null });
    }
    expect(UploadTrailerAttachmentSchema.parse({ category })).toEqual({ category, expiresAt: null });
    const r = UploadTrailerAttachmentSchema.safeParse({ category, expiresAt: '2027-03-31' });
    expect(r.success).toBe(false);
    expect(codesOf(r)).toEqual([DOCUMENT_EXPIRY_NOT_ALLOWED]);
  });

  it.each(['gps', 'agreement'] as const)(
    'vehicle/%s: the body is the category alone — no expiry since 2026-11-12',
    (category) => {
      expect(UploadVehicleAttachmentSchema.parse({ category })).toEqual({ category });
      // The schema is strict: a date part is an unknown key here (the api drops
      // a legacy `expiresAt` before it — stale tabs, see the fleet controller).
      const r = UploadVehicleAttachmentSchema.safeParse({ category, expiresAt: '2027-03-31' });
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues).toEqual([
          expect.objectContaining({ code: 'unrecognized_keys', keys: ['expiresAt'] }),
        ]);
      }
    },
  );

  it('a category of another kind is a shape error', () => {
    expect(UploadVehicleAttachmentSchema.safeParse({ category: 'adr' }).success).toBe(false);
    expect(UploadTrailerAttachmentSchema.safeParse({ category: 'gps', expiresAt: '2027-03-31' }).success).toBe(false);
    expect(UploadDriverAttachmentSchema.safeParse({ category: 'cert_xl', expiresAt: '2027-03-31' }).success).toBe(false);
  });

  it('a malformed date is a shape error (no params.code)', () => {
    const r = UploadDriverAttachmentSchema.safeParse({ category: 'adr', expiresAt: '31.03.2027' });
    expect(r.success).toBe(false);
    expect(codesOf(r)).toEqual([undefined]);
  });

  it('unknown text parts are refused (strict)', () => {
    expect(
      UploadDriverAttachmentSchema.safeParse({ category: 'adr', expiresAt: '2027-03-31', status: 'approved' }).success,
    ).toBe(false);
  });
});

describe('packaging', () => {
  it('the barrel exports the stage-4 contracts', () => {
    expect(shared.DOCUMENT_NOT_PENDING).toBe(DOCUMENT_NOT_PENDING);
    expect(shared.RejectDocumentSchema).toBe(RejectDocumentSchema);
    expect(shared.DocumentVerificationItemSchema).toBe(DocumentVerificationItemSchema);
    expect(shared.DocumentKindSchema).toBe(DocumentKindSchema);
    expect(shared.UploadVehicleAttachmentSchema).toBe(UploadVehicleAttachmentSchema);
    expect(shared.UploadTrailerAttachmentSchema).toBe(UploadTrailerAttachmentSchema);
    expect(shared.UploadDriverAttachmentSchema).toBe(UploadDriverAttachmentSchema);
  });
});
