'use client';

// Phase 11 — TanStack Query hooks for /teams (admin CRUD). The lookup hook
// (`useTeamLookups`) lives in useLookups.ts to sit with the other people-
// pickers; this file owns the mutable CRUD list (`useTeams`) + mutations.
//
// Mutating a team can change the dispatcher roster a vehicle shows
// (`Vehicle.dispatchTeam` is embedded on the vehicle + fleet payloads), so
// every mutation invalidates the vehicles + fleet caches too — otherwise an
// admin renaming a team or moving a dispatcher would see stale rosters in the
// vehicle modals until a hard refresh. The lookup cache is invalidated so the
// vehicle-form dropdown reflects new/renamed/(de)activated teams immediately.
//
// 2026-11-12 — `/lookups/planisci` carries each planista's team, so it is
// invalidated as well: the tab that saved skips its own live echo (topic
// `user`, which re-reads all of `['lookups']` in OTHER tabs), and the
// «obecnie: {team}» hints of the TeamSheet would otherwise stay stale.
//
// 2026-11-13 (T2) — a vehicle follows its planista's ACTIVE team, so a create /
// update / reactivation that brings planiści into an active team MOVES their
// vehicles (the api publishes `user` + `vehicle`; this tab skips its own echo).
// The invalidator therefore also refreshes the staff fleet boards (the
// dyspozytor's board is scoped by team) and the transfer requests (`toPlanner.
// team` names the team an approval moves into). The preview of such a move,
// `POST /teams/planner-impact`, is a mutation in the TeamSheet (asked on
// «Zapisz») and a query in the reactivation dialog (asked on open).
//
// 2026-11-13 (T3) — a dyspozytor may be in several teams and
// `/lookups/dyspozytor` lists them per row («także w: …» in the TeamSheet), so
// that lookup is invalidated too, for the same own-echo reason.

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  CreateTeamDto,
  DeleteWithReasonDto,
  TeamDto,
  TeamFilters,
  TeamPlannerImpactDto,
  TeamPlannerImpactRequestDto,
  UpdateTeamDto,
} from '@magguarantee/shared';

import {
  createTeam,
  deactivateTeam,
  getTeam,
  hardDeleteTeam,
  listTeams,
  previewTeamPlannerImpact,
  reactivateTeam,
  updateTeam,
} from '@/lib/api/teams';
import { PLANNER_TRANSFERS_KEY } from '@/lib/hooks/plannerTransferKeys';
import { DYSPOZYTOR_FLEET_KEY } from '@/lib/hooks/useDyspozytorFleet';
import {
  DYSPOZYTORZY_LOOKUP_KEY,
  PLANISCI_LOOKUP_KEY,
} from '@/lib/hooks/useLookups';
import { MY_FLEET_KEY } from '@/lib/hooks/useMyFleet';
import { OPIEKUN_KEY } from '@/lib/hooks/useOpiekunFleet';
import { PLANISTA_FLEET_KEY } from '@/lib/hooks/usePlanistaFleet';
import { VEHICLES_KEY } from '@/lib/hooks/useVehicles';
import {
  SUPPRESS_GLOBAL_ERROR,
  type MutationMetaOptions,
} from '@/lib/query/globalErrors';

export const TEAMS_KEY = ['teams'] as const;
export const TEAM_LOOKUPS_KEY = ['lookups', 'teams'] as const;

export function useTeams(filters: TeamFilters = {}) {
  return useQuery({
    queryKey: [...TEAMS_KEY, 'list', filters],
    queryFn: () => listTeams(filters),
  });
}

export function useTeam(id: string | null | undefined) {
  return useQuery({
    queryKey: [...TEAMS_KEY, 'detail', id],
    queryFn: () => getTeam(id as string),
    enabled: Boolean(id),
  });
}

/**
 * The reactivation preview's key. Deliberately NOT under `TEAMS_KEY`: the
 * reactivation's own invalidation would refetch it while the dialog is still
 * open (a wasted request whose answer — now `[]` — nobody reads).
 */
export const TEAM_PLANNER_IMPACT_KEY = ['team-planner-impact'] as const;

/** Invalidates everything a team change can touch: the CRUD list, the lookup
 *  dropdown, the planiści and dyspozytorzy lookups (each row names his
 *  team / teams), the vehicle /
 *  fleet payloads that embed `dispatchTeam` (T2: the vehicles themselves may
 *  have moved) and the transfer requests (`toPlanner.team`). */
function useTeamInvalidator() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: TEAMS_KEY });
    qc.invalidateQueries({ queryKey: TEAM_LOOKUPS_KEY });
    // Exact: the transfer-target / lider pickers under the same prefix carry
    // no team.
    qc.invalidateQueries({ queryKey: PLANISCI_LOOKUP_KEY, exact: true });
    qc.invalidateQueries({ queryKey: DYSPOZYTORZY_LOOKUP_KEY });
    qc.invalidateQueries({ queryKey: VEHICLES_KEY });
    qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
    qc.invalidateQueries({ queryKey: PLANISTA_FLEET_KEY });
    qc.invalidateQueries({ queryKey: DYSPOZYTOR_FLEET_KEY });
    qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
    qc.invalidateQueries({ queryKey: PLANNER_TRANSFERS_KEY });
  };
}

/**
 * `POST /teams/planner-impact` on «Zapisz» of the TeamSheet (§7.9.20 B) —
 * read-only, but asked imperatively, so a mutation. The caller awaits it in a
 * try/catch and toasts its own error (`teams.moveVehicles.previewError`).
 */
export function useTeamPlannerImpactPreview() {
  return useMutation<TeamPlannerImpactDto, Error, TeamPlannerImpactRequestDto>({
    meta: SUPPRESS_GLOBAL_ERROR,
    mutationFn: previewTeamPlannerImpact,
  });
}

/**
 * The reactivation preview of the «Aktywować zespół?» dialog (§7.9.20 G):
 * asked each time the dialog opens — `askId` (bumped by the host on every
 * open) makes each open a NEW query, so it starts pending (skeleton, «Aktywuj»
 * off) instead of showing the last answer or the last error while refetching.
 * No retry (the error disables «Aktywuj»; reopening asks again), no global
 * toast (the dialog shows the error inline), `gcTime: 0` (nothing to keep).
 */
export function useReactivationImpact(
  body: TeamPlannerImpactRequestDto | null,
  opts: { enabled: boolean; askId: number },
) {
  return useQuery({
    queryKey: [...TEAM_PLANNER_IMPACT_KEY, body, opts.askId],
    queryFn: () => previewTeamPlannerImpact(body as TeamPlannerImpactRequestDto),
    enabled: opts.enabled && body !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    meta: SUPPRESS_GLOBAL_ERROR,
  });
}

export function useCreateTeam(
  opts?: UseMutationOptions<TeamDto, Error, CreateTeamDto>,
) {
  const invalidate = useTeamInvalidator();
  return useMutation({
    mutationFn: createTeam,
    ...opts,
    onSuccess: (...args) => {
      invalidate();
      opts?.onSuccess?.(...args);
    },
  });
}

export function useUpdateTeam(
  opts?: UseMutationOptions<
    TeamDto,
    Error,
    { id: string; body: UpdateTeamDto }
  >,
) {
  const invalidate = useTeamInvalidator();
  return useMutation({
    mutationFn: ({ id, body }) => updateTeam(id, body),
    ...opts,
    onSuccess: (...args) => {
      invalidate();
      opts?.onSuccess?.(...args);
    },
  });
}

export function useDeactivateTeam(opts?: MutationMetaOptions) {
  const invalidate = useTeamInvalidator();
  return useMutation({
    meta: opts?.meta,
    mutationFn: deactivateTeam,
    onSuccess: invalidate,
  });
}

export function useReactivateTeam(opts?: MutationMetaOptions) {
  const invalidate = useTeamInvalidator();
  return useMutation({
    meta: opts?.meta,
    mutationFn: reactivateTeam,
    onSuccess: invalidate,
  });
}

/** Hard-delete — admin only; guarded server-side (409 if referenced). */
export function useHardDeleteTeam(opts?: MutationMetaOptions) {
  const invalidate = useTeamInvalidator();
  return useMutation({
    meta: opts?.meta,
    mutationFn: ({ id, body }: { id: string; body: DeleteWithReasonDto }) =>
      hardDeleteTeam(id, body),
    onSuccess: invalidate,
  });
}
