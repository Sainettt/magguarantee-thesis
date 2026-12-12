// docs/14 §19.2 — «Dokumenty wymagane» of the carrier form: what create and
// edit require, the registry-switch warning, and the 422 mapping onto slots.

import { describe, expect, it } from 'vitest';
import {
  CARRIER_REGISTRY_KINDS,
  DOCUMENT_EXPIRY_REQUIRED,
  DOCUMENT_EXPIRY_RULE,
  type CarrierAttachmentDto,
} from '@magguarantee/shared';

import { carrierCreateFormSchema, carrierEditFormSchema } from './carrierForm';
import {
  carrierSlotRule,
  currentFilesOf,
  hasApprovedFileOf,
  missingCarrierDocSlots,
  pendingCountOf,
  registryChangeWarningKinds,
  registryFileLabelKey,
  registryForeignDataWarning,
  registryKindLabelKey,
  requiredCarrierDocSlots,
  slotOfExpiryField,
  slotsOfMissingCategories,
  type CarrierDocsBefore,
  type CarrierDocsState,
} from './carrierFormDocuments';

const NO_FILES = { insurance: false, registry: false, cabotage: false };

const state = (over: Partial<CarrierDocsState> = {}): CarrierDocsState => ({
  registryKind: '',
  cabotageDe: false,
  newFile: NO_FILES,
  ...over,
});

const before = (over: Partial<CarrierDocsBefore> = {}): CarrierDocsBefore => ({
  registryKind: 'ceidg',
  cabotageDe: false,
  hasApprovedCabotage: false,
  ...over,
});

const doc = (over: Partial<CarrierAttachmentDto>): CarrierAttachmentDto => ({
  id: '00000000-0000-4000-8000-000000000001',
  carrierId: '00000000-0000-4000-8000-0000000000c1',
  category: 'insurance',
  fileName: 'polisa.pdf',
  mimeType: 'application/pdf',
  size: 10,
  uploadedById: null,
  createdAt: '2026-10-01T10:00:00.000Z',
  expiresAt: '2027-10-01',
  status: 'approved',
  reviewedAt: null,
  rejectReason: null,
  expirySeverity: null,
  uploadedBy: null,
  ...over,
});

describe('create', () => {
  it('requires the OCP file, the registry file once a kind is chosen, kabotaż when ticked', () => {
    expect(missingCarrierDocSlots(state(), null)).toEqual(['insurance']);
    expect(missingCarrierDocSlots(state({ registryKind: 'krs' }), null)).toEqual([
      'insurance',
      'registry',
    ]);
    expect(missingCarrierDocSlots(state({ registryKind: 'krs', cabotageDe: true }), null)).toEqual([
      'insurance',
      'registry',
      'cabotage',
    ]);
    expect(
      missingCarrierDocSlots(
        state({
          registryKind: 'krs',
          cabotageDe: true,
          newFile: { insurance: true, registry: true, cabotage: true },
        }),
        null,
      ),
    ).toEqual([]);
  });

  const valid = {
    login: 'transpol',
    email: 'biuro@transpol.pl',
    name: 'Trans-Pol',
    nip: '5260001246',
    contactPerson: 'Jan Nowak',
    phone: '+48 600 000 000',
    ordersEmail: 'zlecenia@transpol.pl',
    accountEur: 'PL61109010140000071219812874',
    insuranceValue: 300_000,
    companyAddress: 'ul. Długa 1, Warszawa',
    opiekunId: '00000000-0000-4000-8000-0000000000aa',
    registryKind: 'ceidg',
    insuranceExpiresAt: '2027-05-01',
    _vatCountry: 'PL',
  };

  it('the create resolver passes a complete form and keeps the form-only keys', () => {
    const parsed = carrierCreateFormSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
    expect(parsed.success && (parsed.data as Record<string, unknown>)._vatCountry).toBe('PL');
  });

  it('nothing is pre-selected: no registry kind is an error on `registryKind`', () => {
    const parsed = carrierCreateFormSchema.safeParse({ ...valid, registryKind: '' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.path.join('.'))).toContain('registryKind');
  });

  it('the OCP date is mandatory', () => {
    const parsed = carrierCreateFormSchema.safeParse({ ...valid, insuranceExpiresAt: '' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.path.join('.'))).toContain('insuranceExpiresAt');
  });

  it('kabotaż ticked ⇒ its date, as a DOCUMENT_EXPIRY_REQUIRED issue', () => {
    const parsed = carrierCreateFormSchema.safeParse({ ...valid, cabotageDe: true });
    expect(parsed.success).toBe(false);
    const issue = parsed.error?.issues.find((i) => i.path.join('.') === 'cabotageDeExpiresAt');
    expect(issue && 'params' in issue ? issue.params : undefined).toEqual({
      code: DOCUMENT_EXPIRY_REQUIRED,
    });
    expect(
      carrierCreateFormSchema.safeParse({ ...valid, cabotageDe: true, cabotageDeExpiresAt: '2027-01-01' })
        .success,
    ).toBe(true);
  });

  it('the edit resolver accepts an old carrier without kind or dates', () => {
    expect(carrierEditFormSchema.safeParse({ registryKind: '', name: 'X', _vatNumber: '' }).success).toBe(
      true,
    );
  });
});

describe('edit', () => {
  it('nothing is required while no related field changes', () => {
    expect(missingCarrierDocSlots(state({ registryKind: 'ceidg' }), before())).toEqual([]);
    expect(requiredCarrierDocSlots(state({ registryKind: 'ceidg' }), before()).insurance).toBe(false);
  });

  it('switching the kind (also null → kind) requires a file of the new kind; back again does not', () => {
    expect(missingCarrierDocSlots(state({ registryKind: 'krs' }), before())).toEqual(['registry']);
    expect(
      missingCarrierDocSlots(state({ registryKind: 'krs' }), before({ registryKind: null })),
    ).toEqual(['registry']);
    expect(missingCarrierDocSlots(state({ registryKind: '' }), before({ registryKind: null }))).toEqual([]);
    expect(missingCarrierDocSlots(state({ registryKind: 'ceidg' }), before())).toEqual([]);
  });

  it('kabotaż switched on needs a file unless an approved one exists; off needs nothing', () => {
    const on = state({ registryKind: 'ceidg', cabotageDe: true });
    expect(missingCarrierDocSlots(on, before())).toEqual(['cabotage']);
    expect(missingCarrierDocSlots(on, before({ hasApprovedCabotage: true }))).toEqual([]);
    // Files not known → the api decides (422 mapped back onto the slot).
    expect(missingCarrierDocSlots(on, before({ hasApprovedCabotage: null }))).toEqual([]);
    // Already on before → not «switched on».
    expect(missingCarrierDocSlots(on, before({ cabotageDe: true }))).toEqual([]);
    expect(missingCarrierDocSlots(state({ registryKind: 'ceidg' }), before({ cabotageDe: true }))).toEqual(
      [],
    );
  });

  it('the registry-switch warning lists the old kind when it had files (any status)', () => {
    const krs = state({ registryKind: 'krs' });
    expect(registryChangeWarningKinds(krs, before(), [doc({ category: 'ceidg', status: 'rejected' })])).toEqual([
      'ceidg',
    ]);
    expect(registryChangeWarningKinds(krs, before(), [doc({ category: 'insurance' })])).toEqual([]);
    expect(
      registryChangeWarningKinds(state({ registryKind: 'ceidg' }), before(), [doc({ category: 'ceidg' })]),
    ).toEqual([]);
    expect(registryChangeWarningKinds(krs, before({ registryKind: null }), [])).toEqual([]);
    expect(registryChangeWarningKinds(krs, null, [doc({ category: 'ceidg' })])).toEqual([]);
  });

  // docs/14 §19.18.2 D5 — the api removes the files of EVERY other kind.
  it('the warning names every OTHER kind with files, in CEIDG, KRS, foreign order', () => {
    const files = [
      doc({ category: 'foreign', status: 'pending' }),
      doc({ category: 'ceidg', status: 'approved' }),
      doc({ category: 'krs', status: 'rejected' }),
    ];
    expect(registryChangeWarningKinds(state({ registryKind: 'krs' }), before(), files)).toEqual([
      'ceidg',
      'foreign',
    ]);
    expect(
      registryChangeWarningKinds(state({ registryKind: 'foreign' }), before({ registryKind: 'krs' }), files),
    ).toEqual(['ceidg', 'krs']);
    expect(
      registryChangeWarningKinds(state({ registryKind: 'ceidg' }), before({ registryKind: 'foreign' }), files),
    ).toEqual(['krs', 'foreign']);
    // Back to the stored kind before saving → no warning.
    expect(
      registryChangeWarningKinds(state({ registryKind: 'foreign' }), before({ registryKind: 'foreign' }), files),
    ).toEqual([]);
    // Nothing chosen (an old carrier) → no change, no warning.
    expect(registryChangeWarningKinds(state(), before({ registryKind: null }), files)).toEqual([]);
    // Files unknown (no `.read`) → no list.
    expect(registryChangeWarningKinds(state({ registryKind: 'krs' }), before(), null)).toEqual([]);
  });

  it('leaving «Zagraniczny» warns about the country and line — with or without files', () => {
    const fromForeign = before({ registryKind: 'foreign' });
    expect(registryForeignDataWarning(state({ registryKind: 'ceidg' }), fromForeign)).toBe(true);
    expect(registryForeignDataWarning(state({ registryKind: 'krs' }), fromForeign)).toBe(true);
    expect(registryForeignDataWarning(state({ registryKind: 'foreign' }), fromForeign)).toBe(false);
    expect(registryForeignDataWarning(state({ registryKind: '' }), fromForeign)).toBe(false);
    expect(registryForeignDataWarning(state({ registryKind: 'krs' }), before())).toBe(false);
    expect(registryForeignDataWarning(state({ registryKind: 'foreign' }), before())).toBe(false);
    expect(registryForeignDataWarning(state({ registryKind: 'ceidg' }), null)).toBe(false);
  });

  it('switching to or from «Zagraniczny» needs a file of the new kind, like any switch', () => {
    expect(missingCarrierDocSlots(state({ registryKind: 'foreign' }), before())).toEqual(['registry']);
    expect(
      missingCarrierDocSlots(state({ registryKind: 'ceidg' }), before({ registryKind: 'foreign' })),
    ).toEqual(['registry']);
    // Staying foreign (a country / line fix) needs no file (docs/40 §5 p. 4).
    expect(
      missingCarrierDocSlots(state({ registryKind: 'foreign' }), before({ registryKind: 'foreign' })),
    ).toEqual([]);
  });
});

describe('registry kind dictionaries (§19.18.5)', () => {
  it('a label and a file label for every kind, all distinct', () => {
    expect(CARRIER_REGISTRY_KINDS.map(registryKindLabelKey)).toEqual([
      'registryCeidg',
      'registryKrs',
      'registryForeign',
    ]);
    expect(CARRIER_REGISTRY_KINDS.map(registryFileLabelKey)).toEqual([
      'registryFileCeidg',
      'registryFileKrs',
      'registryFileForeign',
    ]);
  });
});

describe('422 mapping', () => {
  it('CARRIER_DOCUMENT_REQUIRED categories map onto the slots, in slot order', () => {
    expect(slotsOfMissingCategories(['cabotage_de_insurance', 'krs', 'insurance'])).toEqual([
      'insurance',
      'registry',
      'cabotage',
    ]);
    expect(slotsOfMissingCategories(['ceidg'])).toEqual(['registry']);
    expect(slotsOfMissingCategories(['foreign'])).toEqual(['registry']);
    expect(slotsOfMissingCategories(['license', 'other'])).toEqual([]);
  });

  it('expiry refusals map onto the dated slots by `field`', () => {
    expect(slotOfExpiryField('insuranceExpiresAt')).toBe('insurance');
    expect(slotOfExpiryField('cabotageDeExpiresAt')).toBe('cabotage');
    // Another form's date part is not a carrier slot.
    expect(slotOfExpiryField('adrExpiresAt')).toBeNull();
    expect(slotOfExpiryField(null)).toBeNull();
  });

  it('slot rules: dated OCP / kabotaż, undated registry', () => {
    expect(carrierSlotRule('insurance')).toBe('required');
    expect(carrierSlotRule('cabotage')).toBe('required');
    expect(carrierSlotRule('registry')).toBe('none');
  });

  it('the registry slot reads the rule of ITS kind (DOCUMENT_EXPIRY_RULE)', () => {
    for (const kind of CARRIER_REGISTRY_KINDS) {
      expect(carrierSlotRule('registry', kind)).toBe(DOCUMENT_EXPIRY_RULE.carrier[kind]);
      expect(carrierSlotRule('registry', kind)).toBe('none');
    }
  });
});

describe('«Aktualne»', () => {
  const docs = [
    doc({ id: 'a', createdAt: '2026-01-01T00:00:00.000Z' }),
    doc({ id: 'b', createdAt: '2026-06-01T00:00:00.000Z' }),
    doc({ id: 'p', status: 'pending' }),
    doc({ id: 'r', status: 'rejected' }),
    doc({ id: 'k', category: 'cabotage_de_insurance', status: 'pending' }),
  ];

  it('lists approved files newest first and counts the pending ones', () => {
    expect(currentFilesOf(docs, 'insurance').map((d) => d.id)).toEqual(['b', 'a']);
    expect(pendingCountOf(docs, 'insurance')).toBe(1);
  });

  it('a pending file is not an approved one', () => {
    expect(hasApprovedFileOf(docs, 'insurance')).toBe(true);
    expect(hasApprovedFileOf(docs, 'cabotage_de_insurance')).toBe(false);
  });
});

// docs/14 §19.12.3 (D12) — a create in «Tryb uzupełniania danych»: no company
// file is required (no mark either — the gaps show as «Brak dokumentów»).
describe('create in the data-fill mode', () => {
  it('no slot is required, whatever the kind / kabotaż', () => {
    for (const s of [state(), state({ registryKind: 'krs' }), state({ registryKind: 'ceidg', cabotageDe: true })]) {
      expect(requiredCarrierDocSlots(s, null, true)).toEqual({ insurance: false, registry: false, cabotage: false });
      expect(missingCarrierDocSlots(s, null, true)).toEqual([]);
    }
  });
  it('the mode off (the default): the create rule as before', () => {
    expect(missingCarrierDocSlots(state(), null, false)).toEqual(['insurance']);
    expect(missingCarrierDocSlots(state(), null)).toEqual(['insurance']);
  });
  it('the mode never relaxes an EDIT', () => {
    const s = state({ registryKind: 'krs' });
    expect(requiredCarrierDocSlots(s, before(), true)).toEqual(requiredCarrierDocSlots(s, before()));
  });
});
