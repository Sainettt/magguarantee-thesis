// The «Przewoźnik nie jeździł N dni» hint rendered through the REAL message
// bundles (docs/14 §20.8 / §20.11): proves the ICU strings parse, the plural /
// select branches pick the right wording, and the helper's parameters are
// exactly the ones the messages use (`onError` throws on a missing one).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import { idleHintText, type IdleHintTranslate } from './idleDaysHint';

function load(locale: 'pl' | 'en'): AbstractIntlMessages {
  const file = fileURLToPath(
    new URL(`../../messages/${locale}.json`, import.meta.url),
  );
  return JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages;
}

function translator(locale: 'pl' | 'en'): IdleHintTranslate {
  return createTranslator({
    locale,
    messages: load(locale),
    namespace: 'employee.claims.modal.unified.idleHint',
    onError: (error) => {
      throw error;
    },
  });
}

// 2026-11-02 Mon, 03 Tue, 07 Sat; 2026-10-31 Sat.
describe('idleHintText — pl', () => {
  const t = translator('pl');

  it('three days incl. a Saturday — all three lines', () => {
    expect(
      idleHintText(
        { count: 3, dates: ['2026-11-02', '2026-11-03', '2026-11-07'] },
        t,
      ),
    ).toEqual({
      title: 'Przewoźnik nie jeździł 3 dni (pn 02.11, wt 03.11, sb 07.11)',
      source: 'według tablicy km — dni gwarancyjne ze stanem „nie jeździ”',
      saturday: 'Sobota 07.11 nie jest wliczona — zdecyduj sam.',
    });
  });

  it('one day — singular, no Saturday line', () => {
    expect(idleHintText({ count: 1, dates: ['2026-11-04'] }, t)).toEqual({
      title: 'Przewoźnik nie jeździł 1 dzień (śr 04.11)',
      source: 'według tablicy km — dni gwarancyjne ze stanem „nie jeździ”',
      saturday: null,
    });
  });

  it('more than 5 days — first 5, then «+n»; several Saturdays — plural', () => {
    const text = idleHintText(
      {
        count: 7,
        dates: [
          '2026-10-31',
          '2026-11-02',
          '2026-11-03',
          '2026-11-04',
          '2026-11-05',
          '2026-11-06',
          '2026-11-07',
        ],
      },
      t,
    );
    expect(text.title).toBe(
      'Przewoźnik nie jeździł 7 dni (sb 31.10, pn 02.11, wt 03.11, śr 04.11, cz 05.11, +2)',
    );
    expect(text.saturday).toBe(
      'Soboty 31.10, 07.11 nie są wliczone — zdecyduj sam.',
    );
  });

  it('22 days — Polish «many» plural', () => {
    const dates = Array.from(
      { length: 22 },
      (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`,
    );
    expect(idleHintText({ count: 22, dates }, t).title).toMatch(
      /^Przewoźnik nie jeździł 22 dni \(/,
    );
  });

  it('button, applied state and the replace warning', () => {
    expect(t('apply', { n: 2 })).toBe('Wstaw korektę 2 × 24 h');
    expect(t('applied')).toBe('Korekta wstawiona');
    expect(t('appliedNote')).toBe('Zapisz weryfikację, aby zastosować.');
    expect(t('replaces', { h: 12.5 })).toBe('Zastąpi bieżącą wartość 12,5 h.');
  });
});

describe('idleHintText — en', () => {
  const t = translator('en');

  it('three days incl. a Saturday', () => {
    expect(
      idleHintText(
        { count: 3, dates: ['2026-11-02', '2026-11-03', '2026-11-07'] },
        t,
      ),
    ).toEqual({
      title: 'The carrier did not drive for 3 days (Mon 02.11, Tue 03.11, Sat 07.11)',
      source: 'per the km board — guarantee days marked “not driving”',
      saturday: 'Saturday 07.11 is not included — your call.',
    });
  });

  it('one day — singular; several Saturdays — plural', () => {
    expect(idleHintText({ count: 1, dates: ['2026-11-08'] }, t).title).toBe(
      'The carrier did not drive for 1 day (Sun 08.11)',
    );
    expect(
      idleHintText({ count: 2, dates: ['2026-10-31', '2026-11-07'] }, t)
        .saturday,
    ).toBe('Saturdays 31.10, 07.11 are not included — your call.');
  });

  it('button, applied state and the replace warning', () => {
    expect(t('apply', { n: 3 })).toBe('Insert correction 3 × 24 h');
    expect(t('applied')).toBe('Correction inserted');
    expect(t('appliedNote')).toBe('Save the verification to apply it.');
    expect(t('replaces', { h: 12.5 })).toBe(
      'Replaces the current value of 12.5 h.',
    );
  });
});
