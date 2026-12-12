import { describe, expect, it } from 'vitest';

import { collapseMembers } from './collapseMembers';

const people = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);

describe('collapseMembers (docs/14 §7.9.14)', () => {
  it('collapseAfter=5: up to six people show in full', () => {
    for (const n of [0, 1, 5, 6]) {
      expect(collapseMembers(people(n), 5)).toEqual({
        visible: people(n),
        hiddenCount: 0,
      });
    }
  });

  it('collapseAfter=5: seven or more show five and «+N»', () => {
    expect(collapseMembers(people(7), 5)).toEqual({
      visible: people(5),
      hiddenCount: 2,
    });
    expect(collapseMembers(people(12), 5)).toEqual({
      visible: people(5),
      hiddenCount: 7,
    });
  });

  it('never hides exactly one member («+1»)', () => {
    for (let after = 1; after <= 8; after++) {
      for (let n = 0; n <= 20; n++) {
        expect(collapseMembers(people(n), after).hiddenCount).not.toBe(1);
      }
    }
  });

  it('visible + hidden always add up to the roster, order kept', () => {
    const roster = people(9);
    const { visible, hiddenCount } = collapseMembers(roster, 3);
    expect(visible).toEqual(['p1', 'p2', 'p3']);
    expect(visible.length + hiddenCount).toBe(roster.length);
  });

  it('no collapseAfter, or a value below 1 / not finite → no collapse', () => {
    for (const after of [undefined, 0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(collapseMembers(people(10), after)).toEqual({
        visible: people(10),
        hiddenCount: 0,
      });
    }
  });

  it('a fractional collapseAfter is floored', () => {
    expect(collapseMembers(people(7), 5.9)).toEqual({
      visible: people(5),
      hiddenCount: 2,
    });
  });
});
