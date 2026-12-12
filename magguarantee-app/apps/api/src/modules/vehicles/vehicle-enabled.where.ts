/**
 * «Włączone auta» (docs/31 §2, §3 п. 3, 23) as a Prisma `where` NARROWING:
 * the vehicle is switched on and not soft-deleted, its carrier is not
 * soft-deleted and `aktywny` (`Carrier.user.active` — the flag the carrier
 * screens show as «aktywny»).
 *
 * The SQL only keeps the reads small. The rule itself is applied again in
 * TypeScript by the pure Kontrola aggregator (`computeKontrola`, shared), so
 * it does not live only here. Used by the Kontrola loader
 * (`opiekun/kontrola.repository.ts`) and by `GET /vehicles` when a Kontrola
 * drill-down filter (`inRoute` / `gps` / `agreement`) is present — the two
 * reads must select the same vehicles for a comparison cell and its list to
 * agree.
 *
 * Nested relation filters are not touched by the soft-delete extension, so
 * `carrier.deletedAt: null` is explicit; the vehicle's own `deletedAt: null` is
 * explicit too (the extension would add it on a top-level read anyway).
 */
export const ENABLED_CARRIER_WHERE = {
  deletedAt: null,
  user: { active: true },
} as const;

/** See {@link ENABLED_CARRIER_WHERE}. */
export const ENABLED_VEHICLE_WHERE = {
  active: true,
  deletedAt: null,
  carrier: ENABLED_CARRIER_WHERE,
} as const;
