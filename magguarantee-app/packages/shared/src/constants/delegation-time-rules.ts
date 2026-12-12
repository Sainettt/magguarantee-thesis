// Porozumienie time rules — the two `app_config` rows of docs/33 §4.9
// (2026-11-06).
//
// Inserted by migration `20261106120000_delegation_time_rules` (ON CONFLICT DO
// NOTHING) and mirrored in `prisma/seed-data.ts`. NOT on the admin screen
// «Ustawienia» — a change is an SQL `UPDATE` (docs/33 §4.9). The api falls back
// to the defaults below when a row is missing or its value is not a
// non-negative integer (the convention of the other AppConfig thresholds).
//
// The pure rules that consume them live in `domain/delegation-time-rules.ts`
// (`isLateNotice`, `isStaleZgloszony`). The break / watchdog window is NOT
// here: it is the env `GUARANTEE_DEADLINE_WORKING_DAYS` (docs/33 decision 22).

/** `app_config.key` of each threshold. */
export const DELEGATION_TIME_RULES_CONFIG_KEYS = {
  /**
   * §4.5 — minimum notice, real hours: a wyjazd reported less than this before
   * its planned departure is `lateNotice` (snapshot at creation) and cannot
   * back a wniosek.
   */
  minNoticeHours: 'delegation_min_notice_hours',
  /**
   * §4.1 — Polish working days a `zgloszony` may hang after its planned
   * departure day before the cron cancels it (`auto_stale`).
   */
  staleGraceWorkingDays: 'delegation_stale_grace_working_days',
} as const;

/** The two thresholds, parsed. */
export interface DelegationTimeRulesConfig {
  minNoticeHours: number;
  staleGraceWorkingDays: number;
}

/** Defaults — the migration / seed values (docs/33 §4.9). */
export const DELEGATION_TIME_RULES_DEFAULTS: Readonly<DelegationTimeRulesConfig> =
  Object.freeze({
    minNoticeHours: 48,
    staleGraceWorkingDays: 1,
  });
