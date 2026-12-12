import { describe, expect, it } from 'vitest';
import { LIDER_ROLES, RoleSchema, type Role } from '@magguarantee/shared';

import { liderCreateValue, liderPatchValue } from './liderFlag';

const LIDER: readonly Role[] = LIDER_ROLES;
const NON_LIDER: readonly Role[] = RoleSchema.options.filter((r) => !LIDER.includes(r));

describe('liderPatchValue', () => {
  it.each(LIDER)('%s: sends only a change', (role) => {
    expect(liderPatchValue(role, true, true)).toBeUndefined();
    expect(liderPatchValue(role, false, false)).toBeUndefined();
    expect(liderPatchValue(role, true, false)).toBe(true);
    // Also the reset after leader role → another leader role.
    expect(liderPatchValue(role, false, true)).toBe(false);
  });

  it.each(NON_LIDER)('%s: a stored flag is cleared, whatever the form holds', (role) => {
    expect(liderPatchValue(role, false, true)).toBe(false);
    expect(liderPatchValue(role, true, true)).toBe(false);
    expect(liderPatchValue(role, true, false)).toBeUndefined();
    expect(liderPatchValue(role, false, false)).toBeUndefined();
  });
});

describe('liderCreateValue', () => {
  it('uses the ticked value only on a leader role', () => {
    for (const role of LIDER) {
      expect(liderCreateValue(role, true)).toBe(true);
      expect(liderCreateValue(role, false)).toBe(false);
    }
    for (const role of NON_LIDER) expect(liderCreateValue(role, true)).toBe(false);
  });
});
