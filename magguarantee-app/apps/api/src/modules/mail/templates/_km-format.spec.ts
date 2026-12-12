// Polish km figure of the mails (docs/34 decisions 3, 10): decimal comma,
// whole numbers without «,0», Polish digit grouping (NBSP) for big values.

import { formatKmPl, formatKmPlWithUnit } from './_km-format';

describe('formatKmPl', () => {
  it.each([
    [632.7, '632,7'],
    [312, '312'],
    [0, '0'],
    [0.1, '0,1'],
    [800.0, '800'],
    [1_234.5, '1234,5'], // pl: no grouping below 10 000
    [12_345.6, '12 345,6'],
    [999_999.9, '999 999,9'],
  ])('%d → «%s»', (km, text) => {
    expect(formatKmPl(km)).toBe(text);
  });

  it('a computed sum prints on one decimal (0.1 + 0.2 → «0,3»)', () => {
    expect(formatKmPl(0.1 + 0.2)).toBe('0,3');
  });

  it('a non-finite value prints a dash', () => {
    expect(formatKmPl(Number.NaN)).toBe('—');
  });

  it('with the unit', () => {
    expect(formatKmPlWithUnit(632.7)).toBe('632,7 km');
    expect(formatKmPlWithUnit(0)).toBe('0 km');
  });
});
