import { describe, expect, it } from 'vitest';

import { joinDescribedBy } from './describedBy';

describe('joinDescribedBy', () => {
  it('joins the given ids in order, the error first as passed', () => {
    expect(joinDescribedBy('x-error', 'x-pending', 'warn')).toBe('x-error x-pending warn');
  });

  it('skips missing / blank ids; nothing left → undefined', () => {
    expect(joinDescribedBy(undefined, 'x-pending', null, false, ' ')).toBe('x-pending');
    expect(joinDescribedBy(undefined, null, false, '')).toBeUndefined();
    expect(joinDescribedBy()).toBeUndefined();
  });
});
