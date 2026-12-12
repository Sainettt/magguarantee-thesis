// docs/14 §26.7 «Kierowca» (docs/41 stage 5b) — the carrier portal's driver
// row: the name as the native option read, the phone on the digit path, an
// unavailable driver disabled with its reason, the order the caller's.

import { describe, expect, it } from 'vitest';

import {
  filterSearchSelectOptions,
  isSearchSelectOptionDisabled,
  searchSelectOptionMatches,
} from '@/components/ui/searchSelectModel';

import { driverLabel, driverOption } from './driverOption';

const JAN = { id: 'd1', firstName: 'Łukasz', lastName: 'Wójcik', phone: '+48 600 100 200' };

describe('driverOption', () => {
  it('value = id; label «{firstName} {lastName}»; the phone digits are searchDigits, not shown', () => {
    const option = driverOption(JAN);
    expect(option).toEqual({
      value: 'd1',
      label: 'Łukasz Wójcik',
      searchDigits: '48600100200',
    });
    expect(driverLabel(JAN)).toBe('Łukasz Wójcik');
  });

  it('no phone (empty, null, missing) — no searchDigits', () => {
    for (const phone of ['', null, undefined, ' - ']) {
      expect(driverOption({ id: 'd', firstName: 'A', lastName: 'B', phone })).not.toHaveProperty(
        'searchDigits',
      );
    }
  });

  it('found by the name in any order and without diacritics, and by the phone digits', () => {
    const option = driverOption(JAN);
    for (const query of ['lukasz', 'wojcik lukasz', 'Łukasz W', '600 100', '600-100-200', '+48600']) {
      expect(searchSelectOptionMatches(option, query), query).toBe(true);
    }
    expect(searchSelectOptionMatches(option, '700')).toBe(false);
  });

  it('a reason disables the row (SS5); the label stays the name, the reason is searched too', () => {
    const option = driverOption(JAN, { disabledReason: 'czeka na uzupełnienie danych w myfloat' });
    expect(isSearchSelectOptionDisabled(option)).toBe(true);
    expect(option.label).toBe('Łukasz Wójcik');
    expect(searchSelectOptionMatches(option, 'czeka')).toBe(true);
    expect(driverOption(JAN, { disabledReason: undefined })).not.toHaveProperty('disabledReason');
  });

  it("the order stays the caller's (unavailable last is the picker's order)", () => {
    const options = [
      driverOption({ id: 'a', firstName: 'Anna', lastName: 'Nowak' }),
      driverOption({ id: 'b', firstName: 'Jan', lastName: 'Nowak' }, { disabledReason: 'x' }),
      driverOption({ id: 'c', firstName: 'Adam', lastName: 'Nowak' }),
    ];
    expect(filterSearchSelectOptions(options, 'nowak').map((o) => o.value)).toEqual(['a', 'b', 'c']);
  });
});
