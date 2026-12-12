// docs/39 — what a carrier's archive / restore / «Usuń trwale» re-reads in the
// author tab (it skips its own live echo): the same keys the route's topics
// re-read on the other tabs. «Usuń trwale» does not refetch the card of the
// carrier it just deleted.

import { QueryClient, type QueryKey } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { ALERTS_KEY } from './useAlerts';
import {
  CARRIER_ARCHIVE_TOPICS,
  CARRIER_HARD_DELETE_TOPICS,
  CARRIER_RESTORE_TOPICS,
  invalidateCarrierLifecycle,
} from './useCarrierArchive';
import { CARRIERS_KEY, carrierDetailKey } from './useCarriers';
import { CLAIMS_KEY } from './useClaims';
import { DELEGATIONS_KEY } from './useDelegations';
import { DRIVERS_KEY } from './useDrivers';
import { OPIEKUN_KEY } from './useOpiekunFleet';
import { PLANNER_TRANSFERS_KEY } from './plannerTransferKeys';
import { DOCUMENT_VERIFICATION_KEY } from './documentVerificationKeys';
import { GPS_DEVICES_KEY } from './gpsDeviceKeys';
import { SETTINGS_KEY } from './useSettings';
import { TRAILERS_KEY } from './useTrailers';
import { USERS_KEY } from './useUsers';
import { VEHICLES_KEY } from './useVehicles';

const LIST_KEY: QueryKey = [...CARRIERS_KEY, 'list', { limit: 50 }];
const ARCHIVE_LIST_KEY: QueryKey = [...CARRIERS_KEY, 'list', { limit: 50, archived: true }];

const SEEDED: QueryKey[] = [
  LIST_KEY,
  ARCHIVE_LIST_KEY,
  carrierDetailKey('c-1'),
  carrierDetailKey('c-2'),
  [...VEHICLES_KEY, 'list', {}],
  [...TRAILERS_KEY, 'list', {}],
  [...DRIVERS_KEY, 'list', {}],
  [...USERS_KEY, 'list', {}],
  [...CLAIMS_KEY, 'list', {}],
  [...DELEGATIONS_KEY, 'list', {}],
  [...OPIEKUN_KEY, 'fleet'],
  [...PLANNER_TRANSFERS_KEY, 'list'],
  [...DOCUMENT_VERIFICATION_KEY, 'queue'],
  [...GPS_DEVICES_KEY, 'list'],
  [...ALERTS_KEY],
  [...SETTINGS_KEY, 'kontrola'],
];

function seeded(): QueryClient {
  const qc = new QueryClient();
  for (const key of SEEDED) qc.setQueryData(key, { seeded: true });
  return qc;
}

const invalidated = (qc: QueryClient, key: QueryKey) => qc.getQueryState(key)?.isInvalidated === true;

describe('«Archiwizuj»', () => {
  it('re-reads both carrier lists, the card, the fleet, users, claims and wyjazdy', async () => {
    const qc = seeded();
    await invalidateCarrierLifecycle(qc, CARRIER_ARCHIVE_TOPICS);
    for (const key of SEEDED.filter((k) => k[0] !== SETTINGS_KEY[0])) {
      expect(invalidated(qc, key), JSON.stringify(key)).toBe(true);
    }
    // Nothing the archive does not touch.
    expect(invalidated(qc, [...SETTINGS_KEY, 'kontrola'])).toBe(false);
  });
});

describe('«Przywróć»', () => {
  it('the same minus the planner transfers (cancelled ones stay cancelled)', async () => {
    const qc = seeded();
    await invalidateCarrierLifecycle(qc, CARRIER_RESTORE_TOPICS);
    for (const key of [LIST_KEY, ARCHIVE_LIST_KEY, carrierDetailKey('c-2')]) {
      expect(invalidated(qc, key)).toBe(true);
    }
    expect(invalidated(qc, [...CLAIMS_KEY, 'list', {}])).toBe(true);
    expect(invalidated(qc, [...DELEGATIONS_KEY, 'list', {}])).toBe(true);
    expect(invalidated(qc, [...PLANNER_TRANSFERS_KEY, 'list'])).toBe(false);
  });
});

describe('«Usuń trwale»', () => {
  it('re-reads the lists and the fleet, but not the card of the deleted carrier', async () => {
    const qc = seeded();
    const detail = carrierDetailKey('c-1');
    await invalidateCarrierLifecycle(
      qc,
      CARRIER_HARD_DELETE_TOPICS,
      (query) => JSON.stringify(query.queryKey) === JSON.stringify(detail),
    );
    expect(invalidated(qc, LIST_KEY)).toBe(true);
    expect(invalidated(qc, ARCHIVE_LIST_KEY)).toBe(true);
    expect(invalidated(qc, carrierDetailKey('c-2'))).toBe(true);
    expect(invalidated(qc, [...VEHICLES_KEY, 'list', {}])).toBe(true);
    expect(invalidated(qc, [...USERS_KEY, 'list', {}])).toBe(true);
    expect(invalidated(qc, detail)).toBe(false);
  });
});
