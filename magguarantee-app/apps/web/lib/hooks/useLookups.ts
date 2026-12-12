'use client';

// TanStack Query hooks for /lookups/*. Cache-friendly: the people lists
// barely change in a session so we set a 5-min staleTime.

import { useQuery } from '@tanstack/react-query';

import {
  listCarrierLookups,
  listDyspozytorzy,
  listOpiekuni,
  listPlanisci,
  listPlannerLiders,
  listTeamLookups,
  listTransferTargets,
} from '@/lib/api/lookups';

const STALE = 5 * 60_000;

/**
 * Root of every people / team picker (`/lookups/*` here, `TEAM_LOOKUPS_KEY` in
 * useTeams, `LOOKUP_USERS_KEY` in useAudit). The live `user` topic invalidates
 * the whole prefix (`lib/live/topics.ts`), so a new picker key must stay under it.
 */
export const LOOKUPS_KEY = ['lookups'] as const;

/** Prefix of every planista picker — an approved transfer invalidates it. */
export const PLANISCI_LOOKUP_KEY = [...LOOKUPS_KEY, 'planisci'] as const;

export function usePlanisci() {
  return useQuery({
    queryKey: PLANISCI_LOOKUP_KEY,
    queryFn: listPlanisci,
    staleTime: STALE,
  });
}

/**
 * docs/29 U2 — transfer targets for one vehicle (active planisci minus its
 * current planista). Short staleTime: who the current planista is changes
 * with every approved transfer, and a stale list would offer a target the
 * api then refuses (422 PLANNER_TRANSFER_TARGET_INVALID).
 */
export function useTransferTargets(
  vehicleId: string | null | undefined,
  opts: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: [...PLANISCI_LOOKUP_KEY, 'transfer-targets', vehicleId ?? null],
    queryFn: () => listTransferTargets(vehicleId as string),
    enabled: Boolean(vehicleId) && (opts.enabled ?? true),
    staleTime: 30_000,
  });
}

/** docs/29 U9 — planista leaders for the admin UserSheet «Przełożony (lider)». */
export function usePlannerLiders(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: [...PLANISCI_LOOKUP_KEY, 'liders'],
    queryFn: listPlannerLiders,
    enabled: opts.enabled ?? true,
    staleTime: STALE,
  });
}

/** The dyspozytor picker — a team save invalidates it (each row names his teams). */
export const DYSPOZYTORZY_LOOKUP_KEY = [...LOOKUPS_KEY, 'dyspozytor'] as const;

/**
 * Active dyspozytorzy with their teams (`LookupDispatcherListDto`, T3) — the
 * «Dyspozytorzy» field of the admin TeamSheet. A roster save publishes the
 * live `user` topic, which re-reads every key under `LOOKUPS_KEY` in other
 * tabs; the saving tab invalidates it itself (`useTeams`), so the «także w: …»
 * hints are never stale.
 */
export function useDyspozytorzy() {
  return useQuery({
    queryKey: DYSPOZYTORZY_LOOKUP_KEY,
    queryFn: listDyspozytorzy,
    staleTime: STALE,
  });
}

/**
 * The «Przewoźnik» picker (docs/41 §4.3, docs/14 §26.7). Not under
 * `CARRIERS_KEY`: the live `carrier` and `vehicle` topics name it themselves
 * (`lib/live/topics.ts` — its «Do uzupełnienia» badge follows the fleet's
 * marks too).
 */
export const CARRIERS_LOOKUP_KEY = [...LOOKUPS_KEY, 'carriers'] as const;

/**
 * Every live carrier of the caller's scope, for `<CarrierSelect>`. No
 * `staleTime` (unlike the people pickers): a carrier is created, archived or
 * gets / loses a mark with any fleet save, and the saving tab invalidates only
 * `CARRIERS_KEY` — so each time the picker mounts (a create form opens) the
 * list is re-read, shown from the cache meanwhile. One GET per open.
 */
export function useCarrierLookups(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: CARRIERS_LOOKUP_KEY,
    queryFn: listCarrierLookups,
    enabled: opts.enabled ?? true,
  });
}

export function useOpiekuni() {
  return useQuery({
    queryKey: [...LOOKUPS_KEY, 'opiekuni'],
    queryFn: listOpiekuni,
    staleTime: STALE,
  });
}

// Phase 11 — dispatch-team picker for the vehicle form. The query key matches
// `TEAM_LOOKUPS_KEY` in useTeams.ts so the admin Team-CRUD mutations invalidate
// this dropdown (a new/renamed/(de)activated team appears here immediately).
export function useTeamLookups() {
  return useQuery({
    queryKey: [...LOOKUPS_KEY, 'teams'],
    queryFn: listTeamLookups,
    staleTime: STALE,
  });
}
