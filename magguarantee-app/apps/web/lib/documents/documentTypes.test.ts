// docs/14 §19.4 C.4 — the twelve document types (+ «Rejestr zagraniczny», §19.18.6), their four optgroups, the one
// label dictionary and the `?kind=` value.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DOCUMENT_CATEGORIES, DOCUMENT_KINDS } from '@magguarantee/shared';

import {
  DOCUMENT_TYPES,
  DOCUMENT_TYPE_GROUPS,
  documentTypeExpiryRule,
  documentTypeTitleKey,
  documentTypeValue,
  parseDocumentTypeValue,
} from './documentTypes';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function lookup(messages: Messages, key: string): unknown {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('document type catalog (C.4)', () => {
  it('has 12 types in 4 groups, in the C.4 order', () => {
    expect(DOCUMENT_TYPES).toHaveLength(12);
    expect(DOCUMENT_TYPE_GROUPS.map((g) => [g.id, g.types.map(documentTypeValue)])).toEqual([
      [
        'company',
        [
          'carrier.insurance',
          'carrier.license',
          'carrier.kreptd',
          'carrier.ceidg',
          'carrier.krs',
          'carrier.foreign',
          'carrier.cabotage_de_insurance',
          'carrier.other',
        ],
      ],
      ['vehicles', ['vehicle.gps', 'vehicle.agreement']],
      ['trailers', ['trailer.cert_xl']],
      ['drivers', ['driver.adr']],
    ]);
  });

  it('covers every (kind, category) of the shared catalog exactly once', () => {
    const expected = DOCUMENT_KINDS.flatMap((kind) =>
      DOCUMENT_CATEGORIES[kind].map((category) => `${kind}.${category}`),
    ).sort();
    const actual = DOCUMENT_TYPES.map(documentTypeValue);
    expect(new Set(actual).size).toBe(actual.length);
    expect([...actual].sort()).toEqual(expected);
  });

  it('optgroup labels: the company group reuses the tab heading, the fleet ones are short', () => {
    expect(DOCUMENT_TYPE_GROUPS.map((g) => g.labelKey)).toEqual([
      'opieka.documents.group.company',
      'documentVerification.filters.groupFleetVehicles',
      'documentVerification.filters.groupFleetTrailers',
      'documentVerification.filters.groupFleetDrivers',
    ]);
  });
});

describe('documentTypeTitleKey — the one dictionary', () => {
  it('company → category.*, fleet → type.*', () => {
    expect(documentTypeTitleKey({ kind: 'carrier', category: 'insurance' })).toBe(
      'category.insurance',
    );
    expect(documentTypeTitleKey({ kind: 'carrier', category: 'cabotage_de_insurance' })).toBe(
      'category.cabotage_de_insurance',
    );
    expect(documentTypeTitleKey({ kind: 'vehicle', category: 'gps' })).toBe('type.gps');
    expect(documentTypeTitleKey({ kind: 'vehicle', category: 'agreement' })).toBe(
      'type.agreement',
    );
    expect(documentTypeTitleKey({ kind: 'trailer', category: 'cert_xl' })).toBe('type.cert_xl');
    expect(documentTypeTitleKey({ kind: 'driver', category: 'adr' })).toBe('type.driverAdr');
  });

  it.each(['pl', 'en'] as const)('every title and group label exists in %s.json', (locale) => {
    const messages = load(locale);
    const keys = [
      ...DOCUMENT_TYPES.map((ref) => `opieka.documents.${documentTypeTitleKey(ref)}`),
      ...DOCUMENT_TYPE_GROUPS.map((g) => g.labelKey),
    ];
    expect(keys.filter((k) => typeof lookup(messages, k) !== 'string')).toEqual([]);
  });

  it('the PL labels are the ones C.4 lists', () => {
    const messages = load('pl');
    const label = (k: string) => lookup(messages, `opieka.documents.${k}`);
    expect(DOCUMENT_TYPES.map((ref) => label(documentTypeTitleKey(ref)))).toEqual([
      'Ubezpieczenie/OCP',
      'Licencja',
      'KREPTD',
      'CEIDG',
      'KRS',
      'Rejestr zagraniczny',
      'Ubezpieczenie kabotażowe DE',
      'Inne',
      'Umowa GPS',
      'Porozumienie',
      'Certyfikat XL',
      'Świadectwo ADR kierowcy',
    ]);
  });
});

describe('?kind= value', () => {
  it('carrier.foreign is a filter value (the queue «Weryfikacja dokumentów»)', () => {
    expect(parseDocumentTypeValue('carrier.foreign')).toEqual({ kind: 'carrier', category: 'foreign' });
    expect(documentTypeTitleKey({ kind: 'carrier', category: 'foreign' })).toBe('category.foreign');
  });

  it.each(DOCUMENT_TYPES.map((ref) => [documentTypeValue(ref), ref] as const))(
    '%s round-trips',
    (value, ref) => {
      expect(parseDocumentTypeValue(value)).toEqual(ref);
    },
  );

  it.each([null, undefined, '', 'vehicle', 'vehicle.adr', 'carrier.gps', 'bogus', 'VEHICLE.GPS'])(
    '%s → null',
    (raw) => {
      expect(parseDocumentTypeValue(raw)).toBeNull();
    },
  );
});

describe('documentTypeExpiryRule', () => {
  it('reads DOCUMENT_EXPIRY_RULE', () => {
    expect(documentTypeExpiryRule({ kind: 'carrier', category: 'insurance' })).toBe('required');
    expect(documentTypeExpiryRule({ kind: 'carrier', category: 'other' })).toBe('optional');
    expect(documentTypeExpiryRule({ kind: 'carrier', category: 'ceidg' })).toBe('none');
    expect(documentTypeExpiryRule({ kind: 'carrier', category: 'krs' })).toBe('none');
    expect(documentTypeExpiryRule({ kind: 'carrier', category: 'foreign' })).toBe('none');
    // Umowa GPS / porozumienie have no date since 2026-11-12 («—» in the queue).
    expect(documentTypeExpiryRule({ kind: 'vehicle', category: 'gps' })).toBe('none');
    expect(documentTypeExpiryRule({ kind: 'vehicle', category: 'agreement' })).toBe('none');
    // Certyfikat XL has no date since 2026-11-23 («—» in the queue, no «Ważny do» column).
    expect(documentTypeExpiryRule({ kind: 'trailer', category: 'cert_xl' })).toBe('none');
    expect(documentTypeExpiryRule({ kind: 'driver', category: 'adr' })).toBe('required');
  });
});
