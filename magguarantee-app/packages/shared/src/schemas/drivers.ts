// Wave 3 — Drivers DTO contracts.
//
// Source of truth for `/api/v1/drivers/*` per docs/13-api-design.md#drivers
// and docs/04-data-model.md (Driver invariants: loginSlug globally unique with
// `-2`/`-3` suffix on collision, generated from firstName.lastName).
//
// Phase 2 migration `phase2_required_fields_carrier_driver_trailer` made
// `phone` and `idDocumentNumber` NOT NULL — both are required on create
// and non-nullable in the response DTO.
//
// 2026-05-28 — `driverLicenseNumber` was renamed to `passportNumber` (column
// rename in migration `20260528120000_driver_rename_license_to_passport`),
// then generalised to `idDocumentNumber` in migration
// `20260601130000_driver_rename_passport_to_id_document` — a driver may present
// any identity document (passport, national ID card / dowód osobisty, etc.).
// Validation rule unchanged: arbitrary string 1–64 chars (foreign drivers can
// have non-standard formats, we don't lock a regex).

import { z } from 'zod';

import {
  DOCUMENT_CATEGORIES,
  expiryRuleFor,
  refineExpiresAt,
} from '../domain/document-expiry';
import {
  BooleanQueryParamSchema,
  AdrClassSchema,
  IsoDateSchema,
  IsoDateTimeSchema,
  UuidSchema,
  emptyStringToUndefined,
} from './common';
import { documentFileFields } from './documents';

// ─── Field primitives ────────────────────────────────────

const NameSchema = z.string().min(1).max(64);
/** Phone — non-empty, max 32 chars (now NOT NULL in Driver per phase 2). */
const PhoneRequiredSchema = z.string().min(1).max(32);
/** Optional phone (e.g. `phone2`) — same length cap, allows undefined. */
const PhoneOptionalSchema = z.string().min(1).max(32);
const EmailSchema = z.string().email().max(160);
/** Identity-document number (passport, national ID, etc.) — generic string. */
const IdDocumentNumberSchema = z.string().min(1).max(64);

/**
 * Driver nationality — mirror of the Prisma `enum DriverNationality`. NOT
 * coupled to the phone prefix (a BY/UA driver may carry a PL number). Required
 * on create; on update it is optional (leave unchanged) but NOT nullable.
 */
export const DriverNationalitySchema = z.enum([
  'BY',
  'RUS',
  'UA',
  'PL',
  'UZB',
  'KRG',
  'KZ',
  'OTHER',
]);
export type DriverNationality = z.infer<typeof DriverNationalitySchema>;

/**
 * Language a driver speaks — mirror of the Prisma `enum DriverLanguage`. The
 * `languages` array requires ≥1 entry on create.
 */
export const DriverLanguageSchema = z.enum([
  'PL',
  'RU',
  'EN',
  'UA',
  'DE',
  'OTHER',
]);
export type DriverLanguage = z.infer<typeof DriverLanguageSchema>;

/** `adr=true ⇒ adrClasses ≥1`. Shared by create + update object schemas. */
export const driverAdrRefine = (
  d: { adr?: boolean; adrClasses?: string[] },
  ctx: z.RefinementCtx,
): void => {
  if (d.adr === true && (d.adrClasses?.length ?? 0) < 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'adrClasses wymaga min. 1 klasy gdy adr=true',
      path: ['adrClasses'],
    });
  }
};

// ─── Create ──────────────────────────────────────────────

/**
 * POST /drivers — `carrierId` is optional in the body; if omitted (e.g. when
 * a carrier user posts), the service falls back to `currentUser.carrierProfile.id`
 * per the spec. `loginSlug` is server-generated from `firstName.lastName`.
 *
 * `phone` and `idDocumentNumber` are required since the phase-2 migration
 * made the underlying columns NOT NULL.
 */
/** Underlying ZodObject — exported so web/zodResolver can compose it. */
export const CreateDriverObjectSchema = z
  .object({
    carrierId: UuidSchema.optional(),
    firstName: NameSchema,
    lastName: NameSchema,
    phone: PhoneRequiredSchema,
    phone2: emptyStringToUndefined(PhoneOptionalSchema.optional()),
    // email is optional — many PL drivers don't have an email address.
    // licenseExpiry is REQUIRED at the API layer because driving without a
    // valid license is illegal — the column itself is nullable to tolerate
    // migrations/imports (an imported driver without it carries the
    // `licenseExpiry` mark, docs/36 decision 15).
    email: emptyStringToUndefined(EmailSchema.optional()),
    idDocumentNumber: IdDocumentNumberSchema,
    licenseExpiry: IsoDateSchema,
    notes: emptyStringToUndefined(z.string().max(2_000).optional()),
    active: z.boolean().optional(),
    /** Nationality — REQUIRED on create (Driver.nationality is NOT NULL). */
    nationality: DriverNationalitySchema,
    /** Languages the driver speaks — REQUIRED ≥1 on create. */
    languages: z.array(DriverLanguageSchema).min(1).max(6),
    /**
     * ADR transport permit flag (świadectwo ADR). When true the API
     * additionally requires an `adr` attachment (scanned ADR certificate) —
     * that cross-field rule lives in the service layer
     * (`DriversService._assertRequiredAttachmentsOnCreate` /
     * `_assertRequiredAttachmentsOnUpdate`), because the file arrives as a
     * separate multipart part and cannot be seen by Zod. `adr=true` ALSO
     * requires `adrClasses ≥1` (driverAdrRefine + service).
     */
    adr: z.boolean().optional().default(false),
    /** ADR top-level classes ("1".."9"). Meaningful only when adr=true. */
    adrClasses: z.array(AdrClassSchema).max(9).optional(),
    /**
     * Expiry of the `adr` file part (świadectwo ADR) — docs/30 §3 row 1,
     * `DOCUMENT_EXPIRY_RULE.driver.adr = required`. Required iff that file part
     * is present (422 `DOCUMENT_EXPIRY_REQUIRED`), refused without it (422
     * `DOCUMENT_EXPIRY_NOT_ALLOWED`) — service-side, files live outside Zod.
     */
    adrExpiresAt: emptyStringToUndefined(IsoDateSchema.optional()),
  })
  .strict();

export const CreateDriverSchema =
  CreateDriverObjectSchema.superRefine(driverAdrRefine);
export type CreateDriverDto = z.infer<typeof CreateDriverSchema>;

// ─── Update ──────────────────────────────────────────────

/**
 * PATCH /drivers/:id — every field optional. Required-on-create columns
 * (`phone`, `idDocumentNumber`) drop the `.nullable()` they used to have
 * because the DB no longer accepts NULL there. Empty form strings are
 * coerced to `undefined` (i.e. "leave field unchanged").
 */
/** Underlying ZodObject — exported so web/zodResolver can compose it. */
export const UpdateDriverObjectSchema = z
  .object({
    firstName: emptyStringToUndefined(NameSchema.optional()),
    lastName: emptyStringToUndefined(NameSchema.optional()),
    phone: emptyStringToUndefined(PhoneRequiredSchema.optional()),
    phone2: emptyStringToUndefined(PhoneOptionalSchema.nullable().optional()),
    // PATCH accepts an update (omit means "do not touch") but cannot null
    // these three. `idDocumentNumber` is NOT NULL; `email` and `licenseExpiry`
    // are nullable columns (phase3_blocks_audit_revert) that PATCH still
    // cannot clear. `licenseExpiry` may be `NULL` on an imported driver — key
    // `licenseExpiry` in `pendingFields` (docs/36 decision 15); a date here
    // clears the mark.
    email: emptyStringToUndefined(EmailSchema.optional()),
    idDocumentNumber: emptyStringToUndefined(IdDocumentNumberSchema.optional()),
    licenseExpiry: emptyStringToUndefined(IsoDateSchema.optional()),
    notes: emptyStringToUndefined(z.string().max(2_000).nullable().optional()),
    active: z.boolean().optional(),
    /** Nationality — optional (leave unchanged) but NOT nullable (NOT NULL col). */
    nationality: DriverNationalitySchema.optional(),
    /** Languages — optional; when present must be ≥1 (service asserts post-patch). */
    languages: z.array(DriverLanguageSchema).min(1).max(6).optional(),
    /** Mirrors create — `adr=true` requires an `adr` attachment over the
     *  post-update set, enforced in the service layer. */
    adr: z.boolean().optional(),
    adrClasses: z.array(AdrClassSchema).max(9).optional(),
    /**
     * Attachment ids to soft-delete as part of this update (multipart field
     * `removeAttachmentIds`). New files arrive as separate file parts; this
     * list names existing attachments to remove. Web sends it as a JSON-
     * encoded string part — the controller coerces it before validation.
     * A non-empty list needs `carrier_documents.delete` (admin and the
     * carrier's opiekun — customer decision 2026-11-12, reverting 2026-11-04)
     * — otherwise 403 `ATTACHMENT_REMOVE_FORBIDDEN`, nothing written.
     */
    removeAttachmentIds: z.array(UuidSchema).max(64).optional(),
    /** Expiry of the NEW `adr` file part — same rule as on create. */
    adrExpiresAt: emptyStringToUndefined(IsoDateSchema.optional()),
  })
  .strict();

export const UpdateDriverSchema =
  UpdateDriverObjectSchema.superRefine(driverAdrRefine);
export type UpdateDriverDto = z.infer<typeof UpdateDriverSchema>;

// ─── Filters ─────────────────────────────────────────────

export const DriverFiltersSchema = z
  .object({
    carrierId: UuidSchema.optional(),
    active: BooleanQueryParamSchema.optional(),
    q: z.string().min(1).max(64).optional(),
    cursor: UuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type DriverFilters = z.infer<typeof DriverFiltersSchema>;

// ─── Attachments ─────────────────────────────────────────

/**
 * Category of a Driver attachment, mirroring the DB
 * `enum DriverAttachmentCategory`:
 *  - `adr` — scanned ADR certificate (świadectwo ADR), required iff
 *            Driver.adr=true.
 *
 * Single value for now — kept as an enum (not a literal) to mirror the
 * Vehicle/Carrier attachment pattern and stay extensible.
 */
export const DriverAttachmentCategorySchema = z.enum(DOCUMENT_CATEGORIES.driver);
export type DriverAttachmentCategory = z.infer<
  typeof DriverAttachmentCategorySchema
>;

/**
 * `POST /carriers/:id/drivers/:driverId/attachments` body — `category` +
 * `expiresAt` text parts next to the single `file` part (docs/30 §3 row 10).
 * Mirrors `UploadCarrierAttachmentSchema`; `adr` requires a date (422
 * `DOCUMENT_EXPIRY_REQUIRED`). Output: `expiresAt` is the ISO date or `null`.
 */
export const UploadDriverAttachmentSchema = z
  .object({
    category: DriverAttachmentCategorySchema,
    expiresAt: z.string().nullable().optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    refineExpiresAt(expiryRuleFor('driver', d.category), d.expiresAt, ctx);
  })
  .transform((d) => ({
    category: d.category,
    expiresAt:
      d.expiresAt === undefined || d.expiresAt === null || d.expiresAt === ''
        ? null
        : d.expiresAt,
  }));
export type UploadDriverAttachmentDto = z.infer<
  typeof UploadDriverAttachmentSchema
>;

/**
 * Public attachment DTO. NOTE: `storageKey` is deliberately omitted — it is
 * an internal MinIO object key and never leaves the API. Clients download
 * bytes via `GET /drivers/:id/attachments/:attachmentId/download`.
 */
export const DriverAttachmentDtoSchema = z.object({
  id: UuidSchema,
  driverId: UuidSchema,
  category: DriverAttachmentCategorySchema,
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  uploadedById: UuidSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  ...documentFileFields,
});
export type DriverAttachmentDto = z.infer<typeof DriverAttachmentDtoSchema>;

// ─── Response DTO ────────────────────────────────────────

export const DriverDtoSchema = z.object({
  id: UuidSchema,
  carrierId: UuidSchema,
  loginSlug: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  phone: z.string(),
  phone2: z.string().nullable(),
  // Nullable per phase3_blocks audit revert.
  email: z.string().email().nullable(),
  idDocumentNumber: z.string(),
  licenseExpiry: IsoDateSchema.nullable(),
  notes: z.string().nullable(),
  active: z.boolean(),
  /** Driver nationality (NOT NULL). */
  nationality: DriverNationalitySchema,
  /** Languages the driver speaks (≥1). */
  languages: z.array(DriverLanguageSchema),
  /** ADR transport permit flag — required-attachment rule in the service. */
  adr: z.boolean(),
  /** ADR top-level classes ("1".."9"). Empty unless adr=true. */
  adrClasses: z.array(AdrClassSchema),
  carrier: z
    .object({
      id: UuidSchema,
      login: z.string(),
      name: z.string().nullable(),
    })
    .nullable(),
  /** Non-deleted ADR attachments for this driver. */
  attachments: z.array(DriverAttachmentDtoSchema),
  /**
   * Keys of this driver's fields the import left without real data («Do
   * uzupełnienia», docs/36 §2; domain `PENDABLE_FIELDS.driver`): a
   * placeholder (`phone`, `idDocumentNumber`, `nationality`, `languages`) or
   * `licenseExpiry` left `null` (decision 15). Empty = complete. Read-only —
   * no create / update schema carries it; the api drops a key when a real
   * value is saved (`clearedPendingKeys`). `.default([])` keeps a response
   * without the field parseable.
   */
  pendingFields: z.array(z.string()).default([]),
  /**
   * DERIVED (docs/37 decision 7) — the driver holds a «Do uzupełnienia» mark
   * (shared `blocksDeparture` over the FULL marks): no NEW wyjazd can take him
   * (422 `DELEGATION_RECORD_UNAVAILABLE`, `kinds` ∋ `driver`). Sent to every
   * viewer; the carrier reads only this flag (his `pendingFields` is `[]`).
   */
  departureBlocked: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type DriverDto = z.infer<typeof DriverDtoSchema>;
