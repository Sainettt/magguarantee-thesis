// docs/14 §22.9 (docs/33 stage 5a) — the trip-screen copy on the REAL message
// bundles: every contract key exists in PL and EN, a sample of the PL texts is
// verbatim, the ICU parameters render, each restore refusal has its text with
// {vehicle}, and the «vehicle inactive» refusal names the carrier too (the
// code covers a disabled / deleted carrier, docs/33 decision 32).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import { RESTORE_ERROR_MESSAGE_KEY } from './restoreDialog';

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

const D = 'carrier.delegations';

const CONTRACT_KEYS = [
  `${D}.status.anulowanyAuto`,
  `${D}.flags.lateNotice`,
  `${D}.flags.lateNoticeTitle`,
  `${D}.flags.noGps`,
  `${D}.flags.noGpsTitle`,
  `${D}.flags.pastBreak`,
  `${D}.flags.pastBreakTitle`,
  `${D}.flags.restored`,
  `${D}.flags.restoredTitle`,
  `${D}.flags.autoCancelledTitle`,
  `${D}.sections.guarantee`,
  `${D}.notice.autoCancelled`,
  `${D}.notice.autoCancelledCarrier`,
  `${D}.notice.autoCancelledAdmin`,
  `${D}.notice.restored`,
  `${D}.notice.lateNotice`,
  `${D}.notice.noGps`,
  `${D}.notice.pastBreakPlanOk`,
  `${D}.notice.pastBreakPlanLate`,
  `${D}.notice.pastBreakNote`,
  `${D}.audit.autoCancelled`,
  `${D}.audit.cancelledBy`,
  `${D}.audit.restoredBy`,
  `${D}.audit.system`,
  `${D}.strip.gps`,
  `${D}.restore.action`,
  `${D}.restore.title`,
  `${D}.restore.description`,
  `${D}.restore.noAutoCancel`,
  `${D}.restore.datesKept`,
  `${D}.restore.departurePast`,
  `${D}.restore.planner`,
  `${D}.restore.mail`,
  `${D}.restore.back`,
  `${D}.restore.confirm`,
  `${D}.restore.pending`,
  `${D}.restore.toast`,
  `${D}.restore.errorActive`,
  `${D}.restore.errorVehicle`,
  `${D}.restore.errorStale`,
  `${D}.restore.errorToast`,
  `${D}.form.lateNoticeWarning`,
  `${D}.form.noGpsWarning`,
  `${D}.form.noGpsHint`,
  `${D}.form.activeConflict`,
  `${D}.form.activeConflictLink`,
  `${D}.registeredLateToast`,
  'weryfikator.delegations.actions.inTransitNoGps',
  'weryfikator.delegations.actions.inTransitNoGpsHint',
  'weryfikator.delegations.actions.inTransitGps',
  'delegations.admin.filters.autoCancelled',
];

describe('docs/14 §22.9 — trip-screen copy', () => {
  const pl = load('pl');
  const en = load('en');

  it('every contract key exists in both locales', () => {
    const missing = CONTRACT_KEYS.flatMap((key) => [
      ...(typeof lookup(pl, key) === 'string' ? [] : [`pl:${key}`]),
      ...(typeof lookup(en, key) === 'string' ? [] : [`en:${key}`]),
    ]);
    expect(missing).toEqual([]);
  });

  it('PL texts are verbatim (sample)', () => {
    expect(lookup(pl, `${D}.status.anulowanyAuto`)).toBe('Anulowany automatycznie');
    expect(lookup(pl, `${D}.flags.pastBreak`)).toBe('Po terminie przerwy');
    expect(lookup(pl, `${D}.flags.restored`)).toBe('Przywrócony');
    expect(lookup(pl, `${D}.sections.guarantee`)).toBe('Gwarancja i terminy');
    expect(lookup(pl, `${D}.restore.back`)).toBe('Wróć');
    expect(lookup(pl, `${D}.restore.toast`)).toBe(
      'Wyjazd przywrócony — nie zostanie anulowany automatycznie',
    );
    expect(lookup(pl, `${D}.form.noGpsWarning`)).toBe(
      'Ciągnik bez GPS — wyjazd nie będzie objęty gwarancją.',
    );
    expect(lookup(pl, 'delegations.admin.filters.autoCancelled')).toBe(
      'Anulowane automatycznie',
    );
  });

  it('the ICU parameters render (PL)', () => {
    const t = createTranslator({ locale: 'pl', messages: pl as AbstractIntlMessages });
    expect(t(`${D}.flags.lateNotice`, { hours: 48 })).toBe('< 48 h');
    expect(t(`${D}.flags.lateNoticeTitle`, { notice: 20, hours: 48 })).toBe(
      'Zgłoszony 20 h przed wyjazdem (wymagane 48 h) — bez gwarancji',
    );
    expect(
      t(`${D}.form.lateNoticeWarning`, { hours: 48 }),
    ).toBe(
      'Zgłoszenie mniej niż 48 h przed wyjazdem — ten wyjazd nie będzie objęty gwarancją.',
    );
    expect(t(`${D}.registeredLateToast`, { hours: 48 })).toBe(
      'Wyjazd zarejestrowany — bez gwarancji (zgłoszenie mniej niż 48 h przed wyjazdem)',
    );
    expect(
      t(`${D}.notice.pastBreakPlanLate`, {
        planned: '18.11.2026',
        deadline: '14.11.2026',
        actual: '19.11.2026',
      }),
    ).toBe(
      'Zgłoszony na 18.11.2026 — po terminie przerwy (14.11.2026); faktycznie ruszył 19.11.2026.',
    );
    expect(
      t(`${D}.restore.description`, { vehicle: 'WGM1234 · 117', date: '05.11.2026' }),
    ).toBe('Wyjazd WGM1234 · 117 z 05.11.2026 wróci do statusu „Zgłoszony”.');
    expect(t(`${D}.strip.gps`, { number: 'GPS-0042' })).toBe('GPS GPS-0042');
    expect(
      t('weryfikator.delegations.actions.inTransitGps', { number: 'GPS-0042' }),
    ).toBe('Urządzenie GPS: GPS-0042');
  });

  it('each restore refusal has a text with the tractor, in both locales', () => {
    for (const [locale, messages] of [
      ['pl', pl],
      ['en', en],
    ] as const) {
      const t = createTranslator({ locale, messages: messages as AbstractIntlMessages });
      for (const key of Object.values(RESTORE_ERROR_MESSAGE_KEY)) {
        // The dialog's call shape — `{missing}` feeds `errorAwaiting` (stage A,
        // 2026-11-13) and is ignored by the others.
        const text = t(`${D}.restore.${key}`, { vehicle: 'WGM1234 · 117', missing: 'unknown' });
        if (key === 'errorStale') {
          expect(text.length).toBeGreaterThan(0);
        } else {
          expect(text).toContain('WGM1234 · 117');
        }
      }
    }
  });

  it('the «vehicle inactive» refusal names the carrier too (decision 32)', () => {
    expect(lookup(pl, `${D}.restore.errorVehicle`)).toMatch(/przewoźnik/);
    expect(lookup(en, `${D}.restore.errorVehicle`)).toMatch(/carrier/);
  });
});
