// The carrier portal's sections (docs/14 §27.2, docs/42 stage 4) — framework-
// free apart from the lucide icon references, so the order, the conditions,
// the active-tab rule, the phone split and the «Więcej» badge are unit-tested
// (`carrierTabsConfig.test.ts`). Read by `useCarrierTabs` → <CarrierTabs>
// (desktop strip, `md` up) and <CarrierBottomNav> (phone bar, below `md`).
//
// Order: Start · Wyjazdy · Wnioski · Flota · Porozumienie · Przebieg · Moja
// firma · Dokumenty. «Nowy» is gone — a new claim is the «Nowy wniosek» button
// on «Wnioski» (and «Złóż wniosek» at a trip), so «Wnioski» stays active on
// `/carrier/claims/new` by plain prefix.
//
// On a phone the first four visible sections sit in the bottom bar
// (`placement: 'bar'`), the rest behind «Więcej» (`'more'`, §27.4).
//
// Conditional sections:
//   - «Start» is on since docs/42 stage 5 (`CARRIER_START_READY`, the page at
//     `/carrier`); «Moja firma» since stage 7 (`CARRIER_COMPANY_READY`, the
//     page at `/carrier/company`, §27.12) — the flag also gives the Start item
//     «Dane firmy czekają…» its «Zobacz» (lib/carrier/startAttention.ts). On a
//     phone «Moja firma» sits behind «Więcej», after Przebieg (§27.4).
//   - «Moja firma» — an own company the viewer may read (`canReadMyCarrier`:
//     role `przewoznik` + `carriers.read_own` + `carrierId`); admin in the
//     carrier shell never (§27.5.6) — his direct `/carrier/company` is the
//     preview empty state.
//   - «Dokumenty» — `carrierDocumentsCarrierId(user) !== null` (docs/25 B6).

import {
  Building2,
  FileText,
  FolderOpen,
  Gauge,
  Handshake,
  House,
  Route,
  Truck,
  type LucideIcon,
} from 'lucide-react';

/** Flipped by docs/42 stage 5, together with the Start page at `/carrier`. */
export const CARRIER_START_READY = true;
/**
 * Flipped by docs/42 stage 7, together with the «Moja firma» page at
 * `/carrier/company`; it also turns on the «Zobacz» of the Start item 1.
 */
export const CARRIER_COMPANY_READY = true;

export type CarrierTabKey =
  | 'start'
  | 'delegations'
  | 'claims'
  | 'fleet'
  | 'porozumienie'
  | 'km'
  | 'company'
  | 'documents';

export interface CarrierTab {
  key: CarrierTabKey;
  href: string;
  /** `exact` — only `href` itself; `prefix` — `href` and everything under `href/`. */
  match: 'exact' | 'prefix';
  icon: LucideIcon;
  /** Phone: in the bottom bar, or behind «Więcej». */
  placement: 'bar' | 'more';
  /** Full i18n key of the label (`carrier.tabs.*`; «Przebieg» reuses `myKm.tab`). */
  labelKey: string;
}

/** Every section, in the §27.2 order — before the conditions. */
export const CARRIER_TABS: readonly CarrierTab[] = [
  {
    key: 'start',
    href: '/carrier',
    match: 'exact',
    icon: House,
    placement: 'bar',
    labelKey: 'carrier.tabs.start',
  },
  {
    key: 'delegations',
    href: '/carrier/delegations',
    match: 'prefix',
    icon: Route,
    placement: 'bar',
    labelKey: 'carrier.tabs.delegations',
  },
  {
    key: 'claims',
    href: '/carrier/claims',
    match: 'prefix',
    icon: FileText,
    placement: 'bar',
    labelKey: 'carrier.tabs.claims',
  },
  {
    key: 'fleet',
    href: '/carrier/fleet',
    match: 'prefix',
    icon: Truck,
    placement: 'bar',
    labelKey: 'carrier.tabs.fleet',
  },
  // Carries the attention badge (owed vehicles, §12.3.1).
  {
    key: 'porozumienie',
    href: '/carrier/porozumienie',
    match: 'prefix',
    icon: Handshake,
    placement: 'more',
    labelKey: 'carrier.tabs.porozumienie',
  },
  {
    key: 'km',
    href: '/carrier/km',
    match: 'prefix',
    icon: Gauge,
    placement: 'more',
    labelKey: 'myKm.tab',
  },
  {
    key: 'company',
    href: '/carrier/company',
    match: 'prefix',
    icon: Building2,
    placement: 'more',
    labelKey: 'carrier.tabs.company',
  },
  {
    key: 'documents',
    href: '/carrier/dokumenty',
    match: 'prefix',
    icon: FolderOpen,
    placement: 'more',
    labelKey: 'carrier.tabs.documents',
  },
];

export interface CarrierTabsOptions {
  /** The viewer may open his company's documents (`carrierDocumentsCarrierId(user) !== null`). */
  documents: boolean;
  /** The viewer has an own company he may read (`canReadMyCarrier(user)`). */
  company: boolean;
  /** The Start page exists (`CARRIER_START_READY`). */
  startReady: boolean;
  /** The «Moja firma» page exists (`CARRIER_COMPANY_READY`). */
  companyReady: boolean;
}

/** The sections to render, in order. */
export function carrierTabsFor(options: CarrierTabsOptions): readonly CarrierTab[] {
  return CARRIER_TABS.filter((tab) => {
    switch (tab.key) {
      case 'start':
        return options.startReady;
      case 'company':
        return options.companyReady && options.company;
      case 'documents':
        return options.documents;
      default:
        return true;
    }
  });
}

/** Is the section open? `exact` — `href` only; `prefix` — `href` or a path under it. */
export function isCarrierTabActive(
  tab: Pick<CarrierTab, 'href' | 'match'>,
  pathname: string,
): boolean {
  if (pathname === tab.href) return true;
  if (tab.match === 'exact') return false;
  return pathname.startsWith(`${tab.href}/`);
}

/** Phone: the bottom-bar items and the «Więcej» items, each in the given order. */
export function splitCarrierTabs(tabs: readonly CarrierTab[]): {
  bar: CarrierTab[];
  more: CarrierTab[];
} {
  return {
    bar: tabs.filter((tab) => tab.placement === 'bar'),
    more: tabs.filter((tab) => tab.placement === 'more'),
  };
}

/** A count on a section (§12.3.1 recipe): filled `bg-danger` / `bg-warning`. */
export interface CarrierNavBadge {
  count: number;
  tone: 'danger' | 'warning';
}

export type CarrierNavBadges = Partial<Record<CarrierTabKey, CarrierNavBadge>>;

/**
 * «Porozumienie» — owed vehicles (`violated + dueSoon` of
 * `GET /guarantee-compliance/me`); `danger` if any is violated. `null` while
 * loading and at 0 (silence is good).
 */
export function porozumienieBadge(
  summary: { violated: number; dueSoon: number } | null | undefined,
): CarrierNavBadge | null {
  if (!summary) return null;
  const count = summary.violated + summary.dueSoon;
  if (count <= 0) return null;
  return { count, tone: summary.violated > 0 ? 'danger' : 'warning' };
}

/**
 * «Więcej» — the sum of its items' counts, the worst tone (`danger` if any
 * item is `danger`); `null` without a count.
 */
export function moreBadge(
  more: readonly Pick<CarrierTab, 'key'>[],
  badges: CarrierNavBadges,
): CarrierNavBadge | null {
  let count = 0;
  let danger = false;
  for (const tab of more) {
    const badge = badges[tab.key];
    if (!badge || badge.count <= 0) continue;
    count += badge.count;
    if (badge.tone === 'danger') danger = true;
  }
  return count > 0 ? { count, tone: danger ? 'danger' : 'warning' } : null;
}

/** «Więcej» is active while one of its sections is open. */
export function isMoreActive(
  more: readonly Pick<CarrierTab, 'href' | 'match'>[],
  pathname: string,
): boolean {
  return more.some((tab) => isCarrierTabActive(tab, pathname));
}
