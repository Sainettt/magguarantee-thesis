// docs/14 §22.6 (docs/33 §4.4, decisions 8 / 14; stage 5b) — the «Przerwa
// przed wyjazdem» block of the ClaimModal: which amber sentence (planned late /
// actual late / both / none), nothing without data, and the texts rendered
// through the REAL message bundles (ICU plurals, every parameter present —
// `onError` throws on a missing one).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ClaimDelegationBreak } from '@magguarantee/shared';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import { delegationBreakView, delegationBreakWarning } from './delegationBreak';

function makeBreak(overrides: Partial<ClaimDelegationBreak> = {}): ClaimDelegationBreak {
  return {
    anchorDate: '2026-10-20',
    deadlineDate: '2026-11-03',
    plannedDepartureDate: '2026-10-30',
    actualDepartureDate: '2026-11-04',
    plannedWorkingDays: 8,
    actualWorkingDays: 11,
    limitWorkingDays: 10,
    plannedPastDeadline: false,
    actualPastDeadline: true,
    ...overrides,
  };
}

describe('delegationBreakWarning — which sentence', () => {
  it('planned late → «zgłoszony po terminie przerwy»', () => {
    expect(
      delegationBreakWarning({ plannedPastDeadline: true, actualPastDeadline: false }),
    ).toBe('planLate');
  });

  it('planned in time, actual late → «… ale faktycznie ruszył po terminie»', () => {
    expect(
      delegationBreakWarning({ plannedPastDeadline: false, actualPastDeadline: true }),
    ).toBe('actualLate');
  });

  it('both late → the planned sentence (the break itself was exceeded)', () => {
    expect(
      delegationBreakWarning({ plannedPastDeadline: true, actualPastDeadline: true }),
    ).toBe('planLate');
  });

  it('both in time → no box', () => {
    expect(
      delegationBreakWarning({ plannedPastDeadline: false, actualPastDeadline: false }),
    ).toBeNull();
  });
});

describe('delegationBreakView', () => {
  it('null / absent (no snapshot, carrier, weryfikator) → nothing', () => {
    expect(delegationBreakView(null)).toBeNull();
    expect(delegationBreakView(undefined)).toBeNull();
  });

  it('planned in time, actual late — rows, emphasis by flag, the deadline', () => {
    expect(delegationBreakView(makeBreak())).toEqual({
      limit: 10,
      since: '20.10.2026',
      rows: [
        { kind: 'planned', days: 8, date: '30.10.2026', late: false },
        { kind: 'actual', days: 11, date: '04.11.2026', late: true },
      ],
      warning: { kind: 'actualLate', deadline: '03.11.2026' },
    });
  });

  it('both in time — the rows stay (a fact about the trip), no warning', () => {
    const view = delegationBreakView(
      makeBreak({
        actualDepartureDate: '2026-10-30',
        actualWorkingDays: 8,
        actualPastDeadline: false,
      }),
    );
    expect(view?.warning).toBeNull();
    expect(view?.rows.map((r) => r.late)).toEqual([false, false]);
  });

  it('both late — both figures emphasised, planned sentence', () => {
    const view = delegationBreakView(
      makeBreak({
        plannedDepartureDate: '2026-11-05',
        plannedWorkingDays: 12,
        plannedPastDeadline: true,
        actualDepartureDate: '2026-11-06',
        actualWorkingDays: 13,
      }),
    );
    expect(view?.rows.map((r) => r.late)).toEqual([true, true]);
    expect(view?.warning).toEqual({ kind: 'planLate', deadline: '03.11.2026' });
  });

  it('emphasis follows the api flag, not a web-side days > limit check', () => {
    // A holiday right after the deadline: 11 > 10 counted days would be a
    // web-side guess — the api says «in time» (decision 28).
    const view = delegationBreakView(
      makeBreak({ actualWorkingDays: 11, actualPastDeadline: false }),
    );
    expect(view?.rows[1].late).toBe(false);
    expect(view?.warning).toBeNull();
  });
});

// ─── Copy (real bundles) ──────────────────────────────────

type Translate = (key: string, values?: Record<string, string | number>) => string;

function translator(locale: 'pl' | 'en'): Translate {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    namespace: 'employee.claims.modal.linkedDelegation.break',
    onError: (error) => {
      throw error;
    },
  });
}

describe('break block copy — pl', () => {
  const t = translator('pl');

  it('header, prefixes, departure', () => {
    expect(t('title', { limit: 10 })).toBe('Przerwa przed wyjazdem (limit 10 dni rob.)');
    expect(t('since', { date: '20.10.2026' })).toBe('licząc od 20.10.2026');
    expect(t('planned')).toBe('plan.');
    expect(t('actual')).toBe('fakt.');
    expect(t('departure', { date: '31.10.2026' })).toBe('wyjazd 31.10.2026');
  });

  it('working-day plurals', () => {
    expect(t('days', { n: 1 })).toBe('1 dzień rob.');
    expect(t('days', { n: 3 })).toBe('3 dni rob.');
    expect(t('days', { n: 8 })).toBe('8 dni rob.');
    expect(t('days', { n: 11 })).toBe('11 dni rob.');
    expect(t('days', { n: 22 })).toBe('22 dni rob.');
  });

  it('the screen-reader line reads the whole row', () => {
    expect(t('aria', { prefix: 'fakt.', n: 11, limit: 10, date: '04.11.2026' })).toBe(
      'fakt. Przerwa przed wyjazdem: 11 dni rob. (limit 10), wyjazd 04.11.2026',
    );
    expect(t('aria', { prefix: 'plan.', n: 1, limit: 10, date: '21.10.2026' })).toBe(
      'plan. Przerwa przed wyjazdem: 1 dzień rob. (limit 10), wyjazd 21.10.2026',
    );
  });

  it('the two warnings and the note (verbatim, docs/14 §22.9)', () => {
    expect(t('warnPlanLate', { deadline: '03.11.2026' })).toBe(
      'Wyjazd zgłoszony po terminie przerwy (03.11.2026).',
    );
    expect(t('warnActualLate', { deadline: '03.11.2026' })).toBe(
      'Wyjazd zgłoszony w terminie, ale faktycznie ruszył po terminie przerwy (03.11.2026).',
    );
    expect(t('warnNote')).toBe(
      'Informacja — nie blokuje decyzji. Zdecyduj, czy gwarancja przysługuje.',
    );
  });
});

describe('break block copy — en', () => {
  const t = translator('en');

  it('plurals, warnings', () => {
    expect(t('title', { limit: 10 })).toBe('Break before departure (limit 10 working days)');
    expect(t('days', { n: 1 })).toBe('1 working day');
    expect(t('days', { n: 11 })).toBe('11 working days');
    expect(t('warnActualLate', { deadline: '03.11.2026' })).toBe(
      'Trip reported on time, but actually left past the break deadline (03.11.2026).',
    );
    expect(t('aria', { prefix: 'act.', n: 11, limit: 10, date: '04.11.2026' })).toBe(
      'act. Break before departure: 11 working days (limit 10), departure 04.11.2026',
    );
  });
});
