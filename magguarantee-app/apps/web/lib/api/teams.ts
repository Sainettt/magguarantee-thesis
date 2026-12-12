// Phase 11 — Typed API wrappers for /api/v1/teams/* (admin CRUD) and the
// /api/v1/lookups/teams dropdown. A `Team` («zespół», name like `1.23`) is
// company-wide since 2026-11-12 with two rosters — dyspozytorzy (they see the
// vehicles assigned to the team) and planiści (`plannerIds`; one team per
// planista, adding him to another team moves him). Maintained by `admin`.
// Since T2 (2026-11-13) a vehicle follows its planista's active team: a save
// that brings planiści into an active team moves their vehicles, previewed
// first by `previewTeamPlannerImpact`.
//
// `Team` uses an `active` flag (NOT a `deletedAt` soft-delete). Hard-delete is
// guarded server-side — a team referenced by users/vehicles 409s; deactivate
// via the `active=false` toggle instead.

import type {
  CreateTeamDto,
  DeleteWithReasonDto,
  LookupTeamListDto,
  TeamDto,
  TeamFilters,
  TeamListDto,
  TeamPlannerImpactDto,
  TeamPlannerImpactRequestDto,
  UpdateTeamDto,
} from '@magguarantee/shared';

import { apiJson } from './client';
import { toQuery } from './query';

// ─── Admin CRUD (/teams) ─────────────────────────────────

export function listTeams(filters: TeamFilters = {}): Promise<TeamListDto> {
  return apiJson<TeamListDto>(
    `/teams${toQuery({ active: filters.active, q: filters.q })}`,
    { method: 'GET' },
  );
}

export function getTeam(id: string): Promise<TeamDto> {
  return apiJson<TeamDto>(`/teams/${id}`, { method: 'GET' });
}

export function createTeam(body: CreateTeamDto): Promise<TeamDto> {
  return apiJson<TeamDto>('/teams', { method: 'POST', json: body });
}

export function updateTeam(id: string, body: UpdateTeamDto): Promise<TeamDto> {
  return apiJson<TeamDto>(`/teams/${id}`, { method: 'PATCH', json: body });
}

export function deactivateTeam(id: string): Promise<TeamDto> {
  return apiJson<TeamDto>(`/teams/${id}/deactivate`, { method: 'POST' });
}

export function reactivateTeam(id: string): Promise<TeamDto> {
  return apiJson<TeamDto>(`/teams/${id}/reactivate`, { method: 'POST' });
}

/**
 * `POST /teams/planner-impact` (T2, 2026-11-13) — read-only preview of the
 * vehicles the save described by `body` would move into the team, one row per
 * planista × source team; `[]` = nothing moves. The body mirrors the save
 * (`teamId` absent = create; `plannerIds` / `active` absent = unchanged); the
 * reactivation preview is `{ teamId, active: true }`. 404 for an unknown team.
 */
export function previewTeamPlannerImpact(
  body: TeamPlannerImpactRequestDto,
): Promise<TeamPlannerImpactDto> {
  return apiJson<TeamPlannerImpactDto>('/teams/planner-impact', {
    method: 'POST',
    json: body,
  });
}

/** Hard-delete — guarded server-side (409 if referenced). Admin only. */
export function hardDeleteTeam(
  id: string,
  body: DeleteWithReasonDto,
): Promise<void> {
  return apiJson<void>(`/teams/${id}`, { method: 'DELETE', json: body });
}

// ─── Lookup (/lookups/teams) ─────────────────────────────

/**
 * Compact teams for the vehicle-form dropdown. Carries each team's dispatcher
 * roster (with the per-dispatcher `active` flag) so the form renders a member
 * preview without a second round-trip.
 */
export function listTeamLookups(): Promise<LookupTeamListDto> {
  return apiJson<LookupTeamListDto>('/lookups/teams', { method: 'GET' });
}
