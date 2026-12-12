import { describe, expect, it } from 'vitest';

import { canReadMyCarrier } from './myCarrier';
import { effectivePermissionsFor, permissionsFor } from './permissions';

const CARRIER_ID = '00000000-0000-4000-8000-000000000001';

describe('canReadMyCarrier — the gate of `GET /carriers/me`', () => {
  it('a carrier with his company and the role right → yes', () => {
    expect(
      canReadMyCarrier({
        role: 'przewoznik',
        permissions: permissionsFor('przewoznik'),
        carrierId: CARRIER_ID,
      }),
    ).toBe(true);
    // An api that predates B4 sends no list — the role catalog stands in.
    expect(canReadMyCarrier({ role: 'przewoznik', carrierId: CARRIER_ID })).toBe(true);
  });

  it('an admin previewing the carrier shell → no (the api answers 403)', () => {
    expect(
      canReadMyCarrier({ role: 'admin', permissions: permissionsFor('admin'), carrierId: null }),
    ).toBe(false);
    expect(
      canReadMyCarrier({ role: 'admin', permissions: permissionsFor('admin'), carrierId: CARRIER_ID }),
    ).toBe(false);
  });

  it('no own company, a revoked right, or nobody → no', () => {
    expect(canReadMyCarrier({ role: 'przewoznik', permissions: permissionsFor('przewoznik') })).toBe(
      false,
    );
    expect(
      canReadMyCarrier({
        role: 'przewoznik',
        permissions: effectivePermissionsFor('przewoznik', false, [], ['carriers.read_own']),
        carrierId: CARRIER_ID,
      }),
    ).toBe(false);
    expect(canReadMyCarrier(null)).toBe(false);
    expect(canReadMyCarrier(undefined)).toBe(false);
  });
});
