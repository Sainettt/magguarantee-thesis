// docs/14 §19.13.4 (docs/37 decisions 7, 14) — the «Moja opieka» card's
// marker vs chip, the sidebar counter and the `?tab=pending` landing tab.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { CarrierAttentionReason } from '@magguarantee/shared';

import {
  PENDING_TAB_PARAM,
  opiekaAttentionCount,
  opiekunCarrierAttention,
  pendingFleetHref,
  pendingFleetTab,
} from './opiekunAttentionModel';

describe('opiekunCarrierAttention — marker for blocking reasons, chip for the fleet', () => {
  it('only pendingFleet → the chip, no marker (BR8, BR9)', () => {
    expect(opiekunCarrierAttention(['pendingFleet'])).toEqual({ blocking: [], fleetChip: true });
  });

  it('a blocking reason → the marker without pendingFleet in it', () => {
    expect(opiekunCarrierAttention(['pendingData'])).toEqual({
      blocking: ['pendingData'],
      fleetChip: false,
    });
    expect(opiekunCarrierAttention(['incompleteFleet', 'pendingData'])).toEqual({
      blocking: ['incompleteFleet', 'pendingData'],
      fleetChip: false,
    });
  });

  it('both kinds → marker AND chip; the api order of the blocking ones kept', () => {
    expect(opiekunCarrierAttention(['incompleteFleet', 'pendingData', 'pendingFleet'])).toEqual({
      blocking: ['incompleteFleet', 'pendingData'],
      fleetChip: true,
    });
    expect(opiekunCarrierAttention(['pendingFleet', 'pendingData'])).toEqual({
      blocking: ['pendingData'],
      fleetChip: true,
    });
  });

  it('nothing / missing → neither', () => {
    for (const reasons of [[], undefined, null]) {
      expect(opiekunCarrierAttention(reasons)).toEqual({ blocking: [], fleetChip: false });
    }
  });

  it('an unknown (newer) reason counts as blocking — never hidden', () => {
    const reasons = ['somethingNew'] as unknown as CarrierAttentionReason[];
    expect(opiekunCarrierAttention(reasons).blocking).toEqual(['somethingNew']);
  });
});

describe('opiekaAttentionCount — the sidebar pill counts ANY reason (decision 14, BR10)', () => {
  it('a carrier with only pendingFleet counts', () => {
    expect(
      opiekaAttentionCount([
        { attentionReasons: ['pendingFleet'] },
        { attentionReasons: ['pendingData'] },
        { attentionReasons: ['incompleteFleet', 'pendingFleet'] },
        { attentionReasons: [] },
        {},
        { attentionReasons: null },
      ]),
    ).toBe(3);
    expect(opiekaAttentionCount([])).toBe(0);
  });
});

describe('pendingFleetTab — `?tab=pending` lands on the first tab with marks', () => {
  it('Ciągniki → Naczepy → Kierowcy', () => {
    expect(pendingFleetTab({ vehicles: 1, trailers: 2, drivers: 3 })).toBe('vehicles');
    expect(pendingFleetTab({ vehicles: 0, trailers: 2, drivers: 3 })).toBe('trailers');
    expect(pendingFleetTab({ vehicles: 0, trailers: 0, drivers: 1 })).toBe('drivers');
  });

  it('none with marks, or the DTO not there yet → «Auta»', () => {
    expect(pendingFleetTab({ vehicles: 0, trailers: 0, drivers: 0 })).toBe('vehicles');
    expect(pendingFleetTab(undefined)).toBe('vehicles');
    expect(pendingFleetTab(null)).toBe('vehicles');
  });

  it('the chip links to the opiekun carrier page with ?tab=pending (login encoded)', () => {
    expect(PENDING_TAB_PARAM).toBe('pending');
    expect(pendingFleetHref('trans-pol')).toBe('/employee/opieka/carriers/trans-pol?tab=pending');
    expect(pendingFleetHref('a b/c')).toBe('/employee/opieka/carriers/a%20b%2Fc?tab=pending');
  });
});

// ─── Copy (real bundles) ─────────────────────────────────────────────────────

function translator(locale: 'pl' | 'en') {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  });
}

describe.each([
  ['pl', 'Braki we flocie', 'Braki danych'],
  ['en', 'Gaps in the fleet', 'Missing data'],
] as const)('%s — the card copy (§19.13.6)', (locale, chip, pendingData) => {
  const t = translator(locale);

  it('every reason has its label (no missing-message fallback)', () => {
    const reasons: CarrierAttentionReason[] = ['incompleteFleet', 'pendingData', 'pendingFleet'];
    for (const r of reasons) expect(t(`opieka.attention.reason.${r}`)).not.toBe('');
    expect(t('opieka.attention.reason.pendingFleet')).toBe(chip);
    // The label of `pendingData` stays — only its meaning narrowed.
    expect(t('opieka.attention.reason.pendingData')).toBe(pendingData);
  });

  it('the chip`s accessible name STARTS with its visible text and names the carrier', () => {
    const aria = t('opieka.attention.pendingFleetAria', { firma: 'Trans-Pol' });
    expect(aria.startsWith(chip)).toBe(true);
    expect(aria).toContain('Trans-Pol');
    expect(t('opieka.attention.pendingFleetTitle').length).toBeGreaterThan(20);
  });
});
