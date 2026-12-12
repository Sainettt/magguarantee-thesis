// docs/14 §24.6 / §24.13 — `browserNotifications.*`: the PL and EN key sets
// match, and the UI never says «push», «subskrypcja», «service worker» or
// «VAPID» — the one exception is `errors.brave`, a verbatim quote of Brave's
// own setting.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

const MESSAGES = resolve(dirname(fileURLToPath(import.meta.url)), '../../messages');

function load(locale: 'pl' | 'en'): Record<string, unknown> {
  const all = JSON.parse(readFileSync(resolve(MESSAGES, `${locale}.json`), 'utf8')) as Record<string, unknown>;
  return all.browserNotifications as Record<string, unknown>;
}

function flatten(value: unknown, prefix = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[prefix, value]];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
    flatten(v, prefix ? `${prefix}.${k}` : k),
  );
}

const pl = flatten(load('pl'));
const en = flatten(load('en'));

describe('browserNotifications messages', () => {
  it('PL and EN carry the same keys', () => {
    expect(en.map(([k]) => k).sort()).toEqual(pl.map(([k]) => k).sort());
    expect(pl.length).toBe(49);
  });

  it.each([
    ['pl', pl],
    ['en', en],
  ] as const)('%s: no technical words in the UI (except errors.brave)', (_locale, entries) => {
    for (const [key, text] of entries) {
      if (key === 'errors.brave') continue;
      expect(text, key).not.toMatch(/push|subskrypc|subscription|service worker|vapid/i);
    }
  });

  it.each([
    ['pl', 'on', 'Powiadomienia w przeglądarce: włączone'],
    ['pl', 'off', 'Powiadomienia w przeglądarce: wyłączone'],
    ['pl', 'blocked', 'Powiadomienia w przeglądarce: zablokowane'],
    ['pl', 'unsupported', 'Powiadomienia w przeglądarce: niedostępne'],
    ['en', 'on', 'Browser notifications: on'],
    ['en', 'unsupported', 'Browser notifications: unavailable'],
  ] as const)('%s pill label for %s', (locale, status, expected) => {
    const t = translator(locale);
    expect(t('trigger.label', { status })).toBe(expected);
  });

  it('on.scope names the account', () => {
    expect(translator('pl')('on.scope', { name: 'Anna Nowak' })).toMatch(/^Dla konta Anna Nowak w tej/);
    expect(translator('en')('on.scope', { name: 'Anna Nowak' })).toMatch(/^For Anna Nowak in this/);
  });
});

function translator(locale: 'pl' | 'en') {
  const messages = JSON.parse(readFileSync(resolve(MESSAGES, `${locale}.json`), 'utf8')) as AbstractIntlMessages;
  return createTranslator({ locale, messages, namespace: 'browserNotifications' });
}
