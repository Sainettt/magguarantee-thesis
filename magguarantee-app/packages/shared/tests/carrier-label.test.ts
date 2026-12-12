// The «Przewoźnik» picker (docs/41 §4.3, docs/14 §26.7): the label firma →
// nazwa → login, its Polish sort order, and the `/lookups/carriers` row.

import { describe, expect, it } from 'vitest';

import { carrierDisplayLabel, compareCarriersByLabel } from '../src/domain/carrier-label';
import {
  LOOKUP_CARRIERS_SEARCH_LIMIT,
  LookupCarrierSchema,
  type LookupCarrierDto,
} from '../src/schemas/lookups';
import * as barrel from '../src';

function c(login: string, name: string | null, company: string | null) {
  return { login, name, company };
}

describe('carrierDisplayLabel', () => {
  it('firma first', () => {
    expect(carrierDisplayLabel(c('transpol', 'Jan Kowalski', 'TRANS-POL Sp. z o.o.'))).toBe(
      'TRANS-POL Sp. z o.o.',
    );
  });

  it('no firma → nazwa; neither → login', () => {
    expect(carrierDisplayLabel(c('transpol', 'Jan Kowalski', null))).toBe('Jan Kowalski');
    expect(carrierDisplayLabel(c('transpol', null, null))).toBe('transpol');
  });

  it('a blank firma / nazwa counts as missing; the chosen text is trimmed', () => {
    expect(carrierDisplayLabel(c('transpol', '  ', ''))).toBe('transpol');
    expect(carrierDisplayLabel(c('transpol', ' Jan ', '   '))).toBe('Jan');
  });
});

describe('compareCarriersByLabel', () => {
  const sortLabels = (rows: ReturnType<typeof c>[]) =>
    [...rows].sort(compareCarriersByLabel).map(carrierDisplayLabel);

  it('Polish alphabet: Ł after L, Ś after S, Ż after Z', () => {
    expect(
      sortLabels([
        c('a', null, 'Żuraw'),
        c('b', null, 'Świt'),
        c('c', null, 'Łoś'),
        c('d', null, 'Zet'),
        c('e', null, 'Sowa'),
        c('f', null, 'Lis'),
        c('g', null, 'Mak'),
      ]),
    ).toEqual(['Lis', 'Łoś', 'Mak', 'Sowa', 'Świt', 'Zet', 'Żuraw']);
  });

  it('case does not matter', () => {
    expect(sortLabels([c('a', null, 'beta'), c('b', null, 'Alfa'), c('c', null, 'GAMMA')])).toEqual([
      'Alfa',
      'beta',
      'GAMMA',
    ]);
  });

  it('sorts by the label (company ?? name ?? login), not by any one field', () => {
    expect(
      sortLabels([c('aaa', null, 'Zet'), c('zzz', 'Alfa', null), c('mmm', null, null)]),
    ).toEqual(['Alfa', 'mmm', 'Zet']);
  });

  it('equal labels → login decides', () => {
    const rows = [c('trans2', null, 'TRANS'), c('trans1', null, 'Trans')];
    expect([...rows].sort(compareCarriersByLabel).map((r) => r.login)).toEqual(['trans1', 'trans2']);
    expect(compareCarriersByLabel(rows[0]!, rows[0]!)).toBe(0);
  });

  it('is on the barrel', () => {
    expect(barrel.compareCarriersByLabel).toBe(compareCarriersByLabel);
    expect(barrel.carrierDisplayLabel).toBe(carrierDisplayLabel);
  });
});

describe('LookupCarrierSchema — /lookups/carriers row', () => {
  const row: LookupCarrierDto = {
    id: '11111111-1111-4111-8111-111111111111',
    login: 'transpol',
    name: 'Jan Kowalski',
    company: null,
    nip: '1234563218',
    hasPendingMarks: true,
  };

  it('parses { id, login, name, company, nip, hasPendingMarks }', () => {
    expect(LookupCarrierSchema.parse(row)).toEqual(row);
  });

  it('the pending flag is required (no silent default)', () => {
    const { hasPendingMarks: _omit, ...rest } = row;
    expect(LookupCarrierSchema.safeParse(rest).success).toBe(false);
  });

  it('the q cap stays 100', () => {
    expect(LOOKUP_CARRIERS_SEARCH_LIMIT).toBe(100);
  });
});
