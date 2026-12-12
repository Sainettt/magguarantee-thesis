// Document expiry, verification status and the "effective" file — the single
// source of truth for the carrier documents rework (docs/30 §3 rows 1, 3, 4).
//
// Every uploaded document (carrier / vehicle / trailer / driver attachment)
// has its own `expiresAt` column (date-only). Whether that date is mandatory,
// optional or forbidden depends ONLY on (kind, category) — `DOCUMENT_EXPIRY_RULE`
// below. Zod (shared schemas), the api (`parseExpiresAt`, the alert / cron
// file predicates) and the web (`<FileWithExpiry>`, docs/14 §13.2.5) all read
// this one table. A category with rule `none` never carries a date and never
// signals (`isDatedDocumentCategory`).
//
// A file uploaded by a carrier waits for verification (`pending`); a file
// uploaded by staff is `approved` right away. Only `approved`, live files count
// anywhere — alerts, the expiry cron, the "mandatory scan" rules and the
// carrier's mandatory company documents. Among them, the one with the latest
// `expiresAt` per (entity, category) is the "effective" document: an old
// expired OCP next to a new valid one does not signal.

import { z } from 'zod';

import { IsoDateSchema } from '../schemas/common';
import {
  severityForExpiry,
  type DocumentAlertSeverity,
} from './document-alerts';

// ─── Kinds, categories, statuses ─────────────────────────

/** Which attachment table a document lives in. */
export type DocumentKind = 'carrier' | 'vehicle' | 'trailer' | 'driver';

/**
 * The four kinds, in the order the "Dokumenty" tab groups them. A tuple (not a
 * plain array) so `z.enum(DOCUMENT_KINDS)` can build `DocumentKindSchema` — the
 * `:kind` path segment of `/document-verification` (docs/30 §5).
 */
export const DOCUMENT_KINDS = [
  'carrier',
  'vehicle',
  'trailer',
  'driver',
] as const satisfies readonly DocumentKind[];

/**
 * Attachment categories per kind — mirrors the four Prisma enums
 * (`CarrierAttachmentCategory`, `VehicleAttachmentCategory`,
 * `TrailerAttachmentCategory`, `DriverAttachmentCategory`) in their DB order.
 * The per-kind Zod enums in `schemas/` are built from these lists.
 */
export const DOCUMENT_CATEGORIES = {
  carrier: [
    'insurance',
    'license',
    'kreptd',
    'cabotage_de_insurance',
    'ceidg',
    'krs',
    'foreign',
    'other',
  ],
  vehicle: ['gps', 'agreement'],
  trailer: ['cert_xl'],
  driver: ['adr'],
} as const satisfies Record<DocumentKind, readonly string[]>;

/** Category literal union of one kind, e.g. `DocumentCategoryOf<'vehicle'>`. */
export type DocumentCategoryOf<K extends DocumentKind> =
  (typeof DOCUMENT_CATEGORIES)[K][number];

/** Verification state of a file — mirror of the Prisma `enum DocumentStatus`. */
export const DOCUMENT_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/**
 * Status a NEW file gets from its uploader's role (docs/30 §3 row 3): a carrier
 * upload waits for verification, a staff upload is approved right away. The
 * one place the api decides it — every upload path calls this.
 */
export function documentStatusForUploader(role: string): DocumentStatus {
  return role === 'przewoznik' ? 'pending' : 'approved';
}

// ─── Expiry rule ─────────────────────────────────────────

/**
 * - `required` — every new file of the category must carry `expiresAt`;
 * - `optional` — the date may be given or left empty;
 * - `none`     — the category has no expiry; a date is refused.
 */
export type DocumentExpiryRule = 'required' | 'optional' | 'none';

/**
 * The expiry rule per (kind, category) — docs/30 §3 row 1: required for every
 * category except carrier `other` (optional), carrier `ceidg` / `krs` /
 * `foreign` (none — the company-registry documents; `foreign` since
 * 2026-11-25, docs/40 §6.1 p. 4), both vehicle documents (none) and the
 * trailer XL certificate (none).
 *
 * Vehicle `gps` (umowa GPS) and `agreement` (porozumienie) have NO expiry since
 * 2026-11-12 (customer decision; was `required` from 2026-10-29): such a date
 * does not exist, the production dates were entered by accident and were
 * cleared by a data migration. Nothing reads them any more — alerts and the
 * expiry cron skip `none` categories, and `effectiveDocument` /
 * `isAgreementEffective` / `isGpsEffective` never looked at the date.
 *
 * Trailer `cert_xl` (certyfikat XL) has NO expiry since 2026-11-23 (owner
 * decision; was `required` from 2026-10-29): its validity is the trailer's own
 * answer `Trailer.certXlValid` («Jest, ważny» / «Jest, nieważny»,
 * `domain/trailer-cert-xl`), not a file date. Migration
 * 20261123120000_trailer_cert_xl_valid turned the newest approved date into
 * that answer and cleared the dates. A date sent with a new file → 422
 * `DOCUMENT_EXPIRY_NOT_ALLOWED`; alerts and the expiry cron skip it (rule ≠
 * dated), and the `certXlFile` mark never looked at the date.
 */
export const DOCUMENT_EXPIRY_RULE: {
  readonly [K in DocumentKind]: Readonly<
    Record<DocumentCategoryOf<K>, DocumentExpiryRule>
  >;
} = {
  carrier: {
    insurance: 'required',
    license: 'required',
    kreptd: 'required',
    cabotage_de_insurance: 'required',
    ceidg: 'none',
    krs: 'none',
    foreign: 'none',
    other: 'optional',
  },
  vehicle: { gps: 'none', agreement: 'none' },
  trailer: { cert_xl: 'none' },
  driver: { adr: 'required' },
};

/** The expiry rule of one category of one kind. */
export function expiryRuleFor<K extends DocumentKind>(
  kind: K,
  category: DocumentCategoryOf<K>,
): DocumentExpiryRule {
  const rules: Readonly<Record<string, DocumentExpiryRule>> =
    DOCUMENT_EXPIRY_RULE[kind];
  const rule = rules[category];
  if (rule === undefined) {
    // Unreachable for typed callers; a defensive answer for a stray string.
    return 'none';
  }
  return rule;
}

/**
 * True when files of (kind, category) can carry an expiry — rule `required`
 * or `optional`. Takes a plain string (a DB row's category) and answers
 * `false` for an unknown one. The alert / expiry-cron sources filter by this:
 * a `none` category never signals, whatever a row's `expiresAt` holds.
 */
export function isDatedDocumentCategory(
  kind: DocumentKind,
  category: string,
): boolean {
  const rules: Readonly<Record<string, DocumentExpiryRule>> =
    DOCUMENT_EXPIRY_RULE[kind];
  const rule = rules[category];
  return rule !== undefined && rule !== 'none';
}

/**
 * The categories of a kind that can carry an expiry (rule ≠ `none`), in the
 * order of {@link DOCUMENT_CATEGORIES}. Empty for `vehicle` since 2026-11-12
 * and for `trailer` since 2026-11-23 — the `category IN (…)` filter of the
 * alert / expiry-cron file predicates.
 */
export function datedDocumentCategories<K extends DocumentKind>(
  kind: K,
): DocumentCategoryOf<K>[] {
  const categories: readonly DocumentCategoryOf<K>[] = DOCUMENT_CATEGORIES[kind];
  return categories.filter((category) =>
    isDatedDocumentCategory(kind, category),
  );
}

// ─── Error codes ─────────────────────────────────────────

/**
 * 422 — a new file of a category with rule `required` arrived without
 * `expiresAt` (or `PATCH …/attachments/:id` tried to clear it). Carried as
 * `extensions.code`, from the Zod refine or from the api's `parseExpiresAt`.
 */
export const DOCUMENT_EXPIRY_REQUIRED = 'DOCUMENT_EXPIRY_REQUIRED' as const;

/** Human fallback for {@link DOCUMENT_EXPIRY_REQUIRED} — the web localises by code. */
export const DOCUMENT_EXPIRY_REQUIRED_MESSAGE =
  'Podaj datę ważności dokumentu.';

/**
 * 422 — `expiresAt` was sent where it cannot go: a category with rule `none`
 * (CEIDG / KRS / foreign register; certyfikat XL since 2026-11-23 — its upload too; umowa GPS /
 * porozumienie on the explicit expiry-edit route), or a date part of a form
 * slot that carries no new file.
 */
export const DOCUMENT_EXPIRY_NOT_ALLOWED = 'DOCUMENT_EXPIRY_NOT_ALLOWED' as const;

/** Human fallback for {@link DOCUMENT_EXPIRY_NOT_ALLOWED}. */
export const DOCUMENT_EXPIRY_NOT_ALLOWED_MESSAGE =
  'Ten dokument nie ma daty ważności.';

// ─── Zod helper ──────────────────────────────────────────

/** `''` / `null` / `undefined` — "no date given". */
function isBlank(value: unknown): value is '' | null | undefined {
  return value === undefined || value === null || value === '';
}

/**
 * `superRefine` building block: checks one `expiresAt` value against a rule.
 *
 * - `required` → a valid ISO date (`YYYY-MM-DD`); blank is a business-rule
 *   issue with `params.code = DOCUMENT_EXPIRY_REQUIRED` (the api's
 *   `ZodValidationPipe` answers 422 + `extensions.code`).
 * - `optional` → blank or a valid ISO date.
 * - `none`     → must be blank; a value is an issue with
 *   `params.code = DOCUMENT_EXPIRY_NOT_ALLOWED`.
 *
 * A malformed date is a plain (400) shape issue in every rule.
 */
export function refineExpiresAt(
  rule: DocumentExpiryRule,
  value: unknown,
  ctx: z.RefinementCtx,
  path: (string | number)[] = ['expiresAt'],
): void {
  if (isBlank(value)) {
    if (rule === 'required') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path,
        message: DOCUMENT_EXPIRY_REQUIRED_MESSAGE,
        params: { code: DOCUMENT_EXPIRY_REQUIRED },
      });
    }
    return;
  }
  if (rule === 'none') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path,
      message: DOCUMENT_EXPIRY_NOT_ALLOWED_MESSAGE,
      params: { code: DOCUMENT_EXPIRY_NOT_ALLOWED },
    });
    return;
  }
  if (!IsoDateSchema.safeParse(value).success) {
    // No `params.code` — a malformed date is a shape error (400), not a rule.
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path,
      message: 'Invalid date (expected YYYY-MM-DD)',
    });
  }
}

/**
 * A standalone schema for one `expiresAt` value under a rule — output is the
 * ISO date or `null` (blank). Handy for a form field bound to one category.
 */
export function expiresAtSchemaFor(
  rule: DocumentExpiryRule,
): z.ZodType<string | null, z.ZodTypeDef, unknown> {
  return z
    .unknown()
    .superRefine((value, ctx) => refineExpiresAt(rule, value, ctx, []))
    .transform((value) => (isBlank(value) ? null : String(value)));
}

// ─── Effective document & severity ───────────────────────

/**
 * The minimal file shape the helpers below need. `expiresAt` is a date-only
 * value — an ISO date string (DTO) or a `Date` at UTC midnight (Prisma
 * `@db.Date`). `deletedAt` / `createdAt` are optional so DTOs (which carry
 * only live rows and may omit the timestamp) satisfy it too.
 */
export interface DocumentFileLike {
  status: DocumentStatus;
  expiresAt: Date | string | null;
  deletedAt?: Date | string | null;
  createdAt?: Date | string;
}

/** Epoch ms of a date-only value (`YYYY-MM-DD` read as UTC midnight). */
function dateValue(value: Date | string): number {
  if (value instanceof Date) return value.getTime();
  return Date.parse(value.length === 10 ? `${value}T00:00:00.000Z` : value);
}

/** True when the file counts anywhere: approved and not soft-deleted. */
export function isCountingDocument(file: DocumentFileLike): boolean {
  return file.status === 'approved' && isBlank(file.deletedAt);
}

/**
 * The "effective" file among the files of ONE (entity, category) pair — the
 * approved, live file with the latest `expiresAt` (docs/30 §3 row 4). Approved
 * files without a date rank last; ties (same date, or no dates at all) go to
 * the newest upload when `createdAt` is known. `null` when no approved live
 * file exists — the document is missing.
 */
export function effectiveDocument<T extends DocumentFileLike>(
  files: readonly T[],
): T | null {
  let best: T | null = null;
  for (const file of files) {
    if (!isCountingDocument(file)) continue;
    if (best === null || ranksAbove(file, best)) best = file;
  }
  return best;
}

function ranksAbove(a: DocumentFileLike, b: DocumentFileLike): boolean {
  const ae = a.expiresAt === null ? null : dateValue(a.expiresAt);
  const be = b.expiresAt === null ? null : dateValue(b.expiresAt);
  if (ae !== be) {
    if (ae === null) return false;
    if (be === null) return true;
    return ae > be;
  }
  const ac = a.createdAt === undefined ? 0 : dateValue(a.createdAt);
  const bc = b.createdAt === undefined ? 0 : dateValue(b.createdAt);
  return ac > bc;
}

/**
 * Alert severity of one file's expiry (`DOCUMENT_ALERT_THRESHOLDS`, Europe/Warsaw
 * calendar days), for `approved` files only — `pending` / `rejected` files and
 * files without a date never signal (docs/30 §3 row 3). `null` also when the
 * date is further out than the outer window.
 */
export function documentExpirySeverity(
  file: Pick<DocumentFileLike, 'status' | 'expiresAt'>,
  now: Date = new Date(),
): DocumentAlertSeverity | null {
  if (file.status !== 'approved' || file.expiresAt === null) return null;
  return severityForExpiry(new Date(dateValue(file.expiresAt)), now);
}

// ─── Carrier company registry (docs/30 §3 row 5, docs/40) ─

/**
 * The company-registry kinds of a carrier — mirror of the Prisma
 * `enum CarrierRegistryKind`, in its DB order: CEIDG (sole trader / civil
 * partnership), KRS (commercial company) and, since 2026-11-25 (docs/40), a
 * `foreign` register (a company registered outside Poland, e.g. the German
 * Handelsregister — described by `Carrier.registryCountry` /
 * `registryDetails`). Exactly one per carrier. The proof is a carrier
 * attachment of the category with the SAME name — the `satisfies` below pins
 * «category = kind». `CarrierRegistryKindSchema` (schemas/carriers) is built
 * from this list. Code that branches per kind uses a
 * `Record<CarrierRegistryKind, …>`, never a two-way ternary, so a new kind
 * breaks the typecheck instead of falling into an `else`.
 */
export const CARRIER_REGISTRY_KINDS = [
  'ceidg',
  'krs',
  'foreign',
] as const satisfies readonly DocumentCategoryOf<'carrier'>[];

/** One of {@link CARRIER_REGISTRY_KINDS} (the public alias `CarrierRegistryKind` lives in schemas/carriers). */
type RegistryKind = (typeof CARRIER_REGISTRY_KINDS)[number];

/**
 * `true` when a carrier attachment category is a company-registry document
 * (`ceidg` / `krs` / `foreign`) — such a file must match
 * `Carrier.registryKind`. Takes any string (a DB row, a form value).
 */
export function isRegistryCategory(category: string): category is RegistryKind {
  return (CARRIER_REGISTRY_KINDS as readonly string[]).includes(category);
}

// ─── Carrier mandatory company documents ─────────────────

/**
 * One missing mandatory company document of a carrier (docs/14 §18.3,
 * docs/30 §3 row 7):
 * - `insurance`             — no approved OCP file;
 * - `registry_unset`        — `Carrier.registryKind` is not chosen yet;
 * - `registry_ceidg` / `registry_krs` / `registry_foreign` — kind chosen, no
 *   approved file of it (`registry_foreign` since 2026-11-25, docs/40);
 * - `cabotage_de_insurance` — `cabotageDe` is on and no approved file.
 */
export const CARRIER_MISSING_DOCUMENTS = [
  'insurance',
  'registry_unset',
  'registry_ceidg',
  'registry_krs',
  'registry_foreign',
  'cabotage_de_insurance',
] as const;
export type CarrierMissingDocument = (typeof CARRIER_MISSING_DOCUMENTS)[number];

/** The missing-document code of each chosen registry kind without its file. */
const REGISTRY_MISSING_DOCUMENT: {
  readonly [K in RegistryKind]: `registry_${K}` & CarrierMissingDocument;
} = {
  ceidg: 'registry_ceidg',
  krs: 'registry_krs',
  foreign: 'registry_foreign',
};

/** Input of {@link missingCarrierDocuments}: the carrier flags + its files. */
export interface CarrierDocumentsState {
  registryKind: RegistryKind | null;
  cabotageDe: boolean;
  files: ReadonlyArray<
    DocumentFileLike & { category: DocumentCategoryOf<'carrier'> }
  >;
}

/**
 * The carrier's missing mandatory company documents, in the fixed order of
 * {@link CARRIER_MISSING_DOCUMENTS}. Only approved, live files count — a
 * pending OCP does not close «Brak» (docs/14 §18.0 D4). Expiry plays no part
 * here (an expired approved OCP is an alert, not a missing document).
 */
export function missingCarrierDocuments(
  state: CarrierDocumentsState,
): CarrierMissingDocument[] {
  const has = (category: DocumentCategoryOf<'carrier'>): boolean =>
    effectiveDocument(state.files.filter((f) => f.category === category)) !==
    null;
  const missing: CarrierMissingDocument[] = [];
  if (!has('insurance')) missing.push('insurance');
  if (state.registryKind === null) {
    missing.push('registry_unset');
  } else if (!has(state.registryKind)) {
    missing.push(REGISTRY_MISSING_DOCUMENT[state.registryKind]);
  }
  if (state.cabotageDe && !has('cabotage_de_insurance')) {
    missing.push('cabotage_de_insurance');
  }
  return missing;
}
