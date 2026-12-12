// Display rules of the Kontrola numbers (docs/14 §20.3–§20.6, docs/31 §4.1;
// 2026-11-04). Pure — no React, no i18n — so the strip, the tiles, the
// sections and the comparison classify identically and the rules are unit-
// tested in node (`metrics.test.ts`).
//
//   - Percentages are FLOORED from the integers (`count · 100 / total`), never
//     rounded: 69,6 % shows «69 %» next to its alarm, 99,6 % shows «99 %»
//     (docs/31 §4.1). The alarm itself is the api's `alarm` flag (decided on
//     the raw ratio) — the web never re-derives it from the shown number.
//   - Denominator 0 → no percentage (`null` → «—»), no tone, no alarm.
//   - A4 / A5 / A6 carry no api alarm; their tone comes from the counts
//     (§20.5 «Тоны в норме»). A3 never alarms.

import {
  KONTROLA_FILTER_NONE,
  type KontrolaComparisonRow,
  type KontrolaPersonRef,
  type KontrolaPorPostojRow,
  type KontrolaRatio,
} from '@magguarantee/shared';

import type { SortValue } from '@/components/ui/dataTableSort';

import type { ComparisonSortKey } from './url';

/** `floor(count · 100 / total)`, `null` when there is no denominator. */
export function ratioPercent(ratio: Pick<KontrolaRatio, 'count' | 'total'>): number | null {
  if (ratio.total <= 0) return null;
  return Math.floor((ratio.count * 100) / ratio.total);
}

/** Is the ratio in alarm? The api's flag, and never without a denominator. */
export function ratioAlarm(ratio: KontrolaRatio): boolean {
  return ratio.total > 0 && ratio.alarm;
}

/** Tone of a count-based value (strip cell, section pill, comparison cell). */
export type KontrolaTone = 'neutral' | 'warning' | 'danger';

/** A4 «Postój > N dni» — orange when anything stands. */
export function postojTone(count: number): KontrolaTone {
  return count > 0 ? 'warning' : 'neutral';
}

/** A5 — red with a violated row («po terminie»), else orange when > 0. */
export function porPostojTone(value: { count: number; violated: number }): KontrolaTone {
  if (value.violated > 0) return 'danger';
  return value.count > 0 ? 'warning' : 'neutral';
}

/** A6 — orange when > 0; neutral for 0 and for a week nobody filled yet. */
export function ponizejTone(days: number, weekFilled: boolean): KontrolaTone {
  return weekFilled && days > 0 ? 'warning' : 'neutral';
}

/**
 * Has the weryfikator marked anything in the A6 week? `null` = no mark yet:
 * A6 shows «—» and a note, never «0» (docs/14 §20.4).
 */
export function isWeekFilled(week: { kmFilledThrough: string | null }): boolean {
  return week.kmFilledThrough !== null;
}

/**
 * A week with data, but not through its Sunday — the list is shown with the
 * «Dane aktualne na poprzedni dzień.» line (docs/14 §20.4).
 */
export function isWeekPartial(week: { kmFilledThrough: string | null; end: string }): boolean {
  return week.kmFilledThrough !== null && week.kmFilledThrough < week.end;
}

/** «2026-W45» → «W45» (the strip and the tiles name the week without the year). */
export function weekShortLabel(key: string): string {
  const i = key.indexOf('-W');
  return i >= 0 ? key.slice(i + 1) : key;
}

/** The `?planista=` value of a rating / list row: the id, or `none`. */
export function planistaFilterValue(planner: KontrolaPersonRef | null): string {
  return planner?.id ?? KONTROLA_FILTER_NONE;
}

/** One «Planiści:» chip (docs/14 §20.3.1, §20.3.3). */
export interface PlannerChip {
  /** `?planista=` value (id or `none`). */
  value: string;
  /** `null` = «Bez planisty». */
  name: string | null;
  /** Rows of the section with this planista (A6: days, A4: vehicles). */
  count: number;
}

/**
 * The «Planiści:» chips of a section: its rows grouped by the CURRENT planista,
 * most rows first (then name), «Bez planisty» last. Built from the section's
 * own rows (before the local search), so the chip of A6 counts days below the
 * threshold and the chip of A4 counts idle vehicles.
 */
export function plannerChipsFromRows(
  rows: readonly { planner: KontrolaPersonRef | null }[],
): PlannerChip[] {
  const byKey = new Map<string, PlannerChip>();
  for (const row of rows) {
    const value = planistaFilterValue(row.planner);
    const chip = byKey.get(value);
    if (chip) chip.count += 1;
    else byKey.set(value, { value, name: row.planner?.name ?? null, count: 1 });
  }
  return [...byKey.values()].sort((a, b) => {
    if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
    return (
      b.count - a.count ||
      (a.name ?? '').localeCompare(b.name ?? '', 'pl') ||
      a.value.localeCompare(b.value)
    );
  });
}

/**
 * Local search over a list / comparison row: plate, side number, carrier name
 * or login (case-insensitive, trimmed). An empty query matches everything.
 */
export function matchesKontrolaSearch(
  row: {
    plateNumber?: string;
    sideNumber?: string | null;
    carrier: { name: string; login: string };
  },
  query: string,
): boolean {
  const q = query.trim().toLocaleLowerCase('pl');
  if (q === '') return true;
  const hay = [row.plateNumber, row.sideNumber, row.carrier.name, row.carrier.login];
  return hay.some((v) => typeof v === 'string' && v.toLocaleLowerCase('pl').includes(q));
}

/**
 * A5 «Pozostało» sort value — the urgency of `compareByUrgency` (docs/14
 * §12.0): `violated` first (most overdue on top), then `counting` by days
 * left, then any other state; a row without a running counter (no deadline)
 * is `null` → last in both directions (§20.3.2).
 */
export function porPostojUrgency(row: Pick<KontrolaPorPostojRow, 'watchdog'>): SortValue {
  const { state, daysLeft, deadlineAt } = row.watchdog;
  if (daysLeft === null || deadlineAt === null) return null;
  const rank = state === 'violated' ? 0 : state === 'counting' ? 1 : 2;
  return rank * 1_000_000 + daysLeft;
}

/**
 * Sort value of a comparison column (docs/14 §20.3.5). Every metric of a
 * carrier without «włączone» vehicles is `null`, so such carriers stay last in
 * both directions; shares sort by the raw ratio.
 */
export function comparisonSortValue(
  key: ComparisonSortKey,
  row: KontrolaComparisonRow,
): SortValue {
  switch (key) {
    case 'nazwa':
      return row.carrier.name;
    case 'opiekun':
      return row.opiekun?.name ?? null;
    case 'auta':
      return row.vehicles;
    default:
      break;
  }
  if (row.vehicles <= 0) return null;
  switch (key) {
    case 'obsadzenie':
      return row.obsadzenie.total > 0 ? row.obsadzenie.count / row.obsadzenie.total : null;
    case 'gps':
      return row.gps.total > 0 ? row.gps.count / row.gps.total : null;
    case 'porozumienie':
      return row.porozumienie.total > 0
        ? row.porozumienie.count / row.porozumienie.total
        : null;
    case 'ponizej':
      return row.ponizej.days;
    case 'porPostoj':
      return row.porPostoj.count;
    case 'postoj':
      return row.postoj.count;
  }
}

/** Default direction of a comparison column: counts of problems ↓, shares ↑. */
export function comparisonSortDescFirst(key: ComparisonSortKey): boolean {
  return key === 'ponizej' || key === 'porPostoj' || key === 'postoj' || key === 'auta';
}
