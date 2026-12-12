'use client';

// Localised labels of one km-board cell (docs/14 §7.7.10, §20.7.1, §20.11),
// shared by <KmWeekGrid> and <VehicleMonthKmModal> so the weekly board and the
// monthly calendar announce and title a day identically:
//   • `stateLabel`  — «Jechał» / «Nie jeździ» / «Nie sprawdzono», and
//     «nie jeździ (domyślnie)» for a past Sunday without a row (docs/34 §23.3);
//   • `lowTitle`    — the hover text of a day below the threshold: «Poniżej
//     progu 500 km · bez wyjaśnienia», plus «Wyjaśnienie (Nowak, …): …» on a
//     second line when the planista explained it;
//   • `cellTitle`   — the `title` lines after the low-km text: «Niedziela bez
//     wpisu — domyślnie …» (+ the click hint on the editable board) and, on
//     internal boards, «Źródło: GPS (import) · kto · kiedy» (§23.3, §23.4);
//   • `ariaLabel`   — `aria.cell`, or `aria.cellLow` for a low day.
// Every km figure goes through `formatKm` (§23.1 — the Polish format in EN too).

import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import type { VehicleKmCellDto } from '@magguarantee/shared';

import { formatDateTime, formatKm } from '@/lib/format/numbers';
import { weekdayIndexMonFirst } from '@/lib/format/week';
import { explanationAuthor } from '@/lib/km/explanation';
import { kmCellTitle } from '@/lib/km/dailyKm';

const KM_WEEKDAY_KEYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;

export interface KmCellLabels {
  /** The threshold as printed in the copy («500»), «—» when unknown. */
  threshold: string;
  /** Localised weekday abbreviation of a `YYYY-MM-DD` («Wt»). */
  weekday: (date: string) => string;
  /** `idleDefault` — the cell is a past Sunday without a row (§23.3). */
  stateLabel: (cell: VehicleKmCellDto, idleDefault?: boolean) => string;
  /** «wyjaśnione» / «bez wyjaśnienia». */
  explanationState: (cell: VehicleKmCellDto) => string;
  lowTitle: (cell: VehicleKmCellDto) => string;
  /** `kmCellTitle` — §23.3 «domyślnie» lines and the §23.4 source line. */
  cellTitle: (
    cell: VehicleKmCellDto,
    opts: { idleDefault: boolean; editable: boolean; showSource: boolean },
  ) => string | undefined;
  /**
   * The cell's accessible name. `low` picks `aria.cellLow` (km, threshold and
   * explanation state); `vehicle` is the one-line label («WGM1234 · 117»,
   * `formatVehicleLabel`, docs/32); `dateLabel` is the already formatted day
   * («04.11»); `idleDefault` names the state «nie jeździ (domyślnie)».
   */
  ariaLabel: (
    vehicle: string,
    cell: VehicleKmCellDto,
    dateLabel: string,
    low: boolean,
    idleDefault?: boolean,
  ) => string;
}

export function useKmCellLabels(
  kmLowThreshold: number | null | undefined,
): KmCellLabels {
  const t = useTranslations('weryfikator.km');
  const tWeekday = useTranslations('weryfikator.km.weekday');

  return useMemo<KmCellLabels>(() => {
    const threshold = kmLowThreshold != null ? formatKm(kmLowThreshold) : '—';
    const weekday = (date: string) =>
      tWeekday(KM_WEEKDAY_KEYS[weekdayIndexMonFirst(date)]);
    const stateLabel = (cell: VehicleKmCellDto, idleDefault = false) =>
      cell.state === 'drove'
        ? t('cell.drove')
        : cell.state === 'idle'
          ? t('cell.idle')
          : idleDefault
            ? t('cell.idleDefaultState')
            : t('cell.empty');
    const explanationState = (cell: VehicleKmCellDto) =>
      cell.explanation ? t('cell.explained') : t('cell.unexplained');

    return {
      threshold,
      weekday,
      stateLabel,
      explanationState,
      lowTitle: (cell) => {
        const head = t('cell.lowTitle', {
          km: threshold,
          state: explanationState(cell),
        });
        const explanation = cell.explanation;
        if (!explanation) return head;
        const body = t('cell.explanationTitle', {
          by: explanationAuthor(explanation) ?? '—',
          at: formatDateTime(explanation.at),
          text: explanation.text,
        });
        return `${head}\n${body}`;
      },
      cellTitle: (cell, opts) => kmCellTitle(cell, opts, t, formatDateTime),
      ariaLabel: (vehicle, cell, dateLabel, low, idleDefault = false) =>
        low
          ? t('aria.cellLow', {
              vehicle,
              weekday: weekday(cell.date),
              date: dateLabel,
              km: formatKm(cell.km ?? 0),
              threshold,
              state: explanationState(cell),
            })
          : t('aria.cell', {
              vehicle,
              weekday: weekday(cell.date),
              date: dateLabel,
              state: stateLabel(cell, idleDefault),
            }),
    };
  }, [t, tWeekday, kmLowThreshold]);
}
