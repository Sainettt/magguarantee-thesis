// docs/14 §20.6 / §20.11 (docs/31, 2026-11-04) — the Kontrola / «Ustawienia» /
// sortable-table copy on the REAL message bundles:
//   - thresholds are ICU parameters: no string of these namespaces spells
//     «70», «100», «7» or «500» (an admin can change every one of them);
//   - `{days}` is a plural (an admin may set 1);
//   - the lifecycle bucket `aktywna` reads «Z wyjazdem» (§6.3.6 rename);
//   - every lifecycle status (incl. `bez_wyjazdu`, 2026-11-12) has its copy;
//   - the contract keys exist in both locales.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { VehicleLifecycleStatusSchema } from '@magguarantee/shared';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function leaves(node: Messages | string, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
}

function lookup(messages: Messages, key: string): unknown {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const LOCALES = ['pl', 'en'] as const;

/** Namespaces whose copy must not hard-code a threshold (§20.6). */
const THRESHOLD_FREE = ['opieka.kontrola', 'settings', 'common.table'] as const;

/** A sample of the §20.11 contract keys (all namespaces of this stage). */
const CONTRACT_KEYS = [
  'opieka.kontrola.title',
  'opieka.kontrola.strip.cellAlarmAria',
  'opieka.kontrola.metric.postoj',
  'opieka.kontrola.metricShort.porPostoj',
  'opieka.kontrola.tile.belowThreshold',
  'opieka.kontrola.tile.weekUnexplained',
  'opieka.kontrola.filters.noPlanista',
  'opieka.kontrola.filters.unknownCleared',
  'opieka.kontrola.value.km',
  'opieka.kontrola.section.ponizej.notFilled',
  'opieka.kontrola.section.porPostoj.allClear',
  'opieka.kontrola.section.countAria',
  'opieka.kontrola.col.lastReturn',
  'guarantee.board.tabKontrola',
  'guarantee.board.tabAlarmSr',
  'vehicles.filters.inRoute.0',
  'vehicles.filters.gps.0',
  'vehicles.filters.agreement.0',
  'vehicles.filters.removeChipAria',
  'nav.settings',
  'settings.kontrola.range',
  'settings.kontrola.lastChange',
  'settings.saved',
  'common.table.sortBy',
  'common.table.sortedAsc',
  'common.table.sortedDesc',
  'audit.targetTypes.AppConfig',
] as const;

describe.each(LOCALES)('%s bundle', (locale) => {
  const messages = load(locale);
  const t = createTranslator({ locale, messages: messages as AbstractIntlMessages });

  it('has every contract key', () => {
    const missing = CONTRACT_KEYS.filter((k) => typeof lookup(messages, k) !== 'string');
    expect(missing).toEqual([]);
  });

  it.each(THRESHOLD_FREE)('%s spells no threshold value (70 / 100 / 7 / 500)', (ns) => {
    const node = lookup(messages, ns) as Messages;
    const bad = leaves(node, ns).filter(([, text]) => /(?<![\d{])(70|100|7|500)(?!\d)/.test(text));
    expect(bad).toEqual([]);
  });

  it('thresholds render from ICU parameters', () => {
    const below = t('opieka.kontrola.tile.belowThreshold', { pct: 70 });
    expect(below).toContain('70');
    expect(t('opieka.kontrola.tile.belowThreshold', { pct: 85 })).toContain('85');
    expect(t('opieka.kontrola.section.ponizej.sub', { km: '450' })).toContain('450');
    expect(t('opieka.kontrola.tile.thresholdShort', { pct: 100 })).toContain('100');
  });

  it('`{days}` is a plural (an admin may set 1)', () => {
    const one = t('opieka.kontrola.metric.postoj', { days: 1 });
    const seven = t('opieka.kontrola.metric.postoj', { days: 7 });
    expect(one).not.toEqual(seven.replace('7', '1'));
    if (locale === 'pl') {
      expect(one).toBe('Postój > 1 dzień');
      expect(seven).toBe('Postój > 7 dni');
      expect(t('opieka.kontrola.section.postoj.allClear', { days: 2 })).toContain('2 dni');
    } else {
      expect(one).toBe('Idle > 1 day');
      expect(seven).toBe('Idle > 7 days');
    }
  });

  it('the `aktywna` bucket reads «Z wyjazdem» / "On a trip" (§6.3.6)', () => {
    const expected = locale === 'pl' ? 'Z wyjazdem' : 'On a trip';
    expect(t('vehicleStatus.aktywna.tile')).toBe(expected);
    expect(t('vehicleStatus.aktywna.badge')).toBe(expected);
  });

  // `tile` doubles as the plural label of the vehicles-list status filter,
  // so every status needs it — even `bez_wyjazdu`, which has no KPI tile.
  it.each(VehicleLifecycleStatusSchema.options)(
    'lifecycle status `%s` has badge / tile / tooltip',
    (status) => {
      for (const leaf of ['badge', 'tile', 'tooltip']) {
        expect(typeof lookup(messages, `vehicleStatus.${status}.${leaf}`)).toBe('string');
      }
    },
  );

  it('`bez_wyjazdu` — no idle clock before the first zjazd (2026-11-12)', () => {
    const label = locale === 'pl' ? 'Bez wyjazdu' : 'No trip yet';
    expect(t('vehicleStatus.bez_wyjazdu.badge')).toBe(label);
    expect(lookup(messages, 'opieka.card.bezWyjazdu')).toBeUndefined();
    expect(t('vehicleStatus.bez_wyjazdu.tooltip')).toBe(
      locale === 'pl'
        ? 'Nie ma jeszcze zakończonego wyjazdu — postój liczy się od pierwszego zjazdu'
        : 'No completed trip yet — idle time counts from the first return',
    );
    // The «od dodania» anchor is gone — the A4 «Ostatni zjazd» is always a date.
    expect(lookup(messages, 'opieka.kontrola.value.sinceCreated')).toBeUndefined();
  });

  it('the settings range message carries the bounds', () => {
    const text = t('settings.kontrola.range', { min: 1, max: 60 });
    expect(text).toContain('1');
    expect(text).toContain('60');
  });

  it('the sort button name', () => {
    expect(t('common.table.sortBy', { column: 'Km' })).toContain('Km');
  });

  it('the cleared-filter toast names the filters (plural)', () => {
    const one = t('opieka.kontrola.filters.unknownCleared', { count: 1, filters: 'X' });
    const two = t('opieka.kontrola.filters.unknownCleared', { count: 2, filters: 'X, Y' });
    expect(one).toContain('X');
    expect(two).toContain('X, Y');
    expect(one).not.toEqual(two.replace('X, Y', 'X'));
  });

  it('the km value carries the formatted number', () => {
    expect(t('opieka.kontrola.value.km', { km: '1 234' })).toBe('1 234 km');
  });
});
