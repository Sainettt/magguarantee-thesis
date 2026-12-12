'use client';

// TanStack Query hooks for the weekly km-board / read-report + per-vehicle
// daily-km history (Phase 7.7 — docs/14 §7.7, docs/20 §0′).
//
//   • useVehicleKmBoard       — GET /vehicles/km-board?week (editable, weryfikator/admin)
//   • useVehicleKmReport      — GET /vehicles/km-report?week (read-only, role-scoped)
//   • useSetVehicleDailyKm    — PUT /vehicles/:id/daily-km (upsert; optimistic in caller)
//   • useVehicleDailyKmHistory — GET /vehicles/:id/daily-km?from&to (history dialog)
//   • useSetDailyKmExplanation — PUT /vehicles/:id/daily-km/:date/explanation
//     (the planista's explanation of a day below the threshold, docs/31 §5.3)
//
// The board edit flow is OPTIMISTIC + silent-on-success (DS §7.7.4): committing
// dozens of cells should not spam toasts. The mutation patches the cached board
// envelope in `onMutate`, rolls back in `onError`, and re-fetches on `onSettled`
// to reconcile the derived Σ / motion-status / lastDroveAt the server computes.

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import {
  type KmBoardQuery,
  type SetVehicleDailyKmDto,
  type VehicleDailyKmDto,
  type VehicleDailyKmHistoryQuery,
  type VehicleKmBoardDto,
} from '@magguarantee/shared';

import {
  deleteVehicleDailyKm,
  getVehicleDailyKmHistory,
  getVehicleKmBoard,
  getVehicleKmReport,
  setDailyKmExplanation,
  setVehicleDailyKm,
} from '@/lib/api/vehicles';
import { clearedCell, patchBoardCell, savedCell } from '@/lib/km/boardPatch';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import { CLAIMS_KEY } from './useClaims';

export const VEHICLE_KM_KEY = ['vehicles', 'daily-km'] as const;

/**
 * The wniosek live-preview (`GET /claims/preview` — both the new-claim form and
 * the verification modal) resolves its mileage as `Σ VehicleDailyKm.drove` over
 * the period, LIVE on the server. The preview query caches the response for 60 s
 * keyed on its request body, so a weryfikator km-board edit would otherwise be
 * invisible to a preview that was already fetched — the modal would re-prefill
 * the STALE km. Marking every `[...CLAIMS_KEY, 'preview', …]` query stale here
 * (prefix-matches both `useClaimPreview` and `useClaimPreviewExisting`) forces a
 * refetch the next time a preview mounts. Inactive previews are only flagged
 * stale (no refetch) while the verifier is on the board, so this stays cheap.
 */
export const CLAIMS_PREVIEW_KEY = [...CLAIMS_KEY, 'preview'] as const;

/** Stable key for one weekly board/report fetch (keyed by resolved query). */
function boardKey(scope: 'board' | 'report', query: KmBoardQuery) {
  return [...VEHICLE_KM_KEY, scope, query.week ?? query.from ?? 'current'] as const;
}

/**
 * Toggle for the board/report fetch. `enabled` is optional and forwarded to
 * `useQuery`; when OMITTED, `undefined` makes TanStack default to enabled, so
 * existing call sites keep firing exactly as before. Callers that render both
 * the board and the report hook (e.g. `<KmBoardScreen>`) pass `enabled` to gate
 * the mode-irrelevant endpoint — the km-board is `weryfikator`/`admin`-only, so
 * a disabled fetch in `view` mode avoids a spurious 403 for the other roles.
 */
interface KmQueryOptions {
  enabled?: boolean;
}

/**
 * The editable weekly km-board (`GET /vehicles/km-board`). Short stale window
 * so re-stamps / GPS rows propagate quickly; the mutation also reconciles it.
 */
export function useVehicleKmBoard(query: KmBoardQuery, opts?: KmQueryOptions) {
  return useQuery({
    queryKey: boardKey('board', query),
    queryFn: () => getVehicleKmBoard(query),
    staleTime: 15_000,
    enabled: opts?.enabled,
  });
}

/** The read-only weekly km-report (`GET /vehicles/km-report`), role-scoped. */
export function useVehicleKmReport(query: KmBoardQuery, opts?: KmQueryOptions) {
  return useQuery({
    queryKey: boardKey('report', query),
    queryFn: () => getVehicleKmReport(query),
    staleTime: 15_000,
    enabled: opts?.enabled,
  });
}

interface DailyKmVars {
  id: string;
  body: SetVehicleDailyKmDto;
}

/**
 * Upsert one daily-km mark with an OPTIMISTIC cache patch against the currently
 * displayed board envelope. The caller passes the active board query key so we
 * patch exactly the visible week. Success is silent; only `onError` should
 * toast (wired by the caller). `onSettled` invalidates so the server-derived
 * Σ / motion-status reconcile.
 */
export function useSetVehicleDailyKm(
  boardQuery: KmBoardQuery,
  opts?: UseMutationOptions<
    VehicleDailyKmDto,
    Error,
    DailyKmVars,
    { previous: VehicleKmBoardDto | undefined }
  >,
) {
  const qc = useQueryClient();
  const key = boardKey('board', boardQuery);

  return useMutation<
    VehicleDailyKmDto,
    Error,
    DailyKmVars,
    { previous: VehicleKmBoardDto | undefined }
  >({
    mutationFn: ({ id, body }) => setVehicleDailyKm(id, body),
    ...opts,
    onMutate: async (vars, ...rest) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<VehicleKmBoardDto>(key);
      if (previous) {
        // `savedCell` keeps the cell's classification (`guaranteeDay`, the
        // planista's explanation — the upsert never touches it, docs/31 §5.3)
        // and re-derives `lowKm` with the shared rule, so the «poniżej progu»
        // modifier and the tile counts move with the optimistic value; the
        // row Σ is re-summed to 0,1 (docs/34 decision 10).
        const nowIso = new Date().toISOString();
        qc.setQueryData<VehicleKmBoardDto>(
          key,
          patchBoardCell(previous, vars.id, vars.body.date, (cell) =>
            savedCell(cell, vars.body, previous.kmLowThreshold, nowIso),
          ),
        );
      }
      await opts?.onMutate?.(vars, ...rest);
      return { previous };
    },
    onError: (err, vars, ctx, ...rest) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      opts?.onError?.(err, vars, ctx, ...rest);
    },
    onSettled: (data, err, vars, ...rest) => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({
        queryKey: [...VEHICLE_KM_KEY, 'history', vars.id],
      });
      // The km sum feeds the wniosek preview — drop its stale cache too.
      qc.invalidateQueries({ queryKey: CLAIMS_PREVIEW_KEY });
      opts?.onSettled?.(data, err, vars, ...rest);
    },
  });
}

interface ClearDailyKmVars {
  id: string;
  date: string;
}

/**
 * Clears one daily-km mark (`DELETE /vehicles/:id/daily-km?date`). Optimistic
 * mirror of `useSetVehicleDailyKm`: `onMutate` patches the (vehicle, date) cell
 * back to the «not checked» empty state ({ state: null, km: null, notes: null })
 * and recomputes the row Σ km. Rolls back on error; re-fetches board + history
 * on settle so the server-derived Σ / motion-status reconcile. Silent on
 * success — only the caller's `onError` toasts.
 */
export function useClearVehicleDailyKm(
  boardQuery: KmBoardQuery,
  opts?: UseMutationOptions<
    void,
    Error,
    ClearDailyKmVars,
    { previous: VehicleKmBoardDto | undefined }
  >,
) {
  const qc = useQueryClient();
  const key = boardKey('board', boardQuery);

  return useMutation<
    void,
    Error,
    ClearDailyKmVars,
    { previous: VehicleKmBoardDto | undefined }
  >({
    mutationFn: ({ id, date }) => deleteVehicleDailyKm(id, date),
    ...opts,
    onMutate: async (vars, ...rest) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<VehicleKmBoardDto>(key);
      if (previous) {
        // The row goes away with its explanation (docs/13 DELETE daily-km).
        qc.setQueryData<VehicleKmBoardDto>(
          key,
          patchBoardCell(previous, vars.id, vars.date, clearedCell),
        );
      }
      await opts?.onMutate?.(vars, ...rest);
      return { previous };
    },
    onError: (err, vars, ctx, ...rest) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      opts?.onError?.(err, vars, ctx, ...rest);
    },
    onSettled: (data, err, vars, ...rest) => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({
        queryKey: [...VEHICLE_KM_KEY, 'history', vars.id],
      });
      // The km sum feeds the wniosek preview — drop its stale cache too.
      qc.invalidateQueries({ queryKey: CLAIMS_PREVIEW_KEY });
      opts?.onSettled?.(data, err, vars, ...rest);
    },
  });
}

/**
 * One vehicle's daily-km history, newest-first. Enabled only while the history
 * dialog has a target vehicle.
 */
export function useVehicleDailyKmHistory(
  id: string | null | undefined,
  query: VehicleDailyKmHistoryQuery = {},
) {
  return useQuery({
    queryKey: [...VEHICLE_KM_KEY, 'history', id, query.from ?? null, query.to ?? null],
    queryFn: () => getVehicleDailyKmHistory(id as string, query),
    enabled: Boolean(id),
  });
}

interface ExplainVars {
  /** Vehicle id. */
  id: string;
  /** `YYYY-MM-DD` of the explained day. */
  date: string;
  /** The explanation; empty clears it («Usuń wyjaśnienie»). */
  text: string;
}

/**
 * Writes (or, with an empty text, clears) the planista's explanation of one
 * day (`PUT /vehicles/:id/daily-km/:date/explanation`, docs/31 §5.3). Gated by
 * the row's `canExplain` in the UI; the api re-checks the scope.
 *
 * On success the returned explanation (with its real author and time) is
 * written into every cached board / report envelope holding that day, so the
 * cell glyph, the tile and the group counts flip as the dialog closes; then
 * every km query (board, report, history) is invalidated to reconcile. The
 * dialog owns the error UX (inline alert, text kept), hence no global toast.
 */
export function useSetDailyKmExplanation() {
  const qc = useQueryClient();
  return useMutation<VehicleDailyKmDto, Error, ExplainVars>({
    mutationFn: ({ id, date, text }) => setDailyKmExplanation(id, date, { text }),
    meta: SUPPRESS_GLOBAL_ERROR,
    onSuccess: (row, vars) => {
      for (const scope of ['board', 'report'] as const) {
        qc.setQueriesData<VehicleKmBoardDto>(
          { queryKey: [...VEHICLE_KM_KEY, scope] },
          (board) =>
            board
              ? patchBoardCell(board, vars.id, vars.date, (cell) => ({
                  ...cell,
                  explanation: row.explanation,
                }))
              : board,
        );
      }
      void qc.invalidateQueries({ queryKey: VEHICLE_KM_KEY });
    },
  });
}
