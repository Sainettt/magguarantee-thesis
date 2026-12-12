// docs/14 B.9 tests (1)–(3): the controls of <CarrierDocumentsTab> per viewer,
// after the 2026-10-29 rework (one footer for every group, «Usuń» on every
// row, no «Zarządzaj w oknie …»), the 2026-11-03 customer decision (the inline
// date edit of an uploaded file, B.5a, follows ONE right,
// `carrier_documents.edit_expiry` — admin only, never `carriers.write` /
// `fleet.write`) and the 2026-11-12 one, reverting the admin-only delete of
// 2026-11-04: `carrier_documents.delete` is a role right of admin AND opiekun,
// so an opiekun uploads with the plain staff hint and sees «Usuń» (the api
// scopes him to his own carriers), but not the pencil. A staff member whose
// `.delete` was revoked (B6) uploads with the «only an administrator can
// delete it» hint and sees no «Usuń».

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expiryRuleFor } from '@magguarantee/shared';

import {
  effectivePermissionsFor,
  permissionsFor,
  type Permission,
} from '@/lib/auth/permissions';

import {
  byOpiekunLineKey,
  canEditRowExpiry,
  carrierDocumentsRights,
  carrierDocumentsUi as uiFor,
  needsEntityPicker,
  uploadHintKeyFor,
  uploadToastKey,
  type CarrierDocumentsUi,
} from './carrierDocumentsAccess';

const carrierDocumentsUi = (permissions: readonly Permission[]): CarrierDocumentsUi =>
  uiFor(carrierDocumentsRights(permissions));

/** What admin gets: upload everywhere, «Usuń» everywhere, the date pencil. */
const ADMIN: CarrierDocumentsUi = {
  footer: 'upload',
  uploadHintKey: 'sheet.uploadHint',
  showDelete: true,
  canEditExpiry: true,
};

/**
 * What an opiekun gets: the same upload footer and «Usuń» (again since
 * 2026-11-12; 2026-11-04 … 2026-11-12 he had neither «Usuń» nor the plain
 * hint), but no pencil (since 2026-11-03).
 */
const OPIEKUN: CarrierDocumentsUi = { ...ADMIN, canEditExpiry: false };

/**
 * An opiekun whose `.delete` was revoked per user (B6): the upload footer with
 * the «only an administrator deletes» hint, no «Usuń» (so no confirm), no
 * pencil.
 */
const OPIEKUN_NO_DELETE: CarrierDocumentsUi = {
  footer: 'upload',
  uploadHintKey: 'sheet.uploadHintNoDelete',
  showDelete: false,
  canEditExpiry: false,
};

const carrierWith = (extra: Permission[]) =>
  effectivePermissionsFor('przewoznik', false, extra, []);

describe('carrierDocumentsUi', () => {
  it('(1) admin — one upload footer with `uploadHint`, «Usuń» on company AND fleet rows, the pencil', () => {
    expect(carrierDocumentsUi(permissionsFor('admin', false))).toEqual(ADMIN);
    expect(carrierDocumentsUi(permissionsFor('admin', true))).toEqual(ADMIN);
  });

  it('(1) opiekun — the same upload footer with `uploadHint` and «Usuń» (2026-11-12), no pencil despite carriers.write + fleet.write', () => {
    const effective = effectivePermissionsFor('opiekun', false, [], []);
    expect(effective).toEqual(
      expect.arrayContaining([
        'carriers.write',
        'fleet.write',
        'carrier_documents.add',
        'carrier_documents.delete',
      ]),
    );
    expect(effective).not.toContain('carrier_documents.edit_expiry');
    expect(carrierDocumentsUi(effective)).toEqual(OPIEKUN);
    expect(carrierDocumentsUi(permissionsFor('opiekun', true))).toEqual(OPIEKUN);
  });

  it('(1) an opiekun whose .delete was revoked (B6) — upload with `uploadHintNoDelete`, no «Usuń», no confirm, no pencil', () => {
    for (const lider of [false, true]) {
      const effective = effectivePermissionsFor('opiekun', lider, [], ['carrier_documents.delete']);
      expect(effective).not.toContain('carrier_documents.delete');
      expect(effective).toEqual(
        expect.arrayContaining(['carrier_documents.read', 'carrier_documents.add']),
      );
      expect(carrierDocumentsUi(effective)).toEqual(OPIEKUN_NO_DELETE);
    }
  });

  it('(1) «Usuń» follows carrier_documents.delete only — admin and opiekun yes, a revoked opiekun no, fleet.write is not enough', () => {
    expect(carrierDocumentsUi(permissionsFor('admin', false)).showDelete).toBe(true);
    expect(carrierDocumentsUi(permissionsFor('opiekun', false)).showDelete).toBe(true);
    expect(carrierDocumentsUi(permissionsFor('opiekun', true)).showDelete).toBe(true);
    expect(
      carrierDocumentsUi(
        effectivePermissionsFor('opiekun', false, [], ['carrier_documents.delete']),
      ).showDelete,
    ).toBe(false);
    const base: Permission[] = ['carrier_documents.read', 'carrier_documents.add'];
    expect(carrierDocumentsUi([...base, 'carriers.write', 'fleet.write']).showDelete).toBe(false);
    expect(carrierDocumentsUi([...base, 'carrier_documents.delete']).showDelete).toBe(true);
  });

  it('(1) the pencil follows carrier_documents.edit_expiry only — one flag for company and fleet', () => {
    const base: Permission[] = ['carrier_documents.read', 'carrier_documents.add', 'carrier_documents.delete'];
    expect(carrierDocumentsUi([...base, 'carriers.write', 'fleet.write']).canEditExpiry).toBe(false);
    expect(carrierDocumentsUi([...base, 'carrier_documents.edit_expiry']).canEditExpiry).toBe(true);
  });

  it('an opiekun with .edit_expiry stored as an extra — dropped from the effective list, no pencil', () => {
    // GRANTABLE_EXTRA has no opiekun entry, so `/auth/me` never carries it.
    const permissions = effectivePermissionsFor('opiekun', false, ['carrier_documents.edit_expiry'], []);
    expect(carrierDocumentsUi(permissions)).toEqual(OPIEKUN);
  });

  it('an opiekun list with .edit_expiry hand-added — the pure function shows the pencil', () => {
    // Pinned on purpose: the function reads the RIGHT, never the role. Such a
    // list cannot come from `/auth/me` (see the test above), and should it
    // ever appear the api still answers 403 on the PATCH
    // (`carrier_documents.edit_expiry` is an admin role right) — the UI is
    // not the gate.
    const permissions: Permission[] = [
      ...effectivePermissionsFor('opiekun', false, [], []),
      'carrier_documents.edit_expiry',
    ];
    expect(carrierDocumentsUi(permissions)).toEqual({ ...OPIEKUN, canEditExpiry: true });
  });

  it('an opiekun with .delete stored as an extra — he holds it by role anyway, the plain opiekun result', () => {
    // GRANTABLE_EXTRA has no opiekun entry: the stored extra adds nothing, the
    // role right alone puts `.delete` in the effective list.
    const permissions = effectivePermissionsFor('opiekun', false, ['carrier_documents.delete'], []);
    expect(permissions).toEqual(effectivePermissionsFor('opiekun', false, [], []));
    expect(carrierDocumentsUi(permissions)).toEqual(OPIEKUN);
  });

  it('a pracownik never sees «Usuń» — `.delete` is not his role right and is never granted per user', () => {
    const permissions = effectivePermissionsFor('pracownik', false, ['carrier_documents.delete'], []);
    expect(permissions).not.toContain('carrier_documents.delete');
    expect(carrierDocumentsUi(permissions).showDelete).toBe(false);
  });

  it('(2) carrier with .read + .add — the same footer with the add-only hint, no «Usuń», no pencil', () => {
    expect(carrierDocumentsUi(carrierWith(['carrier_documents.read', 'carrier_documents.add']))).toEqual({
      footer: 'upload',
      uploadHintKey: 'sheet.uploadHintAddOnly',
      showDelete: false,
      canEditExpiry: false,
    });
  });

  it('(2) a carrier never gets the pencil, even with .edit_expiry stored as an extra', () => {
    const permissions = carrierWith([
      'carrier_documents.read',
      'carrier_documents.add',
      'carrier_documents.edit_expiry',
    ]);
    expect(permissions).not.toContain('carrier_documents.edit_expiry');
    expect(carrierDocumentsUi(permissions).canEditExpiry).toBe(false);
  });

  it('(3) carrier with .read only — no upload, the «by opiekun» line, no «Usuń», no pencil', () => {
    // `uploadHintKey` is the carrier's wording, but with `footer: 'byOpiekun'`
    // no upload controls (and so no hint) render.
    expect(carrierDocumentsUi(carrierWith(['carrier_documents.read']))).toEqual({
      footer: 'byOpiekun',
      uploadHintKey: 'sheet.uploadHintAddOnly',
      showDelete: false,
      canEditExpiry: false,
    });
  });

  it('a staff member whose .add was revoked gets no footer at all', () => {
    const permissions = effectivePermissionsFor('opiekun', false, [], ['carrier_documents.add']);
    expect(carrierDocumentsUi(permissions).footer).toBe('none');
  });

  it('an opiekun keeps upload with a staff wording, never the carrier add-only one — with or without .delete', () => {
    // A stored denial of `.delete` takes effect again since 2026-11-12 (the
    // role holds the right): only the hint and «Usuń» change, upload stays.
    const cases: [Permission[], CarrierDocumentsUi][] = [
      [[], OPIEKUN],
      [['carrier_documents.delete'], OPIEKUN_NO_DELETE],
    ];
    for (const [denied, expected] of cases) {
      const ui = carrierDocumentsUi(effectivePermissionsFor('opiekun', false, [], denied));
      expect(ui).toEqual(expected);
      expect(ui.footer).toBe('upload');
      expect(ui.uploadHintKey).not.toBe('sheet.uploadHintAddOnly');
    }
  });
});

describe('uploadHintKeyFor (B.5b — first match wins)', () => {
  it('1. the carrier panel gets the add-only wording, whatever else it holds', () => {
    expect(uploadHintKeyFor({ isCarrierPanel: true, canDelete: false })).toBe('sheet.uploadHintAddOnly');
    expect(uploadHintKeyFor({ isCarrierPanel: true, canDelete: true })).toBe('sheet.uploadHintAddOnly');
  });

  it('2. staff with .delete (admin, opiekun) gets the plain staff wording', () => {
    expect(uploadHintKeyFor({ isCarrierPanel: false, canDelete: true })).toBe('sheet.uploadHint');
  });

  it('3. staff without .delete (a revoked opiekun) gets the «only an administrator deletes» wording', () => {
    expect(uploadHintKeyFor({ isCarrierPanel: false, canDelete: false })).toBe('sheet.uploadHintNoDelete');
  });

  it('per role, as `/auth/me` hands the rights out', () => {
    expect(carrierDocumentsUi(permissionsFor('admin', false)).uploadHintKey).toBe('sheet.uploadHint');
    expect(carrierDocumentsUi(permissionsFor('opiekun', false)).uploadHintKey).toBe('sheet.uploadHint');
    expect(carrierDocumentsUi(permissionsFor('opiekun', true)).uploadHintKey).toBe('sheet.uploadHint');
    expect(
      carrierDocumentsUi(effectivePermissionsFor('opiekun', false, [], ['carrier_documents.delete']))
        .uploadHintKey,
    ).toBe('sheet.uploadHintNoDelete');
    expect(
      carrierDocumentsUi(carrierWith(['carrier_documents.read', 'carrier_documents.add'])).uploadHintKey,
    ).toBe('sheet.uploadHintAddOnly');
  });
});

describe('footer per group', () => {
  it('fleet types upload into one picked entity, company types do not', () => {
    expect(needsEntityPicker('company')).toBe(false);
    for (const kind of ['vehicle', 'trailer', 'driver'] as const) expect(needsEntityPicker(kind)).toBe(true);
  });

  it('the «by opiekun» line: company vs fleet', () => {
    expect(byOpiekunLineKey('company')).toBe('sheet.companyByOpiekun');
    for (const kind of ['vehicle', 'trailer', 'driver'] as const) {
      expect(byOpiekunLineKey(kind)).toBe('sheet.fleetByOpiekun');
    }
  });

  it('the toast follows the status the server gave the new file', () => {
    expect(uploadToastKey('pending')).toBe('uploadedPendingToast');
    expect(uploadToastKey('approved')).toBe('uploadedToast');
  });
});

describe('canEditRowExpiry (B.5a)', () => {
  const admin = carrierDocumentsUi(permissionsFor('admin', false));
  const opiekun = carrierDocumentsUi(permissionsFor('opiekun', false));
  const carrier = carrierDocumentsUi(carrierWith(['carrier_documents.read', 'carrier_documents.add']));

  // One right for every owner of the file (company, vehicle, trailer, driver),
  // so the row check takes no entity kind.
  it('admin edits every dated row that is not rejected', () => {
    expect(canEditRowExpiry(admin, 'required', 'approved')).toBe(true);
    expect(canEditRowExpiry(admin, 'required', 'pending')).toBe(true);
    expect(canEditRowExpiry(admin, 'required', 'rejected')).toBe(false);
    expect(canEditRowExpiry(admin, 'optional', 'approved')).toBe(true);
    expect(canEditRowExpiry(admin, 'optional', 'rejected')).toBe(false);
  });

  it('never for CEIDG / KRS (no date)', () => {
    expect(canEditRowExpiry(admin, 'none', 'approved')).toBe(false);
    expect(canEditRowExpiry(admin, 'none', 'pending')).toBe(false);
  });

  it('never for umowa GPS / porozumienie — no date since 2026-11-12, not even for admin', () => {
    for (const category of ['gps', 'agreement'] as const) {
      const rule = expiryRuleFor('vehicle', category);
      expect(canEditRowExpiry(admin, rule, 'approved')).toBe(false);
      expect(canEditRowExpiry(admin, rule, 'pending')).toBe(false);
    }
  });

  it('never for an opiekun or a carrier', () => {
    for (const ui of [opiekun, carrier]) {
      expect(canEditRowExpiry(ui, 'required', 'approved')).toBe(false);
      expect(canEditRowExpiry(ui, 'required', 'pending')).toBe(false);
      expect(canEditRowExpiry(ui, 'optional', 'approved')).toBe(false);
    }
  });
});

describe('message keys', () => {
  type Messages = { [key: string]: string | Messages };
  const KEYS = [
    'sheet.uploadHint',
    'sheet.uploadHintAddOnly',
    'sheet.uploadHintNoDelete',
    'sheet.companyByOpiekun',
    'sheet.fleetByOpiekun',
    'uploadedToast',
    'uploadedPendingToast',
  ];

  it.each(['pl', 'en'] as const)('every footer / toast key exists in %s', (locale) => {
    const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
    const messages = JSON.parse(readFileSync(file, 'utf8')) as Messages;
    const docs = (messages.opieka as Messages).documents as Messages;
    for (const key of KEYS) {
      const value = key.split('.').reduce<string | Messages | undefined>(
        (node, part) => (typeof node === 'object' ? node[part] : undefined),
        docs,
      );
      expect(typeof value, `${locale} ${key}`).toBe('string');
    }
  });

  it.each(['pl', 'en'] as const)('the «Zarządzaj w oknie …» pointers are gone from %s', (locale) => {
    const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
    const messages = JSON.parse(readFileSync(file, 'utf8')) as Messages;
    const sheet = ((messages.opieka as Messages).documents as Messages).sheet as Messages;
    expect(Object.keys(sheet).filter((k) => k.startsWith('manageIn'))).toEqual([]);
  });
});
