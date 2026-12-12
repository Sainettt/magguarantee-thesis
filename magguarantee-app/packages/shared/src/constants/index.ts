// Constants barrel.
//
// Domain-level lookups that are NOT Zod schemas — countries, fixed lists,
// numeric thresholds. Schemas stay in `../schemas/`; this folder is for the
// raw values both api and web consume.

export * from './eu-vat-countries';
export * from './eu-postal-codes';
// Soft-UI-hint rulesets (web masked inputs only) — NEVER wired into any Zod
// schema, unlike eu-postal-codes. See docs/14 §6.1.2 / §6.1.6.
export * from './eu-phone-rules';
export * from './eu-id-document-rules';
// Kontrola thresholds (app_config keys + defaults, docs/31 §4.4).
export * from './kontrola';
// Porozumienie time rules (app_config keys + defaults, docs/33 §4.9).
export * from './delegation-time-rules';
// «Tryb uzupełniania danych» — the two app_config keys of the switch (docs/37 §4.1).
export * from './data-fill-mode';
// Live updates over SSE — topics, event names, tab id header (docs/35 §4.3).
export * from './live';
// UI languages — SUPPORTED_LOCALES / DEFAULT_LOCALE (Web Push texts, BugBot).
export * from './locale';
