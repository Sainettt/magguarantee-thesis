'use client';

// TanStack Query hooks for /delegations (carrier panel — Phase 3).

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  CancelDelegationDto,
  DelegationDto,
  DelegationFilters,
  MarkInTransitDto,
  MarkReadyDto,
  MarkReturnedDto,
  SubmitDelegationDto,
} from '@magguarantee/shared';

import {
  cancelDelegation,
  getDelegation,
  getDelegationEligibility,
  listDelegations,
  markDelegationInTransit,
  markDelegationReady,
  markDelegationReturned,
  restoreDelegation,
  submitDelegation,
} from '@/lib/api/delegations';
import { START_IN_TRANSIT_FILTERS } from '@/lib/carrier/startInTransit';
import { GUARANTEE_KEY } from '@/lib/hooks/useGuarantee';
import { KONTROLA_KEY } from '@/lib/hooks/useKontrola';

export const DELEGATIONS_KEY = ['delegations'] as const;

/**
 * `GET /delegations` — the shared list. The API scopes server-side by the
 * caller's role (carrier → own, planista → own plannerId, dyspozytor → own
 * team, opiekun → supervised carriers, admin → all).
 *
 * `options.enabled` exists for the drill-down callers whose `carrierId` is
 * resolved asynchronously (e.g. the opieka carrier page resolves login →
 * carrierId from `/fleet/opiekun`). Firing with an undefined `carrierId` would
 * silently widen the scope to "everything the caller can see" — wrong for a
 * per-carrier tab — so those callers gate the query until the id is known.
 */
export function useDelegations(
  filters: DelegationFilters = { limit: 50 },
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: [...DELEGATIONS_KEY, 'list', filters],
    queryFn: () => listDelegations(filters),
    enabled: options?.enabled ?? true,
  });
}

/**
 * `GET /delegations` as an infinite list — the carrier's «Wyjazdy» (docs/14
 * §27.15.1, docs/42 stage 3): pages of `limit` appended by «Pokaż więcej»
 * instead of a 50-row ceiling. `cursor` is owned by the query (the page
 * param); a filter change is a new key, so the pages start over. The key sits
 * under `DELEGATIONS_KEY` (['delegations', 'infinite', filters]), so every
 * delegation mutation and the live `delegation` / `user` / `planner_transfer`
 * topics refresh it. `useDelegations` above stays as it is for the internal
 * screens.
 */
export function useInfiniteDelegations(filters: Omit<DelegationFilters, 'cursor'>) {
  return useInfiniteQuery({
    queryKey: [...DELEGATIONS_KEY, 'infinite', filters],
    queryFn: ({ pageParam }) => listDelegations({ ...filters, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

/**
 * `GET /delegations?claimable=true` (carrier) — Phase 7 REWORK 2026-06-20 #4.
 * The carrier's own outings in {`w_trasie`, `zjechal`} that have no linked
 * wniosek yet — the source for the wyjazd selector in the new-claim form. The
 * api scopes by JWT; `gotowy`/`zgloszony` never appear (not submittable).
 */
export function useClaimableDelegations() {
  return useQuery({
    queryKey: [...DELEGATIONS_KEY, 'claimable'],
    queryFn: () => listDelegations({ claimable: true, limit: 200 }),
    // Re-fetch on mount so a freshly `zjechal`-ed outing shows up without a
    // hard reload; short stale window covers double-entry into the form.
    staleTime: 10_000,
  });
}

/**
 * The carrier's trips in `w_trasie` — the ONE read behind two blocks of
 * «Start» (docs/14 §27.5.1 item 3 «Powrót opóźniony», §27.5.2 «Teraz w
 * trasie»; docs/42 stage 5): one cache entry under `DELEGATIONS_KEY`, so every
 * delegation mutation refreshes both.
 */
export function useCarrierInTransitDelegations() {
  return useDelegations(START_IN_TRANSIT_FILTERS);
}

/**
 * `GET /delegations/eligibility` — carrier readiness gate for the new-trip
 * form. Returns `{ canCreate }`. Cached briefly so navigating into the form
 * twice doesn't refire; the form refetches on mount to catch a state change
 * since the last visit.
 */
export function useDelegationEligibility() {
  return useQuery({
    queryKey: [...DELEGATIONS_KEY, 'eligibility'],
    queryFn: getDelegationEligibility,
    staleTime: 30_000,
  });
}

export function useDelegation(id: string | null | undefined) {
  return useQuery({
    queryKey: [...DELEGATIONS_KEY, 'detail', id],
    queryFn: () => getDelegation(id as string),
    enabled: Boolean(id),
  });
}

export function useSubmitDelegation(
  opts?: UseMutationOptions<
    DelegationDto,
    Error,
    { body: SubmitDelegationDto; idempotencyKey?: string }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) =>
      submitDelegation(body, idempotencyKey),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: DELEGATIONS_KEY });
      // Reporting a wyjazd resolves the guarantee episode server-side; drop the
      // watchdog cache so the carrier banner / fleet badge reflect it on the
      // next refetch (the «live truth» rule, docs/14 §12.2).
      qc.invalidateQueries({ queryKey: GUARANTEE_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

export function useCancelDelegation(
  opts?: UseMutationOptions<
    DelegationDto,
    Error,
    { id: string; body?: CancelDelegationDto }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }) => cancelDelegation(id, body ?? {}),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: DELEGATIONS_KEY });
      // A cancelled wyjazd no longer silences the watchdog, and a late one
      // drops off the Porozumienie row (`lateDelegation`, docs/33 §4.3) —
      // refresh the compliance surfaces too.
      qc.invalidateQueries({ queryKey: GUARANTEE_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

// ─── Status transitions (Phase 7 REWORK 2026-06-20 #4, docs/14 §7.10) ──
//
// The delegation lifecycle is operational again. `eksport` drives `/ready`
// (advance `zgloszony→gotowy` + rollback `gotowy→zgloszony`); `weryfikator`
// drives `/in-transit` (`gotowy→w_trasie`) and `/returned` (`w_trasie→zjechal`,
// with a server-side linked-wniosek auto-recalc). Each invalidates the
// delegations cache so every board refetches.

export function useMarkDelegationReady(
  opts?: UseMutationOptions<
    DelegationDto,
    Error,
    { id: string; body?: MarkReadyDto }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }) =>
      markDelegationReady(id, body ?? { rollback: false }),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: DELEGATIONS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

export function useMarkDelegationInTransit(
  opts?: UseMutationOptions<
    DelegationDto,
    Error,
    { id: string; body: MarkInTransitDto }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }) => markDelegationInTransit(id, body),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: DELEGATIONS_KEY });
      // `actualDepartureAt` sets the guarantee-period start, so the api
      // auto-recalcs the linked wniosek — drop the claims cache too so the
      // pracownik surface reflects it (§7.10.4), like `useMarkDelegationReturned`.
      qc.invalidateQueries({ queryKey: ['claims'] });
      // A departing vehicle pauses/resolves its watchdog counter — refresh the
      // compliance board + carrier badges (§12.2).
      qc.invalidateQueries({ queryKey: GUARANTEE_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

export function useMarkDelegationReturned(
  opts?: UseMutationOptions<
    DelegationDto,
    Error,
    { id: string; body: MarkReturnedDto }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }) => markDelegationReturned(id, body),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: DELEGATIONS_KEY });
      // A late `zjechal` may auto-recalc the linked wniosek server-side — drop
      // the claims cache too so the pracownik surface reflects it (§7.10.4).
      qc.invalidateQueries({ queryKey: ['claims'] });
      // `zjechal` sets a fresh watchdog anchor (last return) and starts the
      // 10-working-day counter — refresh the compliance surfaces (§12.0).
      qc.invalidateQueries({ queryKey: GUARANTEE_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

// ─── «Przywróć» (docs/33 §4.2, docs/14 §22.3) ─────────────────────────

/**
 * `POST /delegations/:id/restore` — admin («delegations.restore»). On success
 * the detail cache takes the answer, and the lists + the watchdog surfaces
 * (compliance board, carrier badges, Kontrola A5) refetch: a restored
 * `zgloszony` may silence the counter again (docs/33 §4.2 hook). The caller
 * maps refusals with `restoreDelegationErrorKind` — pass a hook-level
 * `onError` so the global safety-net toast stays out of it.
 */
export function useRestoreDelegation(
  opts?: UseMutationOptions<DelegationDto, Error, { id: string }>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }) => restoreDelegation(id),
    ...opts,
    onSuccess: (...args) => {
      const [dto] = args;
      qc.setQueryData([...DELEGATIONS_KEY, 'detail', dto.id], dto);
      qc.invalidateQueries({ queryKey: DELEGATIONS_KEY });
      qc.invalidateQueries({ queryKey: GUARANTEE_KEY });
      qc.invalidateQueries({ queryKey: KONTROLA_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}
