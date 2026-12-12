'use client';

// «Planiści — tydzień {week}» (docs/14 §20.3.4; docs/31 §3 п. 13) — the weekly
// planista rating next to the explanations: vehicles of the planista in the
// view, his days below the threshold in the selected week, of them without an
// explanation. Opiekunowie and admin only (the whole page is theirs).
//
// The planista's name is a `<button aria-pressed>` that sets the GLOBAL
// `?planista=` (same as the chips); the pressed row is highlighted. Default
// sort: days ↓; «Bez planisty» stays the last row whatever the sort (its sort
// values are `null`). A week nobody filled yet shows the A6 note, not zeros.

import { UserRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import type { KontrolaPlanistaRow } from '@magguarantee/shared';

import type { DataTableColumn } from '@/components/ui/DataTable';
import type { DataTableSort } from '@/components/ui/dataTableSort';
import {
  isWeekFilled,
  planistaFilterValue,
  weekShortLabel,
} from '@/lib/kontrola/metrics';
import { KONTROLA_ANCHOR } from '@/lib/kontrola/url';
import { cn } from '@/lib/utils';

import { KontrolaSectionCard, SectionTableBody } from './KontrolaSection';
import { useKontrolaPage } from './KontrolaPageContext';

const DEFAULT_SORT: DataTableSort = { id: 'days', dir: 'desc' };

export function PlannersSection() {
  const t = useTranslations('opieka.kontrola');
  const page = useKontrolaPage();
  const { data, planista, setPlanista } = page;
  const [sort, setSort] = useState<DataTableSort>(DEFAULT_SORT);

  const week = data?.week;
  const filled = week ? isWeekFilled(week) : true;
  const weekLabel = week ? weekShortLabel(week.key) : '';
  const allRows = useMemo(() => data?.rating ?? [], [data]);
  // §20.4 «Секция пуста» — nobody below the threshold this week → calm line.
  const rows = allRows.some((r) => r.days > 0) ? allRows : [];

  const columns = useMemo<DataTableColumn<KontrolaPlanistaRow>[]>(
    () => [
      {
        id: 'planista',
        header: t('col.planista'),
        sortable: true,
        sortValue: (r) => r.planner?.name ?? null,
        cell: (r) => {
          const value = planistaFilterValue(r.planner);
          const pressed = planista === value;
          const name = r.planner?.name ?? t('value.noPlanista');
          return (
            <button
              type="button"
              aria-pressed={pressed}
              aria-label={t('planners.filterAria', { name })}
              onClick={() => setPlanista(pressed ? null : value)}
              className={cn(
                'rounded-sm text-left font-medium text-text hover:text-brand hover:underline',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                r.planner === null && 'italic text-text-sub',
              )}
            >
              {name}
            </button>
          );
        },
      },
      {
        id: 'vehicles',
        header: t('col.vehicles'),
        align: 'right',
        width: 'tight',
        sortable: true,
        sortDescFirst: true,
        sortValue: (r) => (r.planner ? r.vehicles : null),
        cell: (r) => <span className="tabular-nums">{r.vehicles}</span>,
      },
      {
        id: 'days',
        header: t('col.daysBelow'),
        align: 'right',
        width: 'tight',
        sortable: true,
        sortDescFirst: true,
        sortValue: (r) => (r.planner ? r.days : null),
        cell: (r) => <span className="tabular-nums">{r.days}</span>,
      },
      {
        id: 'unexplained',
        header: t('col.unexplained'),
        align: 'right',
        width: 'tight',
        sortable: true,
        sortDescFirst: true,
        sortValue: (r) => (r.planner ? r.unexplained : null),
        cell: (r) => (
          <span
            className={cn(
              'tabular-nums',
              r.unexplained > 0 && 'font-semibold text-warning-dark dark:text-warning',
            )}
          >
            {r.unexplained}
          </span>
        ),
      },
    ],
    [t, planista, setPlanista],
  );

  return (
    <KontrolaSectionCard
      id={KONTROLA_ANCHOR.planners}
      icon={UserRound}
      title={t('section.planners.title', { week: weekLabel })}
    >
      <SectionTableBody
        rows={rows}
        columns={columns}
        rowKey={(r) => planistaFilterValue(r.planner)}
        rowClassName={(r) =>
          planista === planistaFilterValue(r.planner)
            ? 'bg-brand-50/40 dark:bg-brand/10'
            : undefined
        }
        sort={sort}
        onSortChange={setSort}
        caption={t('section.planners.title', { week: weekLabel })}
        isLoading={page.isLoading}
        error={page.error}
        note={
          data && !filled
            ? t('section.ponizej.notFilled', { week: weekLabel })
            : undefined
        }
        calm={t('section.planners.allClear')}
        hasFilters={page.hasFilters && allRows.length === 0}
        onClearFilters={page.clearFilters}
      />
    </KontrolaSectionCard>
  );
}
