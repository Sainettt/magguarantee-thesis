// The framework-free side of the «Moja opieka» carrier search (docs/14 §25):
// what a carrier is found by, which carriers stay in the grid, which body state
// the landing is in and how the term lives in `?q=`. React-free, so
// `opiekaSearchModel.test.ts` runs in node without a DOM. Named `…Model.ts`,
// not `opiekaCarrierSearch.ts`: a case-only twin of `OpiekaCarrierSearch.tsx`
// breaks imports on Windows (W21).
//
// The normalization, the run-together twins, the «every word» match and the
// digit path are the common rule of `lib/search/searchText.ts` (docs/14 §26.7
// — §25.3 made common), imported, not copied, so this search, «Flota» and
// `<SearchSelect>` treat «Kraków» / «KRAKOW» / «łódź» the same way. The NIP
// query pattern stays this landing's own (no `+` / parentheses).

import type { OpiekunCarrierStats } from '@magguarantee/shared';

import {
  digitQueryMatches,
  matchesSearch,
  normalizeSearch,
  searchHaystack,
} from '@/lib/search/searchText';

// ─── Matching (§25.3) ────────────────────────────────────

/** What the search reads of a carrier (an `OpiekunCarrierStats` fits). */
export type OpiekaSearchCarrier = Pick<OpiekunCarrierStats, 'firma' | 'nazwa' | 'login' | 'nip'>;

/** The searchable side of one carrier card. */
export interface OpiekaCarrierHaystack {
  /**
   * Normalized `firma`, `nazwa`, `login` and the NIP digits, each followed by
   * its run-together twin (everything that is not a letter or a digit
   * dropped), without repeats. Blank / `null` fields are not in it.
   */
  texts: readonly string[];
  /** The NIP as digits, `null` for a blank (placeholder «—») NIP. */
  nipDigits: string | null;
}

/** A whole query that reads as a NIP: an optional «PL», then digits and separators. */
const NIP_QUERY = /^(pl)?[\d\s\-./]+$/;

export function opiekaCarrierHaystack(carrier: OpiekaSearchCarrier): OpiekaCarrierHaystack {
  const nipDigits = carrier.nip.replace(/\D/g, '');
  // «Trans-Pol Sp. z o.o.» → «trans-pol sp. z o.o.» + «transpolspzoo» (`gluedTwin`).
  const texts = searchHaystack([carrier.firma, carrier.nazwa, carrier.login, nipDigits]);
  return { texts, nipDigits: nipDigits === '' ? null : nipDigits };
}

/** The match over an already normalized, non-empty query. */
function matchesNormalized(haystack: OpiekaCarrierHaystack, q: string): boolean {
  return digitQueryMatches(haystack.nipDigits, q, NIP_QUERY) || matchesSearch(haystack.texts, q);
}

/**
 * Whether a carrier stays in the grid (client-side, over the loaded list):
 *   - an empty query (after normalization) matches every carrier;
 *   - every word of the query is found in one of the card's texts — words in
 *     any order and in different fields («kowalski 563»), a name also without
 *     its hyphens, dots and spaces («transpol», «spzoo»);
 *   - or a NIP-like query («PL1234563218», «123-456-32-18», «pl 123 456») is
 *     found in the NIP digits.
 */
export function opiekaCarrierMatches(haystack: OpiekaCarrierHaystack, query: string): boolean {
  const q = normalizeSearch(query);
  return q === '' || matchesNormalized(haystack, q);
}

/**
 * The carriers left by the search, in the api order (no ranking, §25.1 S3).
 * An empty query hands back the list itself — the grid does not re-render
 * for a blank term.
 */
export function filterOpiekaCarriers<T extends OpiekaSearchCarrier>(
  carriers: readonly T[],
  query: string,
): readonly T[] {
  const q = normalizeSearch(query);
  if (q === '') return carriers;
  return carriers.filter((carrier) => matchesNormalized(opiekaCarrierHaystack(carrier), q));
}

/** A term that filters — not blank after normalization (the counter shows only then). */
export function isOpiekaSearchActive(query: string): boolean {
  return normalizeSearch(query) !== '';
}

// ─── Body state (§25.4) ──────────────────────────────────

/**
 * What the landing shows under the KPI tiles:
 *   - `loading` — 6 skeleton cards, the field already there (a `?q=` in it);
 *   - `error` — the request failed and there is nothing to show: no field;
 *   - `empty` — the scope has no carriers: no field, the «HeartHandshake» state;
 *   - `noResults` — carriers exist, the search hides them all: `SearchX`;
 *   - `cards` — the (filtered) grid.
 * A failed refetch over data on screen stays `cards` / `noResults`.
 */
export type OpiekaLandingState = 'loading' | 'error' | 'empty' | 'noResults' | 'cards';

export function opiekaLandingState(input: {
  isLoading: boolean;
  isError: boolean;
  hasData: boolean;
  /** Loaded carriers (`carriers.length`). */
  total: number;
  /** Carriers left after the search. */
  shown: number;
}): OpiekaLandingState {
  if (input.isLoading) return 'loading';
  if (input.isError && !input.hasData) return 'error';
  if (input.total === 0) return 'empty';
  return input.shown === 0 ? 'noResults' : 'cards';
}

/** The search row is there while loading and over loaded carriers — not over an error or an empty scope. */
export function opiekaSearchVisible(state: OpiekaLandingState): boolean {
  return state === 'loading' || state === 'cards' || state === 'noResults';
}

/** «Pokazano N z M …» — only for a filtering term over loaded carriers; `null` otherwise. */
export function opiekaSearchCount(
  state: OpiekaLandingState,
  query: string,
  shown: number,
  total: number,
): { shown: number; total: number } | null {
  if (state !== 'cards' && state !== 'noResults') return null;
  return isOpiekaSearchActive(query) ? { shown, total } : null;
}

// ─── URL (§25.5) ─────────────────────────────────────────

/** The URL parameter of the term. */
export const OPIEKA_SEARCH_PARAM = 'q';

/** The `?q=` value of a term: `null` (no parameter) for a blank / whitespace-only one, else as typed. */
export function opiekaSearchParamValue(term: string): string | null {
  return term.trim() === '' ? null : term;
}

/**
 * `search` (a `location.search`, with or without its «?») with `q` set to the
 * term or removed; every other parameter kept. Returns `''` or `?…`.
 */
export function withOpiekaSearchParam(search: string, term: string): string {
  const params = new URLSearchParams(search);
  const value = opiekaSearchParamValue(term);
  if (value === null) params.delete(OPIEKA_SEARCH_PARAM);
  else params.set(OPIEKA_SEARCH_PARAM, value);
  const qs = params.toString();
  return qs === '' ? '' : `?${qs}`;
}

// ─── Back to the filtered grid (§25.12) ──────────────────

/** The landing route — «Wróć do listy» of the carrier drill-down. */
export const OPIEKA_LANDING_PATH = '/employee/opieka';

/**
 * A drill-down href (`/employee/opieka/carriers/…`, its own `?tab=` kept)
 * that carries the landing term in `?q=`, so the drill-down's «Wróć do listy»
 * comes back to the same filtered grid. A blank term leaves the href as it is.
 */
export function withOpiekaListTerm(href: string, term: string): string {
  if (opiekaSearchParamValue(term) === null) return href;
  const at = href.indexOf('?');
  const path = at === -1 ? href : href.slice(0, at);
  const search = at === -1 ? '' : href.slice(at);
  return `${path}${withOpiekaSearchParam(search, term)}`;
}

/**
 * «Wróć do listy» — the landing with the term the drill-down was opened with
 * (the `?q=` of its own URL); without one, the plain landing.
 */
export function opiekaLandingHref(term: string | null | undefined): string {
  return `${OPIEKA_LANDING_PATH}${withOpiekaSearchParam('', term ?? '')}`;
}
