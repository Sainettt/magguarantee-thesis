// The «Kraj» options of a <SearchSelect> (docs/14 §26.7, docs/41 §6.1 п. 7) —
// the registry country (39), the VAT prefix (27), the delegation / phone
// country and the driver's nationality. The caller keeps its label as today
// («Niemcy (DE)», «DE — Niemcy», «Białoruś»); the builder only makes the code
// searchable: when the label does not already contain it («Białoruś» ↔ «BY»,
// «Polska» ↔ «PL»), the code rides as a hidden keyword — «BY» finds Białoruś.
//
// `countryCodeKeywords` serves `<MultiSelect>` too (`MultiSelectOption
// .keywords`, Phase 5 §2.5 — «Odpady»).
//
// The order is the caller's. React-free — runs in node tests.

import type { SearchSelectOption } from '@/components/ui/SearchSelect';
import { normalizeSearch } from '@/lib/search/searchText';

/** One country row: its stored code and its label in the UI language. */
export interface CountryOptionSource {
  code: string;
  label: string;
}

/**
 * The code as a hidden keyword — `[]` when the label already contains it (the
 * search finds it there) or the code is blank.
 */
export function countryCodeKeywords(code: string, label: string): string[] {
  const needle = normalizeSearch(code);
  if (needle === '' || normalizeSearch(label).includes(needle)) return [];
  return [code];
}

/** One country as a `<SearchSelect>` option (value — the code). */
export function countryOption(country: CountryOptionSource): SearchSelectOption {
  const keywords = countryCodeKeywords(country.code, country.label);
  return {
    value: country.code,
    label: country.label,
    ...(keywords.length > 0 ? { keywords } : {}),
  };
}

/** The options of a country list, in its order. */
export function countryOptions(countries: readonly CountryOptionSource[]): SearchSelectOption[] {
  return countries.map(countryOption);
}
