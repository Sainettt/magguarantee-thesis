// docs/14 §26 (docs/41 stage 3) — the framework-free side of <SearchSelect>:
// what an option is found by (§26.7), the SS1 threshold, the sections, the
// trigger and body states (§26.2, §26.3), the highlight and the keys (§26.4),
// the announcement (§26.5), and the `searchSelect.*` strings over the real
// bundles. No DOM in the web tests (vitest.config.ts): the wiring of the
// component is pinned by `SearchSelect.test.ts`.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import {
  SEARCH_SELECT_ANNOUNCE_DELAY_MS,
  SEARCH_SELECT_DEBOUNCE_MS,
  SEARCH_SELECT_MIN_PANEL_WIDTH,
  SEARCH_SELECT_RETRY_KEY,
  SEARCH_SELECT_SEARCH_MIN,
  filterSearchSelectOptions,
  isPrintableKey,
  isSearchSelectOptionDisabled,
  searchSelectAlign,
  searchSelectAnnouncement,
  searchSelectBody,
  searchSelectDefaultHighlight,
  searchSelectFindSelected,
  searchSelectHasSearch,
  searchSelectHaystack,
  searchSelectLayout,
  searchSelectListKey,
  searchSelectMoveHighlight,
  searchSelectOptionKey,
  searchSelectOptionMatches,
  searchSelectResolveHighlight,
  searchSelectRowCount,
  searchSelectTriggerKey,
  searchSelectTriggerView,
  type SearchSelectEntry,
  type SearchSelectItem,
  type SearchSelectKeyInput,
} from './searchSelectModel';

const opt = (value: string, rest: Partial<SearchSelectItem> = {}): SearchSelectItem => ({
  value,
  label: value,
  ...rest,
});

const values = (list: readonly SearchSelectItem[]) => list.map((o) => o.value);

// ─── Constants ───────────────────────────────────────────

describe('constants', () => {
  it('SS1 threshold 7, debounce 250 ms, announcement 400 ms, panel ≥ 256 px', () => {
    expect(SEARCH_SELECT_SEARCH_MIN).toBe(7);
    expect(SEARCH_SELECT_DEBOUNCE_MS).toBe(250);
    expect(SEARCH_SELECT_ANNOUNCE_DELAY_MS).toBe(400);
    expect(SEARCH_SELECT_MIN_PANEL_WIDTH).toBe(256);
  });

  it('option keys are never empty and never collide with the retry row', () => {
    expect(searchSelectOptionKey('')).toBe('o:');
    expect(searchSelectOptionKey('abc')).toBe('o:abc');
    expect(searchSelectOptionKey('retry')).not.toBe(SEARCH_SELECT_RETRY_KEY);
  });
});

// ─── Search (§26.7) ──────────────────────────────────────

describe('searchSelectHaystack — label, description, disabledReason, keywords + glued twins', () => {
  it('every searched text normalized, with its twin; the badge is not an input', () => {
    expect(
      searchSelectHaystack(
        opt('c1', {
          label: 'Trans-Pol Sp. z o.o.',
          description: 'trans-pol · NIP 1234563218',
          keywords: ['Transport Polski'],
        }),
      ),
    ).toEqual([
      'trans-pol sp. z o.o.',
      'transpolspzoo',
      'trans-pol · nip 1234563218',
      'transpolnip1234563218',
      'transport polski',
      'transportpolski',
    ]);
  });

  it('the disabled reason is searched too (SS5: «ищется, как все»)', () => {
    const h = searchSelectHaystack(opt('v', { label: 'WGM1234', disabledReason: 'W trasie' }));
    expect(h).toContain('w trasie');
  });
});

describe('searchSelectOptionMatches — the §26.13 acceptance queries', () => {
  const carrier = opt('c', {
    label: 'Trans-Pol Sp. z o.o.',
    description: 'trans-pol · NIP 1234563218',
    searchDigits: '1234563218',
  });

  it('«lukasz» finds «Łukasz»; «kowalski anna» = «anna kowalski»', () => {
    const planner = opt('p', { label: 'Łukasz Nowak', description: 'l.nowak · zespół Północ' });
    expect(searchSelectOptionMatches(planner, 'lukasz')).toBe(true);
    expect(searchSelectOptionMatches(planner, 'polnoc')).toBe(true);
    const anna = opt('a', { label: 'Anna Kowalski' });
    expect(searchSelectOptionMatches(anna, 'kowalski anna')).toBe(true);
    expect(searchSelectOptionMatches(anna, 'anna kowalski')).toBe(true);
    expect(searchSelectOptionMatches(anna, 'anna nowak')).toBe(false);
  });

  it('«transpol» finds «Trans-Pol»; «PL 123-456-32-18» finds NIP 1234563218', () => {
    expect(searchSelectOptionMatches(carrier, 'transpol')).toBe(true);
    expect(searchSelectOptionMatches(carrier, 'PL 123-456-32-18')).toBe(true);
    expect(searchSelectOptionMatches(carrier, 'PL1234563218')).toBe(true);
    expect(searchSelectOptionMatches(carrier, '999')).toBe(false);
  });

  it('searchDigits stored with separators still match digit by digit', () => {
    const c = opt('c', { label: 'Firma', searchDigits: '123-456-32-18' });
    expect(searchSelectOptionMatches(c, '1234563218')).toBe(true);
    expect(searchSelectOptionMatches(c, 'pl 456 32')).toBe(true);
  });

  it('«gda123» finds «GDA 12345» (keywords: the plate without spaces)', () => {
    const v = opt('v', { label: 'GDA 12345 · 117', keywords: ['GDA12345', '117'] });
    expect(searchSelectOptionMatches(v, 'gda123')).toBe(true);
    expect(searchSelectOptionMatches(v, 'gda 123')).toBe(true);
    expect(searchSelectOptionMatches(v, '117')).toBe(true);
  });

  it('«DE» and «niemcy» find «Niemcy (DE)»; a code only in keywords is found too', () => {
    const de = opt('DE', { label: 'Niemcy (DE)' });
    expect(searchSelectOptionMatches(de, 'DE')).toBe(true);
    expect(searchSelectOptionMatches(de, 'niemcy')).toBe(true);
    const el = opt('EL', { label: 'Grecja', keywords: ['EL'] });
    expect(searchSelectOptionMatches(el, 'el')).toBe(true);
  });

  it('no fuzzy path: scattered letters do not match', () => {
    expect(searchSelectOptionMatches(opt('PL', { label: 'Polska' }), 'pl')).toBe(false);
  });
});

describe('filterSearchSelectOptions — order kept, pinned never filtered', () => {
  const options = [
    opt('', { label: 'Wszyscy', pinned: true }),
    opt('3', { label: 'Zenon Adamski' }),
    opt('1', { label: 'Anna Kowalski' }),
    opt('2', { label: 'Jan Kowal' }),
  ];

  it('a blank query hands back the list itself', () => {
    expect(filterSearchSelectOptions(options, '')).toBe(options);
    expect(filterSearchSelectOptions(options, '   ')).toBe(options);
  });

  it('matches keep the caller order (SS4), the pinned row stays on any query (SS3)', () => {
    expect(values(filterSearchSelectOptions(options, 'kowal'))).toEqual(['', '1', '2']);
    expect(values(filterSearchSelectOptions(options, 'adamski'))).toEqual(['', '3']);
    expect(values(filterSearchSelectOptions(options, 'xyz'))).toEqual(['']);
    expect(values(filterSearchSelectOptions(options, 'wszyscy'))).toEqual(['']);
  });

  it('precomputed haystacks give the same result', () => {
    const haystacks = options.map(searchSelectHaystack);
    expect(values(filterSearchSelectOptions(options, 'kowal', haystacks))).toEqual(['', '1', '2']);
  });
});

describe('searchSelectHasSearch — SS1', () => {
  const n = (count: number) => Array.from({ length: count }, (_, i) => opt(String(i)));

  it('≤ 6 non-pinned options — no search row; ≥ 7 — a search row', () => {
    expect(searchSelectHasSearch(n(0), false)).toBe(false);
    expect(searchSelectHasSearch(n(3), false)).toBe(false);
    expect(searchSelectHasSearch(n(6), false)).toBe(false);
    expect(searchSelectHasSearch(n(7), false)).toBe(true);
    expect(searchSelectHasSearch(n(40), false)).toBe(true);
  });

  it('pinned options do not count («Bez planisty» + 6 planners — no row)', () => {
    expect(searchSelectHasSearch([opt('none', { pinned: true }), ...n(6)], false)).toBe(false);
    expect(searchSelectHasSearch([opt('none', { pinned: true }), ...n(7)], false)).toBe(true);
  });

  it('the server mode always has one, even before any result', () => {
    expect(searchSelectHasSearch([], true)).toBe(true);
  });
});

// ─── Layout ──────────────────────────────────────────────

describe('searchSelectLayout — pinned on top, groups by first appearance', () => {
  it('pinned rows first, then sections; options without a group are a section of their own', () => {
    const layout = searchSelectLayout([
      opt('a', { group: 'Dostępne' }),
      opt('none', { pinned: true }),
      opt('b', { group: 'Niedostępne' }),
      opt('c', { group: 'Dostępne' }),
      opt('d'),
    ]);
    expect(values(layout.pinned)).toEqual(['none']);
    expect(layout.sections.map((s) => [s.heading, values(s.options)])).toEqual([
      ['Dostępne', ['a', 'c']],
      ['Niedostępne', ['b']],
      [null, ['d']],
    ]);
    expect(searchSelectRowCount(layout)).toBe(4);
  });

  it('no options — nothing', () => {
    const layout = searchSelectLayout([]);
    expect(layout).toEqual({ pinned: [], sections: [] });
    expect(searchSelectRowCount(layout)).toBe(0);
  });
});

// ─── Trigger and body ────────────────────────────────────

describe('searchSelectFindSelected', () => {
  const options = [opt('', { label: 'Wszyscy', pinned: true }), opt('1'), opt('2')];

  it('a pinned «Wszyscy» with value "" is an option, not the placeholder', () => {
    expect(searchSelectFindSelected(options, '')?.label).toBe('Wszyscy');
    expect(searchSelectFindSelected([opt('1')], '')).toBeUndefined();
  });

  it('server mode: `selectedOption` names the trigger when it is the value', () => {
    const picked = opt('9', { label: 'WGM9999' });
    expect(searchSelectFindSelected([opt('1')], '9', picked)).toBe(picked);
    // A stale `selectedOption` (another value) is ignored.
    expect(searchSelectFindSelected([opt('1')], '1', picked)?.value).toBe('1');
  });
});

describe('searchSelectTriggerView — §26.2 / §26.3', () => {
  const view = (value: string, hasSelected: boolean, loading = false, serverMode = false) =>
    searchSelectTriggerView({ value, hasSelected, loading, serverMode });

  it('selected → its label, even while loading', () => {
    expect(view('1', true)).toBe('selected');
    expect(view('1', true, true)).toBe('selected');
  });

  it('client mode loading without a match → «Ładowanie…» (a draft value or none)', () => {
    expect(view('1', false, true)).toBe('loading');
    expect(view('', false, true)).toBe('loading');
  });

  it('loaded: a value not among the options → «Pozycja niedostępna»; none → the placeholder', () => {
    expect(view('stale-id', false)).toBe('unknown');
    expect(view('', false)).toBe('placeholder');
  });

  it('server mode: `loading` is the search request — never shown in the trigger', () => {
    expect(view('', false, true, true)).toBe('placeholder');
    expect(view('x', false, true, true)).toBe('unknown');
  });
});

describe('searchSelectBody — §26.3', () => {
  const body = (input: Partial<Parameters<typeof searchSelectBody>[0]>) =>
    searchSelectBody({ loading: false, error: false, rows: 0, query: '', ...input });

  it('rows → items; the server mode keeps rows while a new query loads', () => {
    expect(body({ rows: 3 })).toBe('items');
    expect(body({ rows: 3, loading: true })).toBe('items');
  });

  it('loading with nothing to show → the loading row (it wins over a stale error)', () => {
    expect(body({ loading: true })).toBe('loading');
    expect(body({ loading: true, error: true })).toBe('loading');
  });

  it('error → the error row with «Spróbuj ponownie»', () => {
    expect(body({ error: true })).toBe('error');
    expect(body({ error: true, rows: 2 })).toBe('error');
  });

  it('nothing at all → empty; a query that left nothing → noResults', () => {
    expect(body({})).toBe('empty');
    expect(body({ query: '  ' })).toBe('empty');
    expect(body({ query: 'xyz' })).toBe('noResults');
  });
});

describe('searchSelectAlign — §26.6 width', () => {
  it('start unless a ≥ 256 px panel would cross the right edge and the right edges fit', () => {
    expect(searchSelectAlign({ left: 16, width: 328 }, 360)).toBe('start');
    expect(searchSelectAlign({ left: 16, width: 150 }, 360)).toBe('start');
    // 190 + 256 > 352 → end (340 − 256 = 84 ≥ 8).
    expect(searchSelectAlign({ left: 190, width: 150 }, 360)).toBe('end');
    // Wide trigger: the panel is the trigger's width.
    expect(searchSelectAlign({ left: 100, width: 600 }, 1280)).toBe('start');
  });

  it('neither side fits → start (the panel is capped at 100vw − 1rem)', () => {
    expect(searchSelectAlign({ left: 4, width: 120 }, 200)).toBe('start');
  });
});

// ─── Highlight ───────────────────────────────────────────

const entry = (key: string, rest: Partial<SearchSelectEntry> = {}): SearchSelectEntry => ({
  key,
  pinned: false,
  disabled: false,
  ...rest,
});

describe('searchSelectDefaultHighlight — §26.3', () => {
  const list = [entry('none', { pinned: true }), entry('a'), entry('b'), entry('c')];

  it('blank query: the picked option, scrolled to; none picked → the first row (pinned rows are rows)', () => {
    expect(searchSelectDefaultHighlight(list, { query: '', selectedKey: 'b' })).toBe('b');
    expect(searchSelectDefaultHighlight(list, { query: '' })).toBe('none');
    // The picked option is not in the list (server mode, filtered out) → first.
    expect(searchSelectDefaultHighlight(list, { query: '', selectedKey: 'zzz' })).toBe('none');
  });

  it('blank query: a disabled first row is skipped when an enabled one exists', () => {
    expect(searchSelectDefaultHighlight([entry('x', { disabled: true }), entry('y')], { query: '' })).toBe('y');
    expect(searchSelectDefaultHighlight([entry('x', { disabled: true })], { query: '' })).toBe('x');
  });

  it('a query: the first enabled match below the pinned rows — Enter picks a match', () => {
    expect(searchSelectDefaultHighlight(list, { query: 'k', selectedKey: 'c' })).toBe('a');
    expect(
      searchSelectDefaultHighlight([entry('none', { pinned: true }), entry('a', { disabled: true }), entry('b')], {
        query: 'k',
      }),
    ).toBe('b');
    expect(
      searchSelectDefaultHighlight([entry('none', { pinned: true }), entry('a', { disabled: true })], { query: 'k' }),
    ).toBe('a');
  });

  it('a query with no match: nothing highlighted (only pinned rows are left)', () => {
    expect(searchSelectDefaultHighlight([entry('none', { pinned: true })], { query: 'xyz' })).toBeUndefined();
    expect(searchSelectDefaultHighlight([], { query: '' })).toBeUndefined();
  });
});

describe('searchSelectResolveHighlight', () => {
  const list = [entry('a'), entry('b'), entry('c')];

  it('the user’s row while it is still listed, else the default', () => {
    expect(searchSelectResolveHighlight(list, 'c', { query: '' })).toBe('c');
    expect(searchSelectResolveHighlight(list, 'gone', { query: '' })).toBe('a');
    expect(searchSelectResolveHighlight(list, undefined, { query: '', selectedKey: 'b' })).toBe('b');
  });
});

describe('searchSelectMoveHighlight — §26.4 loop over every row', () => {
  const keys = ['none', 'a', 'off', 'b'];

  it('↓ / ↑ go round, through pinned and disabled rows (SS5)', () => {
    expect(searchSelectMoveHighlight(keys, 'a', 'next')).toBe('off');
    expect(searchSelectMoveHighlight(keys, 'off', 'next')).toBe('b');
    expect(searchSelectMoveHighlight(keys, 'b', 'next')).toBe('none');
    expect(searchSelectMoveHighlight(keys, 'none', 'prev')).toBe('b');
    expect(searchSelectMoveHighlight(keys, 'off', 'prev')).toBe('a');
  });

  it('Home / End; nothing highlighted — ↓ first, ↑ last; no rows — nothing', () => {
    expect(searchSelectMoveHighlight(keys, 'b', 'first')).toBe('none');
    expect(searchSelectMoveHighlight(keys, 'none', 'last')).toBe('b');
    expect(searchSelectMoveHighlight(keys, undefined, 'next')).toBe('none');
    expect(searchSelectMoveHighlight(keys, undefined, 'prev')).toBe('b');
    expect(searchSelectMoveHighlight(keys, 'gone', 'next')).toBe('none');
    expect(searchSelectMoveHighlight([], 'a', 'next')).toBeUndefined();
    expect(searchSelectMoveHighlight(['only'], 'only', 'next')).toBe('only');
  });
});

describe('isSearchSelectOptionDisabled — SS5', () => {
  it('a disabledReason (even blank) makes the row unpickable', () => {
    expect(isSearchSelectOptionDisabled({})).toBe(false);
    expect(isSearchSelectOptionDisabled({ disabledReason: 'W trasie' })).toBe(true);
    expect(isSearchSelectOptionDisabled({ disabledReason: '' })).toBe(true);
  });
});

// ─── Keys ────────────────────────────────────────────────

const key = (k: string, mods: Partial<SearchSelectKeyInput> = {}): SearchSelectKeyInput => ({
  key: k,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
});

describe('isPrintableKey', () => {
  it('one character, not a space, no Ctrl / Alt / Meta', () => {
    for (const k of ['a', 'Z', '7', 'ł', 'Ż', '-', '.', '😀']) expect(isPrintableKey(key(k))).toBe(true);
    for (const k of [' ', 'Enter', 'Tab', 'ArrowDown', 'Backspace', 'Escape', 'F2', 'Dead']) {
      expect(isPrintableKey(key(k))).toBe(false);
    }
    expect(isPrintableKey(key('a', { ctrlKey: true }))).toBe(false);
    expect(isPrintableKey(key('a', { altKey: true }))).toBe(false);
    expect(isPrintableKey(key('a', { metaKey: true }))).toBe(false);
  });

  it('AltGr (Ctrl + Alt on Windows) types «ą», «ł» — still printable; IME composition is not', () => {
    expect(isPrintableKey(key('ą', { ctrlKey: true, altKey: true, altGraph: true }))).toBe(true);
    expect(isPrintableKey(key('ą', { ctrlKey: true, altKey: true }))).toBe(false);
    expect(isPrintableKey(key('a', { isComposing: true }))).toBe(false);
  });
});

describe('searchSelectTriggerKey — the closed trigger only opens (SS2)', () => {
  it('↓ / ↑ / Alt+↓ open; the value is not touched', () => {
    expect(searchSelectTriggerKey(key('ArrowDown'), true)).toBe('open');
    expect(searchSelectTriggerKey(key('ArrowUp'), false)).toBe('open');
    expect(searchSelectTriggerKey(key('ArrowDown', { altKey: true }), true)).toBe('open');
  });

  it('a letter opens and starts the query — or just opens a list without a search row', () => {
    expect(searchSelectTriggerKey(key('k'), true)).toBe('openWithText');
    expect(searchSelectTriggerKey(key('k'), false)).toBe('open');
    expect(searchSelectTriggerKey(key('ł', { ctrlKey: true, altKey: true, altGraph: true }), true)).toBe('openWithText');
  });

  it('Enter / Space open through the native click; Tab, Home, shortcuts — nothing', () => {
    for (const k of ['Enter', ' ', 'Tab', 'Home', 'End', 'PageUp', 'Escape']) {
      expect(searchSelectTriggerKey(key(k), true)).toBeNull();
    }
    expect(searchSelectTriggerKey(key('s', { ctrlKey: true }), true)).toBeNull();
    expect(searchSelectTriggerKey(key('ArrowDown', { isComposing: true }), true)).toBeNull();
  });
});

describe('searchSelectListKey — the open list', () => {
  it('maps the §26.4 keys', () => {
    expect(searchSelectListKey(key('ArrowDown'))).toBe('next');
    expect(searchSelectListKey(key('ArrowUp'))).toBe('prev');
    expect(searchSelectListKey(key('Home'))).toBe('first');
    expect(searchSelectListKey(key('End'))).toBe('last');
    expect(searchSelectListKey(key('Enter'))).toBe('pick');
    expect(searchSelectListKey(key('Escape'))).toBe('close');
    expect(searchSelectListKey(key('ArrowUp', { altKey: true }))).toBe('close');
    expect(searchSelectListKey(key('Tab'))).toBe('tab');
    expect(searchSelectListKey(key('ArrowDown', { altKey: true }))).toBe('noop');
  });

  it('typing, ← →, Backspace belong to the search field; IME composition is left alone', () => {
    for (const k of ['a', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', ' ', 'PageDown']) {
      expect(searchSelectListKey(key(k))).toBeNull();
    }
    expect(searchSelectListKey(key('Enter', { isComposing: true }))).toBeNull();
  });
});

// ─── Announcement ────────────────────────────────────────

describe('searchSelectAnnouncement — §26.5', () => {
  it('nothing for a blank query or while the results load', () => {
    expect(searchSelectAnnouncement({ query: '', rows: 4, loading: false })).toEqual({ kind: 'none' });
    expect(searchSelectAnnouncement({ query: '  ', rows: 0, loading: false })).toEqual({ kind: 'none' });
    expect(searchSelectAnnouncement({ query: 'ab', rows: 0, loading: true })).toEqual({ kind: 'none' });
  });

  it('the number of rows; none → «Brak wyników dla „…”» with the query as typed, trimmed', () => {
    expect(searchSelectAnnouncement({ query: 'kow', rows: 3, loading: false })).toEqual({ kind: 'count', count: 3 });
    expect(searchSelectAnnouncement({ query: '  Łódź ', rows: 0, loading: false })).toEqual({
      kind: 'noResults',
      query: 'Łódź',
    });
  });
});

// ─── Strings (§26.10) ────────────────────────────────────

function translator(locale: 'pl' | 'en') {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    namespace: 'searchSelect',
    onError: (error) => {
      throw error;
    },
  });
}

describe('searchSelect.* — PL default + EN', () => {
  const pl = translator('pl');
  const en = translator('en');

  it('the generic strings', () => {
    expect(pl('placeholder')).toBe('Wybierz…');
    expect(en('placeholder')).toBe('Choose…');
    expect(pl('searchPlaceholder')).toBe('Szukaj…');
    expect(pl('empty')).toBe('Brak pozycji do wyboru');
    expect(pl('unknownValue')).toBe('Pozycja niedostępna');
    expect(pl('loadError')).toBe('Nie udało się wczytać listy.');
    expect(pl('retry')).toBe('Spróbuj ponownie');
    expect(pl('selectedSr')).toBe('— wybrano');
    expect(en('selectedSr')).toBe('— selected');
  });

  it('«Brak wyników dla „{query}”»', () => {
    expect(pl('noResults', { query: 'xyz' })).toBe('Brak wyników dla „xyz”');
    expect(en('noResults', { query: 'xyz' })).toBe('No results for “xyz”');
  });

  it('the Polish plural of the results count', () => {
    const count = (n: number) => pl('resultsCount', { count: n });
    expect(count(1)).toBe('1 wynik');
    expect(count(2)).toBe('2 wyniki');
    expect(count(4)).toBe('4 wyniki');
    expect(count(5)).toBe('5 wyników');
    expect(count(12)).toBe('12 wyników');
    expect(count(22)).toBe('22 wyniki');
    expect(en('resultsCount', { count: 1 })).toBe('1 result');
    expect(en('resultsCount', { count: 3 })).toBe('3 results');
  });

  it('the field-specific strings of §26.10', () => {
    expect(pl('nip', { nip: '1234563218' })).toBe('NIP 1234563218');
    expect(pl('plannerTeam', { team: 'Północ' })).toBe('zespół Północ');
    expect(pl('plannerNoTeam')).toBe('bez zespołu');
    expect(pl('liderBadge')).toBe('Lider');
    expect(pl('carrierSearch')).toBe('Szukaj: firma, login, NIP');
    expect(pl('plannerSearch')).toBe('Szukaj: imię, login, zespół');
    expect(pl('vehicleSearch')).toBe('Szukaj: nr rej., nr boczny');
    expect(pl('countrySearch')).toBe('Szukaj kraju lub kodu');
    expect(en('liderBadge')).toBe('Lead');
  });
});
