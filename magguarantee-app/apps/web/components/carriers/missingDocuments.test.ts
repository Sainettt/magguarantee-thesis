// docs/14 §19.3 — every item the api may put in `missingDocuments` has a
// label in both bundles, plus the notice / chip chrome. docs/14 §19.9 — each
// item maps to the upload that closes it, the right that needs, and the
// dialog's document name / expiry rule. docs/14 §19.18.5 — every function on
// all three registry kinds (CEIDG / KRS / foreign).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  CARRIER_MISSING_DOCUMENTS,
  CARRIER_REGISTRY_KINDS,
  DOCUMENT_EXPIRY_RULE,
  type CarrierMissingDocument,
} from '@magguarantee/shared';

import type { Permission } from '@/lib/auth/permissions';

import {
  canActOnMissingDocument,
  documentUploadCategory,
  documentUploadLabelKey,
  documentUploadRule,
  missingDocumentAction,
  missingDocumentActionLabelKey,
  missingDocumentLabelKey,
  missingDocumentPermission,
  registryFileLabelKey,
} from './missingDocuments';

function messagesOf(locale: 'pl' | 'en'): AbstractIntlMessages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages;
}

describe.each(['pl', 'en'] as const)('missingDocuments — %s', (locale) => {
  const messages = messagesOf(locale);
  const t = createTranslator({
    locale,
    messages,
    namespace: 'missingDocuments',
    onError: (error) => {
      throw error;
    },
  });
  const tDocs = createTranslator({
    locale,
    messages,
    namespace: 'carriers',
    onError: (error) => {
      throw error;
    },
  });

  it.each(CARRIER_MISSING_DOCUMENTS)('%s has a label', (item) => {
    expect(t(missingDocumentLabelKey(item))).not.toBe('');
  });

  it('the chip title lists the items', () => {
    expect(t('chipTitle', { list: 'A, B' })).toContain('A, B');
    expect(t('title')).not.toBe('');
    expect(t('chip')).not.toBe('');
  });

  it('the «(Edytuj)» hint is gone (§19.9.4)', () => {
    expect((messages.missingDocuments as Record<string, unknown>).modalHint).toBeUndefined();
  });

  it('the action strings exist; the aria name carries the document', () => {
    expect(t('addAction')).not.toBe('');
    expect(t('chooseRegistryAction')).not.toBe('');
    expect(t('addActionAria', { document: 'OCP-X' })).toContain('OCP-X');
  });

  it.each(CARRIER_MISSING_DOCUMENTS)('%s has a dialog title + document name', (item) => {
    const name = tDocs(`documents.${documentUploadLabelKey(item)}`);
    expect(name).not.toBe('');
    expect(tDocs('documentUpload.title', { document: name })).toContain(name);
  });

  it('the registry file labels and the success toast exist', () => {
    for (const kind of CARRIER_REGISTRY_KINDS) {
      expect(tDocs(`documents.${registryFileLabelKey(kind)}`)).not.toBe('');
    }
    expect(tDocs('documentUpload.success')).not.toBe('');
  });

  it('each kind has its own file label — the foreign register is not «KRS»', () => {
    const labels = CARRIER_REGISTRY_KINDS.map((kind) => tDocs(`documents.${registryFileLabelKey(kind)}`));
    expect(new Set(labels).size).toBe(CARRIER_REGISTRY_KINDS.length);
  });

  it('{kind} of the registry texts is the kind CODE, an ICU select (§19.18.7 D6)', () => {
    const phrases = CARRIER_REGISTRY_KINDS.map((kind) => tDocs('documents.required.registry', { kind }));
    expect(new Set(phrases).size).toBe(3);
    const changed = CARRIER_REGISTRY_KINDS.map((kind) =>
      tDocs('documents.registryChangedNeedsFile', { kind }),
    );
    expect(new Set(changed).size).toBe(3);
    // A full sentence each, no ICU leftovers.
    for (const text of [...phrases, ...changed]) expect(text).toMatch(/^[^{}]+.$/);
  });

  it('no «CEIDG / KRS» heading and no «CEIDG lub KRS» hint is left', () => {
    const all = JSON.stringify(messages);
    expect(all).not.toContain('CEIDG / KRS');
    expect(all).not.toContain('CEIDG lub KRS');
    expect(all).not.toContain('CEIDG or KRS');
  });
});

describe('registry labels — PL wording (§19.18.7)', () => {
  const t = createTranslator({ locale: 'pl', messages: messagesOf('pl'), namespace: 'missingDocuments' });
  it('foreign / unset', () => {
    expect(t(missingDocumentLabelKey('registry_foreign'))).toBe('Rejestr zagraniczny');
    expect(t(missingDocumentLabelKey('registry_unset'))).toBe(
      'Rejestr firmy — nie wybrano rodzaju rejestru',
    );
  });
});

describe('missing document → action (§19.9.3)', () => {
  it('maps every item to the category that closes it', () => {
    expect(missingDocumentAction('insurance')).toEqual({ kind: 'upload', category: 'insurance' });
    expect(missingDocumentAction('registry_ceidg')).toEqual({ kind: 'upload', category: 'ceidg' });
    expect(missingDocumentAction('registry_krs')).toEqual({ kind: 'upload', category: 'krs' });
    expect(missingDocumentAction('registry_foreign')).toEqual({ kind: 'upload', category: 'foreign' });
    expect(missingDocumentAction('cabotage_de_insurance')).toEqual({
      kind: 'upload',
      category: 'cabotage_de_insurance',
    });
    expect(missingDocumentAction('registry_unset')).toEqual({ kind: 'chooseRegistry' });
  });

  it('the upload category is fixed, or the chosen kind for registry_unset', () => {
    expect(documentUploadCategory('insurance', 'krs')).toBe('insurance');
    expect(documentUploadCategory('registry_unset', null)).toBeNull();
    expect(documentUploadCategory('registry_unset', 'ceidg')).toBe('ceidg');
    expect(documentUploadCategory('registry_unset', 'krs')).toBe('krs');
    expect(documentUploadCategory('registry_unset', 'foreign')).toBe('foreign');
    expect(documentUploadCategory('registry_foreign', null)).toBe('foreign');
  });

  it('the dialog names the document of each registry item', () => {
    expect(documentUploadLabelKey('registry_ceidg')).toBe('registryFileCeidg');
    expect(documentUploadLabelKey('registry_krs')).toBe('registryFileKrs');
    expect(documentUploadLabelKey('registry_foreign')).toBe('registryFileForeign');
    expect(documentUploadLabelKey('registry_unset')).toBe('registry');
    expect(CARRIER_REGISTRY_KINDS.map(registryFileLabelKey)).toEqual([
      'registryFileCeidg',
      'registryFileKrs',
      'registryFileForeign',
    ]);
  });

  it('the expiry rule comes from DOCUMENT_EXPIRY_RULE, never hard-coded', () => {
    const rules = DOCUMENT_EXPIRY_RULE.carrier;
    expect(documentUploadRule('insurance', null)).toBe(rules.insurance);
    expect(documentUploadRule('cabotage_de_insurance', null)).toBe(rules.cabotage_de_insurance);
    expect(documentUploadRule('registry_ceidg', null)).toBe(rules.ceidg);
    expect(documentUploadRule('registry_krs', null)).toBe(rules.krs);
    expect(documentUploadRule('registry_foreign', null)).toBe(rules.foreign);
    expect(documentUploadRule('registry_unset', 'krs')).toBe(rules.krs);
    expect(documentUploadRule('registry_unset', 'foreign')).toBe(rules.foreign);
    // Today's values (docs/30 §3 row 1): dated OCP / kabotaż, undated registers.
    expect(documentUploadRule('insurance', null)).toBe('required');
    expect(documentUploadRule('cabotage_de_insurance', null)).toBe('required');
    expect(documentUploadRule('registry_ceidg', null)).toBe('none');
    expect(documentUploadRule('registry_foreign', null)).toBe('none');
    expect(documentUploadRule('registry_unset', null)).toBe('none');
  });

  it('button text: «Dodaj» for an upload, «Wybierz rejestr» for registry_unset', () => {
    for (const item of CARRIER_MISSING_DOCUMENTS) {
      expect(missingDocumentActionLabelKey(item)).toBe(
        item === 'registry_unset' ? 'chooseRegistryAction' : 'addAction',
      );
    }
  });
});

describe('missing document → right (§19.9.5)', () => {
  const holding =
    (...held: Permission[]) =>
    (permission: Permission) =>
      held.includes(permission);

  it('uploads need carrier_documents.add, the register choice carriers.write', () => {
    const expected: Record<CarrierMissingDocument, Permission> = {
      insurance: 'carrier_documents.add',
      registry_ceidg: 'carrier_documents.add',
      registry_krs: 'carrier_documents.add',
      registry_foreign: 'carrier_documents.add',
      cabotage_de_insurance: 'carrier_documents.add',
      registry_unset: 'carriers.write',
    };
    for (const item of CARRIER_MISSING_DOCUMENTS) {
      expect(missingDocumentPermission(item)).toBe(expected[item]);
    }
  });

  it('only the held right opens the action', () => {
    const addOnly = holding('carrier_documents.add');
    expect(canActOnMissingDocument('insurance', addOnly)).toBe(true);
    expect(canActOnMissingDocument('registry_unset', addOnly)).toBe(false);

    const writeOnly = holding('carriers.write');
    expect(canActOnMissingDocument('insurance', writeOnly)).toBe(false);
    expect(canActOnMissingDocument('registry_unset', writeOnly)).toBe(true);

    const none = holding();
    for (const item of CARRIER_MISSING_DOCUMENTS) {
      expect(canActOnMissingDocument(item, none)).toBe(false);
    }
  });
});
