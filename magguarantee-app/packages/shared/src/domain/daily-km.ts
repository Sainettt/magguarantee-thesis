// Daily km of the km board (`VehicleDailyKm.km`) — fractional since docs/34
// (decisions 3, 10, 21; 2026-11-09).
//
// The column is DECIMAL(7,1): one decimal like the Frame GPS report (`632.7`),
// max 999 999.9. The api converts Prisma `Decimal` → JS number once, in the
// repositories; everything downstream works on numbers. Two rules keep the JS
// side honest:
//
//  - INPUT: a km value is valid when it is finite, `0 ≤ km ≤ DAILY_KM_MAX` and
//    has at most one decimal place (`isDailyKmTenths`, with a float tolerance:
//    a parsed literal like `632.7` gives an exact `km * 10`, but a COMPUTED one
//    does not — `(0.1 + 0.2) * 10` is `3.0000000000000004` — and Zod's
//    `multipleOf(0.1)` refuses such values outright);
//  - SUMS: a sum of one-decimal values drifts in float (`0.1 + 0.2`), so every
//    km sum is rounded to 0.1 (`roundKm`). For whole-number inputs `roundKm` is
//    the identity — results stay bit-identical to the integer era.
//
// The SUNDAY rule (decision 7 / 21, docs/34 §11 answer to question 1): a PAST
// Sunday without a board row reads as «nie jeździ (domyślnie)» — trucks do not
// drive on Sundays. Nothing is stored. `isDefaultIdleSunday` is the display
// helper (board cells); the claim settlement applies the same rule on its own
// day numbers (`claim-settlement.ts`). It is deliberately NOT part of the board
// counters, `kmSum`, `motionStatus` or `lastDroveAt`.
//
// Pure, no IO, time-zone independent: "today" is passed in by the caller
// (`businessTodayIso()` — the Warsaw calendar date).

import { dayNumberFromIso, isoWeekdayOfDayNumber } from './civil-date';

/** Largest km a single day can hold — DECIMAL(7,1) (a value rounding to ≥ 1 000 000 overflows → 500). */
export const DAILY_KM_MAX = 999_999.9;

/** Input step of a daily km value (one decimal place). */
export const DAILY_KM_STEP = 0.1;

/**
 * Tolerance, in tenths of a km, for "has at most one decimal place". Far above
 * the float error of `km * 10` for any `km ≤ DAILY_KM_MAX` (≈ 1e-9), far below
 * the smallest real second decimal (0.01 km = 0.1 tenth).
 */
const TENTHS_EPSILON = 1e-6;

/**
 * `true` when `km` is a finite number with at most ONE decimal place
 * (`632.7`, `0`, `540` yes; `632.75`, `0.05` no). Range is checked separately.
 */
export function isDailyKmTenths(km: number): boolean {
  if (!Number.isFinite(km)) return false;
  const tenths = km * 10;
  return Math.abs(tenths - Math.round(tenths)) < TENTHS_EPSILON;
}

/**
 * `true` when `km` may be stored as a daily km: finite, `0 ≤ km ≤ 999 999.9`,
 * at most one decimal place. The api's last line of defence past the Zod pipe.
 */
export function isValidDailyKm(km: number): boolean {
  return isDailyKmTenths(km) && km >= 0 && km <= DAILY_KM_MAX;
}

/**
 * Round a km value (typically a SUM of daily km) to 0.1 — strips float drift
 * (`0.1 + 0.2` → `0.3`, `300.1 + 200.2` → `500.3`). Whole numbers come back
 * unchanged (bit-identical), so integer-only data prices exactly as before.
 * A non-finite input is returned as is.
 */
export function roundKm(km: number): number {
  if (!Number.isFinite(km)) return km;
  return Math.round(km * 10) / 10;
}

/**
 * «Nie jeździ (domyślnie)» — is the board cell of `dateIso` a PAST Sunday
 * without a row? (docs/34 decisions 7, 21.)
 *
 *  - `dateIso` — the cell's calendar date `YYYY-MM-DD`;
 *  - `todayIso` — today's Warsaw calendar date (`businessTodayIso()`); the
 *    Sunday must be STRICTLY before it (today's and future Sundays are locked
 *    cells, shown as usual);
 *  - `hasRow` — the cell has a `VehicleDailyKm` row (`drove` or `idle`): a real
 *    record always wins over the default.
 *
 * A display helper for the web (board, month modal, wyjazd km calendar,
 * carrier board). It does NOT feed `kmSum`, the «uzupełnione» counters,
 * `motionStatus` or `lastDroveAt`. Malformed dates ⇒ `false` (never a silent
 * default).
 */
export function isDefaultIdleSunday(dateIso: string, todayIso: string, hasRow: boolean): boolean {
  if (hasRow) return false;
  const day = dayNumberFromIso(dateIso);
  const today = dayNumberFromIso(todayIso);
  if (day === null || today === null) return false;
  return day < today && isoWeekdayOfDayNumber(day) === 7;
}
