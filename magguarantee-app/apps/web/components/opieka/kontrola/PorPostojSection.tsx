'use client';

// Section A5 «Porozumienie — postój > N dni» (docs/14 §20.3.2; docs/31 §3
// п. 6–7) — vehicles «na porozumieniu» idle longer than `postojDays`, with the
// Guarantee Watchdog deadline and the working days left («straszyć karą» = the
// deadline and the days to the violation; no new penalty mechanics).
//
// Two counters in one row on purpose: «Postój» counts CALENDAR days (the
// lifecycle clock), «Pozostało» WORKING days (the watchdog) — the labels «dni»
// and «dni rob.» tell them apart. Default sort: urgency (`compareByUrgency`
// semantics — violated first, then by days left; rows without a running
// counter last). A row opens the carrier's «Porozumienia» tab on that vehicle.

import { ArrowRight, CalendarClock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { formatVehicleLabel, type KontrolaPorPostojRow } from '@magguarantee/shared';

import { GuaranteeCountdownBadge } from '@/components/carrier/GuaranteeCountdownBadge';
import type { DataTableColumn } from '@/components/ui/DataTable';
import type { DataTableSort } from '@/components/ui/dataTableSort';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatDayMonthYear } from '@/lib/format/week';
import {
  matchesKontrolaSearch,
  porPostojTone,
  porPostojUrgency,
} from '@/lib/kontrola/metrics';
import { KONTROLA_ANCHOR } from '@/lib/kontrola/url';

import {
  LastReturn,
  PlannerName,
  carrierVehicleHref,
} from './KontrolaCells';
import {
  KontrolaSectionCard,
  NarrowSortSelect,
  SectionTableBody,
} from './KontrolaSection';
import { useKontrolaPage } from './KontrolaPageContext';

const DEFAULT_SORT: DataTableSort = { id: 'left', dir: 'asc' };

export function PorPostojSection() {
  const t = useTranslations('opieka.kontrola');
  const router = useRouter();
  const page = useKontrolaPage();
  const { data } = page;
  const days = data?.thresholds.postojDays ?? 0;

  const [sort, setSort] = useState<DataTableSort>(DEFAULT_SORT);

  const rows = useMemo(
    () => (data?.lists.porPostoj ?? []).filter((r) => matchesKontrolaSearch(r, page.search)),
    [data, page.search],
  );
  const violated = rows.filter((r) => r.watchdog.state === 'violated').length;
  const tone = porPostojTone({ count: rows.length, violated });

  const columns = useMemo<DataTableColumn<KontrolaPorPostojRow>[]>(
    () => [
      {
        id: 'vehicle',
        header: t('col.vehicle'),
        width: 'tight',
        cell: (r) => <VehicleLabel plateNumber={r.plateNumber} sideNumber={r.sideNumber} />,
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
        id: 'postoj',
        header: t('col.postoj'),
        width: 'tight',
        sortable: true,
        sortDescFirst: true,
        sortValue: (r) => r.daysSinceReturn,
        cell: (r) => (
          <span className="tabular-nums">{t('value.days', { n: r.daysSinceReturn })}</span>
        ),
      },
      {
        id: 'lastReturn',
        header: t('col.lastReturn'),
        width: 'tight',
        cell: (r) => <LastReturn row={r} />,
      },
      {
        id: 'deadline',
        header: t('col.deadline'),
        width: 'tight',
        cell: (r) =>
          r.watchdog.deadlineAt ? (
            <span className="tabular-nums">{formatDayMonthYear(r.watchdog.deadlineAt)}</span>
          ) : (
            <span className="text-text-sub">—</span>
          ),
      },
      {
        id: 'left',
        header: t('col.left'),
        width: 'tight',
        sortable: true,
        sortValue: porPostojUrgency,
        cell: (r) => <Countdown row={r} />,
      },
    ],
    [t],
  );

  const href = (r: KontrolaPorPostojRow) =>
    carrierVehicleHref(r.carrier, 'porozumienia', r.vehicleId);
  const rowAria = (r: KontrolaPorPostojRow) =>
    t('row.porPostojAria', { vehicle: formatVehicleLabel(r), carrier: r.carrier.name });

  return (
    <KontrolaSectionCard
      id={KONTROLA_ANCHOR.porPostoj}
      icon={CalendarClock}
      iconClassName={violated > 0 ? 'text-danger' : undefined}
      title={t('section.porPostoj.title', { days })}
      count={data ? rows.length : null}
      countTone={tone}
      controls={
        <>
          {data && rows.length > 0 ? (
            <NarrowSortSelect
              id={`${KONTROLA_ANCHOR.porPostoj}-sort`}
              columns={columns}
              sort={sort}
              onSortChange={setSort}
              className="@[46rem]:hidden"
            />
          ) : null}
          <Link
            href="/employee/opieka/porozumienia"
            className="inline-flex min-h-[32px] items-center gap-1 rounded-sm text-xs font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            {t('section.porPostoj.boardLink')}
            <ArrowRight size={12} aria-hidden />
          </Link>
        </>
      }
    >
      <SectionTableBody
        rows={rows}
        columns={columns}
        rowKey={(r) => r.vehicleId}
        sort={sort}
        onSortChange={setSort}
        onRowClick={(r) => router.push(href(r))}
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
          chip: <Countdown row={r} />,
          meta: (
            <>
              <span className="tabular-nums">{t('value.days', { n: r.daysSinceReturn })}</span>
              {' · '}
              {r.carrier.name}
              {' · '}
              <PlannerName planner={r.planner} />
            </>
          ),
          ariaLabel: rowAria(r),
          href: href(r),
        })}
        caption={t('section.porPostoj.title', { days })}
        isLoading={page.isLoading}
        error={page.error}
        calm={t('section.porPostoj.allClear', { days })}
        hasFilters={page.hasFilters}
        onClearFilters={page.clearFilters}
      />
    </KontrolaSectionCard>
  );
}

/** «Pozostało» — the watchdog chip («N dni rob.»), «—» without a counter. */
function Countdown({ row }: { row: KontrolaPorPostojRow }) {
  return row.watchdog.daysLeft !== null && row.watchdog.deadlineAt !== null ? (
    <GuaranteeCountdownBadge daysLeft={row.watchdog.daysLeft} />
  ) : (
    <span className="text-text-sub">—</span>
  );
}
