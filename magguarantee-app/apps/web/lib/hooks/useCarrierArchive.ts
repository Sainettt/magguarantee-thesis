'use client';

// The carrier's lifecycle (docs/39, docs/14 §19.17): the archive list and card,
// «Archiwizuj», «Przywróć» and «Usuń trwale».
//
// Each mutation re-reads what its route's live topics re-read on the OTHER
// tabs (`keysForTopics`, the api's `@LiveTopic` lists): the author tab skips
// its own echo (docs/35 п. 13), so its `onSuccess` must cover the same ground —
// the carrier lists and card, the fleet (vehicles / trailers / drivers, GPS
// devices, the staff boards), the users and lookups (the carrier's account),
// the planner transfers, the verification queue and, for the archive and the
// restore, the claims and wyjazdy (their «Archiwum» badge, docs/39 §4.10).
// A separate module, not `useCarriers.ts`: `lib/live/topics.ts` imports that
// one (and the fleet key modules import it too), so importing them back there
// would be a cycle.
//
// The carriers (and opiekun fleet) invalidation is AWAITED: `mutateAsync` /
// the mutation's `isPending` last until the lists are back, so the row leaves
// the table as the dialog closes, never after.

import {
  useMutation,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type QueryKey,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  ArchiveCarrierDto,
  CarrierDto,
  CarrierFilters,
  DeleteWithReasonDto,
  LiveTopic,
} from '@magguarantee/shared';

import {
  archiveCarrier,
  getCarrier,
  hardDeleteCarrier,
  restoreCarrier,
} from '@/lib/api/carriers';
import { CARRIERS_KEY, carrierDetailKey, useCarriers } from '@/lib/hooks/useCarriers';
import { OPIEKUN_KEY } from '@/lib/hooks/useOpiekunFleet';
import { isKeyPrefix, keysForTopics } from '@/lib/live/topics';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

/** `POST /carriers/:id/archive` (and the legacy `DELETE /carriers/:id`) — `ARCHIVE_LIVE_TOPICS` of the api. */
export const CARRIER_ARCHIVE_TOPICS: readonly LiveTopic[] = [
  'carrier',
  'user',
  'vehicle',
  'planner_transfer',
  'document_verification',
  'claim',
  'delegation',
];

/** `POST /carriers/:id/restore` — `RESTORE_LIVE_TOPICS` (the cancelled transfers stay cancelled). */
export const CARRIER_RESTORE_TOPICS: readonly LiveTopic[] = [
  'carrier',
  'user',
  'vehicle',
  'document_verification',
  'claim',
  'delegation',
];

/** `DELETE /carriers/:id/hard` — `HARD_DELETE_LIVE_TOPICS` (no history, so no claims / wyjazdy). */
export const CARRIER_HARD_DELETE_TOPICS: readonly LiveTopic[] = [
  'carrier',
  'user',
  'vehicle',
  'vehicle_km',
  'planner_transfer',
  'document_verification',
];

/**
 * The keys whose refetch the mutation waits for: the carrier lists and card,
 * and the opiekun's fleet — the working card resolves a carrier through it,
 * so «Przywróć» on the archived card lands on a card that already knows it.
 */
const AWAITED_KEYS: readonly QueryKey[] = [CARRIERS_KEY, OPIEKUN_KEY];

/**
 * Invalidates the keys of `topics`; resolves once the carrier queries (and the
 * opiekun's fleet) are back — the rest refetch in the background. `skip` —
 * queries NOT to refetch (the card of a carrier that no longer exists).
 */
export function invalidateCarrierLifecycle(
  qc: QueryClient,
  topics: readonly LiveTopic[],
  skip?: (query: Query) => boolean,
): Promise<unknown> {
  const predicate = skip ? (query: Query) => !skip(query) : undefined;
  const awaited: Promise<unknown>[] = [];
  for (const queryKey of keysForTopics(topics)) {
    const done = qc.invalidateQueries({ queryKey, predicate });
    if (AWAITED_KEYS.some((key) => isKeyPrefix(queryKey, key) || isKeyPrefix(key, queryKey))) {
      awaited.push(done);
    }
  }
  return Promise.all(awaited);
}

/** True for the detail query of carrier `id` (`carrierDetailKey`). */
function isCarrierDetail(queryKey: QueryKey, id: string): boolean {
  const key = carrierDetailKey(id);
  return queryKey.length === key.length && isKeyPrefix(key, queryKey);
}

/**
 * The «Archiwum» view of `/employee/carriers` (§19.17.1): `GET /carriers?
 * archived=true` — the same scope, search and cursor as the working list,
 * newest archives first, each row with `archivedAt` / `archivedBy` /
 * `archiveReason`.
 */
export function useArchivedCarriers(
  filters: Omit<CarrierFilters, 'archived'>,
  opts?: { enabled?: boolean },
) {
  return useCarriers({ ...filters, archived: true }, opts);
}

/**
 * The carrier card read by id (§19.17.5) — a live or an archived one
 * (`archivedAt`, `archivedFleet`). The same key as `useCarrier`, so every
 * carrier invalidation refreshes it; no global error toast — the card shows
 * its own «not found» state for a 403 / 404.
 */
export function useCarrierCard(id: string | null | undefined) {
  return useQuery({
    queryKey: carrierDetailKey(id),
    queryFn: () => getCarrier(id as string),
    enabled: Boolean(id),
    meta: SUPPRESS_GLOBAL_ERROR,
  });
}

export interface ArchiveCarrierVars {
  id: string;
  body: ArchiveCarrierDto;
}

/** «Archiwizuj» (§19.17.2). The caller owns the error UX (409 steps, toasts). */
export function useArchiveCarrier(
  opts?: UseMutationOptions<CarrierDto, Error, ArchiveCarrierVars>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: ArchiveCarrierVars) => archiveCarrier(id, body),
    ...opts,
    onSuccess: async (...args) => {
      await invalidateCarrierLifecycle(qc, CARRIER_ARCHIVE_TOPICS);
      await opts?.onSuccess?.(...args);
    },
  });
}

/** «Przywróć» (§19.17.4). The caller owns the error UX. */
export function useRestoreCarrier(
  opts?: UseMutationOptions<CarrierDto, Error, string>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => restoreCarrier(id),
    ...opts,
    onSuccess: async (...args) => {
      await invalidateCarrierLifecycle(qc, CARRIER_RESTORE_TOPICS);
      await opts?.onSuccess?.(...args);
    },
  });
}

export interface HardDeleteCarrierVars {
  id: string;
  body: DeleteWithReasonDto;
}

/**
 * «Usuń trwale» (§19.17.3) — irreversible, admin-only. The dialog awaits
 * `mutateAsync` (its own try / catch), hence no global error toast. The card
 * of the deleted carrier is not refetched (it would only 404 under the page
 * that is leaving); its cache entry goes once nothing shows it.
 */
export function useHardDeleteCarrier(
  opts?: UseMutationOptions<void, Error, HardDeleteCarrierVars>,
) {
  const qc = useQueryClient();
  return useMutation({
    meta: SUPPRESS_GLOBAL_ERROR,
    mutationFn: ({ id, body }: HardDeleteCarrierVars) => hardDeleteCarrier(id, body),
    ...opts,
    onSuccess: async (...args) => {
      const [, vars] = args;
      qc.removeQueries({ queryKey: carrierDetailKey(vars.id), exact: true, type: 'inactive' });
      await invalidateCarrierLifecycle(qc, CARRIER_HARD_DELETE_TOPICS, (query) =>
        isCarrierDetail(query.queryKey, vars.id),
      );
      await opts?.onSuccess?.(...args);
    },
  });
}
