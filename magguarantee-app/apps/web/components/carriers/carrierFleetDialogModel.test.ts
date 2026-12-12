// docs/14 §19.11.3 (stage 6 of §19.11.13) — the fleet dialog of the carrier
// card: the tab it shows, what a row says, the row order, the search and its
// reset, the body states, the write gates and the focus on (re)open — over the
// real bundles.
//
// No DOM in the web tests (vitest.config.ts), so the dialog is not rendered:
// the decisions live in `carrierFleetDialogModel.ts` (pinned first), and the
// `sources` blocks pin the `.tsx` wiring — including that only the carriers
// page mounts the dialog (stage 7).

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

import { pendingBadgeText, type PendingTranslate } from '@/components/fleet/pendingDataBadgeModel';
import { CARRIER_FLEET_TYPES, type CarrierFleetType } from '@/lib/hooks/useCarrierFleet';

import {
  CARRIER_FLEET_ADD_KEY,
  CARRIER_FLEET_ENTITY,
  carrierFleetBadgeProps,
  carrierFleetBodyState,
  carrierFleetDialogTab,
  carrierFleetDialogTitle,
  carrierFleetElementId,
  carrierFleetFocusIds,
  carrierFleetLimitNotice,
  carrierFleetRowFacts,
  carrierFleetRowGroup,
  carrierFleetRowMatches,
  carrierFleetSearchFor,
  carrierFleetSearchScope,
  carrierFleetStaleBanner,
  carrierFleetWriteAction,
  compareCarrierFleetRows,
  filterCarrierFleetRows,
  firstFocusable,
  isCarrierFleetType,
  sortCarrierFleetRows,
  type CarrierFleetBodyState,
  type CarrierFleetRowFacts,
  type CarrierFleetRowHandler,
  type CarrierFleetRowSource,
  type CarrierFleetSearch,
} from './carrierFleetDialogModel';

function translator(locale: 'pl' | 'en'): PendingTranslate {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  }) as PendingTranslate;
}

const pl = translator('pl');
const en = translator('en');
const HINT_PL = pl('pendingData.rowHint');
const HINT_EN = en('pendingData.rowHint');

// ─── Fixtures ────────────────────────────────────────────

type V = CarrierFleetRowSource['vehicles'];
type T = CarrierFleetRowSource['trailers'];
type D = CarrierFleetRowSource['drivers'];

const vehicle = (id: string, over: Partial<V> = {}): V => ({
  id,
  active: true,
  pendingFields: [],
  plateNumber: 'WGM1234',
  sideNumber: null,
  type: 'STD',
  ...over,
});

const FIRANKA = { id: 'tt-1', name: 'Firanka', shortCode: 'XL', active: true };

const trailer = (id: string, over: Partial<T> = {}): T => ({
  id,
  active: true,
  pendingFields: [],
  plateNumber: 'WGM 1234A',
  trailerType: FIRANKA,
  ...over,
});

const driver = (id: string, over: Partial<D> = {}): D => ({
  id,
  active: true,
  pendingFields: [],
  firstName: 'Jan',
  lastName: 'Kowalski',
  phone: '+48 600 123 456',
  ...over,
});

const vRows = (items: V[], hint = HINT_PL) =>
  items.map((row) => ({ row, facts: carrierFleetRowFacts.vehicles(row, hint) }));
const tRows = (items: T[], hint = HINT_PL) =>
  items.map((row) => ({ row, facts: carrierFleetRowFacts.trailers(row, hint) }));
const dRows = (items: D[], hint = HINT_PL) =>
  items.map((row) => ({ row, facts: carrierFleetRowFacts.drivers(row, hint) }));

const ids = (rows: readonly { facts: CarrierFleetRowFacts }[]) => rows.map((r) => r.facts.id);

/** Every order of `items` (small lists only). */
function permutations<X>(items: readonly X[]): X[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

// ─── Order ───────────────────────────────────────────────

describe('row order — decisions 5 and 6', () => {
  it('active with marks → active → inactive with marks → inactive, whatever the text says', () => {
    // Alphabetically the opposite: AAA (inactive), BBB, CCC, DDD (active, marked).
    const rows = vRows([
      vehicle('a', { plateNumber: 'AAA', active: false }),
      vehicle('b', { plateNumber: 'BBB' }),
      vehicle('c', { plateNumber: 'CCC', active: false, pendingFields: ['type'] }),
      vehicle('d', { plateNumber: 'DDD', pendingFields: ['rateDe'] }),
    ]);
    expect(ids(sortCarrierFleetRows(rows))).toEqual(['d', 'b', 'c', 'a']);
  });

  it('the groups', () => {
    expect(carrierFleetRowGroup({ active: true, marked: true })).toBe(0);
    expect(carrierFleetRowGroup({ active: true, marked: false })).toBe(1);
    expect(carrierFleetRowGroup({ active: false, marked: true })).toBe(2);
    expect(carrierFleetRowGroup({ active: false, marked: false })).toBe(3);
  });

  it('an inactive marked row comes after every active one, first among the inactive', () => {
    const rows = dRows([
      driver('x', { firstName: 'Adam', lastName: 'Ax', active: false, pendingFields: ['phone'] }),
      driver('y', { firstName: 'Zenon', lastName: 'Zet' }),
      driver('z', { firstName: 'Bartek', lastName: 'Bek', active: false }),
    ]);
    expect(ids(sortCarrierFleetRows(rows))).toEqual(['y', 'x', 'z']);
  });

  it('a key the catalogue does not know is no mark (no badge, no hint — group of the unmarked)', () => {
    const rows = vRows([
      vehicle('u', { plateNumber: 'BBB', pendingFields: ['notes', 'sideNumber'] }),
      vehicle('m', { plateNumber: 'CCC', pendingFields: ['certificateL'] }),
      vehicle('p', { plateNumber: 'AAA' }),
    ]);
    expect(rows.map((r) => r.facts.marked)).toEqual([false, true, false]);
    expect(ids(sortCarrierFleetRows(rows))).toEqual(['m', 'p', 'u']);
  });

  it('a tractor sorts by its plate, numerically: WGM9 < WGM10 < WGM117 < WGM1001', () => {
    // The side numbers run the other way — they do not sort.
    const rows = vRows([
      vehicle('p117', { plateNumber: 'WGM117', sideNumber: '2' }),
      vehicle('p9', { plateNumber: 'WGM9', sideNumber: '900' }),
      vehicle('p1001', { plateNumber: 'WGM1001', sideNumber: '1' }),
      vehicle('p10', { plateNumber: 'WGM10', sideNumber: '50' }),
    ]);
    expect(ids(sortCarrierFleetRows(rows))).toEqual(['p9', 'p10', 'p117', 'p1001']);
  });

  it('…with or without a side number — the sort key is always the plate (trimmed)', () => {
    const rows = vRows([
      vehicle('plate', { sideNumber: null, plateNumber: 'WGM1' }),
      vehicle('blank', { sideNumber: '  ', plateNumber: ' ABC9 ' }),
      vehicle('side', { sideNumber: '12', plateNumber: 'ZZZ' }),
    ]);
    expect(rows.map((r) => r.facts.sortKey)).toEqual(['WGM1', 'ABC9', 'ZZZ']);
    // A side number «12» would sort first (digits before letters) — it does not.
    expect(ids(sortCarrierFleetRows(rows))).toEqual(['blank', 'plate', 'side']);
  });

  it('within a group it is exactly localeCompare(…, "pl", { numeric: true }) of the main text', () => {
    const keys = ['WGM 10', 'wgm 2', 'Ł01', 'L99', 'M1', 'ś5', 's6', '007', '7', 'A'];
    const rows = tRows(keys.map((plateNumber, i) => trailer(`t${i}`, { plateNumber })));
    const expected = [...keys].sort((a, b) => a.localeCompare(b, 'pl', { numeric: true }));
    expect(sortCarrierFleetRows(rows).map((r) => r.facts.label)).toEqual(expected);
  });

  it('Polish letters: L < Ł < M, S < Ś (drivers by «firstName lastName»)', () => {
    const rows = dRows([
      driver('lu', { firstName: 'Łukasz', lastName: 'Nowak' }),
      driver('ma', { firstName: 'Marek', lastName: 'Nowak' }),
      driver('lc', { firstName: 'Lucjan', lastName: 'Nowak' }),
      driver('sw', { firstName: 'Świętosław', lastName: 'Bąk' }),
      driver('sz', { firstName: 'Szymon', lastName: 'Bąk' }),
    ]);
    expect(ids(sortCarrierFleetRows(rows))).toEqual(['lc', 'lu', 'ma', 'sz', 'sw']);
  });

  it('a tie on the plate goes to the id — not to the side number', () => {
    const rows = vRows([
      vehicle('id-2', { sideNumber: '1', plateNumber: 'WGM2' }),
      vehicle('id-1', { sideNumber: '117', plateNumber: 'WGM2' }),
      vehicle('id-0', { sideNumber: '1', plateNumber: 'WGM10' }),
    ]);
    // WGM2 < WGM10 numerically; the two WGM2 by id, whatever their side numbers.
    expect(ids(sortCarrierFleetRows(rows))).toEqual(['id-1', 'id-2', 'id-0']);
  });

  it('a tie on the name (two «Jan Kowalski») goes to the id', () => {
    const rows = dRows([driver('b'), driver('a'), driver('c')]);
    expect(ids(sortCarrierFleetRows(rows))).toEqual(['a', 'b', 'c']);
    expect(compareCarrierFleetRows(rows[0]!.facts, rows[0]!.facts)).toBe(0);
  });

  it('a total order: every input order gives the same result; the input is not mutated', () => {
    const items = [
      vehicle('1', { plateNumber: 'WGM5', active: false }),
      vehicle('2', { plateNumber: 'WGM5', pendingFields: ['type'] }),
      vehicle('3', { plateNumber: 'WGM40' }),
      vehicle('4', { plateNumber: 'WGM5' }),
      vehicle('5', { plateNumber: 'WGM40', active: false, pendingFields: ['rateUe'] }),
    ];
    const expected = ['2', '4', '3', '5', '1'];
    for (const order of permutations(items)) {
      const rows = vRows(order);
      const before = ids(rows);
      expect(ids(sortCarrierFleetRows(rows))).toEqual(expected);
      expect(ids(rows)).toEqual(before);
    }
  });
});

// ─── Row texts and names ─────────────────────────────────

describe('row texts — §19.11.3 «Строка»', () => {
  it('tractor: the label, the type as the second text — none when the type is marked', () => {
    const f = carrierFleetRowFacts.vehicles(vehicle('v', { sideNumber: '117', type: 'MEGA' }), HINT_PL);
    expect(f).toMatchObject({ label: 'WGM1234 · 117', secondary: 'MEGA', sortKey: 'WGM1234', tieKey: 'WGM1234' });
    expect(carrierFleetRowFacts.vehicles(vehicle('v', { pendingFields: ['type'] }), HINT_PL).secondary).toBeNull();
    // Another mark keeps the type.
    expect(carrierFleetRowFacts.vehicles(vehicle('v', { pendingFields: ['rateDe'] }), HINT_PL).secondary).toBe('STD');
  });

  it('trailer: the plate, «[shortCode] name» — the name alone without a code, none when marked', () => {
    expect(carrierFleetRowFacts.trailers(trailer('t'), HINT_PL)).toMatchObject({
      label: 'WGM 1234A',
      secondary: '[XL] Firanka',
    });
    const noCode = trailer('t', { trailerType: { ...FIRANKA, name: 'Chłodnia', shortCode: null } });
    expect(carrierFleetRowFacts.trailers(noCode, HINT_PL).secondary).toBe('Chłodnia');
    const marked = trailer('t', { pendingFields: ['trailerTypeId'] });
    expect(carrierFleetRowFacts.trailers(marked, HINT_PL).secondary).toBeNull();
    const otherMark = trailer('t', { pendingFields: ['sideClearance'] });
    expect(carrierFleetRowFacts.trailers(otherMark, HINT_PL).secondary).toBe('[XL] Firanka');
  });

  it('driver: «firstName lastName», the phone — none when marked or blank', () => {
    expect(carrierFleetRowFacts.drivers(driver('d'), HINT_PL)).toMatchObject({
      label: 'Jan Kowalski',
      secondary: '+48 600 123 456',
    });
    expect(carrierFleetRowFacts.drivers(driver('d', { pendingFields: ['phone'], phone: '' }), HINT_PL).secondary).toBeNull();
    expect(carrierFleetRowFacts.drivers(driver('d', { phone: '  ' }), HINT_PL).secondary).toBeNull();
    expect(carrierFleetRowFacts.drivers(driver('d', { firstName: ' Anna ', lastName: '' }), HINT_PL).label).toBe('Anna');
  });
});

describe('accessible names of the row buttons — §19.11.6 B', () => {
  it.each([
    ['pl', HINT_PL, ', do uzupełnienia'],
    ['en', HINT_EN, ', to complete'],
  ])('%s: the main text, plus the rowHint tail on a marked row', (_locale, hint, tail) => {
    const v = (over: Partial<V>) => carrierFleetRowFacts.vehicles(vehicle('v', over), hint).name;
    expect(v({ sideNumber: '117' })).toBe('WGM1234 · 117');
    expect(v({ sideNumber: '117', pendingFields: ['certificateL'] })).toBe(`WGM1234 · 117${tail}`);
    expect(v({})).toBe('WGM1234');
    expect(v({ pendingFields: ['rateImport'] })).toBe(`WGM1234${tail}`);

    expect(carrierFleetRowFacts.trailers(trailer('t'), hint).name).toBe('WGM 1234A');
    expect(carrierFleetRowFacts.trailers(trailer('t', { pendingFields: ['sideClearance'] }), hint).name).toBe(
      `WGM 1234A${tail}`,
    );

    const d = (over: Partial<D>) =>
      carrierFleetRowFacts.drivers(driver('d', { firstName: 'Anna', lastName: 'Zielińska', ...over }), hint).name;
    expect(d({})).toBe('Anna Zielińska');
    expect(d({ pendingFields: ['languages'] })).toBe(`Anna Zielińska${tail}`);
  });

  it('an inactive marked row has the tail too (its badge is there)', () => {
    const f = carrierFleetRowFacts.drivers(driver('d', { active: false, pendingFields: ['phone'] }), HINT_PL);
    expect(f.name).toBe('Jan Kowalski, do uzupełnienia');
  });

  it('an uncatalogued key: no tail', () => {
    const f = carrierFleetRowFacts.drivers(driver('d', { pendingFields: ['firstName'] }), HINT_PL);
    expect(f.name).toBe('Jan Kowalski');
  });

  it('the tail ⇔ `marked` ⇔ the row badge renders; the name starts with the label', () => {
    const cases: CarrierFleetRowFacts[] = [
      ...vRows([vehicle('1'), vehicle('2', { pendingFields: ['type'] }), vehicle('3', { pendingFields: ['x'] })]).map((r) => r.facts),
      ...tRows([trailer('4'), trailer('5', { pendingFields: ['trailerTypeId'] })]).map((r) => r.facts),
      ...dRows([driver('6'), driver('7', { pendingFields: ['licenseExpiry'] })]).map((r) => r.facts),
    ];
    const pending: Record<string, readonly string[]> = {
      '1': [], '2': ['type'], '3': ['x'], '4': [], '5': ['trailerTypeId'], '6': [], '7': ['licenseExpiry'],
    };
    const entityOf = (id: string) => (Number(id) <= 3 ? 'vehicle' : Number(id) <= 5 ? 'trailer' : 'driver');
    for (const f of cases) {
      expect(f.name.startsWith(f.label)).toBe(true);
      expect(f.name.endsWith(HINT_PL)).toBe(f.marked);
      const badge = pendingBadgeText(pl, { entity: entityOf(f.id), pendingFields: pending[f.id] });
      expect(badge !== null).toBe(f.marked);
    }
  });
});

// ─── Search ──────────────────────────────────────────────

describe('search — client-side, case- and diacritics-insensitive (decision 7)', () => {
  // The normalization itself (`normalizeSearch`, the former
  // `normalizeFleetSearch`) is tested in `lib/search/searchText.test.ts`.

  const match = (facts: CarrierFleetRowFacts, query: string) => carrierFleetRowMatches(facts, query);

  it('tractor: by side number and by plate, partial, any case; a plate with or without its spaces', () => {
    const f = carrierFleetRowFacts.vehicles(vehicle('v', { sideNumber: '117', plateNumber: 'WGM 1234A' }), HINT_PL);
    for (const q of ['117', '11', 'wgm', 'WGM 1234', 'wgm1234a', '1234a', 'WgM 12']) expect(match(f, q)).toBe(true);
    for (const q of ['118', 'wgx', 'std']) expect(match(f, q)).toBe(false);
    // Side number and plate in one query.
    expect(match(f, '117 wgm')).toBe(true);
    const compact = carrierFleetRowFacts.vehicles(vehicle('v', { plateNumber: 'WGM1234A' }), HINT_PL);
    expect(match(compact, 'wgm 1234a')).toBe(true);
  });

  it('tractor: the type is not searched', () => {
    const f = carrierFleetRowFacts.vehicles(vehicle('v', { type: 'MEGA', plateNumber: 'ABC1' }), HINT_PL);
    expect(match(f, 'mega')).toBe(false);
  });

  it('trailer: by plate only — not by the type name or code', () => {
    const f = carrierFleetRowFacts.trailers(trailer('t', { plateNumber: 'PO 7788K' }), HINT_PL);
    for (const q of ['po', 'PO 77', 'po7788k', '88k']) expect(match(f, q)).toBe(true);
    for (const q of ['firanka', 'xl']) expect(match(f, q)).toBe(false);
  });

  it('driver: first and last name, either order, partial', () => {
    const f = carrierFleetRowFacts.drivers(driver('d', { firstName: 'Anna', lastName: 'Zielińska' }), HINT_PL);
    for (const q of ['anna', 'ZIEL', 'anna zielinska', 'zielinska anna', 'zie an']) expect(match(f, q)).toBe(true);
    for (const q of ['anna nowak', 'kowal']) expect(match(f, q)).toBe(false);
  });

  it('driver: «Zielińska» is found by «zielinska», and the other way round', () => {
    const accented = carrierFleetRowFacts.drivers(driver('d', { lastName: 'Zielińska' }), HINT_PL);
    const plain = carrierFleetRowFacts.drivers(driver('d', { lastName: 'Zielinska' }), HINT_PL);
    expect(match(accented, 'zielinska')).toBe(true);
    expect(match(accented, 'ZIELIŃSKA')).toBe(true);
    expect(match(plain, 'Zielińska')).toBe(true);
  });

  it('driver: «ł» (no NFD decomposition) — «Michał Łuczak» by «michal luczak»', () => {
    const f = carrierFleetRowFacts.drivers(driver('d', { firstName: 'Michał', lastName: 'Łuczak' }), HINT_PL);
    expect(match(f, 'michal luczak')).toBe(true);
    expect(match(f, 'ŁUCZ')).toBe(true);
  });

  it('driver: the phone by its digits — spaces, «+», dashes, partial', () => {
    const f = carrierFleetRowFacts.drivers(driver('d', { phone: '+48 600 123 456' }), HINT_PL);
    for (const q of ['600123456', '600 123 456', '+48600', '600-123', '(48) 600', '456']) {
      expect(match(f, q)).toBe(true);
    }
    for (const q of ['700 123', '6001234567']) expect(match(f, q)).toBe(false);
  });

  it('driver: a marked phone is a placeholder — not searched', () => {
    const f = carrierFleetRowFacts.drivers(driver('d', { phone: '600123456', pendingFields: ['phone'] }), HINT_PL);
    expect(match(f, '600')).toBe(false);
  });

  it('an empty / blank query keeps every row in order; a miss keeps none', () => {
    const rows = sortCarrierFleetRows(dRows([driver('a', { lastName: 'Ąbc' }), driver('b'), driver('c', { active: false })]));
    expect(ids(filterCarrierFleetRows(rows, ''))).toEqual(ids(rows));
    expect(ids(filterCarrierFleetRows(rows, '   '))).toEqual(ids(rows));
    expect(filterCarrierFleetRows(rows, 'nikt')).toEqual([]);
  });

  it('the filter keeps the sort order', () => {
    const rows = sortCarrierFleetRows(
      vRows([
        vehicle('3', { sideNumber: '30', plateNumber: 'WGM3' }),
        vehicle('1', { sideNumber: '10', plateNumber: 'WGM1', active: false }),
        vehicle('2', { sideNumber: '20', plateNumber: 'WGM2', pendingFields: ['type'] }),
        vehicle('4', { sideNumber: '40', plateNumber: 'XYZ4' }),
      ]),
    );
    expect(ids(filterCarrierFleetRows(rows, 'wgm'))).toEqual(['2', '3', '1']);
  });
});

describe('search reset — tab change and every (re)open', () => {
  it('the scope: the shown tab while open, null while closed', () => {
    expect(carrierFleetSearchScope(true, 'trailers')).toBe('trailers');
    expect(carrierFleetSearchScope(false, 'trailers')).toBeNull();
    expect(carrierFleetSearchScope(true, null)).toBeNull();
  });

  it('the same scope keeps the very same object (no state update, no render loop)', () => {
    const s: CarrierFleetSearch = { scope: 'drivers', value: 'anna' };
    expect(carrierFleetSearchFor(s, 'drivers')).toBe(s);
  });

  // The component's state machine: each render applies `carrierFleetSearchFor`,
  // typing stores the value under the current scope.
  function session() {
    let state: CarrierFleetSearch = { scope: null, value: '' };
    const render = (open: boolean, tab: CarrierFleetType) => {
      state = carrierFleetSearchFor(state, carrierFleetSearchScope(open, tab));
      return state.value;
    };
    const type = (open: boolean, tab: CarrierFleetType, value: string) => {
      render(open, tab);
      state = { scope: carrierFleetSearchScope(open, tab), value };
    };
    return { render, type };
  }

  it('typing survives re-renders on the same tab', () => {
    const s = session();
    s.type(true, 'vehicles', '117');
    expect(s.render(true, 'vehicles')).toBe('117');
    expect(s.render(true, 'vehicles')).toBe('117');
  });

  it('a tab change empties it — and going back does not bring it back', () => {
    const s = session();
    s.type(true, 'vehicles', '117');
    expect(s.render(true, 'trailers')).toBe('');
    expect(s.render(true, 'vehicles')).toBe('');
  });

  it('closing empties it; reopening — on the same tab, after a card or a form — starts empty', () => {
    const s = session();
    s.type(true, 'drivers', 'anna');
    expect(s.render(false, 'drivers')).toBe('');
    expect(s.render(true, 'drivers')).toBe('');
  });
});

// ─── Body states ─────────────────────────────────────────

describe('body states — §19.11.3 «Состояния»', () => {
  const state = (over: Partial<Parameters<typeof carrierFleetBodyState>[0]>) =>
    carrierFleetBodyState({ isLoading: false, isError: false, total: 3, shown: 3, ...over });

  it('loading (also while the rights are being read) wins', () => {
    expect(state({ isLoading: true, total: 0, shown: 0 })).toBe('loading');
    expect(state({ isLoading: true })).toBe('loading');
  });

  it('error with nothing to show → the <ErrorState> block', () => {
    expect(state({ isError: true, total: 0, shown: 0 })).toBe('error');
  });

  it('loaded, no record → empty (a typed search does not change that)', () => {
    expect(state({ total: 0, shown: 0 })).toBe('empty');
  });

  it('records, the search hides them all → noResults', () => {
    expect(state({ total: 3, shown: 0 })).toBe('noResults');
  });

  it('records shown → rows (stale ones after a failed refetch too)', () => {
    expect(state({})).toBe('rows');
    expect(state({ isError: true })).toBe('rows');
  });

  it('a failed refetch over rows: the banner (as DataTable), not the block', () => {
    const all: CarrierFleetBodyState[] = ['loading', 'error', 'empty', 'noResults', 'rows'];
    expect(all.filter((s) => carrierFleetStaleBanner(s, true))).toEqual(['noResults', 'rows']);
    expect(all.filter((s) => carrierFleetStaleBanner(s, false))).toEqual([]);
  });

  it('the 100 limit notice: past the page, under a list or a search miss only', () => {
    const all: CarrierFleetBodyState[] = ['loading', 'error', 'empty', 'noResults', 'rows'];
    expect(all.filter((s) => carrierFleetLimitNotice(s, true))).toEqual(['noResults', 'rows']);
    expect(all.filter((s) => carrierFleetLimitNotice(s, false))).toEqual([]);
  });
});

// ─── Tabs and title ──────────────────────────────────────

describe('the shown tab (§19.11.9) and the title', () => {
  const readable = (...types: CarrierFleetType[]) =>
    Object.fromEntries(CARRIER_FLEET_TYPES.map((t) => [t, { canRead: types.includes(t) }])) as Record<
      CarrierFleetType,
      { canRead: boolean }
    >;

  it('the host\'s tab when readable', () => {
    for (const type of CARRIER_FLEET_TYPES) {
      expect(carrierFleetDialogTab(type, readable(...CARRIER_FLEET_TYPES))).toBe(type);
    }
  });

  it('not readable → the first readable in the strip order; none → null', () => {
    expect(carrierFleetDialogTab('vehicles', readable('trailers', 'drivers'))).toBe('trailers');
    expect(carrierFleetDialogTab('trailers', readable('vehicles', 'drivers'))).toBe('vehicles');
    expect(carrierFleetDialogTab('drivers', readable('drivers'))).toBe('drivers');
    expect(carrierFleetDialogTab('drivers', readable())).toBeNull();
  });

  it('isCarrierFleetType guards the tab value', () => {
    for (const type of CARRIER_FLEET_TYPES) expect(isCarrierFleetType(type)).toBe(true);
    for (const v of ['', 'delegations', 'Vehicles']) expect(isCarrierFleetType(v)).toBe(false);
  });

  it('«Flota — {name ?? login}» — a blank name is no name', () => {
    expect(carrierFleetDialogTitle(pl, { name: 'Trans-Pol', login: 'transpol01' })).toBe('Flota — Trans-Pol');
    expect(carrierFleetDialogTitle(en, { name: 'Trans-Pol', login: 'transpol01' })).toBe('Fleet — Trans-Pol');
    expect(carrierFleetDialogTitle(pl, { name: null, login: 'transpol01' })).toBe('Flota — transpol01');
    expect(carrierFleetDialogTitle(pl, { name: '   ', login: 'transpol01' })).toBe('Flota — transpol01');
  });
});

// ─── Write gates ─────────────────────────────────────────

describe('write gates (§19.11.9) — «Dodaj …» and the row badge', () => {
  it('a callback only with fleet.write AND the host\'s callback', () => {
    const onAdd = vi.fn();
    expect(carrierFleetWriteAction(true, onAdd)).toBe(onAdd);
    expect(carrierFleetWriteAction(false, onAdd)).toBeUndefined();
    expect(carrierFleetWriteAction(true, undefined)).toBeUndefined();
    expect(carrierFleetWriteAction(false, undefined)).toBeUndefined();
  });

  it('«Dodaj …» labels: the onboarding chips\' keys', () => {
    expect(CARRIER_FLEET_TYPES.map((t) => pl(CARRIER_FLEET_ADD_KEY[t]))).toEqual([
      'Dodaj ciągnik',
      'Dodaj naczepę',
      'Dodaj kierowcę',
    ]);
    expect(CARRIER_FLEET_TYPES.map((t) => en(CARRIER_FLEET_ADD_KEY[t]))).toEqual([
      'Add vehicle',
      'Add trailer',
      'Add driver',
    ]);
  });

  it('the badge is a button only with a gated callback AND catalogued marks', () => {
    const fill = vi.fn();
    expect(carrierFleetBadgeProps(undefined, 'vehicle', ['type'])).toEqual({});
    expect(carrierFleetBadgeProps(fill, 'vehicle', [])).toEqual({});
    expect(carrierFleetBadgeProps(fill, 'vehicle', ['notes'])).toEqual({});
    const props = carrierFleetBadgeProps(fill, 'vehicle', ['type']);
    expect(Object.keys(props)).toEqual(['onSelect']);
    props.onSelect?.();
    expect(fill).toHaveBeenCalledTimes(1);
    expect(fill).toHaveBeenCalledWith();
  });

  it('the whole chain: gate → bound to the row → onFillPending(type, row), inactive rows too', () => {
    // The fixture is a `Pick` of the DTO, so the mock takes that row type.
    const onFillPending = vi.fn<(type: CarrierFleetType, row: T) => void>();
    const row = trailer('t', { active: false, pendingFields: ['sideClearance'] });
    const fill = carrierFleetWriteAction(true, onFillPending);
    const props = carrierFleetBadgeProps(fill && (() => fill('trailers', row)), CARRIER_FLEET_ENTITY.trailers, row.pendingFields);
    props.onSelect?.();
    expect(onFillPending).toHaveBeenCalledWith('trailers', row);

    const denied = carrierFleetWriteAction(false, onFillPending);
    expect(carrierFleetBadgeProps(denied && (() => denied('trailers', row)), 'trailer', row.pendingFields)).toEqual({});
  });

  it('the badge button\'s name: «Do uzupełnienia: {fields} — uzupełnij dane»', () => {
    const text = pendingBadgeText(pl, { entity: 'driver', pendingFields: ['phone'], interactive: true });
    expect(text?.ariaLabel).toBe('Do uzupełnienia: Telefon — uzupełnij dane');
  });

  it('a host narrows `row` by `type` (typed rest tuple — `tsc` checks this block)', () => {
    const seen: string[] = [];
    const handler: CarrierFleetRowHandler = (type, row) => {
      // Fields only one DTO has: each branch compiles only when narrowed.
      if (type === 'vehicles') seen.push(row.lifecycleStatus);
      else if (type === 'trailers') seen.push(row.trailerType.name);
      else seen.push(row.loginSlug);
    };
    expect(typeof handler).toBe('function');
  });

  it('the entity of each type', () => {
    expect(CARRIER_FLEET_ENTITY).toEqual({ vehicles: 'vehicle', trailers: 'trailer', drivers: 'driver' });
  });
});

// ─── Focus on (re)open ───────────────────────────────────

describe('focus on (re)open — §19.11.4', () => {
  it('element ids are unique per type, record and target', () => {
    const all = CARRIER_FLEET_TYPES.flatMap((type) =>
      (['row', 'badge'] as const).map((target) => carrierFleetElementId(':r1:', type, 'id-1', target)),
    );
    expect(new Set(all).size).toBe(6);
    expect(carrierFleetElementId(':r1:', 'drivers', 'id-1', 'badge')).toBe(':r1:-drivers-badge-id-1');
  });

  it('a row request: its main button', () => {
    expect(carrierFleetFocusIds('b', 'vehicles', { type: 'vehicles', id: 'x', target: 'row' })).toEqual([
      'b-vehicles-row-x',
    ]);
  });

  it('a badge request: the badge, then (badge gone) the row button', () => {
    expect(carrierFleetFocusIds('b', 'drivers', { type: 'drivers', id: 'x', target: 'badge' })).toEqual([
      'b-drivers-badge-x',
      'b-drivers-row-x',
    ]);
  });

  it('no request, another tab, or no tab → nothing to try (the selected tab then)', () => {
    expect(carrierFleetFocusIds('b', 'vehicles', null)).toEqual([]);
    expect(carrierFleetFocusIds('b', 'vehicles', undefined)).toEqual([]);
    expect(carrierFleetFocusIds('b', 'trailers', { type: 'vehicles', id: 'x', target: 'row' })).toEqual([]);
    expect(carrierFleetFocusIds('b', null, { type: 'vehicles', id: 'x', target: 'row' })).toEqual([]);
  });

  it('the first element that is there wins', () => {
    const dom: Record<string, string> = { 'b-drivers-row-x': 'ROW' };
    const lookup = (id: string) => dom[id] ?? null;
    expect(firstFocusable(['b-drivers-badge-x', 'b-drivers-row-x'], lookup)).toBe('ROW');
    dom['b-drivers-badge-x'] = 'BADGE';
    expect(firstFocusable(['b-drivers-badge-x', 'b-drivers-row-x'], lookup)).toBe('BADGE');
    expect(firstFocusable(['gone'], lookup)).toBeNull();
    expect(firstFocusable([], lookup)).toBeNull();
  });
});

// ─── Sources ─────────────────────────────────────────────

// The component cannot be rendered here — pin its wiring.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

/** The source without `//` and block comments — for «never X» checks that prose may mention. */
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('sources — CarrierFleetDialog.tsx', () => {
  const src = read('./CarrierFleetDialog.tsx');
  const code = stripComments(src);

  it('a client component on the plain <Dialog>; the container of §19.11.3', () => {
    expect(src.startsWith("'use client';")).toBe(true);
    expect(code).not.toContain('EntityDetailModal');
    expect(src).toMatch(
      /<DialogContent\s+onOpenAutoFocus=\{handleOpenAutoFocus\}\s+className="flex max-h-\[85vh\] min-h-\[min\(36rem,85vh\)\] w-\[calc\(100%-2rem\)\] max-w-2xl flex-col p-0"\s*>/,
    );
  });

  it('header, tabs, toolbar, footer fixed; the list the only scroller', () => {
    expect(src).toContain('<div className="shrink-0 px-6 pt-6 pb-3 pr-12">');
    expect(src).toContain('className="shrink-0 overflow-x-auto overflow-y-hidden px-6"');
    expect(src).toContain(
      '<div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-6 py-3">',
    );
    expect(src).toContain('<div className="shrink-0 border-t border-border px-6 py-4">');
    expect(src.match(/overflow-y-auto/g)).toHaveLength(1);
    expect(src).toContain('className="min-h-0 flex-1 overflow-y-auto px-3 py-2"');
  });

  it('title «Flota — {carrier}», hidden description', () => {
    expect(src).toMatch(
      /<DialogTitle className="text-\[17px\] font-bold leading-tight text-text">\s*\{carrierFleetDialogTitle\(t, carrier\)\}\s*<\/DialogTitle>/,
    );
    expect(src).toContain(
      `<DialogDescription className="sr-only">{t('carrierFleet.description')}</DialogDescription>`,
    );
  });

  it('tabs: only readable types (strip entries), named, count + marker; controlled', () => {
    expect(src).toContain('const shown = carrierFleetDialogTab(tab, fleet);');
    expect(src).toContain('const entries = carrierFleetStripEntries(t, fleet, carrier.pendingFleet);');
    expect(src).toMatch(
      /<TabsTrigger\s+key=\{type\}\s+value=\{type\}\s+aria-label=\{ariaLabel\}\s+className="inline-flex shrink-0 items-center whitespace-nowrap"\s*>\s*\{label\}\s*\{count\.kind === 'shown' \? \(\s*<span className="ml-1\.5 tabular-nums text-text-sub">\{count\.text\}<\/span>[\s\S]*?<PendingCount count=\{pending\} \/>\s*<\/TabsTrigger>/,
    );
    expect(src).toContain('if (isCarrierFleetType(value) && value !== shown) onTabChange(value);');
    expect(src).toContain('<TabsContent value={shown} tabIndex={-1} className="flex min-h-0 flex-1 flex-col">');
  });

  it('search: always, type="search", placeholder per type, aria-controls → the list', () => {
    expect(src).toContain("const placeholder = shown ? t(`carrierFleet.search.${shown}`) : '';");
    expect(src).toMatch(
      /<Input\s+ref=\{searchRef\}\s+type="search"[\s\S]*?value=\{search\.value\}\s+onChange=\{\(e\) => setSearchState\(\{ scope, value: e\.target\.value \}\)\}\s+placeholder=\{placeholder\}\s+aria-label=\{placeholder\}\s+aria-controls=\{listId\}/,
    );
    expect(src).toContain('id={listId}');
  });

  it('search reset: a new scope empties it during render', () => {
    expect(src).toContain('const scope = carrierFleetSearchScope(open, shown);');
    expect(src).toContain('const search = carrierFleetSearchFor(searchState, scope);');
    expect(src).toContain('if (search !== searchState) setSearchState(search);');
  });

  it('write gates: fleet.write AND the callback, for «Dodaj» and for the badge', () => {
    expect(src).toContain("const canWrite = useCan('fleet.write');");
    expect(src).toContain('const add = carrierFleetWriteAction(canWrite, onAdd);');
    expect(src).toContain('const fill = carrierFleetWriteAction(canWrite, onFillPending);');
    expect(src).toContain('{add ? <AddFleetButton type={shown} onAdd={() => add(shown)} className="ml-auto" /> : null}');
    // The raw host callbacks are never called directly — only the gated `add` / `fill`.
    expect(code).not.toMatch(/\bonFillPending\(/);
    expect(code).not.toMatch(/\bonAdd\(/);
    expect(code).not.toMatch(/=\{onFillPending\}/);
  });

  it.each(CARRIER_FLEET_TYPES)('the %s branch binds every callback to its own type', (type) => {
    const kit = { vehicles: 'VEHICLE_KIT', trailers: 'TRAILER_KIT', drivers: 'DRIVER_KIT' }[type];
    expect(src).toContain(
      [
        `      <FleetList`,
        `        key="${type}"`,
        `        list={fleet.${type}}`,
        `        kit={${kit}}`,
        `        query={search.value}`,
        `        listId={listId}`,
        `        baseId={baseId}`,
        `        rowHint={rowHint}`,
        `        onOpen={(row) => onOpenItem('${type}', row)}`,
        `        onFill={fill && ((row) => fill('${type}', row))}`,
        `        onAdd={add && (() => add('${type}'))}`,
        `        onClearSearch={clearSearch}`,
        `      />`,
      ].join('\n'),
    );
  });

  it('the row: <ul role="list">, the <li> recipe, the stretched button named by the model', () => {
    expect(src).toContain('<ul role="list" className="space-y-0.5 text-sm">');
    expect(src).toContain(
      'className="relative flex min-h-12 items-center gap-x-3 rounded-lg px-3 py-2 hover:bg-input"',
    );
    expect(src).toMatch(
      /<button\s+id=\{carrierFleetElementId\(baseId, kit\.type, facts\.id, 'row'\)\}\s+type="button"\s+aria-label=\{facts\.name\}\s+onClick=\{\(\) => onOpen\(row\)\}\s+className=\{ROW_BUTTON_CLASS\}\s*>/,
    );
    expect(src).toContain("\"after:absolute after:inset-0 after:rounded-lg after:content-[''] \"");
    expect(src).toContain(
      "'focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-brand'",
    );
    // The stretch hangs off the <li>: the button itself is never positioned.
    const buttonClass = src.match(/const ROW_BUTTON_CLASS =([\s\S]*?);\n/)?.[1] ?? '';
    const tokens = buttonClass.replace(/["'+]/g, ' ').split(/\s+/).filter(Boolean);
    expect(tokens).toContain('after:absolute');
    for (const positioned of ['relative', 'absolute', 'fixed', 'sticky']) expect(tokens).not.toContain(positioned);
    expect(src).toContain('<ChevronRight size={16} aria-hidden className="shrink-0 text-text-sub" />');
  });

  it('the badge: a sibling after the button, above the stretch only as a button, card sizing', () => {
    expect(src).toMatch(
      /<\/button>\s*\{\/\* Not positioned: a click on the status goes to the row\. \*\/\}\s*\{kit\.status\(row\)\}[\s\S]*?<PendingDataBadge\s+id=\{carrierFleetElementId\(baseId, kit\.type, facts\.id, 'badge'\)\}\s+entity=\{entity\}\s+pendingFields=\{row\.pendingFields\}\s+context="card"\s+className=\{badge\.onSelect \? 'relative z-10' : undefined\}\s+\{\.\.\.badge\}\s*\/>/,
    );
    expect(src).toContain(
      'const badge = carrierFleetBadgeProps(onFill && (() => onFill(row)), entity, row.pendingFields);',
    );
  });

  it('inactive rows: text-text-sub, never opacity', () => {
    expect(src).toContain("<span className={cn('min-w-0', facts.active ? 'text-text' : 'text-text-sub')}>");
    expect(src).toContain('{kit.main(row, !facts.active)}');
    expect(src).toContain("const INACTIVE_VEHICLE_LABEL = 'text-text-sub [&>span]:text-text-sub';");
    expect(code).not.toMatch(/opacity/);
  });

  it('per type: <VehicleLabel stacked> + status badge; plate mono; full name; active / inactive', () => {
    expect(src).toMatch(
      /<VehicleLabel\s+plateNumber=\{vehicle\.plateNumber\}\s+sideNumber=\{vehicle\.sideNumber\}\s+layout="stacked"/,
    );
    expect(src).toContain(
      '<VehicleStatusBadge status={vehicle.lifecycleStatus} daysSinceReturn={vehicle.daysSinceReturn} />',
    );
    expect(src).toContain('<span className="font-mono font-semibold">{trailer.plateNumber}</span>');
    expect(src).toContain('<span className="font-semibold">{driverFullName(driver)}</span>');
    expect(src).toMatch(
      /active \? \(\s*<Badge variant="success">\{t\('active'\)\}<\/Badge>\s*\) : \(\s*<Badge variant="muted">\{t\('inactive'\)\}<\/Badge>\s*\)/,
    );
  });

  it('states: 4 × h-12 skeletons, ErrorState with retry, EmptyState per type, SearchX + clear, limit', () => {
    expect(src).toContain('const SKELETON_ROWS = [0, 1, 2, 3] as const;');
    expect(src).toContain('<Skeleton key={i} className="h-12 rounded-lg" />');
    expect(src).toContain('body = <ErrorState {...queryErrorProps(list.query)} />;');
    expect(src).toContain('<ErrorState variant="banner" {...queryErrorProps(list.query)} className="mb-2" />');
    expect(src).toMatch(
      /<EmptyState\s+icon=\{FLEET_ICON\[kit\.type\]\}\s+title=\{t\(`carrierFleet\.empty\.\$\{kit\.type\}\.title`\)\}\s+message=\{t\(`carrierFleet\.empty\.\$\{kit\.type\}\.message`\)\}\s+action=\{onAdd \? <AddFleetButton type=\{kit\.type\} onAdd=\{onAdd\} \/> : undefined\}\s*\/>/,
    );
    expect(src).toMatch(
      /<EmptyState\s+icon=\{SearchX\}\s+title=\{t\('carrierFleet\.noResults'\)\}\s+action=\{\s*<Button type="button" variant="outline" size="sm" onClick=\{onClearSearch\}>\s*\{t\('common\.clearFilters'\)\}/,
    );
    expect(src).toContain('{carrierFleetLimitNotice(state, list.overflow) ? (');
    expect(src).toContain(`<p className="px-3 pt-2 text-xs text-text-sub">{t('carrierFleet.limitNotice')}</p>`);
  });

  it('«Dodaj …»: outline sm, Plus, the onboarding label', () => {
    expect(src).toMatch(
      /<Button\s+type="button"\s+variant="outline"\s+size="sm"\s+className=\{cn\('max-sm:min-h-11', className\)\}\s+onClick=\{onAdd\}\s*>\s*<Plus size=\{14\} aria-hidden \/>\s*\{t\(CARRIER_FLEET_ADD_KEY\[type\]\)\}/,
    );
  });

  it('footer: «Wstecz» ghost with ArrowLeft — one level up; no primary action', () => {
    expect(src).toMatch(
      /<Button\s+type="button"\s+variant="ghost"\s+size="sm"\s+className="min-h-\[44px\] gap-1\.5 sm:min-h-0"\s+onClick=\{\(\) => onOpenChange\(false\)\}\s*>\s*<ArrowLeft size=\{14\} aria-hidden="true" \/>\s*\{t\('entityDetail\.back'\)\}/,
    );
    expect(src).not.toMatch(/variant="default"/);
    expect(src).not.toMatch(/bg-brand/);
  });

  it('focus on open: the request, else the selected tab; prevented only when found', () => {
    expect(src).toMatch(
      /firstFocusable\(carrierFleetFocusIds\(baseId, shown, focusOnOpen\), focusableButton\) \?\?\s*rootRef\.current\?\.querySelector<HTMLElement>\('\[role="tab"\]\[aria-selected="true"\]'\) \?\?\s*null;\s*if \(target === null\) return;\s*event\.preventDefault\(\);\s*target\.focus\(\);/,
    );
    expect(src).toContain('return element instanceof HTMLButtonElement && !element.disabled ? element : null;');
    expect(src).toContain('<div ref={rootRef} className="flex min-h-0 flex-1 flex-col">');
  });

  it('every literal message key renders in both bundles', () => {
    const keys = [...src.matchAll(/\bt\('([a-zA-Z.]+)'\)/g)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(5);
    for (const t of [pl, en]) {
      for (const key of keys) {
        // `ActiveBadge` reads `common` — its `t('active')` is `common.active`.
        const full = key.includes('.') ? key : `common.${key}`;
        expect(t(full)).not.toBe('');
      }
      for (const type of CARRIER_FLEET_TYPES) {
        expect(t(`carrierFleet.search.${type}`)).not.toBe('');
        expect(t(`carrierFleet.empty.${type}.title`)).not.toBe('');
        expect(t(`carrierFleet.empty.${type}.message`)).not.toBe('');
      }
    }
  });
});

describe('the host — stage 7 mounts it on the carriers page only', () => {
  const webRoot = fileURLToPath(new URL('../../', import.meta.url));

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
    });
  }

  it('only CarriersView imports the dialog (the chain of §19.11.4)', () => {
    const importers = ['app', 'components', 'lib']
      .flatMap((dir) => sourceFiles(join(webRoot, dir)))
      .filter((file) => !/carrierFleetDialogModel(\.test)?\.ts$|CarrierFleetDialog\.tsx$/.test(file))
      .filter((file) => /CarrierFleetDialog\b/.test(readFileSync(file, 'utf8')))
      // Comments may name it (the strip, the hook); an import may not.
      .filter((file) => /from ['"][^'"]*CarrierFleetDialog['"]/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(webRoot, file).replace(/\\/g, '/'));
    expect(importers).toEqual(['app/(employee)/employee/carriers/CarriersView.tsx']);
  });
});
