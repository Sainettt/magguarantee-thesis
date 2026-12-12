// docs/14 §27.16 (docs/42 stage 6) — the stage-6 texts: every key in both
// bundles with the §27.16 wording, the keys stage 6 added on its own
// (§27.25), the placeholders, the keys that went, and the «wypłacono» → «zatwierdzono»
// rewording of the reklamacja hints (stage-6 decision 5).
//
// Revised 2026-12-11 (owner decision, docs/14 §27.27): the claim page lost its
// hero — the hero keys of stage 6 (`heroInVerification`, `heroApproved`,
// `heroRejected`, `hero.approvedInReklamacja`, `moneyLabelAwaitingAuthorisation`,
// `requestedSmall`) are gone; `stage7Messages.test.ts` pins that, and the
// amount-free «uznana» banner below.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type Messages = { [key: string]: string | Messages };

const load = (locale: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url)), 'utf8'),
  ) as Messages;

const lookup = (messages: Messages, path: string): unknown =>
  path.split('.').reduce<unknown>(
    (node, key) => (node && typeof node === 'object' ? (node as Messages)[key] : undefined),
    messages,
  );

const pl = load('pl');
const en = load('en');

/** §27.16, stage 6 — [key, PL, EN] verbatim. */
const SPEC: [string, string, string][] = [
  ['carrier.claims.detail.howWeCount', 'Jak liczymy', 'How we calculate'],
  ['carrier.claims.newEmpty.noTripsTitle', 'Brak wyjazdów, do których można złożyć wniosek', 'No trips you can file a claim for'],
  [
    'carrier.claims.newEmpty.noTripsMessage',
    'Wniosek składasz do zakończonego wyjazdu (status „Zjechał”), który nie ma jeszcze wniosku. Gdy ciągnik wróci z trasy, wyjazd pojawi się tutaj.',
    'You file a claim for a finished trip (status “Returned”) that has no claim yet. When the tractor is back, the trip will show up here.',
  ],
  ['carrier.claims.newEmpty.allIneligibleTitle', 'Żaden zakończony wyjazd nie jest objęty gwarancją', 'None of your finished trips is covered by the guarantee'],
  [
    'carrier.claims.newEmpty.allIneligibleMessage',
    'Powód widać przy każdym wyjeździe w zakładce „Wyjazdy” — w kolumnie „Wniosek”.',
    'The reason is shown next to each trip in the “Trips” tab — in the “Claim” column.',
  ],
  ['carrier.claims.newEmpty.goToTrips', 'Przejdź do wyjazdów', 'Go to trips'],
  [
    'carrier.claims.newEmpty.preselectIneligible',
    'Wybrany wyjazd nie kwalifikuje się do wniosku: {reason}',
    "The selected trip doesn't qualify for a claim: {reason}",
  ],
  ['carrier.fleet.needsAttention.longIdleTitleCarrier', 'Długo stojące ciągniki (15 dni i dłużej):', 'Long-idle tractors (15 days or more):'],
  ['carrier.fleet.idle29.badge', 'Stoi od 29+ dni', 'Idle 29+ days'],
  ['carrier.fleet.idle29.tooltip', 'Ciągnik stoi bez wyjazdu 29 dni lub dłużej.', 'The tractor has had no trip for 29 days or more.'],
  ['carrier.fleet.porozumienie.column', 'Porozumienie', 'Agreement'],
  ['carrier.fleet.porozumienie.okActive', 'W trasie / zgłoszony', 'On a trip / reported'],
  ['carrier.fleet.porozumienie.inactive', 'Nieaktywne', 'Inactive'],
  ['myKm.carrier.withKm', 'Z przebiegiem', 'With mileage'],
  ['myKm.carrier.withKmTitle', 'Ciągniki z co najmniej jednym dniem z przebiegiem w tym tygodniu', 'Tractors with at least one day of mileage this week'],
  ['myKm.carrier.noKm', 'Bez przebiegu', 'No mileage'],
  ['myKm.carrier.noKmTitle', 'Ciągniki bez żadnego dnia z przebiegiem w tym tygodniu', 'Tractors without any day of mileage this week'],
  ['myKm.carrier.filterWithKm', 'Tylko z przebiegiem', 'Only with mileage'],
  ['carrier.legend.title', 'Co oznaczają oznaczenia?', 'What do the labels mean?'],
];

/** Added by stage 6 beyond §27.16 (docs/14 §27.25) — present in both, with these placeholders. */
const ADDED: [string, string[]][] = [
  ['carrier.fleet.withTrip.label', []],
  ['carrier.fleet.withTrip.tooltip', []],
  ['carrier.legend.returnOverdue', []],
  ['carrier.legend.lateNotice', ['hours']],
  ['carrier.legend.restored', []],
  ['carrier.legend.adr', []],
];

/** Gone with stage 6 — nothing reads them any more. */
const REMOVED = [
  'carrier.fleet.needsAttention.removeTitle',
  'carrier.fleet.needsAttention.longIdleTitle',
  'carrier.claims.detail.totalPaid',
  'carrier.claims.detail.moneyLabelTotalPaid',
  'carrier.claims.detail.amountRequested',
  'carrier.claims.detail.amountApproved',
  'carrier.claims.detail.moneyRequested',
  'carrier.claims.detail.moneyAfterVerification',
  'carrier.claims.wyjazdPicker.empty',
  'carrier.claims.wyjazdPicker.allIneligible',
];

const placeholders = (text: unknown) =>
  typeof text === 'string' ? [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort() : [];

describe('stage-6 texts (§27.16)', () => {
  it.each(SPEC)('%s — PL and EN verbatim', (key, plText, enText) => {
    expect(lookup(pl, key)).toBe(plText);
    expect(lookup(en, key)).toBe(enText);
  });

  it.each(ADDED)('%s — in both bundles, same placeholders', (key, expected) => {
    for (const m of [pl, en]) {
      const text = lookup(m, key);
      expect(typeof text, key).toBe('string');
      expect((text as string).trim()).not.toBe('');
      expect(placeholders(text)).toEqual([...expected].sort());
    }
  });

  it.each(REMOVED)('%s — gone from both bundles', (key) => {
    expect(lookup(pl, key)).toBeUndefined();
    expect(lookup(en, key)).toBeUndefined();
  });
});

describe('decision 5 — «wypłacono» → «zatwierdzono» in the reklamacja hints', () => {
  it('PL', () => {
    expect(lookup(pl, 'carrier.reklamacja.maxHint')).toBe(
      'Maksymalnie: {max} € — kwota wnioskowana ({requested} €) minus zatwierdzona ({paid} €).',
    );
    expect(lookup(pl, 'carrier.reklamacja.maxHintRejected')).toBe(
      'Maksymalnie: {max} € — cała kwota wnioskowana (wniosek został odrzucony, nic nie zatwierdzono).',
    );
    expect(lookup(pl, 'carrier.reklamacja.noDelta')).toBe(
      'Reklamacja nie jest możliwa — zatwierdzona kwota pokrywa całą kwotę wnioskowaną.',
    );
    expect(lookup(pl, 'carrier.reklamacja.errorNoDelta')).toBe(lookup(pl, 'carrier.reklamacja.noDelta'));
    expect(lookup(pl, 'carrier.reklamacja.noDeltaTitle')).toBe(
      'Reklamacja dotyczy niezatwierdzonej różnicy; w tym wniosku różnicy nie ma (wnioskowano {requested} €, zatwierdzono {paid} €).',
    );
  });

  it('EN says "approved", never "paid" (outside the placeholder name)', () => {
    for (const key of ['maxHint', 'maxHintRejected', 'noDelta', 'errorNoDelta', 'noDeltaTitle']) {
      const text = String(lookup(en, `carrier.reklamacja.${key}`)).replace(/\{paid\}/g, '');
      expect(text, key).toMatch(/approved/);
      expect(text, key).not.toMatch(/\bpaid\b|\bunpaid\b/);
    }
  });

  it('the «uznana» banner — without the amount and its «zostanie wypłacona» since 11.12 (§27.27.4)', () => {
    expect(lookup(pl, 'carrier.claims.detail.reklamacjaOutcome.bannerUznana')).toBe('Reklamacja uznana.');
    expect(lookup(en, 'carrier.claims.detail.reklamacjaOutcome.bannerUznana')).toBe('Reclamation upheld.');
  });
});
