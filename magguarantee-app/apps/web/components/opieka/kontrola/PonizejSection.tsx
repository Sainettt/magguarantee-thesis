'use client';

// Section A6 «Dni poniżej progu» (docs/14 §20.3.1; docs/31 §4.2, §5.2) — one
// row per (vehicle, day) of the selected ISO week with a `drove` mark below
// `kmLowThreshold` on a guarantee day; the responsible planista and his
// explanation (or its absence). The first section of the page: «kto wczoraj
// dał ciała».
//
//   header  title · pill · «< {km} km w dniu gwarancyjnym» · <WeekNavigator>
//           (past weeks only, writes `?week=`)
//   toolbar «Planiści:» chips (GLOBAL `?planista=`) · «Tylko bez wyjaśnienia»
//           (local, off)
//   body    week not filled → `role="note"` (never «0»); partially filled →
//           the list + «Dane aktualne na poprzedni dzień.»; default sort km ↑;
//           a row opens <VehicleMonthKmModal> read-only on the row's month

import { TrendingDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { formatVehicleLabel, type KontrolaLowKmDayRow } from '@magguarantee/shared';

import { VehicleMonthKmModal, type MonthKmVehicle } from '@/components/km/VehicleMonthKmModal';
import { WeekNavigator } from '@/components/km/WeekNavigator';
import { Checkbox } from '@/components/ui/Checkbox';
import type { DataTableColumn } from '@/components/ui/DataTable';
import type { DataTableSort } from '@/components/ui/dataTableSort';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatKm } from '@/lib/format/numbers';
import { formatDayMonth } from '@/lib/format/week';
import { useKmCellLabels } from '@/lib/hooks/useKmCellLabels';
import {
  isWeekFilled,
  isWeekPartial,
  matchesKontrolaSearch,
  plannerChipsFromRows,
  ponizejTone,
  weekShortLabel,
} from '@/lib/kontrola/metrics';
import { KONTROLA_ANCHOR } from '@/lib/kontrola/url';

import { ExplanationState, PlannerName } from './KontrolaCells';
import {
  KontrolaSectionCard,
  NarrowSortSelect,
  SectionTableBody,
} from './KontrolaSection';
import { useKontrolaPage } from './KontrolaPageContext';
import { PlannerChips } from './PlannerChips';

const DEFAULT_SORT: DataTableSort = { id: 'km', dir: 'asc' };

export function PonizejSection() {
  const t = useTranslations('opieka.kontrola');
  const tKm = useTranslations('weryfikator.km');
  const page = useKontrolaPage();
  const { data } = page;
  const labels = useKmCellLabels(data?.thresholds.kmLowThreshold);

  const [sort, setSort] = useState<DataTableSort>(DEFAULT_SORT);
  const [onlyUnexplained, setOnlyUnexplained] = useState(false);
  const [monthTarget, setMonthTarget] = useState<{
    vehicle: MonthKmVehicle;
    date: string;
  } | null>(null);

  const allRows = useMemo(() => data?.lists.ponizej ?? [], [data]);
  const rows = useMemo(
    () =>
      allRows.filter(
        (r) =>
          (!onlyUnexplained || r.explanation === null) &&
          matchesKontrolaSearch(r, page.search),
      ),
    [allRows, onlyUnexplained, page.search],
  );
  const chips = useMemo(() => plannerChipsFromRows(allRows), [allRows]);

  const week = data?.week;
  const filled = week ? isWeekFilled(week) : true;
  const weekLabel = week ? weekShortLabel(week.key) : '';
  const dayLabel = useCallback(
    (date: string) => `${labels.weekday(date)} ${formatDayMonth(date)}`,
    [labels],
  );

  const columns = useMemo<DataTableColumn<KontrolaLowKmDayRow>[]>(
    () => [
      {
        id: 'vehicle',
        header: t('col.vehicle'),
        width: 'tight',
        cell: (r) => <VehicleLabel plateNumber={r.plateNumber} sideNumber={r.sideNumber} />,
      },
      {
        id: 'day',
        header: t('col.day'),
        width: 'tight',
        sortable: true,
        sortValue: (r) => r.date,
        cell: (r) => <span className="tabular-nums">{dayLabel(r.date)}</span>,
      },
      {
        id: 'carrier',
        header: t('col.carrier'),
        sortable: true,
        sortValue: (r) => r.carrier.name,
        cell: (r) => r.carrier.name,
      },
      {
        id: 'planista',
        header: t('col.planista'),
        sortable: true,
        sortValue: (r) => r.planner?.name ?? null,
        cell: (r) => <PlannerName planner={r.planner} />,
      },
      {
        id: 'km',
        header: t('col.km'),
        align: 'right',
        width: 'tight',
        sortable: true,
        sortValue: (r) => r.km,
        cell: (r) => <span className="font-mono tabular-nums">{formatKm(r.km)}</span>,
      },
      {
        id: 'explanation',
        header: t('col.explanation'),
        width: 'flex',
        sortable: true,
        // «Brak» first when ascending.
        sortValue: (r) => (r.explanation ? 1 : 0),
        cell: (r) => <ExplanationState explanation={r.explanation} />,
      },
    ],
    [t, dayLabel],
  );

  const open = (r: KontrolaLowKmDayRow) =>
    setMonthTarget({
      vehicle: {
        id: r.vehicleId,
        plateNumber: r.plateNumber,
        sideNumber: r.sideNumber,
        carrier: { name: r.carrier.name },
        createdAt: null,
      },
      date: r.date,
    });
  const rowAria = (r: KontrolaLowKmDayRow) =>
    t('row.ponizejAria', {
      vehicle: formatVehicleLabel(r),
      day: dayLabel(r.date),
      km: formatKm(r.km),
    });

  const tone = ponizejTone(rows.length, filled);

  return (
    <>
      <KontrolaSectionCard
        id={KONTROLA_ANCHOR.ponizej}
        icon={TrendingDown}
        title={t('section.ponizej.title')}
        count={data && filled ? rows.length : null}
        countTone={tone}
        sub={
          data ? (
            <>
              {t('section.ponizej.sub', {
                km: formatKm(data.thresholds.kmLowThreshold),
              })}
              {week && isWeekPartial(week) && filled ? (
                <span className="block">{tKm('lagNoteShort')}</span>
              ) : null}
            </>
          ) : null
        }
        // §20.2.5 — below 46rem the week navigator gets its own line.
        controlsClassName="w-full justify-between @[46rem]:w-auto"
        controls={
          <>
            <WeekNavigator
              weekStart={page.weekStart}
              onChange={page.setWeekStart}
              disableFuture
            />
            {data && filled && rows.length > 0 ? (
              <NarrowSortSelect
                id={`${KONTROLA_ANCHOR.ponizej}-sort`}
                columns={columns}
                sort={sort}
                onSortChange={setSort}
                className="@[46rem]:hidden"
              />
            ) : null}
          </>
        }
        toolbar={
          // Kept while «Tylko bez wyjaśnienia» empties the list, so it can be undone.
          data && filled && allRows.length > 0 ? (
            <>
              <PlannerChips
                chips={chips}
                active={page.planista}
                onToggle={page.setPlanista}
              />
              <label className="ml-auto inline-flex min-h-[32px] cursor-pointer items-center gap-2 text-xs font-medium text-text">
                <Checkbox
                  checked={onlyUnexplained}
                  onChange={(e) => setOnlyUnexplained(e.target.checked)}
                />
                {t('section.ponizej.onlyUnexplained')}
              </label>
            </>
          ) : null
        }
      >
        <SectionTableBody
          rows={rows}
          columns={columns}
          rowKey={(r) => `${r.vehicleId}:${r.date}`}
          sort={sort}
          onSortChange={setSort}
          onRowClick={open}
          rowAriaLabel={rowAria}
          narrowRow={(r) => ({
            title: (
              <VehicleLabel
                layout="inline"
                plateNumber={r.plateNumber}
                sideNumber={r.sideNumber}
                className="text-text"
              />
            ),
            chip: (
              <span className="rounded-md bg-warning/15 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-warning-dark dark:text-warning">
                {t('value.km', { km: formatKm(r.km) })}
              </span>
            ),
            meta: (
              <>
                <span className="tabular-nums">{dayLabel(r.date)}</span>
                {' · '}
                {r.carrier.name}
                {' · '}
                <PlannerName planner={r.planner} />
              </>
            ),
            extra: <ExplanationState explanation={r.explanation} compact />,
            ariaLabel: rowAria(r),
            onClick: () => open(r),
          })}
          caption={t('section.ponizej.title')}
          isLoading={page.isLoading}
          error={page.error}
          note={
            data && !filled
              ? t('section.ponizej.notFilled', { week: weekLabel })
              : undefined
          }
          calm={t('section.ponizej.allClear')}
          hasFilters={page.hasFilters || onlyUnexplained}
          onClearFilters={() => {
            setOnlyUnexplained(false);
            page.clearFilters();
          }}
        />
      </KontrolaSectionCard>

      <VehicleMonthKmModal
        vehicle={monthTarget?.vehicle ?? null}
        initialMonth={monthTarget?.date ?? null}
        onOpenChange={(o) => {
          if (!o) setMonthTarget(null);
        }}
        lowKmMarks
        kmLowThreshold={data?.thresholds.kmLowThreshold ?? null}
        showSource
      />
    </>
  );
}
