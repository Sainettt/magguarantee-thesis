// Teams T3 (docs/14 §7.9.21) — the copy of «a dyspozytor in several teams» on
// the REAL message bundles:
//   - `teams.fields.dispatcherAlsoIn` — PL / EN verbatim, the team list goes in
//     as one comma-joined `{teams}`;
//   - `myKm.subtitle.dyspozytor` — an ICU plural on the viewer's team count
//     (0 / 1 / 2 / 5: PL `few` and `many` fall back to `other`). EN writes
//     «teams'» as `teams''`: a lone `'` before `}` opens an ICU quoted literal
//     and the message would not parse;
//   - the «Zespół» column header reuses `vehicles.fields.dispatchTeam`.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function translator(locale: 'pl' | 'en') {
  return createTranslator({
    locale,
    messages: load(locale) as AbstractIntlMessages,
    // A missing ICU argument must fail the test, not fall back to the key.
    onError: (error) => {
      throw error;
    },
  });
}

const WEEK = '2026-W46';

describe('teams.fields.dispatcherAlsoIn — «także w: …»', () => {
  it('PL', () => {
    const t = translator('pl');
    expect(t('teams.fields.dispatcherAlsoIn', { teams: '1.2.3' })).toBe('także w: 1.2.3');
    expect(t('teams.fields.dispatcherAlsoIn', { teams: ['1.2.3', '1.2.9'].join(', ') })).toBe(
      'także w: 1.2.3, 1.2.9',
    );
  });

  it('EN', () => {
    const t = translator('en');
    expect(t('teams.fields.dispatcherAlsoIn', { teams: '1.2.3, 1.2.9' })).toBe(
      'also in: 1.2.3, 1.2.9',
    );
  });
});

describe('myKm.subtitle.dyspozytor — plural on the viewer\'s teams', () => {
  it.each([
    [0, `Przebieg ciągników Twoich zespołów — tydzień ${WEEK}`],
    [1, `Przebieg ciągników Twojego zespołu — tydzień ${WEEK}`],
    [2, `Przebieg ciągników Twoich zespołów — tydzień ${WEEK}`],
    [5, `Przebieg ciągników Twoich zespołów — tydzień ${WEEK}`],
  ])('PL, %i teams', (count, text) => {
    expect(translator('pl')('myKm.subtitle.dyspozytor', { count, week: WEEK })).toBe(text);
  });

  it.each([
    [0, `Mileage of your teams' vehicles — week ${WEEK}`],
    [1, `Mileage of your team's vehicles — week ${WEEK}`],
    [2, `Mileage of your teams' vehicles — week ${WEEK}`],
    [5, `Mileage of your teams' vehicles — week ${WEEK}`],
  ])('EN, %i teams', (count, text) => {
    expect(translator('en')('myKm.subtitle.dyspozytor', { count, week: WEEK })).toBe(text);
  });

  it('the other scopes take the same arguments untouched (the board passes `count` to all)', () => {
    const t = translator('pl');
    expect(t('myKm.subtitle.planista', { count: 3, week: WEEK })).toBe(
      `Przebieg planowanych ciągników — tydzień ${WEEK}`,
    );
  });
});

describe('the «Zespół» column header', () => {
  it.each([
    ['pl', 'Zespół'],
    ['en', 'Team'],
  ] as const)('%s — vehicles.fields.dispatchTeam', (locale, text) => {
    expect(translator(locale)('vehicles.fields.dispatchTeam')).toBe(text);
  });
});
