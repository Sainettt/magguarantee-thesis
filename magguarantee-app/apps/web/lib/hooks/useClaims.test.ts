// docs/42 stage 5 — what filing a claim re-reads in the author's tab (the
// carrier has no live stream): every claim read (the list, the money tiles)
// AND every trip read — the trip leaves the claimable list (the new-claim
// picker, «Złóż wniosek» on «Start») and «Wyjazdy» shows the claim number in
// the «Wniosek» column. The watchdog is not touched by a claim.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { QueryClient, type QueryKey } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { START_IN_TRANSIT_FILTERS } from '@/lib/carrier/startInTransit';

import { CLAIMS_KEY, CLAIMS_SUMMARY_KEY, invalidateAfterClaimSubmit } from './useClaims';
import { DELEGATIONS_KEY } from './useDelegations';
import { GUARANTEE_KEY } from './useGuarantee';
import { MY_CARRIER_KEY } from './useMyCarrier';

const invalidated = (qc: QueryClient, key: QueryKey) => qc.getQueryState(key)?.isInvalidated === true;

describe('useSubmitClaim — invalidation', () => {
  const claimReads: QueryKey[] = [
    [...CLAIMS_KEY, 'infinite', { limit: 50 }],
    CLAIMS_SUMMARY_KEY,
  ];
  const tripReads: QueryKey[] = [
    [...DELEGATIONS_KEY, 'claimable'],
    [...DELEGATIONS_KEY, 'infinite', { limit: 50 }],
    [...DELEGATIONS_KEY, 'list', START_IN_TRANSIT_FILTERS],
  ];
  const untouched: QueryKey[] = [
    [...GUARANTEE_KEY, 'compliance', 'me'],
    MY_CARRIER_KEY,
  ];

  it('re-reads the claims and the trips, nothing else', async () => {
    const qc = new QueryClient();
    for (const key of [...claimReads, ...tripReads, ...untouched]) qc.setQueryData(key, { seeded: true });
    await invalidateAfterClaimSubmit(qc);
    for (const key of [...claimReads, ...tripReads]) {
      expect(invalidated(qc, key), JSON.stringify(key)).toBe(true);
    }
    for (const key of untouched) {
      expect(invalidated(qc, key), JSON.stringify(key)).toBe(false);
    }
  });

  it('the money tiles live under CLAIMS_KEY', () => {
    expect(CLAIMS_SUMMARY_KEY).toEqual(['claims', 'summary']);
  });

  it('useSubmitClaim calls it on success', () => {
    const src = readFileSync(fileURLToPath(new URL('./useClaims.ts', import.meta.url)), 'utf8');
    const hook = src.slice(src.indexOf('export function useSubmitClaim('), src.indexOf('export function useSubmitReklamacja('));
    expect(hook).toContain('void invalidateAfterClaimSubmit(qc);');
  });
});
