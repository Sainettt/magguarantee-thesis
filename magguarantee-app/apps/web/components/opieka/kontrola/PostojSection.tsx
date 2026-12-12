'use client';

// Section A4 «Postój > N dni» (docs/14 §20.3.3; docs/31 §3 п. 5–6, п. 20) —
// vehicles whose lifecycle idle clock (CALENDAR days since the last zjazd)
// exceeds `postojDays`: «kogo ścigać». A vehicle without a completed wyjazd is
// `bez_wyjazdu` — no clock, never listed here (2026-11-12). The status badge
// shows whether it is «Stojąca», «Długo stojąca» or «Do usunięcia»; a
// `Handshake` marks a vehicle that is also in A5.
//
// Same «Planiści:» chips as A6 (GLOBAL `?planista=`, counted on this list).
// Default sort: postój ↓. A row opens the vehicle's detail in the carrier
// drill-down (`?tab=vehicles&vehicleId=`).

import { CircleParking } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { formatVehicleLabel, type KontrolaPostojRow } from '@magguarantee/shared';

import { VehicleStatusBadge } from '@/components/carrier/VehicleStatusBadge';
import type { DataTableColumn } from '@/components/ui/DataTable';
import type { DataTableSort } from '@/components/ui/dataTableSort';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  matchesKontrolaSearch,
  plannerChipsFromRows,
  postojTone,
} from '@/lib/kontrola/metrics';
import { KONTROLA_ANCHOR } from '@/lib/kontrola/url';

import {
  AgreementMark,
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
import { PlannerChips } from './PlannerChips';

const DEFAULT_SORT: DataTableSort = { id: 'postoj', dir: 'desc' };

export function PostojSection() {
  const t = useTranslations('opieka.kontrola');
  const router = useRouter();
  const page = useKontrolaPage();
  const { data } = page;
  const days = data?.thresholds.postojDays ?? 0;

  const [sort, setSort] = useState<DataTableSort>(DEFAULT_SORT);

  const allRows = useMemo(() => data?.lists.postoj ?? [], [data]);
  const rows = useMemo(
    () => allRows.filter((r) => matchesKontrolaSearch(r, page.search)),
    [allRows, page.search],
  );
  const chips = useMemo(() => plannerChipsFromRows(allRows), [allRows]);

  const columns = useMemo<DataTableColumn<KontrolaPostojRow>[]>(
    () => [
      {
        id: 'vehicle',
        header: t('col.vehicle'),
        width: 'tight',
        cell: (r) => (
          <span className="inline-flex items-center gap-1.5">
            <VehicleLabel plateNumber={r.plateNumber} sideNumber={r.sideNumber} />
            {r.porozumienie ? <AgreementMark /> : null}
          </span>
        ),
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
        sortable: true,
        sortValue: (r) => r.anchorAt,
        cell: (r) => <LastReturn row={r} />,
      },
      {
        id: 'status',
        header: t('col.status'),
        width: 'tight',
        cell: (r) => (
          <VehicleStatusBadge status={r.lifecycleStatus} daysSinceReturn={r.daysSinceReturn} />
        ),
      },
    ],
    [t],
  );

  const href = (r: KontrolaPostojRow) => carrierVehicleHref(r.carrier, 'vehicles', r.vehicleId);
  const rowAria = (r: KontrolaPostojRow) =>
    t('row.postojAria', { vehicle: formatVehicleLabel(r), carrier: r.carrier.name });

  return (
    <KontrolaSectionCard
      id={KONTROLA_ANCHOR.postoj}
      icon={CircleParking}
      title={t('section.postoj.title', { days })}
      count={data ? rows.length : null}
      countTone={postojTone(rows.length)}
      controls={
        data && rows.length > 0 ? (
          <NarrowSortSelect
            id={`${KONTROLA_ANCHOR.postoj}-sort`}
            columns={columns}
            sort={sort}
            onSortChange={setSort}
            className="@[46rem]:hidden"
          />
        ) : null
      }
      toolbar={
        chips.length > 0 ? (
          <PlannerChips chips={chips} active={page.planista} onToggle={page.setPlanista} />
        ) : null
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
            <>
              <VehicleLabel
                layout="inline"
                plateNumber={r.plateNumber}
                sideNumber={r.sideNumber}
                className="text-text"
              />
              {r.porozumienie ? <AgreementMark className="ml-1.5 align-middle" /> : null}
            </>
          ),
          chip: (
            <span className="rounded-md bg-warning/15 px-2 py-0.5 text-xs font-semibold tabular-nums text-warning-dark dark:text-warning">
              {t('value.days', { n: r.daysSinceReturn })}
            </span>
          ),
          meta: (
            <>
              <LastReturn row={r} />
              {' · '}
              {r.carrier.name}
              {' · '}
              <PlannerName planner={r.planner} />
            </>
          ),
          ariaLabel: rowAria(r),
          href: href(r),
        })}
        caption={t('section.postoj.title', { days })}
        isLoading={page.isLoading}
        error={page.error}
        calm={t('section.postoj.allClear', { days })}
        hasFilters={page.hasFilters}
        onClearFilters={page.clearFilters}
      />
    </KontrolaSectionCard>
  );
}
