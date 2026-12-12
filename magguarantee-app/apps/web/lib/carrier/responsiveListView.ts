// Which state a carrier list shows (docs/14 §27.6, §27.10, docs/42 stage 4):
// «Wyjazdy» and the three «Flota» tabs are a table from `md` and cards below
// it, both rendered from the same rows and switched by CSS. The states that are
// not rows — loading, a failed first load, empty — are drawn ONCE, outside the
// two layouts (<ResponsiveList>), so nothing (a retry button, an action, an
// id) exists twice. The rules are <DataTable>'s own, so the desktop reads as
// before:
//   - loading (first load) → skeleton;
//   - rows → the rows, plus the stale banner above them when a refetch failed;
//   - no rows and a failure → the error block (never «no data yet»);
//   - no rows → empty (or empty-by-filter, chosen by the caller).
//
// Pure, unit-tested (`responsiveListView.test.ts`).

export type ResponsiveListView = 'loading' | 'error' | 'empty' | 'rows';

export interface ResponsiveListFacts {
  isLoading: boolean;
  isError: boolean;
  rowCount: number;
}

export function responsiveListView({
  isLoading,
  isError,
  rowCount,
}: ResponsiveListFacts): ResponsiveListView {
  if (isLoading) return 'loading';
  if (rowCount > 0) return 'rows';
  return isError ? 'error' : 'empty';
}

/** A refetch failed while rows are still on screen — they may be stale. */
export function showsStaleBanner({ isLoading, isError, rowCount }: ResponsiveListFacts): boolean {
  return !isLoading && isError && rowCount > 0;
}
