// Porozumienie time rules for a wyjazd (docs/33, 2026-11-06) — the pure date
// math behind:
//   - the stale-`zgloszony` auto-cancel cron (docs/33 §4.1, decision 1);
//   - the 48-hour notice rule `lateNotice` (§4.5, decisions 5, 21);
//   - the break before a departure and the «Po terminie przerwy» label (§4.4,
//     decisions 8, 14, 22);
//   - «does an active wyjazd silence the watchdog counter» (§4.3, decision 7).
//
// "After the break deadline" means: at least one Polish WORKING day lies after
// the deadline day, up to and including the departure day (coordinator decision
// 2026-11-06, refining docs/33 §4.3/§4.4). A weekend or holiday right after the
// deadline is still in time — the same moment the watchdog engine turns
// `counting` into `violated`, and the same as `breakWorkingDays > N`.
//
// Pure TypeScript: no Prisma, no Nest, no Next, no clock reads — "today" and
// every threshold are passed in (the thresholds come from AppConfig / env, see
// `constants/delegation-time-rules.ts` and `GUARANTEE_DEADLINE_WORKING_DAYS`).
// Working-day arithmetic is REUSED from `./polish-calendar` (the Polish
// public-holiday set; NOT `eu-calendar.ts`, the driving-ban calendar).
//
// ─── Date conventions (docs/19 #16, docs/33 §6) ─────────
//
// Three kinds of `Date` reach this file; each parameter's JSDoc names its kind.
//
//   INSTANT — a TRUE UTC instant: `Delegation.departureAt`, `reportedAt`,
//     `createdAt`, `new Date()`. Its business day is its Warsaw calendar date
//     (`startOfBusinessDayUtc`) — a departure at 00:30 CET / 01:30 CEST lies on
//     the PREVIOUS UTC day but on the Warsaw day we mean.
//
//   DAY — a calendar day encoded as UTC midnight: the `@db.Date` columns
//     (`breakAnchorAt`, `breakDeadlineAt`, `GuaranteeEpisode.deadlineAt`,
//     `Vehicle.agreementSince`), and the outputs of `startOfBusinessDayUtc`,
//     `startOfWallClockDayUtc`, `effectiveAgreementSince` and of this file. Only
//     its UTC date part is read, so a raw WALL-CLOCK value (`actualDepartureAt`
//     / `actualReturnAt`, a Warsaw wall-clock labelled `Z`) may be passed as a
//     DAY as well — its UTC date part IS its business date.
//
//   NOT accepted as a DAY: the watchdog engine's LOCAL-midnight dates
//     (`computeGuaranteeWatchdog` → `anchorAt` / `deadlineAt`, built by
//     `polish-calendar` with process-zone getters). On a Warsaw-zone process
//     local midnight of D is D−1 22:00/23:00Z and would read as D−1 here
//     (UWAGI #31). Re-encode them first (`dayOfLocalDate` in
//     `./guarantee-watchdog`, `utcMidnightOfLocalDay` in the api's
//     `guarantee-watchdog.service.ts`), or pass the persisted `@db.Date` value.
//
// Every DAY this file returns is UTC midnight of the business date. Internally
// a DAY is handed to `polish-calendar` as LOCAL midnight of the same date and
// the result is read back with local getters, so the helpers give the same
// answer in every process zone (`TZ=UTC` in the containers, `Europe/Warsaw` on
// a dev machine — the tests run both).

import { startOfBusinessDayUtc, startOfWallClockDayUtc } from './business-date';
import { addPolishWorkingDays, workingDaysBetween } from './polish-calendar';

// ─── Public types ────────────────────────────────────────

/**
 * A wyjazd status that blocks a second wyjazd on the vehicle (≤ 1 active per
 * vehicle) and that the watchdog looks at. A subset of `DelegationStatus`
 * (`schemas/delegations.ts`); `zjechal` / `anulowany` are not active.
 */
export type ActiveDelegationStatus = 'zgloszony' | 'gotowy' | 'w_trasie';

/** The part of an active wyjazd {@link activeDelegationSilencesWatchdog} reads. */
export interface ActiveDelegationTiming {
  readonly status: ActiveDelegationStatus;
  /** `Delegation.departureAt` — the PLANNED departure, an INSTANT (true UTC). */
  readonly departureAt: Date;
}

// ─── Internal day bridging ───────────────────────────────

const HOUR_MS = 60 * 60 * 1000;

/** LOCAL midnight of a DAY's (UTC) calendar date — the `polish-calendar` input. */
function toLocalMidnight(day: Date): Date {
  return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
}

/** UTC midnight of a `polish-calendar` result's LOCAL calendar date — a DAY. */
function fromLocalMidnight(local: Date): Date {
  return new Date(
    Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()),
  );
}

/**
 * `day + n` Polish working days (anchor day excluded), as a DAY. Reads only the
 * UTC date part of `day`, so a raw wall-clock value works too.
 */
function addWorkingDaysToDay(day: Date, n: number): Date {
  return fromLocalMidnight(addPolishWorkingDays(toLocalMidnight(day), n));
}

// ─── Stale `zgloszony` (docs/33 §4.1) ────────────────────

/**
 * The LAST business day on which a `zgloszony` wyjazd still hangs legitimately:
 * the Warsaw day of `departureAt` plus `graceWorkingDays` Polish working days
 * (the departure day itself excluded, `addPolishWorkingDays`). From the next
 * calendar day on, the wyjazd is stale (see {@link isStaleZgloszony}).
 *
 * Grace 1: departure Friday → Monday (stale Tuesday); Saturday or Sunday →
 * Monday as well; departure on the day before a holiday skips it (Tuesday
 * 10.11.2026 → Thursday 12.11, 11.11 is a holiday).
 *
 * @param departureAt INSTANT — `Delegation.departureAt`.
 * @param graceWorkingDays AppConfig `delegation_stale_grace_working_days`
 *   (default 1); a non-negative integer — `0` makes the departure day itself
 *   the last one.
 * @returns DAY (UTC midnight).
 */
export function staleZgloszonyLastDay(
  departureAt: Date,
  graceWorkingDays: number,
): Date {
  return addWorkingDaysToDay(startOfBusinessDayUtc(departureAt), graceWorkingDays);
}

/**
 * `true` when a `zgloszony` wyjazd planned for `departureAt` is due for the
 * automatic cancel: business `today` is strictly AFTER
 * {@link staleZgloszonyLastDay}. Departure Friday, grace 1 → `false` on
 * Saturday, Sunday and Monday, `true` from Tuesday.
 *
 * Status, `restoredAt` and soft-delete are the caller's filter (the cron
 * cancels only `zgloszony`, never a restored or deleted row — docs/33 §4.1).
 *
 * @param departureAt INSTANT — `Delegation.departureAt`.
 * @param today INSTANT `now`, or business today as a DAY
 *   (`startOfBusinessTodayUtc(now)`) — both reduce to the same Warsaw day.
 * @param graceWorkingDays as in {@link staleZgloszonyLastDay}.
 */
export function isStaleZgloszony(
  departureAt: Date,
  today: Date,
  graceWorkingDays: number,
): boolean {
  return (
    startOfBusinessDayUtc(today).getTime() >
    staleZgloszonyLastDay(departureAt, graceWorkingDays).getTime()
  );
}

// ─── 48 hours (docs/33 §4.5) ─────────────────────────────

/**
 * `true` when the wyjazd was reported LESS than `minNoticeHours` before its
 * planned departure: `departureAt − reportedAt < minNoticeHours` in exact real
 * hours (milliseconds compared). Exactly the threshold is NOT late; a report
 * after the departure (negative notice) is late.
 *
 * Both operands are true UTC, so a DST switch in between counts as it really
 * passed: across the spring-forward night a wall-clock 48 h is only 47 real
 * hours (late), across the fall-back night 47 h 30 on the clock is 48 h 30
 * (not late). Same rule as the migration backfill
 * (`("departureAt" - "reportedAt") < interval '48 hours'`).
 *
 * The api evaluates it ONCE, at creation, and stores the result on the wyjazd
 * (`Delegation.lateNotice`, docs/33 decision 21).
 *
 * @param reportedAt INSTANT — `Delegation.reportedAt`.
 * @param departureAt INSTANT — `Delegation.departureAt`.
 * @param minNoticeHours AppConfig `delegation_min_notice_hours` (default 48).
 */
export function isLateNotice(
  reportedAt: Date,
  departureAt: Date,
  minNoticeHours: number,
): boolean {
  return departureAt.getTime() - reportedAt.getTime() < minNoticeHours * HOUR_MS;
}

// ─── Break before a departure (docs/33 §4.4) ─────────────

/** Input of {@link breakAnchorDay} — what the watchdog anchors a vehicle on. */
export interface BreakAnchorInput {
  /**
   * WALL-CLOCK — `actualReturnAt` of the vehicle's latest `zjechal` wyjazd
   * (not deleted; for a departure snapshot: another wyjazd than the departing
   * one), or `null` when it never returned.
   */
  readonly lastReturnAt: Date | null;
}

/**
 * The anchor day of the break before a departure — the SAME anchor the
 * Guarantee Watchdog counts from (docs/33 §4.4, decision 22): the wall-clock
 * day of the vehicle's last `zjechał` (`startOfWallClockDayUtc`, so a return
 * typed 23:30 stays on its day — UWAGI #31); `null` when it never returned —
 * then the wyjazd gets no `breakAnchorAt` / `breakDeadlineAt`. A vehicle's
 * FIRST wyjazd therefore never has a break (2026-11-12: the former fallback
 * `effectiveAgreementSince` flagged first departures «po terminie przerwy»).
 *
 * Equals the engine's `anchorAt` (`computeGuaranteeWatchdog`, re-encoded to a
 * DAY) for the same inputs — the tests pin the two together. Written once, at
 * `markInTransit` (snapshot), so it never depends on whether the watchdog runs.
 *
 * @returns DAY (UTC midnight) or `null`.
 */
export function breakAnchorDay(input: BreakAnchorInput): Date | null {
  return input.lastReturnAt === null
    ? null
    : startOfWallClockDayUtc(input.lastReturnAt);
}

/**
 * The last day of the break: `anchorDay` + `deadlineWorkingDays` Polish
 * working days, the anchor day excluded — the same deadline the watchdog
 * computes from the same anchor (`computeGuaranteeWatchdog`), but as a DAY.
 * The deadline day itself is still in time ({@link isPastBreakDeadline}).
 *
 * @param anchorDay DAY — the last `zjechał` of the vehicle (`actualReturnAt`,
 *   wall-clock — raw or through `startOfWallClockDayUtc`).
 * @param deadlineWorkingDays env `GUARANTEE_DEADLINE_WORKING_DAYS` (default
 *   10, the watchdog's window — docs/33 decision 22); a non-negative integer.
 * @returns DAY (UTC midnight) — the `breakDeadlineAt` snapshot.
 */
export function breakDeadlineDay(
  anchorDay: Date,
  deadlineWorkingDays: number,
): Date {
  return addWorkingDaysToDay(anchorDay, deadlineWorkingDays);
}

/**
 * Length of the break in Polish working days — «Przerwa przed wyjazdem: N dni
 * rob.» (docs/33 §4.4): the working days strictly after `anchorDay` up to and
 * INCLUDING `departureDay` (`workingDaysBetween`). Equals
 * `deadlineWorkingDays` when the departure falls on the deadline day; `0` on
 * the anchor day; negative when the departure precedes the anchor (bad data).
 *
 * @param anchorDay DAY — as in {@link breakDeadlineDay}.
 * @param departureDay DAY — planned: `startOfBusinessDayUtc(departureAt)`;
 *   actual: `actualDepartureAt` (wall-clock, raw or through
 *   `startOfWallClockDayUtc`).
 */
export function breakWorkingDays(anchorDay: Date, departureDay: Date): number {
  return workingDaysBetween(
    toLocalMidnight(anchorDay),
    toLocalMidnight(departureDay),
  );
}

/**
 * `true` when `departureDay` is AFTER the break deadline — the «Po terminie
 * przerwy» label (docs/33 §4.4, decision 14) and the planned-day half of the
 * watchdog rule (§4.3).
 *
 * Working-day rule (coordinator decision 2026-11-06): past only when at least
 * one Polish working day lies strictly after `deadlineDay` up to and including
 * `departureDay` (`workingDaysBetween(deadlineDay, departureDay) > 0`). So:
 *   - the deadline day itself and any earlier day — in time;
 *   - a Saturday / Sunday / public holiday right after the deadline — in time
 *     (deadline Fri 20.11 → Sat 21.11 and Sun 22.11 in time, Mon 23.11 late;
 *     deadline Thu 24.12 → in time until Sun 27.12, late from Mon 28.12);
 *   - the first working day after the deadline and later — past.
 * Equivalent to `breakWorkingDays(anchor, departureDay) > deadlineWorkingDays`
 * for `deadlineDay = breakDeadlineDay(anchor, deadlineWorkingDays)`, and to the
 * watchdog engine's `violated` (`daysLeft < 0`) on that day.
 *
 * @param departureDay DAY — as in {@link breakWorkingDays}.
 * @param deadlineDay DAY — `breakDeadlineDay(...)` / `breakDeadlineAt` / the
 *   episode's `deadlineAt` (NOT the engine's local-midnight `deadlineAt`).
 */
export function isPastBreakDeadline(departureDay: Date, deadlineDay: Date): boolean {
  return (
    workingDaysBetween(toLocalMidnight(deadlineDay), toLocalMidnight(departureDay)) > 0
  );
}

// ─── Watchdog silence (docs/33 §4.3) ─────────────────────

/**
 * Does this ACTIVE wyjazd stop the watchdog counter (`ok_active`)?
 *   - `w_trasie` — always: the break is over; if the plan was after the
 *     deadline, the violation is already on record (docs/33 §4.3).
 *   - `zgloszony` / `gotowy` — only when the planned Warsaw departure day
 *     (`startOfBusinessDayUtc(departureAt)`) is not past `deadlineDay` by the
 *     working-day rule of {@link isPastBreakDeadline}: the deadline day, and a
 *     weekend / holiday right after it, still silence (planned Saturday after
 *     a Friday deadline → silenced); the first working day after the deadline
 *     does not. A wyjazd planned later leaves the counter running — reminders
 *     and the violation go out as during idleness.
 *
 * Also the rule of the `onDelegationCreated` hook: close the open episode only
 * when the new wyjazd silences the counter against the episode's `deadlineAt`.
 *
 * With no anchor there is no deadline and no counter; that case is the
 * caller's (the engine decides it before asking).
 *
 * @param delegation status + `departureAt` (INSTANT) of the active wyjazd.
 * @param deadlineDay DAY — the counter's deadline (`@db.Date` / re-encoded,
 *   NOT the engine's local-midnight `deadlineAt`).
 */
export function activeDelegationSilencesWatchdog(
  delegation: ActiveDelegationTiming,
  deadlineDay: Date,
): boolean {
  if (delegation.status === 'w_trasie') return true;
  return !isPastBreakDeadline(
    startOfBusinessDayUtc(delegation.departureAt),
    deadlineDay,
  );
}
