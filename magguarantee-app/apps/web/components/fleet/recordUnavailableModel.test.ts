// docs/14 §19.13.3 — the carrier's «Czeka na uzupełnienie danych w myfloat»
// badge shows on an ACTIVE record holding a mark; never on an inactive one.

import { describe, expect, it } from 'vitest';

import { showsRecordUnavailable } from './recordUnavailableModel';

describe('showsRecordUnavailable', () => {
  it('active + departureBlocked → the badge', () => {
    expect(showsRecordUnavailable({ active: true, departureBlocked: true })).toBe(true);
  });

  it('an inactive record (absent from /fleet/my) or one without marks → no badge', () => {
    expect(showsRecordUnavailable({ active: false, departureBlocked: true })).toBe(false);
    expect(showsRecordUnavailable({ active: true, departureBlocked: false })).toBe(false);
    expect(showsRecordUnavailable({ active: false, departureBlocked: false })).toBe(false);
  });
});
