import { UnprocessableEntityException } from '@nestjs/common';

import {
  CARRIER_DOCUMENT_REQUIRED,
  CARRIER_DOCUMENT_REQUIRED_MESSAGE,
  CARRIER_REGISTRY_DETAIL_FIELDS,
  CARRIER_REGISTRY_DETAILS_NOT_ALLOWED,
  CARRIER_REGISTRY_DETAILS_NOT_ALLOWED_MESSAGE,
  CARRIER_REGISTRY_DETAILS_REQUIRED,
  CARRIER_REGISTRY_DETAILS_REQUIRED_MESSAGE,
  CARRIER_REGISTRY_KIND_MISMATCH,
  CARRIER_REGISTRY_KIND_MISMATCH_MESSAGE,
  CARRIER_REGISTRY_KINDS,
  effectiveDocument,
  type CarrierAttachmentCategory,
  type CarrierRegistryDetailField,
  type CarrierRegistryKind,
  type CreateCarrierDto,
  type UpdateCarrierDto,
} from '@magguarantee/shared';

import { parseExpiresAt, resolveSlotExpiry } from '../../common/attachments';
import type { CarrierFileToStore } from './carrier-attachments.service';
import type { CarrierFormFiles } from './carrier-form-files';
import type { CarrierApprovedDocument } from './carriers.repository';

/**
 * Mandatory company documents of the carrier form (docs/30 §3 rows 5–7,
 * docs/14 §19.2) — pure planning, no I/O. The service stages the planned files
 * in MinIO and writes them with the carrier in one transaction.
 *
 * Create: the OCP file, the registry file of `registryKind`, and the kabotaż DE
 * insurance when `cabotageDe` — all mandatory (422 `CARRIER_DOCUMENT_REQUIRED`
 * with `extensions.categories`). The foreign register's country / details are
 * checked by the create schema itself (`carrierRegistryDetailsRefine`).
 *
 * Update: checked ONLY when a related field changes, so a PATCH of an old
 * carrier without files is never blocked (its gaps show as `missingDocuments`):
 *  - `registryKind` changed → a `registry` file of the new kind is required,
 *    and the files of EVERY other kind are soft-deleted in the same
 *    transaction (docs/40 §4 — CEIDG, KRS and foreign alike);
 *  - `cabotageDe` switched on → a `cabotageDeInsurance` file is required unless
 *    an approved, live one already exists;
 *  - `cabotageDe` switched off → nothing (the files stay, row 12);
 *  - the foreign register's `registryCountry` / `registryDetails` are checked
 *    against the FINAL kind (`dto.registryKind ?? before.registryKind`,
 *    docs/40 §4, §5 p. 4): see {@link planRegistryDetailsOnUpdate}.
 * A `registry` file on a carrier without any kind (and none chosen in the
 * request) is 422 `CARRIER_REGISTRY_KIND_MISMATCH`.
 *
 * Every planned file carries its expiry per `DOCUMENT_EXPIRY_RULE`
 * (`resolveSlotExpiry`: required with a file, refused without one).
 */
export interface CarrierDocumentPlan {
  files: CarrierFileToStore[];
  /**
   * Registry categories whose live files are soft-deleted (a kind switch:
   * every kind except the new one). Empty = nothing to remove.
   */
  softDeleteCategories: CarrierRegistryKind[];
}

/**
 * The `registryCountry` / `registryDetails` columns an update writes: a key
 * with a string = the new value, a key with `null` = cleared (leaving
 * `foreign`), no key = untouched. `{}` = nothing to write.
 */
export type CarrierRegistryDetailsPatch = Partial<
  Record<CarrierRegistryDetailField, string | null>
>;

/** The update plan: the documents + the foreign register's columns. */
export interface CarrierUpdatePlan extends CarrierDocumentPlan {
  registryDetails: CarrierRegistryDetailsPatch;
}

/** The carrier state an update plan depends on. */
export interface CarrierDocumentsBefore {
  registryKind: CarrierRegistryKind | null;
  registryCountry: string | null;
  registryDetails: string | null;
  cabotageDe: boolean;
  approvedDocuments: readonly CarrierApprovedDocument[];
}

/**
 * What the create plan reads: the strict `CreateCarrierDto`, or a data-fill
 * mode create (docs/37 §4.4) — `registryKind` may be missing there.
 */
export interface CarrierDocumentsOnCreate {
  registryKind?: CarrierRegistryKind | undefined;
  cabotageDe: boolean;
  insuranceExpiresAt?: string | undefined;
  cabotageDeExpiresAt?: string | undefined;
}

/**
 * Create. Strict (`requireFiles`, the default): all mandatory files present.
 * Data-fill mode (`requireFiles: false`, docs/37 §4.4–4.5): every file may be
 * missing — no mark, the gap shows as `missingDocuments` / `registry_unset` —
 * but a sent file still follows the rules: its date required / refused
 * (`resolveSlotExpiry`), and a `registry` file needs `registryKind`
 * (422 `CARRIER_REGISTRY_KIND_MISMATCH`, as on PATCH).
 */
export function planCarrierDocumentsOnCreate(
  dto: CreateCarrierDto | CarrierDocumentsOnCreate,
  files: CarrierFormFiles,
  opts: { requireFiles: boolean } = { requireFiles: true },
): CarrierDocumentPlan {
  const kind = dto.registryKind ?? null;
  if (files.registry && kind === null) throw registryKindMismatch();
  if (opts.requireFiles) {
    const missing: CarrierAttachmentCategory[] = [];
    if (!files.insurance) missing.push('insurance');
    if (!files.registry && kind !== null) missing.push(kind);
    if (dto.cabotageDe && !files.cabotageDeInsurance) {
      missing.push('cabotage_de_insurance');
    }
    assertNothingMissing(missing);
  }
  return {
    files: plannedFiles(files, kind, dto),
    softDeleteCategories: [],
  };
}

export function planCarrierDocumentsOnUpdate(
  before: CarrierDocumentsBefore,
  dto: UpdateCarrierDto,
  files: CarrierFormFiles,
): CarrierUpdatePlan {
  const nextKind = dto.registryKind ?? before.registryKind;
  const kindChanged =
    dto.registryKind !== undefined && dto.registryKind !== before.registryKind;
  // The fields first — the form's order (kind → country → details → file).
  const registryDetails = planRegistryDetailsOnUpdate(before, dto, nextKind);
  if (files.registry && nextKind === null) throw registryKindMismatch();

  const missing: CarrierAttachmentCategory[] = [];
  if (kindChanged && nextKind !== null && !files.registry) missing.push(nextKind);
  const cabotageTurnedOn = dto.cabotageDe === true && !before.cabotageDe;
  if (
    cabotageTurnedOn &&
    !files.cabotageDeInsurance &&
    !hasApproved(before.approvedDocuments, 'cabotage_de_insurance')
  ) {
    missing.push('cabotage_de_insurance');
  }
  assertNothingMissing(missing);
  return {
    files: plannedFiles(files, nextKind, dto),
    softDeleteCategories:
      kindChanged && nextKind !== null ? otherKinds(nextKind) : [],
    registryDetails,
  };
}

/**
 * The foreign register's columns on `PATCH` (docs/40 §4, §5 p. 4, §6.1 p. 5),
 * judged by the FINAL kind:
 *  - final kind not `foreign` (CEIDG, KRS, none) → either field sent is 422
 *    `CARRIER_REGISTRY_DETAILS_NOT_ALLOWED`; stored values are cleared (both
 *    NULL — leaving `foreign`, in the same transaction as the kind);
 *  - switching to `foreign` → both fields required in the request (422
 *    `CARRIER_REGISTRY_DETAILS_REQUIRED`), the file as for any kind change;
 *  - staying `foreign` → either field alone may change, no new file needed;
 *    the merged state must still hold both (a stored gap → 422 REQUIRED).
 */
export function planRegistryDetailsOnUpdate(
  before: CarrierDocumentsBefore,
  dto: Pick<UpdateCarrierDto, CarrierRegistryDetailField>,
  nextKind: CarrierRegistryKind | null,
): CarrierRegistryDetailsPatch {
  const sent = CARRIER_REGISTRY_DETAIL_FIELDS.filter((f) => dto[f] !== undefined);
  if (nextKind !== 'foreign') {
    if (sent.length > 0) throw registryDetailsNotAllowed(sent);
    const stored = Boolean(before.registryCountry) || Boolean(before.registryDetails);
    return before.registryKind === 'foreign' || stored
      ? { registryCountry: null, registryDetails: null }
      : {};
  }
  const switching = before.registryKind !== 'foreign';
  const missing = CARRIER_REGISTRY_DETAIL_FIELDS.filter((f) => {
    const value = dto[f] ?? (switching ? undefined : before[f]);
    return value === undefined || value === null;
  });
  if (missing.length > 0) throw registryDetailsRequired(missing);
  const patch: CarrierRegistryDetailsPatch = {};
  for (const field of sent) patch[field] = dto[field];
  return patch;
}

// ── internals ──────────────────────────────────────────────

function plannedFiles(
  files: CarrierFormFiles,
  registryKind: CarrierRegistryKind | null,
  dates: { insuranceExpiresAt?: string; cabotageDeExpiresAt?: string },
): CarrierFileToStore[] {
  const out: CarrierFileToStore[] = [];
  const insuranceExpiry = resolveSlotExpiry({
    kind: 'carrier',
    category: 'insurance',
    field: 'insuranceExpiresAt',
    raw: dates.insuranceExpiresAt,
    hasFile: files.insurance !== undefined,
  });
  if (files.insurance) {
    out.push({ category: 'insurance', file: files.insurance, expiresAt: insuranceExpiry });
  }
  if (files.registry && registryKind !== null) {
    out.push({
      category: registryKind,
      file: files.registry,
      // Rule `none` — the registry slot has no date part at all.
      expiresAt: parseExpiresAt('carrier', registryKind, undefined, 'registry'),
    });
  }
  const cabotageExpiry = resolveSlotExpiry({
    kind: 'carrier',
    category: 'cabotage_de_insurance',
    field: 'cabotageDeExpiresAt',
    raw: dates.cabotageDeExpiresAt,
    hasFile: files.cabotageDeInsurance !== undefined,
  });
  if (files.cabotageDeInsurance) {
    out.push({
      category: 'cabotage_de_insurance',
      file: files.cabotageDeInsurance,
      expiresAt: cabotageExpiry,
    });
  }
  return out;
}

function hasApproved(
  docs: readonly CarrierApprovedDocument[],
  category: CarrierAttachmentCategory,
): boolean {
  return effectiveDocument(docs.filter((d) => d.category === category)) !== null;
}

/** Every registry kind except `kind` — whose files a switch to `kind` removes. */
function otherKinds(kind: CarrierRegistryKind): CarrierRegistryKind[] {
  return CARRIER_REGISTRY_KINDS.filter((k) => k !== kind);
}

function assertNothingMissing(missing: CarrierAttachmentCategory[]): void {
  if (missing.length === 0) return;
  throw new UnprocessableEntityException({
    message: CARRIER_DOCUMENT_REQUIRED_MESSAGE,
    extensions: { code: CARRIER_DOCUMENT_REQUIRED, categories: missing },
  });
}

function registryKindMismatch(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: CARRIER_REGISTRY_KIND_MISMATCH_MESSAGE,
    extensions: { code: CARRIER_REGISTRY_KIND_MISMATCH, registryKind: null },
  });
}

function registryDetailsRequired(
  fields: CarrierRegistryDetailField[],
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: CARRIER_REGISTRY_DETAILS_REQUIRED_MESSAGE,
    extensions: { code: CARRIER_REGISTRY_DETAILS_REQUIRED, fields },
  });
}

function registryDetailsNotAllowed(
  fields: CarrierRegistryDetailField[],
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: CARRIER_REGISTRY_DETAILS_NOT_ALLOWED_MESSAGE,
    extensions: { code: CARRIER_REGISTRY_DETAILS_NOT_ALLOWED, fields },
  });
}
