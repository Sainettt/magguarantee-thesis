// docs/14 §27.2 / §27.4 (docs/42 stage 4) — the carrier sections: the order,
// the conditional «Start» / «Moja firma» / «Dokumenty», the active rule
// («Wnioski» on `/carrier/claims/new`), the phone split into the bottom bar and
// «Więcej», the «Więcej» badge, and a label in both bundles for every section.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  Building2,
  FileText,
  FolderOpen,
  Gauge,
  Handshake,
  House,
  Route,
  Truck,
} from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { carrierDocumentsCarrierId } from '@/lib/auth/carrierDocuments';
import { canReadMyCarrier } from '@/lib/auth/myCarrier';
import {
  effectivePermissionsFor,
  permissionsFor,
  type Permission,
} from '@/lib/auth/permissions';

import {
  CARRIER_COMPANY_READY,
  CARRIER_START_READY,
  CARRIER_TABS,
  carrierTabsFor,
  isCarrierTabActive,
  isMoreActive,
  moreBadge,
  porozumienieBadge,
  splitCarrierTabs,
  type CarrierTab,
  type CarrierTabsOptions,
} from './carrierTabsConfig';

const CARRIER_ID = '00000000-0000-4000-8000-000000000001';

const ALL_ON: CarrierTabsOptions = {
  documents: true,
  company: true,
  startReady: true,
  companyReady: true,
};

/** What the shell passes today: Start (stage 5) and «Moja firma» (stage 7) both exist. */
const today = (documents: boolean, company: boolean): CarrierTabsOptions => ({
  documents,
  company,
  startReady: CARRIER_START_READY,
  companyReady: CARRIER_COMPANY_READY,
});

const hrefs = (tabs: readonly CarrierTab[]) => tabs.map((t) => t.href);
const byKey = (key: CarrierTab['key']) => {
  const tab = CARRIER_TABS.find((t) => t.key === key);
  if (!tab) throw new Error(key);
  return tab;
};

describe('carrier tabs — order and icons (§27.2)', () => {
  it('all flags on: Start · Wyjazdy · Wnioski · Flota · Porozumienie · Przebieg · Moja firma · Dokumenty', () => {
    const tabs = carrierTabsFor(ALL_ON);
    expect(tabs.map((t) => t.key)).toEqual([
      'start',
      'delegations',
      'claims',
      'fleet',
      'porozumienie',
      'km',
      'company',
      'documents',
    ]);
    expect(hrefs(tabs)).toEqual([
      '/carrier',
      '/carrier/delegations',
      '/carrier/claims',
      '/carrier/fleet',
      '/carrier/porozumienie',
      '/carrier/km',
      '/carrier/company',
      '/carrier/dokumenty',
    ]);
    expect(tabs.map((t) => t.icon)).toEqual([
      House,
      Route,
      FileText,
      Truck,
      Handshake,
      Gauge,
      Building2,
      FolderOpen,
    ]);
    expect(tabs.map((t) => t.match)).toEqual([
      'exact',
      'prefix',
      'prefix',
      'prefix',
      'prefix',
      'prefix',
      'prefix',
      'prefix',
    ]);
  });

  it('«Nowy» is gone — no section points at /carrier/claims/new, no emoji', () => {
    expect(CARRIER_TABS.some((t) => t.href === '/carrier/claims/new')).toBe(false);
    for (const tab of CARRIER_TABS) {
      expect(Object.keys(tab).sort()).toEqual(['href', 'icon', 'key', 'labelKey', 'match', 'placement']);
    }
  });

  it('today: Start first (stage 5), Moja firma between Przebieg and Dokumenty (stage 7)', () => {
    expect(CARRIER_START_READY).toBe(true);
    expect(CARRIER_COMPANY_READY).toBe(true);
    expect(hrefs(carrierTabsFor(today(false, true)))).toEqual([
      '/carrier',
      '/carrier/delegations',
      '/carrier/claims',
      '/carrier/fleet',
      '/carrier/porozumienie',
      '/carrier/km',
      '/carrier/company',
    ]);
    expect(hrefs(carrierTabsFor(today(true, true)))).toEqual([
      '/carrier',
      '/carrier/delegations',
      '/carrier/claims',
      '/carrier/fleet',
      '/carrier/porozumienie',
      '/carrier/km',
      '/carrier/company',
      '/carrier/dokumenty',
    ]);
  });

  it('today, without an own company (admin preview): no «Moja firma»', () => {
    expect(hrefs(carrierTabsFor(today(false, false)))).not.toContain('/carrier/company');
    expect(hrefs(carrierTabsFor(today(true, false)))).toEqual([
      '/carrier',
      '/carrier/delegations',
      '/carrier/claims',
      '/carrier/fleet',
      '/carrier/porozumienie',
      '/carrier/km',
      '/carrier/dokumenty',
    ]);
  });

  it('each condition removes only its own section', () => {
    const keys = (o: Partial<CarrierTabsOptions>) =>
      carrierTabsFor({ ...ALL_ON, ...o }).map((t) => t.key);
    expect(keys({ startReady: false })).not.toContain('start');
    expect(keys({ companyReady: false })).not.toContain('company');
    expect(keys({ company: false })).not.toContain('company');
    expect(keys({ documents: false })).not.toContain('documents');
    expect(keys({ startReady: false })).toHaveLength(7);
    expect(keys({ company: false })).toHaveLength(7);
    expect(keys({ documents: false })).toHaveLength(7);
  });
});

describe('carrier tabs — who sees «Dokumenty» and «Moja firma»', () => {
  const carrier = (permissions: readonly Permission[], carrierId: string | null = CARRIER_ID) => ({
    role: 'przewoznik' as const,
    permissions,
    carrierId,
  });
  const admin = { role: 'admin' as const, permissions: [...permissionsFor('admin')], carrierId: null };

  it('«Dokumenty»: panel.carrier ∧ carrier_documents.read ∧ an own company', () => {
    const granted = effectivePermissionsFor('przewoznik', false, ['carrier_documents.read'], []);
    const show = (user: ReturnType<typeof carrier>) => carrierDocumentsCarrierId(user) !== null;
    expect(show(carrier(granted))).toBe(true);
    expect(show(carrier(permissionsFor('przewoznik')))).toBe(false);
    expect(show(carrier(granted.filter((p) => p !== 'panel.carrier')))).toBe(false);
    expect(show(carrier(granted, null))).toBe(false);
  });

  it('«Moja firma»: canReadMyCarrier — role przewoznik, carriers.read_own, an own company', () => {
    expect(canReadMyCarrier(carrier(permissionsFor('przewoznik')))).toBe(true);
    expect(canReadMyCarrier(carrier(permissionsFor('przewoznik'), null))).toBe(false);
    expect(
      canReadMyCarrier(
        carrier(permissionsFor('przewoznik').filter((p) => p !== 'carriers.read_own')),
      ),
    ).toBe(false);
  });

  it('admin in the carrier shell sees neither — even with both pages ready', () => {
    const tabs = carrierTabsFor({
      documents: carrierDocumentsCarrierId(admin) !== null,
      company: canReadMyCarrier(admin),
      startReady: true,
      companyReady: true,
    });
    expect(tabs.map((t) => t.key)).toEqual([
      'start',
      'delegations',
      'claims',
      'fleet',
      'porozumienie',
      'km',
    ]);
  });
});

describe('carrier tabs — the active section', () => {
  const active = (pathname: string) =>
    carrierTabsFor(ALL_ON)
      .filter((t) => isCarrierTabActive(t, pathname))
      .map((t) => t.key);

  it('Start only on /carrier itself', () => {
    expect(active('/carrier')).toEqual(['start']);
    expect(isCarrierTabActive(byKey('start'), '/carrier/claims')).toBe(false);
    expect(isCarrierTabActive(byKey('start'), '/carrier/delegations/new')).toBe(false);
  });

  it('«Wnioski» on the list, the detail and /carrier/claims/new', () => {
    expect(active('/carrier/claims')).toEqual(['claims']);
    expect(active('/carrier/claims/new')).toEqual(['claims']);
    expect(active('/carrier/claims/GWA%2F012%2F12%2F26')).toEqual(['claims']);
  });

  it('prefix sections keep their sub-pages, one section at a time', () => {
    expect(active('/carrier/delegations/new')).toEqual(['delegations']);
    expect(active('/carrier/fleet/drivers')).toEqual(['fleet']);
    expect(active('/carrier/porozumienie')).toEqual(['porozumienie']);
    expect(active('/carrier/km')).toEqual(['km']);
    expect(active('/carrier/company')).toEqual(['company']);
    expect(active('/carrier/dokumenty')).toEqual(['documents']);
  });

  it('a prefix is a path segment, not a string prefix', () => {
    expect(isCarrierTabActive(byKey('claims'), '/carrier/claimsX')).toBe(false);
    expect(isCarrierTabActive(byKey('km'), '/carrier/kmx')).toBe(false);
    expect(active('/employee')).toEqual([]);
  });
});

describe('carrier tabs — phone: the bottom bar and «Więcej» (§27.4)', () => {
  it('all flags on: Start, Wyjazdy, Wnioski, Flota + Porozumienie, Przebieg, Moja firma, Dokumenty', () => {
    const { bar, more } = splitCarrierTabs(carrierTabsFor(ALL_ON));
    expect(bar.map((t) => t.key)).toEqual(['start', 'delegations', 'claims', 'fleet']);
    expect(more.map((t) => t.key)).toEqual(['porozumienie', 'km', 'company', 'documents']);
  });

  it('today: four in the bar (+ «Więcej» = five items), Porozumienie · Przebieg · Moja firma (· Dokumenty) behind «Więcej»', () => {
    const { bar, more } = splitCarrierTabs(carrierTabsFor(today(false, true)));
    expect(bar.map((t) => t.key)).toEqual(['start', 'delegations', 'claims', 'fleet']);
    expect(bar.length + 1).toBe(5);
    expect(more.map((t) => t.key)).toEqual(['porozumienie', 'km', 'company']);
    expect(splitCarrierTabs(carrierTabsFor(today(true, true))).more.map((t) => t.key)).toEqual([
      'porozumienie',
      'km',
      'company',
      'documents',
    ]);
    // No own company: «Więcej» without «Moja firma».
    expect(splitCarrierTabs(carrierTabsFor(today(true, false))).more.map((t) => t.key)).toEqual([
      'porozumienie',
      'km',
      'documents',
    ]);
  });

  it('today: «Więcej» is active on /carrier/company and carries no count of its own (P2)', () => {
    const { bar, more } = splitCarrierTabs(carrierTabsFor(today(true, true)));
    expect(isMoreActive(more, '/carrier/company')).toBe(true);
    expect(bar.some((t) => isCarrierTabActive(t, '/carrier/company'))).toBe(false);
    expect(moreBadge(more, {})).toBeNull();
    expect(moreBadge(more, { porozumienie: { count: 2, tone: 'warning' } })).toEqual({
      count: 2,
      tone: 'warning',
    });
  });

  it('«Więcej» is active while one of its sections is open', () => {
    const { more } = splitCarrierTabs(carrierTabsFor(ALL_ON));
    expect(isMoreActive(more, '/carrier/porozumienie')).toBe(true);
    expect(isMoreActive(more, '/carrier/km')).toBe(true);
    expect(isMoreActive(more, '/carrier/dokumenty')).toBe(true);
    expect(isMoreActive(more, '/carrier/company')).toBe(true);
    expect(isMoreActive(more, '/carrier/claims/new')).toBe(false);
    expect(isMoreActive(more, '/carrier')).toBe(false);
  });
});

describe('carrier tabs — badges (§12.3.1, §27.4)', () => {
  it('Porozumienie: violated + dueSoon, danger when any is violated, nothing at 0 or while loading', () => {
    expect(porozumienieBadge(undefined)).toBeNull();
    expect(porozumienieBadge({ violated: 0, dueSoon: 0 })).toBeNull();
    expect(porozumienieBadge({ violated: 0, dueSoon: 2 })).toEqual({ count: 2, tone: 'warning' });
    expect(porozumienieBadge({ violated: 1, dueSoon: 2 })).toEqual({ count: 3, tone: 'danger' });
  });

  it('«Więcej»: the sum of its items, the worst tone', () => {
    const more = [{ key: 'porozumienie' }, { key: 'km' }, { key: 'documents' }] as const;
    expect(moreBadge(more, {})).toBeNull();
    expect(moreBadge(more, { porozumienie: { count: 2, tone: 'warning' } })).toEqual({
      count: 2,
      tone: 'warning',
    });
    expect(
      moreBadge(more, {
        porozumienie: { count: 2, tone: 'warning' },
        documents: { count: 3, tone: 'danger' },
      }),
    ).toEqual({ count: 5, tone: 'danger' });
    expect(
      moreBadge(more, {
        porozumienie: { count: 1, tone: 'warning' },
        km: { count: 4, tone: 'warning' },
      }),
    ).toEqual({ count: 5, tone: 'warning' });
  });

  it('«Więcej» counts only its own items', () => {
    expect(
      moreBadge([{ key: 'km' }], { porozumienie: { count: 2, tone: 'danger' } }),
    ).toBeNull();
    expect(moreBadge([{ key: 'porozumienie' }], { porozumienie: { count: 0, tone: 'danger' } })).toBeNull();
  });
});

describe('carrier tabs — labels', () => {
  type Messages = { [key: string]: string | Messages };
  const lookup = (messages: Messages, path: string): unknown =>
    path.split('.').reduce<unknown>(
      (node, key) => (node && typeof node === 'object' ? (node as Messages)[key] : undefined),
      messages,
    );

  it.each(['pl', 'en'] as const)('%s: a label for every section, the «Więcej» texts, no «Nowy»', (locale) => {
    const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
    const messages = JSON.parse(readFileSync(file, 'utf8')) as Messages;
    for (const tab of CARRIER_TABS) {
      const label = lookup(messages, tab.labelKey);
      expect(typeof label, `${locale} ${tab.labelKey}`).toBe('string');
      expect((label as string).trim()).not.toBe('');
    }
    for (const key of ['carrier.nav.more', 'carrier.nav.moreAria', 'carrier.nav.moreAriaCount']) {
      expect(typeof lookup(messages, key), `${locale} ${key}`).toBe('string');
    }
    expect(lookup(messages, 'carrier.nav.moreAriaCount')).toContain('{count}');
    expect(lookup(messages, 'carrier.tabs.newClaim')).toBeUndefined();
  });

  it('PL / EN texts of §27.16', () => {
    const load = (locale: string) =>
      JSON.parse(
        readFileSync(fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url)), 'utf8'),
      ) as Messages;
    const pl = load('pl');
    const en = load('en');
    expect(lookup(pl, 'carrier.tabs.start')).toBe('Start');
    expect(lookup(en, 'carrier.tabs.start')).toBe('Home');
    expect(lookup(pl, 'carrier.tabs.company')).toBe('Moja firma');
    expect(lookup(en, 'carrier.tabs.company')).toBe('My company');
    expect(lookup(pl, 'carrier.nav.more')).toBe('Więcej');
    expect(lookup(en, 'carrier.nav.more')).toBe('More');
    expect(lookup(pl, 'carrier.nav.moreAria')).toBe('Więcej sekcji');
    expect(lookup(en, 'carrier.nav.moreAria')).toBe('More sections');
    expect(lookup(pl, 'carrier.nav.moreAriaCount')).toBe('Więcej sekcji, {count} pilnych');
    expect(lookup(en, 'carrier.nav.moreAriaCount')).toBe('More sections, {count} urgent');
  });
});
