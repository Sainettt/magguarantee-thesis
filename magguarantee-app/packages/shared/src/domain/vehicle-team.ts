// «Ciągnik należy do zespołu swojego planisty» — the ONE rule for which team a
// vehicle (`Vehicle.dispatchTeamId`) is in (stage T2 of the company-wide teams,
// user decisions 2026-11-12/13; docs/04 `Vehicle` invariants, docs/13
// «Vehicles» / «Teams»).
//
//   - The planista's team = his `team_members` row (kind=planista), ONLY when
//     that team is ACTIVE. A planista in no team, or in an INACTIVE team, is
//     «bez zespołu». His own `active` / `deletedAt` do not matter (a
//     deactivated planista in an active team still has that team) — the same
//     condition as the data migration `20261113120000_vehicle_team_follows_planner`.
//   - The planista has a team → the vehicle's team IS that team. Nobody picks it
//     by hand, not even an admin: a value the client sends is ignored.
//   - The planista has no team → the old manual choice stays (create and edit).
//   - No planista at all (revised 2026-11-13, stage A — a vehicle may be
//     created without one) → the manual choice too, and it may be EMPTY
//     (`null`, «Bez zespołu»). The first planista set later (edit form) brings
//     his active team along by the same rule.
//
// The bulk moves (a planista joins a team, a team is reactivated, an approved
// transfer) live in the api; they use `effectivePlannerTeam` for the same
// "active team only" reading.
//
// Pure TypeScript: no Prisma, no Nest, no clock reads.

/** A planista's team as the lookups / repositories carry it. */
export interface PlannerTeamLike {
  id: string;
  active: boolean;
}

/**
 * The team that drives a vehicle's team: the planista's team when it is
 * ACTIVE, else `null` (= «bez zespołu»).
 */
export function effectivePlannerTeam<T extends PlannerTeamLike>(
  team: T | null | undefined,
): T | null {
  return team && team.active ? team : null;
}

/**
 * Where the vehicle's team came from: `planner` — forced from the planista's
 * team; `manual` — the planista has no team, the request's value is used.
 */
export type VehicleTeamSource = 'planner' | 'manual';

/** What to write into `Vehicle.dispatchTeamId` on create. */
export interface VehicleTeamOnCreate {
  /** The team to store. `null` only for a manual create without a value. */
  teamId: string | null;
  source: VehicleTeamSource;
  /**
   * The request carried a team that differs from the planista's team and was
   * ignored (a form opened before T2 — stale tab).
   */
  ignoredRequestedTeamId: string | null;
}

/**
 * Create: the planista's team wins over whatever the client sent; without one
 * the request's value is used (the api still checks it exists and is active).
 *
 * @param plannerTeamId — the EFFECTIVE team of the vehicle's planista
 *   ({@link effectivePlannerTeam}), `null` when he has none or the vehicle is
 *   created without a planista.
 * @param requestedTeamId — `dispatchTeamId` of the request (absent =
 *   `undefined`, «Bez zespołu» = `null`; both store `null` in manual mode).
 */
export function resolveVehicleTeamOnCreate(
  plannerTeamId: string | null,
  requestedTeamId: string | null | undefined,
): VehicleTeamOnCreate {
  if (plannerTeamId !== null) {
    return {
      teamId: plannerTeamId,
      source: 'planner',
      ignoredRequestedTeamId: ignoredValue(plannerTeamId, requestedTeamId),
    };
  }
  return { teamId: requestedTeamId ?? null, source: 'manual', ignoredRequestedTeamId: null };
}

/** What to do with `Vehicle.dispatchTeamId` on an edit. */
export interface VehicleTeamOnUpdate {
  /**
   * The value to write; `undefined` = leave the column as it is (nothing to
   * change, or a manual edit that did not touch the team).
   */
  teamId: string | null | undefined;
  source: VehicleTeamSource;
  /** See {@link VehicleTeamOnCreate.ignoredRequestedTeamId}. */
  ignoredRequestedTeamId: string | null;
}

/**
 * Edit: with a planista's team the request's value is ignored and the vehicle
 * is brought to that team when it differs (any save re-aligns it); without one
 * the request's value is applied as before (`undefined` = untouched).
 *
 * @param plannerTeamId — the EFFECTIVE team of the vehicle's planista, `null`
 *   when he has none or the vehicle has no planista.
 * @param currentTeamId — `Vehicle.dispatchTeamId` before the edit.
 * @param requestedTeamId — `dispatchTeamId` of the PATCH (absent = `undefined`).
 */
export function resolveVehicleTeamOnUpdate(
  plannerTeamId: string | null,
  currentTeamId: string | null,
  requestedTeamId: string | null | undefined,
): VehicleTeamOnUpdate {
  if (plannerTeamId !== null) {
    return {
      teamId: plannerTeamId === currentTeamId ? undefined : plannerTeamId,
      source: 'planner',
      ignoredRequestedTeamId: ignoredValue(plannerTeamId, requestedTeamId),
    };
  }
  return { teamId: requestedTeamId, source: 'manual', ignoredRequestedTeamId: null };
}

// ── «Czeka na przypisanie» (stage A, user decisions 2026-11-13) ──
//
// A vehicle may be created without a planista and / or a team (who will plan
// it is not known yet). A wyjazd can be reported only once it has BOTH; an
// INACTIVE team still counts as a team (only a missing one blocks).

/** What a vehicle lacks before a wyjazd can be reported for it. */
export type VehicleAssignmentGap = 'planner' | 'team';

/** The two vehicle columns the rule reads. */
export interface VehicleAssignmentLike {
  plannerId: string | null;
  dispatchTeamId: string | null;
}

/**
 * What the vehicle lacks, in a stable order (`planner` before `team`); empty =
 * nothing, a wyjazd can be reported. For logs / audit and the staff message
 * of the admin's «Przywróć» — never shown to the carrier.
 */
export function vehicleAssignmentGaps(v: VehicleAssignmentLike): VehicleAssignmentGap[] {
  const gaps: VehicleAssignmentGap[] = [];
  if (v.plannerId === null) gaps.push('planner');
  if (v.dispatchTeamId === null) gaps.push('team');
  return gaps;
}

/**
 * `true` = the vehicle has no planista OR no team — «czeka na przypisanie»
 * (`awaitingAssignment` on the vehicle DTOs; `POST /delegations` refuses it).
 */
export function isVehicleAwaitingAssignment(v: VehicleAssignmentLike): boolean {
  return vehicleAssignmentGaps(v).length > 0;
}

/** The request's team when it was sent and differs from the forced one. */
function ignoredValue(
  forcedTeamId: string,
  requestedTeamId: string | null | undefined,
): string | null {
  if (requestedTeamId === undefined || requestedTeamId === forcedTeamId) return null;
  return requestedTeamId;
}
