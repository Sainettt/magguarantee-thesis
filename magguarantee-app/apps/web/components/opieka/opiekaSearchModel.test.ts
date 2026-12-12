// docs/14 §25 — the «Moja opieka» carrier search: what a card is found by
// (§25.3), the body states (§25.4), the `?q=` mirror (§25.5) and the copy
// (§25.7) over the real bundles.
//
// No DOM in the web tests (vitest.config.ts), so the view is not rendered: the
// decisions live in `opiekaSearchModel.ts`, and the `sources` blocks pin the
// `.tsx` wiring that a model cannot carry (replaceState, the live region).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import {
  OPIEKA_LANDING_PATH,
  OPIEKA_SEARCH_PARAM,
  filterOpiekaCarriers,
  isOpiekaSearchActive,
  opiekaCarrierHaystack,
  opiekaCarrierMatches,
  opiekaLandingState,
  opiekaSearchCount,
  opiekaSearchParamValue,
  opiekaLandingHref,
  opiekaSearchVisible,
  withOpiekaListTerm,
  withOpiekaSearchParam,
  type OpiekaSearchCarrier,
} from './opiekaSearchModel';

interface Carrier extends OpiekaSearchCarrier {
  id: string;
  aktywny: boolean;
}

function carrier(over: Partial<Carrier> & { id: string }): Carrier {
  return { firma: null, nazwa: null, login: over.id, nip: '', aktywny: true, ...over };
}

const matches = (c: OpiekaSearchCarrier, query: string) =>
  opiekaCarrierMatches(opiekaCarrierHaystack(c), query);

const KRAKOW = carrier({ id: 'krakow', firma: 'Trans Kraków', login: 'trans-krakow', nip: '9876543210' });
const LODZ = carrier({ id: 'lodz', firma: 'Łódź Cargo', login: 'lodz-cargo', nip: '1112223334' });
const TRANSPOL = carrier({
  id: 'transpol',
  firma: 'Trans-Pol Sp. z o.o.',
  nazwa: 'Transpol',
  login: 'trans-logistyka',
  nip: '1234563218',
});
const KOWALSKI = carrier({ id: 'kowalski', firma: 'Kowalski Transport', login: 'kowalski', nip: '5631234567' });
const NO_NIP = carrier({ id: 'nonip', firma: 'Bez NIP', login: 'bez-nip', nip: '' });
const NO_FIRMA = carrier({ id: 'nofirma', firma: null, nazwa: 'Nowak Spedycja', login: 'nowak-sped', nip: '7778889990' });
const INACTIVE = carrier({ id: 'inactive', firma: 'Stara Firma Kraków', login: 'stara', nip: '4445556667', aktywny: false });

const ALL = [KRAKOW, LODZ, TRANSPOL, KOWALSKI, NO_NIP, NO_FIRMA, INACTIVE];
const ids = (list: readonly Carrier[]) => list.map((c) => c.id);

// ─── Matching (§25.3) ────────────────────────────────────

describe('opiekaCarrierHaystack — the card texts and their run-together twins', () => {
  it('firma, nazwa, login normalized + the NIP digits, each with its twin, no repeats', () => {
    expect(opiekaCarrierHaystack(TRANSPOL)).toEqual({
      texts: [
        'trans-pol sp. z o.o.',
        'transpolspzoo',
        'transpol',
        'trans-logistyka',
        'translogistyka',
        '1234563218',
      ],
      nipDigits: '1234563218',
    });
  });

  it('blank / null fields take no part; a blank NIP has no digits', () => {
    expect(opiekaCarrierHaystack(NO_NIP)).toEqual({
      texts: ['bez nip', 'beznip', 'bez-nip'],
      nipDigits: null,
    });
    expect(opiekaCarrierHaystack(carrier({ id: 'x', firma: '  ', nazwa: '', login: 'x', nip: ' ' }))).toEqual({
      texts: ['x'],
      nipDigits: null,
    });
  });

  it('a NIP stored with separators or «PL» is reduced to its digits', () => {
    expect(opiekaCarrierHaystack(carrier({ id: 'y', nip: 'PL 123-456-32-18' })).nipDigits).toBe('1234563218');
  });
});

describe('opiekaCarrierMatches — §25.3 rules', () => {
  it('an empty or blank query matches every carrier', () => {
    for (const c of ALL) {
      expect(matches(c, '')).toBe(true);
      expect(matches(c, '   ')).toBe(true);
    }
  });

  it('diacritics and case do not matter: «krakow» = «KRAKÓW» = «Kraków»', () => {
    for (const q of ['krakow', 'KRAKÓW', 'Kraków', 'KrAkOw']) {
      expect(matches(KRAKOW, q)).toBe(true);
    }
  });

  it('«ł» is «l» both ways: «łódź» = «lodz» = «ŁÓDŹ»', () => {
    for (const q of ['łódź', 'lodz', 'ŁÓDŹ', 'Lodz cargo']) {
      expect(matches(LODZ, q)).toBe(true);
    }
    expect(matches(carrier({ id: 'z', firma: 'Lodz Trans' }), 'łódź')).toBe(true);
  });

  it('words in any order and in different fields', () => {
    expect(matches(KOWALSKI, 'kowalski 563')).toBe(true);
    expect(matches(KOWALSKI, '563 kowalski')).toBe(true);
    expect(matches(KOWALSKI, 'transport kowalski')).toBe(true);
    expect(matches(TRANSPOL, 'logistyka trans-pol')).toBe(true);
    // every word has to be found somewhere
    expect(matches(KOWALSKI, 'kowalski zzz')).toBe(false);
    expect(matches(KOWALSKI, 'kowalski 999')).toBe(false);
  });

  it('the run-together twin: hyphens, dots and spaces dropped', () => {
    expect(matches(TRANSPOL, 'transpol')).toBe(true);
    expect(matches(TRANSPOL, 'spzoo')).toBe(true);
    expect(matches(TRANSPOL, 'sp. z o.o.')).toBe(true);
    expect(matches(TRANSPOL, 'Trans-Pol')).toBe(true);
    expect(matches(TRANSPOL, 'translogistyka')).toBe(true);
    expect(matches(KRAKOW, 'transkrakow')).toBe(true);
  });

  it('a NIP-like query is compared digit by digit: «PL…», hyphens, spaces, dots, slashes', () => {
    for (const q of [
      'PL1234563218',
      'pl1234563218',
      '123-456-32-18',
      '123 456 32 18',
      'pl 123 456',
      'PL-123-456',
      '123.456',
      '1234/5632',
      '1234563218',
      '563218',
    ]) {
      expect(matches(TRANSPOL, q)).toBe(true);
    }
    expect(matches(TRANSPOL, '123-999')).toBe(false);
    expect(matches(TRANSPOL, 'PL 999')).toBe(false);
  });

  it('a query with letters other than the «PL» prefix is not a NIP query — the words decide', () => {
    expect(matches(TRANSPOL, 'nip 123-456')).toBe(false);
    expect(matches(TRANSPOL, 'trans 563')).toBe(true);
  });

  it('a blank NIP is found by nothing: not by «—», not by digits', () => {
    expect(matches(NO_NIP, '—')).toBe(false);
    expect(matches(NO_NIP, '123')).toBe(false);
    expect(matches(NO_NIP, 'PL')).toBe(false);
    // …while the carrier is still found by its name
    expect(matches(NO_NIP, 'bez nip')).toBe(true);
  });

  it('firma = null → found by nazwa and by login', () => {
    expect(matches(NO_FIRMA, 'nowak')).toBe(true);
    expect(matches(NO_FIRMA, 'spedycja')).toBe(true);
    expect(matches(NO_FIRMA, 'nowak-sped')).toBe(true);
    expect(matches(NO_FIRMA, 'nowaksped')).toBe(true);
    expect(matches(NO_FIRMA, 'kowalski')).toBe(false);
  });
});

describe('filterOpiekaCarriers — the grid', () => {
  it('an empty term hands back the list itself (no re-render of the grid)', () => {
    expect(filterOpiekaCarriers(ALL, '')).toBe(ALL);
    expect(filterOpiekaCarriers(ALL, '  ')).toBe(ALL);
  });

  it('the api order is kept, no ranking', () => {
    expect(ids(filterOpiekaCarriers(ALL, 'krakow'))).toEqual(['krakow', 'inactive']);
    expect(ids(filterOpiekaCarriers(ALL, 'trans'))).toEqual(['krakow', 'transpol', 'kowalski']);
  });

  it('inactive carriers stay in the results (S4)', () => {
    expect(ids(filterOpiekaCarriers(ALL, 'stara'))).toEqual(['inactive']);
  });

  it('nothing matches → an empty list', () => {
    expect(filterOpiekaCarriers(ALL, 'zzz')).toEqual([]);
  });

  it('isOpiekaSearchActive — only a term that is not blank after normalization', () => {
    expect(isOpiekaSearchActive('')).toBe(false);
    expect(isOpiekaSearchActive('   ')).toBe(false);
    expect(isOpiekaSearchActive(' a ')).toBe(true);
  });
});

// ─── States (§25.4) ──────────────────────────────────────

describe('opiekaLandingState / opiekaSearchVisible / opiekaSearchCount — §25.4', () => {
  const base = { isLoading: false, isError: false, hasData: true, total: 14, shown: 14 };

  it('loading → skeletons, the field shown (a `?q=` already in it), no counter', () => {
    const state = opiekaLandingState({ ...base, isLoading: true, hasData: false, total: 0, shown: 0 });
    expect(state).toBe('loading');
    expect(opiekaSearchVisible(state)).toBe(true);
    expect(opiekaSearchCount(state, 'kowalski', 0, 0)).toBeNull();
  });

  it('an error without data → no field', () => {
    const state = opiekaLandingState({ ...base, isError: true, hasData: false, total: 0, shown: 0 });
    expect(state).toBe('error');
    expect(opiekaSearchVisible(state)).toBe(false);
    expect(opiekaSearchCount(state, 'kowalski', 0, 0)).toBeNull();
  });

  it('a failed refetch over data on screen → the field keeps working', () => {
    expect(opiekaLandingState({ ...base, isError: true, shown: 3 })).toBe('cards');
    expect(opiekaLandingState({ ...base, isError: true, shown: 0 })).toBe('noResults');
  });

  it('no carriers in the scope → no field (the HeartHandshake state)', () => {
    const state = opiekaLandingState({ ...base, total: 0, shown: 0 });
    expect(state).toBe('empty');
    expect(opiekaSearchVisible(state)).toBe(false);
    expect(opiekaSearchCount(state, 'x', 0, 0)).toBeNull();
  });

  it('an empty term → every card, no counter', () => {
    const state = opiekaLandingState(base);
    expect(state).toBe('cards');
    expect(opiekaSearchVisible(state)).toBe(true);
    expect(opiekaSearchCount(state, '', 14, 14)).toBeNull();
    expect(opiekaSearchCount(state, '   ', 14, 14)).toBeNull();
  });

  it('matches → «Pokazano N z M»; none → the SearchX state, still with the counter', () => {
    expect(opiekaSearchCount(opiekaLandingState({ ...base, shown: 3 }), 'kow', 3, 14)).toEqual({
      shown: 3,
      total: 14,
    });
    const none = opiekaLandingState({ ...base, shown: 0 });
    expect(none).toBe('noResults');
    expect(opiekaSearchVisible(none)).toBe(true);
    expect(opiekaSearchCount(none, 'zzz', 0, 14)).toEqual({ shown: 0, total: 14 });
  });
});

// ─── URL (§25.5) ─────────────────────────────────────────

describe('?q= — the term in the URL', () => {
  it('the parameter is `q`', () => {
    expect(OPIEKA_SEARCH_PARAM).toBe('q');
  });

  it('blank / whitespace-only → no parameter; anything else as typed', () => {
    expect(opiekaSearchParamValue('')).toBeNull();
    expect(opiekaSearchParamValue('   ')).toBeNull();
    expect(opiekaSearchParamValue('Trans Pol ')).toBe('Trans Pol ');
  });

  it('set, replaced and removed; other parameters kept', () => {
    expect(withOpiekaSearchParam('', 'kraków')).toBe('?q=krak%C3%B3w');
    expect(withOpiekaSearchParam('?q=old', 'new')).toBe('?q=new');
    expect(withOpiekaSearchParam('?q=old', '')).toBe('');
    expect(withOpiekaSearchParam('?q=old', '  ')).toBe('');
    expect(withOpiekaSearchParam('?tab=x&q=old&y=1', 'trans pol')).toBe('?tab=x&q=trans+pol&y=1');
    expect(withOpiekaSearchParam('?tab=x&q=old', '')).toBe('?tab=x');
    expect(withOpiekaSearchParam('tab=x', 'a&b')).toBe('?tab=x&q=a%26b');
  });

  it('round-trips through URLSearchParams (what `useSearchParams` hands back on mount)', () => {
    for (const term of ['Trans-Pol Sp. z o.o.', 'łódź', 'a&b=c', '123 456', '#1']) {
      const qs = withOpiekaSearchParam('?tab=x', term);
      expect(new URLSearchParams(qs).get(OPIEKA_SEARCH_PARAM)).toBe(term);
    }
  });
});

describe('§25.12 — «Wróć do listy» returns to the filtered grid', () => {
  const card = '/employee/opieka/carriers/frame.przewoznik07';

  it('a blank term leaves the drill-down href as it is', () => {
    expect(withOpiekaListTerm(card, '')).toBe(card);
    expect(withOpiekaListTerm(card, '   ')).toBe(card);
    expect(withOpiekaListTerm(`${card}?tab=pending`, '')).toBe(`${card}?tab=pending`);
  });

  it('a term rides in `?q=`; the drill-down`s own `?tab=` is kept', () => {
    expect(withOpiekaListTerm(card, 'karpaty')).toBe(`${card}?q=karpaty`);
    expect(withOpiekaListTerm(`${card}?tab=pending`, 'trans pol')).toBe(`${card}?tab=pending&q=trans+pol`);
    expect(withOpiekaListTerm('/employee/opieka/carriers/a%20b', 'łódź')).toBe(
      '/employee/opieka/carriers/a%20b?q=%C5%82%C3%B3d%C5%BA',
    );
  });

  it('the back link: the landing with that term, or the plain landing', () => {
    expect(OPIEKA_LANDING_PATH).toBe('/employee/opieka');
    expect(opiekaLandingHref(null)).toBe('/employee/opieka');
    expect(opiekaLandingHref(undefined)).toBe('/employee/opieka');
    expect(opiekaLandingHref('')).toBe('/employee/opieka');
    expect(opiekaLandingHref('  ')).toBe('/employee/opieka');
    expect(opiekaLandingHref('karpaty')).toBe('/employee/opieka?q=karpaty');
  });

  it('round trip: landing term → card href → the drill-down `?q=` → back link → the same term', () => {
    for (const term of ['Trans-Pol Sp. z o.o.', 'łódź', 'a&b=c', 'PL 123-456', '#1']) {
      const href = withOpiekaListTerm(`${card}?tab=pending`, term);
      const drillDownQ = new URLSearchParams(href.slice(href.indexOf('?'))).get(OPIEKA_SEARCH_PARAM);
      const back = opiekaLandingHref(drillDownQ);
      expect(new URLSearchParams(back.slice(back.indexOf('?'))).get(OPIEKA_SEARCH_PARAM)).toBe(term);
    }
  });
});

// ─── Copy (real bundles, §25.7) ──────────────────────────

function translator(locale: 'pl' | 'en') {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  });
}

describe.each([
  [
    'pl',
    {
      ariaLabel: 'Wyszukiwanie przewoźników',
      label: 'Szukaj przewoźnika po nazwie, loginie lub NIP',
      placeholder: 'Szukaj: nazwa, login, NIP',
      noResultsTitle: 'Nic nie znaleziono',
      noResultsMessage:
        'Żaden przewoźnik nie pasuje do wyszukiwania. Szukamy po nazwie firmy, loginie i NIP.',
      clear: 'Wyczyść filtry',
      counts: [
        [3, 14, 'Pokazano 3 z 14 przewoźników'],
        [0, 14, 'Pokazano 0 z 14 przewoźników'],
        [1, 1, 'Pokazano 1 z 1 przewoźnika'],
        [1, 2, 'Pokazano 1 z 2 przewoźników'],
        [2, 22, 'Pokazano 2 z 22 przewoźników'],
      ],
    },
  ],
  [
    'en',
    {
      ariaLabel: 'Carrier search',
      label: 'Search carriers by name, login or NIP',
      placeholder: 'Search: name, login, NIP',
      noResultsTitle: 'Nothing found',
      noResultsMessage: 'No carrier matches your search. We search company name, login and NIP.',
      clear: 'Clear filters',
      counts: [
        [3, 14, 'Showing 3 of 14 carriers'],
        [0, 14, 'Showing 0 of 14 carriers'],
        [1, 1, 'Showing 1 of 1 carrier'],
        [1, 2, 'Showing 1 of 2 carriers'],
      ],
    },
  ],
] as const)('%s — opieka.search.*', (locale, copy) => {
  const t = translator(locale);

  it('the field and the no-match state', () => {
    expect(t('opieka.search.ariaLabel')).toBe(copy.ariaLabel);
    expect(t('opieka.search.label')).toBe(copy.label);
    expect(t('opieka.search.placeholder')).toBe(copy.placeholder);
    expect(t('opieka.search.noResultsTitle')).toBe(copy.noResultsTitle);
    expect(t('opieka.search.noResultsMessage')).toBe(copy.noResultsMessage);
    expect(t('common.clearFilters')).toBe(copy.clear);
  });

  it('«Pokazano N z M …» — ICU plural on the total', () => {
    for (const [shown, total, text] of copy.counts) {
      expect(t('opieka.search.count', { shown, total })).toBe(text);
    }
  });
});

// ─── Sources ─────────────────────────────────────────────

// The components cannot be rendered here — pin their wiring.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

/** The source without `//` and block comments — for «never X» checks that prose may mention. */
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('sources — OpiekaCarrierSearch.tsx', () => {
  const src = read('./OpiekaCarrierSearch.tsx');

  it('the KontrolaFilters field recipe: role="search", icon inside, type="search", aria-controls', () => {
    expect(src.startsWith("'use client';")).toBe(true);
    expect(src).toContain('role="search"');
    expect(src).toContain("aria-label={t('ariaLabel')}");
    expect(src).toContain('className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3"');
    expect(src).toContain('<div className="relative w-full sm:max-w-xs">');
    expect(src).toContain(
      'className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-sub"',
    );
    expect(src).toMatch(/<Input[\s\S]*?type="search"[\s\S]*?aria-label=\{t\('label'\)\}\s+aria-controls=\{controlsId\}/);
    expect(src).toContain('className="pl-9"');
  });

  it('Esc clears a non-empty value only', () => {
    expect(src).toContain("if (e.key !== 'Escape' || query === '') return;");
    expect(src).toContain('e.preventDefault();');
    expect(src).toContain("onQueryChange('');");
  });

  it('the visible counter is aria-hidden; the polite sr-only region speaks after 400 ms', () => {
    expect(src).toContain('<p className="text-sm text-text-sub tabular-nums" aria-hidden>');
    expect(src).toContain('<p className="sr-only" aria-live="polite" aria-atomic="true">');
    expect(src).toContain('export const OPIEKA_SEARCH_ANNOUNCE_DELAY_MS = 400;');
    expect(src).toContain('}, [query, countText]);');
  });
});

describe('sources — OpiekaView.tsx', () => {
  const src = read('../../app/(employee)/employee/opieka/OpiekaView.tsx');
  const code = stripComments(src);

  it('the term is written with history.replaceState, never through the router', () => {
    expect(code).toContain("window.history.replaceState(null, '', next);");
    expect(code).not.toMatch(/useRouter|router\.(replace|push)/);
    expect(code).toContain('const [query, setQuery] = useState(urlQuery);');
  });

  it('only the grid is filtered — the tiles and the Kontrola strip read the totals', () => {
    expect(code).toContain('{visibleCarriers.map((carrier) => (');
    expect(code).not.toContain('{carriers.map(');
    expect(code).toContain('value={totals?.liczbaPrzewoznikow ?? 0}');
    expect(code).toContain('<KontrolaStrip />');
  });

  it('aria-controls points at a wrapper that exists in every state of the field', () => {
    expect(code).toContain('controlsId={resultsId}');
    expect(code).toContain('<div id={resultsId}>');
  });

  it('no match → SearchX + «Wyczyść filtry» that clears and focuses the field', () => {
    expect(code).toContain('icon={SearchX}');
    expect(code).toContain("title={t('search.noResultsTitle')}");
    expect(code).toContain("message={t('search.noResultsMessage')}");
    expect(code).toMatch(/updateQuery\(''\);\s*searchRef\.current\?\.focus\(\);/);
  });
});

describe('sources — §25.12 the term into the drill-down and back', () => {
  it('OpiekaView hands the (deferred) term to every card', () => {
    const code = stripComments(read('../../app/(employee)/employee/opieka/OpiekaView.tsx'));
    expect(code).toContain('listTerm={deferredQuery}');
  });

  it('the card: both drill-down links carry it, the stat links (vehicles list) do not', () => {
    const code = stripComments(read('./OpiekunCarrierCard.tsx'));
    expect(code).toMatch(
      /href=\{withOpiekaListTerm\(\s*`\/employee\/opieka\/carriers\/\$\{encodeURIComponent\(carrier\.login\)\}`,\s*listTerm,\s*\)\}/,
    );
    expect(code).toContain('href={withOpiekaListTerm(pendingFleetHref(carrier.login), listTerm)}');
    expect(code).toContain('href={vehiclesListHref({ status, carrierId: carrier.carrierId })}');
  });

  it('the drill-down: «Wróć do listy» goes to the landing with its own `?q=`', () => {
    const code = stripComments(
      read('../../app/(employee)/employee/opieka/carriers/[login]/OpiekunCarrierDetailView.tsx'),
    );
    expect(code).toContain('href={opiekaLandingHref(searchParams.get(OPIEKA_SEARCH_PARAM))}');
    expect(code).not.toContain('href="/employee/opieka"');
  });
});
