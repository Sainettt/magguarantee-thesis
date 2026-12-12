// Pure authorization rules of the vehicle planner transfer (docs/29 §3.1).
//
// Deciding is a RESOURCE-level check, not a guard: the route permission
// `vehicles.planner_transfer.decide` (docs/25 §3 B2) only lets an admin or a
// planista-lider reach the handler, and only the request row can say whether
// this planista is the lider of ITS `fromPlanner` (no `LiderGuard` — the
// permission cannot express "of this transfer", docs/29 §7 p.2). Kept pure so
// the decision matrix is tested without a database, and shared by the mutation
// (403) and the DTO's viewer flags so the UI and the server can never disagree.
// Stage B (2026-11-13): removing the planista from a vehicle uses the same
// authority (`isPlannerAuthority`) — for the mutation and for the
// `unassign.allowed` flag of the planista history.
// 2026-11-17 (docs/29 §13): a `resignation` request — only the vehicle's
// current planista files it (`isCurrentPlanner`), the same `decisionRefusal`
// decides it (it has no target, so the `target` refusal never applies).

import {
  PLANNER_TRANSFER_REASON_MAX,
  type DelegationStatus,
  type PlannerResignBlocker,
} from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';

/**
 * Audit action names of the four mutations (docs/13 «Audit на уровне API»):
 * `plannerTransfer.request` / `.approve` / `.reject` / `.cancel`, target type
 * `VehiclePlannerTransfer`, target key = the request id. Both kinds of request
 * use them (2026-11-17); `metadata.kind` says which (`transfer` /
 * `resignation`) — `POST /vehicles/:id/planner-resignation` is audited as
 * `plannerTransfer.request` with `metadata.kind = 'resignation'`.
 */
export const PLANNER_TRANSFER_AUDIT_ACTIONS = {
  request: 'plannerTransfer.request',
  approve: 'plannerTransfer.approve',
  reject: 'plannerTransfer.reject',
  cancel: 'plannerTransfer.cancel',
} as const;

/** `audit_log.target_type` of the four mutations. */
export const PLANNER_TRANSFER_AUDIT_TARGET = 'VehiclePlannerTransfer';

/**
 * Removing the planista from a vehicle (stage B, 2026-11-13, docs/29 §12):
 * `vehicle.unassignPlanner`, target type `Vehicle` (the vehicle is what
 * changes; no request row exists), target key = the vehicle id.
 */
export const PLANNER_UNASSIGN_AUDIT_ACTION = 'vehicle.unassignPlanner';
export const PLANNER_UNASSIGN_AUDIT_TARGET = 'Vehicle';

/**
 * R6 — trips that have not left yet follow the vehicle to the new planista on
 * approval. `w_trasie` is finished by the previous planista; `zjechal` /
 * `anulowany` stay with the planista of their period.
 */
export const TRANSFERABLE_DELEGATION_STATUSES = [
  'zgloszony',
  'gotowy',
] as const satisfies readonly DelegationStatus[];

/** The fields of a request the decision rule reads. `toPlannerId` is `null` for a resignation. */
export interface DecisionSubject {
  requestedById: string;
  toPlannerId: string | null;
  fromPlanner: { liderId: string | null };
}

/**
 * The authority over ONE planista's vehicle — who decides his transfer
 * requests (R3) and, since stage B (2026-11-13), who may remove him from a
 * vehicle: an admin, or a planista with `lider = true` NOW (U10 — `user.lider`
 * is read from the database on every request, not from the JWT) whose link
 * `planner.liderId` points at him. The lider of anyone else is not. `planner`
 * is `null` when it could not be read — then only an admin qualifies.
 */
export function isPlannerAuthority(
  viewer: Pick<AuthUser, 'sub' | 'role' | 'lider'>,
  planner: { liderId: string | null } | null,
): boolean {
  // scope: resource-level — "lider of THIS planista" (User.liderId), keyed on
  // role + lider, deliberately not on `permissions`: the routes'
  // `vehicles.planner_transfer.decide` only lets deciders reach them
  // (docs/25 §0, docs/29 §3.1).
  if (viewer.role === 'admin') return true;
  return (
    viewer.role === 'planista' &&
    viewer.lider === true &&
    planner !== null &&
    planner.liderId === viewer.sub
  );
}

/**
 * Why `viewer` may NOT decide the request, or `null` when he may:
 *  - `not_decider` — neither an admin nor the lider of `fromPlanner` (R3).
 *    "Lider" means `role = planista` AND `lider = true` NOW (U10 — `user.lider`
 *    is read from the database on every request, not from the JWT) AND
 *    `fromPlanner.liderId = viewer`. The lider of the TARGET planista, or of
 *    anyone else, is not a decider.
 *  - `requester` — a decider who filed the request himself (R4, absolute).
 *    Since 2026-10-23 an admin may file (U1 reversed), so this hits an admin
 *    too: his own request is decided by ANOTHER admin or by the lider of
 *    `fromPlanner`. With a single admin and no eligible lider only the author
 *    can close it — by cancelling (accepted dead end, docs/29 R4).
 *  - `target` — a lider who would receive the vehicle; an admin decides then
 *    (R4). An admin is never the target (he is not a planista). A
 *    resignation has no target, so it never yields this.
 * A resignation (2026-11-17) is decided by exactly these rules: it has no
 * target, so `target` never applies; its author is `fromPlanner`, so R4
 * (`requester`) holds as for any request — his lider or an admin decides.
 */
export function decisionRefusal(
  viewer: Pick<AuthUser, 'sub' | 'role' | 'lider'>,
  subject: DecisionSubject,
): 'not_decider' | 'requester' | 'target' | null {
  // scope: resource-level — "lider of THIS request's fromPlanner", see
  // `isPlannerAuthority`.
  if (!isPlannerAuthority(viewer, subject.fromPlanner)) return 'not_decider';
  if (viewer.sub === subject.requestedById) return 'requester';
  if (subject.toPlannerId !== null && viewer.sub === subject.toPlannerId) return 'target';
  return null;
}

/**
 * 2026-11-17 (docs/29 §13, user decision 1) — the only person who may ask to
 * be taken off a vehicle: its CURRENT planista (`role = planista` and
 * `Vehicle.plannerId = viewer`). Nobody files on his behalf — not an admin,
 * not his lider, not the opiekun (they remove him directly or file a
 * transfer). Shared by `POST /vehicles/:id/planner-resignation` (403) and the
 * `resign` block of the planista history.
 */
export function isCurrentPlanner(
  viewer: Pick<AuthUser, 'sub' | 'role'>,
  vehicle: { plannerId: string | null },
): boolean {
  // scope: resource-level — "the current planista of THIS vehicle"
  // (Vehicle.plannerId); the route's `vehicles.planner_transfer.request` also
  // admits admin and opiekun, who are refused here (docs/25 §0).
  return viewer.role === 'planista' && vehicle.plannerId !== null && vehicle.plannerId === viewer.sub;
}

/**
 * Why the current planista may not file a resignation now, in the order the
 * server refuses (C, docs/29 §13): a switched-off vehicle (422) before a
 * pending request of either kind (409). `null` — he may.
 */
export function resignBlocker(
  vehicle: { active: boolean },
  hasPendingRequest: boolean,
): PlannerResignBlocker | null {
  if (!vehicle.active) return 'vehicle_inactive';
  if (hasPendingRequest) return 'pending_request';
  return null;
}

/**
 * The `endReason` of the journal row an approved resignation closes — the
 * planista's own words (the request's `reason`), trimmed and capped at
 * {@link PLANNER_TRANSFER_REASON_MAX} code points (the CHECKs of `endReason`:
 * not blank, `char_length ≤ 500`). The filing pipe already trims and caps it,
 * so this only guards against a row written some other way.
 */
export function resignationEndReason(reason: string): string {
  const trimmed = reason.trim();
  const points = Array.from(trimmed);
  if (points.length <= PLANNER_TRANSFER_REASON_MAX) return trimmed;
  return points.slice(0, PLANNER_TRANSFER_REASON_MAX).join('').trimEnd();
}
