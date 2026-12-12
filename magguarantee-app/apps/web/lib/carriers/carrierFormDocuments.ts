// «Dokumenty wymagane» of the carrier form (docs/14 §19.2, docs/30 §3 rows
// 5–7, 12) — the pure rules: which document slots need a file right now, how a
// 422 of the api maps back onto the slots, and the «Aktualne» file lists of
// the edit mode. React-free so `carrierFormDocuments.test.ts` pins them.
//
// Three slots, each one file part of the multipart form:
//   - `insurance` — the OCP (`insurance` + `insuranceExpiresAt`);
//   - `registry`  — the CEIDG / KRS / foreign-register document of
//                   `registryKind` (`registry`, no date);
//   - `cabotage`  — the kabotaż DE insurance (`cabotageDeInsurance` +
//                   `cabotageDeExpiresAt`), only while «Kabotaż DE» is ticked.
//
// The registry kinds are read through `Record<CarrierRegistryKind, …>` maps
// and the shared `CARRIER_REGISTRY_KINDS` / `isRegistryCategory`, never a
// two-way ternary (docs/14 §19.18.5): a fourth kind breaks the typecheck
// instead of falling silently into an `else`.
//
// Create: OCP + registry file (after choosing the kind — nothing is
// pre-selected; the missing kind is the radio group's own error) + kabotaż
// file when ticked. Edit: a file is required ONLY when a related field changes
// (row 7) — a new registry kind (including `null` → kind) needs its file;
// switching kabotaż ON needs a file unless the carrier already has an approved
// one; switching it off keeps the files (row 12). Everything else in edit is
// optional, and the gaps of an old carrier show as `missingDocuments`.
//
// Create in «Tryb uzupełniania danych» (docs/37 §4.4–4.5, docs/14 §19.12.3,
// D12): NO slot is required — a missing company file gets no mark, it shows
// and blocks as «Brak dokumentów» (`missingDocuments` / `registry_unset`). A
// file that IS picked still needs its date (OCP, kabotaż — `slotExpiryIssue`).

import {
  CARRIER_REGISTRY_KINDS,
  effectiveDocument,
  expiryRuleFor,
  isRegistryCategory,
  type CarrierAttachmentCategory,
  type CarrierAttachmentDto,
  type CarrierRegistryKind,
  type DocumentExpiryRule,
} from '@magguarantee/shared';

export type CarrierDocSlot = 'insurance' | 'registry' | 'cabotage';

export const CARRIER_DOC_SLOTS: readonly CarrierDocSlot[] = ['insurance', 'registry', 'cabotage'];

// ─── Registry kind dictionaries (§19.18.5) ───────────────

/** Radio label of a kind, relative to `carriers.documents`. */
const REGISTRY_KIND_LABEL_KEY: Record<CarrierRegistryKind, string> = {
  ceidg: 'registryCeidg',
  krs: 'registryKrs',
  foreign: 'registryForeign',
};

/** File label of a kind's registry slot, relative to `carriers.documents`. */
const REGISTRY_FILE_LABEL_KEY: Record<CarrierRegistryKind, string> = {
  ceidg: 'registryFileCeidg',
  krs: 'registryFileKrs',
  foreign: 'registryFileForeign',
};

/** `carriers.documents.*` key of a kind's label — «CEIDG» / «KRS» / «Zagraniczny». */
export function registryKindLabelKey(kind: CarrierRegistryKind): string {
  return REGISTRY_KIND_LABEL_KEY[kind];
}

/** `carriers.documents.*` key of a kind's file — «Wydruk z CEIDG» / … / «Dokument z rejestru zagranicznego». */
export function registryFileLabelKey(kind: CarrierRegistryKind): string {
  return REGISTRY_FILE_LABEL_KEY[kind];
}

/**
 * Expiry rule of a slot. The registry follows its kind (`DOCUMENT_EXPIRY_RULE`
 * — `none` for all three today); without a kind the slot is not on screen and
 * the rule is `none`.
 */
export function carrierSlotRule(
  slot: CarrierDocSlot,
  registryKind: CarrierRegistryKind | '' = '',
): DocumentExpiryRule {
  switch (slot) {
    case 'insurance':
      return expiryRuleFor('carrier', 'insurance');
    case 'cabotage':
      return expiryRuleFor('carrier', 'cabotage_de_insurance');
    case 'registry':
      return registryKind === '' ? 'none' : expiryRuleFor('carrier', registryKind);
  }
}

/** The carrier as stored — what an edit compares against. */
export interface CarrierDocsBefore {
  registryKind: CarrierRegistryKind | null;
  cabotageDe: boolean;
  /**
   * The carrier has an approved, live kabotaż insurance (shared
   * `effectiveDocument` over its company files); `null` when the files are not
   * known (still loading, or no `carrier_documents.read`) — the form then does
   * not require the file and leaves the decision to the api (422).
   */
  hasApprovedCabotage: boolean | null;
}

/** The live form state the rules read. */
export interface CarrierDocsState {
  /** `''` = no kind chosen. */
  registryKind: CarrierRegistryKind | '';
  cabotageDe: boolean;
  /** The slot holds a NEW valid file. */
  newFile: Record<CarrierDocSlot, boolean>;
}

/** True when the edit picked a different registry kind than the stored one. */
export function registryKindChanged(state: CarrierDocsState, before: CarrierDocsBefore): boolean {
  return state.registryKind !== '' && state.registryKind !== before.registryKind;
}

/**
 * Which slots need a file right now (create: `before` is `null`; `fillMode` —
 * a create while the data-fill mode is on: none).
 */
export function requiredCarrierDocSlots(
  state: CarrierDocsState,
  before: CarrierDocsBefore | null,
  fillMode = false,
): Record<CarrierDocSlot, boolean> {
  if (before === null) {
    if (fillMode) return { insurance: false, registry: false, cabotage: false };
    return {
      insurance: true,
      registry: state.registryKind !== '',
      cabotage: state.cabotageDe,
    };
  }
  return {
    insurance: false,
    registry: registryKindChanged(state, before),
    cabotage: state.cabotageDe && !before.cabotageDe && before.hasApprovedCabotage === false,
  };
}

/** The required slots without a new file, in slot order. */
export function missingCarrierDocSlots(
  state: CarrierDocsState,
  before: CarrierDocsBefore | null,
  fillMode = false,
): CarrierDocSlot[] {
  const required = requiredCarrierDocSlots(state, before, fillMode);
  return CARRIER_DOC_SLOTS.filter((slot) => required[slot] && !state.newFile[slot]);
}

/**
 * The kinds whose files the save will soft-delete — the soft warning under the
 * registry file (`documents.registryChangeWarning`, docs/14 §19.18.2 D5). The
 * api removes the files of EVERY kind but the new one when the kind changes,
 * so: edit, kind switched, and every OTHER kind that has files of any status,
 * in `CARRIER_REGISTRY_KINDS` order. `[]` = no warning; going back to the
 * stored kind before saving clears it.
 */
export function registryChangeWarningKinds(
  state: CarrierDocsState,
  before: CarrierDocsBefore | null,
  docs: readonly Pick<CarrierAttachmentDto, 'category'>[] | null,
): CarrierRegistryKind[] {
  if (before === null || !registryKindChanged(state, before)) return [];
  const withFiles = new Set((docs ?? []).map((d) => d.category));
  return CARRIER_REGISTRY_KINDS.filter((kind) => kind !== state.registryKind && withFiles.has(kind));
}

/**
 * The second warning line (§19.18.2): the stored kind is `foreign` and another
 * kind is chosen — the save clears the register country and number
 * (`documents.registryChangeWarningForeignData`). Shown without files too: a
 * data-fill-mode carrier may hold the kind without a file.
 */
export function registryForeignDataWarning(
  state: CarrierDocsState,
  before: CarrierDocsBefore | null,
): boolean {
  return (
    before !== null &&
    before.registryKind === 'foreign' &&
    registryKindChanged(state, before)
  );
}

/** The slots of the categories a 422 `CARRIER_DOCUMENT_REQUIRED` lists. */
export function slotsOfMissingCategories(
  categories: readonly CarrierAttachmentCategory[],
): CarrierDocSlot[] {
  const slots = new Set<CarrierDocSlot>();
  for (const category of categories) {
    if (category === 'insurance') slots.add('insurance');
    else if (isRegistryCategory(category)) slots.add('registry');
    else if (category === 'cabotage_de_insurance') slots.add('cabotage');
  }
  return CARRIER_DOC_SLOTS.filter((slot) => slots.has(slot));
}

/** The dated slot of a 422 expiry refusal's `extensions.field`, if it is one of ours. */
export function slotOfExpiryField(field: string | null): 'insurance' | 'cabotage' | null {
  if (field === 'insuranceExpiresAt') return 'insurance';
  if (field === 'cabotageDeExpiresAt') return 'cabotage';
  return null;
}

// ─── «Aktualne» (edit) ───────────────────────────────────

const byNewest = (a: CarrierAttachmentDto, b: CarrierAttachmentDto): number =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt);

/** The approved files of a category, newest first — one «Aktualne» line each. */
export function currentFilesOf(
  docs: readonly CarrierAttachmentDto[],
  category: CarrierAttachmentCategory,
): CarrierAttachmentDto[] {
  return docs.filter((d) => d.category === category && d.status === 'approved').sort(byNewest);
}

/** How many files of a category wait for verification («+ N czeka …»). */
export function pendingCountOf(
  docs: readonly CarrierAttachmentDto[],
  category: CarrierAttachmentCategory,
): number {
  return docs.filter((d) => d.category === category && d.status === 'pending').length;
}

/** The carrier has an approved, live file of the category (the api's own test). */
export function hasApprovedFileOf(
  docs: readonly CarrierAttachmentDto[],
  category: CarrierAttachmentCategory,
): boolean {
  return effectiveDocument(docs.filter((d) => d.category === category)) !== null;
}
