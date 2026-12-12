// Guarantee watchdog — pure live-state computation for the "zgłaszać wyjazdy"
// obligation (Guarantee Watchdog plan §1/§4, 2026-07-07).
//
// A guaranteed vehicle (`Vehicle.agreement = true`) must have a wyjazd reported
// at least every N Polish working days. This function classifies ONE vehicle's
// current state from two inputs the caller has already resolved:
//   - its active delegation (zgloszony | gotowy | w_trasie — status + planned
//     departure), if any, and
//   - the date of its last zjechał return.
//
// The counter starts at the FIRST return, never earlier (2026-11-12): a truck
// that has not completed a wyjazd yet is `inactive`. The former fallback anchor
// `agreementSince` (the day it went «na porozumieniu») is gone — during the
// gradual rollout carriers were reminded and flagged «violated» for trucks
// that had never driven. Historical episodes may still carry
// `anchorSource = 'agreement'`; the engine no longer produces it.
//
// An active delegation silences the counter only when it is `w_trasie` or its
// PLANNED Warsaw departure day is not after the deadline by the working-day
// rule (docs/33 §4.3, decisions 7 and 28 — `activeDelegationSilencesWatchdog`
// in `./delegation-time-rules`). A wyjazd planned later leaves the counter
// running exactly as if there were none.
//
// Pure TypeScript, side-effect free, schema-agnostic: NO Prisma, no Nest, no
// Next, no clock reads — every date is passed in. Only the api runs it (the
// cron, the boards, the delegation hooks and Kontrola A5, all through
// `GuaranteeWatchdogService._runEngine`); the web does NOT import it — it
// renders the computed `anchorAt` / `deadlineAt` / `daysLeft` it gets from
// `GET /guarantee-compliance(/me)`.
//
// ⚠️ Working-day arithmetic is REUSED from `./polish-calendar`
// (`addPolishWorkingDays` / `workingDaysBetween`) — the Polish working-day
// engine, NOT `eu-calendar.ts` (that is the heavy-vehicle DRIVING-BAN calendar,
// the WRONG set here; `polish-calendar.ts` carries the same warning).
//
// Date convention: identical to `bucketForAnchor` — callers hand Warsaw
// calendar dates; the engine only reads `getFullYear/getMonth/getDate`, so
// time-of-day, DST and UTC offset never affect the count. `anchorAt` /
// `deadlineAt` come straight from the engine (local-midnight Dates).
// `activeDelegation.departureAt` is the exception: a TRUE-UTC instant
// (`Delegation.departureAt`, docs/19 #16), reduced to its Warsaw day by
// `activeDelegationSilencesWatchdog`. That helper takes the deadline as a DAY
// (UTC midnight), so the engine re-encodes its local-midnight deadline first
// (`dayOfLocalDate`) — reading a local-midnight Date with local getters gives
// its own calendar date in every process zone, so the bridge is zone-proof.
//
// This function does NOT decide which reminder email to send — that is the
// cron's job because it needs the per-episode sent-flags (plan §1/§5). We only
// classify live state. `reminderOffsets` is accepted for config validation /
// future use and, optionally, for the pure `reminderThreshold` helper below.

import {
  activeDelegationSilencesWatchdog,
  type ActiveDelegationTiming,
} from './delegation-time-rules';
import { addPolishWorkingDays, workingDaysBetween } from './polish-calendar';

// ─── Public types ────────────────────────────────────────

/**
 * Live watchdog state for one guaranteed vehicle (plan §1 "Состояния").
 *
 *   - `inactive`  — no anchor (no zjechał yet) and no active delegation; the
 *                   counter cannot start, the vehicle is off the board.
 *   - `ok_active` — an active delegation silences the counter: `w_trasie`, or
 *                   `zgloszony` / `gotowy` planned on or before the deadline
 *                   (working-day rule, docs/33 §4.3); the obligation is being
 *                   met right now.
 *   - `counting`  — the counter is running and the deadline has NOT passed
 *                   (`daysLeft >= 0`, incl. the deadline day itself).
 *   - `violated`  — the deadline has passed (`daysLeft < 0`).
 */
export type GuaranteeWatchdogStatus =
  | 'inactive'
  | 'ok_active'
  | 'counting'
  | 'violated';

/**
 * Where the anchor came from (plan §3 `GuaranteeAnchorSource`). The engine
 * produces only `'zjechal'` since 2026-11-12; `'agreement'` stays for the
 * stored episodes opened before that.
 */
export type GuaranteeAnchorSource = 'zjechal' | 'agreement';

/** Configuration knobs (env-driven in the cron — plan §5). */
export interface GuaranteeWatchdogConfig {
  /**
   * Working days from the anchor to the deadline (default 10, plan §1). The
   * anchor day itself is NOT counted — same convention as
   * {@link addPolishWorkingDays}, so the deadline is the end of the Nth working
   * day after the anchor.
   */
  readonly deadlineWorkingDays: number;
  /**
   * Working-day offsets before the deadline at which reminders are due
   * (default `[3, 1]`, plan §1/§5). Accepted for validation and the optional
   * {@link reminderThreshold} helper; this function makes NO send decision.
   */
  readonly reminderOffsets: readonly number[];
}

/** Resolved inputs for one vehicle (plan §4 signature). */
export interface GuaranteeWatchdogInput {
  /** "Today" as a Warsaw calendar date (see {@link BUSINESS_TZ}). */
  readonly today: Date;
  /**
   * The vehicle's active delegation (zgloszony / gotowy / w_trasie — not
   * anulowany, zjechal or soft-deleted), or `null`. `departureAt` is the
   * PLANNED departure, a TRUE-UTC instant (`Delegation.departureAt`). ≤ 1
   * active per vehicle is an app-level invariant; on anomalous data the caller
   * hands the one that silences most readily (`w_trasie`, else the earliest
   * planned departure).
   */
  readonly activeDelegation: ActiveDelegationTiming | null;
  /**
   * `date(actualReturnAt)` of the last zjechał delegation — the anchor — or
   * `null` if the vehicle never returned (no counter).
   */
  readonly lastReturnAt: Date | null;
  /** Deadline / reminder configuration. */
  readonly config: GuaranteeWatchdogConfig;
}

/**
 * Live watchdog result. Anchor-related fields are `null` exactly when the
 * status carries no running counter:
 *   - `inactive`  → all four are `null` (no anchor).
 *   - `ok_active` → all four are `null` (counter deliberately silenced; a stale
 *                   deadline would be misleading, so we do NOT report it — see
 *                   the contract note on {@link computeGuaranteeWatchdog}).
 *   - `counting` / `violated` → all four are populated.
 *
 * With a non-null `activeDelegation` the status is never `inactive`: it is
 * `ok_active` exactly when that delegation silences the counter, so
 * `counting` / `violated` together with an active delegation means «a wyjazd
 * is declared, but after the deadline» (the board's `lateDelegation`).
 */
export interface GuaranteeWatchdogResult {
  readonly status: GuaranteeWatchdogStatus;
  /** Cycle anchor (local-midnight Date), or `null` when there is no counter. */
  readonly anchorAt: Date | null;
  /** Which input produced the anchor, or `null` when there is no counter. */
  readonly anchorSource: GuaranteeAnchorSource | null;
  /** Deadline = anchor + `deadlineWorkingDays` working days, or `null`. */
  readonly deadlineAt: Date | null;
  /** Signed working days `today → deadlineAt` (0 = today, <0 = past), or `null`. */
  readonly daysLeft: number | null;
}

// ─── Constants ───────────────────────────────────────────

/**
 * Default deadline window: a guaranteed vehicle must report a wyjazd within
 * this many Polish working days of its last return (plan §1,
 * "10 рабочих дней"). Injectable via config for tests / env changes.
 */
export const GUARANTEE_DEADLINE_WORKING_DAYS = 10;

/**
 * Default reminder offsets (working days before the deadline): D-3 and D-1
 * (plan §1/§5). Injectable via config.
 */
export const GUARANTEE_REMINDER_OFFSETS: readonly number[] = [3, 1];

// ─── Public API ──────────────────────────────────────────

/**
 * Classify one guaranteed vehicle's live watchdog state (plan §1/§4; docs/33
 * §4.3).
 *
 * Decision order (short-circuits top to bottom):
 *   1. `anchor = lastReturnAt`. If it is `null` (no zjechał yet) → no counter
 *      can start: `ok_active` when there is an active delegation (no deadline,
 *      so nothing can be after it), else `inactive`; all fields `null`.
 *   2. `deadlineAt = addPolishWorkingDays(anchor, config.deadlineWorkingDays)`
 *      (anchor day excluded).
 *   3. An active delegation that silences the counter →
 *      `ok_active`: `w_trasie` always; `zgloszony` / `gotowy` only when the
 *      Warsaw day of its planned `departureAt` is not past `deadlineAt` by the
 *      working-day rule (`activeDelegationSilencesWatchdog`: the deadline day,
 *      and a weekend / holiday right after it, are still in time).
 *      **Contract note:** we return `null` for every anchor field here. The
 *      plan allows either "report anchor for context OR null" — nulling is the
 *      cleaner contract because the counter is genuinely off, so a stale
 *      deadline would be misleading on the board.
 *   4. Otherwise the counter runs — with a non-silencing delegation exactly as
 *      without one: `anchorSource` is `'zjechal'`;
 *      `daysLeft = workingDaysBetween(today, deadlineAt)` (signed);
 *      `status = 'counting'` when `daysLeft >= 0` (incl. the deadline day),
 *      else `'violated'`.
 *
 * Pure and side-effect free: it does NOT decide which email to send (the cron
 * owns that via per-episode sent-flags). `config.reminderOffsets` is not used
 * in the classification here — see {@link reminderThreshold} for the optional
 * pure mapping.
 */
export function computeGuaranteeWatchdog(
  input: GuaranteeWatchdogInput,
): GuaranteeWatchdogResult {
  const { today, activeDelegation, lastReturnAt, config } = input;

  const anchorAt = lastReturnAt;
  if (anchorAt === null) {
    return {
      status: activeDelegation !== null ? 'ok_active' : 'inactive',
      anchorAt: null,
      anchorSource: null,
      deadlineAt: null,
      daysLeft: null,
    };
  }

  const deadlineAt = addPolishWorkingDays(anchorAt, config.deadlineWorkingDays);
  if (
    activeDelegation !== null &&
    activeDelegationSilencesWatchdog(activeDelegation, dayOfLocalDate(deadlineAt))
  ) {
    return {
      status: 'ok_active',
      anchorAt: null,
      anchorSource: null,
      deadlineAt: null,
      daysLeft: null,
    };
  }

  const anchorSource: GuaranteeAnchorSource = 'zjechal';
  const daysLeft = workingDaysBetween(today, deadlineAt);
  const status: GuaranteeWatchdogStatus = daysLeft < 0 ? 'violated' : 'counting';

  return { status, anchorAt, anchorSource, deadlineAt, daysLeft };
}

/**
 * UTC midnight (a DAY, `./delegation-time-rules`) of a local-midnight engine
 * date's calendar day. Local getters on a Date built by `polish-calendar`
 * return its own calendar date in every process zone.
 */
function dayOfLocalDate(local: Date): Date {
  return new Date(
    Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()),
  );
}

/**
 * Optional pure helper for the cron: given the current signed `daysLeft` and
 * the configured `reminderOffsets`, return the largest offset that is *due*
 * (i.e. `daysLeft <= offset`), or `null` when none is due yet.
 *
 * Example with `reminderOffsets = [3, 1]`:
 *   - `daysLeft = 5` → `null` (nothing due)
 *   - `daysLeft = 3` → `3`    (D-3 due)
 *   - `daysLeft = 1` → `1`    (D-1 due; and D-3 already passed)
 *   - `daysLeft = 0` → `1`    (still the most-urgent reached threshold)
 *
 * This makes NO send decision on its own — the cron still dedups via
 * per-episode sent-flags (plan §1). It exists purely so the offset→threshold
 * mapping lives next to the state math and is unit-testable in isolation.
 * Offsets are compared largest-first so the returned value is the most urgent
 * reminder whose threshold `daysLeft` has reached.
 */
export function reminderThreshold(
  daysLeft: number,
  reminderOffsets: readonly number[],
): number | null {
  let due: number | null = null;
  for (const offset of reminderOffsets) {
    if (daysLeft <= offset && (due === null || offset < due)) {
      due = offset;
    }
  }
  return due;
}
