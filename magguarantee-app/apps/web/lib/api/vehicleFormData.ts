// The `multipart/form-data` body of `POST /vehicles` and `PATCH /vehicles/:id`
// (`lib/api/vehicles.ts`). Its own module so the parts are unit-tested in node
// without the fetch client.

/**
 * Files to upload per attachment category. Each array maps to a multipart
 * file field; the API field names MUST match exactly (see
 * `apps/api/.../vehicle-attachments.constants.ts`).
 */
export interface VehicleAttachmentUploads {
  /** Umowa GPS scan — multipart field `gps` (required when GPS number set). */
  gps?: File[];
  /** Porozumienie scan — multipart field `agreement` (SOFT: never blocks save). */
  agreement?: File[];
}

/** Scalar fields that must be JSON-encoded as multipart string parts. */
const ARRAY_FIELDS = new Set(['wasteCountries', 'adrClasses', 'removeAttachmentIds']);

/**
 * Ids whose `null` travels as an EMPTY part — multipart has no other way to
 * say `null`; the api decodes it back (`NULLABLE_ID_FIELDS` of its
 * multipart-coerce, docs/14 §7.9.22 A): «Bez planisty / zespołu (na razie)».
 */
const NULLABLE_ID_FIELDS = new Set(['plannerId', 'dispatchTeamId']);

/**
 * Serialises a vehicle DTO into `FormData`. Per the API multipart contract:
 *  - booleans → the literal strings `'true'` / `'false'`
 *  - numbers  → numeric strings
 *  - arrays   → JSON-encoded strings
 *  - strings  → as-is (an empty `gpsDeviceNumber` = take the device off)
 *  - `null` `plannerId` / `dispatchTeamId` → an empty part (= `null`)
 *  - any other `undefined` / `null` → the part is omitted entirely
 */
export function toVehicleFormData(
  body: Record<string, unknown>,
  files: VehicleAttachmentUploads = {},
): FormData {
  const fd = new FormData();

  for (const [key, value] of Object.entries(body)) {
    if (value === null && NULLABLE_ID_FIELDS.has(key)) {
      fd.append(key, '');
      continue;
    }
    if (value === undefined || value === null) continue;
    if (ARRAY_FIELDS.has(key)) {
      fd.append(key, JSON.stringify(value));
    } else if (typeof value === 'boolean') {
      fd.append(key, value ? 'true' : 'false');
    } else {
      fd.append(key, String(value));
    }
  }

  // File parts — one append per file, all under the multipart field name
  // (must match apps/api/.../vehicle-attachments.constants.ts exactly).
  for (const file of files.gps ?? []) fd.append('gps', file);
  for (const file of files.agreement ?? []) fd.append('agreement', file);

  return fd;
}
