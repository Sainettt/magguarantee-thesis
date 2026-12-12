// docs/14 §7.9.22 D (stage A «Machine without a planista and a team»,
// 2026-11-13) — the copy on the REAL message bundles:
//   - every key of the spec table, PL / EN verbatim;
//   - the carrier-facing texts never say «planista» / «zespół» (user decision
//     3) — in either language;
//   - the admin's «Przywróć» refusal names what is missing (ICU `select`);
//   - the planista-history source `assign` (web-agent copy, 2026-11-13).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { VEHICLE_AWAITING_ASSIGNMENT_MESSAGE } from '@magguarantee/shared';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function translator(locale: 'pl' | 'en') {
  return createTranslator({
    locale,
    messages: load(locale) as AbstractIntlMessages,
    // A missing key or ICU argument must fail the test, not fall back.
    onError: (error) => {
      throw error;
    },
  });
}

const SPEC: Record<string, { pl: string; en: string }> = {
  'vehicles.fields.choosePlaceholder': { pl: 'Wybierz…', en: 'Choose…' },
  'vehicles.fields.plannerNone': { pl: 'Bez planisty (na razie)', en: 'No planner (for now)' },
  'vehicles.fields.teamNone': { pl: 'Bez zespołu (na razie)', en: 'No team (for now)' },
  'vehicles.fields.plannerChoiceRequired': {
    pl: 'Wybierz planistę albo „Bez planisty (na razie)”.',
    en: 'Choose a planner or “No planner (for now)”.',
  },
  'vehicles.fields.teamChoiceRequired': {
    pl: 'Wybierz zespół albo „Bez zespołu (na razie)”.',
    en: 'Choose a team or “No team (for now)”.',
  },
  'vehicles.fields.teamNoPlannerHint': {
    pl: 'Planista nie jest wybrany — wybierz zespół ręcznie.',
    en: 'No planner is selected — choose the team manually.',
  },
  'vehicles.unassigned.warning': {
    pl: 'Bez planisty i zespołu przewoźnik nie zgłosi wyjazdu tym ciągnikiem.',
    en: "Without a planner and a team, the carrier can't report a trip with this vehicle.",
  },
  'vehicles.unassigned.warningHint': {
    pl: 'Uzupełnisz je później w edycji ciągnika.',
    en: 'You can add them later by editing the vehicle.',
  },
  'vehicles.unassigned.noPlanner': { pl: 'Brak planisty', en: 'No planner' },
  'vehicles.awaitingAssignment': { pl: 'Czeka na przypisanie', en: 'Awaiting assignment' },
  'vehicles.awaitingAssignmentMessage': {
    pl: 'Ciągnik czeka na przypisanie w myfloat — wyjazd będzie można zgłosić po przypisaniu. Skontaktuj się z opiekunem.',
    en: "This vehicle is awaiting assignment at myfloat — you'll be able to report a trip once it's assigned. Please contact your account manager.",
  },
  'vehicles.awaitingAssignmentRowLabel': {
    pl: 'Przypisanie w myfloat',
    en: 'Assignment at myfloat',
  },
  'carrier.delegations.form.someAwaitingHint': {
    pl: 'Ciągniki oznaczone „czeka na przypisanie” będą dostępne po przypisaniu w myfloat. Skontaktuj się z opiekunem.',
    en: 'Vehicles marked “awaiting assignment” become available once assigned at myfloat. Please contact your account manager.',
  },
  'carrier.delegations.awaiting.title': {
    pl: 'Ciągniki czekają na przypisanie',
    en: 'Your vehicles are awaiting assignment',
  },
  'carrier.delegations.awaiting.message': {
    pl: 'Wszystkie Twoje ciągniki czekają na przypisanie w myfloat — wyjazd będzie można zgłosić po przypisaniu. Skontaktuj się z opiekunem.',
    en: "All your vehicles are awaiting assignment at myfloat — you'll be able to report a trip once they're assigned. Please contact your account manager.",
  },
};

/** Everything the carrier reads in the «czeka na przypisanie» places. */
const CARRIER_KEYS = [
  'vehicles.awaitingAssignment',
  'vehicles.awaitingAssignmentMessage',
  'vehicles.awaitingAssignmentRowLabel',
  'carrier.delegations.form.someAwaitingHint',
  'carrier.delegations.awaiting.title',
  'carrier.delegations.awaiting.message',
];

describe.each(['pl', 'en'] as const)('§7.9.22 D copy — %s', (locale) => {
  const t = translator(locale);

  it('every spec key, verbatim', () => {
    for (const [key, copy] of Object.entries(SPEC)) {
      expect([key, t(key)]).toEqual([key, copy[locale]]);
    }
  });

  // docs/41 stage 5b — the reason alone (the second line of a disabled row;
  // the label is its main line); the hint under «Ciągnik» quotes it.
  it('the carrier reason «czeka na przypisanie», quoted by the hint', () => {
    const reason = locale === 'pl' ? 'czeka na przypisanie' : 'awaiting assignment';
    expect(t('carrier.delegations.form.vehicleAwaitingReason')).toBe(reason);
    expect(t('carrier.delegations.form.someAwaitingHint')).toContain(reason);
  });

  it('the carrier never reads «planista» / «zespół» (decision 3)', () => {
    const banned = locale === 'pl' ? /planist|zesp[oó]ł/i : /planner|team/i;
    const texts = [
      ...CARRIER_KEYS.map((k) => t(k)),
      t('carrier.delegations.form.vehicleAwaitingReason'),
    ];
    expect(texts.filter((text) => banned.test(text))).toEqual([]);
  });

  it('the history source of the first planista set in the edit form', () => {
    expect(t('transfers.history.source.assign')).toBe(
      locale === 'pl' ? 'Przypisanie planisty' : 'Planner assignment',
    );
    expect(t('transfers.history.assignedBy', { name: 'Jan Kowalski' })).toBe(
      locale === 'pl' ? 'Przypisał: Jan Kowalski' : 'Assigned by: Jan Kowalski',
    );
  });
});

describe('the neutral carrier text matches the api fallback', () => {
  it('PL `vehicles.awaitingAssignmentMessage` = shared VEHICLE_AWAITING_ASSIGNMENT_MESSAGE', () => {
    expect(translator('pl')('vehicles.awaitingAssignmentMessage')).toBe(
      VEHICLE_AWAITING_ASSIGNMENT_MESSAGE,
    );
  });
});

describe('carrier.delegations.restore.errorAwaiting — the admin learns what is missing', () => {
  const vehicle = 'WGM1234 · 117';

  it.each([
    ['planner', 'Nie można przywrócić: ciągnik WGM1234 · 117 nie ma planisty. Uzupełnij przypisanie w edycji ciągnika.'],
    ['team', 'Nie można przywrócić: ciągnik WGM1234 · 117 nie ma zespołu. Uzupełnij przypisanie w edycji ciągnika.'],
    ['both', 'Nie można przywrócić: ciągnik WGM1234 · 117 nie ma planisty ani zespołu. Uzupełnij przypisanie w edycji ciągnika.'],
    ['unknown', 'Nie można przywrócić: ciągnik WGM1234 · 117 nie ma planisty lub zespołu. Uzupełnij przypisanie w edycji ciągnika.'],
  ])('PL, %s', (missing, text) => {
    expect(translator('pl')('carrier.delegations.restore.errorAwaiting', { vehicle, missing })).toBe(
      text,
    );
  });

  it.each([
    ['planner', 'Cannot restore: tractor WGM1234 · 117 has no planner. Complete the assignment by editing the tractor.'],
    ['team', 'Cannot restore: tractor WGM1234 · 117 has no team. Complete the assignment by editing the tractor.'],
    ['both', 'Cannot restore: tractor WGM1234 · 117 has neither a planner nor a team. Complete the assignment by editing the tractor.'],
  ])('EN, %s', (missing, text) => {
    expect(translator('en')('carrier.delegations.restore.errorAwaiting', { vehicle, missing })).toBe(
      text,
    );
  });
});
