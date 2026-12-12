// Domain logic — pure TypeScript helpers shared between API and web.
//
// Convention: one file per cohesive domain concern. Nothing in this folder
// imports from Nest, Next, Prisma, or any runtime that ties us to a single
// app — keep these functions trivially testable in isolation.

export * from './eu-calendar';
// ISO 8601 week helpers (km limits are per ISO week since 2026-10-29). The
// day-number core in `./civil-date` stays internal — not re-exported.
export * from './iso-week';
export * from './km-calc';
// Dzień gwarancyjny / dzień poniżej progu on the km-board (docs/31 §2, §5.2).
export * from './guarantee-day';
// Fractional daily km — validation, 0.1 rounding of sums, the default-idle
// Sunday display rule (docs/34 decisions 3, 10, 21).
export * from './daily-km';
export * from './claim-settlement';
export * from './claim-submission-rules';
export * from './reklamacja-rules';
export * from './polish-calendar';
export * from './business-date';
export * from './auth-threshold';
export * from './approver-confirmation';
export * from './guarantee-watchdog';
export * from './vehicle-status';
export * from './document-alerts';
export * from './document-expiry';
// «Na porozumieniu» — flag + approved live porozumienie scan (docs/31 §2, §4.5).
export * from './agreement-effective';
// «Auto z GPS» — device number + approved umowa GPS (docs/31 §3 п. 18).
export * from './gps-effective';
// Kontrola opiekuna — the pure aggregator of GET /opiekun/kontrola (docs/31 §4).
export * from './kontrola';
// Vehicle identity label — side number first, plate second (docs/32).
export * from './vehicle-label';
// Carrier picker label (firma → nazwa → login) and its Polish order (docs/41 §4.3).
export * from './carrier-label';
// Plate / GPS device number comparison key — no case, no spaces (docs/34 decision 2).
export * from './fleet-number';
// Porozumienie time rules of a wyjazd — stale zgloszony, 48 h notice, break
// deadline, watchdog silence (docs/33 §4.1, §4.3–4.5).
export * from './delegation-time-rules';
// The vehicle's team follows its planista's ACTIVE team (Teams T2, 2026-11-13).
export * from './vehicle-team';
// «Do uzupełnienia» — pendable-field catalogue, clearing rule, placeholder
// e-mail of the carrier import (docs/36 §3.1).
export * from './pending-fields';
// Driver `firstname.lastname` login slug — shared by the api and the carrier
// import (docs/36 decision 15 step 4).
export * from './login-slug';
// «Tryb uzupełniania danych» — optional create keys, marks + placeholders of a
// fill-mode create, the lazy auto-off (docs/37 §4).
export * from './data-fill-mode';
// Pasy / maty / belki: target 3, a ticked box saves with ≥ 1, the shortfall
// is shown, not blocked (customer decision 2026-11-19).
export * from './trailer-securing';
// «Certyfikat XL» naczepy: Brak / Jest, ważny / Jest, nieważny — the
// (`certXl`, `certXlValid`) pair rule and its 422 codes (2026-11-23).
export * from './trailer-cert-xl';
// «Pola przewoźnika» — fields only the carrier fills in (trailer mats; admin
// may correct them), the «Uzupełnij maty» hint (docs/38).
export * from './carrier-owned-fields';
