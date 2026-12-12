// docs/14 §7.9.23 C — what a removal does to the TanStack cache: the journal of
// the vehicle is the RESPONSE (written by the mutation) and is not re-read — a
// lider would get a 403 for it (U11) — while everything else that shows the
// vehicle's planista is invalidated. Run against a real QueryClient, no React —
// the hooks themselves are covered by typecheck.

import { QueryClient, type QueryKey } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { fid } from '@/lib/transfers/fixtures';

import { PLANNER_TRANSFERS_KEY } from './plannerTransferKeys';
import { OPIEKUN_KEY } from './useOpiekunFleet';
import {
  invalidateAfterUnassign,
  invalidateAfterUnassignRefusal,
  plannerHistoryKey,
} from './usePlannerTransfers';
import { PLANISTA_FLEET_KEY } from './usePlanistaFleet';
import { VEHICLES_KEY } from './useVehicles';

function seeded(keys: QueryKey[]): QueryClient {
  const qc = new QueryClient();
  for (const key of keys) qc.setQueryData(key, { seeded: true });
  return qc;
}

const invalidated = (qc: QueryClient, key: QueryKey) =>
  qc.getQueryState(key)?.isInvalidated ?? null;

describe('invalidateAfterUnassign', () => {
  const vehicleId = fid();
  const otherVehicleId = fid();
  const history = plannerHistoryKey(vehicleId);
  const others: QueryKey[] = [
    [...VEHICLES_KEY, 'detail', vehicleId],
    [...VEHICLES_KEY, 'list', { limit: 200 }],
    plannerHistoryKey(otherVehicleId),
    [...PLANNER_TRANSFERS_KEY, 'list', { scope: 'decide', status: 'pending' }],
    [...PLANISTA_FLEET_KEY, 'x'],
    [...OPIEKUN_KEY, 'fleet'],
  ];

  it('keeps the journal written from the response, invalidates the rest', () => {
    const qc = seeded([history, ...others]);
    invalidateAfterUnassign(qc, vehicleId);
    expect(invalidated(qc, history)).toBe(false);
    for (const key of others) expect(invalidated(qc, key)).toBe(true);
  });

  it('a refusal re-reads the vehicle INCLUDING its journal (the `unassign` block is stale)', () => {
    const qc = seeded([history, ...others]);
    invalidateAfterUnassignRefusal(qc);
    expect(invalidated(qc, history)).toBe(true);
    expect(invalidated(qc, [...VEHICLES_KEY, 'detail', vehicleId])).toBe(true);
    expect(invalidated(qc, others[3] as QueryKey)).toBe(true);
  });
});
