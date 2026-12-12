// docs/14 §19.12.6 / §20.10.1 — the «Tryb uzupełniania danych» copy on the REAL
// bundles: every contract key in both locales, the ICU parameters the
// components pass, and the e-mail hint naming the carrier's own «Resetuj
// hasło» button verbatim (§19.12.6: «Расходится — брать текст кнопки»).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function lookup(messages: Messages, key: string): unknown {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const CONTRACT_KEYS = [
  'dataFillMode.banner.title',
  'dataFillMode.banner.titleUntil',
  'dataFillMode.banner.body',
  'dataFillMode.banner.settingsLink',
  'dataFillMode.banner.dismiss',
  'dataFillMode.form.notice',
  'dataFillMode.form.turnedOff',
  'dataFillMode.form.summary',
  'dataFillMode.form.summaryTitle',
  'dataFillMode.form.carrierDocsHint',
  'dataFillMode.form.emailHint',
  'pendingData.previewSr',
  'pendingData.previewTitle',
  'pendingData.markLabels.gpsAgreementScan',
  'pendingData.markLabels.countries',
  'pendingData.markLabels.certXlFile',
  'pendingData.markLabels.adrCertificateFile',
  'trailers.errors.stdTypeMissing',
  'settings.dataFillMode.title',
  'settings.dataFillMode.description',
  'settings.dataFillMode.enable',
  'settings.dataFillMode.until',
  'settings.dataFillMode.untilHint',
  'settings.dataFillMode.untilPast',
  'settings.dataFillMode.offNote',
  'settings.dataFillMode.status.active',
  'settings.dataFillMode.status.activeUntil',
  'settings.dataFillMode.status.off',
  'settings.dataFillMode.status.expired',
  'settings.dataFillMode.expiredNote',
  // Reused by the section (§20.10.1 «Футер»).
  'settings.kontrola.auditNote',
  'settings.kontrola.lastChange',
  'settings.saved',
] as const;

describe.each(['pl', 'en'] as const)('%s bundle', (locale) => {
  const messages = load(locale);
  const t = createTranslator({
    locale,
    messages: messages as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  });

  it('has every contract key', () => {
    expect(CONTRACT_KEYS.filter((k) => typeof lookup(messages, k) !== 'string')).toEqual([]);
  });

  it('renders the parameters the components pass', () => {
    expect(t('dataFillMode.banner.titleUntil', { date: '30.11.2026' })).toContain('30.11.2026');
    expect(t('dataFillMode.form.summary', { count: 3 })).toContain('3');
    expect(t('dataFillMode.form.summaryTitle', { list: 'NIP, Telefon' })).toContain('NIP, Telefon');
    for (const key of ['status.activeUntil', 'status.expired', 'expiredNote'] as const) {
      expect(t(`settings.dataFillMode.${key}`, { date: '30.11.2026' })).toContain('30.11.2026');
    }
  });

  it('the e-mail hint names the carrier «Resetuj hasło» button verbatim', () => {
    const button = t('carriers.resetPassword.action');
    const hint = t('dataFillMode.form.emailHint');
    expect(hint).toContain(locale === 'pl' ? `„${button}”` : `“${button}”`);
  });

  it('the form notice names the same `*` the required labels draw — in each of the four forms', () => {
    for (const entity of ['carrier', 'vehicle', 'trailer', 'driver'] as const) {
      expect(t('dataFillMode.form.notice', { entity })).toContain('*');
    }
  });

  // docs/14 §19.13.5 (BR12, docs/37 decision 7) — a fleet record blocks only
  // itself: each form states ITS consequence, and no text says a marked
  // vehicle / trailer / driver blocks the carrier's trips.
  it('the notice has its own consequence per form (BR12)', () => {
    const texts = (['carrier', 'vehicle', 'trailer', 'driver'] as const).map((entity) =>
      t('dataFillMode.form.notice', { entity }),
    );
    expect(new Set(texts).size).toBe(4);
    const othersRun = locale === 'pl' ? /pozostal[ie]|pozostał[eiy]/ : /other .* keep running/;
    expect(texts[0]).not.toMatch(othersRun);
    for (const text of texts.slice(1)) expect(text).toMatch(othersRun);
  });

  it('no fleet-record text says the record blocks departures (decisions 7–8)', () => {
    const stale =
      locale === 'pl'
        ? /rekord blokuje|blokują wyjazdy oraz wnioski\.|nie liczy się do wskaźnika|i zablokowane/
        : /record blocks|block departures and claims until|does not count towards|and blocked until/;
    const keys = [
      'dataFillMode.banner.body',
      'dataFillMode.form.carrierDocsHint',
      'settings.dataFillMode.description',
      'settings.dataFillMode.offNote',
      'vehicles.gpsAgreement.missingHint',
      'gpsDevices.mount.noAgreement',
      'gpsDevices.mount.noAgreementShort',
    ];
    const notices = (['carrier', 'vehicle', 'trailer', 'driver'] as const).map((entity) =>
      t('dataFillMode.form.notice', { entity }),
    );
    expect([...keys.map((k) => t(k)), ...notices].filter((text) => stale.test(text))).toEqual([]);
  });
});

describe('PL copy verbatim (§19.12.6, §20.10.1)', () => {
  const t = createTranslator({ locale: 'pl', messages: load('pl') as AbstractIntlMessages });

  it('banner and form', () => {
    expect(t('dataFillMode.banner.title')).toBe('Tryb uzupełniania danych jest włączony');
    expect(t('dataFillMode.banner.titleUntil', { date: '30.11.2026' })).toBe(
      'Tryb uzupełniania danych — do 30.11.2026 włącznie',
    );
    expect(t('dataFillMode.banner.dismiss')).toBe('Ukryj do końca sesji');
    expect(t('dataFillMode.form.summary', { count: 2 })).toBe('Po zapisie do uzupełnienia: 2');
    expect(t('trailers.errors.stdTypeMissing')).toBe(
      'Brak typu naczepy „STD” w katalogu. Wybierz typ naczepy albo poproś administratora o dodanie typu STD.',
    );
  });

  it('§19.13.5 — the texts decisions 7–8 made wrong, replaced verbatim', () => {
    expect(t('dataFillMode.banner.body')).toBe(
      'Nowego przewoźnika, ciągnik, naczepę i kierowcę można zapisać bez kompletu danych. Puste pola dostaną oznaczenie „Do uzupełnienia”. Do czasu uzupełnienia oznaczonego ciągnika, naczepy ani kierowcy nie da się wybrać do nowego wyjazdu — pozostałe jeżdżą normalnie; oznaczony przewoźnik nie zgłosi żadnego wyjazdu ani wniosku.',
    );
    const head =
      'Tryb uzupełniania danych: wymagane są tylko pola oznaczone *. Puste pola i brakujące pliki dostaną oznaczenie „Do uzupełnienia”. ';
    expect(t('dataFillMode.form.notice', { entity: 'carrier' })).toBe(
      `${head}Do czasu uzupełnienia przewoźnik nie zgłosi żadnego wyjazdu ani wniosku.`,
    );
    expect(t('dataFillMode.form.notice', { entity: 'vehicle' })).toBe(
      `${head}Do czasu uzupełnienia tego ciągnika nie da się wybrać do nowego wyjazdu, a wnioski za wyjazdy z nim czekają — pozostałe ciągniki przewoźnika jeżdżą normalnie.`,
    );
    expect(t('dataFillMode.form.notice', { entity: 'trailer' })).toBe(
      `${head}Do czasu uzupełnienia tej naczepy nie da się wybrać do nowego wyjazdu, a wnioski za wyjazdy z nią czekają — pozostałe naczepy przewoźnika jeżdżą normalnie.`,
    );
    expect(t('dataFillMode.form.notice', { entity: 'driver' })).toBe(
      `${head}Do czasu uzupełnienia tego kierowcy nie da się wybrać do nowego wyjazdu, a wnioski za wyjazdy z nim czekają — pozostali kierowcy przewoźnika jeżdżą normalnie.`,
    );
    expect(t('dataFillMode.form.carrierDocsHint')).toBe(
      'W trybie uzupełniania pliki można dodać później. Brakujące będą widoczne jako „Brak dokumentów” i do czasu dodania blokują wszystkie wyjazdy oraz wnioski przewoźnika.',
    );
    expect(t('settings.dataFillMode.offNote')).toBe(
      'Wyłączenie nie usuwa oznaczeń: rekordy zapisane w tym trybie zostają „Do uzupełnienia” — z tymi samymi skutkami — dopóki ktoś ich nie uzupełni.',
    );
    expect(t('vehicles.gpsAgreement.missingHint')).toBe(
      'Brak zatwierdzonej umowy GPS — dopóki umowa nie zostanie dodana i zatwierdzona, przewoźnik nie wybierze tego ciągnika do wyjazdu.',
    );
    expect(t('gpsDevices.mount.noAgreementShort')).toBe(
      'bez zatwierdzonej umowy GPS — po montażu „Do uzupełnienia”',
    );
  });

  it('settings status', () => {
    expect(t('settings.dataFillMode.status.activeUntil', { date: '30.11.2026' })).toBe('Aktywny do 30.11.2026');
    expect(t('settings.dataFillMode.status.active')).toBe('Aktywny — bez daty końcowej');
    expect(t('settings.dataFillMode.status.off')).toBe('Wyłączony');
    expect(t('settings.dataFillMode.status.expired', { date: '15.11.2026' })).toBe('Wygasł 15.11.2026');
  });
});
