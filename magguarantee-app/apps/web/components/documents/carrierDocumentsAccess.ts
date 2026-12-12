// What <CarrierDocumentsTab> lets its viewer do — by PERMISSION, never by role
// or audience (docs/14 «Carrier „Dokumenty” tab» B.1 / B.4, docs/25 §3 B6,
// docs/30 §3 rows B, 13, 16).
//
// One component serves the opiekun / admin drill-down and the carrier's own
// `/carrier/dokumenty`. Since the 2026-10-29 rework:
//   - ONE upload footer for every type (company AND fleet) for everybody
//     holding `carrier_documents.add` (decision B). Without it a carrier sees
//     «Twój opiekun dodaje…», a staff member whose `.add` was revoked sees no
//     footer at all;
//   - «Usuń» on EVERY row (company and fleet, any status) with
//     `carrier_documents.delete` (row 16; fleet rows go through
//     `DELETE /<entity>/:id/attachments/:attachmentId`, which since 2026-11-04
//     needs `.delete` too, not `fleet.write`). `.delete` is a role right of
//     admin and opiekun (customer decision 2026-11-12, reverting the admin-only
//     one of 2026-11-04), never granted per user; the api scopes the opiekun to
//     his own carriers (`@OpiekunOwns`, 403 on another's). A staff member whose
//     `.delete` was revoked (B6) uploads but never deletes (no «Usuń», no
//     confirm);
//   - the hint above the upload controls ({@link uploadHintKeyFor}): the
//     carrier's «myfloat will check it» wording for `panel.carrier`, else the
//     staff wording — with the «only an administrator can delete it» tail for
//     a staff viewer without `.delete`. A staff upload is approved at once, so
//     the carrier's wording would be wrong for staff;
//   - the inline expiry edit of an already uploaded file (B.5a): since
//     2026-11-03 (customer decision, row 13 revised) ONE right for company and
//     fleet rows alike, `carrier_documents.edit_expiry` — admin only by role,
//     never granted per user. An opiekun (who holds `carriers.write` +
//     `fleet.write`) sees the date without the pencil, like a carrier. The date
//     that goes WITH a new file (upload footer, forms) is unaffected;
//   - the «Zarządzaj w oknie …» pointers are gone.
// `carrierDocumentsAccess.test.ts` pins the matrix.

import type {
  DocumentExpiryRule,
  DocumentStatus,
} from '@magguarantee/shared';

import { canAny, type Permission } from '@/lib/auth/permissions';

/** The rights the tab reads — the component takes them from `useCan`. */
export interface CarrierDocumentsRights {
  /** `carrier_documents.add` — upload files (company and fleet). */
  canAdd: boolean;
  /** `carrier_documents.delete` — delete files (company and fleet). */
  canDelete: boolean;
  /** `carrier_documents.edit_expiry` — re-date an uploaded file (company and fleet; admin only). */
  canEditExpiry: boolean;
  /** `panel.carrier` — the viewer is the carrier himself (the «by opiekun» lines). */
  isCarrierPanel: boolean;
}

/** Owning-entity kind of a document type. */
export type DocumentEntityKind = 'company' | 'vehicle' | 'trailer' | 'driver';

/** The hint above the upload controls (key under `opieka.documents`). */
export type UploadHintKey =
  | 'sheet.uploadHint'
  | 'sheet.uploadHintAddOnly'
  | 'sheet.uploadHintNoDelete';

export interface CarrierDocumentsUi {
  /**
   * The Sheet footer of EVERY type: the upload controls, the «your manager
   * adds them» line (a carrier without `.add`), or nothing (staff without `.add`).
   */
  footer: 'upload' | 'byOpiekun' | 'none';
  /** The hint above the upload controls — {@link uploadHintKeyFor}. */
  uploadHintKey: UploadHintKey;
  /** The «Usuń» buttons (every row) and their confirm dialog. */
  showDelete: boolean;
  /** The pencil of the «Ważny do» cell — company and fleet rows alike. */
  canEditExpiry: boolean;
}

/** The rights of a viewer holding `permissions` (his EFFECTIVE list) — what `useCan` answers. */
export function carrierDocumentsRights(permissions: readonly Permission[]): CarrierDocumentsRights {
  return {
    canAdd: canAny(permissions, 'carrier_documents.add'),
    canDelete: canAny(permissions, 'carrier_documents.delete'),
    canEditExpiry: canAny(permissions, 'carrier_documents.edit_expiry'),
    isCarrierPanel: canAny(permissions, 'panel.carrier'),
  };
}

/** The tab's controls for these rights (B.4). */
export function carrierDocumentsUi({
  canAdd,
  canDelete,
  canEditExpiry,
  isCarrierPanel,
}: CarrierDocumentsRights): CarrierDocumentsUi {
  return {
    footer: canAdd ? 'upload' : isCarrierPanel ? 'byOpiekun' : 'none',
    uploadHintKey: uploadHintKeyFor({ canDelete, isCarrierPanel }),
    showDelete: canDelete,
    canEditExpiry,
  };
}

/**
 * The hint above the upload controls (B.5b, order since 2026-11-04, unchanged
 * 2026-11-12 — the first match wins):
 *   1. `panel.carrier` → `uploadHintAddOnly` (the carrier: his file waits for
 *      myfloat, he can neither delete nor replace it);
 *   2. `carrier_documents.delete` → `uploadHint` (admin and opiekun since
 *      2026-11-12: approved at once);
 *   3. otherwise → `uploadHintNoDelete` (staff whose `.delete` was revoked,
 *      e.g. an opiekun after a B6 denial: approved at once, cannot delete it).
 * Never derived from «no `.delete`» alone — a staff member without `.delete`
 * has an upload that does not wait for a check (the server picks the status by
 * the uploader's role, B.1).
 */
export function uploadHintKeyFor({
  canDelete,
  isCarrierPanel,
}: Pick<CarrierDocumentsRights, 'canDelete' | 'isCarrierPanel'>): UploadHintKey {
  if (isCarrierPanel) return 'sheet.uploadHintAddOnly';
  return canDelete ? 'sheet.uploadHint' : 'sheet.uploadHintNoDelete';
}

/** The «by opiekun» footer line of a type (key under `opieka.documents`). */
export function byOpiekunLineKey(
  entityKind: DocumentEntityKind,
): 'sheet.companyByOpiekun' | 'sheet.fleetByOpiekun' {
  return entityKind === 'company' ? 'sheet.companyByOpiekun' : 'sheet.fleetByOpiekun';
}

/** Fleet types upload into ONE entity — the footer then needs an entity picker. */
export function needsEntityPicker(entityKind: DocumentEntityKind): boolean {
  return entityKind !== 'company';
}

/**
 * The pencil of one row (B.5a): the viewer may re-date uploaded files
 * (`carrier_documents.edit_expiry` — one right for every owner of the file),
 * the category has a date at all (rule ≠ `none` — never CEIDG / KRS / the
 * foreign register, nor umowa
 * GPS / porozumienie since 2026-11-12) and the file is not rejected.
 */
export function canEditRowExpiry(
  ui: CarrierDocumentsUi,
  rule: DocumentExpiryRule,
  status: DocumentStatus,
): boolean {
  if (rule === 'none' || status === 'rejected') return false;
  return ui.canEditExpiry;
}

/** The toast after «Prześlij» — by the status the SERVER gave the file (B.6). */
export function uploadToastKey(
  status: DocumentStatus,
): 'uploadedPendingToast' | 'uploadedToast' {
  return status === 'pending' ? 'uploadedPendingToast' : 'uploadedToast';
}
