'use client';

// <VehicleMonthKmModal> — read-only monthly km-calendar for ONE vehicle
// (docs/14-design-system.md §7.7.6). Opened by the km-board row click; replaces
// the former flat <VehicleKmHistoryDialog> list with a Monday-first month grid.
//
// READ-ONLY FOR ALL ROLES (incl. weryfikator). Editing stays on the weekly
// board — this modal never mutates. It reuses the board's <KmCell mode="view">
// verbatim, so the three drove/idle/empty visuals (and their i18n labels) match
// the board exactly; no new tokens are introduced.
//
// Month paging is bounded: lower bound = the vehicle's createdAt month, upper
// bound = the current (Europe/Warsaw business) month. `prev`/`next` disable at
// the bounds. Future days of the current month, and days before createdAt in
// the first month, render as dimmed out-of-range empty cells.
//
// docs/31 (2026-11-04, docs/14 §20.7.6): opened from an internal board
// (`lowKmMarks`), the calendar cells carry the «poniżej progu» modifier and
// explanation glyph, and a «Dni poniżej progu w tym miesiącu» list under the
// calendar gives each such day with the planista's explanation (or its
// absence). The carrier's board does not pass `lowKmMarks`.
//
// docs/31 stage 7 (2026-11-04, docs/14 §20.3 A6 / §20.12): `initialMonth` —
// the Kontrola A6 list opens the modal on the month of the clicked day (the
// km boards keep opening on the current month). The vehicle prop is the
// narrow `MonthKmVehicle`: a Kontrola row has no `createdAt`, so `null` there
// means «no lower paging bound» (an earlier month just renders empty).
//
// docs/34 (2026-11-09, docs/14 §23): km are fractional (`632,7`, the Σ too); an
// in-range past Sunday without a row gets the `idleDefault` look (out-of-range
// days keep `opacity-40` and no look; the empty-month state is decided by real
// rows only); opened from an internal board (`showSource`), recorded cells
// carry the source line in their `title`.

import { ChevronLeft, ChevronRight, Gauge, TrendingDown } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import {
  formatVehicleLabel,
  type VehicleKmBoardItemDto,
  type VehicleKmCellDto,
} from '@magguarantee/shared';

import { KmCell } from '@/components/km/KmCell';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useKmCellLabels } from '@/lib/hooks/useKmCellLabels';
import { useVehicleDailyKmHistory } from '@/lib/hooks/useVehicleKm';
import { formatDateTime, formatKm } from '@/lib/format/numbers';
import {
  historyRowToCell,
  isIdleDefaultCell,
  sumDroveKm,
} from '@/lib/km/dailyKm';
import { explanationAuthor } from '@/lib/km/explanation';
import {
  addMonths,
  canNext,
  canPrev,
  endOfMonthIso,
  monthDays,
  monthKey,
  startOfMonthIso,
  todayIso,
  weekdayIndexMonFirst,
} from '@/lib/format/month';
import { formatDayMonth, formatDayMonthYear } from '@/lib/format/week';
import { cn } from '@/lib/utils';

const WEEKDAY_KEYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;

/** «czerwiec 2026» → «Czerwiec 2026» — PL `Intl` lowercases month names. */
function capitalizeFirst(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/**
 * What the modal needs of a vehicle — a km-board row satisfies it as is.
 * `createdAt = null` (unknown, e.g. a Kontrola row) lifts the lower paging
 * bound.
 */
export type MonthKmVehicle = Pick<
  VehicleKmBoardItemDto,
  'id' | 'plateNumber' | 'sideNumber'
> & {
  carrier: { name: string | null } | null;
  createdAt: string | null;
};

/** The lowest month key there is — «no lower bound» for `canPrev`. */
const NO_LOWER_BOUND = '0000-01';

interface Props {
  /** The vehicle whose monthly km to show; `null` keeps the dialog closed. */
  vehicle: MonthKmVehicle | null;
  /**
   * Any `YYYY-MM-DD` of the month to open on (clamped to the paging bounds);
   * default: the current month.
   */
  initialMonth?: string | null;
  onOpenChange: (open: boolean) => void;
  /** §20.7.6 — internal boards: low-km modifier + the low-days list. */
  lowKmMarks?: boolean;
  /** The board's `kmLowThreshold` — printed in the cell title / aria. */
  kmLowThreshold?: number | null;
  /** §23.4 — internal boards: the record-source line in the cell `title`. */
  showSource?: boolean;
}

export function VehicleMonthKmModal({
  vehicle,
  initialMonth: initialMonthProp = null,
  onOpenChange,
  lowKmMarks = false,
  kmLowThreshold = null,
  showSource = false,
}: Props) {
  const t = useTranslations('weryfikator.km.month');
  const tWeekday = useTranslations('weryfikator.km.weekday');
  const tCell = useTranslations('weryfikator.km.cell');
  const tExplain = useTranslations('weryfikator.km.explain');
  const labels = useKmCellLabels(kmLowThreshold);
  const format = useFormatter();

  const open = vehicle != null;

  // Bounds (string `YYYY-MM` keys — lexical = chronological).
  const todayMonthKey = monthKey(todayIso());
  const createdAtMonthKey =
    vehicle?.createdAt != null ? monthKey(vehicle.createdAt) : NO_LOWER_BOUND;

  // The shown month, anchored to its 1st (`YYYY-MM-01`). Initial = the
  // requested month (`initialMonth`) or the current one, clamped into
  // [createdAt month, current month].
  const initialMonth = useMemo(() => {
    const current = startOfMonthIso(todayIso());
    const requested = initialMonthProp
      ? startOfMonthIso(initialMonthProp)
      : current;
    const capped = monthKey(requested) > monthKey(current) ? current : requested;
    return monthKey(capped) < createdAtMonthKey
      ? startOfMonthIso(`${createdAtMonthKey}-01`)
      : capped;
  }, [createdAtMonthKey, initialMonthProp]);

  const [month, setMonth] = useState(initialMonth);

  // Reset to the current month when a DIFFERENT vehicle opens the modal (the
  // bounds change with the vehicle, so a stale month could be out of range).
  // Keyed on the vehicle ID — NOT the whole `vehicle` object, whose identity
  // changes on every board refetch and would needlessly reset the shown month.
  const vehicleId = vehicle?.id ?? null;
  useEffect(() => {
    if (vehicleId) setMonth(initialMonth);
  }, [vehicleId, initialMonth]);

  const currentMonthKey = monthKey(month);
  const monthStart = startOfMonthIso(month);
  const monthEnd = endOfMonthIso(month);

  // The hook's query key includes from/to, so changing month re-fetches.
  const { data, isLoading } = useVehicleDailyKmHistory(vehicle?.id, {
    from: monthStart,
    to: monthEnd,
  });

  // Sparse response → Map<dateString, cell>. Days with no row get an empty cell.
  const cellByDate = useMemo(() => {
    const map = new Map<string, VehicleKmCellDto>();
    for (const row of data ?? []) {
      const cell = historyRowToCell(row);
      map.set(cell.date, cell);
    }
    return map;
  }, [data]);

  const days = useMemo(() => monthDays(month), [month]);

  // §20.7.6 — the month's days below the threshold, oldest first.
  const lowDays = useMemo(
    () =>
      lowKmMarks
        ? [...cellByDate.values()]
            .filter((c) => c.lowKm === true && c.state === 'drove')
            .sort((a, b) => a.date.localeCompare(b.date))
        : [],
    [cellByDate, lowKmMarks],
  );

  // Leading blanks before day 1 (Mon-first) + trailing blanks to fill the week.
  const leadingBlanks = monthStart ? weekdayIndexMonFirst(monthStart) : 0;
  const trailingBlanks = (7 - ((leadingBlanks + days.length) % 7)) % 7;

  // Σ km over `drove` rows in the month — the footer total (to 0,1; an
  // `idleDefault` Sunday has no row and adds nothing).
  const monthKmSum = useMemo(() => sumDroveKm(data ?? []), [data]);

  const today = todayIso();
  const prevDisabled = !canPrev(currentMonthKey, createdAtMonthKey);
  const nextDisabled = !canNext(currentMonthKey, todayMonthKey);

  const monthLabel = capitalizeFirst(
    format.dateTime(new Date(`${monthStart}T00:00:00Z`), {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }),
  );

  // «WGM1234 · 117» (the plate first; the plate alone without a side number).
  const vehicleLabel = vehicle ? formatVehicleLabel(vehicle) : '';
  const carrierLabel = vehicle?.carrier?.name ?? '—';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>
              {t('title', { vehicle: vehicleLabel })}
            </DialogTitle>
            <DialogDescription>
              {t('desc', { carrier: carrierLabel })}
            </DialogDescription>
          </DialogHeader>

          {/* Month nav — ‹ {Month YYYY} › */}
          <div className="mb-3 flex items-center justify-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 w-9 px-0"
              aria-label={t('prev')}
              disabled={prevDisabled}
              onClick={() => setMonth(addMonths(month, -1))}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </Button>
            <span
              className="min-w-[10rem] text-center text-sm font-semibold text-text"
              aria-live="polite"
            >
              {monthLabel}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 w-9 px-0"
              aria-label={t('next')}
              disabled={nextDisabled}
              onClick={() => setMonth(addMonths(month, 1))}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {isLoading ? (
              <div className="grid grid-cols-7 gap-1" aria-hidden="true">
                {Array.from({ length: 35 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </div>
            ) : (
              <table
                className="w-full table-fixed border-separate border-spacing-1"
                aria-label={t('gridLabel', { month: monthLabel })}
              >
                <thead>
                  <tr>
                    {WEEKDAY_KEYS.map((key) => (
                      <th
                        key={key}
                        scope="col"
                        className="pb-1 text-center text-xs font-medium text-text-sub"
                      >
                        {tWeekday(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {chunk(
                    [
                      ...Array.from({ length: leadingBlanks }, () => null),
                      ...days,
                      ...Array.from({ length: trailingBlanks }, () => null),
                    ],
                    7,
                  ).map((week, wi) => (
                    <tr key={wi}>
                      {week.map((date, di) => {
                        if (date == null) {
                          return (
                            <td
                              key={`blank-${wi}-${di}`}
                              className="h-12"
                              aria-hidden="true"
                            />
                          );
                        }

                        const inRange =
                          (createdAtMonthKey === NO_LOWER_BOUND ||
                            date >= `${createdAtMonthKey}-01`) &&
                          date <= today;
                        const cell: VehicleKmCellDto =
                          cellByDate.get(date) ?? {
                            date,
                            state: null,
                            km: null,
                            notes: null,
                          };
                        const dayNum = Number(date.slice(8, 10));
                        const isLow =
                          lowKmMarks &&
                          cell.lowKm === true &&
                          cell.state === 'drove';
                        // §23.3 — only in range: a day before `createdAt`
                        // keeps the dimmed blank, never the Sunday default.
                        const idleDefault =
                          inRange && isIdleDefaultCell(cell, today);

                        return (
                          <td key={date} className="relative p-0 align-top">
                            <span
                              className="pointer-events-none absolute left-1 top-0.5 z-10 text-[10px] font-medium tabular-nums text-text-sub"
                              aria-hidden="true"
                            >
                              {dayNum}
                            </span>
                            {/* KmCell renders a <td>; an inner single-row table
                                isolates it so it's reused verbatim (no edits),
                                while THIS <td> owns the day-number overlay. */}
                            <table
                              className={cn(
                                'w-full',
                                inRange ? undefined : 'opacity-40',
                              )}
                            >
                              <tbody>
                                <tr>
                                  <KmCell
                                    cell={cell}
                                    mode="view"
                                    low={
                                      isLow
                                        ? { title: labels.lowTitle(cell) }
                                        : null
                                    }
                                    idleDefault={idleDefault}
                                    title={labels.cellTitle(cell, {
                                      idleDefault,
                                      editable: false,
                                      showSource,
                                    })}
                                    explanationGlyphCorner="right"
                                    ariaLabel={labels.ariaLabel(
                                      vehicleLabel,
                                      cell,
                                      formatDayMonthYear(date),
                                      isLow,
                                      idleDefault,
                                    )}
                                  />
                                </tr>
                              </tbody>
                            </table>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {!isLoading && monthKmSum === 0 && cellByDate.size === 0 ? (
              <EmptyState
                icon={Gauge}
                message={t('emptyMonth')}
                className="py-8"
              />
            ) : null}

            {/* §20.7.6 — days below the threshold with the planista's
                explanation; not rendered for a month without any. */}
            {!isLoading && lowDays.length > 0 ? (
              <section
                aria-labelledby="km-month-low-days"
                className="mt-4 rounded-lg border border-border p-3"
              >
                <h3
                  id="km-month-low-days"
                  className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-sub"
                >
                  {t('lowDays.title')}
                </h3>
                <dl className="space-y-2">
                  {lowDays.map((cell) => (
                    <div key={cell.date} className="text-sm">
                      <dt className="flex items-center gap-1.5 font-medium tabular-nums text-text">
                        <TrendingDown
                          size={12}
                          aria-hidden="true"
                          className="shrink-0 text-warning-dark dark:text-warning"
                        />
                        {t('lowDays.row', {
                          date: `${labels.weekday(cell.date)} ${formatDayMonth(cell.date)}`,
                          km: formatKm(cell.km ?? 0),
                        })}
                      </dt>
                      <dd className="mt-0.5 pl-[18px]">
                        {cell.explanation ? (
                          <>
                            <span className="block whitespace-pre-line break-words text-text">
                              {cell.explanation.text}
                            </span>
                            <span className="block text-xs text-text-sub">
                              {tExplain('by', {
                                name: explanationAuthor(cell.explanation) ?? '—',
                                at: formatDateTime(cell.explanation.at),
                              })}
                            </span>
                          </>
                        ) : (
                          <span className="text-warning-dark dark:text-warning">
                            {tExplain('none')}
                          </span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null}
          </div>

          <DialogFooter className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-baseline gap-2 text-sm">
              <span className="text-text-sub">{t('sumLabel')}</span>
              <span className="font-mono font-semibold tabular-nums text-text">
                {formatKm(monthKmSum)}
              </span>
              <span className="text-xs text-text-sub">
                {tCell('kmPlaceholder')}
              </span>
            </div>
            <span className="text-xs tabular-nums text-text-sub">
              {t('range', {
                from: formatDayMonth(monthStart),
                to: formatDayMonth(monthEnd),
              })}
            </span>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

/** Splits `items` into consecutive groups of `size` (the last may be shorter). */
function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}
