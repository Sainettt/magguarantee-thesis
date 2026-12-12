// «Na porozumieniu» — the ONE predicate for "this vehicle is on a guarantee
// agreement" (docs/31 §2 «Na porozumieniu», §3 п. 4, 25, 26, §4.5).
//
// A vehicle is «na porozumieniu» when BOTH hold:
//   - the flag `Vehicle.agreement === true` (NULL is false), and
//   - a LIVE (not soft-deleted) attachment of category `agreement` (the
//     porozumienie scan) COUNTS — `isCountingDocument`: status `approved`
//     (docs/30 §3 row 3).
// A `pending` or `rejected` scan never counts, nor does a deleted one. An
// approved scan that has EXPIRED still counts (docs/31 §3 п. 26): expiry is an
// alert of the documents module, not a missing document.
//
// Users: the Guarantee Watchdog scope (cron + live board), the derived vehicle
// flags `agreementScanMissing` / `fuelCardBlocked`, and later (docs/31 stages
// 6–7) the Kontrola counters and the `GET /vehicles?agreement=` filter. Do not
// restate the rule anywhere else — call these functions.
//
// The former watchdog anchor `effectiveAgreementSince` (the day a never-departed
// vehicle went «na porozumieniu») was removed on 2026-11-12: every idle clock
// now starts at the vehicle's first zjechał.
//
// Pure TypeScript: no Prisma, no Nest, no clock reads.

import {
  effectiveDocument,
  type DocumentCategoryOf,
  type DocumentFileLike,
} from './document-expiry';

/** The vehicle attachment category of the porozumienie scan. */
export const AGREEMENT_SCAN_CATEGORY =
  'agreement' as const satisfies DocumentCategoryOf<'vehicle'>;

/**
 * One vehicle attachment as the predicate needs it. Rows of any vehicle
 * category may be passed — only `agreement` ones are looked at. `deletedAt` is
 * optional (repository reads that already filter live rows may omit it).
 */
export interface AgreementScanLike extends DocumentFileLike {
  category: DocumentCategoryOf<'vehicle'>;
}

/** Input of {@link isAgreementEffective}. */
export interface AgreementEffectiveInput {
  /** `Vehicle.agreement` — `Boolean?`, NULL counts as false. */
  agreement: boolean | null;
  attachments: ReadonlyArray<AgreementScanLike>;
}

/**
 * The porozumienie scan that makes the vehicle «na porozumieniu»: among the
 * `agreement` attachments, the one `effectiveDocument` picks (approved, live,
 * latest `expiresAt`, ties to the newest upload). `null` when none counts.
 */
export function effectiveAgreementScan<T extends AgreementScanLike>(
  attachments: ReadonlyArray<T>,
): T | null {
  return effectiveDocument(
    attachments.filter((a) => a.category === AGREEMENT_SCAN_CATEGORY),
  );
}

/**
 * `true` iff the vehicle is «na porozumieniu»: `agreement === true` AND a live,
 * approved porozumienie scan exists (expired or not). `pending` / `rejected` /
 * deleted scans never count.
 */
export function isAgreementEffective(input: AgreementEffectiveInput): boolean {
  return (
    input.agreement === true &&
    effectiveAgreementScan(input.attachments) !== null
  );
}
