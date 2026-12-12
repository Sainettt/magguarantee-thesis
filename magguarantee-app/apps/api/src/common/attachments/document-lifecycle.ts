import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  DOCUMENT_EXPIRY_NOT_ALLOWED,
  DOCUMENT_EXPIRY_NOT_ALLOWED_MESSAGE,
  DOCUMENT_EXPIRY_REQUIRED,
  DOCUMENT_EXPIRY_REQUIRED_MESSAGE,
  IsoDateSchema,
  documentExpirySeverity,
  expiryRuleFor,
  type AlertSeverity,
  type DocumentCategoryOf,
  type DocumentKind,
  type DocumentStatus,
  type DocumentUploader,
} from '@magguarantee/shared';

/**
 * Document lifecycle primitives shared by the four attachment modules
 * (carrier / vehicle / trailer / driver) — docs/30 §3 rows 1–4. The rule
 * table itself (`DOCUMENT_EXPIRY_RULE`) lives in `@magguarantee/shared`; this
 * file turns it into api behaviour: parse an `expiresAt` text part (422 with
 * the shared codes) and map a row's lifecycle columns onto the wire fields.
 */

/** Prisma `select` for the uploader relation every attachment DTO renders. */
export const UPLOADED_BY_SELECT = {
  select: { id: true, login: true, name: true },
} as const;

/** The lifecycle columns of an attachment row, as the repositories flatten them. */
export interface AttachmentLifecycleRow {
  expiresAt: Date | null;
  status: DocumentStatus;
  reviewedAt: Date | null;
  rejectReason: string | null;
  uploadedBy: DocumentUploader | null;
}

/** The wire half of {@link AttachmentLifecycleRow} (`documentFileFields`). */
export interface AttachmentLifecycleDto {
  expiresAt: string | null;
  status: DocumentStatus;
  reviewedAt: string | null;
  rejectReason: string | null;
  expirySeverity: AlertSeverity | null;
  uploadedBy: DocumentUploader | null;
}

/**
 * Maps a row's lifecycle columns to the DTO fields. `expirySeverity` is the
 * ALERT severity (approved files only — `documentExpirySeverity`).
 */
export function documentLifecycleToDto(
  row: AttachmentLifecycleRow,
  now: Date = new Date(),
): AttachmentLifecycleDto {
  return {
    expiresAt: row.expiresAt ? toIsoDate(row.expiresAt) : null,
    status: row.status,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    rejectReason: row.rejectReason,
    expirySeverity: documentExpirySeverity(
      { status: row.status, expiresAt: row.expiresAt },
      now,
    ),
    uploadedBy: row.uploadedBy,
  };
}

/** Prisma `@db.Date` value → `YYYY-MM-DD`. */
export function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** True for "no date given" — absent part, empty part, or JSON `null`. */
function isBlank(raw: string | null | undefined): raw is '' | null | undefined {
  return raw === undefined || raw === null || raw === '';
}

/**
 * Parses one `expiresAt` value against `DOCUMENT_EXPIRY_RULE[kind][category]`
 * — the one check every upload path (and the PATCH expiry routes) runs:
 *  - `required` + blank → 422 `DOCUMENT_EXPIRY_REQUIRED`;
 *  - `none` + a value   → 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`;
 *  - `optional` + blank → `null`;
 *  - a malformed date   → 400 (a client encoding error, like the Zod pipe).
 * `field` names the request part for the web (`extensions.field`).
 * Returns the date at UTC midnight (the `@db.Date` convention) or `null`.
 */
export function parseExpiresAt<K extends DocumentKind>(
  kind: K,
  category: DocumentCategoryOf<K>,
  raw: string | null | undefined,
  field = 'expiresAt',
): Date | null {
  const rule = expiryRuleFor(kind, category);
  if (isBlank(raw)) {
    if (rule === 'required') {
      throw expiryError(DOCUMENT_EXPIRY_REQUIRED, DOCUMENT_EXPIRY_REQUIRED_MESSAGE, category, field);
    }
    return null;
  }
  if (rule === 'none') {
    throw expiryError(
      DOCUMENT_EXPIRY_NOT_ALLOWED,
      DOCUMENT_EXPIRY_NOT_ALLOWED_MESSAGE,
      category,
      field,
    );
  }
  if (!IsoDateSchema.safeParse(raw).success) {
    throw new BadRequestException(
      `Pole '${field}' musi być datą w formacie RRRR-MM-DD`,
    );
  }
  return new Date(`${raw}T00:00:00.000Z`);
}

/**
 * The expiry of a multipart form SLOT (one file field + its `<field>ExpiresAt`
 * text part). With a new file the date follows {@link parseExpiresAt}; without
 * one a date has nothing to attach to — 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`
 * (the form disables the date until a file is picked, docs/14 §13.2.5).
 */
export function resolveSlotExpiry<K extends DocumentKind>(args: {
  kind: K;
  category: DocumentCategoryOf<K>;
  field: string;
  raw: string | null | undefined;
  hasFile: boolean;
}): Date | null {
  if (args.hasFile) {
    return parseExpiresAt(args.kind, args.category, args.raw, args.field);
  }
  if (!isBlank(args.raw)) {
    throw expiryError(
      DOCUMENT_EXPIRY_NOT_ALLOWED,
      'Data ważności bez nowego pliku — dołącz plik albo usuń datę.',
      args.category,
      args.field,
    );
  }
  return null;
}

function expiryError(
  code: string,
  message: string,
  category: string,
  field: string,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message,
    extensions: { code, category, field },
  });
}
