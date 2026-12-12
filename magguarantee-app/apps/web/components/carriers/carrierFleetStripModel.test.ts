// docs/14 §19.11.2 (stage 5 of §19.11.13) — the «Flota» strip of the carrier
// card: which buttons, in which order, what number and what name, over the
// real bundles; plus the two additive props of `EntityDetailModal` it needs
// (`headerExtra`, `closeVariant`).
//
// No DOM in the web tests (vitest.config.ts), so the components are not
// rendered: the decisions live in `carrierFleetStripModel.ts` (pinned first), and
// the `sources` blocks pin the `.tsx` wiring — including that the modal
// without the new props is what it was before the stage.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import type { PendingTranslate } from '@/components/fleet/pendingDataBadgeModel';
import { CARRIER_FLEET_TYPES, type CarrierFleetType } from '@/lib/hooks/useCarrierFleet';
import { cn } from '@/lib/utils';

import {
  carrierFleetCount,
  carrierFleetEntryAria,
  carrierFleetStripEntries,
  carrierFleetStripVisible,
  type CarrierFleetListState,
  type CarrierFleetListStates,
} from './carrierFleetStripModel';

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

// List states as `useCarrierFleet` produces them.
const loaded = (total: number, overflow = false): CarrierFleetListState => ({
  canRead: true,
  query: { isError: false, data: { items: [], nextCursor: overflow ? 'next' : null } },
  total,
  overflow,
});
const loading = (): CarrierFleetListState => ({
  canRead: true,
  query: { isError: false, data: undefined },
  total: 0,
  overflow: false,
});
const failed = (withStaleData = false): CarrierFleetListState => ({
  canRead: true,
  query: { isError: true, data: withStaleData ? { items: [], nextCursor: null } : undefined },
  total: 0,
  overflow: false,
});
const unreadable = (): CarrierFleetListState => ({ ...loading(), canRead: false });

const fleetOf = (over: Partial<CarrierFleetListStates> = {}): CarrierFleetListStates => ({
  vehicles: loaded(3),
  trailers: loaded(2),
  drivers: loaded(0),
  ...over,
});

const NO_PENDING = { vehicles: 0, trailers: 0, drivers: 0 };

describe('the count of a button', () => {
  it('loading: a skeleton, no number', () => {
    expect(carrierFleetCount(pl, loading())).toEqual({ kind: 'loading' });
  });

  it('error: no number (also over stale data) — the button stays', () => {
    expect(carrierFleetCount(pl, failed())).toEqual({ kind: 'hidden' });
    expect(carrierFleetCount(pl, failed(true))).toEqual({ kind: 'hidden' });
  });

  it('zero is drawn («Kierowcy 0»)', () => {
    expect(carrierFleetCount(pl, loaded(0))).toEqual({ kind: 'shown', text: '0' });
  });

  it('n: the rows of the list', () => {
    expect(carrierFleetCount(pl, loaded(7))).toEqual({ kind: 'shown', text: '7' });
    expect(carrierFleetCount(pl, loaded(100))).toEqual({ kind: 'shown', text: '100' });
  });

  it.each([pl, en])('overflow (next cursor): «100+»', (t) => {
    expect(carrierFleetCount(t, loaded(100, true))).toEqual({ kind: 'shown', text: '100+' });
  });
});

describe('accessible names — they start with the visible text', () => {
  it('a number, no marker: «{type}: {count}»', () => {
    expect(carrierFleetEntryAria(pl, 'Ciągniki', { kind: 'shown', text: '3' }, 0)).toBe('Ciągniki: 3');
    expect(carrierFleetEntryAria(en, 'Vehicles', { kind: 'shown', text: '3' }, 0)).toBe('Vehicles: 3');
    expect(carrierFleetEntryAria(pl, 'Kierowcy', { kind: 'shown', text: '0' }, 0)).toBe('Kierowcy: 0');
  });

  it('a number and a marker: «{type}: {count}, {pending} do uzupełnienia»', () => {
    expect(carrierFleetEntryAria(pl, 'Naczepy', { kind: 'shown', text: '2' }, 1)).toBe(
      'Naczepy: 2, 1 do uzupełnienia',
    );
    expect(carrierFleetEntryAria(en, 'Trailers', { kind: 'shown', text: '100+' }, 4)).toBe(
      'Trailers: 100+, 4 to complete',
    );
  });

  it.each([{ kind: 'loading' as const }, { kind: 'hidden' as const }])(
    'no number ($kind): the visible text; with a marker «{type}, {pending} do uzupełnienia»',
    (count) => {
      expect(carrierFleetEntryAria(pl, 'Ciągniki', count, 0)).toBe('Ciągniki');
      expect(carrierFleetEntryAria(pl, 'Ciągniki', count, 2)).toBe('Ciągniki, 2 do uzupełnienia');
      expect(carrierFleetEntryAria(en, 'Vehicles', count, 2)).toBe('Vehicles, 2 to complete');
    },
  );

  it('a marker of 0 / below / NaN is no marker (as <PendingCount>)', () => {
    for (const pending of [0, -1, Number.NaN]) {
      expect(carrierFleetEntryAria(pl, 'Ciągniki', { kind: 'shown', text: '1' }, pending)).toBe('Ciągniki: 1');
    }
  });

  it.each([pl, en])('every name of a full strip begins with its button text', (t) => {
    const states = [loaded(3), loaded(0), loaded(100, true), loading(), failed()];
    for (const state of states) {
      for (const pending of [0, 1]) {
        const entries = carrierFleetStripEntries(
          t,
          { vehicles: state, trailers: state, drivers: state },
          { vehicles: pending, trailers: pending, drivers: pending },
        );
        for (const e of entries) expect(e.ariaLabel.startsWith(e.label)).toBe(true);
      }
    }
  });
});

describe('the buttons — order, labels, markers', () => {
  it('Ciągniki · Naczepy · Kierowcy, whatever order the data comes in', () => {
    const entries = carrierFleetStripEntries(pl, fleetOf(), NO_PENDING);
    expect(entries.map((e) => e.type)).toEqual(['vehicles', 'trailers', 'drivers']);
    expect(entries.map((e) => e.label)).toEqual(['Ciągniki', 'Naczepy', 'Kierowcy']);
    expect(carrierFleetStripEntries(en, fleetOf(), NO_PENDING).map((e) => e.label)).toEqual([
      'Vehicles',
      'Trailers',
      'Drivers',
    ]);
  });

  it('the example of §19.11.2: «Ciągniki 3», «Naczepy 2 ✎1», «Kierowcy 0»', () => {
    const entries = carrierFleetStripEntries(pl, fleetOf(), { vehicles: 0, trailers: 1, drivers: 0 });
    expect(entries.map(({ count, pending, ariaLabel }) => ({ count, pending, ariaLabel }))).toEqual([
      { count: { kind: 'shown', text: '3' }, pending: 0, ariaLabel: 'Ciągniki: 3' },
      { count: { kind: 'shown', text: '2' }, pending: 1, ariaLabel: 'Naczepy: 2, 1 do uzupełnienia' },
      { count: { kind: 'shown', text: '0' }, pending: 0, ariaLabel: 'Kierowcy: 0' },
    ]);
  });

  it('the marker is pendingFleet (active records), independent of the count', () => {
    // 1 row in the list but 3 marked: the list may be past its page.
    const entries = carrierFleetStripEntries(
      pl,
      fleetOf({ drivers: loading() }),
      { vehicles: 5, trailers: 0, drivers: 2 },
    );
    expect(entries.map((e) => e.pending)).toEqual([5, 0, 2]);
    expect(entries[2]?.ariaLabel).toBe('Kierowcy, 2 do uzupełnienia');
  });

  it('no pendingFleet (defensive): no markers', () => {
    for (const pendingFleet of [null, undefined]) {
      expect(carrierFleetStripEntries(pl, fleetOf(), pendingFleet).map((e) => e.pending)).toEqual([0, 0, 0]);
    }
  });

  it('a failed list keeps its button — only the number goes', () => {
    const entries = carrierFleetStripEntries(pl, fleetOf({ trailers: failed() }), NO_PENDING);
    expect(entries.map((e) => e.type)).toEqual(['vehicles', 'trailers', 'drivers']);
    expect(entries[1]).toMatchObject({ count: { kind: 'hidden' }, ariaLabel: 'Naczepy' });
  });
});

describe('rights (§19.11.9) — a button per readable type, no strip without any', () => {
  it.each(CARRIER_FLEET_TYPES)('without %s.read: no %s button, the others stay in order', (type) => {
    const entries = carrierFleetStripEntries(pl, fleetOf({ [type]: unreadable() }), NO_PENDING);
    expect(entries.map((e) => e.type)).toEqual(CARRIER_FLEET_TYPES.filter((t) => t !== type));
    expect(carrierFleetStripVisible(fleetOf({ [type]: unreadable() }))).toBe(true);
  });

  it.each(CARRIER_FLEET_TYPES)('only %s.read: that button alone', (type) => {
    const only = Object.fromEntries(
      CARRIER_FLEET_TYPES.map((t) => [t, t === type ? loaded(1) : unreadable()]),
    ) as Record<CarrierFleetType, CarrierFleetListState>;
    expect(carrierFleetStripEntries(pl, only, NO_PENDING).map((e) => e.type)).toEqual([type]);
    expect(carrierFleetStripVisible(only)).toBe(true);
  });

  it('no right at all: no buttons and no strip — even with markers', () => {
    const none = { vehicles: unreadable(), trailers: unreadable(), drivers: unreadable() };
    expect(carrierFleetStripEntries(pl, none, { vehicles: 1, trailers: 1, drivers: 1 })).toEqual([]);
    expect(carrierFleetStripVisible(none)).toBe(false);
  });
});

// The components cannot be rendered here — pin their wiring.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

describe('sources — CarrierFleetStrip.tsx', () => {
  const src = read('./CarrierFleetStrip.tsx');

  it('entries from the model; nothing rendered without any', () => {
    expect(src).toContain('const entries = carrierFleetStripEntries(t, fleet, carrier.pendingFleet);');
    expect(src).toContain('if (entries.length === 0) return null;');
  });

  it('a group labelled by the «Flota» caption in the section-title recipe (§6.4)', () => {
    expect(src).toContain('const labelId = useId();');
    expect(src).toMatch(
      /<div role="group" aria-labelledby=\{labelId\} className="flex flex-wrap items-center gap-2">\s*<span\s+id=\{labelId\}\s+className="text-\[11px\] font-semibold uppercase tracking-\[0\.08em\] text-text-sub"\s*>\s*\{t\('carrierFleet\.strip'\)\}\s*<\/span>/,
    );
  });

  it('each button: outline sm, 44 px on mobile, the model name, opens its tab', () => {
    expect(src).toMatch(
      /<Button\s+key=\{type\}\s+type="button"\s+variant="outline"\s+size="sm"\s+className="max-sm:min-h-11"\s+aria-label=\{ariaLabel\}\s+onClick=\{\(\) => onOpen\(type\)\}\s*>/,
    );
    expect(src).not.toMatch(/variant="default"/);
  });

  it('icon, text, count (or skeleton / nothing), marker — in that order', () => {
    expect(src).toMatch(
      /<Icon size=\{14\} aria-hidden \/>[\s\S]*?\{label\}\s*\{count\.kind === 'shown' \? \(\s*<span className="ml-1 tabular-nums text-text-sub">\{count\.text\}<\/span>\s*\) : count\.kind === 'loading' \? \(\s*<Skeleton aria-hidden className="ml-1 inline-block h-3\.5 w-4" \/>\s*\) : null\}\s*<PendingCount count=\{pending\} \/>/,
    );
  });

  it('the fleet chip icons: Truck / Container / UserRound', () => {
    expect(src).toMatch(
      /const FLEET_ICON: Record<CarrierFleetType, LucideIcon> = \{\s*vehicles: Truck,\s*trailers: Container,\s*drivers: UserRound,\s*\};/,
    );
  });
});

describe('sources — EntityDetailModal: headerExtra + closeVariant, unchanged without them', () => {
  const src = read('../ui/EntityDetailModal.tsx');

  it('both props are optional; the close variant defaults to «Zamknij»', () => {
    expect(src).toContain('headerExtra?: ReactNode;');
    expect(src).toContain("closeVariant?: 'close' | 'back';");
    expect(src).toContain("closeVariant = 'close',");
    expect(src).toContain("const back = closeVariant === 'back';");
  });

  it('headerExtra: a hairline zone right under the badge row, inside the pinned header', () => {
    expect(src).toMatch(
      /<div className="shrink-0 border-b border-border px-6 pt-6 pb-4 pr-12 lg:px-8 lg:pt-7">[\s\S]*?\{badges != null \? \(\s*<div className="mt-2 flex flex-wrap items-center gap-1\.5">\s*\{badges\}\s*<\/div>\s*\) : null\}\s*\{\/\* Pinned with the header — never scrolls with the body \(§6\.3\)\. \*\/\}\s*\{headerExtra != null \? \(\s*<div className="mt-3 border-t border-border\/60 pt-3">\s*\{headerExtra\}\s*<\/div>\s*\) : null\}\s*<\/div>\s*\{\/\* ── Body \(scrollable\)/,
    );
  });

  it('the secondary button: same close, «Wstecz» + ArrowLeft only for back', () => {
    expect(src).toMatch(
      /<Button\s+ref=\{closeButtonRef\}\s+type="button"\s+variant="ghost"\s+size="sm"\s+className=\{cn\(\s*onEdit == null && 'min-h-\[44px\] sm:min-h-0',\s*back && 'gap-1\.5',\s*\)\}\s+onClick=\{\(\) => onOpenChange\(false\)\}\s*>\s*\{back \? \(\s*<>\s*<ArrowLeft size=\{14\} aria-hidden="true" \/>\s*\{t\('back'\)\}\s*<\/>\s*\) : \(\s*t\('close'\)\s*\)\}\s*<\/Button>/,
    );
  });

  it('without closeVariant the button class is exactly the old one', () => {
    for (const noEdit of [true, false]) {
      expect(cn(noEdit && 'min-h-[44px] sm:min-h-0', false)).toBe(cn(noEdit && 'min-h-[44px] sm:min-h-0'));
    }
  });

  it('the rest of the footer is untouched: extra actions, then «Edytuj»', () => {
    expect(src).toMatch(
      /<\/Button>\s*\{extraActions\}\s*\{onEdit != null \? \(\s*<Button\s+type="button"\s+size="sm"\s+className="min-h-\[44px\] gap-1\.5 sm:min-h-0"\s+onClick=\{handleEdit\}\s*>\s*<Pencil size=\{14\} aria-hidden="true" \/>\s*\{t\('edit'\)\}/,
    );
  });

  it.each([pl, en])('the «Wstecz» label exists next to «Zamknij»', (t) => {
    expect(t('entityDetail.back')).toBe(t === pl ? 'Wstecz' : 'Back');
    expect(t('entityDetail.close')).toBe(t === pl ? 'Zamknij' : 'Close');
  });
});

describe('i18n §19.11.10 — the keys stage 6 will use render in both bundles', () => {
  it.each([pl, en])('title, description, tabs, search, empty, noResults, limitNotice', (t) => {
    expect(t('carrierFleet.title', { carrier: 'Trans-Pol' })).toMatch(/^(Flota|Fleet) — Trans-Pol$/);
    for (const key of ['description', 'noResults', 'limitNotice', 'strip']) {
      expect(t(`carrierFleet.${key}`)).not.toBe('');
    }
    for (const type of CARRIER_FLEET_TYPES) {
      expect(t(`carrierFleet.search.${type}`)).toMatch(/…$/);
      expect(t(`carrierFleet.empty.${type}.title`)).not.toBe('');
      expect(t(`carrierFleet.empty.${type}.message`)).toMatch(/\.$/);
    }
  });

  it('PL texts as in §19.11.10', () => {
    expect(pl('carrierFleet.strip')).toBe('Flota');
    expect(pl('carrierFleet.limitNotice')).toBe('Pokazano pierwsze 100 pozycji.');
    expect(pl('carrierFleet.empty.drivers.title')).toBe('Brak kierowców');
    expect(pl('carrierFleet.search.vehicles')).toBe('Szukaj po numerze rejestracyjnym lub bocznym…');
  });
});
