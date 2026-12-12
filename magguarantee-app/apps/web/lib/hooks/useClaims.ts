'use client';

// TanStack Query hooks for /claims (carrier panel — Phase 3,
// employee verification — Phase 4 sub-slice 4.1).
//
// The preview hook is debounced on the *consumer* side: callers pass a
// `body` that is already debounced (we use `useDebouncedValue` in the
// new-claim form and in the employee verification modal) so this hook
// itself stays a plain `useQuery`. Cache keying on the body lets repeat
// keystrokes hit the cache.

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  ClaimDto,
  ClaimFilters,
  PreviewClaimDto,
  PreviewClaimResponse,
  RecalcLimitsPreviewDto,
  SubmitClaimDto,
  SubmitReklamacjaDto,
  UpdateClaimDto,
  VerifyClaimDto,
} from '@magguarantee/shared';

import {
  getClaim,
  getClaimsSummary,
  listClaims,
  previewExistingClaim,
  previewNewClaim,
  previewRecalcClaimLimits,
  recalcClaimLimits,
  submitClaim,
  submitReklamacja,
  updateClaim,
  uploadAuthorizationConfirmation,
  verifyClaim,
} from '@/lib/api/claims';
import { DELEGATIONS_KEY } from '@/lib/hooks/useDelegations';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

export const CLAIMS_KEY = ['claims'] as const;

/**
 * `GET /claims/summary` — under `CLAIMS_KEY`, so every claim mutation (submit,
 * reklamacja, decisions) and the live `claim` topic refresh the money tiles.
 */
export const CLAIMS_SUMMARY_KEY = [...CLAIMS_KEY, 'summary'] as const;

/**
 * The money tiles of the carrier portal (`<ClaimMoneySummary>`, docs/14
 * §27.7.1, docs/42 stage 5) — on «Start» and above the «Wnioski» list.
 */
export function useClaimsSummary() {
  return useQuery({
    queryKey: CLAIMS_SUMMARY_KEY,
    queryFn: getClaimsSummary,
  });
}

/**
 * What a filed claim changes in the author's tab: every claim read (the list,
 * the money tiles) AND every trip read — the trip now carries `claimId` /
 * `claimNrZgl`, so it leaves the claimable list (the new-claim picker, item
 * «Złóż wniosek» of «Start») and the «Wniosek» column of «Wyjazdy» shows its
 * number (docs/42 stage 5). The carrier has no live stream to learn it later.
 */
export function invalidateAfterClaimSubmit(qc: QueryClient): Promise<unknown> {
  return Promise.all([
    qc.invalidateQueries({ queryKey: CLAIMS_KEY }),
    qc.invalidateQueries({ queryKey: DELEGATIONS_KEY }),
  ]);
}

export function useClaims(filters: ClaimFilters = { limit: 50 }) {
  return useQuery({
    queryKey: [...CLAIMS_KEY, 'list', filters],
    queryFn: () => listClaims(filters),
  });
}

/**
 * `GET /claims` as an infinite list — the carrier's «Wnioski» (docs/14
 * §27.15.1, docs/42 stage 3): «Pokaż więcej» appends the next cursor page.
 * The cursor is the page param; a filter / sort change is a new key, so the
 * pages start over. Under `CLAIMS_KEY` (['claims', 'infinite', filters]) —
 * claim mutations and the live `claim` / `delegation` topics refresh it.
 */
export function useInfiniteClaims(filters: Omit<ClaimFilters, 'cursor'>) {
  return useInfiniteQuery({
    queryKey: [...CLAIMS_KEY, 'infinite', filters],
    queryFn: ({ pageParam }) => listClaims({ ...filters, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export function useClaim(nrZgl: string | null | undefined) {
  return useQuery({
    queryKey: [...CLAIMS_KEY, 'detail', nrZgl],
    queryFn: () => getClaim(nrZgl as string),
    enabled: Boolean(nrZgl),
  });
}

/**
 * Live-preview the km-calc. The component is responsible for debouncing
 * the input — this hook just keys the cache by `body` so identical bodies
 * dedupe and successive distinct bodies still fire (until the server's
 * 30/min rate limit kicks in).
 *
 * `enabled` defaults to `true` but consumers should gate it on a
 * minimal-fields check (`vehicleId && dateStart && dateEnd && mileage`)
 * so we don't fire bogus 422s while the form is half-empty.
 */
export function useClaimPreview(
  body: PreviewClaimDto | null,
  options?: { enabled?: boolean },
) {
  const enabled = (options?.enabled ?? true) && body !== null;
  return useQuery<PreviewClaimResponse>({
    queryKey: [...CLAIMS_KEY, 'preview', body],
    queryFn: () => previewNewClaim(body as PreviewClaimDto),
    enabled,
    // Don't retry on 422 — invalid input is the user's problem to fix.
    retry: false,
    // 422s are expected while the form is mid-edit; LivePreviewPanel renders
    // its own error state, so no global toast.
    meta: SUPPRESS_GLOBAL_ERROR,
    // Keep the prior preview visible while new keystrokes settle.
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
}

export function useSubmitClaim(
  opts?: UseMutationOptions<
    ClaimDto,
    Error,
    { body: SubmitClaimDto; idempotencyKey?: string }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) => submitClaim(body, idempotencyKey),
    ...opts,
    onSuccess: (...args) => {
      void invalidateAfterClaimSubmit(qc);
      opts?.onSuccess?.(...args);
    },
  });
}

export function useSubmitReklamacja(
  opts?: UseMutationOptions<
    ClaimDto,
    Error,
    { nrZgl: string; body: SubmitReklamacjaDto }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ nrZgl, body }) => submitReklamacja(nrZgl, body),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: CLAIMS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

/**
 * Live-preview against an existing claim — used by the employee
 * verification modal's recalc badge. The component is responsible for
 * debouncing the input.
 *
 * `enabled` defaults to `true` but the consumer should gate on the
 * minimal-fields check so we don't fire 422s while the verifier is
 * mid-edit.
 */
export function useClaimPreviewExisting(
  nrZgl: string | null | undefined,
  body: PreviewClaimDto | null,
  options?: { enabled?: boolean },
) {
  const enabled =
    (options?.enabled ?? true) && body !== null && Boolean(nrZgl);
  return useQuery<PreviewClaimResponse>({
    queryKey: [...CLAIMS_KEY, 'preview', nrZgl, body],
    queryFn: () => previewExistingClaim(nrZgl as string, body as PreviewClaimDto),
    enabled,
    retry: false,
    // Mid-edit 422s are expected; the recalc badge owns the error UX.
    meta: SUPPRESS_GLOBAL_ERROR,
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
}

/**
 * `PATCH /claims/:nrZgl` — verifier's decision endpoint. Invalidates
 * both the list and the single-claim cache on success so the table row
 * + open modal both refresh.
 */
export function useUpdateClaim(
  opts?: UseMutationOptions<
    ClaimDto,
    Error,
    { nrZgl: string; body: UpdateClaimDto }
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ nrZgl, body }) => updateClaim(nrZgl, body),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: CLAIMS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

/**
 * `PATCH /claims/:nrZgl/verification` — verifier's checkpoint (verifier-
 * checkpoint feature).
 *
 * Admin / pracownik confirms a claim in `NA_WERYFIKACJI` (with optional
 * corrections). Invalidates the claim detail (so the open modal re-renders with
 * the fresh `verifiedAt`/`verifiedBy` stamp + any recalced amounts) and the
 * list. Repeatable — re-saving overwrites the previous checkpoint. Saving with
 * the dopłata over Approver's threshold auto-routes the claim into
 * `OCZEKUJE_NA_AUTORYZACJE` server-side; the refetched detail carries the new
 * status. `nrZgl` is bound at hook-call time so the call site stays terse —
 * `mutate(body)`.
 */
export function useVerifyClaim(
  nrZgl: string,
  opts?: UseMutationOptions<ClaimDto, Error, VerifyClaimDto>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: VerifyClaimDto) => verifyClaim(nrZgl, body),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: [...CLAIMS_KEY, 'detail', nrZgl] });
      qc.invalidateQueries({ queryKey: CLAIMS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

/**
 * `POST /claims/:nrZgl/authorization-confirmation` — Approver authorization gate.
 *
 * Admin / pracownik uploads the screenshot of Approver's out-of-band confirmation
 * that CLEARS the over-threshold decision gate. The `multipart` upload persists
 * an `AUTORYZACJA_PRZELOZONEGO` attachment and returns the fresh `ClaimDto` with
 * `approverGateClearedAt` set — the mutation invalidates the claim detail (so the
 * open ClaimModal re-renders with the cleared gate + the new attachment) and the
 * list. `nrZgl` is bound at hook-call time so the call site stays terse —
 * `mutate(file)`. Mirrors `useSetAuthorizationAmount` / `useVerifyClaim`.
 */
export function useUploadAuthorizationConfirmation(
  nrZgl: string,
  opts?: UseMutationOptions<ClaimDto, Error, File>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => uploadAuthorizationConfirmation(nrZgl, file),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: [...CLAIMS_KEY, 'detail', nrZgl] });
      qc.invalidateQueries({ queryKey: CLAIMS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

/**
 * `POST /claims/:nrZgl/recalc-limits` — re-price the wniosek with today's
 * limits (docs/14 §16.6). Invalidates the whole claims tree, not just the
 * detail: the amounts change, so the list row, the live `/preview` (which is
 * pinned to the wniosek's limits SNAPSHOT — a different snapshot now) and the
 * verification checkpoint state all have to be refetched.
 */
export function useRecalcClaimLimits(
  nrZgl: string,
  opts?: UseMutationOptions<ClaimDto, Error, void>,
) {
  const qc = useQueryClient();
  return useMutation<ClaimDto, Error, void>({
    mutationFn: () => recalcClaimLimits(nrZgl),
    // The 422 gate carries a ready Polish message the dialog renders itself.
    meta: SUPPRESS_GLOBAL_ERROR,
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: [...CLAIMS_KEY, 'detail', nrZgl] });
      qc.invalidateQueries({ queryKey: CLAIMS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

/**
 * `GET /claims/:nrZgl/recalc-limits/preview` — the dry run the confirmation
 * dialog is built on (docs/14 §16.6).
 *
 * Gated on the dialog being open: it must run on EVERY open (the limits may
 * have moved since the last look), hence `staleTime: 0`. `retry: false` +
 * `SUPPRESS_GLOBAL_ERROR` because the expected failure is the 422 status gate,
 * whose Polish text the dialog renders itself — a global toast would say the
 * same thing twice and a retry would just re-fail.
 */
export function useRecalcClaimLimitsPreview(
  nrZgl: string,
  options?: { enabled?: boolean },
) {
  return useQuery<RecalcLimitsPreviewDto>({
    queryKey: [...CLAIMS_KEY, 'recalcLimitsPreview', nrZgl],
    queryFn: () => previewRecalcClaimLimits(nrZgl),
    enabled: (options?.enabled ?? true) && Boolean(nrZgl),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    meta: SUPPRESS_GLOBAL_ERROR,
  });
}
