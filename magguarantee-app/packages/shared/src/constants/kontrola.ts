// Kontrola thresholds — the four `app_config` rows of docs/31 §4.4 (2026-11-04).
//
// System-wide, tuned by an admin (docs/31 §3 п. 27, screen «Ustawienia» —
// stages 6–7; `GET` / `PUT /settings/kontrola`). Inserted by migration
// `20261104120000_kontrola_stage1_daily_km_explanation_app_config` (ON CONFLICT
// DO NOTHING) and mirrored in `prisma/seed-data.ts`. The api reads them through
// `KontrolaConfigService` (`apps/api/src/modules/kontrola-config`), falling back
// to the defaults below when a row is missing or its value does not parse.

/** `app_config.key` of each threshold. */
export const KONTROLA_CONFIG_KEYS = {
  /** A1 «Obsadzenie», % — below it the tile alarms. */
  obsadzenieMinPct: 'kontrola_obsadzenie_min_pct',
  /** A2 «Auta z GPS», % — below it the tile alarms. */
  gpsMinPct: 'kontrola_gps_min_pct',
  /** A4 / A5 «Postój > N dni», calendar days (Europe/Warsaw). */
  postojDays: 'kontrola_postoj_days',
  /** km-board «dzień poniżej progu» (§5.2), A6, the planista e-mail — km. */
  kmLowThreshold: 'km_low_threshold',
} as const;

/** The four thresholds, parsed. */
export interface KontrolaThresholds {
  obsadzenieMinPct: number;
  gpsMinPct: number;
  postojDays: number;
  kmLowThreshold: number;
}

/** Defaults — the migration / seed values (docs/31 §4.4). */
export const KONTROLA_DEFAULTS: Readonly<KontrolaThresholds> = Object.freeze({
  obsadzenieMinPct: 70,
  gpsMinPct: 100,
  postojDays: 7,
  kmLowThreshold: 500,
});

/**
 * Allowed range of each threshold on the admin screen «Ustawienia»
 * (`PUT /settings/kontrola`, docs/31 §3 п. 27; docs/14 §20.10): integers,
 * inclusive bounds. The Zod schema `UpdateKontrolaSettingsSchema` is built from
 * these, and the web shows them in «Wartość od {min} do {max}». A value outside
 * them can still sit in `app_config` (set by SQL) — the reader accepts any
 * non-negative integer; only the API write is bounded.
 */
export const KONTROLA_RANGES: Readonly<
  Record<keyof KontrolaThresholds, Readonly<{ min: number; max: number }>>
> = Object.freeze({
  obsadzenieMinPct: Object.freeze({ min: 1, max: 100 }),
  gpsMinPct: Object.freeze({ min: 1, max: 100 }),
  postojDays: Object.freeze({ min: 1, max: 60 }),
  kmLowThreshold: Object.freeze({ min: 1, max: 2000 }),
});

/**
 * The value of the Kontrola filters `planista` / `opiekun`
 * (`GET /opiekun/kontrola?planista=none`) that selects the «Bez planisty» /
 * «Bez opiekuna» bucket (`Vehicle.plannerId` / the carrier's opiekun absent)
 * instead of one person (docs/14 §20.3).
 */
export const KONTROLA_FILTER_NONE = 'none' as const;
