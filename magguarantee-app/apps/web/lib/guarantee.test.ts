// docs/14 §22.7 (docs/33 §4.3, decision 25; stage 5b) — the watchdog row with
// a reported wyjazd planned past the deadline: the «Zgłoszony wyjazd DD.MM —
// po terminie» line, the carrier CTA («Zgłoś wyjazd» vs «Zgłoś wcześniejszy»),
// what <LateDelegationDialog> offers, and the seven explainer rules — texts
// through the REAL message bundles.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { GuaranteeComplianceItem } from '@magguarantee/shared';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import {
  guaranteeCardGroup,
  guaranteeRowCta,
  lateDelegationDialogMode,
  lateDelegationLineDate,
  newDelegationHref,
  POROZUMIENIE_EXPLAINER_RULES,
} from './guarantee';

const VEHICLE_ID = '11111111-1111-4111-8111-111111111111';
const TRIP_ID = '33333333-3333-4333-8333-333333333333';

function makeItem(
  overrides: Partial<GuaranteeComplianceItem> = {},
): GuaranteeComplianceItem {
  return {
    vehicleId: VEHICLE_ID,
    plateNumber: 'WGM1234',
    sideNumber: '117',
    anchorAt: '2026-10-30',
    anchorSource: 'zjechal',
    deadlineAt: '2026-11-13',
    daysLeft: 2,
    state: 'counting',
    openEpisode: null,
    lateDelegation: null,
    ...overrides,
  };
}

const LATE = { id: TRIP_ID, status: 'zgloszony', departureDate: '2026-11-18' } as const;

describe('lateDelegationLineDate — «Zgłoszony wyjazd DD.MM — po terminie»', () => {
  it('the planned day as DD.MM when the row has a late wyjazd', () => {
    expect(lateDelegationLineDate(makeItem({ lateDelegation: LATE }))).toBe('18.11');
  });

  it('no late wyjazd → no line', () => {
    expect(lateDelegationLineDate(makeItem())).toBeNull();
  });

  it('a violated row keeps the line; the group does not change', () => {
    const item = makeItem({ state: 'violated', daysLeft: -1, lateDelegation: LATE });
    expect(lateDelegationLineDate(item)).toBe('18.11');
    expect(guaranteeCardGroup(item)).toBe('violated');
  });

  it('a late wyjazd keeps the row in its daysLeft group, not «W trasie»', () => {
    expect(guaranteeCardGroup(makeItem({ lateDelegation: LATE }))).toBe('dueSoon');
    expect(
      guaranteeCardGroup(makeItem({ daysLeft: 7, lateDelegation: LATE })),
    ).toBe('watched');
  });
});

describe('guaranteeRowCta — carrier button mode (decision 25)', () => {
  it('no late wyjazd → «Zgłoś wyjazd» with the tractor preselected', () => {
    expect(guaranteeRowCta(makeItem())).toEqual({
      kind: 'report',
      href: `/carrier/delegations/new?vehicleId=${VEHICLE_ID}`,
    });
    expect(newDelegationHref(VEHICLE_ID)).toBe(
      `/carrier/delegations/new?vehicleId=${VEHICLE_ID}`,
    );
  });

  it('a late wyjazd → «Zgłoś wcześniejszy» with the trip for the dialog', () => {
    expect(guaranteeRowCta(makeItem({ lateDelegation: LATE }))).toEqual({
      kind: 'reportEarlier',
      lateDelegation: LATE,
    });
  });

  it('ok_active rows keep «Zgłoś wyjazd» (the api never sends a late wyjazd there)', () => {
    expect(guaranteeRowCta(makeItem({ state: 'ok_active', daysLeft: null })).kind).toBe(
      'report',
    );
  });

  it('a tractor awaiting assignment (§7.9.22 C) → no link at all, the badge instead', () => {
    expect(guaranteeRowCta(makeItem(), { awaitingAssignment: true })).toEqual({
      kind: 'awaiting',
    });
    // Wins over «Zgłoś wcześniejszy» too — its «cancel and report anew» would
    // end in a refused report.
    expect(
      guaranteeRowCta(makeItem({ lateDelegation: LATE }), { awaitingAssignment: true }),
    ).toEqual({ kind: 'awaiting' });
    expect(guaranteeRowCta(makeItem(), { awaitingAssignment: false }).kind).toBe('report');
  });

  it('a tractor waiting for its data (§19.13.3) → the badge; it wins over awaiting (BR1) and «wcześniejszy»', () => {
    expect(guaranteeRowCta(makeItem(), { departureBlocked: true })).toEqual({
      kind: 'unavailable',
    });
    expect(
      guaranteeRowCta(makeItem(), { awaitingAssignment: true, departureBlocked: true }),
    ).toEqual({ kind: 'unavailable' });
    expect(
      guaranteeRowCta(makeItem({ lateDelegation: LATE }), { departureBlocked: true }),
    ).toEqual({ kind: 'unavailable' });
    expect(
      guaranteeRowCta(makeItem(), { awaitingAssignment: false, departureBlocked: false }).kind,
    ).toBe('report');
  });
});

describe('lateDelegationDialogMode', () => {
  it('zgloszony → the carrier can cancel it and report a new one', () => {
    expect(lateDelegationDialogMode({ status: 'zgloszony' })).toBe('cancellable');
  });

  it('gotowy («Załadowany») → no cancel, contact the opiekun', () => {
    expect(lateDelegationDialogMode({ status: 'gotowy' })).toBe('loaded');
  });
});

// ─── Copy (real bundles) ──────────────────────────────────

function load(locale: 'pl' | 'en'): AbstractIntlMessages {
  const file = fileURLToPath(new URL(`../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages;
}

function translator(locale: 'pl' | 'en', namespace: string) {
  return createTranslator({
    locale,
    messages: load(locale),
    namespace,
    onError: (error) => {
      throw error;
    },
  }) as (key: string, values?: Record<string, string | number>) => string;
}

describe('late wyjazd copy — pl (docs/14 §22.9)', () => {
  const t = translator('pl', 'guarantee.lateDelegation');

  it('line and CTA', () => {
    expect(t('line', { date: '18.11' })).toBe('Zgłoszony wyjazd 18.11 — po terminie');
    expect(t('cta')).toBe('Zgłoś wcześniejszy');
  });

  it('dialog texts', () => {
    expect(t('dialog.title')).toBe('Wyjazd zgłoszony po terminie');
    expect(
      t('dialog.body', {
        vehicle: 'WGM1234 · 117',
        date: '18.11.2026',
        deadline: '14.11.2026',
      }),
    ).toBe(
      'Ciągnik WGM1234 · 117 ma zgłoszony wyjazd na 18.11.2026, a termin przerwy upływa 14.11.2026. Taki wyjazd nie zatrzymuje licznika — przypomnienia i powiadomienie o naruszeniu przychodzą jak przy postoju.',
    );
    expect(t('dialog.loaded')).toBe(
      'Ten wyjazd ma już ładunek (status „Załadowany”) — nie możesz go anulować. Skontaktuj się z opiekunem.',
    );
    expect(t('dialog.back')).toBe('Wróć');
    expect(t('dialog.show')).toBe('Pokaż wyjazd');
    expect(t('dialog.cancelAndReport')).toBe('Anuluj i zgłoś nowy');
    expect(t('dialog.cancelledToast', { date: '18.11.2026' })).toBe(
      'Wyjazd z 18.11.2026 anulowany — zgłoś nowy termin',
    );
  });
});

describe('Porozumienie explainer — seven rules', () => {
  it('the order of docs/14 §22.7', () => {
    expect(POROZUMIENIE_EXPLAINER_RULES).toEqual([
      'obligation',
      'reminders',
      'silence',
      'notice',
      'gps',
      'autoCancel',
      'restart',
    ]);
  });

  for (const locale of ['pl', 'en'] as const) {
    it(`every rule renders (${locale}); notice takes {hours}`, () => {
      const t = translator(locale, 'guarantee.porozumienie.explainer');
      for (const rule of POROZUMIENIE_EXPLAINER_RULES) {
        const text = rule === 'notice' ? t(rule, { hours: 48 }) : t(rule);
        expect(text.length).toBeGreaterThan(0);
      }
      expect(t('notice', { hours: 36 })).toContain('36 h');
    });
  }

  it('PL — reworded silence rule and the three new ones (verbatim)', () => {
    const t = translator('pl', 'guarantee.porozumienie.explainer');
    expect(t('silence')).toBe(
      'Zgłoszony wyjazd zatrzymuje licznik tylko wtedy, gdy jego data mieści się w terminie. Wyjazd w trasie zatrzymuje go zawsze.',
    );
    expect(t('notice', { hours: 48 })).toBe(
      'Wyjazd zgłaszaj co najmniej 48 h przed jego rozpoczęciem — późniejsze zgłoszenie nie jest objęte gwarancją.',
    );
    expect(t('gps')).toBe(
      'W chwili wyjazdu ciągnik musi mieć urządzenie GPS — bez niego wyjazd nie jest objęty gwarancją.',
    );
    expect(t('autoCancel')).toBe(
      'Wyjazd, który do końca następnego dnia roboczego po zgłoszonej dacie pozostaje w statusie „Zgłoszony”, anulujemy automatycznie.',
    );
  });
});
