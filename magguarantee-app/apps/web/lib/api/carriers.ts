// Typed API wrappers for /api/v1/carriers/*. All requests go through apiJson
// so they pick up cookie credentials, refresh-on-401, and ApiResponseError
// shaping.

import type {
  ArchiveCarrierDto,
  CarrierAttachmentCategory,
  CarrierAttachmentDto,
  CarrierDocumentsOverviewDto,
  CarrierDto,
  CarrierFilters,
  CarrierWithTemporaryPasswordDto,
  CreateCarrierDto,
  DeleteWithReasonDto,
  DriverAttachmentCategory,
  DriverAttachmentDto,
  MyCarrierDto,
  TrailerAttachmentCategory,
  TrailerAttachmentDto,
  UpdateCarrierDto,
  VehicleAttachmentCategory,
  VehicleAttachmentDto,
} from '@magguarantee/shared';

import { apiBlob, apiForm, apiJson } from './client';
import { type Paginated, toQuery } from './query';

export function listCarriers(
  filters: CarrierFilters = { limit: 50 },
): Promise<Paginated<CarrierDto>> {
  return apiJson<Paginated<CarrierDto>>(
    `/carriers${toQuery(filters)}`,
    { method: 'GET' },
  );
}

export function getCarrier(id: string): Promise<CarrierDto> {
  return apiJson<CarrierDto>(`/carriers/${id}`, { method: 'GET' });
}

/**
 * `GET /carriers/me` — «Moja firma», the caller's OWN carrier (docs/42 stage 2,
 * docs/14 §27.12): `carriers.read_own`, role `przewoznik` only (an admin gets
 * 403 — gate the query with `canReadMyCarrier`).
 */
export function getMyCarrier(): Promise<MyCarrierDto> {
  return apiJson<MyCarrierDto>('/carriers/me', { method: 'GET' });
}

/**
 * File parts of the carrier form (docs/13 Carriers «Документы фирмы в форме
 * перевозчика», docs/14 §19.2) — ONE file per part; the api field names MUST
 * match exactly (`apps/api/.../carrier-form-files.ts`):
 *  - `insurance`           → OCP, date in the `insuranceExpiresAt` text part;
 *  - `registry`            → the CEIDG / KRS / foreign-register document of
 *                            `registryKind`, no date (with `foreign` the text
 *                            parts `registryCountry` + `registryDetails` go too);
 *  - `cabotageDeInsurance` → kabotaż DE insurance, date in `cabotageDeExpiresAt`.
 */
export interface CarrierFormFiles {
  insurance?: File;
  registry?: File;
  cabotageDeInsurance?: File;
}

function hasCarrierFormFiles(files: CarrierFormFiles): boolean {
  return Boolean(files.insurance || files.registry || files.cabotageDeInsurance);
}

/**
 * Serialises the carrier form into `FormData` per the api multipart contract
 * (`multipart-coerce.ts`): booleans → `'true'` / `'false'`, numbers → numeric
 * strings, strings as-is, `undefined` / `null` → the part is omitted.
 */
function toCarrierFormData(
  body: Record<string, unknown>,
  files: CarrierFormFiles,
): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'boolean') fd.append(key, value ? 'true' : 'false');
    else fd.append(key, String(value));
  }
  if (files.insurance) fd.append('insurance', files.insurance);
  if (files.registry) fd.append('registry', files.registry);
  if (files.cabotageDeInsurance) fd.append('cabotageDeInsurance', files.cabotageDeInsurance);
  return fd;
}

/**
 * `POST /carriers` — `multipart/form-data` since 2026-10-29: the OCP file and
 * the registry file are mandatory (422 `CARRIER_DOCUMENT_REQUIRED`), the
 * kabotaż DE insurance too when `cabotageDe`.
 */
export function createCarrier(
  body: CreateCarrierDto,
  files: CarrierFormFiles = {},
): Promise<CarrierWithTemporaryPasswordDto> {
  return apiForm<CarrierWithTemporaryPasswordDto>(
    '/carriers',
    toCarrierFormData(body, files),
    { method: 'POST' },
  );
}

/**
 * `PATCH /carriers/:id` — multipart when the form carries a file, otherwise a
 * plain JSON body (still accepted, and the only way to send a JSON `null`).
 */
export function updateCarrier(
  id: string,
  body: UpdateCarrierDto,
  files: CarrierFormFiles = {},
): Promise<CarrierDto> {
  if (hasCarrierFormFiles(files)) {
    return apiForm<CarrierDto>(`/carriers/${id}`, toCarrierFormData(body, files), {
      method: 'PATCH',
    });
  }
  return apiJson<CarrierDto>(`/carriers/${id}`, {
    method: 'PATCH',
    json: body,
  });
}

/**
 * Admin/opiekun password reset for a carrier. Unlike the internal-user reset
 * there is no generate/custom choice — the API always generates (no body), so
 * the caller only confirms. Returns the fresh one-time password ONCE; the
 * carrier also receives it by email (`account-password-reset`).
 */
export function resetCarrierPassword(
  id: string,
): Promise<CarrierWithTemporaryPasswordDto> {
  return apiJson<CarrierWithTemporaryPasswordDto>(
    `/carriers/${id}/reset-password`,
    { method: 'POST' },
  );
}

/**
 * «Archiwizuj» (docs/39 §4.2–4.5, docs/14 §19.17.2) — `POST /carriers/:id/archive`
 * `{ reason? }` (`ArchiveCarrierSchema`: trimmed, ≤ 500, empty = none). The
 * carrier and its whole live fleet go to the archive under one timestamp; the
 * answer is the archived `CarrierDto`. 409 `CARRIER_HAS_OPEN_WORK` (the lists
 * in `extensions`) / `CARRIER_ALREADY_ARCHIVED` — `lib/api/problemCode.ts`.
 * Admin and the carrier's opiekun (`carriers.archive`).
 */
export function archiveCarrier(id: string, body: ArchiveCarrierDto): Promise<CarrierDto> {
  return apiJson<CarrierDto>(`/carriers/${id}/archive`, { method: 'POST', json: body });
}

/**
 * «Przywróć» (docs/39 §4.6, docs/14 §19.17.4) — `POST /carriers/:id/restore`,
 * no body. The carrier, its account and the fleet archived with it come back;
 * the answer is the live `CarrierDto`. 409 `CARRIER_NOT_ARCHIVED` for a live
 * one. Admin and the carrier's opiekun (`carriers.archive`).
 */
export function restoreCarrier(id: string): Promise<CarrierDto> {
  return apiJson<CarrierDto>(`/carriers/${id}/restore`, { method: 'POST' });
}

/**
 * «Usuń trwale» (docs/39 §4.1, docs/14 §19.17.3) — irreversible removal of a
 * carrier WITHOUT history (live or archived), its fleet, files and login.
 * Admin-only (`carriers.delete`); the `reason` (min 3, max 500) lands in
 * `audit_log.metadata.reason`. 409 `CARRIER_HAS_REFERENCES` with the counts of
 * its history in `extensions` — `lib/api/problemCode.ts`.
 */
export function hardDeleteCarrier(
  id: string,
  body: DeleteWithReasonDto,
): Promise<void> {
  return apiJson<void>(`/carriers/${id}/hard`, { method: 'DELETE', json: body });
}

// ─── Attachments (company documents) ─────────────────────
//
// Unlike vehicle/driver attachments (which ride the entity's create/edit
// form), carrier documents are managed independently from a "Documents" tab —
// hence standalone upload/list/download/delete endpoints under
// `/carriers/:id/attachments`. Per docs/13-api-design.md#carriers. `:id` is the
// carrier UUID.

export function listCarrierAttachments(
  carrierId: string,
): Promise<CarrierAttachmentDto[]> {
  return apiJson<CarrierAttachmentDto[]>(
    `/carriers/${carrierId}/attachments`,
    { method: 'GET' },
  );
}

/**
 * Uploads a single carrier document. `multipart/form-data` — the file rides as
 * the `file` part, the document category as the `category` text part and its
 * expiry as `expiresAt` (omitted when empty; the rule per category is
 * `DOCUMENT_EXPIRY_RULE.carrier` — 422 `DOCUMENT_EXPIRY_REQUIRED` /
 * `DOCUMENT_EXPIRY_NOT_ALLOWED`). A CEIDG / KRS file must match the carrier's
 * `registryKind` (422 `CARRIER_REGISTRY_KIND_MISMATCH`). The server decides
 * the status: a carrier's upload is `pending`, a staff upload `approved`.
 */
export function uploadCarrierAttachment(
  carrierId: string,
  category: CarrierAttachmentCategory,
  file: File,
  expiresAt?: string | null,
): Promise<CarrierAttachmentDto> {
  const fd = new FormData();
  fd.append('category', category);
  if (expiresAt) fd.append('expiresAt', expiresAt);
  fd.append('file', file);
  return apiForm<CarrierAttachmentDto>(
    `/carriers/${carrierId}/attachments`,
    fd,
    { method: 'POST' },
  );
}

/**
 * `PATCH /carriers/:id/attachments/:attachmentId` `{ expiresAt }` — admin
 * changes the expiry of an existing company document
 * (`carrier_documents.edit_expiry` since 2026-11-03, docs/14 B.5a). `null`
 * clears it (only `other`, whose rule is optional).
 */
export function updateCarrierAttachmentExpiry(
  carrierId: string,
  attachmentId: string,
  expiresAt: string | null,
): Promise<CarrierAttachmentDto> {
  return apiJson<CarrierAttachmentDto>(
    `/carriers/${carrierId}/attachments/${attachmentId}`,
    { method: 'PATCH', json: { expiresAt } },
  );
}

/** One fleet-document upload from the «Dokumenty» tab footer (docs/14 B.5b). */
export type CarrierFleetUploadTarget =
  | { kind: 'vehicle'; entityId: string; category: VehicleAttachmentCategory }
  | { kind: 'trailer'; entityId: string; category: TrailerAttachmentCategory }
  | { kind: 'driver'; entityId: string; category: DriverAttachmentCategory };

/** The attachment DTO the fleet upload route answers with. */
export type CarrierFleetAttachmentDto =
  | VehicleAttachmentDto
  | TrailerAttachmentDto
  | DriverAttachmentDto;

const FLEET_SEGMENT: Record<CarrierFleetUploadTarget['kind'], string> = {
  vehicle: 'vehicles',
  trailer: 'trailers',
  driver: 'drivers',
};

/**
 * `POST /carriers/:id/{vehicles|trailers|drivers}/:entityId/attachments` —
 * carrier-scoped upload of ONE fleet file (`carrier_documents.add`, docs/30
 * §3 row 10): `file` + `category`, plus `expiresAt` for a trailer / driver
 * file (required — `DOCUMENT_EXPIRY_RULE.trailer` / `.driver`). A vehicle file
 * (umowa GPS / porozumienie) has no expiry since 2026-11-12 — no `expiresAt`
 * part is ever sent for it, whatever the caller passes. The entity must belong
 * to the carrier (404 otherwise). Status as for company documents: `pending`
 * for a carrier, `approved` for staff.
 */
export function uploadCarrierFleetAttachment(
  carrierId: string,
  target: CarrierFleetUploadTarget,
  file: File,
  expiresAt?: string | null,
): Promise<CarrierFleetAttachmentDto> {
  const fd = new FormData();
  fd.append('category', target.category);
  if (expiresAt && target.kind !== 'vehicle') fd.append('expiresAt', expiresAt);
  fd.append('file', file);
  return apiForm<CarrierFleetAttachmentDto>(
    `/carriers/${carrierId}/${FLEET_SEGMENT[target.kind]}/${target.entityId}/attachments`,
    fd,
    { method: 'POST' },
  );
}

/**
 * Downloads an attachment's bytes. The endpoint is authenticated and streams
 * `Content-Disposition: inline` — it is NOT a public URL, so we fetch it
 * through the auth/refresh-aware client and hand back a `Blob`.
 */
export function downloadCarrierAttachment(
  carrierId: string,
  attachmentId: string,
): Promise<Blob> {
  return apiBlob(
    `/carriers/${carrierId}/attachments/${attachmentId}/download`,
    { method: 'GET' },
  );
}

export function deleteCarrierAttachment(
  carrierId: string,
  attachmentId: string,
): Promise<void> {
  return apiJson<void>(
    `/carriers/${carrierId}/attachments/${attachmentId}`,
    { method: 'DELETE' },
  );
}

// ─── Documents overview (opiekun "Dokumenty" tab) ─────────
//
// Read-only aggregate that gathers EVERY document tied to one carrier — its own
// company docs plus per-vehicle / per-trailer / per-driver files — grouped by
// owning entity, so the opiekun "Dokumenty" tab renders them in one round trip
// (soft-delete filtering is centralised server-side). Roles: admin, opiekun-own,
// przewoznik-own through the per-user `carrier_documents.read`. Every file of
// any status (pending / approved / rejected) with its expiry, plus the
// carrier's `registryKind`, `cabotageDe`, `missingDocuments` and active fleet
// (the upload footer's entity picker). Downloads are NOT re-invented — each
// grouped entry carries the ids the existing per-entity
// `…/attachments/:id/download` routes need.

export function getCarrierDocumentsOverview(
  carrierId: string,
): Promise<CarrierDocumentsOverviewDto> {
  return apiJson<CarrierDocumentsOverviewDto>(
    `/carriers/${carrierId}/documents/overview`,
    { method: 'GET' },
  );
}
