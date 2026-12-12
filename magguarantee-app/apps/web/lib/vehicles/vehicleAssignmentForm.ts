// docs/14 §7.9.22 A (stage A «Machine without a planista and a team»,
// 2026-11-13) — the «Planista» / «Zespół» pair of the vehicle form, as pure
// rules: which face the planista field has, what the two selects hold, what
// the request carries and when the one form-wide warning shows.
//
// Both selects need an ANSWER: on create the first option is the «Wybierz…»
// placeholder (`''`), the second the explicit «na razie brak» —
// `ASSIGNMENT_NONE` inside the form, `null` in the body (the service value
// never leaves the form). A placeholder left as it is stays `''` for the
// schema, which refuses it (invalid uuid) → `plannerChoiceRequired` /
// `teamChoiceRequired` under the field.
//
//   A1 create, no answer           — Z1; the form does not go out
//   A2 create, «Bez planisty»      — plannerId: null,  team: id | null (manual)
//   A3 create, planista + team     — plannerId: id,    team: his team (Z2)
//   A4 create, planista, no team   — plannerId: id,    team: id | null (Z3)
//   A5 edit, the vehicle has one   — no plannerId (docs/29 R1), team: Z2 / Z4
//   A6 edit, the vehicle has none  — plannerId only when one is picked (the
//                                    first assignment), team as A2 / A3 / A4
//
// In the multipart body a `null` id is an EMPTY part (`lib/api/vehicleFormData.ts`).
//
// «Tryb uzupełniania danych» (docs/37 decision 2 — a vehicle needs only its
// carrier and plate; docs/14 §19.12.9 W7): a CREATE in the mode (`emptyIsNone`)
// takes an UNANSWERED select («Wybierz…») as «na razie brak» — the same `null`
// in the body, the same «Zespół» face as «Bez planisty» and the same warning.
// No mark: the «Brak planisty» / «Brak zespołu» badges and the departure gate
// already cover it. Strict create and every edit: unchanged.

import type { VehicleTeamField } from './vehicleTeamField';
import {
  vehicleTeamAfterPlannerChange,
  vehicleTeamFieldManual,
  vehicleTeamSubmitValue,
} from './vehicleTeamField';

/** The form-side «na razie brak» of both selects — `null` in the request. */
export const ASSIGNMENT_NONE = '__none__';

/** `id` of the one form-wide `<FieldWarning>` under the pair (§7.9.22 A). */
export const VEHICLE_ASSIGNMENT_WARNING_ID = 'vehicle-assignment-warning';

/**
 * The «Planista» face:
 *   `choose`      — create (every mode): placeholder · «Bez planisty» · planiści, `*`;
 *   `firstAssign` — A6, edit of a vehicle WITHOUT a planista: «Bez planisty» ·
 *                   planiści, no `*`, no placeholder; picking one is the first
 *                   assignment (once — later only a transfer request);
 *   `locked`      — A5, edit of a vehicle WITH a planista: §17.2.2, not in the form.
 */
export type VehiclePlannerFieldMode = 'choose' | 'firstAssign' | 'locked';

export function vehiclePlannerFieldMode(input: {
  isEdit: boolean;
  vehiclePlannerId: string | null | undefined;
}): VehiclePlannerFieldMode {
  if (!input.isEdit) return 'choose';
  return input.vehiclePlannerId ? 'locked' : 'firstAssign';
}

/** A select left on «Wybierz…» (`''`) or not holding anything yet. */
function isUnanswered(value: string | null | undefined): boolean {
  return value === '' || value === undefined;
}

/**
 * The planista the «Zespół» face follows, from the planista select's value
 * (`vehicleTeamField`'s `plannerId`): «Bez planisty» → `null` (no planista),
 * the placeholder / nothing → `''` (no answer yet) — or `null` with
 * `emptyIsNone` (a create in the data-fill mode), an id → the id.
 */
export function plannerChoiceForTeam(
  formValue: string | null | undefined,
  emptyIsNone = false,
): string | null {
  if (formValue === ASSIGNMENT_NONE) return null;
  if (emptyIsNone && isUnanswered(formValue)) return null;
  return formValue ?? '';
}

/** A select's value as the body carries it: «na razie brak» → `null`; the rest as is. */
export function assignmentBodyValue(
  formValue: string | null | undefined,
): string | null | undefined {
  return formValue === ASSIGNMENT_NONE ? null : formValue;
}

/** The selects hold a real id (not the placeholder, not «na razie brak»). */
function isPickedId(value: string | null | undefined): value is string {
  return typeof value === 'string' && value !== '' && value !== ASSIGNMENT_NONE;
}

export interface VehicleAssignmentContext {
  plannerMode: VehiclePlannerFieldMode;
  /** The «Zespół» face for the CURRENT planista choice (`vehicleTeamField`). */
  teamField: VehicleTeamField;
  /**
   * A create in the data-fill mode: an unanswered select is «na razie brak»
   * (`null`). Read only on create (`choose`); an edit never has a placeholder.
   */
  emptyIsNone?: boolean;
}

interface AssignmentValues {
  plannerId?: string | null;
  dispatchTeamId?: string | null;
}

/**
 * The form values the schema validates and the request is built from — run
 * by the form's resolver, so the selects keep their own values on screen:
 *   - `plannerId`: `choose` — «Bez planisty» → `null`, the placeholder stays
 *     `''` (refused by the schema); `firstAssign` — only a picked id, else
 *     absent («Bez planisty» = nothing to do); `locked` — always absent;
 *   - `dispatchTeamId`: Z2 → the planista's team; manual → the pick, «Bez
 *     zespołu» → `null`, the placeholder stays `''`.
 * With `emptyIsNone` (create in the data-fill mode) both placeholders — and
 * the empty team of the Z1 face — go out as `null`, like «na razie brak».
 */
export function vehicleAssignmentSubmitValues<T extends AssignmentValues>(
  values: T,
  ctx: VehicleAssignmentContext,
): T {
  const { plannerId, ...rest } = values;
  const emptyIsNone = ctx.emptyIsNone === true && ctx.plannerMode === 'choose';
  const team = vehicleTeamSubmitValue(ctx.teamField, values.dispatchTeamId);
  const out: AssignmentValues = {
    ...rest,
    dispatchTeamId: emptyIsNone && isUnanswered(team) ? null : assignmentBodyValue(team),
  };
  if (ctx.plannerMode === 'choose') {
    out.plannerId =
      emptyIsNone && isUnanswered(plannerId) ? null : assignmentBodyValue(plannerId);
  } else if (ctx.plannerMode === 'firstAssign' && isPickedId(plannerId)) {
    out.plannerId = plannerId;
  }
  return out as T;
}

/**
 * The one form-wide warning (§7.9.22 A): the form's RESULT is «without an
 * assignment» — the planista answered «Bez planisty», or the manual team
 * «Bez zespołu». An unanswered placeholder does not count — except in a
 * create in the data-fill mode (`emptyIsNone`), where it IS «na razie brak»;
 * a locked planista (A5) is never «none».
 */
export function vehicleAssignmentWarningShown(input: {
  plannerMode: VehiclePlannerFieldMode;
  plannerValue: string | null | undefined;
  teamField: VehicleTeamField;
  teamValue: string | null | undefined;
  emptyIsNone?: boolean;
}): boolean {
  const emptyIsNone = input.emptyIsNone === true && input.plannerMode === 'choose';
  const none = (value: string | null | undefined) =>
    value === ASSIGNMENT_NONE || (emptyIsNone && isUnanswered(value));
  const plannerNone = input.plannerMode !== 'locked' && none(input.plannerValue);
  const teamNone = vehicleTeamFieldManual(input.teamField) && none(input.teamValue);
  return plannerNone || teamNone;
}

/**
 * The «Zespół» value right after the planista select changes (T2 rule
 * `vehicleTeamAfterPlannerChange`): Z2 — his team; a manual face starts over —
 * the «Wybierz…» placeholder on create, «Bez zespołu» on edit (A6). Back to
 * «Bez planisty» on edit = back to the vehicle's own state, which A6 shows
 * prefilled with its current team — so that team returns instead of being
 * cleared by a pick the operator took back.
 */
export function teamValueAfterPlannerChange(input: {
  mode: 'create' | 'edit';
  plannerValue: string;
  teamField: VehicleTeamField;
  /** Edit — the vehicle's stored `dispatchTeamId`. */
  vehicleTeamId?: string | null;
}): string {
  if (input.mode === 'create') return vehicleTeamAfterPlannerChange(input.teamField, '');
  const manualStart =
    input.plannerValue === ASSIGNMENT_NONE
      ? (input.vehicleTeamId ?? ASSIGNMENT_NONE)
      : ASSIGNMENT_NONE;
  return vehicleTeamAfterPlannerChange(input.teamField, manualStart);
}

/** The edit form's seed of the pair (§7.9.22 A5 / A6). */
export function vehicleAssignmentEditSeed(vehicle: {
  plannerId: string | null;
  dispatchTeamId: string | null;
}): AssignmentValues {
  return {
    // A6 starts on «Bez planisty»; A5 does not hold the planista at all.
    ...(vehicle.plannerId === null ? { plannerId: ASSIGNMENT_NONE } : {}),
    // No team → «Bez zespołu» (the manual select has no placeholder on edit).
    dispatchTeamId: vehicle.dispatchTeamId ?? ASSIGNMENT_NONE,
  };
}
