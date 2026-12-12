'use client';

// A carrier list that is a table from `md` and cards below it (docs/14 §27.6,
// §27.10, docs/42 stage 4 — decision 13): «Wyjazdy» and the three «Flota»
// tabs. Both layouts render from the same rows and switch by CSS
// (`hidden md:block` / `md:hidden`) — no difference between server and client,
// no width measuring.
//
// Everything that is not a row is drawn ONCE, outside the two layouts
// (`responsiveListView`, <DataTable>'s own rules): the skeleton (5 table rows
// from `md`, 3 cards below — one branch, `aria-hidden` cards), the error block
// of a failed first load, the empty / empty-by-filter state, and the stale
// banner over rows of a failed refetch. So a retry button, an empty-state
// action or an id never exists twice. «Pokaż więcej» and its live region stay
// with the caller, after this list — also once.

import { Fragment, type ReactNode } from 'react';

import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { responsiveListView, showsStaleBanner } from '@/lib/carrier/responsiveListView';
import type { QueryErrorProps } from '@/lib/query/queryErrorProps';

/** The frame of a non-row state — the table's own frame, so the desktop reads as before. */
const STATE_FRAME = 'rounded-xl border border-border bg-card shadow-card';

export interface ResponsiveListProps<T> extends Partial<QueryErrorProps> {
  rows: T[];
  rowKey: (row: T) => string;
  /** The table (`md` up). */
  columns: DataTableColumn<T>[];
  onRowClick?: (row: T) => void;
  rowAriaLabel?: (row: T) => string;
  /** The phone card of a row — a <ListCard> (`<li>`). */
  renderCard: (row: T) => ReactNode;
  /** First load. */
  isLoading: boolean;
  /** Skeleton rows of the table; default 8 (the <DataTable> default). */
  skeletonRows?: number;
  /** Skeleton cards below `md`; default 3. */
  skeletonCards?: number;
  /** Picks `emptyFiltered` over `empty` when there are no rows. */
  hasActiveFilters?: boolean;
  empty: ReactNode;
  emptyFiltered?: ReactNode;
}

export function ResponsiveList<T>({
  rows,
  rowKey,
  columns,
  onRowClick,
  rowAriaLabel,
  renderCard,
  isLoading,
  skeletonRows = 8,
  skeletonCards = 3,
  hasActiveFilters = false,
  empty,
  emptyFiltered,
  isError = false,
  error,
  onRetry,
  isRetrying,
}: ResponsiveListProps<T>) {
  const facts = { isLoading, isError, rowCount: rows.length };
  const view = responsiveListView(facts);

  if (view === 'loading') {
    return (
      <>
        <div className="hidden md:block">
          <DataTable
            rows={[]}
            columns={columns}
            rowKey={rowKey}
            isLoading
            skeletonRows={skeletonRows}
          />
        </div>
        <ul aria-hidden className="space-y-3 md:hidden">
          {Array.from({ length: skeletonCards }, (_, i) => (
            <li key={i}>
              <Skeleton className="h-32 w-full rounded-lg" />
            </li>
          ))}
        </ul>
      </>
    );
  }

  if (view === 'error') {
    return (
      <div className={STATE_FRAME}>
        <ErrorState error={error} onRetry={onRetry} isRetrying={isRetrying} />
      </div>
    );
  }

  if (view === 'empty') {
    return (
      <div className={STATE_FRAME}>{hasActiveFilters && emptyFiltered ? emptyFiltered : empty}</div>
    );
  }

  return (
    <>
      {showsStaleBanner(facts) ? (
        <ErrorState
          variant="banner"
          className="mb-3"
          error={error}
          onRetry={onRetry}
          isRetrying={isRetrying}
        />
      ) : null}
      <div className="hidden md:block">
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={rowKey}
          onRowClick={onRowClick}
          rowAriaLabel={rowAriaLabel}
        />
      </div>
      <ul role="list" className="space-y-3 md:hidden">
        {rows.map((row) => (
          <Fragment key={rowKey(row)}>{renderCard(row)}</Fragment>
        ))}
      </ul>
    </>
  );
}
