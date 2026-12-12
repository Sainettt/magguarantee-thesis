// «Przewoźnik nie jeździł N dni» — the verification-modal hint of docs/31 §5.6
// (2026-11-04), pure part. The service loads the board rows and the week
// limits; everything that decides WHICH days are in the hint lives here.
//
// A HINT, never money (docs/31 §9): `calcKmGwarant`, `settleClaim`, the
// breakdown and the `hoursAdjusted` semantics are untouched — the verifier
// prefills `hoursAdjusted` from `suggestedHours` and saves via the existing
// PATCH.
//
// The set (docs/31 §2 / §3, planning decisions):
//   • rows in state `idle` («nie jeździ», the carrier's fault) — `drove`,
//     `drove 0` included (myfloat's fault), never counts;
//   • dated inside the period, both ends inclusive;
//   • on a GUARANTEE DAY — shared `guaranteeDaysOf` on the km-calc calendar
//     (EU bans incl. Easter-relative, `kmPerDay = 0` weeks off, Saturday only
//     with `kmPerSaturday > 0`, Sunday never).
// The prefill is `Mon–Fri days × 24 h`; an idle credited Saturday is listed
// but left to the verifier.

import {
  formatIsoWeekKey,
  isoWeekOfDate,
  isoWeekSaturday,
  isoWeekSunday,
  type BoardDay,
  type ClaimBoardIdleDays,
  type IsoWeekRef,
  type WeekLimit,
} from '@magguarantee/shared';

/** Hours the «Wstaw korektę N × 24 h» prefill books per idle weekday (docs/14 §20.8). */
export const BOARD_IDLE_HOURS_PER_DAY = 24;

/** Where a date falls in its ISO week — all the hint needs to know. */
type DayKind = 'weekday' | 'saturday' | 'sunday';

/**
 * Mon–Fri / Saturday / Sunday of a `YYYY-MM-DD` date, read off the shared
 * ISO-week helpers (string in, no `Date`, no process TZ). `null` for an
 * invalid date.
 */
function dayKindOf(date: string): DayKind | null {
  const week = isoWeekOfDate(date);
  if (week === null) return null;
  if (isoWeekSunday(week.isoYear, week.isoWeek) === date) return 'sunday';
  if (isoWeekSaturday(week.isoYear, week.isoWeek) === date) return 'saturday';
  return 'weekday';
}

/**
 * The candidate days of the hint: dates of `idle` rows with
 * `dateStart <= date <= dateEnd`, ascending, de-duplicated. Sundays and
 * invalid dates are dropped here — never a guarantee day, so no week limits
 * have to be read for them. Strict `YYYY-MM-DD` strings compare as dates.
 */
export function idleCandidateDates(
  board: readonly BoardDay[],
  dateStart: string,
  dateEnd: string,
): string[] {
  const out = new Set<string>();
  for (const row of board) {
    if (row.state !== 'idle') continue;
    if (row.date < dateStart || row.date > dateEnd) continue;
    const kind = dayKindOf(row.date);
    if (kind === null || kind === 'sunday') continue;
    out.add(row.date);
  }
  return [...out].sort();
}

/**
 * The ISO weeks of `dates` whose limits `snapshot` (keyed `YYYY-Www`, as
 * `limitsSnapshotFromBreakdown` builds it) does not carry — the only weeks
 * that have to be resolved from the live `weekly_limits`. Ascending, distinct.
 */
export function weeksMissingFromSnapshot(
  dates: readonly string[],
  snapshot: Readonly<Record<string, WeekLimit>>,
): IsoWeekRef[] {
  const out = new Map<string, IsoWeekRef>();
  for (const date of dates) {
    const week = isoWeekOfDate(date);
    if (week === null) continue;
    const key = formatIsoWeekKey(week.isoYear, week.isoWeek);
    if (key === null || snapshot[key] !== undefined || out.has(key)) continue;
    out.set(key, week);
  }
  return [...out.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, week]) => week);
}

/**
 * The wire summary: the candidates that ARE guarantee days (`guaranteeDays`,
 * the `guaranteeDaysOf` map — a date absent from it is not one), how many of
 * them fall on Mon–Fri, and the prefill `weekdayCount × 24`.
 */
export function summarizeBoardIdleDays(
  candidates: readonly string[],
  guaranteeDays: ReadonlyMap<string, boolean>,
): ClaimBoardIdleDays {
  const dates = candidates.filter((date) => guaranteeDays.get(date) === true);
  const weekdayCount = dates.filter((date) => dayKindOf(date) === 'weekday').length;
  return {
    count: dates.length,
    dates,
    weekdayCount,
    suggestedHours: weekdayCount * BOARD_IDLE_HOURS_PER_DAY,
  };
}
