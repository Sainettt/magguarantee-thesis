// The «Zespół» field of the vehicle form (docs/14 §7.9.20 A, Teams T2,
// 2026-11-13): a vehicle belongs to its planista's ACTIVE team, nobody picks it
// by hand; only a planista without one (no team, or an inactive one) leaves
// the manual choice — on create AND on edit. Which face the field shows, and
// what goes into `dispatchTeamId`, is decided here so it is unit-tested
// without rendering.
//
//   Z1 `pickPlanner` — create, the planista has no answer yet: locked «—»,
//                      «choose the planista first»;
//   Z2 `fromPlanner` — create or edit, the planista has an active team: locked
//                      team name + the dispatcher preview;
//   Z3 / Z4 `manual` — create (Z3) / edit (Z4), the planista has no active
//                      team: the <SearchSelect> (edit: prefilled with the vehicle's
//                      team) + a hint naming why;
//   `noPlanner`      — no planista at all (§7.9.22 A, stage A 2026-11-13):
//                      create «Bez planisty (na razie)» (A2), or the edit of a
//                      vehicle without one while no planista is picked (A6) —
//                      the same manual <SearchSelect>, hint «Planista nie jest
//                      wybrany».
//
// Every manual face (Z3 / Z4 / `noPlanner`) offers «Bez zespołu (na razie)»
// next to the teams; the form-side values and the body live in
// `vehicleAssignmentForm.ts`.
//
// The rule «his team counts only while it is active» is the shared
// `effectivePlannerTeam` — never re-derived here.
//
// Where the planista's team comes from: `/lookups/planisci` when it lists him;
// on EDIT, otherwise, the vehicle's own `planner.team` (T3, 2026-11-13 — the
// raw membership, reported for a deactivated planista too, whom the lookup
// does not list). So the edit of such a vehicle shows the face the api will
// apply (Z2 when his team is active) instead of an unconditional manual pick.
// The lookup still wins when it has him: it is re-read on every team change
// (live `user`), the vehicle only on `vehicle`.
//
// THE BODY: in Z2 the form keeps sending the planista's team id — allowed by
// the contract (the api forces that team anyway and ignores whatever came),
// and a stale lookup then meets a 422 rather than a silently team-less
// vehicle. Since stage A `dispatchTeamId` is optional / nullable in both form
// schemas (`null` = «Bez zespołu»).

import {
  effectivePlannerTeam,
  type LookupPlannerDto,
  type PlannerTeamDto,
  type TeamRefDto,
} from '@magguarantee/shared';

export type VehicleTeamField =
  /** Z1 — create, the planista has no answer yet. */
  | { kind: 'pickPlanner' }
  /** The planiści lookup has not answered yet — the face is not known. */
  | { kind: 'loading' }
  /** Z2 — the planista's active team; the field is locked. */
  | { kind: 'fromPlanner'; team: TeamRefDto }
  /**
   * Z3 (create) / Z4 (edit) — manual choice. `inactiveTeam` names the
   * planista's team when it exists but is inactive (the hint says so), `null`
   * when he has none (or the planista is unknown to the lookup).
   */
  | { kind: 'manual'; inactiveTeam: string | null }
  /** No planista (A2 / A6) — manual choice, nobody to follow. */
  | { kind: 'noPlanner' };

export interface VehicleTeamFieldInput {
  mode: 'create' | 'edit';
  /**
   * The planista the team follows: create / A6 — the form's choice, edit with
   * a planista (A5) — `vehicle.plannerId` (locked, docs/29 R1). `null` = NO
   * planista (create: the answer «Bez planisty (na razie)»; edit: a vehicle
   * without one). `''` / `undefined` = no answer yet — Z1 on create, the same
   * as `null` on edit (an edit always has an answer).
   */
  plannerId: string | null | undefined;
  /** `/lookups/planisci`; `undefined` while it loads or after it failed. */
  planners: readonly LookupPlannerDto[] | undefined;
  /** The lookup failed — fall back to the manual choice (the api stays authoritative). */
  plannersFailed?: boolean;
  /**
   * Edit only — `vehicle.planner.team`: the vehicle's planista's raw team
   * (`null` = in no team). Used when the lookup does not tell (he is not
   * listed — deactivated —, it is still loading or it failed). `undefined` —
   * not known (create, A6, or an api from before T3).
   */
  plannerTeam?: PlannerTeamDto | null;
}

/** The face for a known raw team of the planista (`null` = in no team). */
function faceForTeam(raw: PlannerTeamDto | null): VehicleTeamField {
  const team = effectivePlannerTeam(raw);
  if (team) return { kind: 'fromPlanner', team: { id: team.id, name: team.name } };
  return { kind: 'manual', inactiveTeam: raw ? raw.name : null };
}

export function vehicleTeamField({
  mode,
  plannerId,
  planners,
  plannersFailed = false,
  plannerTeam,
}: VehicleTeamFieldInput): VehicleTeamField {
  // «Bez planisty» (create, A2) / a vehicle without one (edit, A6): nobody to
  // follow — the manual choice, with «Bez zespołu».
  if (plannerId === null) return { kind: 'noPlanner' };
  if (!plannerId) {
    // Create: the team follows the planista, so he comes first.
    return mode === 'create' ? { kind: 'pickPlanner' } : { kind: 'noPlanner' };
  }
  const listed = planners?.find((p) => p.id === plannerId);
  if (listed) return faceForTeam(listed.team);
  // Not in the lookup (it lists active users only — e.g. a deactivated
  // planista on an edited vehicle), or the lookup has not answered: on edit
  // the vehicle itself names his team.
  if (mode === 'edit' && plannerTeam !== undefined) return faceForTeam(plannerTeam);
  if (!planners) {
    return plannersFailed ? { kind: 'manual', inactiveTeam: null } : { kind: 'loading' };
  }
  // His team is unknown here — the manual choice (the api stays authoritative).
  return { kind: 'manual', inactiveTeam: null };
}

/** The field is a read-only, lock-marked input (Z1, Z2) — no «*», no select. */
export function vehicleTeamFieldLocked(field: VehicleTeamField): boolean {
  return field.kind === 'pickPlanner' || field.kind === 'fromPlanner';
}

/** The field is the manual <SearchSelect> (Z3 / Z4 / no planista) — «Bez zespołu» is an answer. */
export function vehicleTeamFieldManual(field: VehicleTeamField): boolean {
  return field.kind === 'manual' || field.kind === 'noPlanner';
}

/**
 * The `dispatchTeamId` the save carries, still in FORM terms (the
 * «Bez zespołu» marker is turned into `null` by `vehicleAssignmentForm.ts`):
 * in Z2 the planista's team (whatever the form holds — the value may be stale
 * or empty), otherwise the form's own value untouched (the manual <SearchSelect>, or
 * the edit's prefill while the lookup loads; `''` stays `''`, so the
 * «choose an answer» error is the one the operator sees).
 */
export function vehicleTeamSubmitValue(
  field: VehicleTeamField,
  formValue: string | null | undefined,
): string | null | undefined {
  if (field.kind === 'fromPlanner') return field.team.id;
  return formValue;
}

/**
 * The form's `dispatchTeamId` right after the planista changes: Z2 puts the
 * planista's team in, every other face starts the choice over with
 * `manualStart` — `''` (the «Wybierz…» placeholder) on create (§7.9.20 A /
 * §7.9.22 A); the edit (A6) passes its own start, see
 * `teamValueAfterPlannerChange`.
 */
export function vehicleTeamAfterPlannerChange(
  field: VehicleTeamField,
  manualStart = '',
): string {
  return field.kind === 'fromPlanner' ? field.team.id : manualStart;
}
