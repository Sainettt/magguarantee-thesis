// URL state of `/employee/opieka/kontrola` (docs/14 §20.3 «Общие правила»,
// docs/31 §7; 2026-11-04). The query string is the source of truth for the
// filters and the comparison sort and changes with `router.replace` (§15.2):
//
//   ?carrier=<id>              one carrier
//   ?planista=<id|none>        one planista, or «Bez planisty»
//   ?opiekun=<id|none>         admin only (the api 403s it for an opiekun)
//   ?week=YYYY-Www             the A6 / «Planiści» week (absent = current)
//   ?sort=<key> | ?sort=-<key> the comparison sort (`-` = descending;
//                              absent = `obsadzenie` ascending, п. 16)
//
// The search box (`q`) stays component-local — typing must not write history —
// and, like `sort`, is NEVER sent to the api (its query schema is strict).
//
// Every parser is lenient: a hand-edited or stale value degrades to «no
// filter» instead of a 400 from the api. Framework-free (`url.test.ts`).

import {
  IsoWeekKeySchema,
  KONTROLA_FILTER_NONE,
  UuidSchema,
  type KontrolaFilterOptions,
  type KontrolaQuery,
} from '@magguarantee/shared';

import type { DataTableSort } from '@/components/ui/dataTableSort';
import { mondayOf, weekParamToMonday } from '@/lib/format/week';

export const KONTROLA_PATH = '/employee/opieka/kontrola';

export const KONTROLA_PARAM = {
  carrier: 'carrier',
  planista: 'planista',
  opiekun: 'opiekun',
  week: 'week',
  sort: 'sort',
} as const;

/** Section anchors (`id` + `scroll-mt-20`) — the strip, tiles and cells link here. */
export const KONTROLA_ANCHOR = {
  ponizej: 'kontrola-ponizej',
  porPostoj: 'kontrola-por-postoj',
  postoj: 'kontrola-postoj',
  planners: 'kontrola-planisci',
  comparison: 'kontrola-porownanie',
} as const;
export type KontrolaAnchor = (typeof KONTROLA_ANCHOR)[keyof typeof KONTROLA_ANCHOR];

/** `?sort=` keys of «Przewoźnicy — porównanie» (docs/14 §20.3.5). */
export const COMPARISON_SORT_KEYS = [
  'nazwa',
  'opiekun',
  'auta',
  'obsadzenie',
  'gps',
  'porozumienie',
  'ponizej',
  'porPostoj',
  'postoj',
] as const;
export type ComparisonSortKey = (typeof COMPARISON_SORT_KEYS)[number];

/** п. 16 — the worst obsadzenie on top. */
export const DEFAULT_COMPARISON_SORT: Readonly<DataTableSort> = Object.freeze({
  id: 'obsadzenie',
  dir: 'asc',
});

export interface KontrolaUrlState {
  carrier: string | null;
  /** A planista id or `none` («Bez planisty»). */
  planista: string | null;
  /** Admin only — an opiekun id or `none` («Bez opiekuna»). */
  opiekun: string | null;
  /** `YYYY-Www`; `null` = the current week. */
  week: string | null;
  sort: DataTableSort;
}

interface ParamReader {
  get(name: string): string | null;
}

function isComparisonSortKey(value: string): value is ComparisonSortKey {
  return (COMPARISON_SORT_KEYS as readonly string[]).includes(value);
}

function uuidOrNull(raw: string | null): string | null {
  return raw !== null && UuidSchema.safeParse(raw).success ? raw : null;
}

function uuidOrNoneOrNull(raw: string | null): string | null {
  return raw === KONTROLA_FILTER_NONE ? raw : uuidOrNull(raw);
}

/** `?sort=` → the comparison sort; unknown / missing → the default. */
export function parseComparisonSort(raw: string | null | undefined): DataTableSort {
  if (!raw) return { ...DEFAULT_COMPARISON_SORT };
  const desc = raw.startsWith('-');
  const key = desc ? raw.slice(1) : raw;
  if (!isComparisonSortKey(key)) return { ...DEFAULT_COMPARISON_SORT };
  return { id: key, dir: desc ? 'desc' : 'asc' };
}

/** The comparison sort → its `?sort=` value; `null` for the default (omitted). */
export function formatComparisonSort(sort: DataTableSort): string | null {
  if (sort.id === DEFAULT_COMPARISON_SORT.id && sort.dir === DEFAULT_COMPARISON_SORT.dir) {
    return null;
  }
  if (!isComparisonSortKey(sort.id)) return null;
  return sort.dir === 'desc' ? `-${sort.id}` : sort.id;
}

/**
 * Reads the Kontrola URL. `currentWeek` (`YYYY-Www`) folds an explicit current
 * week into `null`, so «this week» has one spelling — and one cache key, the
 * one the landing strip uses.
 */
export function parseKontrolaUrl(
  params: ParamReader,
  currentWeek?: string,
): KontrolaUrlState {
  const rawWeek = params.get(KONTROLA_PARAM.week);
  const week =
    rawWeek !== null && IsoWeekKeySchema.safeParse(rawWeek).success && rawWeek !== currentWeek
      ? rawWeek
      : null;
  return {
    carrier: uuidOrNull(params.get(KONTROLA_PARAM.carrier)),
    planista: uuidOrNoneOrNull(params.get(KONTROLA_PARAM.planista)),
    opiekun: uuidOrNoneOrNull(params.get(KONTROLA_PARAM.opiekun)),
    week,
    sort: parseComparisonSort(params.get(KONTROLA_PARAM.sort)),
  };
}

/**
 * The api query of a URL state. `opiekun` is sent for an admin only — for an
 * opiekun a stale `?opiekun=` would be a 403 for the whole page. `sort` and
 * the search box are never sent (strict query).
 */
export function kontrolaApiQuery(
  state: KontrolaUrlState,
  options: { isAdmin: boolean },
): KontrolaQuery {
  const query: KontrolaQuery = {};
  if (state.carrier) query.carrier = state.carrier;
  if (state.planista) query.planista = state.planista;
  if (options.isAdmin && state.opiekun) query.opiekun = state.opiekun;
  if (state.week) query.week = state.week;
  return query;
}

/** The URL params of the filter selects (the «Wyczyść filtry» set). */
export type KontrolaFilterKey = 'carrier' | 'planista' | 'opiekun';

/**
 * Drops the filter values that are not among the select options of the scope
 * (`filterOptions`): another opiekun's carrier, a deleted / inactive one, a
 * planista without vehicles any more, a hand-edited link. The select could not
 * show such a value (it would read «Wszyscy …» over filtered data), and an
 * opiekun's foreign `?carrier=` is a 403 for the whole page
 * (`KONTROLA_CARRIER_NOT_IN_SCOPE`). `none` («Bez planisty» / «Bez opiekuna»)
 * is always an option. `opiekunowie: null` (an opiekun's answer) drops any
 * `?opiekun=` — for him it is never sent anyway.
 */
export function dropUnknownKontrolaFilters(
  state: KontrolaUrlState,
  options: KontrolaFilterOptions,
): { state: KontrolaUrlState; dropped: KontrolaFilterKey[] } {
  const known = (list: readonly { id: string }[] | null, id: string) =>
    list !== null && list.some((o) => o.id === id);
  const dropped: KontrolaFilterKey[] = [];
  if (state.carrier !== null && !known(options.carriers, state.carrier)) {
    dropped.push('carrier');
  }
  if (
    state.planista !== null &&
    state.planista !== KONTROLA_FILTER_NONE &&
    !known(options.planisci, state.planista)
  ) {
    dropped.push('planista');
  }
  if (
    state.opiekun !== null &&
    state.opiekun !== KONTROLA_FILTER_NONE &&
    !known(options.opiekunowie, state.opiekun)
  ) {
    dropped.push('opiekun');
  }
  if (dropped.length === 0) return { state, dropped };
  const next = { ...state };
  for (const key of dropped) next[key] = null;
  return { state: next, dropped };
}

/**
 * The Monday of the A6 / «Planiści» week navigator. The URL is the source of
 * truth: while a new `?week=` loads, the query still holds the PREVIOUS week
 * (`keepPreviousData`), and a navigator fed from it would recompute the same
 * target on a second quick «‹» and snap its label back. Without a URL week
 * (= the current one) the api's week start is used, then today's Monday.
 */
export function resolveWeekStart({
  urlWeek,
  dataWeekStart,
  today,
}: {
  /** `KontrolaUrlState.week` — `YYYY-Www`; `null` = the current week. */
  urlWeek: string | null;
  /** `data.week.start` of an answer for THIS key (never a placeholder). */
  dataWeekStart: string | null | undefined;
  /** `YYYY-MM-DD` — the business today. */
  today: string;
}): string {
  if (urlWeek !== null && IsoWeekKeySchema.safeParse(urlWeek).success) {
    return weekParamToMonday(urlWeek);
  }
  return dataWeekStart ?? mondayOf(today);
}

/** Does the URL narrow the view (the «Wyczyść filtry» set; week / sort excluded)? */
export function hasKontrolaUrlFilters(
  state: Pick<KontrolaUrlState, 'carrier' | 'planista' | 'opiekun'>,
): boolean {
  return Boolean(state.carrier || state.planista || state.opiekun);
}

/** The query string (no `?`) of a URL state; empty / default values are omitted. */
export function kontrolaSearch(state: Partial<KontrolaUrlState>): string {
  const params = new URLSearchParams();
  if (state.carrier) params.set(KONTROLA_PARAM.carrier, state.carrier);
  if (state.planista) params.set(KONTROLA_PARAM.planista, state.planista);
  if (state.opiekun) params.set(KONTROLA_PARAM.opiekun, state.opiekun);
  if (state.week) params.set(KONTROLA_PARAM.week, state.week);
  const sort = state.sort ? formatComparisonSort(state.sort) : null;
  if (sort) params.set(KONTROLA_PARAM.sort, sort);
  return params.toString();
}

/**
 * A link into the Kontrola page: `state` → query string, optional section
 * anchor. `kontrolaHref({ sort: { id: 'gps', dir: 'asc' } }, 'kontrola-porownanie')`
 * → `/employee/opieka/kontrola?sort=gps#kontrola-porownanie`.
 */
export function kontrolaHref(
  state: Partial<KontrolaUrlState> = {},
  anchor?: KontrolaAnchor,
): string {
  const qs = kontrolaSearch(state);
  return `${KONTROLA_PATH}${qs ? `?${qs}` : ''}${anchor ? `#${anchor}` : ''}`;
}

/**
 * The strip / tile link that sorts the comparison by one metric, ascending
 * (worst first). The default sort (`obsadzenie` ↑) is written out explicitly
 * here — the link must say what it does even when it matches the default.
 */
export function comparisonSortHref(
  state: Partial<KontrolaUrlState>,
  key: ComparisonSortKey,
): string {
  const qs = kontrolaSearch({ ...state, sort: undefined });
  const params = new URLSearchParams(qs);
  params.set(KONTROLA_PARAM.sort, key);
  return `${KONTROLA_PATH}?${params.toString()}#${KONTROLA_ANCHOR.comparison}`;
}
