// «Brakujące dokumenty» (docs/14 §19.3, D9) — one calculation (the api's
// `CarrierDto.missingDocuments`, shared `missingCarrierDocuments`), three
// surfaces: the carrier form (edit), the carrier detail modal and the chip in
// the carriers list. The web computes NOTHING here: it only maps each item to
// its label key (`missingDocuments.*`) and — for the carrier card's actions
// (docs/14 §19.9.3, §19.9.5) — to the upload that closes it and the right
// that action needs. Every map is a `Record<CarrierMissingDocument, …>` /
// `Record<CarrierRegistryKind, …>` (docs/14 §19.18.5): a new item or kind
// breaks the typecheck instead of falling into a ternary's `else`.

import {
  expiryRuleFor,
  type CarrierAttachmentCategory,
  type CarrierMissingDocument,
  type CarrierRegistryKind,
  type DocumentExpiryRule,
} from '@magguarantee/shared';

import type { Permission } from '@/lib/auth/permissions';
import { registryFileLabelKey as registryKindFileLabelKey } from '@/lib/carriers/carrierFormDocuments';

const LABEL_KEY: Record<CarrierMissingDocument, string> = {
  insurance: 'insurance',
  registry_unset: 'registryUnset',
  registry_ceidg: 'registryCeidg',
  registry_krs: 'registryKrs',
  registry_foreign: 'registryForeign',
  cabotage_de_insurance: 'cabotage',
};

/** next-intl key of one missing item, relative to the `missingDocuments` namespace. */
export function missingDocumentLabelKey(item: CarrierMissingDocument): string {
  return LABEL_KEY[item];
}

// ─── Actions of the carrier card (docs/14 §19.9) ─────────

/**
 * What closes a missing item:
 *  - `upload`         — one company file of a fixed category,
 *                       `POST /carriers/:id/attachments`;
 *  - `chooseRegistry` — `registry_unset`: pick CEIDG / KRS / Zagraniczny and
 *                       send its file in ONE `PATCH /carriers/:id` (multipart
 *                       `registryKind` + `registry`, with «Zagraniczny» also
 *                       `registryCountry` + `registryDetails`) — the api
 *                       requires the file in the same request as the kind.
 */
export type MissingDocumentAction =
  | { kind: 'upload'; category: CarrierAttachmentCategory }
  | { kind: 'chooseRegistry' };

const ACTION: Record<CarrierMissingDocument, MissingDocumentAction> = {
  insurance: { kind: 'upload', category: 'insurance' },
  registry_unset: { kind: 'chooseRegistry' },
  registry_ceidg: { kind: 'upload', category: 'ceidg' },
  registry_krs: { kind: 'upload', category: 'krs' },
  registry_foreign: { kind: 'upload', category: 'foreign' },
  cabotage_de_insurance: { kind: 'upload', category: 'cabotage_de_insurance' },
};

export function missingDocumentAction(item: CarrierMissingDocument): MissingDocumentAction {
  return ACTION[item];
}

/**
 * The right the item's action needs (§19.9.5): a company upload is
 * `carrier_documents.add`; choosing the register edits the carrier itself —
 * `carriers.write`.
 */
export function missingDocumentPermission(item: CarrierMissingDocument): Permission {
  return ACTION[item].kind === 'chooseRegistry' ? 'carriers.write' : 'carrier_documents.add';
}

/** True when the viewer holding `granted` gets the item's button. */
export function canActOnMissingDocument(
  item: CarrierMissingDocument,
  granted: (permission: Permission) => boolean,
): boolean {
  return granted(missingDocumentPermission(item));
}

/**
 * Key of the button text, relative to `missingDocuments`: «Dodaj» for an
 * upload, «Wybierz rejestr» for `registry_unset`.
 */
export function missingDocumentActionLabelKey(
  item: CarrierMissingDocument,
): 'addAction' | 'chooseRegistryAction' {
  return ACTION[item].kind === 'chooseRegistry' ? 'chooseRegistryAction' : 'addAction';
}

const UPLOAD_LABEL_KEY: Record<CarrierMissingDocument, string> = {
  insurance: 'insurance',
  registry_unset: 'registry',
  registry_ceidg: 'registryFileCeidg',
  registry_krs: 'registryFileKrs',
  registry_foreign: 'registryFileForeign',
  cabotage_de_insurance: 'cabotageInsurance',
};

/**
 * The document name of the upload dialog — its `{document}` and the file
 * label — relative to `carriers.documents` (§19.9.3: the existing §19.7 keys).
 */
export function documentUploadLabelKey(item: CarrierMissingDocument): string {
  return UPLOAD_LABEL_KEY[item];
}

/** File label of the registry slot once a kind is chosen (`registry_unset`). */
export function registryFileLabelKey(kind: CarrierRegistryKind): string {
  return registryKindFileLabelKey(kind);
}

/**
 * The company category the dialog's file goes into: fixed for an upload, the
 * chosen kind for `registry_unset` (`null` while nothing is chosen).
 */
export function documentUploadCategory(
  item: CarrierMissingDocument,
  chosenKind: CarrierRegistryKind | null,
): CarrierAttachmentCategory | null {
  const action = ACTION[item];
  return action.kind === 'upload' ? action.category : chosenKind;
}

/**
 * The expiry rule of the dialog's file — straight from `DOCUMENT_EXPIRY_RULE`
 * (shared), never hard-coded: OCP and kabotaż DE `required`, CEIDG / KRS /
 * foreign `none`. `registry_unset` before a choice: `none` (every kind is
 * undated).
 */
export function documentUploadRule(
  item: CarrierMissingDocument,
  chosenKind: CarrierRegistryKind | null,
): DocumentExpiryRule {
  const category = documentUploadCategory(item, chosenKind);
  return category === null ? 'none' : expiryRuleFor('carrier', category);
}
