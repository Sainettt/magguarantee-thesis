import { describe, expect, it } from 'vitest';
import {
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  VEHICLE_NOT_GUARANTEED,
} from '@magguarantee/shared';

import {
  delegationClaimCellState,
  isCarrierBlocked,
  newClaimForDelegationHref,
  type DelegationClaimFacts,
} from './delegationClaimCell';

const CLAIM_ID = '99999999-9999-4999-8999-999999999999';
const returned: DelegationClaimFacts = {
  status: 'zjechal',
  claimId: null,
  claimNrZgl: null,
  claimIneligibleReason: null,
};

describe('delegationClaimCellState — the «Wniosek» column (§27.6)', () => {
  it('a filed claim shows its number on any status, blocked or not', () => {
    const filed = { ...returned, claimId: CLAIM_ID, claimNrZgl: 'GWA/001/09/26' };
    expect(delegationClaimCellState(filed, false)).toEqual({ kind: 'claim', nrZgl: 'GWA/001/09/26' });
    expect(delegationClaimCellState(filed, true)).toEqual({ kind: 'claim', nrZgl: 'GWA/001/09/26' });
    expect(delegationClaimCellState({ ...filed, status: 'w_trasie' }, false)).toEqual({
      kind: 'claim',
      nrZgl: 'GWA/001/09/26',
    });
  });

  it('a returned trip without a claim, covered → «Złóż wniosek»', () => {
    expect(delegationClaimCellState(returned, false)).toEqual({ kind: 'file' });
    // An api without the key (older response) counts as covered — the form's 422 still guards.
    expect(delegationClaimCellState({ ...returned, claimIneligibleReason: undefined }, false)).toEqual({
      kind: 'file',
    });
  });

  it('not covered → «Bez gwarancji» with the api’s first gate', () => {
    for (const reason of [
      VEHICLE_NOT_GUARANTEED,
      DELEGATION_NO_GPS_AT_DEPARTURE,
      DELEGATION_LATE_NOTICE,
    ] as const) {
      expect(delegationClaimCellState({ ...returned, claimIneligibleReason: reason }, false)).toEqual({
        kind: 'noGuarantee',
        reason,
      });
    }
  });

  it('the carrier’s data waits for myfloat → the block line instead of the button', () => {
    expect(delegationClaimCellState(returned, true)).toEqual({ kind: 'blocked' });
  });

  it('«Bez gwarancji» wins over the block (it stays after the data is filled in)', () => {
    expect(
      delegationClaimCellState({ ...returned, claimIneligibleReason: VEHICLE_NOT_GUARANTEED }, true),
    ).toEqual({ kind: 'noGuarantee', reason: VEHICLE_NOT_GUARANTEED });
  });

  it('every other status → «—»', () => {
    for (const status of ['zgloszony', 'gotowy', 'w_trasie', 'anulowany'] as const) {
      expect(delegationClaimCellState({ ...returned, status }, false)).toEqual({ kind: 'none' });
      expect(delegationClaimCellState({ ...returned, status }, true)).toEqual({ kind: 'none' });
    }
  });

  it('a claim id without its number (never sent today) → «—», not a dead link', () => {
    expect(delegationClaimCellState({ ...returned, claimId: CLAIM_ID }, false)).toEqual({ kind: 'none' });
    expect(
      delegationClaimCellState({ ...returned, claimId: CLAIM_ID, claimNrZgl: '  ' }, false),
    ).toEqual({ kind: 'none' });
  });
});

describe('helpers', () => {
  it('«Złóż wniosek» href', () => {
    expect(newClaimForDelegationHref('33333333-3333-4333-8333-333333333333')).toBe(
      '/carrier/claims/new?delegation=33333333-3333-4333-8333-333333333333',
    );
  });

  it('blocked = own pending fields; unknown (loading, admin preview) = not blocked', () => {
    expect(isCarrierBlocked({ pendingFields: ['nip'] })).toBe(true);
    expect(isCarrierBlocked({ pendingFields: [] })).toBe(false);
    expect(isCarrierBlocked(undefined)).toBe(false);
    expect(isCarrierBlocked(null)).toBe(false);
  });
});
