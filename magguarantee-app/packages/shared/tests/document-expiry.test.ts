// docs/30 §3 rows 1, 3, 4, 7 — the expiry rule table, the effective file, the
// approved-only severity and the carrier's missing mandatory documents.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  CARRIER_MISSING_DOCUMENTS,
  CARRIER_REGISTRY_KINDS,
  DOCUMENT_CATEGORIES,
  DOCUMENT_EXPIRY_NOT_ALLOWED,
  DOCUMENT_EXPIRY_REQUIRED,
  DOCUMENT_EXPIRY_RULE,
  DOCUMENT_KINDS,
  datedDocumentCategories,
  documentExpirySeverity,
  documentStatusForUploader,
  effectiveDocument,
  expiresAtSchemaFor,
  expiryRuleFor,
  isDatedDocumentCategory,
  isRegistryCategory,
  missingCarrierDocuments,
  refineExpiresAt,
  type DocumentExpiryRule,
  type DocumentFileLike,
} from '../src/domain/document-expiry';
import { AlertDocTypeSchema } from '../src/schemas/alerts';

// 2026-10-29 12:00 Warsaw (CET, UTC+1) — a plain mid-day instant.
const NOW = new Date('2026-10-29T11:00:00.000Z');

describe('DOCUMENT_EXPIRY_RULE', () => {
  it('requires a date on every category except carrier other / ceidg / krs / foreign, the vehicle documents and certyfikat XL', () => {
    const optional: string[] = [];
    const none: string[] = [];
    for (const kind of DOCUMENT_KINDS) {
      for (const category of DOCUMENT_CATEGORIES[kind]) {
        const rule = (
          DOCUMENT_EXPIRY_RULE[kind] as Record<string, DocumentExpiryRule>
        )[category];
        if (rule === 'optional') optional.push(`${kind}.${category}`);
        if (rule === 'none') none.push(`${kind}.${category}`);
      }
    }
    expect(optional).toEqual(['carrier.other']);
    expect(none).toEqual([
      'carrier.ceidg',
      'carrier.krs',
      'carrier.foreign',
      'vehicle.gps',
      'vehicle.agreement',
      'trailer.cert_xl',
    ]);
  });

  it('umowa GPS and porozumienie have no expiry (2026-11-12)', () => {
    expect(expiryRuleFor('vehicle', 'gps')).toBe('none');
    expect(expiryRuleFor('vehicle', 'agreement')).toBe('none');
  });

  it('certyfikat XL has no expiry (2026-11-23) — validity is Trailer.certXlValid', () => {
    expect(expiryRuleFor('trailer', 'cert_xl')).toBe('none');
    expect(isDatedDocumentCategory('trailer', 'cert_xl')).toBe(false);
  });

  it('has a rule for every category of every kind', () => {
    for (const kind of DOCUMENT_KINDS) {
      const keys = Object.keys(DOCUMENT_EXPIRY_RULE[kind]).sort();
      expect(keys).toEqual([...DOCUMENT_CATEGORIES[kind]].sort());
    }
  });

  it('expiryRuleFor reads the table', () => {
    expect(expiryRuleFor('carrier', 'insurance')).toBe('required');
    expect(expiryRuleFor('carrier', 'cabotage_de_insurance')).toBe('required');
    expect(expiryRuleFor('carrier', 'other')).toBe('optional');
    expect(expiryRuleFor('carrier', 'krs')).toBe('none');
    expect(expiryRuleFor('vehicle', 'gps')).toBe('none');
    expect(expiryRuleFor('vehicle', 'agreement')).toBe('none');
    expect(expiryRuleFor('trailer', 'cert_xl')).toBe('none');
    expect(expiryRuleFor('driver', 'adr')).toBe('required');
  });

  it('every dated category has an alert docType (kind.category) — and only those', () => {
    for (const kind of DOCUMENT_KINDS) {
      for (const category of DOCUMENT_CATEGORIES[kind]) {
        const rule = (
          DOCUMENT_EXPIRY_RULE[kind] as Record<string, DocumentExpiryRule>
        )[category];
        const parsed = AlertDocTypeSchema.safeParse(`${kind}.${category}`);
        expect(parsed.success).toBe(rule !== 'none');
      }
    }
    expect(AlertDocTypeSchema.options).not.toContain('vehicle.gps');
    expect(AlertDocTypeSchema.options).not.toContain('vehicle.agreement');
    expect(AlertDocTypeSchema.options).not.toContain('trailer.cert_xl');
    // The fuel card is an entity field, not a document file — it stays.
    expect(AlertDocTypeSchema.options).toContain('vehicle_fuel_card');
  });
});

describe('isDatedDocumentCategory / datedDocumentCategories', () => {
  it('a category is dated iff its rule is required or optional', () => {
    for (const kind of DOCUMENT_KINDS) {
      for (const category of DOCUMENT_CATEGORIES[kind]) {
        const rule = (
          DOCUMENT_EXPIRY_RULE[kind] as Record<string, DocumentExpiryRule>
        )[category];
        expect(isDatedDocumentCategory(kind, category)).toBe(rule !== 'none');
      }
    }
  });

  it('lists the dated categories per kind, in the DB enum order', () => {
    expect(datedDocumentCategories('carrier')).toEqual([
      'insurance',
      'license',
      'kreptd',
      'cabotage_de_insurance',
      'other',
    ]);
    expect(datedDocumentCategories('vehicle')).toEqual([]);
    expect(datedDocumentCategories('trailer')).toEqual([]);
    expect(datedDocumentCategories('driver')).toEqual(['adr']);
  });

  it('an unknown category string (a stray DB value) is not dated', () => {
    expect(isDatedDocumentCategory('vehicle', 'cabotage_de_insurance')).toBe(false);
    expect(isDatedDocumentCategory('carrier', '')).toBe(false);
  });
});

describe('documentStatusForUploader', () => {
  it('a carrier upload waits for verification, a staff upload is approved', () => {
    expect(documentStatusForUploader('przewoznik')).toBe('pending');
    for (const role of ['admin', 'opiekun', 'pracownik']) {
      expect(documentStatusForUploader(role)).toBe('approved');
    }
  });
});

/** Runs `refineExpiresAt` through a throwaway schema; returns issue codes. */
function check(rule: DocumentExpiryRule, value: unknown) {
  const schema = z.unknown().superRefine((v, ctx) => refineExpiresAt(rule, v, ctx));
  const r = schema.safeParse(value);
  if (r.success) return { ok: true as const, codes: [] as unknown[] };
  return {
    ok: false as const,
    codes: r.error.issues.map(
      (i) => (i as { params?: Record<string, unknown> }).params?.code,
    ),
    paths: r.error.issues.map((i) => i.path.join('.')),
  };
}

describe('refineExpiresAt', () => {
  it('required: blank → DOCUMENT_EXPIRY_REQUIRED, a date passes', () => {
    for (const blank of [undefined, null, '']) {
      expect(check('required', blank)).toMatchObject({
        ok: false,
        codes: [DOCUMENT_EXPIRY_REQUIRED],
      });
    }
    expect(check('required', '2027-01-31').ok).toBe(true);
  });

  it('optional: blank or a date pass', () => {
    for (const v of [undefined, null, '', '2027-01-31']) {
      expect(check('optional', v).ok).toBe(true);
    }
  });

  it('none: blank passes, any value → DOCUMENT_EXPIRY_NOT_ALLOWED', () => {
    for (const blank of [undefined, null, '']) {
      expect(check('none', blank).ok).toBe(true);
    }
    expect(check('none', '2027-01-31')).toMatchObject({
      ok: false,
      codes: [DOCUMENT_EXPIRY_NOT_ALLOWED],
    });
  });

  it('a malformed date is a plain shape issue (no business code)', () => {
    for (const rule of ['required', 'optional'] as const) {
      const r = check(rule, '31.01.2027');
      expect(r.ok).toBe(false);
      expect(r.codes).toEqual([undefined]);
    }
  });

  it('expiresAtSchemaFor outputs the date or null', () => {
    expect(expiresAtSchemaFor('optional').parse('')).toBeNull();
    expect(expiresAtSchemaFor('optional').parse('2027-02-01')).toBe('2027-02-01');
    expect(expiresAtSchemaFor('required').safeParse(undefined).success).toBe(false);
    expect(expiresAtSchemaFor('none').parse(null)).toBeNull();
  });
});

function file(over: Partial<DocumentFileLike> & { id: string }): DocumentFileLike & { id: string } {
  return {
    status: 'approved',
    expiresAt: null,
    deletedAt: null,
    createdAt: '2026-01-01T10:00:00.000Z',
    ...over,
  };
}

describe('effectiveDocument', () => {
  it('picks the approved, live file with the latest expiresAt', () => {
    const files = [
      file({ id: 'old', expiresAt: '2026-10-01' }),
      file({ id: 'new', expiresAt: '2027-10-01' }),
      file({ id: 'mid', expiresAt: new Date('2027-01-01T00:00:00.000Z') }),
    ];
    expect(effectiveDocument(files)?.id).toBe('new');
  });

  it('ignores pending, rejected and soft-deleted files', () => {
    const files = [
      file({ id: 'pending', status: 'pending', expiresAt: '2030-01-01' }),
      file({ id: 'rejected', status: 'rejected', expiresAt: '2030-01-01' }),
      file({ id: 'deleted', expiresAt: '2030-01-01', deletedAt: '2026-05-01T00:00:00.000Z' }),
      file({ id: 'live', expiresAt: '2026-11-01' }),
    ];
    expect(effectiveDocument(files)?.id).toBe('live');
  });

  it('ranks null-dated approved files last, but returns one when nothing else exists', () => {
    expect(
      effectiveDocument([
        file({ id: 'nodate' }),
        file({ id: 'dated', expiresAt: '2026-01-01' }),
      ])?.id,
    ).toBe('dated');
    expect(effectiveDocument([file({ id: 'nodate' })])?.id).toBe('nodate');
  });

  it('breaks ties by the newest upload', () => {
    const files = [
      file({ id: 'first', expiresAt: '2027-01-01', createdAt: '2026-01-01T00:00:00.000Z' }),
      file({ id: 'second', expiresAt: '2027-01-01', createdAt: '2026-02-01T00:00:00.000Z' }),
    ];
    expect(effectiveDocument(files)?.id).toBe('second');
  });

  it('returns null when no approved live file exists', () => {
    expect(effectiveDocument([])).toBeNull();
    expect(
      effectiveDocument([file({ id: 'p', status: 'pending', expiresAt: '2027-01-01' })]),
    ).toBeNull();
  });
});

describe('documentExpirySeverity', () => {
  it('classifies approved files with the 7 / 3 / 0 thresholds', () => {
    const sev = (expiresAt: string) =>
      documentExpirySeverity({ status: 'approved', expiresAt }, NOW);
    expect(sev('2026-10-28')).toBe('expired');
    expect(sev('2026-10-29')).toBe('critical');
    expect(sev('2026-11-01')).toBe('warning');
    expect(sev('2026-11-05')).toBe('upcoming');
    expect(sev('2026-11-06')).toBeNull();
  });

  it('never signals for pending / rejected files or missing dates', () => {
    expect(documentExpirySeverity({ status: 'pending', expiresAt: '2026-10-28' }, NOW)).toBeNull();
    expect(documentExpirySeverity({ status: 'rejected', expiresAt: '2026-10-28' }, NOW)).toBeNull();
    expect(documentExpirySeverity({ status: 'approved', expiresAt: null }, NOW)).toBeNull();
  });

  it('accepts a @db.Date value (UTC midnight Date)', () => {
    expect(
      documentExpirySeverity(
        { status: 'approved', expiresAt: new Date('2026-10-29T00:00:00.000Z') },
        NOW,
      ),
    ).toBe('critical');
  });
});

describe('CARRIER_REGISTRY_KINDS / isRegistryCategory (docs/40)', () => {
  it('three kinds in the DB order, each one a carrier attachment category of the same name', () => {
    expect(CARRIER_REGISTRY_KINDS).toEqual(['ceidg', 'krs', 'foreign']);
    for (const kind of CARRIER_REGISTRY_KINDS) {
      expect(DOCUMENT_CATEGORIES.carrier).toContain(kind);
      expect(expiryRuleFor('carrier', kind)).toBe('none');
      expect(isDatedDocumentCategory('carrier', kind)).toBe(false);
    }
  });

  it('`foreign` sits before `other` in the carrier categories (Prisma enum order)', () => {
    expect(DOCUMENT_CATEGORIES.carrier).toEqual([
      'insurance',
      'license',
      'kreptd',
      'cabotage_de_insurance',
      'ceidg',
      'krs',
      'foreign',
      'other',
    ]);
  });

  it('isRegistryCategory is true for exactly the three registry categories', () => {
    const registry = DOCUMENT_CATEGORIES.carrier.filter((c) => isRegistryCategory(c));
    expect(registry).toEqual(['ceidg', 'krs', 'foreign']);
    expect(isRegistryCategory('registry_foreign')).toBe(false);
    expect(isRegistryCategory('')).toBe(false);
  });

  it('every kind has its missing-document code', () => {
    for (const kind of CARRIER_REGISTRY_KINDS) {
      expect(CARRIER_MISSING_DOCUMENTS).toContain(`registry_${kind}`);
    }
    expect(CARRIER_MISSING_DOCUMENTS).toEqual([
      'insurance',
      'registry_unset',
      'registry_ceidg',
      'registry_krs',
      'registry_foreign',
      'cabotage_de_insurance',
    ]);
  });
});

describe('missingCarrierDocuments', () => {
  const approved = (
    category: 'insurance' | 'ceidg' | 'krs' | 'foreign' | 'cabotage_de_insurance',
  ) => ({
    category,
    status: 'approved' as const,
    expiresAt: null,
  });

  describe('all three kinds (docs/40)', () => {
    it.each([
      ['ceidg', 'registry_ceidg'],
      ['krs', 'registry_krs'],
      ['foreign', 'registry_foreign'],
    ] as const)('%s without its file → %s; with an approved file → nothing', (kind, code) => {
      expect(
        missingCarrierDocuments({ registryKind: kind, cabotageDe: false, files: [approved('insurance')] }),
      ).toEqual([code]);
      expect(
        missingCarrierDocuments({
          registryKind: kind,
          cabotageDe: false,
          files: [approved('insurance'), approved(kind)],
        }),
      ).toEqual([]);
    });

    it('kind unset → registry_unset, whatever registry files exist', () => {
      expect(
        missingCarrierDocuments({
          registryKind: null,
          cabotageDe: false,
          files: [approved('insurance'), approved('foreign')],
        }),
      ).toEqual(['registry_unset']);
    });

    it('foreign with only a pending (or rejected) file → registry_foreign', () => {
      for (const status of ['pending', 'rejected'] as const) {
        expect(
          missingCarrierDocuments({
            registryKind: 'foreign',
            cabotageDe: false,
            files: [approved('insurance'), { ...approved('foreign'), status }],
          }),
        ).toEqual(['registry_foreign']);
      }
    });

    it('foreign with a soft-deleted approved file → registry_foreign', () => {
      expect(
        missingCarrierDocuments({
          registryKind: 'foreign',
          cabotageDe: false,
          files: [approved('insurance'), { ...approved('foreign'), deletedAt: '2026-11-25T10:00:00.000Z' }],
        }),
      ).toEqual(['registry_foreign']);
    });

    it('a foreign carrier with CEIDG / KRS files only → registry_foreign (category = kind)', () => {
      expect(
        missingCarrierDocuments({
          registryKind: 'foreign',
          cabotageDe: true,
          files: [approved('ceidg'), approved('krs'), approved('cabotage_de_insurance')],
        }),
      ).toEqual(['insurance', 'registry_foreign']);
    });

    it('a KRS carrier with a foreign file only → registry_krs', () => {
      expect(
        missingCarrierDocuments({
          registryKind: 'krs',
          cabotageDe: false,
          files: [approved('insurance'), approved('foreign')],
        }),
      ).toEqual(['registry_krs']);
    });
  });

  it('nothing missing when OCP + the chosen registry exist', () => {
    expect(
      missingCarrierDocuments({
        registryKind: 'krs',
        cabotageDe: false,
        files: [approved('insurance'), approved('krs')],
      }),
    ).toEqual([]);
  });

  it('flags OCP, an unset registry and kabotaż DE in a fixed order', () => {
    expect(
      missingCarrierDocuments({ registryKind: null, cabotageDe: true, files: [] }),
    ).toEqual(['insurance', 'registry_unset', 'cabotage_de_insurance']);
  });

  it('flags the chosen kind when only the other kind has a file', () => {
    expect(
      missingCarrierDocuments({
        registryKind: 'ceidg',
        cabotageDe: false,
        files: [approved('insurance'), approved('krs')],
      }),
    ).toEqual(['registry_ceidg']);
    expect(
      missingCarrierDocuments({
        registryKind: 'krs',
        cabotageDe: false,
        files: [approved('insurance'), approved('ceidg')],
      }),
    ).toEqual(['registry_krs']);
  });

  it('a pending file does not close the gap', () => {
    expect(
      missingCarrierDocuments({
        registryKind: 'krs',
        cabotageDe: false,
        files: [{ ...approved('insurance'), status: 'pending' }, approved('krs')],
      }),
    ).toEqual(['insurance']);
  });

  it('kabotaż DE counts only while the flag is on', () => {
    expect(
      missingCarrierDocuments({
        registryKind: 'krs',
        cabotageDe: false,
        files: [approved('insurance'), approved('krs')],
      }),
    ).not.toContain('cabotage_de_insurance');
    expect(
      missingCarrierDocuments({
        registryKind: 'krs',
        cabotageDe: true,
        files: [approved('insurance'), approved('krs'), approved('cabotage_de_insurance')],
      }),
    ).toEqual([]);
  });
});
