// docs/14 §19.13.6 (docs/37 §5.2 decisions 7, 12 — 2026-11-20) — the copy of
// «a mark blocks only its own record» on the REAL bundles:
//   - every new key, PL / EN verbatim (ICU `select` rendered per kind);
//   - the block screen's `{list}` built by `Intl.ListFormat` over the kinds;
//   - the carrier-facing texts never name a field or a document (docs/36
//     decision 11) — he learns THAT a record waits, not WHICH data.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { DelegationRecordKind } from '@magguarantee/shared';

function translator(locale: 'pl' | 'en') {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    // A missing key or ICU argument must fail the test, not fall back.
    onError: (error) => {
      throw error;
    },
  });
}

const KINDS: readonly DelegationRecordKind[] = ['vehicle', 'trailer', 'driver'];

const VERBATIM = {
  pl: {
    badge: 'Czeka na uzupełnienie danych w myfloat',
    message: {
      vehicle:
        'Ten ciągnik czeka na uzupełnienie danych w myfloat — do tego czasu nie można go wybrać do wyjazdu. Skontaktuj się z opiekunem.',
      trailer:
        'Ta naczepa czeka na uzupełnienie danych w myfloat — do tego czasu nie można jej wybrać do wyjazdu. Skontaktuj się z opiekunem.',
      driver:
        'Ten kierowca czeka na uzupełnienie danych w myfloat — do tego czasu nie można go wybrać do wyjazdu. Skontaktuj się z opiekunem.',
    },
    // docs/41 stage 5b — the reason alone: the label is the row's main line.
    reason: 'czeka na uzupełnienie danych w myfloat',
    hint: {
      vehicle:
        'Ciągniki oznaczone „czeka na uzupełnienie danych w myfloat” będą dostępne po uzupełnieniu danych. Skontaktuj się z opiekunem.',
      trailer:
        'Naczepy oznaczone „czeka na uzupełnienie danych w myfloat” będą dostępne po uzupełnieniu danych. Skontaktuj się z opiekunem.',
      driver:
        'Kierowcy oznaczeni „czeka na uzupełnienie danych w myfloat” będą dostępni po uzupełnieniu danych. Skontaktuj się z opiekunem.',
    },
    title: 'Nie można teraz zgłosić wyjazdu',
    kinds: { vehicle: 'ciągników', trailer: 'naczep', driver: 'kierowców' },
    screen: {
      one: 'Do wyjazdu potrzebne są ciągnik, naczepa i kierowca. Teraz nie masz dostępnych: naczep. Czekają na uzupełnienie danych w myfloat — wyjazd zgłosisz, gdy będą dostępne. Skontaktuj się z opiekunem.',
      two: 'Do wyjazdu potrzebne są ciągnik, naczepa i kierowca. Teraz nie masz dostępnych: ciągników i naczep. Czekają na uzupełnienie danych lub przypisanie w myfloat — wyjazd zgłosisz, gdy będą dostępne. Skontaktuj się z opiekunem.',
    },
  },
  en: {
    badge: 'Waiting for myfloat to complete the data',
    message: {
      vehicle:
        "This vehicle is waiting for myfloat to complete the data — until then it can't be chosen for a trip. Please contact your account manager.",
      trailer:
        "This trailer is waiting for myfloat to complete the data — until then it can't be chosen for a trip. Please contact your account manager.",
      driver:
        "This driver is waiting for myfloat to complete the data — until then they can't be chosen for a trip. Please contact your account manager.",
    },
    reason: 'waiting for myfloat to complete the data',
    hint: {
      vehicle:
        'Vehicles marked “waiting for myfloat to complete the data” become available once the data is completed. Please contact your account manager.',
      trailer:
        'Trailers marked “waiting for myfloat to complete the data” become available once the data is completed. Please contact your account manager.',
      driver:
        'Drivers marked “waiting for myfloat to complete the data” become available once the data is completed. Please contact your account manager.',
    },
    title: "A trip can't be reported right now",
    kinds: { vehicle: 'vehicles', trailer: 'trailers', driver: 'drivers' },
    screen: {
      one: "A trip needs a vehicle, a trailer and a driver. Right now none of your trailers are available. They're waiting for myfloat to complete the data — you can report a trip once they're available. Please contact your account manager.",
      two: "A trip needs a vehicle, a trailer and a driver. Right now none of your vehicles and trailers are available. They're waiting for myfloat to complete the data or the assignment — you can report a trip once they're available. Please contact your account manager.",
    },
  },
} as const;

describe.each(['pl', 'en'] as const)('§19.13.6 copy — %s', (locale) => {
  const t = translator(locale);
  const copy = VERBATIM[locale];
  /** The page's `{list}`: the kind words joined like the page does. */
  const list = (kinds: readonly DelegationRecordKind[]) =>
    new Intl.ListFormat(locale, { type: 'conjunction' }).format(
      kinds.map((k) => t(`carrier.delegations.unavailable.kinds.${k}`)),
    );

  it('the badge and its message per kind', () => {
    expect(t('fleet.recordUnavailable.badge')).toBe(copy.badge);
    for (const kind of KINDS) {
      expect(t('fleet.recordUnavailable.message', { kind })).toBe(copy.message[kind]);
    }
  });

  it('the reason of a disabled row and the hint under each picker', () => {
    expect(t('carrier.delegations.form.recordUnavailableReason')).toBe(copy.reason);
    // The hint quotes the reason the rows read.
    for (const kind of KINDS) {
      expect(t('carrier.delegations.form.someUnavailableHint', { kind })).toContain(copy.reason);
    }
    for (const kind of KINDS) {
      expect(t('carrier.delegations.form.someUnavailableHint', { kind })).toBe(copy.hint[kind]);
    }
  });

  it('the block screen: title, kind words, `{list}` and `{assignment}`', () => {
    expect(t('carrier.delegations.unavailable.title')).toBe(copy.title);
    for (const kind of KINDS) {
      expect(t(`carrier.delegations.unavailable.kinds.${kind}`)).toBe(copy.kinds[kind]);
    }
    expect(
      t('carrier.delegations.unavailable.message', { list: list(['trailer']), assignment: 'no' }),
    ).toBe(copy.screen.one);
    expect(
      t('carrier.delegations.unavailable.message', {
        list: list(['vehicle', 'trailer']),
        assignment: 'yes',
      }),
    ).toBe(copy.screen.two);
    // Three kinds — a list, whatever the locale's separator.
    const three = t('carrier.delegations.unavailable.message', {
      list: list(KINDS),
      assignment: 'no',
    });
    for (const kind of KINDS) expect(three).toContain(copy.kinds[kind]);
  });

  it('the carrier never reads a field or document name (docs/36 decision 11)', () => {
    const banned =
      locale === 'pl'
        ? /\bGPS\b|umow|skan|certyfikat|świadectw|\bADR\b|\bNIP\b|IBAN|konto|\bpole\b|pola\b|dokument/i
        : /\bGPS\b|agreement|scan|certificate|\bADR\b|\bNIP\b|IBAN|account number|\bfield|document/i;
    const texts = [
      t('fleet.recordUnavailable.badge'),
      ...KINDS.map((kind) => t('fleet.recordUnavailable.message', { kind })),
      t('carrier.delegations.form.recordUnavailableReason'),
      ...KINDS.map((kind) => t('carrier.delegations.form.someUnavailableHint', { kind })),
      t('carrier.delegations.unavailable.title'),
      t('carrier.delegations.unavailable.message', { list: list(KINDS), assignment: 'yes' }),
    ];
    expect(texts.filter((text) => banned.test(text))).toEqual([]);
  });

  it('the reused texts the page still renders exist (no fallback)', () => {
    for (const key of [
      'vehicles.awaitingAssignmentMessage',
      'carrier.delegations.form.vehicleAwaitingReason',
      'carrier.delegations.form.someAwaitingHint',
      'carrier.delegations.blocked.toast',
      'carrier.delegations.backToList',
    ]) {
      expect(t(key, { label: 'X' }).length).toBeGreaterThan(0);
    }
  });
});
