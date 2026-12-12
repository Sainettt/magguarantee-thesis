'use client';

// «Przewoźnicy — porównanie» (docs/14 §20.3.5; docs/31 §3 п. 15–16) — one row
// per carrier of the view with A1–A6. Sort lives in the URL (`?sort=<key>` /
// `?sort=-<key>`, default `obsadzenie` ↑ — the worst on top); carriers without
// «włączone» vehicles («—» in every share) stay last in both directions.
//
// Cells:
//   - A1 / A2 / A3 — links into `/employee/vehicles?carrier=<id>&inRoute=0`
//     (`gps=0`, `agreement=0`): the vehicles OUTSIDE the indicator. Rendered as
//     a link only when there is such a vehicle (`count < total`);
//   - A6 / A5 / A4 — `<button>`s: set `?carrier=` and scroll (and move focus)
//     to their section. Rendered as a button only when the value is > 0;
//   - a broken threshold (A1 / A2) — danger tone + a STATIC `AlertTriangle`;
//     A5 with a violated row — danger tone, `title` «w tym {n} po terminie».
//     Nothing in this table blinks.
// The row itself is NOT clickable (no `onRowClick`): it already holds links
// and buttons, and nesting them in a `role="button"` row is invalid. Admin
// gets the «Opiekun» column (п. 15).
//
// Narrow (< 56rem of the card, §20.2.5): card-rows — the name (link) and
// «Ciągniki n», then a 3 × 2 grid of the same cells; sort via «Sortuj».

import { AlertTriangle, Building2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo, type ReactNode } from 'react';
import type { KontrolaComparisonRow, KontrolaRatio } from '@magguarantee/shared';

import type { DataTableColumn } from '@/components/ui/DataTable';
import type { DataTableSort } from '@/components/ui/dataTableSort';
import { sortRows } from '@/components/ui/dataTableSort';
import {
  comparisonSortDescFirst,
  comparisonSortValue,
  isWeekFilled,
  matchesKontrolaSearch,
  porPostojTone,
  postojTone,
  ponizejTone,
  ratioAlarm,
  ratioPercent,
  type KontrolaTone,
} from '@/lib/kontrola/metrics';
import { KONTROLA_ANCHOR, type ComparisonSortKey } from '@/lib/kontrola/url';
import { cn } from '@/lib/utils';
import { vehiclesListHref } from '@/lib/vehicles-filter';

import {
  KontrolaSectionCard,
  NarrowSortSelect,
  SectionTableBody,
} from './KontrolaSection';
import { useKontrolaPage } from './KontrolaPageContext';

const VALUE_TONE: Record<KontrolaTone, string> = {
  neutral: 'text-text',
  warning: 'font-semibold text-warning-dark dark:text-warning',
  danger: 'font-semibold text-danger-dark dark:text-danger',
};

const CELL_LINK =
  'inline-flex min-h-[32px] items-center gap-1 rounded-sm tabular-nums underline-offset-2 hover:underline ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand';

interface ComparisonSectionProps {
  sort: DataTableSort;
  onSortChange: (next: DataTableSort) => void;
}

export function ComparisonSection({ sort, onSortChange }: ComparisonSectionProps) {
  const t = useTranslations('opieka.kontrola');
  const tOpieka = useTranslations('opieka');
  const page = useKontrolaPage();
  const { data, isAdmin, focusCarrierSection } = page;
  const filled = data ? isWeekFilled(data.week) : true;

  const rows = useMemo(
    () => (data?.comparison ?? []).filter((r) => matchesKontrolaSearch(r, page.search)),
    [data, page.search],
  );

  const columns = useMemo<DataTableColumn<KontrolaComparisonRow>[]>(() => {
    const col = (
      id: ComparisonSortKey,
      header: string,
      cell: (r: KontrolaComparisonRow) => ReactNode,
      extra: Partial<DataTableColumn<KontrolaComparisonRow>> = {},
    ): DataTableColumn<KontrolaComparisonRow> => ({
      id,
      header,
      cell,
      sortable: true,
      sortValue: (r) => comparisonSortValue(id, r),
      sortDescFirst: comparisonSortDescFirst(id),
      ...extra,
    });
    const list: DataTableColumn<KontrolaComparisonRow>[] = [
      col(
        'nazwa',
        t('col.carrier'),
        (r) => (
          <Link
            href={`/employee/opieka/carriers/${encodeURIComponent(r.carrier.login)}`}
            className="rounded-sm font-medium text-text hover:text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {r.carrier.name}
          </Link>
        ),
        { width: 'flex' },
      ),
    ];
    if (isAdmin) {
      list.push(
        col('opiekun', t('col.opiekun'), (r) =>
          r.opiekun ? r.opiekun.name : <span className="text-text-sub">{t('value.noOpiekun')}</span>,
        ),
      );
    }
    list.push(
      col('auta', t('col.vehicles'), (r) => <span className="tabular-nums">{r.vehicles}</span>, {
        align: 'right',
        width: 'tight',
      }),
      col(
        'obsadzenie',
        t('col.obsadzenie'),
        (r) => (
          <RatioCell
            ratio={r.obsadzenie}
            carrier={r.carrier.name}
            label={t('col.obsadzenie')}
            href={vehiclesListHref({ carrierId: r.carrier.id, inRoute: false })}
            alarmable
          />
        ),
        { align: 'right', width: 'tight' },
      ),
      col(
        'gps',
        t('col.gps'),
        (r) => (
          <RatioCell
            ratio={r.gps}
            carrier={r.carrier.name}
            label={t('col.gps')}
            href={vehiclesListHref({ carrierId: r.carrier.id, gps: false })}
            alarmable
          />
        ),
        { align: 'right', width: 'tight' },
      ),
      col(
        'porozumienie',
        t('col.porozumienie'),
        (r) => (
          <RatioCell
            ratio={r.porozumienie}
            carrier={r.carrier.name}
            label={t('col.porozumienie')}
            href={vehiclesListHref({ carrierId: r.carrier.id, agreement: false })}
            asFraction
          />
        ),
        { align: 'right', width: 'tight' },
      ),
      col(
        'ponizej',
        t('col.ponizej'),
        (r) => (
          <CountCell
            value={filled ? r.ponizej.days : null}
            tone={ponizejTone(r.ponizej.days, filled)}
            second={
              filled && r.ponizej.unexplained > 0
                ? t('value.unexplainedShort', { n: r.ponizej.unexplained })
                : undefined
            }
            ariaLabel={t('compare.sectionAria', {
              carrier: r.carrier.name,
              label: t('col.ponizej'),
              value: filled ? r.ponizej.days : '—',
            })}
            onActivate={() => focusCarrierSection(r.carrier.id, KONTROLA_ANCHOR.ponizej)}
          />
        ),
        { align: 'right', width: 'tight' },
      ),
      col(
        'porPostoj',
        t('col.porPostoj'),
        (r) => (
          <CountCell
            value={r.porPostoj.count}
            tone={porPostojTone(r.porPostoj)}
            title={
              r.porPostoj.violated > 0
                ? t('value.overdueTitle', { n: r.porPostoj.violated })
                : undefined
            }
            ariaLabel={t('compare.sectionAria', {
              carrier: r.carrier.name,
              label: t('col.porPostoj'),
              value: r.porPostoj.count,
            })}
            onActivate={() => focusCarrierSection(r.carrier.id, KONTROLA_ANCHOR.porPostoj)}
          />
        ),
        { align: 'right', width: 'tight' },
      ),
      col(
        'postoj',
        t('col.postoj'),
        (r) => (
          <CountCell
            value={r.postoj.count}
            tone={postojTone(r.postoj.count)}
            ariaLabel={t('compare.sectionAria', {
              carrier: r.carrier.name,
              label: t('col.postoj'),
              value: r.postoj.count,
            })}
            onActivate={() => focusCarrierSection(r.carrier.id, KONTROLA_ANCHOR.postoj)}
          />
        ),
        { align: 'right', width: 'tight' },
      ),
    );
    return list;
  }, [t, isAdmin, filled, focusCarrierSection]);

  const narrowRows = useMemo(() => sortRows(rows, columns, sort), [rows, columns, sort]);
  const colById = (id: ComparisonSortKey) => columns.find((c) => c.id === id);

  return (
    <KontrolaSectionCard
      id={KONTROLA_ANCHOR.comparison}
      icon={Building2}
      title={t('section.compare.title')}
      count={data ? rows.length : null}
      controls={
        data && rows.length > 0 ? (
          <NarrowSortSelect
            id={`${KONTROLA_ANCHOR.comparison}-sort`}
            columns={columns}
            sort={sort}
            onSortChange={onSortChange}
            className="@[56rem]:hidden"
          />
        ) : null
      }
    >
      {/* Wide: the sortable table. Narrow: the card-rows below. Both read the
          same rows, columns and (URL) sort. */}
      <div className={cn(data && rows.length > 0 && 'hidden @[56rem]:block')}>
        <SectionTableBody
          rows={rows}
          columns={columns}
          rowKey={(r) => r.carrier.id}
          sort={sort}
          onSortChange={onSortChange}
          caption={t('section.compare.title')}
          isLoading={page.isLoading}
          error={page.error}
          // Unreachable in practice — a scope without carriers gets the page
          // empty state; kept so the body never renders blank.
          calm={tOpieka('emptyTitle')}
          hasFilters={page.hasFilters}
          onClearFilters={page.clearFilters}
        />
      </div>
      {data && rows.length > 0 ? (
        <ul className="divide-y divide-border @[56rem]:hidden">
          {narrowRows.map((r) => {
            const mini = (id: ComparisonSortKey, label: string) => {
              const c = colById(id);
              return (
                <div className="flex min-w-0 flex-col items-start gap-0.5">
                  <span className="text-[11px] font-medium uppercase tracking-wide text-text-sub">
                    {label}
                  </span>
                  <span className="text-sm">{c?.cell(r)}</span>
                </div>
              );
            };
            const days = data.thresholds.postojDays;
            return (
              <li key={r.carrier.id} className="px-4 py-3">
                <div className="mb-2 flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate">{colById('nazwa')?.cell(r)}</span>
                  <span className="shrink-0 text-xs tabular-nums text-text-sub">
                    {t('value.vehiclesCount', { n: r.vehicles })}
                  </span>
                </div>
                {isAdmin ? (
                  <p className="mb-2 truncate text-xs text-text-sub">
                    {t('col.opiekun')}: {r.opiekun?.name ?? t('value.noOpiekun')}
                  </p>
                ) : null}
                <div className="grid grid-cols-3 gap-x-3 gap-y-2">
                  {mini('obsadzenie', t('metricShort.obsadzenie'))}
                  {mini('gps', t('metricShort.gps'))}
                  {mini('porozumienie', t('metricShort.porozumienie'))}
                  {mini('ponizej', t('metricShort.ponizej'))}
                  {mini('porPostoj', t('metricShort.porPostoj', { days }))}
                  {mini('postoj', t('metricShort.postoj', { days }))}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </KontrolaSectionCard>
  );
}

/** A1 / A2 / A3 cell — `floor(%)` (or «n / total»), a link to the vehicles outside. */
function RatioCell({
  ratio,
  carrier,
  label,
  href,
  alarmable = false,
  asFraction = false,
}: {
  ratio: KontrolaRatio;
  carrier: string;
  label: string;
  href: string;
  /** A1 / A2 — a broken threshold is danger-toned with a static icon. */
  alarmable?: boolean;
  /** A3 — «4 / 12» instead of a percentage. */
  asFraction?: boolean;
}) {
  const t = useTranslations('opieka.kontrola');
  const pct = ratioPercent(ratio);
  if (pct === null) return <span className="text-text-sub">—</span>;
  const alarm = alarmable && ratioAlarm(ratio);
  const value = asFraction
    ? t('tile.ratio', { n: ratio.count, total: ratio.total })
    : t('value.pct', { pct });
  const content = (
    <>
      {alarm ? (
        // Static — tables never blink (§20.5).
        <AlertTriangle size={12} aria-hidden className="shrink-0 text-danger" />
      ) : null}
      {value}
    </>
  );
  const tone = alarm ? VALUE_TONE.danger : VALUE_TONE.neutral;
  if (ratio.count >= ratio.total) {
    return <span className={cn('inline-flex items-center gap-1 tabular-nums', tone)}>{content}</span>;
  }
  return (
    <Link
      href={href}
      aria-label={t('compare.listAria', { carrier, label, value })}
      className={cn(CELL_LINK, tone)}
    >
      {content}
    </Link>
  );
}

/** A6 / A5 / A4 cell — the count; a button (filter + scroll) when > 0. */
function CountCell({
  value,
  tone,
  second,
  title,
  ariaLabel,
  onActivate,
}: {
  /** `null` → «—» (A6 week not filled). */
  value: number | null;
  tone: KontrolaTone;
  /** A6 — «{n} bez wyj.» under the number. */
  second?: string;
  title?: string;
  ariaLabel: string;
  onActivate: () => void;
}) {
  if (value === null) return <span className="text-text-sub">—</span>;
  const body = (
    <span className="inline-flex flex-col items-end leading-tight">
      <span className={cn('tabular-nums', VALUE_TONE[tone])}>{value}</span>
      {second ? (
        <span className="text-xs text-warning-dark dark:text-warning">{second}</span>
      ) : null}
    </span>
  );
  if (value <= 0) return body;
  return (
    <button
      type="button"
      title={title}
      aria-label={ariaLabel}
      onClick={onActivate}
      className={cn(CELL_LINK, 'justify-end text-right')}
    >
      {body}
    </button>
  );
}

