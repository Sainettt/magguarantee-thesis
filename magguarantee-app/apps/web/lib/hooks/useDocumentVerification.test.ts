// docs/14 §19.4 C.2 / C.6 — what a decision does to the TanStack cache: the
// row leaves the queue at once, the pill drops by one, and every view the file
// feeds is invalidated (queue + pill, the carrier's «Dokumenty» overview,
// «Alerty», the company-document / fleet lists, the carriers list). Run against
// a real QueryClient, no React — the hooks themselves are covered by typecheck.

import { QueryClient } from '@tanstack/react-query';
import type { DocumentVerificationList } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import {
  CARRIERS,
  companyDoc,
  driverDoc,
  vehicleDoc,
} from '@/lib/documents/verificationFixtures';
import { verificationItemKey } from '@/lib/documents/verificationQueue';

import {
  DOCUMENT_VERIFICATION_COUNT_KEY,
  DOCUMENT_VERIFICATION_QUEUE_KEY,
} from './documentVerificationKeys';
import { invalidateDocumentViews } from './invalidateDocumentViews';
import { ALERTS_KEY } from './useAlerts';
import {
  CARRIERS_KEY,
  CARRIER_ATTACHMENTS_KEY,
  CARRIER_DOCUMENTS_OVERVIEW_KEY,
} from './useCarriers';
import { applyDecisionToCache, invalidateVerificationViews } from './useDocumentVerification';
import { DRIVERS_KEY } from './useDrivers';
import { MY_FLEET_KEY } from './useMyFleet';
import { OPIEKUN_KEY } from './useOpiekunFleet';
import { VEHICLES_KEY } from './useVehicles';

const company = companyDoc(1, 'insurance', CARRIERS.transpol);
const vehicle = vehicleDoc(2, 'gps', 'WX 11113', CARRIERS.transpol);
const driver = driverDoc(3, 'Anna Nowak', CARRIERS.kowal);

function seeded(): QueryClient {
  const qc = new QueryClient();
  const queue: DocumentVerificationList = { items: [company, vehicle, driver], total: 3 };
  qc.setQueryData(DOCUMENT_VERIFICATION_QUEUE_KEY, queue);
  qc.setQueryData(DOCUMENT_VERIFICATION_COUNT_KEY, { pending: 3 });
  for (const key of [
    [...CARRIER_DOCUMENTS_OVERVIEW_KEY, CARRIERS.transpol.id],
    [...CARRIER_DOCUMENTS_OVERVIEW_KEY, CARRIERS.kowal.id],
    [...CARRIER_ATTACHMENTS_KEY, CARRIERS.transpol.id],
    ALERTS_KEY,
    [...CARRIERS_KEY, 'list', {}],
    [...OPIEKUN_KEY],
    [...VEHICLES_KEY, 'list', {}],
    [...DRIVERS_KEY, 'list', {}],
    [...MY_FLEET_KEY],
  ]) {
    qc.setQueryData(key, { seeded: true });
  }
  return qc;
}

const invalidated = (qc: QueryClient, key: readonly unknown[]) =>
  qc.getQueryState(key)?.isInvalidated ?? false;

describe('applyDecisionToCache', () => {
  it('drops the row and decrements the pill', () => {
    const qc = seeded();
    applyDecisionToCache(qc, vehicle);
    const queue = qc.getQueryData<DocumentVerificationList>(DOCUMENT_VERIFICATION_QUEUE_KEY);
    expect(queue?.items.map(verificationItemKey)).toEqual([
      verificationItemKey(company),
      verificationItemKey(driver),
    ]);
    expect(queue?.total).toBe(2);
    expect(qc.getQueryData(DOCUMENT_VERIFICATION_COUNT_KEY)).toEqual({ pending: 2 });
  });

  it('is idempotent — a second application (refetch won the race) does not decrement again', () => {
    const qc = seeded();
    applyDecisionToCache(qc, vehicle);
    applyDecisionToCache(qc, vehicle);
    expect(qc.getQueryData(DOCUMENT_VERIFICATION_COUNT_KEY)).toEqual({ pending: 2 });
  });
});

describe('invalidateVerificationViews', () => {
  it('company file → queue, pill, the carrier overview + documents, alerts, carriers list, opieka', () => {
    const qc = seeded();
    invalidateVerificationViews(qc, company);
    expect(invalidated(qc, DOCUMENT_VERIFICATION_QUEUE_KEY)).toBe(true);
    expect(invalidated(qc, DOCUMENT_VERIFICATION_COUNT_KEY)).toBe(true);
    expect(invalidated(qc, [...CARRIER_DOCUMENTS_OVERVIEW_KEY, CARRIERS.transpol.id])).toBe(true);
    expect(invalidated(qc, [...CARRIER_ATTACHMENTS_KEY, CARRIERS.transpol.id])).toBe(true);
    expect(invalidated(qc, ALERTS_KEY)).toBe(true);
    expect(invalidated(qc, [...CARRIERS_KEY, 'list', {}])).toBe(true);
    expect(invalidated(qc, [...OPIEKUN_KEY])).toBe(true);
    // Another carrier's tab and the fleet lists are untouched.
    expect(invalidated(qc, [...CARRIER_DOCUMENTS_OVERVIEW_KEY, CARRIERS.kowal.id])).toBe(false);
    expect(invalidated(qc, [...VEHICLES_KEY, 'list', {}])).toBe(false);
  });

  it('vehicle file → queue, pill, overview, alerts, the vehicle lists — not the carriers list', () => {
    const qc = seeded();
    invalidateVerificationViews(qc, vehicle);
    expect(invalidated(qc, DOCUMENT_VERIFICATION_QUEUE_KEY)).toBe(true);
    expect(invalidated(qc, DOCUMENT_VERIFICATION_COUNT_KEY)).toBe(true);
    expect(invalidated(qc, [...CARRIER_DOCUMENTS_OVERVIEW_KEY, CARRIERS.transpol.id])).toBe(true);
    expect(invalidated(qc, ALERTS_KEY)).toBe(true);
    expect(invalidated(qc, [...VEHICLES_KEY, 'list', {}])).toBe(true);
    expect(invalidated(qc, [...MY_FLEET_KEY])).toBe(true);
    expect(invalidated(qc, [...CARRIERS_KEY, 'list', {}])).toBe(false);
    expect(invalidated(qc, [...DRIVERS_KEY, 'list', {}])).toBe(false);
  });

  it('driver file → its own carrier overview and the driver lists', () => {
    const qc = seeded();
    invalidateVerificationViews(qc, driver);
    expect(invalidated(qc, [...CARRIER_DOCUMENTS_OVERVIEW_KEY, CARRIERS.kowal.id])).toBe(true);
    expect(invalidated(qc, [...CARRIER_DOCUMENTS_OVERVIEW_KEY, CARRIERS.transpol.id])).toBe(false);
    expect(invalidated(qc, [...DRIVERS_KEY, 'list', {}])).toBe(true);
  });
});

describe('fleet mutations refresh the queue too', () => {
  it('invalidateDocumentViews (vehicle / trailer / driver CRUD) includes the queue and the pill', () => {
    const qc = seeded();
    invalidateDocumentViews(qc);
    expect(invalidated(qc, DOCUMENT_VERIFICATION_QUEUE_KEY)).toBe(true);
    expect(invalidated(qc, DOCUMENT_VERIFICATION_COUNT_KEY)).toBe(true);
  });
});
