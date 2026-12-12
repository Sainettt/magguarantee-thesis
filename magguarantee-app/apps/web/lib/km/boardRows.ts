// Pure helpers for the weekly km-board rows (docs/14 §20.7.4 / §20.7.5,
// docs/31 §5.5): the «dni poniżej progu» counts, the «Grupuj» / «Sortuj»
// arrangement of the rows and the URL params that carry both.
//
// Framework-free (no React, no next-intl) so the rules are unit-tested in node
// (`boardRows.test.ts`). The low-km classification itself is the api's
// (`cell.lowKm`, docs/13 «Классификация дней») — never recomputed here.

import {
  roundKm,
  type VehicleKmBoardItemDto,
  type VehicleKmCellDto,
} from '@magguarantee/shared';

/** «Grupuj» — `?group=` (§20.7.4). */
export const KM_GROUP_BY = ['none', 'carrier', 'planista'] as const;
export type KmGroupBy = (typeof KM_GROUP_BY)[number];

/** «Sortuj» — `?sort=` (§20.7.4); `default` is the absent param. */
export const KM_SORT = ['default', 'low'] as const;
export type KmSort = (typeof KM_SORT)[number];

/** `?group=` → a known grouping, else the board's default. */
export function parseKmGroupBy(
  param: string | null | undefined,
  fallback: KmGroupBy,
): KmGroupBy {
  return (KM_GROUP_BY as readonly string[]).includes(param ?? '')
    ? (param as KmGroupBy)
    : fallback;
}

/** `?sort=low` → `low`; anything else (absent, unknown) → `default`. */
export function parseKmSort(param: string | null | undefined): KmSort {
  return param === 'low' ? 'low' : 'default';
}

/**
 * «{n} z {total} ciągników uzupełnionych» (edit board) — the row has at least
 * one RECORDED day (`drove` / `idle`). A past Sunday shown as «nie jeździ
 * (domyślnie)» is not a record (`state = null`, docs/14 §23.3) and does not
 * make a row «uzupełniony».
 */
export function isFilledRow(item: Pick<VehicleKmBoardItemDto, 'cells'>): boolean {
  return item.cells.some((c) => c.state != null);
}

/** «Tylko jeżdżące» — the row has at least one `drove` day (never a default Sunday). */
export function isDrivingRow(item: Pick<VehicleKmBoardItemDto, 'cells'>): boolean {
  return item.cells.some((c) => c.state === 'drove');
}

/** A cell the api marked «poniżej progu» (`drove`, `km < próg`, guarantee day). */
export function isLowKmCell(cell: VehicleKmCellDto): boolean {
  return cell.lowKm === true;
}

/** Days below the threshold in the row's week. */
export function lowKmCount(item: VehicleKmBoardItemDto): number {
  return item.cells.filter(isLowKmCell).length;
}

/** Days below the threshold the planista has not explained yet. */
export function unexplainedLowKmCount(item: VehicleKmBoardItemDto): number {
  return item.cells.filter((c) => isLowKmCell(c) && !c.explanation).length;
}

/** «PONIŻEJ PROGU» tile — days below the threshold and the unexplained ones. */
export function lowKmTotals(items: readonly VehicleKmBoardItemDto[]): {
  low: number;
  unexplained: number;
} {
  let low = 0;
  let unexplained = 0;
  for (const item of items) {
    low += lowKmCount(item);
    unexplained += unexplainedLowKmCount(item);
  }
  return { low, unexplained };
}

/** One block of the grouped grid (§7.8.1, by carrier or by planista). */
export interface KmRowGroup {
  /** Stable React key — the carrier / planner id, {@link NO_GROUP_KEY} when missing. */
  key: string;
  /** Carrier id / planner id; `null` = no carrier / «Bez planisty». */
  id: string | null;
  /** Display name; `null` when the api has none (the caller renders a fallback). */
  name: string | null;
  items: VehicleKmBoardItemDto[];
  /** Σ km of the block's rows this week. */
  kmSum: number;
  /** Days below the threshold in the block this week. */
  low: number;
}

export type KmBoardLayout =
  | { grouped: false; rows: VehicleKmBoardItemDto[] }
  | {
      grouped: true;
      groupBy: Exclude<KmGroupBy, 'none'>;
      groups: KmRowGroup[];
    };

/** Key of the block for rows without a carrier / without a planista. */
export const NO_GROUP_KEY = '__none__';

const collator = new Intl.Collator('pl', { sensitivity: 'base' });

/** `sort=low`: most days below the threshold first, then by plate. */
function compareByLow(
  a: VehicleKmBoardItemDto,
  b: VehicleKmBoardItemDto,
): number {
  return (
    lowKmCount(b) - lowKmCount(a) ||
    collator.compare(a.plateNumber, b.plateNumber)
  );
}

function compareByPlate(
  a: VehicleKmBoardItemDto,
  b: VehicleKmBoardItemDto,
): number {
  return collator.compare(a.plateNumber, b.plateNumber);
}

function groupIdentity(
  item: VehicleKmBoardItemDto,
  groupBy: Exclude<KmGroupBy, 'none'>,
): { id: string | null; name: string | null } {
  if (groupBy === 'carrier') {
    return { id: item.carrier?.id ?? null, name: item.carrier?.name ?? null };
  }
  return { id: item.plannerId, name: item.planner };
}

/**
 * Arranges the visible rows for the grid:
 *
 * - `groupBy = 'none'` — one list; `sort = 'default'` keeps the api order,
 *   `sort = 'low'` puts the most days below the threshold first (then plate).
 * - `groupBy = 'carrier' | 'planista'` — contiguous blocks (§7.8.1, §20.7.4).
 *   Blocks are ordered by name (`pl`), or by their days below the threshold ↓
 *   (then name) under `sort = 'low'`; the block without a carrier / planista
 *   («Bez planisty») is always last. Rows inside a block go by plate, or by
 *   days below the threshold ↓ (then plate) under `sort = 'low'`.
 * - Single-group collapse (§7.8.3): fewer than two distinct blocks render as
 *   one plain list (sorted as for `groupBy = 'none'`).
 */
export function arrangeKmRows(
  items: readonly VehicleKmBoardItemDto[],
  groupBy: KmGroupBy,
  sort: KmSort,
): KmBoardLayout {
  const plain = (): KmBoardLayout => ({
    grouped: false,
    rows: sort === 'low' ? [...items].sort(compareByLow) : [...items],
  });
  if (groupBy === 'none') return plain();

  const byKey = new Map<string, KmRowGroup>();
  for (const item of items) {
    const { id, name } = groupIdentity(item, groupBy);
    const key = id ?? NO_GROUP_KEY;
    let group = byKey.get(key);
    if (!group) {
      group = { key, id, name: null, items: [], kmSum: 0, low: 0 };
      byKey.set(key, group);
    }
    group.name ??= name;
    group.items.push(item);
    // Fractional km (docs/34): one-decimal sums drift in float — keep 0,1.
    group.kmSum = roundKm(group.kmSum + item.kmSum);
    group.low += lowKmCount(item);
  }
  if (byKey.size < 2) return plain();

  const groups = [...byKey.values()];
  for (const group of groups) {
    group.items.sort(sort === 'low' ? compareByLow : compareByPlate);
  }
  groups.sort((a, b) => {
    if ((a.id === null) !== (b.id === null)) return a.id === null ? 1 : -1;
    const byName = collator.compare(a.name ?? '', b.name ?? '');
    return sort === 'low' ? b.low - a.low || byName : byName;
  });
  return { grouped: true, groupBy, groups };
}
