// Wave 3 — Carriers DTO contracts.
//
// Source of truth for `/api/v1/carriers/*` per docs/13-api-design.md#carriers
// and docs/04-data-model.md (Carrier extension of User, opiekunId invariants).
//
// Phase 2 migration `phase2_required_fields_carrier_driver_trailer` made
// `phone` and `opiekunId` NOT NULL — both are required on create and
// non-nullable in the response DTO. Existing carrier UIs MUST send `opiekunId`
// explicitly; the service-side fallback for `role=opiekun` callers is kept as
// defense-in-depth but the schema layer enforces presence first.

import { z } from 'zod';

import {
  CARRIER_MISSING_DOCUMENTS,
  CARRIER_REGISTRY_KINDS,
  DOCUMENT_CATEGORIES,
  expiryRuleFor,
  refineExpiresAt,
} from '../domain/document-expiry';
import { isPlaceholderEmail } from '../domain/pending-fields';
import {
  BooleanQueryParamSchema,
  EuVatSchema,
  IsoDateSchema,
  IsoDateTimeSchema,
  TaxIdSchema,
  UuidSchema,
  emptyStringToUndefined,
} from './common';
import { documentFileFields } from './documents';

// ─── Company documents: kinds, codes (docs/30 §3 rows 5–7) ─

/**
 * Company-registry document kind — mirror of the Prisma
 * `enum CarrierRegistryKind`, built from `CARRIER_REGISTRY_KINDS`. Exactly one
 * per carrier: CEIDG (sole trader / civil partnership), KRS (commercial
 * company) or — since 2026-11-25 (docs/40) — `foreign` (a register outside
 * Poland, with `registryCountry` + `registryDetails`); the file is a
 * `CarrierAttachment` of the category with the same name. Required at a
 * strict create; `null` on carriers created before 2026-10-29 and after a
 * data-fill mode create without it (shown as «brak»).
 */
export const CarrierRegistryKindSchema = z.enum(CARRIER_REGISTRY_KINDS);
export type CarrierRegistryKind = z.infer<typeof CarrierRegistryKindSchema>;

/**
 * One missing mandatory company document — `CarrierDto.missingDocuments` and
 * the overview (docs/14 §18.3). Computed by the api with the shared
 * `missingCarrierDocuments`; the web only renders it.
 */
export const CarrierMissingDocumentSchema = z.enum(CARRIER_MISSING_DOCUMENTS);

/**
 * 422 — a mandatory company document is missing from the request
 * (`POST /carriers`; `PATCH /carriers/:id` when `registryKind` changes or
 * `cabotageDe` is switched on without an approved file). `extensions.categories`
 * lists the missing `CarrierAttachmentCategory` values.
 */
export const CARRIER_DOCUMENT_REQUIRED = 'CARRIER_DOCUMENT_REQUIRED' as const;

/** Human fallback for {@link CARRIER_DOCUMENT_REQUIRED} — the web localises by code. */
export const CARRIER_DOCUMENT_REQUIRED_MESSAGE =
  'Brakuje wymaganych dokumentów przewoźnika.';

/**
 * 422 — a registry file (CEIDG / KRS / foreign) does not match
 * `Carrier.registryKind` (another kind, or no kind chosen yet). Only staff
 * switch the kind, through the carrier form (docs/30 §3 row 5).
 */
export const CARRIER_REGISTRY_KIND_MISMATCH =
  'CARRIER_REGISTRY_KIND_MISMATCH' as const;

/** Human fallback for {@link CARRIER_REGISTRY_KIND_MISMATCH}. */
export const CARRIER_REGISTRY_KIND_MISMATCH_MESSAGE =
  'Plik rejestru nie pasuje do rodzaju rejestru przewoźnika.';

// ─── Foreign register details (docs/40 §4, §6.1 p. 5) ────

/**
 * The two fields that describe a `foreign` register — set ⇔ the carrier's
 * kind is `foreign` (an api rule, no DB CHECK; docs/40 §5 p. 3).
 */
export const CARRIER_REGISTRY_DETAIL_FIELDS = [
  'registryCountry',
  'registryDetails',
] as const;
export type CarrierRegistryDetailField =
  (typeof CARRIER_REGISTRY_DETAIL_FIELDS)[number];

/** Longest `registryDetails` («HRB 19445, Amtsgericht Frankfurt (Oder)»). */
export const CARRIER_REGISTRY_DETAILS_MAX = 200;

/**
 * `registryCountry` — ISO 3166-1 alpha-2 in upper case (`DE`, `GR` — not the
 * VIES `EL`), never `PL`: a Polish company uses CEIDG / KRS. Lower case is
 * refused, not normalised (as the VAT prefix of `EuVatSchema`). Not tied to
 * `nip` / `vatId` (docs/40 §5 p. 6). Both failures are shape errors (400).
 */
export const CarrierRegistryCountrySchema = z
  .string()
  .regex(/^[A-Z]{2}$/, 'Kod kraju: dwie wielkie litery ISO 3166-1 (np. DE)')
  .refine((v) => v !== 'PL', {
    message: 'Polska firma ma rejestr CEIDG lub KRS, nie rejestr zagraniczny',
  });

/**
 * `registryDetails` — register name, entry number and registering authority,
 * as in the document. Trimmed; 1–200 characters after the trim, so a
 * whitespace-only value is a shape error (400).
 */
export const CarrierRegistryDetailsSchema = z
  .string()
  .trim()
  .min(1)
  .max(CARRIER_REGISTRY_DETAILS_MAX);

/**
 * 422 — the carrier's (final) kind is `foreign` and `registryCountry` and / or
 * `registryDetails` is missing: on create (and in the data-fill mode too —
 * docs/40 §6.1 p. 5) both are required with the kind; on `PATCH` both are
 * required when the kind switches to `foreign`.
 */
export const CARRIER_REGISTRY_DETAILS_REQUIRED =
  'CARRIER_REGISTRY_DETAILS_REQUIRED' as const;

/** Human fallback for {@link CARRIER_REGISTRY_DETAILS_REQUIRED} — the web localises by code. */
export const CARRIER_REGISTRY_DETAILS_REQUIRED_MESSAGE =
  'Podaj kraj oraz nazwę i numer rejestru zagranicznego.';

/**
 * 422 — `registryCountry` / `registryDetails` sent while the carrier's (final)
 * kind is not `foreign` (CEIDG, KRS or none). The form never sends them then,
 * so the web shows it as a form-level error (docs/14 §19.18.0 D7).
 */
export const CARRIER_REGISTRY_DETAILS_NOT_ALLOWED =
  'CARRIER_REGISTRY_DETAILS_NOT_ALLOWED' as const;

/** Human fallback for {@link CARRIER_REGISTRY_DETAILS_NOT_ALLOWED}. */
export const CARRIER_REGISTRY_DETAILS_NOT_ALLOWED_MESSAGE =
  'Kraj i numer rejestru podaje się tylko przy rejestrze zagranicznym.';

/**
 * Create refine (strict and data-fill mode): with `registryKind = 'foreign'`
 * both detail fields are required ({@link CARRIER_REGISTRY_DETAILS_REQUIRED}),
 * with any other kind — or none — neither may be sent
 * ({@link CARRIER_REGISTRY_DETAILS_NOT_ALLOWED}). One issue per field, at its
 * path, with `params.code`, so the api's `ZodValidationPipe` answers 422 +
 * `extensions.code`. Exported so a form can bolt it onto its own
 * `.passthrough()` variant. `PATCH` checks the same against the FINAL kind in
 * the api (`carrier-document-rules.ts`), since it needs the stored row.
 */
export const carrierRegistryDetailsRefine = (
  d: {
    registryKind?: CarrierRegistryKind | null;
    registryCountry?: string | null;
    registryDetails?: string | null;
  },
  ctx: z.RefinementCtx,
): void => {
  const foreign = d.registryKind === 'foreign';
  for (const field of CARRIER_REGISTRY_DETAIL_FIELDS) {
    const given = d[field] !== undefined && d[field] !== null;
    if (foreign && !given) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: CARRIER_REGISTRY_DETAILS_REQUIRED_MESSAGE,
        params: { code: CARRIER_REGISTRY_DETAILS_REQUIRED },
      });
    } else if (!foreign && given) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: CARRIER_REGISTRY_DETAILS_NOT_ALLOWED_MESSAGE,
        params: { code: CARRIER_REGISTRY_DETAILS_NOT_ALLOWED },
      });
    }
  }
};

// ─── Field primitives shared by create/update ────────────

const LoginSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, {
    message: 'login may contain only letters, digits, dot, hyphen, underscore',
  });

const NameSchema = z.string().min(1).max(128);

/**
 * `email` (the carrier's `User.email`) and `ordersEmail` of the carrier forms.
 * A placeholder of the carrier import (`…@myfloat.invalid`, docs/36 §3.1
 * p. 10) is REFUSED, so nobody re-saves it as if it were real data. The issue
 * is the standard `invalid_string` / `validation: 'email'` without a custom
 * message — `.invalid` never resolves (RFC 6761), and the web's Zod error map
 * then shows its localised «invalid e-mail» text in both PL and EN. Carriers
 * only: the users schemas keep their own e-mail rule.
 */
const EmailSchema = z
  .string()
  .email()
  .max(160)
  .superRefine((v, ctx) => {
    if (isPlaceholderEmail(v)) {
      ctx.addIssue({ code: z.ZodIssueCode.invalid_string, validation: 'email' });
    }
  });
const PhoneRequiredSchema = z.string().min(1).max(64);

/**
 * Carrier onboarding state — DERIVED on read from the live `_count` of active,
 * non-soft-deleted Vehicle / Trailer / Driver rows owned by the carrier.
 *
 * The previous enum-backed `Carrier.onboardingStatus` column (migration
 * `20260519095752_carrier_onboarding_status`) was dropped in migration
 * `20260519142043_drop_carrier_onboarding_status` because the column and
 * derived state could drift (e.g. last vehicle gets soft-deleted but the
 * column stays at `COMPLETE`). The API now computes the booleans on every
 * read from `_count.{vehicles,trailers,drivers}` so the response can never
 * lie about the carrier's fleet shape.
 *
 * DISPLAY-ORIENTED today, but designed to be guard-friendly: a future
 * `@RequiresCompleteOnboarding()` decorator reads `onboarding.isComplete`
 * (see `CarriersService.isCarrierOnboardingComplete`).
 */
export const OnboardingDtoSchema = z.object({
  hasVehicle: z.boolean(),
  hasTrailer: z.boolean(),
  hasDriver: z.boolean(),
  /**
   * Composite — `hasVehicle && hasTrailer && hasDriver`. Computed by the
   * API; clients MUST NOT recompute (kept in the wire payload so consumers
   * don't have to know the rule).
   */
  isComplete: z.boolean(),
});
export type OnboardingDto = z.infer<typeof OnboardingDtoSchema>;

const carrierProfileFields = {
  /**
   * REQUIRED — generic tax ID (5–20 alphanumeric). Polish carriers send the
   * 10-digit NIP, foreign carriers their local TIN/Codice Fiscale/etc.
   * Country-specific format rules apply per-flow (e.g. Biała Lista only
   * validates 10-digit PL NIPs).
   */
  nip: TaxIdSchema,
  /**
   * OPTIONAL — EU VAT: country code + 2–12 alphanumeric (max 14 chars total,
   * which is the longest realistic EU VAT format — SE/LT/NL etc.). Some
   * carriers register without an EU VAT number and operate only with the local
   * NIP/TIN — the column is nullable since migration
   * `20260515112821_carrier_vat_id_optional`. NIP is the required identifier
   * here, `vatId` is opt-in.
   */
  vatId: emptyStringToUndefined(EuVatSchema.optional()),
  /** REQUIRED — Carrier.contactPerson is NOT NULL since phase3_blocks. */
  contactPerson: z.string().min(1).max(255),
  /** REQUIRED — Carrier.phone is NOT NULL since phase-2 migration. */
  phone: PhoneRequiredSchema,
  /** REQUIRED — Carrier.ordersEmail is NOT NULL since phase3_blocks. */
  ordersEmail: EmailSchema,
  /**
   * REQUIRED — Carrier.accountEur (IBAN) is NOT NULL since phase3_blocks.
   * We don't enforce ISO IBAN format here — Phase 4 adds VIES/IBAN check.
   */
  accountEur: z.string().min(1).max(64),
  accountPln: emptyStringToUndefined(z.string().max(64).optional()),
  /**
   * Defaults to 30 days at the DB level since phase3_blocks. Optional in the
   * Create DTO; required in the response DTO.
   */
  paymentTerms: z.number().int().nonnegative().max(365).optional().default(30),
  // REQUIRED — must be ≥ 250 000 EUR (business rule). The DB column is now
  // NOT NULL Decimal(12,2); Zod owns the positivity + minimum check (no CHECK
  // constraint at the DB level). The 250k floor mirrors myfloat's carrier
  // qualification threshold and is enforced identically on Create and Update.
  insuranceValue: z.number().positive().min(250_000),
  // `insuranceExpiry` / `licenseExpiry` were REMOVED 2026-10-29 (docs/30 §3
  // rows 1, 8): the expiry is `expiresAt` of each `insurance` / `license`
  // file. The create form sends the OCP date as `insuranceExpiresAt` next to
  // the `insurance` file part; the licence date rides its file in the
  // «Dokumenty» tab.
  numberOfVehicle: z.number().int().nonnegative().max(10_000).optional(),
  /** REQUIRED — Carrier.companyAddress is NOT NULL since phase3_blocks. */
  companyAddress: z.string().min(1).max(500),
  /**
   * REQUIRED — Carrier.opiekunId is NOT NULL since phase-2 migration. UIs must
   * send it explicitly; the service still validates the referenced user has
   * role='opiekun' and is active.
   */
  opiekunId: UuidSchema,
};

// ─── Create ──────────────────────────────────────────────

/**
 * `cabotageDe = true ⇒ cabotageDeExpiresAt` — the kabotaż DE insurance file is
 * mandatory with the flag on create, and its rule (`DOCUMENT_EXPIRY_RULE`) is
 * `required`. The issue carries `params.code = DOCUMENT_EXPIRY_REQUIRED`, so
 * the api answers 422 + `extensions.code`. Exported as a function so a form
 * can bolt it onto its own variant (`CreateCarrierObjectSchema.passthrough()`).
 */
export const carrierCabotageExpiryRefine = (
  d: { cabotageDe?: boolean; cabotageDeExpiresAt?: string | null },
  ctx: z.RefinementCtx,
): void => {
  if (d.cabotageDe !== true) return;
  refineExpiresAt(
    expiryRuleFor('carrier', 'cabotage_de_insurance'),
    d.cabotageDeExpiresAt,
    ctx,
    ['cabotageDeExpiresAt'],
  );
};

/**
 * POST /carriers — provisions a `User(role=przewoznik)` and a `Carrier` row
 * in the same transaction. `password` is optional; when omitted the API
 * generates one and returns it as `temporaryPassword` (Phase 2 stub).
 *
 * Since 2026-10-29 the request is `multipart/form-data` (docs/30 §5,
 * docs/14 §18.2): these scalars as text parts plus the file parts `insurance`
 * (OCP, mandatory), `registry` (the CEIDG / KRS / foreign-register document of
 * `registryKind`, mandatory) and `cabotageDeInsurance` (mandatory when
 * `cabotageDe`). Files live outside Zod — the api enforces their presence (422
 * `CARRIER_DOCUMENT_REQUIRED`). The dates of the dated files ride as
 * `insuranceExpiresAt` / `cabotageDeExpiresAt`; the registry has none. With
 * `registryKind = 'foreign'` the text parts `registryCountry` and
 * `registryDetails` are required, with any other kind refused
 * (`carrierRegistryDetailsRefine`, docs/40).
 */
export const CreateCarrierObjectSchema = z
  .object({
    login: LoginSchema,
    email: EmailSchema,
    name: NameSchema,
    company: emptyStringToUndefined(z.string().max(255).optional()),
    password: z.string().min(10).max(128).optional(),
    ...carrierProfileFields,
    /** Kabotaż DE (docs/30 §3 row 6) — the insurance file is then mandatory. */
    cabotageDe: z.boolean().optional().default(false),
    /** CEIDG, KRS or foreign — REQUIRED (nothing is pre-selected in the form). */
    registryKind: CarrierRegistryKindSchema,
    /** Foreign register country (ISO-2, ≠ PL) — required iff `registryKind = 'foreign'`. */
    registryCountry: emptyStringToUndefined(CarrierRegistryCountrySchema.optional()),
    /** Foreign register name and number (1–200) — required iff `registryKind = 'foreign'`. */
    registryDetails: emptyStringToUndefined(CarrierRegistryDetailsSchema.optional()),
    /** Expiry of the `insurance` file part (the OCP file is mandatory). */
    insuranceExpiresAt: IsoDateSchema,
    /** Expiry of the `cabotageDeInsurance` file part — required iff `cabotageDe`. */
    cabotageDeExpiresAt: emptyStringToUndefined(IsoDateSchema.optional()),
  })
  .strict();

export const CreateCarrierSchema = CreateCarrierObjectSchema.superRefine(
  (d, ctx) => {
    carrierCabotageExpiryRefine(d, ctx);
    carrierRegistryDetailsRefine(d, ctx);
  },
);
export type CreateCarrierDto = z.infer<typeof CreateCarrierSchema>;

// ─── Update ──────────────────────────────────────────────

/**
 * PATCH /carriers/:id — every field optional. `login` cannot be changed
 * (login is the carrier's stable identifier); to swap it admin should
 * deactivate + create new.
 *
 * `multipart/form-data` since 2026-10-29 (same file parts as create, all
 * optional — the document rules apply only when a related field changes,
 * docs/30 §3 row 7). A plain JSON body without files is still accepted.
 *
 * `phone` and `opiekunId` are still optional in PATCH semantics (omit means
 * "do not touch"), but neither may be sent as `null` since the column is
 * NOT NULL.
 */
export const UpdateCarrierSchema = z
  .object({
    email: EmailSchema.optional(),
    name: NameSchema.optional(),
    company: emptyStringToUndefined(z.string().max(255).nullable().optional()),
    // PATCH semantics: omitting the key means "do not touch". Cannot send
    // null since the column is now NOT NULL.
    nip: emptyStringToUndefined(TaxIdSchema.optional()),
    vatId: emptyStringToUndefined(EuVatSchema.optional()),
    contactPerson: emptyStringToUndefined(
      z.string().max(255).nullable().optional(),
    ),
    phone: emptyStringToUndefined(PhoneRequiredSchema.optional()),
    ordersEmail: emptyStringToUndefined(EmailSchema.nullable().optional()),
    accountEur: emptyStringToUndefined(
      z.string().max(64).nullable().optional(),
    ),
    accountPln: emptyStringToUndefined(
      z.string().max(64).nullable().optional(),
    ),
    paymentTerms: z.number().int().nonnegative().max(365).nullable().optional(),
    // Must be ≥ 250 000 EUR (business rule) — same floor as Create.
    insuranceValue: z.number().positive().min(250_000).optional(),
    /**
     * Kabotaż DE. Switching it ON requires a `cabotageDeInsurance` file part
     * unless the carrier already has an approved one (422
     * `CARRIER_DOCUMENT_REQUIRED`); switching it OFF keeps the files (docs/30
     * §3 row 12).
     */
    cabotageDe: z.boolean().optional(),
    /**
     * CEIDG / KRS / foreign. A CHANGE requires a `registry` file part of the
     * new kind in the same request; the files of EVERY other kind are
     * soft-deleted in the same transaction (docs/30 §3 row 5, docs/40). Cannot
     * be cleared back to null.
     */
    registryKind: emptyStringToUndefined(CarrierRegistryKindSchema.optional()),
    /**
     * Foreign register country / name and number (docs/40). Checked by the api
     * against the FINAL kind (`registryKind` of the request, else the stored
     * one): allowed only when it is `foreign` (else 422
     * `CARRIER_REGISTRY_DETAILS_NOT_ALLOWED`); both required when the kind
     * switches to `foreign` (422 `CARRIER_REGISTRY_DETAILS_REQUIRED`); a
     * carrier staying `foreign` may change either alone, without a new file.
     * `''` / `null` read as «not sent»; nothing clears them directly —
     * leaving `foreign` clears both columns in the api.
     */
    registryCountry: emptyStringToUndefined(CarrierRegistryCountrySchema.optional()),
    registryDetails: emptyStringToUndefined(CarrierRegistryDetailsSchema.optional()),
    /** Expiry of the `insurance` file part — required iff that part is sent. */
    insuranceExpiresAt: emptyStringToUndefined(IsoDateSchema.optional()),
    /** Expiry of the `cabotageDeInsurance` file part — required iff it is sent. */
    cabotageDeExpiresAt: emptyStringToUndefined(IsoDateSchema.optional()),
    numberOfVehicle: z
      .number()
      .int()
      .nonnegative()
      .max(10_000)
      .nullable()
      .optional(),
    companyAddress: emptyStringToUndefined(
      z.string().max(500).nullable().optional(),
    ),
    opiekunId: emptyStringToUndefined(UuidSchema.optional()),
    active: z.boolean().optional(),
  })
  .strict();
export type UpdateCarrierDto = z.infer<typeof UpdateCarrierSchema>;

// ─── Filters ─────────────────────────────────────────────

export const CarrierFiltersSchema = z
  .object({
    /** UUID of an opiekun User; admin only — opiekun is implicit (auto-self-assigned). */
    opiekunId: UuidSchema.optional(),
    active: BooleanQueryParamSchema.optional(),
    /** Substring search on login / name / nip. Case-insensitive in the repo. */
    q: z.string().min(1).max(64).optional(),
    /**
     * Optional onboarding-completeness filter. Single boolean (replaces the
     * old multi-value enum filter on the now-dropped `onboardingStatus`
     * column):
     *   - `true`  → only carriers with at least one active vehicle AND
     *               trailer AND driver.
     *   - `false` → only carriers missing at least one of the three.
     *   - omitted → all carriers.
     *
     * The repo translates this into Prisma `some` / `none` relation filters
     * on the three fleet relations — see `CarriersRepository.list`.
     */
    onboardingComplete: BooleanQueryParamSchema.optional(),
    /**
     * The carrier archive (docs/39 §3 decision 6, §4.3): `true` → ONLY archived
     * carriers (`Carrier.deletedAt` set), newest archived first, each row with
     * `archivedAt` / `archivedBy` / `archiveReason`; `false` or omitted → only
     * live («Robocze») carriers, as before. Same scope (admin — all, opiekun —
     * own), search and cursor pagination as the live list. Strictly the
     * strings `true` / `false` (400 otherwise).
     */
    archived: BooleanQueryParamSchema.optional(),
    cursor: UuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type CarrierFilters = z.infer<typeof CarrierFiltersSchema>;

// ─── Archive (docs/39 §4.2–4.6) ──────────────────────────

/** Longest `reason` of `POST /carriers/:id/archive` (lands in `audit_log.metadata.reason`). */
export const CARRIER_ARCHIVE_REASON_MAX = 500;

/**
 * `POST /carriers/:id/archive` body. `reason` is optional, trimmed, ≤ 500
 * chars; whitespace-only = no reason. A request without a body is accepted
 * (`{}`). The reason is written to `audit_log.metadata.reason` of the
 * `archiveCarrier` row and comes back as `CarrierDto.archiveReason`.
 */
export const ArchiveCarrierSchema = z
  .object({
    reason: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '') || v === null ? undefined : v,
      z.string().trim().max(CARRIER_ARCHIVE_REASON_MAX).optional(),
    ),
  })
  .strict()
  .default({});
export type ArchiveCarrierDto = z.infer<typeof ArchiveCarrierSchema>;

/**
 * 409 — `POST /carriers/:id/archive` (and, until stage 4 of docs/39, `DELETE
 * /carriers/:id`) while the carrier has open work (docs/39 §3 decision 4,
 * §4.2): a live wyjazd in `zgloszony` / `gotowy` / `w_trasie` or a live
 * wniosek in `NA_WERYFIKACJI` / `REKLAMACJA` / `OCZEKUJE_NA_AUTORYZACJE`. The
 * code rides top-level and in `extensions`, next to the lists
 * (`CarrierOpenWorkSchema`).
 */
export const CARRIER_HAS_OPEN_WORK = 'CARRIER_HAS_OPEN_WORK' as const;

/** Human fallback for {@link CARRIER_HAS_OPEN_WORK} — the web localises by code. */
export const CARRIER_HAS_OPEN_WORK_MESSAGE =
  'Nie można zarchiwizować przewoźnika — ma niezakończone wyjazdy lub nierozpatrzone wnioski.';

/** Wyjazd statuses that block the archive (docs/39 §4.2) — the not-yet-finished ones. */
export const CARRIER_OPEN_DELEGATION_STATUSES = ['zgloszony', 'gotowy', 'w_trasie'] as const;

/** Wniosek statuses that block the archive (docs/39 §4.2) — the undecided ones. */
export const CARRIER_OPEN_CLAIM_STATUSES = [
  'NA_WERYFIKACJI',
  'REKLAMACJA',
  'OCZEKUJE_NA_AUTORYZACJE',
] as const;

/** One open wyjazd in the {@link CARRIER_HAS_OPEN_WORK} 409. */
export const CarrierOpenDelegationSchema = z.object({
  id: UuidSchema,
  status: z.enum(CARRIER_OPEN_DELEGATION_STATUSES),
  /** The tractor's plate (`null` only when the vehicle row is gone). */
  plateNumber: z.string().nullable(),
  sideNumber: z.string().nullable(),
  /** Planned departure (`Delegation.departureAt`). */
  departureAt: IsoDateTimeSchema,
});
export type CarrierOpenDelegation = z.infer<typeof CarrierOpenDelegationSchema>;

/** One unresolved wniosek in the {@link CARRIER_HAS_OPEN_WORK} 409. */
export const CarrierOpenClaimSchema = z.object({
  id: UuidSchema,
  nrZgl: z.string(),
  status: z.enum(CARRIER_OPEN_CLAIM_STATUSES),
});
export type CarrierOpenClaim = z.infer<typeof CarrierOpenClaimSchema>;

/** `extensions` of the {@link CARRIER_HAS_OPEN_WORK} 409 — both lists, oldest first. */
export const CarrierOpenWorkSchema = z.object({
  code: z.literal(CARRIER_HAS_OPEN_WORK),
  delegations: z.array(CarrierOpenDelegationSchema),
  claims: z.array(CarrierOpenClaimSchema),
});
export type CarrierOpenWork = z.infer<typeof CarrierOpenWorkSchema>;

/**
 * 409 — `POST /carriers/:id/restore` of a carrier that is not archived. The
 * code rides top-level and in `extensions`.
 */
export const CARRIER_NOT_ARCHIVED = 'CARRIER_NOT_ARCHIVED' as const;

/** Human fallback for {@link CARRIER_NOT_ARCHIVED}. */
export const CARRIER_NOT_ARCHIVED_MESSAGE = 'Przewoźnik nie jest zarchiwizowany.';

/**
 * 409 — `POST /carriers/:id/archive` of a carrier that is already archived
 * (admin; an opiekun gets the ownership guard's 404 first).
 */
export const CARRIER_ALREADY_ARCHIVED = 'CARRIER_ALREADY_ARCHIVED' as const;

/** Human fallback for {@link CARRIER_ALREADY_ARCHIVED}. */
export const CARRIER_ALREADY_ARCHIVED_MESSAGE = 'Przewoźnik jest już zarchiwizowany.';

/**
 * 409 — `POST /carriers` with a `login` held by an ARCHIVED carrier (docs/39
 * §4.9: `users_login_key` counts soft-deleted users, so the archive keeps the
 * login taken). A live holder (or a deleted staff account) keeps the plain
 * «Login jest już zajęty» without a code.
 */
export const CARRIER_LOGIN_ARCHIVED = 'CARRIER_LOGIN_ARCHIVED' as const;

/** The message of {@link CARRIER_LOGIN_ARCHIVED} (docs/39 §4.9, verbatim). */
export const CARRIER_LOGIN_ARCHIVED_MESSAGE =
  'Login należy do zarchiwizowanego przewoźnika — przywróć go albo usuń trwale';

/**
 * 409 — `DELETE /carriers/:id/hard` («Usuń trwale», docs/39 §3 decision 5,
 * §4.1) of a carrier WITH history: any wyjazd, wniosek or guarantee idle
 * episode of it, soft-deleted ones included. Such a carrier can only be
 * archived. The code rides top-level and in `extensions`, next to the counts
 * (`CarrierHistorySchema`). The fleet, its files, daily km, planista
 * transfers and assignments are NOT history — they go with the carrier.
 */
export const CARRIER_HAS_REFERENCES = 'CARRIER_HAS_REFERENCES' as const;

/** Human fallback for {@link CARRIER_HAS_REFERENCES} — the web localises by code. */
export const CARRIER_HAS_REFERENCES_MESSAGE =
  'Nie można trwale usunąć przewoźnika — ma historię (wyjazdy, wnioski lub epizody gwarancji). ' +
  'Można go tylko zarchiwizować.';

/** `extensions` of the {@link CARRIER_HAS_REFERENCES} 409 — how much history blocks the delete. */
export const CarrierHistorySchema = z.object({
  code: z.literal(CARRIER_HAS_REFERENCES),
  /** Wyjazdy of the carrier, soft-deleted ones included. */
  delegations: z.number().int().nonnegative(),
  /** Wnioski of the carrier, soft-deleted ones included. */
  claims: z.number().int().nonnegative(),
  /** Guarantee idle episodes (watchdog) of the carrier. */
  episodes: z.number().int().nonnegative(),
});
export type CarrierHistory = z.infer<typeof CarrierHistorySchema>;

// ─── Response DTO ────────────────────────────────────────

/**
 * DERIVED — how many of the carrier's ACTIVE, non-soft-deleted vehicles /
 * trailers / drivers have a non-empty `pendingFields` (docs/36 §2 «braki
 * danych»; an inactive or deleted record does not count, §7). Computed by the
 * api on read; it decides the NON-blocking attention reason `pendingFleet`
 * (docs/37 decisions 7, 14). Since 2026-11-20 it no longer blocks the
 * carrier's delegations (`CARRIER_NOT_READY` — only `CarrierDto.pendingFields`
 * and `CarrierDto.missingDocuments`, reason `pendingData`): a marked record
 * blocks only itself (`DELEGATION_RECORD_UNAVAILABLE`). Nor does it decide the
 * wniosek / reklamacja block: that one is per trip (docs/36 decision 10,
 * `CARRIER_DATA_INCOMPLETE`) — the carrier's own marks and documents plus that
 * trip's vehicle / trailer / driver, whatever this count says.
 */
export const CarrierPendingFleetSchema = z.object({
  vehicles: z.number().int().nonnegative(),
  trailers: z.number().int().nonnegative(),
  drivers: z.number().int().nonnegative(),
});
export type CarrierPendingFleet = z.infer<typeof CarrierPendingFleetSchema>;

/** `CarrierDto.archivedBy` — the user who archived the carrier (docs/39 §4.11). */
export const CarrierArchivedBySchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string().nullable(),
});
export type CarrierArchivedBy = z.infer<typeof CarrierArchivedBySchema>;

/**
 * `CarrierDto.archivedFleet` (docs/39 §4.6, §4.11) — the records that went to
 * the archive together with the carrier, i.e. whose `deletedAt` equals the
 * carrier's, sorted by plate / surname. `active` is the record's own flag,
 * untouched by the archive — what it will be after «Przywróć». Records
 * deleted one by one earlier are not here (they stay deleted on restore).
 */
export const CarrierArchivedFleetSchema = z.object({
  vehicles: z.array(
    z.object({
      id: UuidSchema,
      plateNumber: z.string(),
      sideNumber: z.string().nullable(),
      /** `Vehicle.type` (`MEGA` / `STD` / `COIL`). */
      type: z.string(),
      active: z.boolean(),
    }),
  ),
  trailers: z.array(
    z.object({
      id: UuidSchema,
      plateNumber: z.string(),
      /** Name of the trailer type (`TrailerType.name`). */
      trailerType: z.string(),
      active: z.boolean(),
    }),
  ),
  drivers: z.array(
    z.object({
      id: UuidSchema,
      firstName: z.string(),
      lastName: z.string(),
      active: z.boolean(),
    }),
  ),
});
export type CarrierArchivedFleet = z.infer<typeof CarrierArchivedFleetSchema>;

export const CarrierDtoSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  login: z.string(),
  // NOT NULL after phase3_blocks.
  email: z.string().email(),
  name: z.string().nullable(),
  company: z.string().nullable(),
  active: z.boolean(),
  // `nip` is required at create — both DB column and response DTO are
  // therefore non-null. Polish carriers send the 10-digit NIP; foreign
  // carriers send their local TIN. `vatId` (EU VAT, country-prefixed) is
  // optional — the column is nullable since migration
  // `20260515112821_carrier_vat_id_optional`, so the response surfaces `null`
  // for carriers without an EU VAT number.
  nip: z.string(),
  vatId: z.string().nullable(),
  // NOT NULL after phase3_blocks.
  contactPerson: z.string(),
  phone: z.string(),
  ordersEmail: z.string().email(),
  accountEur: z.string(),
  accountPln: z.string().nullable(),
  paymentTerms: z.number().int(),
  insuranceValue: z.number(),
  // `insuranceExpiry` / `licenseExpiry` removed 2026-10-29 — the expiry is on
  // each `insurance` / `license` file (`CarrierAttachmentDto.expiresAt`).
  numberOfVehicle: z.number().int().nullable(),
  companyAddress: z.string(),
  /** Kabotaż DE flag (docs/30 §3 rows 6, 12). */
  cabotageDe: z.boolean(),
  /** CEIDG / KRS / foreign; `null` = no kind chosen yet («brak»). */
  registryKind: CarrierRegistryKindSchema.nullable(),
  /** Foreign register country (ISO-2, ≠ PL); non-null iff `registryKind = 'foreign'` (docs/40). */
  registryCountry: z.string().nullable(),
  /** Foreign register name and number; non-null iff `registryKind = 'foreign'` (docs/40). */
  registryDetails: z.string().nullable(),
  /**
   * DERIVED — the missing mandatory company documents (docs/14 §18.3), in a
   * fixed order: `insurance`, `registry_unset` | `registry_ceidg` |
   * `registry_krs` | `registry_foreign`, `cabotage_de_insurance` (only while
   * `cabotageDe`). Only approved, live files count. Empty array = nothing
   * missing.
   */
  missingDocuments: z.array(CarrierMissingDocumentSchema),
  /**
   * Derived onboarding-completeness block. `isComplete` = hasVehicle &&
   * hasTrailer && hasDriver; the booleans are computed from the live count
   * of active, non-soft-deleted children on every read (see
   * `CarriersRepository.list/findOne`). Replaces the dropped
   * `Carrier.onboardingStatus` column — see `OnboardingDtoSchema` above.
   */
  onboarding: OnboardingDtoSchema,
  /**
   * Keys of the carrier's own fields that hold an import placeholder («Do
   * uzupełnienia», docs/36 §2) — the domain is `PENDABLE_FIELDS.carrier`, but
   * any string is accepted (the DB has no CHECK). Empty = complete. Read-only:
   * no create / update schema carries it (they are `.strict()`); the api drops
   * a key when a real value of that field is saved (`clearedPendingKeys`).
   * `.default([])` keeps a response without the field parseable.
   */
  pendingFields: z.array(z.string()).default([]),
  /** See {@link CarrierPendingFleetSchema}. */
  pendingFleet: CarrierPendingFleetSchema.default({ vehicles: 0, trailers: 0, drivers: 0 }),
  opiekunId: UuidSchema,
  opiekun: z.object({
    id: UuidSchema,
    login: z.string(),
    name: z.string().nullable(),
  }),
  // ── Archive (docs/39 §4.6, §4.11; stage 1, 2026-11-24) ──
  // Optional in the schema only so older clients / fixtures still parse: the
  // api sends `archivedAt`, `archivedBy` and `archiveReason` on every
  // `CarrierDto` (`null` on a live carrier).
  /** When the carrier went to the archive (= `Carrier.deletedAt`); `null` = live («Robocze»). */
  archivedAt: IsoDateTimeSchema.nullable().optional(),
  /**
   * Who archived it — the actor of the newest `archiveCarrier` (or legacy
   * `deleteCarrier`) audit row; `null` on a live carrier, and when no such row
   * names a user (a migration row, an account removed since).
   */
  archivedBy: CarrierArchivedBySchema.nullable().optional(),
  /** `metadata.reason` of that audit row; `null` when none was given (or live). */
  archiveReason: z.string().nullable().optional(),
  /**
   * ONLY on `GET /carriers/:id` of an ARCHIVED carrier: the vehicles,
   * trailers and drivers archived together with it (`deletedAt` equal to the
   * carrier's) — what «Przywróć» brings back. `null` on a live carrier;
   * absent from every other response.
   */
  archivedFleet: CarrierArchivedFleetSchema.nullable().optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type CarrierDto = z.infer<typeof CarrierDtoSchema>;

// ─── «Moja firma» (GET /carriers/me) ─────────────────────

/**
 * The carrier's opiekun as the carrier sees him (docs/14 §27.13): name and
 * e-mail, no phone, no id / login. `name` is `User.name` (nullable column).
 */
export const MyCarrierOpiekunSchema = z.object({
  name: z.string().nullable(),
  email: z.string(),
});
export type MyCarrierOpiekun = z.infer<typeof MyCarrierOpiekunSchema>;

/**
 * Fleet row counts of «Moja firma» — the records the «Flota» tab lists: every
 * non-soft-deleted vehicle / trailer / driver, active or switched off.
 */
export const MyCarrierFleetCountsSchema = z.object({
  vehicles: z.number().int().nonnegative(),
  trailers: z.number().int().nonnegative(),
  drivers: z.number().int().nonnegative(),
});
export type MyCarrierFleetCounts = z.infer<typeof MyCarrierFleetCountsSchema>;

/**
 * `GET /carriers/me` (docs/42 stage 2, docs/14 §27.12) — «Moja firma», the
 * caller's OWN carrier, read-only. A NARROW projection of {@link CarrierDtoSchema}
 * (same field names): no id / userId / login, no `active`, `paymentTerms`
 * (P10), `numberOfVehicle`, `cabotageDe`, `onboarding`, `missingDocuments`
 * (the «Dokumenty» tab), archive fields or anything internal.
 *
 * `pendingFields` is a DELIBERATE exception to docs/14 §19.10.1 («Przewoźnik:
 * no marks anywhere»): on «Moja firma» (and the «Dane firmy czekają…» item on
 * Start, §27.5.1) the carrier must see WHAT is waiting to be filled in
 * (§27.12). Every other carrier-facing surface keeps the rule.
 */
export const MyCarrierDtoSchema = z.object({
  company: z.string().nullable(),
  /** `User.name` of the carrier account — the fallback of `company` (`company ?? name`). */
  name: z.string().nullable(),
  nip: z.string(),
  vatId: z.string().nullable(),
  companyAddress: z.string(),
  registryKind: CarrierRegistryKindSchema.nullable(),
  registryCountry: z.string().nullable(),
  registryDetails: z.string().nullable(),
  contactPerson: z.string(),
  phone: z.string(),
  /** `User.email` of the carrier account (a placeholder renders «—», `isPlaceholderEmail`). */
  email: z.string(),
  ordersEmail: z.string(),
  accountEur: z.string(),
  accountPln: z.string().nullable(),
  insuranceValue: z.number(),
  fleet: MyCarrierFleetCountsSchema,
  /** See `CarrierDtoSchema.pendingFields` — and the exception above. */
  pendingFields: z.array(z.string()),
  /** See {@link CarrierPendingFleetSchema} (active, live records with marks). */
  pendingFleet: CarrierPendingFleetSchema,
  /**
   * `null` when the opiekun account is missing, deactivated or soft-deleted —
   * no fallback address (owner decision Y6).
   */
  opiekun: MyCarrierOpiekunSchema.nullable(),
});
export type MyCarrierDto = z.infer<typeof MyCarrierDtoSchema>;

/**
 * Response of POST /carriers and POST /carriers/:id/reset-password while
 * Phase 9's email pipeline is still pending. See UserWithTemporaryPassword
 * notes in `users.ts`.
 */
export const CarrierWithTemporaryPasswordSchema = CarrierDtoSchema.extend({
  temporaryPassword: z
    .string()
    .describe(
      '[dev-only — Phase 2] Plaintext password generated by the API. Will be replaced by email delivery in Phase 9.',
    ),
});
export type CarrierWithTemporaryPasswordDto = z.infer<
  typeof CarrierWithTemporaryPasswordSchema
>;

// ─── Attachments (company documents) ─────────────────────
//
// Unlike vehicle/driver attachments (which ride the entity's create/edit
// form), carrier documents are managed independently from a "Documents" tab —
// hence standalone upload/list/download/delete endpoints under
// `/carriers/:id/attachments`. Per docs/13-api-design.md#carriers. Since
// 2026-10-29 the OCP, the registry document and the kabotaż DE insurance also
// ride the carrier form (multipart create / update, docs/14 §18.2).

/**
 * Category of a Carrier attachment, mirroring the DB
 * `enum CarrierAttachmentCategory` — the carrier's own company documents:
 *  - `insurance`             — OCP insurance policy scan
 *  - `license`               — transport license scan
 *  - `kreptd`                — KREPTD extract
 *  - `cabotage_de_insurance` — kabotaż DE insurance (moved from the vehicle
 *                              2026-10-29; mandatory while `cabotageDe`)
 *  - `ceidg` / `krs` / `foreign` — the company-registry document of
 *                              `Carrier.registryKind` (no expiry; `foreign`
 *                              since 2026-11-25, docs/40)
 *  - `other`                 — catch-all for any other document
 *
 * Order mirrors the DB enum (`DOCUMENT_CATEGORIES.carrier`). Every category
 * may hold MULTIPLE files. The expiry rule per category is
 * `DOCUMENT_EXPIRY_RULE.carrier`.
 */
export const CarrierAttachmentCategorySchema = z.enum(
  DOCUMENT_CATEGORIES.carrier,
);
export type CarrierAttachmentCategory = z.infer<
  typeof CarrierAttachmentCategorySchema
>;

/**
 * `POST /carriers/:id/attachments` body — the `category` and `expiresAt` text
 * parts that ride alongside the single `file` part of the multipart request.
 * The file itself is validated (MIME / size) at the service layer, not by Zod.
 *
 * `expiresAt` follows `DOCUMENT_EXPIRY_RULE.carrier[category]`: required
 * (422 `DOCUMENT_EXPIRY_REQUIRED` when missing), optional (`other`) or
 * forbidden (`ceidg` / `krs` / `foreign` — 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`). An empty
 * part counts as "not sent". Output: `expiresAt` is the ISO date or `null`.
 */
export const UploadCarrierAttachmentSchema = z
  .object({
    category: CarrierAttachmentCategorySchema,
    expiresAt: z.string().nullable().optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    refineExpiresAt(expiryRuleFor('carrier', d.category), d.expiresAt, ctx);
  })
  .transform((d) => ({
    category: d.category,
    expiresAt:
      d.expiresAt === undefined || d.expiresAt === null || d.expiresAt === ''
        ? null
        : d.expiresAt,
  }));
export type UploadCarrierAttachmentDto = z.infer<
  typeof UploadCarrierAttachmentSchema
>;

/**
 * Public attachment DTO. NOTE: `storageKey` is deliberately omitted — it is
 * an internal MinIO object key and never leaves the API. Clients download
 * bytes via `GET /carriers/:id/attachments/:attachmentId/download`.
 * Lifecycle fields (`expiresAt`, `status`, …) — see `documentFileFields`.
 */
export const CarrierAttachmentDtoSchema = z.object({
  id: UuidSchema,
  carrierId: UuidSchema,
  category: CarrierAttachmentCategorySchema,
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  uploadedById: UuidSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  ...documentFileFields,
});
export type CarrierAttachmentDto = z.infer<typeof CarrierAttachmentDtoSchema>;

// ─── Documents overview ("Dokumenty" tab) ─────────────────
//
// READ-ONLY aggregate for `GET /carriers/:id/documents/overview` — a single
// drill-down that gathers EVERY document tied to one carrier, grouped by the
// entity that owns it, so the "Dokumenty" tab (opiekun / admin, and a
// przewoznik holding `carrier_documents.read`) can render them without N
// calls per vehicle/driver/trailer. Per docs/13-api-design.md#carriers and
// docs/14-design-system.md B.3–B.5c.
//
// Every live file is listed whatever its status (approved / pending /
// rejected) — the tab shows statuses; only approved files count for alerts
// and «Brak». Downloads are NOT re-invented here: each grouped entry carries
// the ids the existing per-entity download route needs:
//   - carrierDocs  → GET /carriers/:carrierId/attachments/:attachmentId/download
//   - vehicleDocs  → GET /vehicles/:vehicleId/attachments/:attachmentId/download
//   - trailerDocs  → GET /trailers/:trailerId/attachments/:attachmentId/download
//   - driverDocs   → GET /drivers/:driverId/attachments/:attachmentId/download
// The former `vehicleAdr` block (ADR flag + classes per vehicle, no file) and
// the vehicle `cabotage_de_insurance` bucket were removed 2026-10-29.

/**
 * Vehicle-document categories that surface as FILES in the overview — mirrors
 * the DB `enum VehicleAttachmentCategory` (see `vehicles.ts`) 1:1, in the same
 * order: umowa GPS and porozumienie.
 */
export const CarrierDocVehicleCategorySchema = z.enum(
  DOCUMENT_CATEGORIES.vehicle,
);
export type CarrierDocVehicleCategory = z.infer<
  typeof CarrierDocVehicleCategorySchema
>;

/** Lean vehicle identity carried on each vehicle-document entry. */
export const CarrierDocVehicleRefSchema = z.object({
  id: UuidSchema,
  /** `Vehicle.plateNumber` — the registration plate (label on the tab). */
  registration: z.string(),
  /**
   * myfloat side/board number (`Vehicle.sideNumber`); null when unset. Since
   * 2026-11-05 (docs/32 D5) EVERY viewer gets the stored value — the carrier
   * too (the former przewoznik scrub is gone). The tab labels the vehicle
   * with `formatVehicleLabel` (side number first, plate second).
   */
  sideNumber: z.string().nullable(),
});
export type CarrierDocVehicleRef = z.infer<typeof CarrierDocVehicleRefSchema>;

/** One vehicle-attachment file entry (download via the vehicles route). */
export const CarrierDocVehicleEntrySchema = z.object({
  attachmentId: UuidSchema,
  fileName: z.string(),
  size: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  ...documentFileFields,
  vehicle: CarrierDocVehicleRefSchema,
});
export type CarrierDocVehicleEntry = z.infer<
  typeof CarrierDocVehicleEntrySchema
>;

/**
 * Per-category map of vehicle-document files. Every key is always present
 * (empty array when the carrier has no file in that category) so the UI can
 * render a stable set of sections.
 */
export const CarrierDocVehicleDocsSchema = z.object({
  gps: z.array(CarrierDocVehicleEntrySchema),
  agreement: z.array(CarrierDocVehicleEntrySchema),
});
export type CarrierDocVehicleDocs = z.infer<typeof CarrierDocVehicleDocsSchema>;

/** One trailer XL-certificate entry (download via the trailers route). */
export const CarrierDocTrailerEntrySchema = z.object({
  attachmentId: UuidSchema,
  fileName: z.string(),
  size: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  ...documentFileFields,
  trailerId: UuidSchema,
  /** `Trailer.plateNumber` — the trailer registration plate. */
  registration: z.string(),
});
export type CarrierDocTrailerEntry = z.infer<
  typeof CarrierDocTrailerEntrySchema
>;

/** One driver ADR-certificate (świadectwo) entry (download via drivers route). */
export const CarrierDocDriverEntrySchema = z.object({
  attachmentId: UuidSchema,
  fileName: z.string(),
  size: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  ...documentFileFields,
  driverId: UuidSchema,
  /** Driver full name (`firstName + ' ' + lastName`). */
  fullName: z.string(),
});
export type CarrierDocDriverEntry = z.infer<typeof CarrierDocDriverEntrySchema>;

/**
 * The carrier's ACTIVE fleet, for the entity picker of the upload footer of
 * the fleet document types (docs/14 B.5b). Live, `active = true` rows only —
 * an inactive entity «znika z list wyboru». Sorted alphabetically: vehicles /
 * trailers by registration plate (the sort key did not change), drivers by
 * «Imię Nazwisko». A vehicle also carries `sideNumber` (2026-11-05, docs/32 —
 * `null` when unset) so the picker labels it with `formatVehicleLabel`.
 */
export const CarrierDocFleetRefsSchema = z.object({
  vehicles: z.array(
    z.object({
      id: UuidSchema,
      registration: z.string(),
      sideNumber: z.string().nullable(),
    }),
  ),
  trailers: z.array(z.object({ id: UuidSchema, registration: z.string() })),
  drivers: z.array(z.object({ id: UuidSchema, fullName: z.string() })),
});
export type CarrierDocFleetRefs = z.infer<typeof CarrierDocFleetRefsSchema>;

/**
 * Response of `GET /carriers/:id/documents/overview`. Groups EVERY live
 * (soft-delete `deletedAt:null`) document tied to the carrier, by owning
 * entity, for the "Dokumenty" tab. Read-only — the web layer downloads bytes
 * via the EXISTING per-entity download routes using the ids each entry
 * carries (see the section header above).
 */
export const CarrierDocumentsOverviewDtoSchema = z.object({
  carrierId: UuidSchema,
  /** CEIDG / KRS / foreign — picks the registry type card; `null` → the «brak» card. */
  registryKind: CarrierRegistryKindSchema.nullable(),
  /** As `CarrierDto.registryCountry` — the «Rejestr zagraniczny» card's line (docs/14 §19.18.4). */
  registryCountry: z.string().nullable(),
  /** As `CarrierDto.registryDetails`. */
  registryDetails: z.string().nullable(),
  /** Kabotaż DE flag — the kabotaż card shows «Brak» only while it is on. */
  cabotageDe: z.boolean(),
  /** Same derived list as `CarrierDto.missingDocuments` (docs/14 §18.3). */
  missingDocuments: z.array(CarrierMissingDocumentSchema),
  /** The carrier's own company documents (all eight categories, `foreign` since 2026-11-25). */
  carrierDocs: z.array(CarrierAttachmentDtoSchema),
  /** Vehicle files grouped per category (gps / agreement). */
  vehicleDocs: CarrierDocVehicleDocsSchema,
  /** Trailer XL-certificate files (cert_xl). */
  trailerDocs: z.array(CarrierDocTrailerEntrySchema),
  /** Driver ADR-certificate (świadectwo) files. */
  driverDocs: z.array(CarrierDocDriverEntrySchema),
  /** Active vehicles / trailers / drivers — the upload footer's entity picker. */
  fleet: CarrierDocFleetRefsSchema,
});
export type CarrierDocumentsOverviewDto = z.infer<
  typeof CarrierDocumentsOverviewDtoSchema
>;
