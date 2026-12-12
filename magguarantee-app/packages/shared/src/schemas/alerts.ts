// Document-expiry alerts — DTO contracts for `GET /api/v1/alerts`.
//
// A single read-only endpoint returns every expiring/expired document the
// caller is allowed to see, pre-grouped by category (carrier / vehicle /
// trailer / driver) and pre-classified into severity buckets
// (`DOCUMENT_ALERT_THRESHOLDS`). Sources (docs/30 §3 rows 1, 3, 4, 12): the
// EFFECTIVE file (approved, live, latest `expiresAt`) of every dated category
// (rule ≠ `none`) of the attachment tables — carrier `cabotage_de_insurance`
// only while `Carrier.cabotageDe`; no vehicle document since 2026-11-12 (umowa
// GPS / porozumienie have no date), no trailer document since 2026-11-23
// (certyfikat XL has no date; `Trailer.certXlValid` «nieważny» never alerts)
// — plus the two entity fields
// `Vehicle.fuelCardExpiry` and `Driver.licenseExpiry`. The same thresholds
// drive the daily `document-expiry-alert` email digest (docs/16).
//
// Role gating (enforced in `AlertsService`, mirrored on the controller):
//   - admin   → every active entity's documents;
//   - opiekun → only documents of carriers they supervise
//               (`Carrier.opiekunId === user.sub`);
//   - any other role → 403.

import { z } from 'zod';

import { UuidSchema, IsoDateSchema } from './common';

/** Severity buckets — must match `DocumentAlertSeverity` in the domain layer. */
export const AlertSeveritySchema = z.enum([
  'expired',
  'critical',
  'warning',
  'upcoming',
]);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

/** Zone the alert belongs to — drives the grouped sections on the page. */
export const AlertCategorySchema = z.enum([
  'carrier',
  'vehicle',
  'trailer',
  'driver',
]);
export type AlertCategory = z.infer<typeof AlertCategorySchema>;

/**
 * Stable machine identifier for the specific document type. Lets the web map
 * to a localized label and (optionally) a deep-link target without parsing the
 * subject string.
 *
 * File-backed documents are `<kind>.<category>` — one per dated category of
 * `DOCUMENT_EXPIRY_RULE` (rule ≠ `none`; CEIDG / KRS have no date). The two
 * entity-field documents keep their pre-2026-10-29 ids. The former
 * `carrier_insurance` / `carrier_license` (Carrier columns) are gone — those
 * dates live on the files now (`carrier.insurance` / `carrier.license`).
 * `vehicle.gps` / `vehicle.agreement` are gone since 2026-11-12 — umowa GPS
 * and porozumienie have no expiry (`DOCUMENT_EXPIRY_RULE.vehicle` = `none`);
 * the fuel card (`vehicle_fuel_card`) is the only vehicle alert.
 * `trailer.cert_xl` is gone since 2026-11-23 — certyfikat XL has no expiry
 * (`DOCUMENT_EXPIRY_RULE.trailer` = `none`); no trailer alert is left (the
 * `trailer` category stays in {@link AlertCategorySchema}, it just stays empty).
 */
export const AlertDocTypeSchema = z.enum([
  'carrier.insurance', // ubezpieczenie OCP
  'carrier.license', // licencja transportowa
  'carrier.kreptd', // wypis KREPTD
  'carrier.cabotage_de_insurance', // ubezpieczenie kabotażowe DE (while cabotageDe)
  'carrier.other', // inne (date optional)
  'driver.adr', // świadectwo ADR kierowcy
  'vehicle_fuel_card', // Vehicle.fuelCardExpiry — karta paliwowa
  'driver_license', // Driver.licenseExpiry   — prawo jazdy
]);
export type AlertDocType = z.infer<typeof AlertDocTypeSchema>;

/** Which entity table the alert's `entityId` points at (for deep-linking). */
export const AlertEntityKindSchema = z.enum([
  'carrier',
  'vehicle',
  'trailer',
  'driver',
]);
export type AlertEntityKind = z.infer<typeof AlertEntityKindSchema>;

/** One expiring/expired document. */
export const AlertItemSchema = z.object({
  /** Synthetic stable id: `${docType}:${entityId}`. Unique per (doc, entity). */
  id: z.string(),
  docType: AlertDocTypeSchema,
  category: AlertCategorySchema,
  severity: AlertSeveritySchema,
  /** Whole calendar days to expiry (Europe/Warsaw). <0 past, 0 today, >0 ahead. */
  daysToExpiry: z.number().int(),
  /** The document's expiry date (`YYYY-MM-DD`). */
  expiryDate: IsoDateSchema,
  /** Primary label of the thing that owns the document (plate / driver / firm). */
  entityLabel: z.string(),
  /**
   * 2026-11-05 (docs/32) — `Vehicle.sideNumber` of a VEHICLE alert (`entityKind
   * === 'vehicle'`, `entityLabel` is then the plate); `null` when unset and
   * ALWAYS `null` for carrier / trailer / driver alerts. The web renders the
   * vehicle with `formatVehicleLabel({ plateNumber: entityLabel, sideNumber })`.
   * Sorting stays on `entityLabel` (the plate).
   */
  entitySideNumber: z.string().nullable(),
  /** Entity the document hangs off — for a deep-link to its edit page. */
  entityKind: AlertEntityKindSchema,
  entityId: UuidSchema,
  /** Owning carrier — always present so the web can show context + scope link. */
  carrierId: UuidSchema,
  carrierName: z.string().nullable(),
  /**
   * The effective file the alert is about (download / deep-link into the
   * «Dokumenty» tab); `null` for the two entity-field alerts
   * (`vehicle_fuel_card`, `driver_license`).
   */
  attachmentId: UuidSchema.nullable(),
});
export type AlertItem = z.infer<typeof AlertItemSchema>;

/** Per-category section (carrier / vehicle / trailer / driver). */
export const AlertGroupSchema = z.object({
  category: AlertCategorySchema,
  total: z.number().int().nonnegative(),
  items: z.array(AlertItemSchema),
});
export type AlertGroup = z.infer<typeof AlertGroupSchema>;

/** Per-severity counts across ALL groups — backs the summary tiles + nav badge. */
export const AlertTotalsSchema = z.object({
  expired: z.number().int().nonnegative(),
  critical: z.number().int().nonnegative(),
  warning: z.number().int().nonnegative(),
  upcoming: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type AlertTotals = z.infer<typeof AlertTotalsSchema>;

export const AlertsMetaSchema = z.object({
  /** Outer window in days (documents beyond it are not surfaced). */
  warnDays: z.number().int().positive(),
  totals: AlertTotalsSchema,
});
export type AlertsMeta = z.infer<typeof AlertsMetaSchema>;

/** Full `GET /alerts` response. */
export const AlertsResponseSchema = z.object({
  meta: AlertsMetaSchema,
  groups: z.array(AlertGroupSchema),
});
export type AlertsResponse = z.infer<typeof AlertsResponseSchema>;
