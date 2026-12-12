// Document verification queue — docs/30 §3 rows 3, 11, 14; docs/14 §18.4
// («Weryfikacja dokumentów»); docs/13 «Document verification».
//
// A file uploaded by a carrier waits as `pending` until a verifier (pracownik /
// admin, `carrier_documents.verify`) approves it or rejects it with a reason.
// The queue spans the four attachment tables of ALL carriers; the api module
// `document-verification` serves it, the web page renders it.

import { z } from 'zod';

import { CarrierAttachmentCategorySchema } from './carriers';
import { emptyStringToUndefined, IsoDateTimeSchema, UuidSchema } from './common';
import { DocumentKindSchema, documentFileFields } from './documents';
import { DriverAttachmentCategorySchema } from './drivers';
import { TrailerAttachmentCategorySchema } from './trailers';
import { VehicleAttachmentCategorySchema } from './vehicles';

// ─── Error codes ─────────────────────────────────────────

/**
 * 409 — approve / reject on a file that is no longer `pending`: another
 * verifier decided it first (the status change is a conditional UPDATE, so two
 * verifiers can never both win), or it was approved at upload. A state
 * conflict, like `REKLAMACJA_ALREADY_SUBMITTED` (docs/30 §3 row 14) — the web
 * shows `documentVerification.errors.stale` and refreshes the queue.
 */
export const DOCUMENT_NOT_PENDING = 'DOCUMENT_NOT_PENDING' as const;

/** Human fallback for {@link DOCUMENT_NOT_PENDING} — the web localises by code. */
export const DOCUMENT_NOT_PENDING_MESSAGE =
  'Ten plik został już rozpatrzony.';

/**
 * 422 — `POST …/reject` with a reason shorter than
 * {@link DOCUMENT_REJECT_REASON_MIN} characters after trimming (empty
 * included). A missing `reason` or a non-string is a plain 400 (shape error).
 */
export const DOCUMENT_REJECT_REASON_REQUIRED =
  'DOCUMENT_REJECT_REASON_REQUIRED' as const;

/** Human fallback for {@link DOCUMENT_REJECT_REASON_REQUIRED}. */
export const DOCUMENT_REJECT_REASON_REQUIRED_MESSAGE =
  'Podaj powód odrzucenia (min. 3 znaki).';

/** Reason length bounds AFTER trimming (docs/14 §18.4 C.7: min 3 / max 500). */
export const DOCUMENT_REJECT_REASON_MIN = 3;
export const DOCUMENT_REJECT_REASON_MAX = 500;

// ─── Queue item ──────────────────────────────────────────

/**
 * The carrier a file belongs to. `name` is the label the alerts use (the
 * carrier user's name, else the company), `null` when neither is set — the web
 * renders `name ?? login` (docs/14 §18.4 C.5).
 */
export const DocumentVerificationCarrierSchema = z.object({
  id: UuidSchema,
  name: z.string().nullable(),
  login: z.string(),
});
export type DocumentVerificationCarrier = z.infer<
  typeof DocumentVerificationCarrierSchema
>;

/** Company document — no entity beyond the carrier itself. */
export const DocumentVerificationCompanyEntitySchema = z.object({
  kind: z.literal('company'),
});

/**
 * `registration` = the plate number; `sideNumber` = `Vehicle.sideNumber`
 * (2026-11-05, docs/32 — added beside the plate, the old «never the side
 * number» rule is superseded), `null` when unset. Rendered with
 * `formatVehicleLabel({ plateNumber: registration, sideNumber })`.
 */
export const DocumentVerificationVehicleEntitySchema = z.object({
  kind: z.literal('vehicle'),
  id: UuidSchema,
  registration: z.string(),
  sideNumber: z.string().nullable(),
});

/** `registration` = the trailer's plate number. */
export const DocumentVerificationTrailerEntitySchema = z.object({
  kind: z.literal('trailer'),
  id: UuidSchema,
  registration: z.string(),
});

/** `fullName` = «{firstName} {lastName}». */
export const DocumentVerificationDriverEntitySchema = z.object({
  kind: z.literal('driver'),
  id: UuidSchema,
  fullName: z.string(),
});

/** What the file is attached to — the second line of the «Dokument» cell. */
export const DocumentVerificationEntitySchema = z.discriminatedUnion('kind', [
  DocumentVerificationCompanyEntitySchema,
  DocumentVerificationVehicleEntitySchema,
  DocumentVerificationTrailerEntitySchema,
  DocumentVerificationDriverEntitySchema,
]);
export type DocumentVerificationEntity = z.infer<
  typeof DocumentVerificationEntitySchema
>;

/**
 * Fields every queue item carries, whatever its kind:
 *  - `attachmentId` — the row of the kind's attachment table (the `:attachmentId`
 *    of the download / approve / reject routes, together with `kind`);
 *  - `fileName`, `size` (bytes), `mimeType`;
 *  - `uploadedAt` — when the file was uploaded (`createdAt`); the queue is
 *    sorted by it, oldest first;
 *  - `carrier`;
 *  - the lifecycle fields of every document DTO (`documentFileFields`):
 *    `expiresAt`, `status` (`pending` in the queue; `approved` / `rejected`
 *    in the approve / reject response), `reviewedAt`, `rejectReason`,
 *    `expirySeverity` (approved files only — the «Ważny do» cell tones a
 *    pending date itself with `severityForExpiry`), `uploadedBy`
 *    (`{ id, login, name }` — «przez {name}»).
 */
const itemBase = {
  attachmentId: UuidSchema,
  fileName: z.string(),
  size: z.number().int().nonnegative(),
  mimeType: z.string(),
  uploadedAt: IsoDateTimeSchema,
  carrier: DocumentVerificationCarrierSchema,
  ...documentFileFields,
};

/**
 * One file of the verification queue (`GET /document-verification`), and the
 * response of `POST …/approve` / `…/reject` (the same file after the
 * decision). Discriminated on `kind`: the category is the kind's category
 * enum and the entity matches the kind (`carrier` ↔ `{ kind: 'company' }`).
 */
export const DocumentVerificationItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('carrier'),
    category: CarrierAttachmentCategorySchema,
    entity: DocumentVerificationCompanyEntitySchema,
    ...itemBase,
  }),
  z.object({
    kind: z.literal('vehicle'),
    category: VehicleAttachmentCategorySchema,
    entity: DocumentVerificationVehicleEntitySchema,
    ...itemBase,
  }),
  z.object({
    kind: z.literal('trailer'),
    category: TrailerAttachmentCategorySchema,
    entity: DocumentVerificationTrailerEntitySchema,
    ...itemBase,
  }),
  z.object({
    kind: z.literal('driver'),
    category: DriverAttachmentCategorySchema,
    entity: DocumentVerificationDriverEntitySchema,
    ...itemBase,
  }),
]);
export type DocumentVerificationItem = z.infer<
  typeof DocumentVerificationItemSchema
>;

/**
 * `GET /document-verification` response — every pending file matching the
 * filters, oldest `uploadedAt` first (then `attachmentId`). No pagination: the
 * queue is bounded by the pace of human verification (decision, docs/13).
 * `total` = `items.length`.
 */
export const DocumentVerificationListSchema = z.object({
  items: z.array(DocumentVerificationItemSchema),
  total: z.number().int().nonnegative(),
});
export type DocumentVerificationList = z.infer<
  typeof DocumentVerificationListSchema
>;

/**
 * `GET /document-verification/count` — every pending file of every carrier,
 * no filters: the navigation pill (docs/14 §18.4 C.2).
 */
export const DocumentVerificationCountSchema = z.object({
  pending: z.number().int().nonnegative(),
});
export type DocumentVerificationCount = z.infer<
  typeof DocumentVerificationCountSchema
>;

// ─── Requests ────────────────────────────────────────────

/**
 * `GET /document-verification` query. Both filters optional (an empty value
 * counts as absent): `carrierId` — one carrier's files; `kind` — one attachment
 * table. Unknown parameters → 400.
 */
export const DocumentVerificationFiltersSchema = z
  .object({
    carrierId: emptyStringToUndefined(UuidSchema.optional()),
    kind: emptyStringToUndefined(DocumentKindSchema.optional()),
  })
  .strict();
export type DocumentVerificationFilters = z.infer<
  typeof DocumentVerificationFiltersSchema
>;

/**
 * Path parameters `:kind/:attachmentId` of the download / approve / reject
 * routes. A kind outside `DOCUMENT_KINDS` or a non-uuid id → 400.
 */
export const DocumentVerificationTargetSchema = z.object({
  kind: DocumentKindSchema,
  attachmentId: UuidSchema,
});
export type DocumentVerificationTarget = z.infer<
  typeof DocumentVerificationTargetSchema
>;

/**
 * `POST /document-verification/:kind/:attachmentId/reject` body. `reason` is
 * trimmed; under {@link DOCUMENT_REJECT_REASON_MIN} characters (empty
 * included) it is a business-rule issue with `params.code =
 * DOCUMENT_REJECT_REASON_REQUIRED` — the api's `ZodValidationPipe` answers 422
 * + `extensions.code`. Over {@link DOCUMENT_REJECT_REASON_MAX} characters, a
 * missing `reason`, a non-string or an unknown key are shape errors (400).
 * Output: the trimmed reason, stored verbatim as `rejectReason` and quoted in
 * the `document-rejected-carrier` mail.
 */
export const RejectDocumentSchema = z
  .object({
    reason: z.string(),
  })
  .strict()
  .superRefine((d, ctx) => {
    const length = d.reason.trim().length;
    if (length < DOCUMENT_REJECT_REASON_MIN) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: DOCUMENT_REJECT_REASON_REQUIRED_MESSAGE,
        params: { code: DOCUMENT_REJECT_REASON_REQUIRED },
      });
    } else if (length > DOCUMENT_REJECT_REASON_MAX) {
      // No `params.code` — an over-long reason is a shape error (400); the
      // dialog caps the textarea at the same length.
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: `Reason must be at most ${DOCUMENT_REJECT_REASON_MAX} characters`,
      });
    }
  })
  .transform((d) => ({ reason: d.reason.trim() }));
export type RejectDocumentDto = z.infer<typeof RejectDocumentSchema>;
