// docs/14 §26.7 — the «Ciągnik» / «Naczepa» options: the §21 label (plate
// first), the rich line and the carrier from the caller, the numbers found
// with and without spaces, the order.

import { describe, expect, it } from 'vitest';

import {
  filterSearchSelectOptions,
  isSearchSelectOptionDisabled,
  searchSelectOptionMatches,
} from '@/components/ui/searchSelectModel';

import { trailerOption, vehicleOption, vehicleSearchKeywords } from './vehicleOption';

const V1 = { id: 'v1', plateNumber: 'GDA 12345', sideNumber: '117' };

describe('vehicleOption — label, render, description', () => {
  it('value = id; label = formatVehicleLabel (plate · side)', () => {
    const option = vehicleOption(V1);
    expect(option.value).toBe('v1');
    expect(option.label).toBe('GDA 12345 · 117');
    expect(option).not.toHaveProperty('render');
    expect(option).not.toHaveProperty('description');
  });

  it('no side number (null, blank) — the plate alone', () => {
    for (const sideNumber of [null, undefined, '   ']) {
      expect(vehicleOption({ id: 'v', plateNumber: 'WGM1234', sideNumber }).label).toBe('WGM1234');
    }
  });

  it('the rich line and the carrier come from the caller; a blank carrier is dropped', () => {
    const render = 'RICH-LINE';
    const option = vehicleOption(V1, { render, description: 'Trans-Pol' });
    expect(option.render).toBe(render);
    expect(option.description).toBe('Trans-Pol');
    expect(vehicleOption(V1, { description: '  ' })).not.toHaveProperty('description');
  });
});

describe('vehicleOption — search (§26.7)', () => {
  it('keywords: the plate and the side number without spaces, each once', () => {
    expect(vehicleSearchKeywords(V1)).toEqual(['GDA12345', '117']);
    expect(vehicleSearchKeywords({ plateNumber: 'WGM1234', sideNumber: ' 1 17 ' })).toEqual(['WGM1234', '117']);
    expect(vehicleSearchKeywords({ plateNumber: 'X1', sideNumber: 'X1' })).toEqual(['X1']);
    expect(vehicleSearchKeywords({ plateNumber: 'X1', sideNumber: null })).toEqual(['X1']);
  });

  it('found by the plate with or without spaces, by the side number, by the carrier', () => {
    const option = vehicleOption(V1, { description: 'Trans-Pol' });
    for (const query of ['gda123', 'GDA 12345', 'gda12345', '117', 'transpol', 'trans pol']) {
      expect(searchSelectOptionMatches(option, query), query).toBe(true);
    }
    expect(searchSelectOptionMatches(option, 'WGM')).toBe(false);
  });

  it('the order stays the caller\'s', () => {
    const options = [
      vehicleOption({ id: 'a', plateNumber: 'GDA 2', sideNumber: '20' }),
      vehicleOption({ id: 'b', plateNumber: 'WGM 1', sideNumber: null }),
      vehicleOption({ id: 'c', plateNumber: 'GDA 1', sideNumber: '10' }),
    ];
    expect(filterSearchSelectOptions(options, 'gda').map((o) => o.value)).toEqual(['a', 'c']);
  });
});

describe('trailerOption', () => {
  it('the plate is the label; with spaces it is found without them', () => {
    const option = trailerOption({ id: 't1', plateNumber: 'GD 7788A' });
    expect(option).toEqual({ value: 't1', label: 'GD 7788A', keywords: ['GD7788A'] });
    expect(searchSelectOptionMatches(option, 'gd7788')).toBe(true);
  });

  it('no spaces — no keyword (the label already says it)', () => {
    expect(trailerOption({ id: 't2', plateNumber: 'WGM5555' })).toEqual({ value: 't2', label: 'WGM5555' });
  });
});

// docs/41 stage 5b — the carrier portal: an unavailable record of the new
// wyjazd (SS5), an inactive tractor of the claims filter, the trailer type.
describe('stage 5b extras — disabledReason, badge, the trailer type', () => {
  it('a reason disables the row and is its second line; no reason — no key at all', () => {
    const blocked = vehicleOption(V1, { disabledReason: 'czeka na przypisanie' });
    expect(blocked.disabledReason).toBe('czeka na przypisanie');
    expect(isSearchSelectOptionDisabled(blocked)).toBe(true);
    // The label stays the plain §21 label — the reason is not glued to it.
    expect(blocked.label).toBe('GDA 12345 · 117');
    const free = vehicleOption(V1, { disabledReason: undefined });
    expect(free).not.toHaveProperty('disabledReason');
    expect(isSearchSelectOptionDisabled(free)).toBe(false);
  });

  it('a disabled tractor is still found — by its number and by its reason', () => {
    const option = vehicleOption(V1, { disabledReason: 'czeka na uzupełnienie danych w myfloat' });
    for (const query of ['gda12345', '117', 'uzupelnienie']) {
      expect(searchSelectOptionMatches(option, query), query).toBe(true);
    }
  });

  it('the badge comes from the caller and is never searched', () => {
    const option = vehicleOption(V1, { badge: 'NIEAKTYWNY' });
    expect(option.badge).toBe('NIEAKTYWNY');
    expect(searchSelectOptionMatches(option, 'nieaktywny')).toBe(false);
    expect(vehicleOption(V1, { badge: undefined })).not.toHaveProperty('badge');
  });

  it('the trailer: «{plate} ({type})» as the portal read; blank / no type — the plate', () => {
    const option = trailerOption({ id: 't1', plateNumber: 'GD 7788A' }, { typeName: 'MEGA' });
    expect(option).toEqual({ value: 't1', label: 'GD 7788A (MEGA)', keywords: ['GD7788A'] });
    for (const query of ['gd7788', 'mega', 'GD 7788A']) {
      expect(searchSelectOptionMatches(option, query), query).toBe(true);
    }
    for (const typeName of [null, undefined, '  ']) {
      expect(trailerOption({ id: 't2', plateNumber: 'WGM5555' }, { typeName }).label).toBe('WGM5555');
    }
  });

  it('a trailer with a reason: disabled, the label unchanged', () => {
    const option = trailerOption(
      { id: 't3', plateNumber: 'WGM5555' },
      { typeName: 'STD', disabledReason: 'czeka na uzupełnienie danych w myfloat' },
    );
    expect(option).toEqual({
      value: 't3',
      label: 'WGM5555 (STD)',
      disabledReason: 'czeka na uzupełnienie danych w myfloat',
    });
  });
});
