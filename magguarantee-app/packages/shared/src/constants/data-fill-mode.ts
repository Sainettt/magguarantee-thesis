// «Tryb uzupełniania danych» — the two `app_config` rows of docs/37 §4.1
// (2026-11-19).
//
// No migration and no seed row: a missing row reads as «disabled» (the strict
// create validation). Written only by `PUT /settings/data-fill-mode` (admin,
// Ustawienia); read on every create by the api (`isDataFillModeActive`, the
// lazy auto-off — no cron).

/** `app_config.key` of each part of the switch. */
export const DATA_FILL_MODE_CONFIG_KEYS = {
  /** `'true'` / `'false'`; a missing row or any other value = disabled. */
  enabled: 'data_fill_mode_enabled',
  /**
   * The last day the mode is on, `YYYY-MM-DD` (inclusive, Europe/Warsaw), or
   * `''` / no row = no end date. Cleared when the mode is switched off.
   */
  until: 'data_fill_mode_until',
} as const;
