// Pure logic of the vehicle moves a team save triggers (docs/14 §7.9.20 B, C,
// G — Teams T2, 2026-11-13): a planista JOINING an active team (added, moved in,
// or the team reactivated) brings his vehicles into it, after a confirmation.
// The server decides what really moves (`POST /teams/planner-impact`, the same
// rule and query as the save); this module only builds the preview request,
// reads its answer and words the side lines of the `TeamSheet`. Kept out of
// the components so it is unit-tested (vitest runs `.ts` only).

import type {
  LookupPlannerDto,
  TeamMemberDto,
  TeamPlannerImpactDto,
  TeamPlannerImpactRequestDto,
} from '@magguarantee/shared';

import { personLabel } from './teamRoster';

/** The roster / status keys of the save body the preview stands in front of. */
export interface TeamSaveShape {
  /** `active` after the save; absent = unchanged (`true` for a new team). */
  active?: boolean;
  /** The planiści roster sent; absent = untouched (PATCH without the key). */
  plannerIds?: readonly string[];
}

/**
 * The body of `POST /teams/planner-impact` for a save — it MIRRORS the save:
 * the same `plannerIds` key (present only when the save sends it) and the same
 * `active`. `teamId = null` — the team is being created.
 *
 * `null` = no preview needed, save at once — only when the body itself rules a
 * move out, regardless of the server state:
 *   - the team ends up inactive (rule 6: an inactive team takes no vehicles —
 *     the sheet shows `inactiveNoMove` instead of the dialog);
 *   - a new team with no planiści.
 * Everything else asks the server (its roster / `active` may differ from what
 * this tab saw — e.g. a PATCH `active: true` of a team deactivated meanwhile).
 */
export function plannerImpactRequest(
  teamId: string | null,
  save: TeamSaveShape,
): TeamPlannerImpactRequestDto | null {
  const activeAfter = save.active ?? (teamId === null ? true : undefined);
  if (activeAfter === false) return null;
  if (teamId === null) {
    const plannerIds = save.plannerIds ?? [];
    if (plannerIds.length === 0) return null;
    return {
      plannerIds: [...plannerIds],
      ...(save.active !== undefined ? { active: save.active } : {}),
    };
  }
  return {
    teamId,
    ...(save.plannerIds !== undefined ? { plannerIds: [...save.plannerIds] } : {}),
    ...(save.active !== undefined ? { active: save.active } : {}),
  };
}

/** The preview of `POST /teams/:id/reactivate` (§7.9.20 G). */
export function reactivationImpactRequest(teamId: string): TeamPlannerImpactRequestDto {
  return { teamId, active: true };
}

/** A non-empty preview → the «Przenieść ciągniki…?» dialog; empty → save without it. */
export function needsMoveConfirmation(impact: TeamPlannerImpactDto): boolean {
  return impact.length > 0;
}

/** All vehicles a preview moves (the reactivation dialog shows one number). */
export function impactVehicleTotal(impact: TeamPlannerImpactDto): number {
  return impact.reduce((sum, row) => sum + row.vehicleCount, 0);
}

/** One line of the move dialog: a planista × a source team (`from: null` = without a team). */
export interface MoveLine {
  key: string;
  name: string;
  count: number;
  from: string | null;
}

/** The dialog lines, in the server's order (planista, then source team, `null` last). */
export function moveLines(impact: TeamPlannerImpactDto): MoveLine[] {
  return impact.map((row) => ({
    key: `${row.planner.id}:${row.fromTeam?.id ?? 'none'}`,
    name: personLabel(row.planner),
    count: row.vehicleCount,
    from: row.fromTeam?.name ?? null,
  }));
}

/**
 * `teams.fields.inactiveNoMove` under the move box: the team is saved inactive
 * and has planiści — their vehicles stay where they are until it is activated.
 */
export function showInactiveNoMove(active: boolean, plannerIds: readonly string[]): boolean {
  return !active && plannerIds.length > 0;
}

export interface PlannerRemoval {
  id: string;
  /** `name ?? login`. */
  name: string;
}

/**
 * The `teams.fields.plannerRemoved` lines (§7.9.20 C): planiści of the stored
 * roster the admin took off, in roster order. Their vehicles stay in this
 * (last) team, inactive or not. Skipped — one the lookup already places in
 * ANOTHER team (moved away meanwhile; that move covered his vehicles). While
 * the lookup loads, every removed member is listed (the roster names him).
 */
export function plannerRemovals(
  roster: readonly TeamMemberDto[],
  lookup: readonly LookupPlannerDto[] | undefined,
  teamId: string,
  selected: readonly string[],
): PlannerRemoval[] {
  const chosen = new Set(selected);
  const byId = new Map((lookup ?? []).map((planner) => [planner.id, planner]));
  const removals: PlannerRemoval[] = [];
  for (const member of roster) {
    if (chosen.has(member.id)) continue;
    const listed = byId.get(member.id);
    if (listed?.team && listed.team.id !== teamId) continue;
    removals.push({ id: member.id, name: personLabel(listed ?? member) });
  }
  return removals;
}

/** What the «Aktywować zespół?» dialog shows under its body (§7.9.20 G). */
export type ReactivationPreview =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'none' }
  | { kind: 'count'; count: number };

/**
 * Reads the reactivation preview query. «Aktywuj» is enabled only once the
 * number is known (`none` / `count`): without it the confirmation would not be
 * informed. An error stays an error until the dialog is opened again.
 */
export function reactivationPreview(q: {
  isPending: boolean;
  isError: boolean;
  data: TeamPlannerImpactDto | undefined;
}): ReactivationPreview {
  if (q.isError) return { kind: 'error' };
  if (q.isPending || !q.data) return { kind: 'loading' };
  const count = impactVehicleTotal(q.data);
  return count > 0 ? { kind: 'count', count } : { kind: 'none' };
}

/** «Aktywuj» stays disabled until the preview answered. */
export function reactivationConfirmDisabled(preview: ReactivationPreview): boolean {
  return preview.kind === 'loading' || preview.kind === 'error';
}
