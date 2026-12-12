// Vehicle lifecycle status — pure live-state computation for the
// delegation-driven fleet lifecycle (Vehicle-status rework, Step A).
//
// A LIVE vehicle's lifecycle status is derived at READ time (there is NO stored
// status column). It answers "is this truck working, idle, or overdue for
// removal?" from three inputs the caller has already resolved:
//   - `active`             — `Vehicle.active` (manual deactivation switch),
//   - `hasActiveDelegation`— a non-terminal delegation exists
//                            (status ∈ {zgloszony, gotowy, w_trasie}),
//   - `lastReturnAt`       — the latest zjechał `actualReturnAt`, or `null`.
//
// The idle clock starts at the FIRST return, never earlier (2026-11-12): a
// truck that has not completed a wyjazd yet is `bez_wyjazdu` and carries no
// day count — during the gradual rollout carriers add trucks long before they
// drive, and the creation date made them «stojące» / «do usunięcia» for no
// fault of anyone. `Vehicle.createdAt` is no longer an anchor.
//
// Pure TypeScript, side-effect free, schema-agnostic: NO Prisma, no Nest, no
// Next, no clock reads — every date is passed in (mirrors the sibling
// `guarantee-watchdog.ts` contract). The API fleet aggregates and the web fleet
// badges bundle the same code so the day-count / bucketing never drifts.
//
// Calendar-day convention: `daysSinceReturn` is CALENDAR days in Europe/Warsaw
// (NOT working days — unlike the watchdog). The anchor and `today` are both
// reduced to a calendar date at UTC midnight before differencing via
// `calendarDaysBetween`, so time-of-day / DST / UTC offset never shift the
// count. `today` is expected as `startOfBusinessTodayUtc()` (Warsaw-date UTC
// midnight); `lastReturnAt` is `Delegation.actualReturnAt`, a Warsaw
// WALL-CLOCK LABELLED UTC (docs/19 #16), reduced by its raw date part
// (`startOfWallClockDayUtc`) — the Warsaw reduction counted a return typed at
// 23:00–23:59 CET / 22:00–23:59 CEST as the next day and left `daysSinceReturn`
// one short (UWAGI #26, fixed 2026-10-27). The reduced day is what `anchorAt`
// reports.

import { calendarDaysBetween, startOfWallClockDayUtc } from './business-date';

// ─── Public types ────────────────────────────────────────

/**
 * Live lifecycle status for one vehicle (delegation-driven model):
 *
 *   - `wylaczona`    — `active=false` (manually deactivated). Orthogonal to the
 *                      idle clock — a deactivated truck is off the board and
 *                      carries no day count.
 *   - `aktywna`      — `active=true` AND a non-terminal delegation exists; the
 *                      truck is working right now, so the idle clock is silenced
 *                      (mirror of the watchdog's `ok_active` null-contract).
 *   - `bez_wyjazdu`  — active, no active delegation and NO zjechał yet: the
 *                      truck has not completed its first wyjazd, so no idle
 *                      clock runs (2026-11-12).
 *   - `stojaca`      — active, no active delegation, idle 0–14 calendar days.
 *   - `nieaktywna`   — …idle 15–28 calendar days.
 *   - `do_usuniecia` — …idle ≥29 calendar days (overdue for removal review).
 */
export type VehicleLifecycleStatus =
  | 'wylaczona'
  | 'aktywna'
  | 'bez_wyjazdu'
  | 'stojaca'
  | 'nieaktywna'
  | 'do_usuniecia';

/**
 * Where the idle anchor came from when the clock is running — always the last
 * zjechał since 2026-11-12 (the creation fallback `'created'` is gone).
 */
export type VehicleLifecycleAnchorSource = 'zjechal';

/** Resolved inputs for one vehicle. */
export interface VehicleLifecycleInput {
  /** "Today" as a Warsaw calendar date, UTC midnight (`startOfBusinessTodayUtc()`). */
  readonly today: Date;
  /** `Vehicle.active` — the manual on/off switch. */
  readonly active: boolean;
  /** True while a zgloszony/gotowy/w_trasie delegation exists (anulowany/zjechał excluded). */
  readonly hasActiveDelegation: boolean;
  /**
   * `actualReturnAt` of the latest zjechał delegation — a Warsaw wall-clock
   * LABELLED UTC (docs/19 #16), or `null` if the vehicle never returned
   * (→ `bez_wyjazdu`, no idle clock).
   */
  readonly lastReturnAt: Date | null;
}

/**
 * Live lifecycle result. Anchor-related fields are `null` exactly when the
 * status carries no running idle clock:
 *   - `wylaczona` → all `null` (deactivated, clock excluded).
 *   - `aktywna`   → all `null` (clock deliberately silenced by an active
 *                   delegation — a stale count would mislead the board, so we
 *                   do NOT report it; mirror of the watchdog contract).
 *   - `bez_wyjazdu` → all `null` (no zjechał yet — the clock has not started).
 *   - `stojaca` / `nieaktywna` / `do_usuniecia` → all populated.
 */
export interface VehicleLifecycleResult {
  readonly status: VehicleLifecycleStatus;
  /** Calendar days since the anchor (clamped ≥0), or `null` when no clock runs. */
  readonly daysSinceReturn: number | null;
  /**
   * The idle-clock anchor as its calendar day at UTC midnight — the day
   * `daysSinceReturn` counts from (the wall-clock date of the last return) —
   * or `null` when no clock runs.
   */
  readonly anchorAt: Date | null;
  /** Which input produced the anchor, or `null` when no clock runs. */
  readonly anchorSource: VehicleLifecycleAnchorSource | null;
}

// ─── Constants ───────────────────────────────────────────

/**
 * Upper bound (inclusive) of the `stojaca` bucket, in calendar days since the
 * anchor. `daysSinceReturn <= 14` ⇒ `stojaca`.
 */
export const VEHICLE_STOJACA_MAX_DAYS = 14;

/**
 * Upper bound (inclusive) of the `nieaktywna` bucket, in calendar days.
 * `15 <= daysSinceReturn <= 28` ⇒ `nieaktywna`; `daysSinceReturn > 28`
 * (i.e. ≥29) ⇒ `do_usuniecia`.
 */
export const VEHICLE_NIEAKTYWNA_MAX_DAYS = 28;

// ─── Public API ──────────────────────────────────────────

/**
 * Classify one vehicle's live lifecycle status (delegation-driven model).
 *
 * Decision order (short-circuits top to bottom):
 *   1. `!active` → `wylaczona`, all anchor fields `null`. The manual switch
 *      wins over everything and takes the truck off the idle clock.
 *   2. `hasActiveDelegation` → `aktywna`, all anchor fields `null`. An active
 *      delegation silences the clock (see the contract note on the result).
 *   3. `lastReturnAt === null` → `bez_wyjazdu`, all anchor fields `null`: the
 *      truck has not completed its first wyjazd, the clock has not started.
 *   4. Otherwise the idle clock runs from the last return
 *      (`anchorSource` `'zjechal'`);
 *      `daysSinceReturn = max(0, calendarDaysBetween(anchorAt, today))`, where
 *      `anchorAt` (reported as is) is the raw date part of the wall-clock
 *      `lastReturnAt` at UTC midnight (clamped so a future-dated anchor can't
 *      go negative);
 *      bucketed by {@link VEHICLE_STOJACA_MAX_DAYS} /
 *      {@link VEHICLE_NIEAKTYWNA_MAX_DAYS}.
 */
export function computeVehicleLifecycleStatus(
  input: VehicleLifecycleInput,
): VehicleLifecycleResult {
  const { today, active, hasActiveDelegation, lastReturnAt } = input;

  if (!active) {
    return {
      status: 'wylaczona',
      daysSinceReturn: null,
      anchorAt: null,
      anchorSource: null,
    };
  }

  if (hasActiveDelegation) {
    return {
      status: 'aktywna',
      daysSinceReturn: null,
      anchorAt: null,
      anchorSource: null,
    };
  }

  if (lastReturnAt === null) {
    return {
      status: 'bez_wyjazdu',
      daysSinceReturn: null,
      anchorAt: null,
      anchorSource: null,
    };
  }

  // FUTURE (anti-abuse): once same-`(carrierId, plateNumber)` re-add is
  // permitted (the planned "no re-add for 3 months after admin deletion" rule),
  // the caller MUST resolve `lastReturnAt` across the soft-deleted tombstone
  // predecessors of the same `(carrierId, plateNumber)` BEFORE calling this — a
  // delete+recreate must not reset the idle clock to `bez_wyjazdu`. Today the
  // DB `@@unique([carrierId, plateNumber])` blocks recreate, so a row-level
  // anchor (this vehicle's own last zjechał) is observably equivalent.
  const anchorSource: VehicleLifecycleAnchorSource = 'zjechal';
  // The wall-clock return keeps its raw date (header note), landing on UTC
  // midnight, which `calendarDaysBetween` maps to itself.
  const anchorAt = startOfWallClockDayUtc(lastReturnAt);
  const daysSinceReturn = Math.max(0, calendarDaysBetween(anchorAt, today));
  const status = bucketForDays(daysSinceReturn);

  return { status, daysSinceReturn, anchorAt, anchorSource };
}

/** Maps a clamped idle day-count to its bucket (constants above). */
function bucketForDays(days: number): VehicleLifecycleStatus {
  if (days <= VEHICLE_STOJACA_MAX_DAYS) return 'stojaca';
  if (days <= VEHICLE_NIEAKTYWNA_MAX_DAYS) return 'nieaktywna';
  return 'do_usuniecia';
}
