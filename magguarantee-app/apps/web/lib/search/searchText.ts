// The one client-side search rule of the web app (docs/14 §26.7, the §25.3
// rule made common — docs/41 §4.2). Pure functions, no React, no DOM:
//
//   • `normalizeSearch` — the former `normalizeFleetSearch` of the «Flota»
//     dialog, unchanged;
//   • `gluedTwin` — a text without everything that is not a letter or a digit
//     («trans-pol sp. z o.o.» → «transpolspzoo»);
//   • `searchHaystack` — the normalized texts of an item plus their glued
//     twins, built once per item;
//   • `matchesSearch` — every word of the query is a substring of one of the
//     texts, words in any order and in different texts;
//   • `digitQueryMatches` — a query made of digits (NIP, phone) compared digit
//     by digit, an extra path next to `matchesSearch`.
//
// No fuzzy matching and no ranking: callers keep their own order.
//
// Users: `<SearchSelect>` (docs/14 §26), `<MultiSelect>` (Phase 5 §2.3),
// «Moja opieka» (`opiekaSearchModel.ts`, §25.3) and «Flota»
// (`carrierFleetDialogModel.ts`, §19.11.3). «Flota» keeps its own
// space-only twin and «Moja opieka» / «Flota» keep their own digit-query
// patterns — their behaviour did not change when the rule moved here.

/**
 * Case- and diacritics-insensitive form of a text: NFD without combining marks
 * («ń» → «n»), lower case, «ł» → «l» (it does not decompose), single spaces,
 * trimmed.
 */
export function normalizeSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Everything that is not a letter or a digit. */
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]/gu;

/**
 * The run-together twin of a (normalized) text: everything that is not a
 * letter or a digit dropped — «trans-pol sp. z o.o.» → «transpolspzoo»,
 * «gda 12345» → «gda12345».
 */
export function gluedTwin(text: string): string {
  return text.replace(NOT_LETTER_OR_DIGIT, '');
}

/**
 * The searchable texts of one item: each text normalized, followed by its
 * glued twin when that differs and is not empty; blank / `null` texts are
 * skipped, repeats dropped (first occurrence kept).
 */
export function searchHaystack(texts: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    const normal = normalizeSearch(text ?? '');
    if (normal === '') continue;
    out.add(normal);
    const glued = gluedTwin(normal);
    if (glued !== '') out.add(glued);
  }
  return [...out];
}

/**
 * Whether an item matches the query: an empty query (after normalization)
 * matches everything; otherwise every word of the normalized query is a
 * substring of one of the `haystack` texts — in any order, in different texts.
 * The haystack must already be normalized (`searchHaystack` /
 * `normalizeSearch` output).
 */
export function matchesSearch(haystack: readonly string[], query: string): boolean {
  const q = normalizeSearch(query);
  if (q === '') return true;
  return q.split(' ').every((word) => haystack.some((text) => text.includes(word)));
}

/**
 * A whole query that reads as a number: an optional «PL», then digits and
 * separators (spaces, `-`, `.`, `/`, `+`, parentheses) — docs/14 §26.7.
 */
export const DIGIT_QUERY = /^(pl)?[\d\s\-./+()]+$/;

/**
 * The digit path (docs/14 §25.3 п. 5, §26.7): when the whole normalized query
 * matches `pattern` and has at least one digit, its digits must be a
 * substring of `digits`. «PL 123-456-32-18» finds NIP `1234563218`. `false`
 * for missing / blank `digits` — an extra path, OR-ed with `matchesSearch`.
 *
 * `pattern` defaults to `DIGIT_QUERY`; «Moja opieka» (NIP) and «Flota»
 * (phone) pass their own, narrower ones.
 */
export function digitQueryMatches(
  digits: string | null | undefined,
  query: string,
  pattern: RegExp = DIGIT_QUERY,
): boolean {
  if (!digits) return false;
  const q = normalizeSearch(query);
  if (!pattern.test(q)) return false;
  const queryDigits = q.replace(/\D/g, '');
  return queryDigits !== '' && digits.includes(queryDigits);
}
