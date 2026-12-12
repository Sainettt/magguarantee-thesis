'use client';

// Building blocks of the «Kontrola» sections (docs/14 §20.2.4, §20.2.5, §20.4;
// 2026-11-04), modelled on the watchdog board (§12.4):
//
//   <KontrolaSectionCard>  the card: `@container`, `id` + `scroll-mt-20` (the
//                          strip / tiles / comparison cells scroll here),
//                          header (icon · title · count pill · controls),
//                          body; the heading is focusable (`tabIndex=-1`) so a
//                          comparison cell can move focus to its section
//   <SectionTableBody>     the body states in ONE place: loading (5 skeleton
//                          rows), error (`<ErrorState>`), a `role="note"` line
//                          (A6 week not filled), filtered-empty (`SearchX` +
//                          «Wyczyść filtry»), all-clear (`CheckCircle2` calm
//                          line — the section stays, D5), else the rows: a
//                          sortable `<DataTable>` from `@[46rem]` up and
//                          two-line rows below it
//   <NarrowSortSelect>     «Sortuj» `<SearchSelect>` for the narrow rows — the
//                          same columns and state as the table headers

import {
  CheckCircle2,
  Info,
  SearchX,
  type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { forwardRef, useMemo, type ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import {
  isSortableColumn,
  parseSortOptionValue,
  sortRows,
  sortToOptionValue,
  type DataTableSort,
} from '@/components/ui/dataTableSort';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Skeleton } from '@/components/ui/Skeleton';
import type { KontrolaTone } from '@/lib/kontrola/metrics';
import type { QueryErrorProps } from '@/lib/query/queryErrorProps';
import { cn } from '@/lib/utils';

const PILL_TONE: Record<KontrolaTone, string> = {
  neutral: 'bg-input text-text-sub',
  warning: 'bg-warning/15 text-warning-dark dark:text-warning',
  danger: 'bg-danger/15 text-danger-dark dark:text-danger',
};

interface SectionCardProps {
  id: string;
  icon: LucideIcon;
  /** `text-danger` for A5 with a violated row; muted otherwise. */
  iconClassName?: string;
  title: string;
  /** Count pill; omitted → no pill. */
  count?: number | null;
  countTone?: KontrolaTone;
  /** Muted line(s) next to / under the title. */
  sub?: ReactNode;
  /** Right side of the header (week navigator, links, «Sortuj»). */
  controls?: ReactNode;
  /** Extra classes of the controls group (e.g. its own line when narrow). */
  controlsClassName?: string;
  /** A second header row (chips, switches). */
  toolbar?: ReactNode;
  children: ReactNode;
}

export const KontrolaSectionCard = forwardRef<HTMLHeadingElement, SectionCardProps>(
  function KontrolaSectionCard(
    {
      id,
      icon: Icon,
      iconClassName,
      title,
      count,
      countTone = 'neutral',
      sub,
      controls,
      controlsClassName,
      toolbar,
      children,
    },
    headingRef,
  ) {
    const t = useTranslations('opieka.kontrola.section');
    const headingId = `${id}-title`;
    return (
      <section
        id={id}
        aria-labelledby={headingId}
        className="@container scroll-mt-20 rounded-xl border border-border bg-card shadow-card"
      >
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <Icon
            size={16}
            aria-hidden
            className={cn('shrink-0 text-text-sub', iconClassName)}
          />
          <h2
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="rounded-sm text-sm font-bold uppercase tracking-wider text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {title}
          </h2>
          {count != null ? (
            <span
              className={cn(
                'rounded-full px-2 text-xs font-semibold tabular-nums',
                PILL_TONE[count > 0 ? countTone : 'neutral'],
              )}
            >
              <span aria-hidden>{count}</span>
              <span className="sr-only">{t('countAria', { count })}</span>
            </span>
          ) : null}
          {sub ? (
            <span className="min-w-0 text-xs text-text-sub">{sub}</span>
          ) : null}
          {controls ? (
            <div
              className={cn(
                'ml-auto flex flex-wrap items-center gap-2',
                controlsClassName,
              )}
            >
              {controls}
            </div>
          ) : null}
        </header>
        {toolbar ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
            {toolbar}
          </div>
        ) : null}
        {children}
      </section>
    );
  },
);

/** The calm «all clear» line (§20.4 «Секция пуста»). */
export function SectionCalm({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 px-4 py-6 text-sm text-text-sub">
      <CheckCircle2 size={16} aria-hidden className="shrink-0 text-success" />
      {children}
    </p>
  );
}

/** An informational line — not an alarm (§20.4 «A6: неделя не заполнена»). */
export function SectionNote({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="flex items-center gap-1.5 px-4 py-6 text-xs text-text-sub">
      <Info size={14} aria-hidden className="shrink-0" />
      {children}
    </p>
  );
}

/** Filtered-empty — distinct from «all clear» (§20.4, §12.4). */
export function SectionFilteredEmpty({ onClear }: { onClear: () => void }) {
  const t = useTranslations('opieka.kontrola');
  return (
    <EmptyState
      icon={SearchX}
      title={t('section.filteredEmptyTitle')}
      message={t('section.filteredEmptyMessage')}
      className="py-8"
      action={
        <Button type="button" variant="outline" size="sm" onClick={onClear}>
          {t('filters.clear')}
        </Button>
      }
    />
  );
}

export function SectionSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2 p-4" aria-hidden>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}

/**
 * «Sortuj» for the narrow layout — every sortable column, both directions. A
 * `<SearchSelect>` (docs/41 stage 5c) without an «all» row: every value is an
 * order. `id` — one per section (several sections share the page).
 */
export function NarrowSortSelect<T>({
  id,
  columns,
  sort,
  onSortChange,
  className,
}: {
  id: string;
  columns: readonly DataTableColumn<T>[];
  sort: DataTableSort;
  onSortChange: (next: DataTableSort) => void;
  className?: string;
}) {
  const t = useTranslations('opieka.kontrola.section');
  const options = useMemo<SearchSelectOption[]>(
    () =>
      columns.filter(isSortableColumn).flatMap((col) => {
        const name = col.sortLabel ?? (typeof col.header === 'string' ? col.header : col.id);
        return (['asc', 'desc'] as const).map((dir) => ({
          value: sortToOptionValue({ id: col.id, dir }),
          label: t(dir === 'asc' ? 'sortOptionAsc' : 'sortOptionDesc', { column: name }),
        }));
      }),
    [columns, t],
  );
  return (
    <SearchSelect
      id={id}
      ariaLabel={t('sort')}
      className={cn('h-9 w-auto max-w-[14rem] text-xs', className)}
      value={sortToOptionValue(sort)}
      onChange={(value) => {
        const next = parseSortOptionValue(value);
        if (next) onSortChange(next);
      }}
      options={options}
    />
  );
}

/** One two-line row of the narrow layout (§20.2.5). */
export interface NarrowRow {
  /** Line 1, left: the vehicle — inline <VehicleLabel> («WGM1234 · 117»). */
  title: ReactNode;
  /** Line 1, right: the section's chip (km, countdown, days). */
  chip: ReactNode;
  /** Line 2: day / last return · carrier · planista (truncated). */
  meta: ReactNode;
  /** Optional trailing element on line 2 (A6 explanation state). */
  extra?: ReactNode;
  ariaLabel: string;
  /** Navigation target, or… */
  href?: string;
  /** …an in-page action (A6 opens the month modal). */
  onClick?: () => void;
}

const NARROW_ROW =
  'flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ' +
  'hover:bg-brand-50 dark:hover:bg-brand/10 ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand';

function NarrowRowContent({ row }: { row: NarrowRow }) {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{row.title}</span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-xs text-text-sub">{row.meta}</span>
          {row.extra ? <span className="shrink-0">{row.extra}</span> : null}
        </span>
      </span>
      <span className="shrink-0">{row.chip}</span>
    </>
  );
}

export interface SectionTableBodyProps<T> {
  rows: readonly T[];
  columns: DataTableColumn<T>[];
  rowKey: (row: T) => string;
  sort: DataTableSort;
  onSortChange: (next: DataTableSort) => void;
  onRowClick?: (row: T) => void;
  rowAriaLabel?: (row: T) => string;
  rowClassName?: (row: T) => string | undefined;
  /**
   * The narrow two-line rendering of a row (below `@[46rem]`). Omitted → the
   * table at every width (it scrolls inside the card, never the page).
   */
  narrowRow?: (row: T) => NarrowRow;
  /** Table caption (sr-only) — the section title. */
  caption: string;
  isLoading: boolean;
  error: QueryErrorProps & { hasData: boolean };
  /** `role="note"` text replacing the rows (A6 week not filled). */
  note?: ReactNode;
  /** The calm line of an empty section. */
  calm: ReactNode;
  /** Filters (URL or search) narrow the rows → filtered-empty, not calm. */
  hasFilters: boolean;
  onClearFilters: () => void;
}

export function SectionTableBody<T>({
  rows,
  columns,
  rowKey,
  sort,
  onSortChange,
  onRowClick,
  rowAriaLabel,
  rowClassName,
  narrowRow,
  caption,
  isLoading,
  error,
  note,
  calm,
  hasFilters,
  onClearFilters,
}: SectionTableBodyProps<T>) {
  if (isLoading) return <SectionSkeleton />;
  if (error.isError && !error.hasData) {
    return (
      <ErrorState
        error={error.error}
        onRetry={error.onRetry}
        isRetrying={error.isRetrying}
        className="py-8"
      />
    );
  }
  if (note) return <SectionNote>{note}</SectionNote>;
  if (rows.length === 0) {
    return hasFilters ? (
      <SectionFilteredEmpty onClear={onClearFilters} />
    ) : (
      <SectionCalm>{calm}</SectionCalm>
    );
  }
  const table = (
    <DataTable
      rows={[...rows]}
      columns={columns}
      rowKey={rowKey}
      sort={sort}
      onSortChange={onSortChange}
      onRowClick={onRowClick}
      rowAriaLabel={rowAriaLabel}
      rowClassName={rowClassName}
      caption={caption}
      className="rounded-none rounded-b-xl border-0 shadow-none"
    />
  );
  if (!narrowRow) return table;
  const narrowRows = sortRows(rows, columns, sort);
  return (
    <>
      <div className="hidden @[46rem]:block">{table}</div>
      <ul className="divide-y divide-border @[46rem]:hidden">
        {narrowRows.map((row) => {
          const r = narrowRow(row);
          return (
            <li key={rowKey(row)}>
              {r.href ? (
                <Link href={r.href} aria-label={r.ariaLabel} className={NARROW_ROW}>
                  <NarrowRowContent row={r} />
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={r.onClick}
                  aria-label={r.ariaLabel}
                  className={NARROW_ROW}
                >
                  <NarrowRowContent row={r} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
