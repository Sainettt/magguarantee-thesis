// Schemas namespace re-export hub.
//
// Add new domains here as they ship — one file per domain:
//   ./auth.ts          — login/verify/refresh contracts (Phase 1)
//   ./common.ts        — shared primitives (UUIDs, dates, pagination)
//   ./users.ts         — admin user CRUD (Wave 3)
//   ./carriers.ts      — carriers (Wave 3)
//   ./vehicles.ts      — vehicles (Wave 3)
//   ./drivers.ts       — drivers (Wave 3)
//   ./trailers.ts      — trailers (Wave 3)
//   ./trailer-types.ts — trailer-type lookup CRUD (Wave 3)
//   ./lookups.ts       — read-only people pickers (Wave 3)
//   ./integrations/    — VIES / Biała Lista / GPS / BugBot (Wave 4)
//   ./claims.ts        — Phase 3 — claims (wnioski) submit/preview/reklamacja
//   ./delegations.ts   — Phase 3 — delegations submit/cancel
//   ./planner-transfers.ts — docs/29 — vehicle planner transfer + history
//   ./fleet.ts         — Phase 3 — fleet aggregates (GET /fleet/my)
//   ./sso.ts           — Google SSO stanowisko → role mapping (docs/24)
//
// Convention: per-file we export the request schema, the response schema,
// and inferred types alongside (DTOs). Both api and web import from
// `@magguarantee/shared` (which re-exports this folder).

export * from './common';
export * from './auth';
export * from './users';
export * from './carriers';
export * from './vehicles';
// docs/34 — «Importuj z Frame»: the km board file import (preview / import).
export * from './daily-km-import';
// docs/31 §6 — the GPS device registry «Urządzenia GPS» (+ the vehicle `gpsDevice` block).
export * from './gps-devices';
export * from './drivers';
export * from './trailers';
export * from './trailer-types';
// Phase 11 — teams (admin CRUD + /lookups/teams); company-wide since 2026-11-12.
export * from './teams';
export * from './lookups';
export * from './integrations';
export * from './claims';
export * from './delegations';
// docs/29 — vehicle planner transfer (request → approval) + planista history.
export * from './planner-transfers';
export * from './fleet';
// Google SSO — admin mapping of MAGSpace stanowiska onto MAGGuarantee roles.
export * from './sso';
// Guarantee Watchdog — compliance board + episode archive (plan §5).
export * from './guarantee-watchdog';
// Phase 5 — opiekun-scoped surface (carriers sidebar).
export * from './opiekun';
// docs/31 §4 — Kontrola (GET /opiekun/kontrola) + admin «Ustawienia» (/settings/kontrola).
export * from './kontrola';
// docs/37 — «Tryb uzupełniania danych»: /settings/data-fill-mode, /data-fill-mode
// and the relaxed create bodies of the four create forms.
export * from './data-fill-mode';
export * from './alerts';
// docs/30 — per-file document fields + PATCH expiry body (all four kinds).
export * from './documents';
// docs/30 stage 4 — the document verification queue (approve / reject).
export * from './document-verification';
// Phase 4.5 — admin ops (limits / audit / diagnostics).
export * from './limits';
export * from './audit';
export * from './diagnostics';
// docs/35 stage 5 — Web Push (subscriptions, config, test, SW payload).
export * from './push';
