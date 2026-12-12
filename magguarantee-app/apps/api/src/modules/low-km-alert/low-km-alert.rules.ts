// Pure rules of the daily low-km planista digest (docs/31 §3 п. 10–12, §5.4,
// 2026-11-04). Kept apart from the service so the window, the classification
// and the grouping are tested without Nest or a database.
//
// The classification is NOT re-implemented here: a day is selected with the
// shared `isLowKmDay` over the shared `guaranteeDaysOf` (fed by
// `KmCalcService.resolveWeekLimits`) and `KontrolaConfigService`'s
// `km_low_threshold` — exactly the inputs and functions the km board's
// `classifyDay` (`vehicles/vehicle-daily-km.mapper.ts`) uses, so a day is in
// the mail iff the planista's board highlights it as «poniżej progu» without
// an explanation.

import {
  isLowKmDay,
  isoWeekOfDate,
  startOfBusinessTodayUtc,
  type IsoWeekRef,
} from '@magguarantee/shared';

import type { LowKmPlanistaVehicle } from '../mail/templates/low-km-planista-digest';
import type { LowKmCandidateRow } from './low-km-alert.repository';

/** Length of the look-back window, in Warsaw calendar days (docs/31 §3 п. 12). */
export const LOW_KM_WINDOW_DAYS = 7;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * The digest window: the {@link LOW_KM_WINDOW_DAYS} Warsaw calendar days
 * ending YESTERDAY (today is still being filled by the weryfikator). Dates are
 * `@db.Date` values (UTC midnight of the Warsaw day) and `YYYY-MM-DD`.
 */
export interface LowKmWindow {
  /** First day, inclusive. */
  from: Date;
  /** Today — exclusive upper bound. */
  toExclusive: Date;
  /** Every day of the window, ascending. */
  dates: string[];
}

export function lowKmWindow(now: Date): LowKmWindow {
  const today = startOfBusinessTodayUtc(now);
  const from = new Date(today.getTime() - LOW_KM_WINDOW_DAYS * MS_PER_DAY);
  const dates = Array.from({ length: LOW_KM_WINDOW_DAYS }, (_, i) =>
    isoDay(new Date(from.getTime() + i * MS_PER_DAY)),
  );
  return { from, toExclusive: today, dates };
}

/** Distinct ISO weeks of `YYYY-MM-DD` dates (invalid dates skipped). */
export function isoWeeksOfDates(dates: readonly string[]): IsoWeekRef[] {
  const out = new Map<string, IsoWeekRef>();
  for (const d of dates) {
    const w = isoWeekOfDate(d);
    if (w) out.set(`${w.isoYear}-${w.isoWeek}`, w);
  }
  return [...out.values()];
}

/**
 * The candidates that ARE low-km days: the shared `isLowKmDay` with the
 * date's guarantee-day flag (a date missing from the map — outside the window
 * — is not a guarantee day, as on the board). The repository already narrowed
 * to `drove`, `km < threshold`, no explanation; this is the deciding check.
 */
export function selectLowKmDays(
  rows: readonly LowKmCandidateRow[],
  guaranteeDays: ReadonlyMap<string, boolean>,
  threshold: number,
): LowKmCandidateRow[] {
  return rows.filter(
    (r) =>
      r.explanation === null &&
      isLowKmDay({
        state: r.state,
        km: r.km,
        guaranteeDay: guaranteeDays.get(isoDay(r.date)) ?? false,
        threshold,
      }),
  );
}

/** One planista's days, grouped per vehicle in display order. */
export interface PlanistaDigestGroup {
  plannerId: string;
  vehicles: LowKmPlanistaVehicle[];
  /** Total days of the group. */
  days: number;
}

export interface PlanistaGrouping {
  /** One group per planista, by `plannerId` (stable order). */
  groups: PlanistaDigestGroup[];
  /** Vehicles with days but no planista (`Vehicle.plannerId = null`). */
  vehiclesWithoutPlanista: string[];
}

/**
 * Groups the selected days by the vehicle's CURRENT planista
 * (`Vehicle.plannerId`, docs/29 — the live pointer, not a snapshot): vehicles
 * by plate (Polish collation), days ascending by date. A vehicle without a
 * planista is reported, not mailed (docs/31 §3 «День без планисты … в письмо
 * не попадает»).
 */
export function groupByPlanista(rows: readonly LowKmCandidateRow[]): PlanistaGrouping {
  const byPlanner = new Map<string, Map<string, LowKmCandidateRow[]>>();
  const withoutPlanista = new Set<string>();
  for (const r of rows) {
    if (r.vehicle.plannerId === null) {
      withoutPlanista.add(r.vehicleId);
      continue;
    }
    const vehicles = byPlanner.get(r.vehicle.plannerId) ?? new Map<string, LowKmCandidateRow[]>();
    const days = vehicles.get(r.vehicleId) ?? [];
    days.push(r);
    vehicles.set(r.vehicleId, days);
    byPlanner.set(r.vehicle.plannerId, vehicles);
  }

  const groups = [...byPlanner.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([plannerId, vehicles]) => toGroup(plannerId, [...vehicles.values()]));
  return { groups, vehiclesWithoutPlanista: [...withoutPlanista].sort() };
}

function toGroup(plannerId: string, perVehicle: LowKmCandidateRow[][]): PlanistaDigestGroup {
  const vehicles = perVehicle
    .map((days) => toVehicle(days))
    .sort(
      (a, b) =>
        a.plateNumber.localeCompare(b.plateNumber, 'pl') ||
        (a.sideNumber ?? '').localeCompare(b.sideNumber ?? '', 'pl'),
    );
  return {
    plannerId,
    vehicles,
    days: vehicles.reduce((n, v) => n + v.days.length, 0),
  };
}

/** One vehicle's days (non-empty, same vehicle) → the template shape. */
function toVehicle(days: LowKmCandidateRow[]): LowKmPlanistaVehicle {
  const first = days[0]!;
  return {
    plateNumber: first.vehicle.plateNumber,
    sideNumber: first.vehicle.sideNumber,
    carrierName: first.vehicle.carrierName,
    days: [...days]
      .sort((a, b) => a.date.getTime() - b.date.getTime())
      // `km` is a number here: `isLowKmDay` admitted the row.
      .map((d) => ({ date: isoDay(d.date), km: d.km ?? 0 })),
  };
}

/** `YYYY-MM-DD` of a `@db.Date` value (UTC midnight). */
export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}
