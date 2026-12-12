// «Okres» of the carrier lists (docs/14 §27.15.2, docs/42 stage 3): the presets
// of `<PeriodFilter>` as `YYYY-MM-DD` ranges, the preset a `from` / `to` pair
// reads back as, and the Europe/Warsaw day bounds the trip list sends.
//
// A day is a `YYYY-MM-DD` string, never a local `Date`, so the month arithmetic
// is the timezone-stable string math of `lib/format/month.ts`. «Today» is the
// Warsaw business day (`businessTodayIso`) — passed in, so the presets are
// unit-tested without faking the clock (`periodPresets.test.ts`).

import { IsoDateSchema, businessWallClockUtc } from '@magguarantee/shared';

import { addMonths, endOfMonthIso, startOfMonthIso } from '@/lib/format/month';

/** The presets of the «Okres» list, in their order (§27.15.2). */
export const PERIOD_PRESETS = ['thisMonth', 'lastMonth', 'last3', 'thisYear'] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

/** The list value: `''` = «Cały okres» (pinned), a preset, or «Własny zakres…». */
export type PeriodSelection = '' | PeriodPreset | 'custom';

/** A `from` / `to` pair of `YYYY-MM-DD`; `''` = open on that side. */
export interface PeriodRange {
  from: string;
  to: string;
}

/** A `YYYY-MM-DD` that is a real calendar day, else `''` (a mangled `?from=` is ignored). */
export function parseIsoDay(raw: string | null | undefined): string {
  if (!raw) return '';
  return IsoDateSchema.safeParse(raw).success ? raw : '';
}

/**
 * The days of a preset, both ends inclusive, by the Warsaw calendar of `today`:
 *   - «Ten miesiąc» — the 1st to the last day of the current month;
 *   - «Poprzedni miesiąc» — the whole previous month;
 *   - «Ostatnie 3 miesiące» — the current month and the two before it, whole;
 *   - «Ten rok» — 1 January to 31 December of the current year.
 */
export function periodPresetRange(preset: PeriodPreset, today: string): PeriodRange {
  switch (preset) {
    case 'thisMonth':
      return { from: startOfMonthIso(today), to: endOfMonthIso(today) };
    case 'lastMonth': {
      const first = addMonths(today, -1);
      return { from: first, to: endOfMonthIso(first) };
    }
    case 'last3':
      return { from: addMonths(today, -2), to: endOfMonthIso(today) };
    case 'thisYear': {
      const year = today.slice(0, 4);
      return { from: `${year}-01-01`, to: `${year}-12-31` };
    }
  }
}

/**
 * What the list shows for a `from` / `to` pair: nothing set → «Cały okres»;
 * exactly a preset's days → that preset; anything else (one side only, other
 * days) → «Własny zakres».
 */
export function periodSelectionOf(range: PeriodRange, today: string): PeriodSelection {
  if (!range.from && !range.to) return '';
  for (const preset of PERIOD_PRESETS) {
    const days = periodPresetRange(preset, today);
    if (days.from === range.from && days.to === range.to) return preset;
  }
  return 'custom';
}

// ─── Europe/Warsaw day bounds (the trip list's `from` / `to`) ─────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/** Milliseconds the Warsaw wall clock is ahead of UTC at `instantMs` (shared `businessWallClockUtc`). */
function warsawOffsetMs(instantMs: number): number {
  // `businessWallClockUtc` drops the milliseconds; drop them here too.
  return businessWallClockUtc(new Date(instantMs)).getTime() - Math.floor(instantMs / 1000) * 1000;
}

/**
 * The true instant of Warsaw midnight starting `day`. Two passes: the offset
 * at the naive UTC-midnight guess, then re-read at the corrected instant —
 * the same converging step as shared `businessMonthRange` (a DST switch never
 * happens at midnight, so the offset at the bound is unambiguous).
 */
function warsawMidnightMs(day: string): number {
  const naive = Date.parse(`${day}T00:00:00.000Z`);
  const firstPass = naive - warsawOffsetMs(naive);
  return naive - warsawOffsetMs(firstPass);
}

/**
 * `from` of `GET /delegations` (an `IsoDateTime`, `departureAt ≥ from`): the
 * first instant of the Warsaw day — `2026-12-01` → `2026-11-30T23:00:00.000Z`.
 * `undefined` for an empty / invalid day.
 */
export function warsawDayStartIso(day: string): string | undefined {
  if (!parseIsoDay(day)) return undefined;
  return new Date(warsawMidnightMs(day)).toISOString();
}

/**
 * `to` of `GET /delegations` (`departureAt ≤ to`): the last millisecond of the
 * Warsaw day — `2026-12-31` → `2026-12-31T22:59:59.999Z`. `undefined` for an
 * empty / invalid day.
 */
export function warsawDayEndIso(day: string): string | undefined {
  if (!parseIsoDay(day)) return undefined;
  const next = new Date(Date.parse(`${day}T00:00:00.000Z`) + DAY_MS).toISOString().slice(0, 10);
  return new Date(warsawMidnightMs(next) - 1).toISOString();
}
