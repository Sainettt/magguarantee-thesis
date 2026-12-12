import { assertUploadAllowed, type UploadedFile } from '../../common/attachments';

/**
 * File parts of the multipart carrier form — `POST /carriers` and
 * `PATCH /carriers/:id` (docs/30 §5, docs/14 §19.2). Web MUST use these exact
 * field names; ONE file per field:
 *  - `insurance`           → category `insurance` (OCP), date `insuranceExpiresAt`;
 *  - `registry`            → category `ceidg` / `krs` / `foreign` — the
 *                            request's (or, on PATCH, the carrier's)
 *                            `registryKind`; no date;
 *  - `cabotageDeInsurance` → category `cabotage_de_insurance`, date
 *                            `cabotageDeExpiresAt`.
 * The licence / KREPTD / other documents are uploaded from the «Dokumenty»
 * tab (`POST /carriers/:id/attachments`), not from the form.
 */
export const CARRIER_FORM_FILE_FIELDS = [
  'insurance',
  'registry',
  'cabotageDeInsurance',
] as const;
export type CarrierFormFileField = (typeof CARRIER_FORM_FILE_FIELDS)[number];

/** The files of one carrier-form request, one per field at most. */
export type CarrierFormFiles = Partial<Record<CarrierFormFileField, UploadedFile>>;

/** `FileFieldsInterceptor` config — `maxCount: 1` per field (multer → 400 on more). */
export const CARRIER_FORM_UPLOAD_FIELDS = CARRIER_FORM_FILE_FIELDS.map(
  (name) => ({ name, maxCount: 1 }),
);

/** The shape `FileFieldsInterceptor` produces. */
export type CarrierMultipartFiles =
  | Record<string, UploadedFile[] | undefined>
  | undefined;

/**
 * Picks the (single) file of each carrier-form field and validates its MIME
 * type and size (422 on the first violation, `common/attachments`). A JSON
 * request carries no files → `{}`.
 */
export function collectCarrierFormFiles(
  files: CarrierMultipartFiles,
): CarrierFormFiles {
  const out: CarrierFormFiles = {};
  if (!files) return out;
  for (const field of CARRIER_FORM_FILE_FIELDS) {
    const file = files[field]?.[0];
    if (!file) continue;
    assertUploadAllowed(file);
    out[field] = file;
  }
  return out;
}
