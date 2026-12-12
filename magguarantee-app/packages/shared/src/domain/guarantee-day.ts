// Dzień gwarancyjny / dzień poniżej progu — the km-board classification of
// docs/31 §2 and §5.2 (2026-11-04).
//
// A GUARANTEE DAY is a day the guarantee pays for, read with the SAME calendar
// `calcKmGwarant` walks (`km-calc.ts`): `getEUBanDays(…, true)` (fixed EU bans
// + the Easter-relative ones, Easter Monday included) and the per-field week
// resolution `resolveWeekLimit`. On top of the engine's day walk it adds the
// rule `claim-settlement` already applies: a weekday of a week whose
// `kmPerDay = 0` is NOT a guarantee day (the engine credits its weight at
// 0 km; for "dał ciała" it must not count).
//
//   Mon–Fri  ⇔ the week's `kmPerDay > 0` and the day is not an EU-ban day
//   Saturday ⇔ the week's `kmPerSaturday > 0` and the day is not an EU-ban day
//   Sunday   ⇒ never
//
// An unconfigured week (no `weekly_limits` row ⇒ fallback 540 km/day, 0 km/
// Saturday) has guarantee weekdays and no guarantee Saturday.
//
// A LOW-KM DAY («poniżej progu», docs/31 §3 п. 10) is a `drove` mark with
// `km < threshold` on a guarantee day. `idle` («nie jeździ», the carrier's
// fault) and "no row" («nie sprawdzono») are never low.
//
// Pure, time-zone independent (integer day numbers, like km-calc). Implemented
// NEXT TO the engine on its primitives — `calcKmGwarant` is not touched.

import {
  civilFromDayNumber,
  dayNumberFromIso,
  formatIsoWeekKeyRaw,
  isoFromDayNumber,
  isoWeekOfDayNumber,
  isoWeekdayOfDayNumber,
} from './civil-date';
import { getEUBanDays } from './eu-calendar';
import { FALLBACK_WEEK_LIMIT, resolveWeekLimit, type WeekLimit } from './km-calc';

/** EU-ban map of one calendar year, Saturdays kept (exactly what km-calc builds). */
const banDaysByYear = new Map<number, ReadonlyMap<string, string>>();

function banDaysOfYear(year: number): ReadonlyMap<string, string> {
  let bans = banDaysByYear.get(year);
  if (bans === undefined) {
    bans = getEUBanDays(year, year, true);
    banDaysByYear.set(year, bans);
  }
  return bans;
}

/** The classification of one valid day number under an already resolved week. */
function isGuaranteeDayNumber(day: number, limit: Required<WeekLimit>): boolean {
  const weekday = isoWeekdayOfDayNumber(day);
  if (weekday === 7) return false; // Sunday — never (km-calc skips it silently)
  if (weekday === 6) {
    if (!(limit.kmPerSaturday > 0)) return false; // no Saturday guarantee this week
  } else if (!(limit.kmPerDay > 0)) {
    return false; // weekday guarantee switched off (`kmPerDay = 0`)
  }
  return !banDaysOfYear(civilFromDayNumber(day).y).has(isoFromDayNumber(day));
}

/**
 * Is `date` (`YYYY-MM-DD`) a guarantee day under `weekLimit` — the limits of
 * the ISO week `date` belongs to? `null` / `undefined` = the week has no limits
 * row (the global fallback: 540 km/day ⇒ weekdays yes, Saturday no). Fields are
 * resolved like km-calc does (`resolveWeekLimit`): a non-finite `kmPerDay`
 * falls back, `0` stays "off"; `kmPerSaturday <= 0` means "no Saturday".
 * An invalid date is never a guarantee day.
 */
export function isGuaranteeDay(date: string, weekLimit: WeekLimit | null | undefined): boolean {
  const day = dayNumberFromIso(date);
  if (day === null) return false;
  return isGuaranteeDayNumber(day, resolveWeekLimit(weekLimit, FALLBACK_WEEK_LIMIT));
}

/**
 * {@link isGuaranteeDay} for a batch of dates, each against the week it falls
 * in: `limits` keyed by `YYYY-Www` (the same map `calcKmGwarant` consumes),
 * weeks without an entry use `fallback`. Returns `date → guarantee day` for
 * every input date (invalid dates map to `false`). The api's km-board / history
 * reads use this with the live `weekly_limits` of the weeks in view.
 */
export function guaranteeDaysOf(
  dates: readonly string[],
  limits: Readonly<Record<string, WeekLimit>>,
  fallback: WeekLimit = FALLBACK_WEEK_LIMIT,
): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const date of dates) {
    if (out.has(date)) continue;
    const day = dayNumberFromIso(date);
    if (day === null) {
      out.set(date, false);
      continue;
    }
    const { isoYear, isoWeek } = isoWeekOfDayNumber(day);
    const limit = resolveWeekLimit(limits[formatIsoWeekKeyRaw(isoYear, isoWeek)], fallback);
    out.set(date, isGuaranteeDayNumber(day, limit));
  }
  return out;
}

/** The inputs of {@link isLowKmDay} — one (vehicle, day) cell of the km-board. */
export interface LowKmDayInput {
  /** The stored mark; `null` / `undefined` = no row («nie sprawdzono»). */
  state: 'drove' | 'idle' | null | undefined;
  /** `null` on `idle` rows (and on a `drove` row without km — no data, never low). */
  km: number | null | undefined;
  /** {@link isGuaranteeDay} of the cell's date. */
  guaranteeDay: boolean;
  /** `AppConfig.km_low_threshold` (default 500): `km < threshold` is low. */
  threshold: number;
}

/**
 * «Dzień poniżej progu» (docs/31 §5.2): `drove` AND `km < threshold` AND a
 * guarantee day. `km = 0` on a guarantee day is low; `km = threshold` is not.
 * `idle`, no row and a `drove` row without km are never low.
 */
export function isLowKmDay({ state, km, guaranteeDay, threshold }: LowKmDayInput): boolean {
  return (
    state === 'drove' &&
    typeof km === 'number' &&
    Number.isFinite(km) &&
    km < threshold &&
    guaranteeDay
  );
}
