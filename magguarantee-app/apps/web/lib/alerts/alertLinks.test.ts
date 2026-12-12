// «Alerty» — a label for every docType of the shared enum (both bundles), the
// `trailer` category, and the row links.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { AlertCategorySchema, AlertDocTypeSchema } from '@magguarantee/shared';

import { alertDocTypeLabelKey, alertHref, carrierDocumentsTabHref } from './alertLinks';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

describe.each(['pl', 'en'] as const)('alerts labels — %s', (locale) => {
  const t = createTranslator({
    locale,
    messages: load(locale) as AbstractIntlMessages,
    namespace: 'alerts',
    onError: (error) => {
      throw error;
    },
  });

  it.each(AlertDocTypeSchema.options)('docType %s has a label', (docType) => {
    const label = t(alertDocTypeLabelKey(docType));
    expect(label).not.toBe('');
    expect(label).not.toContain('docType');
  });

  it('no orphan docType label — the bundle and the enum match one-to-one', () => {
    // Since 2026-11-12 `vehicle.gps` / `vehicle.agreement` are gone (no expiry),
    // since 2026-11-23 `trailer.cert_xl` too (certyfikat XL has no date).
    const docType = (load(locale).alerts as Messages).docType as Messages;
    const leaves = (node: Messages, prefix: string): string[] =>
      Object.entries(node).flatMap(([key, value]) =>
        typeof value === 'string' ? [`${prefix}${key}`] : leaves(value, `${prefix}${key}.`),
      );
    expect(leaves(docType, '').sort()).toEqual([...AlertDocTypeSchema.options].sort());
    expect(docType.vehicle).toBeUndefined();
    expect(docType.trailer).toBeUndefined();
  });

  it.each(AlertCategorySchema.options)('category %s has a heading', (category) => {
    expect(t(`category.${category}`)).not.toBe('');
  });
});

describe('alertHref', () => {
  const logins = new Map([['c1', 'TRANS POL']]);

  it('a file-backed alert opens the carrier «Dokumenty» tab', () => {
    expect(
      alertHref({ entityKind: 'driver', attachmentId: 'a1', carrierId: 'c1' }, logins),
    ).toBe('/employee/opieka/carriers/TRANS%20POL?tab=documents');
    expect(
      alertHref({ entityKind: 'carrier', attachmentId: 'a2', carrierId: 'c1' }, logins),
    ).toBe(carrierDocumentsTabHref('TRANS POL'));
  });

  it('without a known login, or for an entity-field alert, the entity list page', () => {
    expect(alertHref({ entityKind: 'trailer', attachmentId: 'a3', carrierId: 'c2' }, logins)).toBe(
      '/employee/trailers',
    );
    expect(alertHref({ entityKind: 'vehicle', attachmentId: null, carrierId: 'c1' }, logins)).toBe(
      '/employee/vehicles',
    );
    expect(alertHref({ entityKind: 'driver', attachmentId: null, carrierId: 'c1' }, logins)).toBe(
      '/employee/drivers',
    );
  });
});
