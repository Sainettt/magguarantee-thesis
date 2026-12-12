// Reading the document-rule refusals of the api (docs/30 §6 «Этап 3», docs/13
// Carriers / Vehicles) off an error, so a form can put each one on the field it
// is about instead of a generic toast:
//
//   - 422 `DOCUMENT_EXPIRY_REQUIRED` / `DOCUMENT_EXPIRY_NOT_ALLOWED` —
//     `extensions: { code, category, field }`, `field` = the date part of the
//     slot (`insuranceExpiresAt`, `adrExpiresAt`, …; `expiresAt` for the
//     single-file upload routes). A Zod-refine refusal carries `{ code }` only.
//     (No vehicle slot: umowa GPS / porozumienie have no date since 2026-11-12;
//     no trailer slot: certyfikat XL has none since 2026-11-23.)
//   - 422 `CARRIER_DOCUMENT_REQUIRED` — `extensions: { code, categories }`, the
//     missing `CarrierAttachmentCategory` values of the carrier form.
//   - 422 `CARRIER_REGISTRY_KIND_MISMATCH` — `extensions: { code, category?,
//     registryKind }`, a CEIDG / KRS / foreign-register file of the wrong kind.
//   - 422 `CARRIER_REGISTRY_DETAILS_REQUIRED` / `_NOT_ALLOWED` (docs/40) — the
//     foreign register's country / line missing with «Zagraniczny», or sent
//     with another kind. The service answers `extensions: { code, fields }`;
//     the Zod refine of a create `extensions: { code }` + `issues[].path`. The
//     forms map REQUIRED onto the fields EMPTY locally (docs/14 §19.18.2) and
//     NOT_ALLOWED onto the form-level line, so only the code is read here.
//   - 403 `ATTACHMENT_REMOVE_FORBIDDEN` — `extensions: { code }`, the
//     vehicle / trailer / driver PATCH named files in `removeAttachmentIds`
//     but the caller lacks `carrier_documents.delete` (admin and opiekun by
//     role since 2026-11-12 — so a staff member whose `.delete` was revoked).
//     Nothing was written.

import {
  ATTACHMENT_REMOVE_FORBIDDEN,
  CARRIER_DOCUMENT_REQUIRED,
  CARRIER_REGISTRY_DETAILS_NOT_ALLOWED,
  CARRIER_REGISTRY_DETAILS_REQUIRED,
  CARRIER_REGISTRY_KIND_MISMATCH,
  CarrierAttachmentCategorySchema,
  DOCUMENT_EXPIRY_NOT_ALLOWED,
  DOCUMENT_EXPIRY_REQUIRED,
  type CarrierAttachmentCategory,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { problemCode, problemExtensions } from '@/lib/api/problemCode';

export interface DocumentExpiryProblem {
  code: typeof DOCUMENT_EXPIRY_REQUIRED | typeof DOCUMENT_EXPIRY_NOT_ALLOWED;
  /** The date part the refusal is about; `null` when the api did not name it. */
  field: string | null;
}

/** A 422 expiry refusal, or `null` for any other error. */
export function documentExpiryProblem(err: unknown): DocumentExpiryProblem | null {
  const code = problemCode(err);
  if (code !== DOCUMENT_EXPIRY_REQUIRED && code !== DOCUMENT_EXPIRY_NOT_ALLOWED) return null;
  const field = problemExtensions(err)?.field;
  return { code, field: typeof field === 'string' ? field : null };
}

/**
 * The missing categories of a 422 `CARRIER_DOCUMENT_REQUIRED` (known values
 * only, in the api's order), or `null` for any other error.
 */
export function carrierDocumentRequiredProblem(
  err: unknown,
): CarrierAttachmentCategory[] | null {
  if (problemCode(err) !== CARRIER_DOCUMENT_REQUIRED) return null;
  const raw = problemExtensions(err)?.categories;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c) => {
    const parsed = CarrierAttachmentCategorySchema.safeParse(c);
    return parsed.success ? [parsed.data] : [];
  });
}

/** True for a 422 `CARRIER_REGISTRY_KIND_MISMATCH`. */
export function isRegistryKindMismatch(err: unknown): boolean {
  return problemCode(err) === CARRIER_REGISTRY_KIND_MISMATCH;
}

/**
 * The foreign-register refusal of a carrier save (docs/40): `required` — 422
 * `CARRIER_REGISTRY_DETAILS_REQUIRED`, `notAllowed` — 422
 * `CARRIER_REGISTRY_DETAILS_NOT_ALLOWED`; `null` for any other error.
 */
export function registryDetailsProblem(err: unknown): 'required' | 'notAllowed' | null {
  const code = problemCode(err);
  if (code === CARRIER_REGISTRY_DETAILS_REQUIRED) return 'required';
  if (code === CARRIER_REGISTRY_DETAILS_NOT_ALLOWED) return 'notAllowed';
  return null;
}

/** The problem detail of an api error, verbatim; `null` without one. */
export function problemDetail(err: unknown): string | null {
  return err instanceof ApiResponseError && typeof err.data?.detail === 'string'
    ? err.data.detail
    : null;
}

/**
 * True for a 403 `ATTACHMENT_REMOVE_FORBIDDEN` — the forms never send
 * `removeAttachmentIds` without the right, so this only happens when the
 * right was taken away mid-session (stale `/auth/me`).
 */
export function isAttachmentRemoveForbidden(err: unknown): boolean {
  return problemCode(err) === ATTACHMENT_REMOVE_FORBIDDEN;
}
