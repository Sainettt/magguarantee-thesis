// docs/14 §19.4 C.10 — every key of the «Weryfikacja dokumentów» page, PL and
// EN verbatim, the ICU plural of the nav pill, and the reused keys the page
// reads from other namespaces.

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

/** C.10, row by row: key → [PL, EN]. */
const C10: Readonly<Record<string, readonly [string, string]>> = {
  'nav.documentVerification': ['Weryfikacja dokumentów', 'Document verification'],
  'nav.documentVerificationBadge': [
    '{count, plural, one {# dokument czeka na weryfikację} few {# dokumenty czekają na weryfikację} many {# dokumentów czeka na weryfikację} other {# dokumentu czeka na weryfikację}}',
    '{count, plural, one {# document awaiting verification} other {# documents awaiting verification}}',
  ],
  'documentVerification.title': ['Weryfikacja dokumentów', 'Document verification'],
  'documentVerification.subtitle': [
    'Pliki przesłane przez przewoźników. Zatwierdzony plik zaczyna obowiązywać, odrzucony wraca do przewoźnika z powodem.',
    'Files uploaded by carriers. An approved file takes effect; a rejected one goes back to the carrier with the reason.',
  ],
  'documentVerification.filters.carrier': ['Przewoźnik', 'Carrier'],
  'documentVerification.filters.allCarriers': ['Wszyscy przewoźnicy', 'All carriers'],
  'documentVerification.filters.carrierOption': ['{name} ({count})', '{name} ({count})'],
  'documentVerification.filters.kind': ['Rodzaj dokumentu', 'Document type'],
  'documentVerification.filters.allKinds': ['Wszystkie dokumenty', 'All documents'],
  'documentVerification.filters.groupFleetVehicles': ['Ciągniki', 'Tractors'],
  'documentVerification.filters.groupFleetTrailers': ['Naczepy', 'Trailers'],
  'documentVerification.filters.groupFleetDrivers': ['Kierowcy', 'Drivers'],
  'documentVerification.filters.clear': ['Wyczyść filtry', 'Clear filters'],
  'documentVerification.columns.uploadedAt': ['Przesłano', 'Uploaded'],
  'documentVerification.columns.carrier': ['Przewoźnik', 'Carrier'],
  'documentVerification.columns.document': ['Dokument', 'Document'],
  'documentVerification.columns.fileName': ['Plik', 'File'],
  'documentVerification.columns.expiresAt': ['Ważny do', 'Valid until'],
  'documentVerification.columns.actions': ['Akcje', 'Actions'],
  'documentVerification.uploadedBy': ['przez {name}', 'by {name}'],
  'documentVerification.entity.company': ['Dokument firmowy', 'Company document'],
  // `{vehicle}` = `formatVehicleLabel` («WX 11113 · 117», plate first).
  'documentVerification.entity.vehicle': ['Ciągnik {vehicle}', 'Tractor {vehicle}'],
  'documentVerification.entity.trailer': ['Naczepa {plate}', 'Trailer {plate}'],
  'documentVerification.entity.driver': ['Kierowca {name}', 'Driver {name}'],
  'documentVerification.actions.open': ['Otwórz', 'Open'],
  'documentVerification.actions.approve': ['Zatwierdź', 'Approve'],
  'documentVerification.actions.reject': ['Odrzuć', 'Reject'],
  'documentVerification.actions.openAria': [
    'Otwórz plik {fileName} w nowej karcie',
    'Open file {fileName} in a new tab',
  ],
  'documentVerification.actions.approveAria': [
    'Zatwierdź: {document}, {carrier}',
    'Approve: {document}, {carrier}',
  ],
  'documentVerification.actions.rejectAria': [
    'Odrzuć: {document}, {carrier}',
    'Reject: {document}, {carrier}',
  ],
  'documentVerification.approvedToast': ['Zatwierdzono: {document}', 'Approved: {document}'],
  'documentVerification.rejectedToast': ['Odrzucono: {document}', 'Rejected: {document}'],
  'documentVerification.reject.title': ['Odrzucić dokument?', 'Reject this document?'],
  'documentVerification.reject.description': [
    '{carrier} · {document} · {fileName}',
    '{carrier} · {document} · {fileName}',
  ],
  'documentVerification.reject.reasonLabel': ['Powód odrzucenia', 'Reason for rejection'],
  'documentVerification.reject.reasonHint': [
    'Przewoźnik zobaczy powód w zakładce Dokumenty i otrzyma go e-mailem.',
    'The carrier will see the reason in the Documents tab and receive it by email.',
  ],
  'documentVerification.reject.reasonTooShort': [
    'Podaj powód (min. 3 znaki).',
    'Enter a reason (at least 3 characters).',
  ],
  'documentVerification.reject.confirm': ['Odrzuć dokument', 'Reject document'],
  'documentVerification.errors.stale': [
    'Ten plik został już rozpatrzony lub usunięty. Lista została odświeżona.',
    'This file has already been reviewed or deleted. The list has been refreshed.',
  ],
  'documentVerification.errors.openFailed': [
    'Nie udało się otworzyć pliku. Spróbuj ponownie.',
    "Couldn't open the file. Please try again.",
  ],
  'documentVerification.errors.popupBlocked': [
    'Nie można otworzyć nowej karty. Zezwól na wyskakujące okienka dla tej strony i spróbuj ponownie.',
    "Can't open a new tab. Allow pop-ups for this site and try again.",
  ],
  'documentVerification.empty.title': ['Brak dokumentów do weryfikacji', 'No documents to verify'],
  'documentVerification.empty.message': [
    'Wszystkie przesłane pliki zostały rozpatrzone.',
    'All uploaded files have been reviewed.',
  ],
  'documentVerification.emptyFiltered.title': ['Brak wyników', 'No results'],
  'documentVerification.emptyFiltered.message': [
    'Brak plików spełniających wybrane filtry.',
    'No files match the selected filters.',
  ],
};

/** Keys of other namespaces the page and the dialog read (C.10 «Переиспользуются»). */
const REUSED: readonly string[] = [
  'opieka.documents.group.company',
  'opieka.documents.count.files',
  'opieka.documents.expiry.none',
  'alerts.countdown.expired',
  'alerts.countdown.today',
  'alerts.countdown.upcoming',
  'common.cancel',
  'common.close',
  'common.saving',
  'common.errorGeneric',
  'common.refreshHint',
];

describe.each([
  ['pl', 0],
  ['en', 1],
] as const)('C.10 — %s', (locale, column) => {
  const messages = load(locale);

  it('every key, verbatim', () => {
    const wrong = Object.entries(C10)
      .filter(([key, texts]) => lookup(messages, key) !== texts[column])
      .map(([key]) => key);
    expect(wrong).toEqual([]);
  });

  it('the documentVerification namespace has no keys beyond C.10', () => {
    const flatten = (node: Messages, prefix: string): string[] =>
      Object.entries(node).flatMap(([k, v]) =>
        typeof v === 'string' ? [`${prefix}${k}`] : flatten(v, `${prefix}${k}.`),
      );
    const tree = lookup(messages, 'documentVerification') as Messages;
    expect(flatten(tree, 'documentVerification.').sort()).toEqual(
      Object.keys(C10)
        .filter((k) => k.startsWith('documentVerification.'))
        .sort(),
    );
  });

  it('the reused keys exist', () => {
    expect(REUSED.filter((key) => typeof lookup(messages, key) !== 'string')).toEqual([]);
  });
});

describe('nav pill plural (ICU)', () => {
  const translator = (locale: 'pl' | 'en') =>
    createTranslator({
      locale,
      messages: load(locale) as AbstractIntlMessages,
      namespace: 'nav',
      onError: (error) => {
        throw error;
      },
    });

  it.each([
    [1, '1 dokument czeka na weryfikację'],
    [2, '2 dokumenty czekają na weryfikację'],
    [4, '4 dokumenty czekają na weryfikację'],
    [5, '5 dokumentów czeka na weryfikację'],
    [12, '12 dokumentów czeka na weryfikację'],
    [22, '22 dokumenty czekają na weryfikację'],
  ])('pl %i → %s', (count, text) => {
    expect(translator('pl')('documentVerificationBadge', { count })).toBe(text);
  });

  it.each([
    [1, '1 document awaiting verification'],
    [3, '3 documents awaiting verification'],
  ])('en %i → %s', (count, text) => {
    expect(translator('en')('documentVerificationBadge', { count })).toBe(text);
  });
});
