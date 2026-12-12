// docs/14 §27.1 / §27.10 / §27.11 / §27.8 (docs/42 stage 6) — the carrier's
// words on the carrier's paths. No DOM in the web tests: the sources are read
// (comments out) and the bundles are scanned.
//
//   - no internal key reaches a carrier screen: `guarantee.fleet.*` («Gwarancja»
//     / single «W trasie»), `removeTitle` / `vehicleStatus.do_usuniecia`
//     («Do usunięcia»), `moneyLabelTotalPaid` / `detail.totalPaid`
//     («Wypłacono»), the reminder strip on «Wnioski»;
//   - every tractor-status badge of the portal is `audience="carrier"`, and
//     only the portal passes it (the internal screens keep their output);
//   - «Przebieg» reads «Z przebiegiem» / «Bez przebiegu» / «Tylko z
//     przebiegiem» — never `weryfikator.km.tiles.inMotion` / `idle` or
//     `myKm.filter.inMotionOnly` — on the carrier's board only;
//   - the carrier bundle has no «Do usunięcia», no «W ruchu» / «Nie jeżdżą»,
//     no «wypłacono» / "paid" at all (since 11.12 the «uznana» banner has no
//     «zostanie wypłacona» either);
//   - owner decision 2026-12-11 (§27.27): the claim page has no hero — its
//     keys and helpers (`claimHero`, `headlineAmount`, `moneyLabel*`,
//     `hero*`, `requestedSmall`, `totalBreakdown`) are on no carrier path; the
//     strip and the card take their amounts from `claimMoneyChain`.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB = fileURLToPath(new URL('../../', import.meta.url));
/** Comments out — a note may mention anything. */
const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const code = (path: string) => strip(readFileSync(join(WEB, path), 'utf8'));
/** Whitespace squashed, so a pin does not depend on line wrapping. */
const flat = (path: string) => code(path).replace(/\s+/g, ' ');

function sourcesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string) => {
    for (const name of readdirSync(abs)) {
      const path = join(abs, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
    }
  };
  walk(join(WEB, dir));
  return out.map((abs) => relative(WEB, abs).split(sep).join('/')).sort();
}

const CARRIER_DIRS = ['app/(carrier)', 'components/carrier'];
const carrierFiles = CARRIER_DIRS.flatMap(sourcesUnder);
const isCarrierPath = (path: string) => CARRIER_DIRS.some((dir) => path.startsWith(`${dir}/`));
const internalFiles = ['app', 'components']
  .flatMap(sourcesUnder)
  .filter((path) => !isCarrierPath(path));

/** Every `<Tag …>` opening element of a source (an arrow `=>` in a prop is not its end). */
const elements = (src: string, tag: string) =>
  src.match(new RegExp(`<${tag}\\b(?:=>|[^>])*>`, 'g')) ?? [];

describe('carrier paths — no internal key (§27.1)', () => {
  it('the walk found the portal', () => {
    expect(carrierFiles).toContain('components/carrier/CarrierFleetPanel.tsx');
    expect(carrierFiles).toContain('app/(carrier)/carrier/claims/[nrZgl]/page.tsx');
    expect(carrierFiles.length).toBeGreaterThan(30);
  });

  it.each([
    ['guarantee.fleet', /guarantee\.fleet/],
    ['removeTitle', /removeTitle/],
    ['moneyLabelTotalPaid', /moneyLabelTotalPaid/],
    ['detail.totalPaid / totalPaid', /totalPaid/],
    ['vehicleStatus.do_usuniecia', /vehicleStatus\.do_usuniecia|['"`]do_usuniecia\.(badge|tile|tooltip)/],
    ['the internal «Aktywna / On a trip» tractor label', /['"`]aktywna\.(badge|tile)['"`]/],
    ['weryfikator.km.tiles.inMotion / idle', /tiles\.(inMotion|idle)\b/],
    ['myKm.filter.inMotionOnly', /filter\.inMotionOnly/],
    ['GuaranteeReminderBanner', /GuaranteeReminderBanner/],
    ['the old picker lines', /tPicker\(['"`](empty|allIneligible)['"`]\)/],
    // §27.27 — the claim page's hero and the card's single amount.
    ['claimHero', /claimHero/],
    ['headlineAmount', /headlineAmount/],
    ['moneyLabel* (kalkulacja / kwota zatwierdzona)', /moneyLabel/],
    ['hero keys', /['"`.](heroInVerification|heroApproved|heroRejected|hero\.approvedInReklamacja)['"`]/],
    ['requestedSmall / totalBreakdown', /requestedSmall|totalBreakdown/],
    ['«złożona / rozpatrzona» of the old step 4', /reklamacja(Submitted|Decided)NoDate|t\(['"`]reklamacja(Submitted|Decided)['"`]/],
  ])('%s — on no carrier path', (_label, pattern) => {
    const hits = carrierFiles.filter((path) => pattern.test(code(path)));
    expect(hits).toEqual([]);
  });

  it('«Flota» reads only the vocabulary tile labels from vehicleStatus', () => {
    const src = code('components/carrier/CarrierFleetPanel.tsx');
    const keys = [...src.matchAll(/tVehStatus\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
    expect(new Set(keys)).toEqual(new Set(['stojaca.tile', 'nieaktywna.tile']));
  });
});

describe('the tractor-status badge speaks the carrier\'s words (§27.10)', () => {
  it('every <VehicleStatusBadge> on a carrier path is audience="carrier"', () => {
    const offenders: string[] = [];
    let count = 0;
    for (const path of carrierFiles) {
      if (path === 'components/carrier/VehicleStatusBadge.tsx') continue;
      for (const el of elements(code(path), 'VehicleStatusBadge')) {
        count += 1;
        if (!el.includes('audience="carrier"')) offenders.push(`${path}: ${el}`);
      }
    }
    expect(offenders).toEqual([]);
    // Table + card (one shared piece), the 29+ list entry, the legend.
    expect(count).toBeGreaterThanOrEqual(3);
  });

  it('«Flota»: the filter bar and the `?vehicle=` card pass it too', () => {
    const src = code('components/carrier/CarrierFleetPanel.tsx');
    const bars = elements(src, 'VehicleStatusFilterBar');
    const modals = elements(src, 'VehicleDetailModal');
    expect(bars).toHaveLength(1);
    expect(modals).toHaveLength(1);
    expect(bars[0]).toContain('audience="carrier"');
    expect(modals[0]).toContain('audience="carrier"');
  });

  it('only the portal opts in — no internal screen passes the carrier value', () => {
    const hits = internalFiles.filter((path) => /audience="carrier"|variant="carrier"/.test(code(path)));
    expect(hits).toEqual([]);
  });

  it('the shared pieces default to today\'s output', () => {
    expect(code('components/carrier/VehicleStatusBadge.tsx')).toContain("audience = 'internal',");
    expect(code('components/vehicles/VehicleDetailModal.tsx')).toContain("audience = 'internal',");
    expect(code('components/km/KmHeaderTiles.tsx')).toContain("variant = 'default',");
  });

  it('the row and the card share the badge and the porozumienie cell', () => {
    const panel = code('components/carrier/CarrierFleetPanel.tsx');
    const cards = code('components/carrier/CarrierFleetCards.tsx');
    expect(panel).toContain('cell: (row) => <CarrierVehicleStatus vehicle={row} />,');
    expect(panel).toContain('cell: (row) => <CarrierPorozumienieCell item={guaranteeByVehicle.get(row.id)} />,');
    expect(panel).toContain("header: tPorozumienie('column'),");
    expect(cards).toContain('<CarrierVehicleStatus vehicle={vehicle} />');
    expect(cards).toContain("{tPorozumienie('column')}: <CarrierPorozumienieCell item={guarantee} />");
    expect(cards).toContain("useTranslations('carrier.fleet.porozumienie')");
  });

  it('four tiles; «Długo stojące» is the merged bucket; no red «Do usunięcia» banner', () => {
    const panel = flat('components/carrier/CarrierFleetPanel.tsx');
    expect(panel).toContain('<div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">');
    expect(panel.match(/<KpiCard\b/g)).toHaveLength(4);
    expect(panel).toContain("onClick={() => toggleStatus('longIdle')}");
    expect(panel).toContain('status={CARRIER_FLEET_BUCKET_STATUSES[statusFilter]}');
    expect(panel).toContain("{t('needsAttention.longIdleTitleCarrier')}");
    expect(panel).not.toMatch(/border-danger|Trash2/);
  });
});

describe('«Przebieg» — the carrier\'s tiles and filter on his board only (§27.11)', () => {
  it('KmBoardScreen picks the carrier variant and filter label by myKmScope', () => {
    const board = flat('components/km/KmBoardScreen.tsx');
    expect(board).toContain("variant={myKmScope === 'carrier' ? 'carrier' : 'default'}");
    expect(board).toContain(
      "{myKmScope === 'carrier' ? tMyKm('carrier.filterWithKm') : myKmScope ? tMyKm('filter.inMotionOnly') : t('filter.inMotionOnly')}",
    );
  });

  it('KmHeaderTiles: the carrier variant counts by kmMileageCounts; the default keeps W RUCHU / STOI', () => {
    const tiles = flat('components/km/KmHeaderTiles.tsx');
    expect(tiles).toContain(
      "{variant === 'carrier' ? ( <> <KpiCard label={tCarrier('withKm')} value={mileage.withKm}",
    );
    expect(tiles).toContain("label={tCarrier('noKm')} value={mileage.noKm}");
    expect(tiles).toContain("title={tCarrier('withKmTitle')}");
    expect(tiles).toContain("title={tCarrier('noKmTitle')}");
    expect(tiles).toContain("<KpiCard label={t('inMotion')} value={inMotion}");
    expect(tiles).toContain("<KpiCard label={t('idle')} value={idle}");
    expect(tiles).toContain('const mileage = kmMileageCounts(items);');
  });

  it('the carrier km page is the carrier scope', () => {
    expect(code('app/(carrier)/carrier/km/page.tsx')).toContain('myKmScope="carrier"');
  });
});

describe('claim page and «Wnioski» (§27.7, §27.8)', () => {
  it('no hero (§27.27): meta → «Historia wniosku» with the amounts → tractor facts; «Zobacz wyjazd»; «Jak liczymy» folded', () => {
    const src = code('app/(carrier)/carrier/claims/[nrZgl]/page.tsx');
    expect(src).not.toMatch(/claimHero|hero\.|text-4xl|text-5xl|MONEY_TONE_TEXT|moneyLabel|headlineAmount|verifierMovedAmount/);
    expect(src).toContain('<h1 className="text-lg font-extrabold font-mono text-text">{claim.nrZgl}</h1>');
    const strip = src.indexOf('<ClaimHistoryStrip claim={claim} className="mt-4 border-t border-border pt-4" />');
    const facts = src.indexOf("{tDetail('vehiclePlate')}");
    expect(strip).toBeGreaterThan(src.indexOf('{claim.nrZgl}</h1>'));
    expect(facts).toBeGreaterThan(strip);
    expect(src).toContain('href={delegationOpenHref(claim.delegationId)}');
    expect(src).toContain("summary={tDetail('howWeCount')}");
  });

  it('the strip, the card and the CSV take their amounts from claimMoneyChain only', () => {
    const history = code('lib/carrier/claimHistory.ts');
    expect(history).toContain('const chain = claimMoneyChain(claim);');
    const strip = flat('components/carrier/ClaimHistoryStrip.tsx');
    expect(strip).toContain('claimHistoryTotal(claim)');
    expect(strip).toContain('<ol aria-labelledby={headingId}');
    expect(strip).toContain('lg:grid lg:grid-flow-col lg:auto-cols-fr');
    expect(strip).not.toMatch(/\bmd:/);
    const card = flat('components/carrier/ClaimCard.tsx');
    expect(card).toContain('const money = claimMoneyChain(claim);');
    expect(card).toContain("aria-label={tAmounts('title')}");
    expect(card).not.toMatch(/\bEUR\b|paymentEur|amountApproved/);
    expect(code('lib/carrier/claimsCsv.ts')).toContain('const money = claimMoneyChain(row);');
  });

  it('the reklamacja block carries no amount (§27.27.4)', () => {
    const src = code('components/carrier/ReklamacjaOutcome.tsx');
    expect(src).not.toMatch(/reklamacjaAmount|formatEur|t\(['"`]amount['"`]\)/);
    expect(src).toContain("text: t('bannerUznana'),");
  });

  it('«Jak liczymy» and the legend are native <details>, closed, no Tooltip', () => {
    const disclosure = code('components/carrier/CarrierDisclosure.tsx');
    expect(disclosure).toContain("<details className={cn('group rounded-lg border border-border bg-card', className)}>");
    expect(disclosure).not.toMatch(/<details[^>]*\sopen\b/);
    const legend = code('components/carrier/CarrierLegend.tsx');
    expect(legend).toContain('<CarrierDisclosure');
    expect(legend).not.toMatch(/Tooltip|onClick/);
  });

  it('the legend sits on «Flota» and «Wyjazdy»', () => {
    expect(code('components/carrier/CarrierFleetPanel.tsx')).toContain('<CarrierLegend kind="fleet" />');
    expect(code('app/(carrier)/carrier/delegations/page.tsx')).toContain(
      '<CarrierLegend kind="delegations" minNoticeHours={minNoticeHours} />',
    );
  });
});

describe('the carrier bundle — §27.1 forbidden words', () => {
  type Messages = { [key: string]: string | Messages };
  const leaves = (locale: string): [string, string][] => {
    const m = JSON.parse(readFileSync(join(WEB, `messages/${locale}.json`), 'utf8')) as Messages;
    const out: [string, string][] = [];
    const walk = (node: Messages, prefix: string) => {
      for (const [key, value] of Object.entries(node)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (typeof value === 'string') out.push([path, value]);
        else walk(value, path);
      }
    };
    walk(m, '');
    return out.filter(([path]) => path.startsWith('carrier.') || path.startsWith('myKm.carrier.'));
  };

  it.each(['pl', 'en'])('%s: no «Do usunięcia», «W ruchu», «Nie jeżdżą»', (locale) => {
    const hits = leaves(locale).filter(([, text]) =>
      /do usunięcia|to remove|w ruchu|in motion|nie jeżdż/i.test(text),
    );
    expect(hits).toEqual([]);
  });

  it('pl: no «wypłacon…» — not even the future one since 11.12 (§27.27.4)', () => {
    const hits = leaves('pl').filter(([, text]) => /wypłacon/i.test(text));
    expect(hits).toEqual([]);
  });

  it('en: no "paid" — not even "will be paid" since 11.12 (outside the `{paid}` placeholder)', () => {
    const hits = leaves('en').filter(([, text]) =>
      /\b(paid|unpaid)\b/i.test(text.replace(/\{paid\}/g, '')),
    );
    expect(hits).toEqual([]);
  });
});
