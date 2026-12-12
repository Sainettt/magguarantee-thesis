// docs/14 §22.9 (docs/33 stage 5b) — the wniosek-side copy on the REAL message
// bundles: every new key exists in PL and EN, the PL texts are verbatim, each
// gate code has a reason + block title / text / toast that render with the
// parameters the form passes (`onError` throws on a missing one), and the
// retired «(bez gwarancji)» marker is gone (U10).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CARRIER_DATA_INCOMPLETE,
  DELEGATION_LATE_NOTICE,
  DelegationClaimIneligibleReasonSchema,
} from '@magguarantee/shared';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import { CLAIM_GATE_BLOCK_NAMESPACE, CLAIM_GATE_REASON_KEY } from './claimGate';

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

function translator(locale: 'pl' | 'en', messages: Messages) {
  return createTranslator({
    locale,
    messages: messages as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  }) as (key: string, values?: Record<string, string | number>) => string;
}

const P = 'carrier.claims.wyjazdPicker';
const B = 'employee.claims.modal.linkedDelegation.break';
const G = 'guarantee.lateDelegation';
const E = 'guarantee.porozumienie.explainer';

const CONTRACT_KEYS = [
  `${P}.help`,
  `${P}.groupEligible`,
  `${P}.groupIneligible`,
  `${P}.ineligibleMarker`,
  `${P}.reason.notGuaranteed`,
  `${P}.reason.noGps`,
  `${P}.reason.lateNotice`,
  'carrier.claims.noGuarantee.title',
  'carrier.claims.noGuarantee.message',
  'carrier.claims.noGuarantee.toast',
  'carrier.claims.noGps.title',
  'carrier.claims.noGps.message',
  'carrier.claims.noGps.toast',
  'carrier.claims.lateNotice.title',
  'carrier.claims.lateNotice.message',
  'carrier.claims.lateNotice.toast',
  'carrier.claims.dataIncomplete.title',
  'carrier.claims.dataIncomplete.message',
  'carrier.claims.dataIncomplete.toast',
  'carrier.reklamacja.dataIncomplete.title',
  'carrier.reklamacja.dataIncomplete.message',
  'carrier.reklamacja.dataIncomplete.toast',
  `${B}.title`,
  `${B}.since`,
  `${B}.planned`,
  `${B}.actual`,
  `${B}.days`,
  `${B}.departure`,
  `${B}.aria`,
  `${B}.warnPlanLate`,
  `${B}.warnActualLate`,
  `${B}.warnNote`,
  `${G}.line`,
  `${G}.cta`,
  `${G}.dialog.title`,
  `${G}.dialog.body`,
  `${G}.dialog.howTo`,
  `${G}.dialog.irreversible`,
  `${G}.dialog.loaded`,
  `${G}.dialog.back`,
  `${G}.dialog.show`,
  `${G}.dialog.cancelAndReport`,
  `${G}.dialog.cancelling`,
  `${G}.dialog.cancelledToast`,
  `${E}.obligation`,
  `${E}.reminders`,
  `${E}.silence`,
  `${E}.notice`,
  `${E}.gps`,
  `${E}.autoCancel`,
  `${E}.restart`,
];

describe('docs/14 §22.9 — wniosek and watchdog copy (stage 5b)', () => {
  const pl = load('pl');
  const en = load('en');

  it('every contract key exists in both locales', () => {
    const missing = CONTRACT_KEYS.flatMap((key) => [
      ...(typeof lookup(pl, key) === 'string' ? [] : [`pl:${key}`]),
      ...(typeof lookup(en, key) === 'string' ? [] : [`en:${key}`]),
    ]);
    expect(missing).toEqual([]);
  });

  it('the «(bez gwarancji)» marker is retired (U10)', () => {
    expect(lookup(pl, `${P}.noGuaranteeMarker`)).toBeUndefined();
    expect(lookup(en, `${P}.noGuaranteeMarker`)).toBeUndefined();
  });

  it('PL picker texts are verbatim', () => {
    expect(lookup(pl, `${P}.help`)).toBe(
      'Wniosek można złożyć tylko do zakończonego wyjazdu („Zjechał”), który nie ma jeszcze wniosku. Wyjazdy bez gwarancji są na liście, ale nie można ich wybrać.',
    );
    expect(lookup(pl, `${P}.groupEligible`)).toBe('Można złożyć wniosek');
    expect(lookup(pl, `${P}.groupIneligible`)).toBe(
      'Bez gwarancji — nie można złożyć wniosku',
    );
    // docs/42 stage 6 (§27.9): «all outside the guarantee» is a screen of its
    // own now (`carrier.claims.newEmpty.*`); the picker line and its key went.
    expect(lookup(pl, `${P}.allIneligible`)).toBeUndefined();
  });

  it('PL option suffix per gate code (one reason, gate order)', () => {
    const t = translator('pl', pl);
    const suffix = (code: keyof typeof CLAIM_GATE_REASON_KEY) =>
      t(`${P}.ineligibleMarker`, {
        reason: t(`${P}.reason.${CLAIM_GATE_REASON_KEY[code]}`, { hours: 48 }),
      });
    expect(DelegationClaimIneligibleReasonSchema.options.map(suffix)).toEqual([
      'bez gwarancji: brak porozumienia w chwili wyjazdu',
      'bez gwarancji: bez GPS w chwili wyjazdu',
      'bez gwarancji: zgłoszony < 48 h przed wyjazdem',
    ]);
  });

  it('PL block screen + toast per code (§22.5 table)', () => {
    const t = translator('pl', pl);
    const block = (code: keyof typeof CLAIM_GATE_BLOCK_NAMESPACE) => {
      const ns = `carrier.claims.${CLAIM_GATE_BLOCK_NAMESPACE[code]}`;
      const values = code === DELEGATION_LATE_NOTICE ? { hours: 48 } : undefined;
      return [
        t(`${ns}.title`, values),
        t(`${ns}.message`, values),
        t(`${ns}.toast`, values),
      ];
    };
    const [notGuaranteed, noGps, lateNotice] =
      DelegationClaimIneligibleReasonSchema.options.map(block);
    // Since 2026-11-18 (docs/33 decision 9, docs/36 decision 16) the gate is
    // judged AT DEPARTURE — the copy speaks of the trip, never «this vehicle».
    expect(notGuaranteed).toEqual([
      'Wyjazd bez porozumienia — bez gwarancji',
      'W chwili wyjazdu ciągnik nie był na porozumieniu — ten wyjazd nie jest objęty gwarancją. Porozumienie zawarte po wyjeździe tego nie zmienia. Jeśli uważasz, że to pomyłka, skontaktuj się ze swoim opiekunem.',
      'Wyjazd bez porozumienia — wniosek nie został złożony.',
    ]);
    expect(noGps).toEqual([
      'Wyjazd bez GPS — bez gwarancji',
      'W chwili wyjazdu w ciągniku nie było urządzenia GPS. Zgodnie z porozumieniem (§3.5) taki wyjazd nie jest objęty gwarancją.',
      'Wyjazd bez GPS — wniosek nie został złożony.',
    ]);
    expect(lateNotice).toEqual([
      'Wyjazd zgłoszony za późno — bez gwarancji',
      'Wyjazd zgłoszono mniej niż 48 h przed jego rozpoczęciem. Zgodnie z porozumieniem (§3.4) taki wyjazd nie jest objęty gwarancją.',
      'Wyjazd zgłoszony za późno — wniosek nie został złożony.',
    ]);
  });

  it('EN renders every code too', () => {
    const t = translator('en', en);
    for (const code of DelegationClaimIneligibleReasonSchema.options) {
      const ns = `carrier.claims.${CLAIM_GATE_BLOCK_NAMESPACE[code]}`;
      const values = code === DELEGATION_LATE_NOTICE ? { hours: 48 } : undefined;
      expect(t(`${ns}.title`, values).length).toBeGreaterThan(0);
      expect(t(`${ns}.message`, values).length).toBeGreaterThan(0);
      expect(
        t(`${P}.reason.${CLAIM_GATE_REASON_KEY[code]}`, { hours: 48 }).length,
      ).toBeGreaterThan(0);
    }
    expect(t('carrier.claims.lateNotice.message', { hours: 48 })).toContain('48 h');
    expect(t(`${P}.reason.notGuaranteed`)).toBe('no agreement at departure');
    expect(t('carrier.claims.noGuarantee.message')).toContain('At departure');
  });
});

describe('docs/14 §19.10.3 — «braki danych» block (CARRIER_DATA_INCOMPLETE)', () => {
  const pl = load('pl');
  const en = load('en');

  it('PL texts verbatim — never what is missing, always the opiekun', () => {
    const t = translator('pl', pl);
    const ns = `carrier.claims.${CLAIM_GATE_BLOCK_NAMESPACE[CARRIER_DATA_INCOMPLETE]}`;
    expect([t(`${ns}.title`), t(`${ns}.message`), t(`${ns}.toast`)]).toEqual([
      'Nie można złożyć wniosku',
      'Złożenie wniosku dla tego wyjazdu nie jest możliwe, ponieważ nie wszystkie wymagane dane są uzupełnione w systemie. Skontaktuj się ze swoim opiekunem, aby uzupełnić brakujące informacje.',
      'Nie można złożyć — skontaktuj się ze swoim opiekunem.',
    ]);
    expect([
      t('carrier.reklamacja.dataIncomplete.title'),
      t('carrier.reklamacja.dataIncomplete.message'),
      t('carrier.reklamacja.dataIncomplete.toast'),
    ]).toEqual([
      'Nie można złożyć reklamacji',
      'Złożenie reklamacji nie jest możliwe, ponieważ nie wszystkie wymagane dane są uzupełnione w systemie. Skontaktuj się ze swoim opiekunem, aby uzupełnić brakujące informacje.',
      'Nie można złożyć — skontaktuj się ze swoim opiekunem.',
    ]);
  });

  it('EN renders (no parameters needed)', () => {
    const t = translator('en', en);
    expect(t('carrier.claims.dataIncomplete.title')).toBe('Claim cannot be submitted');
    expect(t('carrier.reklamacja.dataIncomplete.title')).toBe('Complaint cannot be submitted');
    expect(t('carrier.claims.dataIncomplete.message')).toContain('account manager');
  });
});
