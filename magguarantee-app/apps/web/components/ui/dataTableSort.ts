// Client-side sorting of `<DataTable>` (docs/14 §DataTable «Сортируемые
// заголовки», docs/31 2026-11-04). Framework-free so it is unit-tested in node
// (`dataTableSort.test.ts`) and reused by the narrow «Sortuj» `<Select>` that
// some screens show instead of the table (docs/14 §20.2.5).
//
// Contract:
//   - a column sorts only with `sortValue`; without a sort state (or with an
//     unknown column id) the rows come back in the given order, untouched;
//   - `null` sorts LAST in both directions («—» rows never float to the top);
//   - numbers compare numerically, strings with `localeCompare('pl')`;
//   - equal values keep the input order (`Array.prototype.sort` is stable) —
//     the caller's order (e.g. the api's deterministic default) is the tiebreak;
//   - clicking a new column starts in its default direction (`sortDescFirst`),
//     clicking the active one flips it (two states, no «off»).

export type SortDirection = 'asc' | 'desc';

export interface DataTableSort {
  /** Column id. */
  id: string;
  dir: SortDirection;
}

export type SortValue = string | number | null;

/** The sorting-relevant slice of a `DataTableColumn`. */
export interface SortableColumn<T> {
  id: string;
  sortable?: boolean;
  sortValue?: (row: T) => SortValue;
  sortDescFirst?: boolean;
}

/** Does this column take part in sorting? */
export function isSortableColumn<T>(col: SortableColumn<T>): boolean {
  return col.sortable === true && typeof col.sortValue === 'function';
}

function compareValues(a: SortValue, b: SortValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'pl');
}

/** Returns a new array sorted by `sort`; the input is never mutated. */
export function sortRows<T>(
  rows: readonly T[],
  columns: readonly SortableColumn<T>[],
  sort: DataTableSort | null | undefined,
): T[] {
  const out = [...rows];
  if (!sort) return out;
  const col = columns.find((c) => c.id === sort.id);
  if (!col || !isSortableColumn(col)) return out;
  const value = col.sortValue as (row: T) => SortValue;
  const sign = sort.dir === 'desc' ? -1 : 1;
  const keyed = out.map((row) => ({ row, v: value(row) }));
  keyed.sort((a, b) => {
    const an = a.v === null;
    const bn = b.v === null;
    if (an || bn) return an === bn ? 0 : an ? 1 : -1;
    return sign * compareValues(a.v, b.v);
  });
  return keyed.map((k) => k.row);
}

/** The sort state after activating `col`'s header (or its «Sortuj» picker entry). */
export function nextSort<T>(
  current: DataTableSort | null | undefined,
  col: SortableColumn<T>,
): DataTableSort {
  if (current && current.id === col.id) {
    return { id: col.id, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  }
  return { id: col.id, dir: col.sortDescFirst ? 'desc' : 'asc' };
}

/** `aria-sort` of a sortable `<th>`. */
export function ariaSortOf(
  sort: DataTableSort | null | undefined,
  columnId: string,
): 'ascending' | 'descending' | 'none' {
  if (!sort || sort.id !== columnId) return 'none';
  return sort.dir === 'asc' ? 'ascending' : 'descending';
}

/** `"km:asc"` ⇄ `{ id: 'km', dir: 'asc' }` — the narrow «Sortuj» picker value. */
export function sortToOptionValue(sort: DataTableSort): string {
  return `${sort.id}:${sort.dir}`;
}

export function parseSortOptionValue(value: string): DataTableSort | null {
  const i = value.lastIndexOf(':');
  if (i <= 0) return null;
  const dir = value.slice(i + 1);
  if (dir !== 'asc' && dir !== 'desc') return null;
  return { id: value.slice(0, i), dir };
}
