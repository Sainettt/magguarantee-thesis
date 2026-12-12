// Per-file document fields shared by the four attachment DTOs (carrier /
// vehicle / trailer / driver) and the carrier documents overview — docs/30 §3
// rows 1–4, docs/14 §18 (B.5 «Ważny do» / «Status», §18.4 «przez {name}»).
//
// The rule tables and helpers (expiry rule, effective file, severity) live in
// `domain/document-expiry.ts`; this file only spells the wire shapes.

import { z } from 'zod';

import { DOCUMENT_KINDS, DOCUMENT_STATUSES } from '../domain/document-expiry';
import { AlertSeveritySchema } from './alerts';
import { IsoDateSchema, IsoDateTimeSchema, UuidSchema } from './common';

/** Verification state of a file — mirror of the Prisma `enum DocumentStatus`. */
export const DocumentStatusSchema = z.enum(DOCUMENT_STATUSES);

/**
 * Which attachment table a document lives in (`carrier` / `vehicle` /
 * `trailer` / `driver`) — the `:kind` path segment and the `kind` filter of
 * `/document-verification` (docs/30 §5). Built from `DOCUMENT_KINDS`.
 */
export const DocumentKindSchema = z.enum(DOCUMENT_KINDS);

/** Who uploaded a file — rendered as «przez {name ?? login}» (docs/14 §18.4 C.5). */
export const DocumentUploaderSchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string().nullable(),
});
export type DocumentUploader = z.infer<typeof DocumentUploaderSchema>;

/**
 * The lifecycle fields every document entry carries on the wire:
 *  - `expiresAt`      — expiry of THIS file (`YYYY-MM-DD`), `null` = no date
 *                       (rule `none` / `optional`, or «brak daty» on a file
 *                       from before 2026-10-29);
 *  - `status`         — `pending` (uploaded by the carrier, waits for
 *                       verification) / `approved` / `rejected`;
 *  - `reviewedAt`     — when the verifier decided (`null` while pending and on
 *                       files approved at upload by staff);
 *  - `rejectReason`   — the verifier's reason, only on `rejected`;
 *  - `expirySeverity` — the ALERT severity of the date (`expired` / `critical`
 *                       / `warning` / `upcoming`, `DOCUMENT_ALERT_THRESHOLDS`),
 *                       computed for `approved` files only (`null` otherwise
 *                       and beyond the 7-day window) — what «Alerty», the type
 *                       card chip (B.4a) and the cron see. The «Ważny do» cell
 *                       also tones `pending` files: it reads `expiresAt` with
 *                       the shared `severityForExpiry` (docs/14 B.5);
 *  - `uploadedBy`     — the uploader (`null` for seed / legacy rows).
 */
export const documentFileFields = {
  expiresAt: IsoDateSchema.nullable(),
  status: DocumentStatusSchema,
  reviewedAt: IsoDateTimeSchema.nullable(),
  rejectReason: z.string().nullable(),
  expirySeverity: AlertSeveritySchema.nullable(),
  uploadedBy: DocumentUploaderSchema.nullable(),
};

/**
 * `PATCH /{carriers|vehicles|trailers|drivers}/:id/attachments/:attachmentId`
 * body — staff change the expiry of an EXISTING file (docs/30 §3 rows 2, 13;
 * docs/14 B.5a). The category of the row decides the rule, so the api checks
 * it after loading the row: `null` is accepted only for an `optional` category
 * (carrier `other`) — 422 `DOCUMENT_EXPIRY_REQUIRED` otherwise; any value on a
 * `none` category (CEIDG / KRS) is 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`.
 */
export const UpdateAttachmentExpirySchema = z
  .object({
    expiresAt: IsoDateSchema.nullable(),
  })
  .strict();
export type UpdateAttachmentExpiryDto = z.infer<
  typeof UpdateAttachmentExpirySchema
>;

// ─── Error codes ─────────────────────────────────────────

/**
 * 403 — `PATCH /vehicles/:id`, `/trailers/:id` or `/drivers/:id` names files
 * in `removeAttachmentIds`, but the caller does not hold
 * `carrier_documents.delete` — held by admin and the carrier's opiekun
 * (customer decision 2026-11-12, reverting 2026-11-04), so it hits a caller
 * whose right was revoked per user (B6) or a role without it. The code itself
 * dates from 2026-11-04 (docs/30 §6 «Доработка (2026-11-04)»). Carried as
 * `extensions.code`. The api refuses before it looks the ids up and before any
 * write, so the request changes nothing and never reveals whether an id
 * exists. New file parts without a removal stay allowed under `fleet.write`.
 */
export const ATTACHMENT_REMOVE_FORBIDDEN = 'ATTACHMENT_REMOVE_FORBIDDEN' as const;

/** Human fallback for {@link ATTACHMENT_REMOVE_FORBIDDEN} — the web localises by code. */
export const ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE =
  'Brak uprawnień do usuwania plików.';
