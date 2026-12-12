// docs/14 §DataTable «Сортируемые заголовки» (docs/31, 2026-11-04) — the pure
// order logic behind `<DataTable sortable>` and the narrow «Sortuj» select.

import { describe, expect, it } from 'vitest';

import {
  ariaSortOf,
  isSortableColumn,
  nextSort,
  parseSortOptionValue,
  sortRows,
  sortToOptionValue,
  type SortableColumn,
} from './dataTableSort';

interface Row {
  id: string;
  name: string;
  km: number | null;
}

const ROWS: Row[] = [
  { id: 'a', name: 'Łódź', km: 300 },
  { id: 'b', name: 'Bydgoszcz', km: null },
  { id: 'c', name: 'Zabrze', km: 120 },
  { id: 'd', name: 'Alwernia', km: 300 },
];

const COLUMNS: SortableColumn<Row>[] = [
  { id: 'name', sortable: true, sortValue: (r) => r.name },
  { id: 'km', sortable: true, sortValue: (r) => r.km, sortDescFirst: true },
  { id: 'plain' },
  { id: 'flagOnly', sortable: true },
];

const ids = (rows: Row[]) => rows.map((r) => r.id);

describe('sortRows', () => {
  it('no sort state → the input order, as a new array', () => {
    const out = sortRows(ROWS, COLUMNS, null);
    expect(ids(out)).toEqual(['a', 'b', 'c', 'd']);
    expect(out).not.toBe(ROWS);
  });

  it('an unknown or non-sortable column → the input order', () => {
    expect(ids(sortRows(ROWS, COLUMNS, { id: 'nope', dir: 'asc' }))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(sortRows(ROWS, COLUMNS, { id: 'plain', dir: 'asc' }))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(sortRows(ROWS, COLUMNS, { id: 'flagOnly', dir: 'asc' }))).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('strings compare with the Polish collation (Ł after L, before Z)', () => {
    expect(ids(sortRows(ROWS, COLUMNS, { id: 'name', dir: 'asc' }))).toEqual(['d', 'b', 'a', 'c']);
    expect(ids(sortRows(ROWS, COLUMNS, { id: 'name', dir: 'desc' }))).toEqual(['c', 'a', 'b', 'd']);
  });

  it('numbers compare numerically; null is last in BOTH directions', () => {
    expect(ids(sortRows(ROWS, COLUMNS, { id: 'km', dir: 'asc' }))).toEqual(['c', 'a', 'd', 'b']);
    expect(ids(sortRows(ROWS, COLUMNS, { id: 'km', dir: 'desc' }))).toEqual(['a', 'd', 'c', 'b']);
  });

  it('equal values keep the input order (stable) in both directions', () => {
    const asc = ids(sortRows(ROWS, COLUMNS, { id: 'km', dir: 'asc' }));
    const desc = ids(sortRows(ROWS, COLUMNS, { id: 'km', dir: 'desc' }));
    expect(asc.indexOf('a')).toBeLessThan(asc.indexOf('d'));
    expect(desc.indexOf('a')).toBeLessThan(desc.indexOf('d'));
  });

  it('never mutates the input', () => {
    const copy = [...ROWS];
    sortRows(ROWS, COLUMNS, { id: 'name', dir: 'desc' });
    expect(ROWS).toEqual(copy);
  });
});

describe('nextSort / ariaSortOf', () => {
  it('a new column starts in its default direction', () => {
    expect(nextSort(null, COLUMNS[0]!)).toEqual({ id: 'name', dir: 'asc' });
    expect(nextSort({ id: 'name', dir: 'asc' }, COLUMNS[1]!)).toEqual({ id: 'km', dir: 'desc' });
  });

  it('the active column flips (two states, no «off»)', () => {
    expect(nextSort({ id: 'km', dir: 'desc' }, COLUMNS[1]!)).toEqual({ id: 'km', dir: 'asc' });
    expect(nextSort({ id: 'km', dir: 'asc' }, COLUMNS[1]!)).toEqual({ id: 'km', dir: 'desc' });
  });

  it('aria-sort follows the state', () => {
    expect(ariaSortOf(null, 'km')).toBe('none');
    expect(ariaSortOf({ id: 'name', dir: 'asc' }, 'km')).toBe('none');
    expect(ariaSortOf({ id: 'km', dir: 'asc' }, 'km')).toBe('ascending');
    expect(ariaSortOf({ id: 'km', dir: 'desc' }, 'km')).toBe('descending');
  });

  it('a column is sortable only with both `sortable` and `sortValue`', () => {
    expect(COLUMNS.map(isSortableColumn)).toEqual([true, true, false, false]);
  });
});

describe('narrow select value', () => {
  it('round-trips', () => {
    expect(sortToOptionValue({ id: 'porPostoj', dir: 'desc' })).toBe('porPostoj:desc');
    expect(parseSortOptionValue('porPostoj:desc')).toEqual({ id: 'porPostoj', dir: 'desc' });
  });

  it('rejects garbage', () => {
    expect(parseSortOptionValue('km')).toBeNull();
    expect(parseSortOptionValue(':asc')).toBeNull();
    expect(parseSortOptionValue('km:up')).toBeNull();
  });
});
