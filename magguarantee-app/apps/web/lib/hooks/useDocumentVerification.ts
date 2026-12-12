'use client';

// TanStack Query hooks of the document verification queue (docs/14 §19.4,
// docs/13 «Document verification»; `carrier_documents.verify`).
//
//   useDocumentVerificationQueue  — the whole queue (no filters; the page
//                                   filters on the client, see
//                                   `lib/documents/verificationQueue.ts`)
//   useDocumentVerificationCount  — the nav pill (`GET …/count`)
//   useApproveDocument / useRejectDocument
//   useDecidingKeys / useApprovingKeys — rows with a request in flight
//   useInvalidateVerificationViews — the 409 path (refresh without a result)
//
// One cache for the page and the pill (C.2): both live under
// `DOCUMENT_VERIFICATION_KEY`, and every queue fetch seeds the count with its
// `total` (the queue is fetched unfiltered, so `total` IS the pending count) —
// the pill can never disagree with the page it points to. No polling: both
// refetch on window focus, on a click on the active nav item (§14 —
// `invalidateQueries({ type: 'active' })`) and after every decision.
//
// A decision updates the cache from the response (the row leaves at once,
// the pill drops by one), then invalidates the namespace and the read models
// the decided file feeds: the carrier's «Dokumenty» overview, «Alerty», the
// carrier's company-document list or the fleet entity lists, and — for a
// company file — the carriers list (`missingDocuments`) and «Moja opieka».

import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import type {
  DocumentVerificationCount,
  DocumentVerificationItem,
  DocumentVerificationList,
} from '@magguarantee/shared';

import {
  approveDocument,
  getDocumentVerificationCount,
  listDocumentVerification,
  rejectDocument,
} from '@/lib/api/documentVerification';
import {
  decrementPending,
  verificationItemKey,
  withoutQueueItem,
} from '@/lib/documents/verificationQueue';
import {
  DOCUMENT_VERIFICATION_COUNT_KEY,
  DOCUMENT_VERIFICATION_DECIDE_KEY,
  DOCUMENT_VERIFICATION_QUEUE_KEY,
} from '@/lib/hooks/documentVerificationKeys';
import { CARRIERS_KEY } from '@/lib/hooks/useCarriers';
import { invalidateAfterDocumentChange } from '@/lib/hooks/useCarrierDocuments';
import { OPIEKUN_KEY } from '@/lib/hooks/useOpiekunFleet';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

const APPROVE_KEY = [...DOCUMENT_VERIFICATION_DECIDE_KEY, 'approve'] as const;
const REJECT_KEY = [...DOCUMENT_VERIFICATION_DECIDE_KEY, 'reject'] as const;

// ─── Queries ─────────────────────────────────────────────

export function useDocumentVerificationQueue() {
  const qc = useQueryClient();
  return useQuery<DocumentVerificationList>({
    queryKey: DOCUMENT_VERIFICATION_QUEUE_KEY,
    queryFn: async () => {
      const list = await listDocumentVerification();
      qc.setQueryData<DocumentVerificationCount>(DOCUMENT_VERIFICATION_COUNT_KEY, {
        pending: list.total,
      });
      return list;
    },
    refetchOnWindowFocus: true,
  });
}

/**
 * The nav pill's source. `enabled` = the item is in the nav AND the user holds
 * `carrier_documents.verify` (the sidebar passes both). Returns the raw query
 * so the caller decides (pill hidden while loading and at 0 —
 * `pendingPillCount`).
 */
export function useDocumentVerificationCount(opts: { enabled: boolean }) {
  return useQuery<DocumentVerificationCount>({
    queryKey: DOCUMENT_VERIFICATION_COUNT_KEY,
    queryFn: getDocumentVerificationCount,
    enabled: opts.enabled,
    refetchOnWindowFocus: true,
  });
}

// ─── Invalidation ────────────────────────────────────────

/**
 * Every view a decided (or concurrently decided) file feeds. The stage-6
 * helper covers the queue + pill (`DOCUMENT_VERIFICATION_KEY`), the carrier's
 * overview, «Alerty» and the company-document / fleet lists.
 */
export function invalidateVerificationViews(
  qc: QueryClient,
  item: DocumentVerificationItem,
): void {
  invalidateAfterDocumentChange(qc, item.carrier.id, item.kind);
  if (item.kind === 'carrier') {
    // An approved OCP / registry / kabotaż file can close a «Brakujące
    // dokumenty» item (`CarrierDto.missingDocuments`, the opiekun cards).
    void qc.invalidateQueries({ queryKey: CARRIERS_KEY });
    void qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
  }
}

/** For the 409 path: the queue is stale, nothing to write from a response. */
export function useInvalidateVerificationViews(): (item: DocumentVerificationItem) => void {
  const qc = useQueryClient();
  return useCallback((item) => invalidateVerificationViews(qc, item), [qc]);
}

/** The decided file leaves the cached queue at once; the pill drops by one. */
export function applyDecisionToCache(qc: QueryClient, item: DocumentVerificationItem): void {
  const key = verificationItemKey(item);
  const current = qc.getQueryData<DocumentVerificationList>(DOCUMENT_VERIFICATION_QUEUE_KEY);
  const { list, removed } = withoutQueueItem(current, key);
  if (removed) {
    qc.setQueryData(DOCUMENT_VERIFICATION_QUEUE_KEY, list);
    qc.setQueryData<DocumentVerificationCount | undefined>(
      DOCUMENT_VERIFICATION_COUNT_KEY,
      decrementPending,
    );
  }
}

// ─── Mutations ───────────────────────────────────────────

/** Variables of both decisions — `item` is what `useMutationState` reads back. */
export interface DecisionVars {
  item: DocumentVerificationItem;
}

export interface RejectVars extends DecisionVars {
  reason: string;
}

/**
 * «Zatwierdź» — one click (D7). Errors are the caller's (`SUPPRESS_GLOBAL_ERROR`):
 * the row toasts `errors.stale` / `common.errorGeneric` itself.
 */
export function useApproveDocument() {
  const qc = useQueryClient();
  return useMutation<DocumentVerificationItem, Error, DecisionVars>({
    mutationKey: APPROVE_KEY,
    mutationFn: ({ item }) => approveDocument(item),
    meta: SUPPRESS_GLOBAL_ERROR,
    onSuccess: (_data, { item }) => {
      applyDecisionToCache(qc, item);
      invalidateVerificationViews(qc, item);
    },
  });
}

/** «Odrzuć dokument» — from `<RejectDocumentDialog>`, which owns the error UX. */
export function useRejectDocument() {
  const qc = useQueryClient();
  return useMutation<DocumentVerificationItem, Error, RejectVars>({
    mutationKey: REJECT_KEY,
    mutationFn: ({ item, reason }) => rejectDocument(item, reason),
    meta: SUPPRESS_GLOBAL_ERROR,
    onSuccess: (_data, { item }) => {
      applyDecisionToCache(qc, item);
      invalidateVerificationViews(qc, item);
    },
  });
}

// ─── Rows in flight ──────────────────────────────────────

function isDecisionVars(value: unknown): value is DecisionVars {
  return (
    typeof value === 'object' &&
    value !== null &&
    'item' in value &&
    typeof (value as { item: unknown }).item === 'object' &&
    (value as { item: unknown }).item !== null
  );
}

function usePendingKeys(mutationKey: readonly unknown[]): ReadonlySet<string> {
  const variables = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: (mutation) => mutation.state.variables,
  });
  return useMemo(
    () =>
      new Set(
        variables.flatMap((v) => (isDecisionVars(v) ? [verificationItemKey(v.item)] : [])),
      ),
    [variables],
  );
}

/** Rows with an approve OR reject request in flight — both decision buttons `disabled`. */
export function useDecidingKeys(): ReadonlySet<string> {
  return usePendingKeys(DOCUMENT_VERIFICATION_DECIDE_KEY);
}

/** Rows whose approve is in flight — the `<Loader2>` on «Zatwierdź». */
export function useApprovingKeys(): ReadonlySet<string> {
  return usePendingKeys(APPROVE_KEY);
}
