// docs/14 §19.17.9 — the carrier archive texts through the REAL bundles: every
// key of the table exists in PL and EN, the ICU strings parse, the Polish
// plurals of the «historia» counts and of the restore's fleet line pick the
// right form, the claim card's header puts the «Archiwum» badge right after
// the carrier's name, and the keys §19.17.8 removes are gone.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

type Locale = 'pl' | 'en';
type Messages = { [key: string]: string | Messages };

function load(locale: Locale): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function translator(locale: Locale, namespace: string) {
  return createTranslator({
    locale,
    messages: load(locale) as AbstractIntlMessages,
    namespace,
    onError: (error) => {
      throw error;
    },
  });
}

function keysOf(node: Messages, prefix = ''): string[] {
  return Object.entries(node).flatMap(([k, v]) =>
    typeof v === 'string' ? [`${prefix}${k}`] : keysOf(v, `${prefix}${k}.`),
  );
}

function at(node: Messages, path: string): string | Messages | undefined {
  let cur: string | Messages | undefined = node;
  for (const part of path.split('.')) {
    if (cur === undefined || typeof cur === 'string') return undefined;
    cur = cur[part];
  }
  return cur;
}

/** The §19.17.9 table, key by key. */
const KEYS = [
  'carriers.view.ariaLabel',
  'carriers.view.working',
  'carriers.view.archive',
  'carriers.archive.columns.archivedAt',
  'carriers.archive.columns.reason',
  'carriers.archive.by',
  'carriers.archive.rowAria',
  'carriers.archive.empty.title',
  'carriers.archive.empty.message',
  'carriers.archive.action',
  'carriers.archive.openCard',
  'carriers.archive.back',
  'carriers.archive.badge',
  'carriers.archive.badgeTitle',
  'carriers.archive.dialog.title',
  'carriers.archive.dialog.description',
  'carriers.archive.dialog.hidden',
  'carriers.archive.dialog.account',
  'carriers.archive.dialog.gps',
  'carriers.archive.dialog.transfers',
  'carriers.archive.dialog.historyStays',
  'carriers.archive.dialog.loginKept',
  'carriers.archive.dialog.reasonLabel',
  'carriers.archive.dialog.reasonPlaceholder',
  'carriers.archive.dialog.reasonCount',
  'carriers.archive.dialog.confirm',
  'carriers.archive.dialog.pending',
  'carriers.archive.dialog.toast',
  'carriers.archive.dialog.alreadyArchived',
  'carriers.archive.dialog.errorToast',
  'carriers.archive.openWork.title',
  'carriers.archive.openWork.description',
  'carriers.archive.openWork.tripsHeading',
  'carriers.archive.openWork.claimsHeading',
  'carriers.archive.openWork.departure',
  'carriers.archive.openWork.showTrip',
  'carriers.archive.openWork.showTripAria',
  'carriers.archive.openWork.showClaim',
  'carriers.archive.openWork.showClaimAria',
  'carriers.archive.openWork.claimsNoAccess',
  'carriers.hardDelete.details.gone',
  'carriers.hardDelete.details.gps',
  'carriers.hardDelete.details.login',
  'carriers.hardDelete.details.onlyEmpty',
  'carriers.hardDelete.toast',
  'carriers.hardDelete.history.title',
  'carriers.hardDelete.history.description',
  'carriers.hardDelete.history.delegations',
  'carriers.hardDelete.history.claims',
  'carriers.hardDelete.history.episodes',
  'carriers.hardDelete.history.archiveHint',
  'carriers.hardDelete.history.alreadyArchived',
  'carriers.restore.action',
  'carriers.restore.title',
  'carriers.restore.description',
  'carriers.restore.fleet',
  'carriers.restore.fleetGeneric',
  'carriers.restore.account',
  'carriers.restore.notBack',
  'carriers.restore.deletedEarlier',
  'carriers.restore.confirm',
  'carriers.restore.pending',
  'carriers.restore.toast',
  'carriers.restore.notArchived',
  'carriers.restore.errorToast',
  'carriers.form.loginArchivedAdmin',
  'carriers.form.loginArchivedOpiekun',
  'opieka.archived.backToArchive',
  'opieka.archived.bannerBy',
  'opieka.archived.bannerNoActor',
  'opieka.archived.reasonLabel',
  'opieka.archived.bannerNote',
  'opieka.archived.tabs.company',
  'opieka.archived.tabs.claims',
  'opieka.archived.statusAfterRestore',
  'opieka.archived.emptyVehicles',
  'opieka.archived.emptyDrivers',
  'opieka.archived.emptyTrailers',
  'opieka.archived.claimsEmpty',
] as const;

describe.each(['pl', 'en'] as const)('%s bundle', (locale) => {
  const messages = load(locale);

  it('has every §19.17.9 key as a string', () => {
    for (const key of KEYS) expect(typeof at(messages, key), key).toBe('string');
  });

  it('the archive namespaces hold the same keys in both bundles', () => {
    const other = load(locale === 'pl' ? 'en' : 'pl');
    for (const ns of [
      'carriers.view',
      'carriers.archive',
      'carriers.hardDelete',
      'carriers.restore',
      'carriers.form',
      'opieka.archived',
    ]) {
      expect(keysOf(at(messages, ns) as Messages).sort(), ns).toEqual(
        keysOf(at(other, ns) as Messages).sort(),
      );
    }
  });

  it('§19.17.8 — the carrier «Aktywny» keys are gone; the users filter keeps its own', () => {
    expect(at(messages, 'formActive.carrierConsequence')).toBeUndefined();
    expect(at(messages, 'formActive.vehicleConsequence')).toBeDefined();
    for (const key of ['allActive', 'onlyActive', 'onlyInactive']) {
      expect(at(messages, `carriers.filters.${key}`), key).toBeUndefined();
      expect(at(messages, `users.filters.${key}`), key).toBeDefined();
    }
    expect(at(messages, 'carriers.fields.active')).toBeUndefined();
  });

  it('every parametrised string formats with the parameters the components pass', () => {
    const t = translator(locale, 'carriers');
    expect(t('archive.by', { name: 'Anna Kowalska' })).toContain('Anna Kowalska');
    expect(t('archive.rowAria', { name: 'kolak — Kołak' })).toContain('kolak — Kołak');
    expect(t('archive.dialog.description', { carrier: 'kolak — Kołak' })).toContain('kolak — Kołak');
    expect(t('archive.dialog.loginKept', { login: 'kolak' })).toContain('kolak');
    expect(t('archive.dialog.reasonCount', { count: 17 })).toBe('17/500');
    expect(t('archive.dialog.toast', { carrier: 'kolak' })).toContain('kolak');
    expect(t('archive.openWork.departure', { date: '26.11.2026' })).toContain('26.11.2026');
    expect(t('archive.openWork.showTripAria', { vehicle: 'WGM1234 · 117', date: '26.11.2026' })).toContain(
      'WGM1234 · 117',
    );
    expect(t('archive.openWork.showClaimAria', { nrZgl: 'ZGL/2026/0042' })).toContain('ZGL/2026/0042');
    expect(t('hardDelete.details.login', { login: 'kolak' })).toContain('kolak');
    expect(t('hardDelete.toast', { carrier: 'kolak' })).toContain('kolak');
    expect(t('hardDelete.history.description', { carrier: 'kolak' })).toContain('kolak');
    expect(t('restore.description', { carrier: 'kolak' })).toContain('kolak');
    expect(t('restore.toast', { carrier: 'kolak' })).toContain('kolak');
    const tArchived = translator(locale, 'opieka.archived');
    expect(tArchived('bannerBy', { date: '24.11.2026, 13:45', name: 'Anna' })).toContain('Anna');
    expect(tArchived('bannerNoActor', { date: '24.11.2026, 13:45' })).toContain('24.11.2026, 13:45');
  });
});

describe('plurals', () => {
  it('PL «historia» counts', () => {
    const t = translator('pl', 'carriers.hardDelete.history');
    expect(t('delegations', { count: 1 })).toBe('1 wyjazd');
    expect(t('delegations', { count: 3 })).toBe('3 wyjazdy');
    expect(t('delegations', { count: 5 })).toBe('5 wyjazdów');
    expect(t('delegations', { count: 12 })).toBe('12 wyjazdów');
    expect(t('delegations', { count: 22 })).toBe('22 wyjazdy');
    expect(t('claims', { count: 1 })).toBe('1 wniosek');
    expect(t('claims', { count: 4 })).toBe('4 wnioski');
    expect(t('claims', { count: 11 })).toBe('11 wniosków');
    expect(t('episodes', { count: 1 })).toBe('1 epizod porozumienia');
    expect(t('episodes', { count: 2 })).toBe('2 epizody porozumienia');
    expect(t('episodes', { count: 7 })).toBe('7 epizodów porozumienia');
  });

  it('EN «historia» counts', () => {
    const t = translator('en', 'carriers.hardDelete.history');
    expect(t('delegations', { count: 1 })).toBe('1 trip');
    expect(t('delegations', { count: 2 })).toBe('2 trips');
    expect(t('claims', { count: 1 })).toBe('1 claim');
    expect(t('episodes', { count: 3 })).toBe('3 agreement episodes');
  });

  it('the restore fleet line counts each kind on its own', () => {
    expect(translator('pl', 'carriers.restore')('fleet', { vehicles: 1, trailers: 2, drivers: 5 })).toMatch(
      /^Wrócą: 1 ciągnik, 2 naczepy, 5 kierowców — /,
    );
    expect(translator('pl', 'carriers.restore')('fleet', { vehicles: 3, trailers: 5, drivers: 1 })).toMatch(
      /^Wrócą: 3 ciągniki, 5 naczep, 1 kierowca — /,
    );
    expect(translator('en', 'carriers.restore')('fleet', { vehicles: 1, trailers: 2, drivers: 1 })).toMatch(
      /^Coming back: 1 tractor, 2 trailers, 1 driver — /,
    );
  });

  it('the 409 «niezakończone sprawy» headings carry the count', () => {
    const t = translator('pl', 'carriers.archive.openWork');
    expect(t('tripsHeading', { count: 2 })).toBe('Wyjazdy niezakończone (2)');
    expect(t('claimsHeading', { count: 1 })).toBe('Wnioski nierozpatrzone (1)');
  });
});

describe('the «Archiwum» badge (§19.17.6)', () => {
  it('reads «Archiwum» / «Archive» with a title naming the carrier', () => {
    expect(translator('pl', 'carriers.archive')('badge')).toBe('Archiwum');
    expect(translator('pl', 'carriers.archive')('badgeTitle')).toBe('Przewoźnik w archiwum');
    expect(translator('en', 'carriers.archive')('badge')).toBe('Archive');
    expect(translator('en', 'carriers.archive')('badgeTitle')).toBe('Carrier is archived');
  });

  it.each(['pl', 'en'] as const)('%s: the claim card header puts it right after the carrier', (locale) => {
    const t = translator(locale, 'employee.claims.modal');
    const values = { carrier: 'Kołak', vehicle: 'WGM1234 · 117' };
    expect(t.markup('carrierAndVehicle', { ...values, archived: () => '[Archiwum]' })).toBe(
      'Kołak[Archiwum] · WGM1234 · 117',
    );
    // Not archived — the line as before.
    expect(t.markup('carrierAndVehicle', { ...values, archived: () => '' })).toBe('Kołak · WGM1234 · 117');
  });
});
