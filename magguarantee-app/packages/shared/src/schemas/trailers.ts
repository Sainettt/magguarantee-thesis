// Wave 3 — Trailers DTO contracts.
//
// Source of truth for `/api/v1/trailers/*` per docs/13-api-design.md#trailers
// and docs/04-data-model.md (composite (carrierId, plateNumber) uniqueness;
// trailerTypeId FK to TrailerType which must be active).
//
// Phase 2 migration `phase2_required_fields_carrier_driver_trailer` made
// `trailerTypeId` NOT NULL — required on create; non-nullable in the response.
//
// «Certyfikat XL» has three states since 2026-11-23 (`certXl` + `certXlValid`,
// `domain/trailer-cert-xl`): «Brak» / «Jest, ważny» / «Jest, nieważny». The
// certificate FILE has no expiry date any more (`DOCUMENT_EXPIRY_RULE.trailer`
// — `none`): the `certXlExpiresAt` part is gone from the contract (the api
// still drops it silently before these strict schemas — browser tabs opened
// before the release keep sending it).

import { z } from 'zod';

import {
  DOCUMENT_CATEGORIES,
  expiryRuleFor,
  refineExpiresAt,
} from '../domain/document-expiry';
import {
  TRAILER_CERT_XL_VALID_MESSAGES,
  certXlValidProblem,
} from '../domain/trailer-cert-xl';
import {
  MIN_SECURING_COUNT_WHEN_CHECKED,
  TRAILER_SECURING_COUNT_KEY,
  TRAILER_SECURING_ITEMS,
} from '../domain/trailer-securing';
import {
  BooleanQueryParamSchema,
  IsoDateTimeSchema,
  UuidSchema,
  emptyStringToUndefined,
  refineMaxDecimals,
} from './common';
import { documentFileFields } from './documents';

// ─── Field primitives ────────────────────────────────────

const PlateSchema = z.string().min(2).max(16);

/**
 * Upper bound of `Trailer.sideClearance` (boczny prześwit ładunkowy), METRES —
 * a product sanity limit, Zod-only: the DB has just `CHECK >= 0`, so older
 * rows may hold more and the response schemas carry no max (docs/04 «Trailer»,
 * migration 20261105120000_trailer_side_clearance_metres).
 */
export const TRAILER_SIDE_CLEARANCE_MAX_M = 5;

/** Decimal places of `Trailer.sideClearance` — the column is `DECIMAL(8,2)`. */
export const TRAILER_SIDE_CLEARANCE_DECIMALS = 2;

/**
 * Boczny prześwit ładunkowy in METRES (was `sideClearanceCm`, cm, until
 * 2026-11-05): 0 … {@link TRAILER_SIDE_CLEARANCE_MAX_M}, at most
 * {@link TRAILER_SIDE_CLEARANCE_DECIMALS} decimals. Issues: `too_small`
 * (`minimum: 0`), `too_big` (`maximum: 5`), `not_multiple_of`
 * (`multipleOf: 0.01`, see `refineMaxDecimals`).
 */
const SideClearanceSchema = z
  .number()
  .min(0)
  .max(TRAILER_SIDE_CLEARANCE_MAX_M)
  .superRefine(refineMaxDecimals(TRAILER_SIDE_CLEARANCE_DECIMALS));

/**
 * Optional trailer attributes (excluding `trailerTypeId` and `sideClearance`
 * which are required and live on the create schema directly).
 */
const trailerAttributeFields = {
  belts: z.boolean().optional(),
  // `.nullable()` (matching UpdateTrailerSchema): the create form can hold a
  // `null` count while its checkbox is OFF. See trailerCountsRefine for the
  // "checked ⇒ count required AND ≥ 1" rule (3 is the target, shown — not
  // enforced — as a shortfall: domain/trailer-securing).
  beltsCount: z.number().int().min(0).nullable().optional(),
  mats: z.boolean().optional(),
  matsCount: z.number().int().min(0).nullable().optional(),
  /** Belki poprzeczne — mirrors belts/mats (checked ⇒ count ≥ 1). */
  beams: z.boolean().optional(),
  beamsCount: z.number().int().min(0).nullable().optional(),
  innerLength: z.number().nonnegative().optional(),
  innerWidth: z.number().nonnegative().optional(),
  innerHeight: z.number().nonnegative().optional(),
  capacity: z.number().nonnegative().optional(),
  /** Podnoszony dach (lifting roof). */
  liftingRoof: z.boolean().optional(),
  /** Odsuwany dach (sliding roof). `slidingRoof=true ⇒ edscha defined`. */
  slidingRoof: z.boolean().optional(),
  /** Edscha sliding-roof mechanism — meaningful only when slidingRoof=true. */
  edscha: z.boolean().optional(),
  /** Kosz paletowy (pallet box). */
  palletBox: z.boolean().optional(),
  /** «Certyfikat XL»: `true` = «Jest» (the PDF scan is required), `false` = «Brak». */
  certXl: z.boolean().optional(),
  /**
   * 2026-11-23 — the answer under «Jest»: `true` «Jest, ważny», `false` «Jest,
   * nieważny». Required (a boolean) when `certXl` is true; absent / `null`
   * otherwise — the api stores `null` (`trailerCertXlValidRefine`, 422
   * `TRAILER_CERT_XL_VALID_REQUIRED` / `…_NOT_ALLOWED`).
   */
  certXlValid: z.boolean().nullable().optional(),
  multilock: z.boolean().optional(),
  notes: emptyStringToUndefined(z.string().max(2_000).optional()),
};

// ─── Conditional rules ───────────────────────────────────

/**
 * Shared cross-field rule used by both create and update:
 *  - `belts` / `mats` / `beams` = true ⇒ the matching count is provided AND
 *    ≥ {@link MIN_SECURING_COUNT_WHEN_CHECKED} (1). Until 2026-11-20 it had to
 *    be ≥ 3; now 1–2 saves and the shortfall to `MIN_SECURING_COUNT` is shown
 *    (`trailerSecuringShortfalls`), customer decision 2026-11-19.
 *  - `slidingRoof` = true ⇒ `edscha` must be set (a defined boolean).
 *
 * Extracted as a function (not chained via `.superRefine`) so callers can
 * compose it onto a `.passthrough()` schema without losing the underlying
 * ZodObject — `ZodEffects` doesn't expose `.passthrough()`.
 */
export const trailerCountsRefine = (
  d: {
    belts?: boolean | null;
    beltsCount?: number | null;
    mats?: boolean | null;
    matsCount?: number | null;
    beams?: boolean | null;
    beamsCount?: number | null;
    slidingRoof?: boolean | null;
    edscha?: boolean | null;
  },
  ctx: z.RefinementCtx,
): void => {
  for (const item of TRAILER_SECURING_ITEMS) {
    if (d[item] !== true) continue;
    const field = TRAILER_SECURING_COUNT_KEY[item];
    const count = d[field];
    if (count === undefined || count === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${field} wymagany gdy ${item}=true`,
        path: [field],
      });
    } else if (count < MIN_SECURING_COUNT_WHEN_CHECKED) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${field} musi być ≥${MIN_SECURING_COUNT_WHEN_CHECKED}`,
        path: [field],
      });
    }
  }
  if (d.slidingRoof === true && (d.edscha === undefined || d.edscha === null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'edscha wymagany gdy slidingRoof=true',
      path: ['edscha'],
    });
  }
};

/**
 * «Certyfikat XL» pair rule of a CREATE body (2026-11-23, shared
 * `certXlValidProblem`): `certXl: true` ⇒ `certXlValid` is a boolean («Jest,
 * ważny» / «Jest, nieważny»); `certXl` false / absent ⇒ `certXlValid` absent
 * or `null`. A business-rule issue on `certXlValid` with `params.code` — alone
 * it is a 422 `extensions.code` = `TRAILER_CERT_XL_VALID_REQUIRED` /
 * `TRAILER_CERT_XL_VALID_NOT_ALLOWED` (ZodValidationPipe), next to a shape
 * error a 400. PATCH does NOT use it: there the rule runs on the body merged
 * with the stored row, in the api.
 */
export const trailerCertXlValidRefine = (
  d: { certXl?: boolean | null; certXlValid?: boolean | null },
  ctx: z.RefinementCtx,
): void => {
  const problem = certXlValidProblem(d.certXl, d.certXlValid);
  if (problem === null) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: ['certXlValid'],
    message: TRAILER_CERT_XL_VALID_MESSAGES[problem],
    params: { code: problem },
  });
};

/**
 * Every cross-field rule of a trailer CREATE body — {@link trailerCountsRefine}
 * + {@link trailerCertXlValidRefine}. The strict and the data-fill mode create
 * use it; a form bolting the rules onto its own variant of the object should
 * too.
 */
export const trailerCreateRefine = (
  d: Parameters<typeof trailerCountsRefine>[0] & Parameters<typeof trailerCertXlValidRefine>[0],
  ctx: z.RefinementCtx,
): void => {
  trailerCountsRefine(d, ctx);
  trailerCertXlValidRefine(d, ctx);
};

// ─── Create ──────────────────────────────────────────────

/** Underlying ZodObject — exported so callers can extend (e.g. passthrough). */
export const CreateTrailerObjectSchema = z
  .object({
    carrierId: UuidSchema,
    plateNumber: PlateSchema,
    /** REQUIRED — Trailer.trailerTypeId is NOT NULL since phase-2 migration. */
    trailerTypeId: UuidSchema,
    active: z.boolean().optional(),
    /** REQUIRED — Trailer.sideClearance is NOT NULL (boczny prześwit, metres). */
    sideClearance: SideClearanceSchema,
    ...trailerAttributeFields,
  })
  .strict();

export const CreateTrailerSchema =
  CreateTrailerObjectSchema.superRefine(trailerCreateRefine);
export type CreateTrailerDto = z.infer<typeof CreateTrailerSchema>;

// ─── Update ──────────────────────────────────────────────

/**
 * PATCH /trailers/:id — `trailerTypeId` stays optional (omit = leave alone)
 * but loses `.nullable()` because null is no longer valid per the DB.
 */
export const UpdateTrailerObjectSchema = z
  .object({
    plateNumber: PlateSchema.optional(),
    active: z.boolean().optional(),
    trailerTypeId: emptyStringToUndefined(UuidSchema.optional()),
    /**
     * sideClearance is NOT NULL — PATCH may change it but not null it. Same
     * 0–5.00 m rule as on create, checked only when SENT: a PATCH that omits
     * the field leaves a stored value above 5 m alone (no merged-row check).
     */
    sideClearance: SideClearanceSchema.optional(),
    belts: z.boolean().nullable().optional(),
    beltsCount: z.number().int().min(0).nullable().optional(),
    mats: z.boolean().nullable().optional(),
    matsCount: z.number().int().min(0).nullable().optional(),
    beams: z.boolean().nullable().optional(),
    beamsCount: z.number().int().min(0).nullable().optional(),
    innerLength: z.number().nonnegative().nullable().optional(),
    innerWidth: z.number().nonnegative().nullable().optional(),
    innerHeight: z.number().nonnegative().nullable().optional(),
    capacity: z.number().nonnegative().nullable().optional(),
    liftingRoof: z.boolean().nullable().optional(),
    slidingRoof: z.boolean().nullable().optional(),
    edscha: z.boolean().nullable().optional(),
    palletBox: z.boolean().nullable().optional(),
    /**
     * `false` / `null` («Brak») also clears `certXlValid` (the api writes
     * `null`); `true` needs a `certXlValid` — sent, or already stored.
     */
    certXl: z.boolean().nullable().optional(),
    /**
     * 2026-11-23 — «Jest, ważny» (`true`) / «Jest, nieważny» (`false`). Merged
     * with the stored row by the api (422 `TRAILER_CERT_XL_VALID_REQUIRED`
     * when `certXl` is or becomes true without an answer, incl. an explicit
     * `null`; 422 `TRAILER_CERT_XL_VALID_NOT_ALLOWED` for a boolean while
     * `certXl` is or becomes not true). A sent value wins over the automatic
     * «ważny» of a new staff-uploaded `certXl` file in the same request.
     */
    certXlValid: z.boolean().nullable().optional(),
    multilock: z.boolean().nullable().optional(),
    notes: emptyStringToUndefined(z.string().max(2_000).nullable().optional()),
    /**
     * Attachment ids to soft-delete as part of this update (multipart field
     * `removeAttachmentIds`). Web sends it as a JSON-encoded string part — the
     * controller coerces it before validation. Mirrors vehicles/drivers.
     * A non-empty list needs `carrier_documents.delete` (admin and the
     * carrier's opiekun — customer decision 2026-11-12, reverting 2026-11-04)
     * — otherwise 403 `ATTACHMENT_REMOVE_FORBIDDEN`, nothing written.
     */
    removeAttachmentIds: z.array(UuidSchema).max(64).optional(),
  })
  .strict();

export const UpdateTrailerSchema =
  UpdateTrailerObjectSchema.superRefine(trailerCountsRefine);
export type UpdateTrailerDto = z.infer<typeof UpdateTrailerSchema>;

// ─── Carrier fields (docs/38) ────────────────────────────

/**
 * `PATCH /carriers/:id/trailers/:trailerId/carrier-fields` — the trailer fields
 * only the carrier fills in (`CARRIER_OWNED_FIELDS.trailer`; a test pins the
 * keys to the catalogue). `.strict()`: any other trailer field is refused, so
 * the route never widens into a general trailer edit.
 *
 * `mats` is required — the carrier answers the question, «Nie» (`false`)
 * included (docs/38 decision 6); `null` («not filled» again) is no answer.
 * Checked ⇒ `matsCount` given, by the SAME securing rule as the staff
 * schemas (`trailerCountsRefine`, decision 4) — never a minimum of its own.
 */
export const UpdateTrailerCarrierFieldsObjectSchema = z
  .object({
    mats: z.boolean(),
    matsCount: z.number().int().min(0).nullable().optional(),
  })
  .strict();

/**
 * The parsed body ALWAYS names both columns: unchecked mats drop the count
 * (`matsCount` → `null` whatever was sent, docs/38 §4.5), so the route writes
 * `{ mats, matsCount }` as is.
 */
export const UpdateTrailerCarrierFieldsSchema = UpdateTrailerCarrierFieldsObjectSchema
  .superRefine(trailerCountsRefine)
  .transform((d) => ({
    mats: d.mats,
    matsCount: d.mats ? (d.matsCount ?? null) : null,
  }));
export type UpdateTrailerCarrierFieldsInput = z.input<typeof UpdateTrailerCarrierFieldsSchema>;
export type UpdateTrailerCarrierFieldsDto = z.output<typeof UpdateTrailerCarrierFieldsSchema>;

// ─── Filters ─────────────────────────────────────────────

export const TrailerFiltersSchema = z
  .object({
    carrierId: UuidSchema.optional(),
    trailerTypeId: UuidSchema.optional(),
    active: BooleanQueryParamSchema.optional(),
    q: z.string().min(1).max(64).optional(),
    cursor: UuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type TrailerFilters = z.infer<typeof TrailerFiltersSchema>;

// ─── Attachments ─────────────────────────────────────────

/**
 * Category of a Trailer attachment, mirroring the DB
 * `enum TrailerAttachmentCategory`:
 *  - `cert_xl` — XL certificate (certyfikat XL / EN 12642-XL). Required when
 *    `Trailer.certXl=true` («Jest, ważny» and «Jest, nieważny» alike); MIME
 *    restricted to `application/pdf`; no expiry date since 2026-11-23.
 *
 * Single value for now — kept as an enum (not a literal) to mirror the
 * Vehicle/Driver/Carrier attachment pattern and stay extensible.
 */
export const TrailerAttachmentCategorySchema = z.enum(DOCUMENT_CATEGORIES.trailer);
export type TrailerAttachmentCategory = z.infer<
  typeof TrailerAttachmentCategorySchema
>;

/**
 * `POST /carriers/:id/trailers/:trailerId/attachments` body — `category` +
 * `expiresAt` text parts next to the single `file` part (docs/30 §3 row 10).
 * Mirrors `UploadCarrierAttachmentSchema`: the date follows the category's
 * `DOCUMENT_EXPIRY_RULE`. Since 2026-11-23 `cert_xl` has none — a date is 422
 * `DOCUMENT_EXPIRY_NOT_ALLOWED`, a missing / empty one is fine. The file must
 * be a PDF (checked by the api, not here). Output: `expiresAt` is the ISO date
 * or `null` (always `null` for `cert_xl`).
 */
export const UploadTrailerAttachmentSchema = z
  .object({
    category: TrailerAttachmentCategorySchema,
    expiresAt: z.string().nullable().optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    refineExpiresAt(expiryRuleFor('trailer', d.category), d.expiresAt, ctx);
  })
  .transform((d) => ({
    category: d.category,
    expiresAt:
      d.expiresAt === undefined || d.expiresAt === null || d.expiresAt === ''
        ? null
        : d.expiresAt,
  }));
export type UploadTrailerAttachmentDto = z.infer<
  typeof UploadTrailerAttachmentSchema
>;

/**
 * Public attachment DTO. NOTE: `storageKey` is deliberately omitted — it is
 * an internal MinIO object key and never leaves the API. Clients download
 * bytes via `GET /trailers/:id/attachments/:attachmentId/download`.
 */
export const TrailerAttachmentDtoSchema = z.object({
  id: UuidSchema,
  trailerId: UuidSchema,
  category: TrailerAttachmentCategorySchema,
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  uploadedById: UuidSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  ...documentFileFields,
});
export type TrailerAttachmentDto = z.infer<typeof TrailerAttachmentDtoSchema>;

// ─── Response DTO ────────────────────────────────────────

export const TrailerDtoSchema = z.object({
  id: UuidSchema,
  carrierId: UuidSchema,
  plateNumber: z.string(),
  active: z.boolean(),
  trailerTypeId: UuidSchema,
  trailerType: z.object({
    id: UuidSchema,
    name: z.string(),
    shortCode: z.string().nullable(),
    active: z.boolean(),
  }),
  belts: z.boolean().nullable(),
  beltsCount: z.number().int().nullable(),
  mats: z.boolean().nullable(),
  matsCount: z.number().int().nullable(),
  beams: z.boolean().nullable(),
  beamsCount: z.number().int().nullable(),
  innerLength: z.number().nullable(),
  innerWidth: z.number().nullable(),
  innerHeight: z.number().nullable(),
  capacity: z.number().nullable(),
  /**
   * Boczny prześwit ładunkowy, METRES — NOT NULL. Plain number, no max: rows
   * stored before the 5.00 m form limit may exceed it.
   */
  sideClearance: z.number(),
  liftingRoof: z.boolean(),
  slidingRoof: z.boolean(),
  /** Meaningful only when slidingRoof=true; nullable otherwise. */
  edscha: z.boolean().nullable(),
  palletBox: z.boolean(),
  certXl: z.boolean().nullable(),
  /**
   * 2026-11-23 — `true` «Jest, ważny», `false` «Jest, nieważny»; `null` while
   * `certXl` is not true (DB CHECK). Shown to every viewer, the carrier too;
   * informational only (no mark, no block, no alert). `trailerCertXlState`.
   */
  certXlValid: z.boolean().nullable(),
  multilock: z.boolean().nullable(),
  notes: z.string().nullable(),
  carrier: z
    .object({
      id: UuidSchema,
      login: z.string(),
      name: z.string().nullable(),
    })
    .nullable(),
  /** Non-deleted XL-certificate attachments for this trailer. */
  attachments: z.array(TrailerAttachmentDtoSchema),
  /**
   * Keys of this trailer's fields that hold an import placeholder («Do
   * uzupełnienia», docs/36 §2; domain `PENDABLE_FIELDS.trailer`). Empty =
   * complete. Read-only — no create / update schema carries it; the api drops
   * a key when a real value is saved (`clearedPendingKeys`). `.default([])`
   * keeps a response without the field parseable.
   */
  pendingFields: z.array(z.string()).default([]),
  /**
   * DERIVED (docs/37 decision 7) — the trailer holds a «Do uzupełnienia» mark
   * (shared `blocksDeparture` over the FULL marks): no NEW wyjazd can take it
   * (422 `DELEGATION_RECORD_UNAVAILABLE`, `kinds` ∋ `trailer`). Sent to every
   * viewer; the carrier reads only this flag (his `pendingFields` is `[]`).
   */
  departureBlocked: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type TrailerDto = z.infer<typeof TrailerDtoSchema>;
