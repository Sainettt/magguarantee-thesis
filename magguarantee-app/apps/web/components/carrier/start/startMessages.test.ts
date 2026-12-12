// docs/14 §27.16 (docs/42 stage 5) — the «Start» texts: a key in both bundles
// for every item kind and action the model can produce (the blocks map them
// 1:1), the money tiles and «Twój opiekun», and the new `docsExpired` (§27.24).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { START_ATTENTION_ORDER } from '@/lib/carrier/startAttention';

type Messages = { [key: string]: string | Messages };

const load = (locale: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../../../messages/${locale}.json`, import.meta.url)), 'utf8'),
  ) as Messages;

const lookup = (messages: Messages, path: string): unknown =>
  path.split('.').reduce<unknown>(
    (node, key) => (node && typeof node === 'object' ? (node as Messages)[key] : undefined),
    messages,
  );

const KEYS = [
  'carrier.start.title',
  'carrier.start.attention.title',
  'carrier.start.attention.empty',
  ...START_ATTENTION_ORDER.map((kind) => `carrier.start.attention.${kind}`),
  'carrier.start.attention.reportTrip',
  'carrier.start.attention.fileClaim',
  'carrier.start.attention.view',
  'carrier.start.attention.more',
  'carrier.start.inTransit.title',
  'carrier.start.inTransit.meta',
  'carrier.start.inTransit.empty',
  'carrier.start.inTransit.all',
  'carrier.start.claims.title',
  'carrier.start.claims.all',
  'carrier.start.preview.title',
  'carrier.start.preview.message',
  'carrier.claims.summary.awaitingDecision',
  'carrier.claims.summary.awaitingDecisionTitle',
  'carrier.claims.summary.awaitingAuthorisation',
  'carrier.claims.summary.acceptedMonth',
  'carrier.claims.summary.acceptedMonthTitle',
  'carrier.claims.summary.count',
  'carrier.opiekun.title',
  'carrier.opiekun.writeEmail',
  'carrier.opiekun.mailSubject',
];

describe('«Start» texts (§27.16)', () => {
  it.each(['pl', 'en'] as const)('%s: every key the Start blocks read', (locale) => {
    const messages = load(locale);
    for (const key of KEYS) {
      const value = lookup(messages, key);
      expect(typeof value, `${locale} ${key}`).toBe('string');
      expect((value as string).trim(), `${locale} ${key}`).not.toBe('');
    }
  });

  it('the placeholders the blocks pass', () => {
    for (const locale of ['pl', 'en']) {
      const m = load(locale);
      for (const kind of ['violated', 'dueSoon', 'returnOverdue']) {
        expect(lookup(m, `carrier.start.attention.${kind}`)).toMatch(/\{vehicle\}.*\{date\}/);
      }
      expect(lookup(m, 'carrier.start.attention.claimable')).toMatch(/\{vehicle\}.*\{from\}.*\{to\}/);
      for (const kind of ['fleetPending', 'docsExpiring', 'docsExpired']) {
        expect(lookup(m, `carrier.start.attention.${kind}`)).toContain('{count, plural,');
      }
      expect(lookup(m, 'carrier.start.inTransit.meta')).toMatch(/\{date\}.*\{planned\}/);
      expect(lookup(m, 'carrier.start.inTransit.all')).toContain('{count}');
      expect(lookup(m, 'carrier.claims.summary.acceptedMonth')).toContain('{month}');
      expect(lookup(m, 'carrier.opiekun.mailSubject')).toBe('MAGGuarantee — {company}');
    }
  });

  it('docsExpired — the already expired documents (not «wygasa wkrótce»)', () => {
    expect(lookup(load('pl'), 'carrier.start.attention.docsExpired')).toBe(
      '{count, plural, one {# dokument wygasł} few {# dokumenty wygasły} many {# dokumentów wygasło} other {# dokumentu wygasło}}',
    );
    expect(lookup(load('en'), 'carrier.start.attention.docsExpired')).toBe(
      '{count, plural, one {# document has expired} other {# documents have expired}}',
    );
  });

  it('PL / EN titles', () => {
    expect(lookup(load('pl'), 'carrier.start.title')).toBe('Start');
    expect(lookup(load('en'), 'carrier.start.title')).toBe('Home');
    expect(lookup(load('pl'), 'carrier.start.attention.title')).toBe('Wymaga uwagi');
    expect(lookup(load('en'), 'carrier.opiekun.title')).toBe('Your account manager');
  });
});
