// docs/14 §26.7 — the «Przewoźnik» option: label fallback, second line, the
// hidden name, the NIP digit path, the «Do uzupełnienia» badge, the order.

import type { LookupCarrierDto } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import { filterSearchSelectOptions, searchSelectOptionMatches } from '@/components/ui/searchSelectModel';

import { carrierOption, carrierOptions, type CarrierOptionTexts } from './carrierOption';

const BADGE = 'PENDING-BADGE';
const TEXTS: CarrierOptionTexts = { nip: (nip) => `NIP ${nip}`, pendingBadge: BADGE };

function carrier(over: Partial<LookupCarrierDto> = {}): LookupCarrierDto {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    login: 'tpol77',
    name: 'Jan Kowalski',
    company: 'Trans-Pol Sp. z o.o.',
    nip: '1234563218',
    hasPendingMarks: false,
    ...over,
  };
}

describe('carrierOption — the two lines', () => {
  it('value = id; label = firma; second line «login · NIP …»', () => {
    const option = carrierOption(carrier(), TEXTS);
    expect(option.value).toBe('00000000-0000-4000-8000-000000000001');
    expect(option.label).toBe('Trans-Pol Sp. z o.o.');
    expect(option.description).toBe('tpol77 · NIP 1234563218');
  });

  it('label falls back firma → nazwa → login (blank counts as missing)', () => {
    expect(carrierOption(carrier({ company: null }), TEXTS).label).toBe('Jan Kowalski');
    expect(carrierOption(carrier({ company: '   ' }), TEXTS).label).toBe('Jan Kowalski');
    expect(carrierOption(carrier({ company: null, name: null }), TEXTS).label).toBe('tpol77');
    expect(carrierOption(carrier({ company: '', name: ' ' }), TEXTS).label).toBe('tpol77');
  });

  it('no NIP — the login alone, no digit path', () => {
    const option = carrierOption(carrier({ nip: ' ' }), TEXTS);
    expect(option.description).toBe('tpol77');
    expect(option.searchDigits).toBeUndefined();
  });

  it('the NIP is the digit path, as stored', () => {
    expect(carrierOption(carrier(), TEXTS).searchDigits).toBe('1234563218');
    expect(carrierOption(carrier({ nip: 'DE123456789' }), TEXTS).searchDigits).toBe('DE123456789');
  });

  it('keywords = the nazwa only when it is not the label', () => {
    expect(carrierOption(carrier(), TEXTS).keywords).toEqual(['Jan Kowalski']);
    expect(carrierOption(carrier({ company: null }), TEXTS).keywords).toBeUndefined();
    expect(carrierOption(carrier({ name: null }), TEXTS).keywords).toBeUndefined();
    expect(carrierOption(carrier({ name: '  ' }), TEXTS).keywords).toBeUndefined();
  });

  it('the static badge only for a carrier with marks (own or the fleet\'s)', () => {
    expect(carrierOption(carrier({ hasPendingMarks: true }), TEXTS).badge).toBe(BADGE);
    expect(carrierOption(carrier(), TEXTS)).not.toHaveProperty('badge');
  });

  it('never pinned, never disabled, no group', () => {
    const option = carrierOption(carrier({ hasPendingMarks: true }), TEXTS);
    expect(option.pinned).toBeUndefined();
    expect(option.disabledReason).toBeUndefined();
    expect(option.group).toBeUndefined();
  });
});

describe('carrierOption — what the search finds (§26.13)', () => {
  const option = carrierOption(carrier(), TEXTS);

  it.each([
    ['the firma, glued', 'transpolsp'],
    ['the firma, words in any order', 'sp trans'],
    ['the login', 'tpol7'],
    ['the hidden nazwa', 'kowalski jan'],
    ['the NIP as typed', 'PL 123-456-32-18'],
    ['part of the NIP', '45632'],
    ['the word NIP of the second line', 'nip 1234'],
  ])('%s — «%s»', (_name, query) => {
    expect(searchSelectOptionMatches(option, query)).toBe(true);
  });

  it('not the badge text, not a foreign NIP', () => {
    const marked = carrierOption(carrier({ hasPendingMarks: true }), TEXTS);
    expect(searchSelectOptionMatches(marked, 'pending')).toBe(false);
    expect(searchSelectOptionMatches(option, '999')).toBe(false);
  });

  it('a foreign NIP with letters: by the text, and by its digits', () => {
    const foreign = carrierOption(carrier({ nip: 'DE123456789' }), TEXTS);
    expect(searchSelectOptionMatches(foreign, 'de1234')).toBe(true);
    expect(searchSelectOptionMatches(foreign, '3456789')).toBe(true);
  });
});

describe('carrierOptions', () => {
  it('keeps the api order — no sorting, also when filtered', () => {
    const list = [
      carrier({ id: 'c', login: 'zeta', company: 'Żuraw', nip: '3' }),
      carrier({ id: 'a', login: 'alfa', company: 'Alfa Trans', nip: '1' }),
      carrier({ id: 'b', login: 'beta', company: 'Beta Trans', nip: '2' }),
    ];
    const options = carrierOptions(list, TEXTS);
    expect(options.map((o) => o.value)).toEqual(['c', 'a', 'b']);
    expect(filterSearchSelectOptions(options, 'trans').map((o) => o.value)).toEqual(['a', 'b']);
  });

  it('an empty list → no options', () => {
    expect(carrierOptions([], TEXTS)).toEqual([]);
  });
});
