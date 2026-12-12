// Pure UI rules of the vehicle planner transfer (docs/14 §17.2, §17.4.3,
// §17.5.3, §17.5.4, §17.6.3) — kept out of the components so they are
// unit-tested without rendering.
//
// Rule of thumb: WHO may decide / cancel a request is never re-derived here —
// the api computes it per viewer (`viewerCanDecide`, `viewerBlockedReason`,
// `viewerCanCancel`) with the same rule as its 403s. This module only turns
// those flags + the viewer's permissions (who may FILE — docs/25 §3 B4) and
// role (which sentence / entry point he gets — scope) into "what to render".
//
// Since 2026-10-23 an admin files requests too (docs/14 §17.0 D9 — U1
// reversed): from the vehicle edit form, on any active vehicle (E2). He still
// never decides his own request — another admin or the current planner's
// lider does (R4); the api flags that row `viewerBlockedReason='requester'`.

import type { PlannerTransferDto, Role } from '@magguarantee/shared';

import type { Permission } from '@/lib/auth/permissions';

// ─── Nav counter (§17.4.3) ───────────────────────────────

/**
 * Pending requests the viewer can actually decide. Rows he may not decide (a
 * lider who is the author / the target, an admin's own request — R4) stay in
 * his list but do not count, otherwise the badge could never reach zero.
 */
export function decidableCount(items: readonly PlannerTransferDto[]): number {
  return items.filter((t) => t.status === 'pending' && t.viewerCanDecide).length;
}

// ─── Vehicle form «Planista» cell (§17.2.2, E1–E4) ───────

export type PlannerLockReason = 'locked' | 'lockedAdmin' | 'lockedInactive';

export interface PlannerCellInput {
  /** scope: picks the lock sentence only (`lockedAdmin` for the admin). */
  viewerRole: Role | undefined;
  /** The viewer's effective permissions (`usePermissions()`); empty while loading. */
  viewerPermissions: readonly Permission[];
  /** The SAVED state of the vehicle (not the form's unsaved checkbox). */
  vehicleActive: boolean;
  /**
   * Where the history query stands: `loading` — no answer yet; `ready` — it
   * answered (with or without a pending request); `unavailable` — it failed
   * (the server re-checks everything on submit, so the action stays).
   */
  history: 'loading' | 'ready' | 'unavailable';
  /** A `pending` request exists for the vehicle. */
  hasPending: boolean;
}

export interface PlannerCellState {
  /** Which `transfers.form.*` sentence explains the lock (always shown). */
  reason: PlannerLockReason;
  /**
   * `request` — the «Poproś o zmianę planisty» button (E1 opiekun / E2 admin);
   * `skeleton` — the history is still loading, so we don't yet know whether
   * the button would be refused as «already pending»;
   * `null` — no action (E3 inactive / E4 pending / other roles).
   */
  action: 'request' | 'skeleton' | null;
}

export function plannerCellState({
  viewerRole,
  viewerPermissions,
  vehicleActive,
  history,
  hasPending,
}: PlannerCellInput): PlannerCellState {
  // scope: the admin's sentence names his wider reach (any vehicle, E2) —
  // wording, not a right.
  const reason: PlannerLockReason = !vehicleActive
    ? 'lockedInactive'
    : viewerRole === 'admin'
      ? 'lockedAdmin'
      : 'locked';
  // R2 + D9: the edit-form filers — whoever may file a transfer AND edit the
  // vehicle (`request` + `fleet.write`: the opiekun, E1, and since 2026-10-23
  // the admin on any vehicle, E2). `request` alone would hand the button to
  // the planista, who files from the detail modal instead (D3). Nobody for a
  // switched-off vehicle (E3, A5 — the api would 422 anyway).
  const canFile =
    viewerPermissions.includes('vehicles.planner_transfer.request') &&
    viewerPermissions.includes('fleet.write') &&
    vehicleActive;
  if (!canFile) return { reason, action: null };
  if (history === 'loading') return { reason, action: 'skeleton' };
  if (hasPending) return { reason, action: null };
  return { reason, action: 'request' };
}

// ─── Vehicle detail modal footer (§17.6.3, D3) ───────────

export interface DetailTransferInput {
  viewerRole: Role | undefined;
  viewerId: string | undefined;
  vehicle: { plannerId: string | null; active: boolean };
  /** The history query answered successfully. */
  historyReady: boolean;
  hasPending: boolean;
}

/**
 * «Przekaż ciągnik» in the detail-modal footer: only the vehicle's CURRENT
 * planista (R2). The opiekun and the admin file from the edit form instead
 * («Edytuj» → E1 / E2, D9 — one entry per role), so they get no CTA here.
 * Only for an enabled vehicle, only once the history confirmed there is no
 * pending request.
 */
export function canTransferFromDetail({
  viewerRole,
  viewerId,
  vehicle,
  historyReady,
  hasPending,
}: DetailTransferInput): boolean {
  // scope: the CURRENT planner of this vehicle (role + id), one entry point
  // per role — not a permission (opiekun/admin hold `request` too).
  return (
    viewerRole === 'planista' &&
    viewerId !== undefined &&
    vehicle.plannerId === viewerId &&
    vehicle.active &&
    historyReady &&
    !hasPending
  );
}

// ─── Request card actions (§17.5.3) ──────────────────────

export type CardActions =
  | { kind: 'decide' }
  | { kind: 'blocked'; reason: 'target' | 'requester' }
  | { kind: 'cancel' }
  | { kind: 'none' };

/**
 * What the action row of a `<TransferRequestCard>` offers besides «Historia
 * planistów»:
 *   decider list — decide buttons, or a <LockNotice> with the reason (R4);
 *   author list  — «Anuluj wniosek» on the author's pending request;
 *   decided rows — nothing.
 */
export function cardActions(
  transfer: Pick<
    PlannerTransferDto,
    'status' | 'viewerCanDecide' | 'viewerBlockedReason' | 'viewerCanCancel'
  >,
  mode: 'decider' | 'author',
): CardActions {
  if (transfer.status !== 'pending') return { kind: 'none' };
  if (mode === 'decider') {
    if (transfer.viewerCanDecide) return { kind: 'decide' };
    if (transfer.viewerBlockedReason) {
      return { kind: 'blocked', reason: transfer.viewerBlockedReason };
    }
    return { kind: 'none' };
  }
  return transfer.viewerCanCancel ? { kind: 'cancel' } : { kind: 'none' };
}

/** `transfers.card.*` sentence of the decider's <LockNotice> (§17.5.4). */
export type BlockedNoticeKey =
  | 'blockedTarget'
  | 'blockedRequester'
  | 'blockedRequesterAdmin';

/**
 * Why the viewer may not decide a row of his «Do decyzji» list. The admin
 * variant of «it is your request» names who DOES decide (another admin or the
 * current planner's lider); a lider-author is told «an administrator».
 */
export function blockedNoticeKey(
  reason: 'target' | 'requester',
  viewerRole: Role | undefined,
): BlockedNoticeKey {
  // scope: wording per role (who else decides), the api already said "no".
  if (reason === 'target') return 'blockedTarget';
  return viewerRole === 'admin' ? 'blockedRequesterAdmin' : 'blockedRequester';
}

// ─── Pending notice under the locked field (§17.2.2 E4) ──

export interface PendingNoticeState {
  /**
   * `transfers.card.blockedRequesterAdmin` above the cancel button — only for
   * an admin who filed the request: he gets «Anuluj» instead of the usual
   * «Rozpatrz» link and must learn why he can't decide it.
   */
  showAdminAuthorNote: boolean;
  /** `cancel` — «Anuluj wniosek»; `review` — the «Rozpatrz w „Przekazania”» link. */
  action: 'cancel' | 'review' | null;
}

/**
 * Author first (cancel, admin included), otherwise an admin gets the review
 * link — never both. Cancelling follows the api flag `viewerCanCancel`; the
 * author check by id (docs/14 §17.12 A9: the UI mirrors it, the server is
 * final) only keeps an admin-author from ever getting the link to a row he is
 * blocked on.
 */
export function pendingNoticeState(
  transfer: Pick<PlannerTransferDto, 'viewerCanCancel' | 'requestedBy'>,
  viewer: { role: Role | undefined; id: string | undefined },
): PendingNoticeState {
  // scope: the admin's inbox link and his author note — which screen / wording,
  // while the api's `viewerCanCancel` / `viewerCanDecide` stay the rights.
  const isAdmin = viewer.role === 'admin';
  const isAuthor =
    transfer.viewerCanCancel ||
    (viewer.id !== undefined && transfer.requestedBy.id === viewer.id);
  if (isAuthor) {
    return {
      showAdminAuthorNote: isAdmin,
      action: transfer.viewerCanCancel ? 'cancel' : null,
    };
  }
  return { showAdminAuthorNote: false, action: isAdmin ? 'review' : null };
}

// ─── «Zatwierdź» consequences (§17.5.5, Teams T2 §7.9.20 D) ─

/**
 * The team named by `transfers.approve.effectTeam`, or `null` for no such
 * line. An approval moves the vehicle into the new planista's ACTIVE team
 * (`toPlanner.team` — the api sends it only when active) when it differs from
 * the vehicle's current team. Without an active team the vehicle keeps its
 * team (decision 2026-11-13) — nothing to say.
 */
export function approveEffectTeam(
  transfer: {
    vehicle: Pick<PlannerTransferDto['vehicle'], 'dispatchTeam'>;
    // `null` for a resignation (2026-11-17) — no target, no team move.
    toPlanner: Pick<NonNullable<PlannerTransferDto['toPlanner']>, 'team'> | null;
  },
): string | null {
  const target = transfer.toPlanner?.team;
  if (!target) return null;
  if (target.id === transfer.vehicle.dispatchTeam?.id) return null;
  return target.name;
}

// ─── Resignation on the request card (2026-11-17, §17.16.1–2) ─

/**
 * The amber note «approve once the trip is over» on a decider card: a pending
 * resignation the viewer may decide while the vehicle has an unfinished trip
 * (`approveBlockedBy`, D11). «Zatwierdź» then stays rendered but `disabled`,
 * described by the note; «Odrzuć» is always possible.
 */
export function approveBlockedOnCard(
  transfer: Pick<PlannerTransferDto, 'status' | 'viewerCanDecide' | 'approveBlockedBy'>,
  mode: 'decider' | 'author',
): boolean {
  return (
    mode === 'decider' &&
    transfer.status === 'pending' &&
    transfer.viewerCanDecide &&
    transfer.approveBlockedBy === 'active_trip'
  );
}

/**
 * «Historia planistów» on a full card — everywhere except the author's own
 * APPROVED resignation (decision 12): he lost the vehicle and with it read
 * access to its journal (U11), so the dialog could only answer 403. Only a
 * planista authors a resignation, so `author` here is always him.
 */
export function cardShowsHistory(
  transfer: Pick<PlannerTransferDto, 'kind' | 'status'>,
  mode: 'decider' | 'author',
): boolean {
  return !(
    mode === 'author' &&
    transfer.kind === 'resignation' &&
    transfer.status === 'approved'
  );
}

/** `transfers.card.*` line of the decision block of a closed request. */
export type DecisionLineKey =
  | 'approvedBy'
  | 'rejectedBy'
  | 'cancelledAt'
  | 'cancelledBy'
  | 'cancelledByUnassign';

/**
 * Who closed the request:
 *   approved / rejected — the decider (no line when he was deleted);
 *   cancelled — normally the author withdrew it (`cancelledAt`); a vehicle
 *   switched off / deleted cancels it on behalf of whoever did that
 *   (`cancelledBy`, W9); a pending RESIGNATION is also cancelled when an
 *   admin / lider removed the planista directly (decision 9) — the api says so
 *   in `cancelCause` (only for resignations), and the line names the remover.
 */
export function decisionLineKey(
  transfer: Pick<PlannerTransferDto, 'status' | 'cancelCause' | 'decidedBy' | 'requestedBy'>,
): DecisionLineKey | null {
  const { status, decidedBy } = transfer;
  if (status === 'pending') return null;
  if (status === 'cancelled') {
    if (transfer.cancelCause === 'unassign' && decidedBy) return 'cancelledByUnassign';
    return !decidedBy || decidedBy.id === transfer.requestedBy.id
      ? 'cancelledAt'
      : 'cancelledBy';
  }
  if (!decidedBy) return null;
  return status === 'approved' ? 'approvedBy' : 'rejectedBy';
}

/** `transfers.form.*` title of a pending request, with its ICU values. */
export type PendingTitle =
  | { key: 'pendingTitle'; values: { to: string } }
  | { key: 'pendingTitleResignation' };

/**
 * The title of the <PendingTransferNotice> and of the pending badge next to
 * «Planista» in the vehicle card: «… przekazanie do: {to}» for a transfer, the
 * planista's resignation for a request without a target (§17.16.5).
 */
export function pendingTitle(
  transfer: Pick<PlannerTransferDto, 'kind' | 'toPlanner'>,
): PendingTitle {
  if (transfer.kind === 'resignation') return { key: 'pendingTitleResignation' };
  return { key: 'pendingTitle', values: { to: personName(transfer.toPlanner) } };
}

// ─── Display helpers ─────────────────────────────────────

/** `name ?? login` — the one way a person is shown across §17. */
export function personName(
  p: { name: string | null; login: string } | null | undefined,
): string {
  if (!p) return '—';
  const name = p.name?.trim();
  return name ? name : p.login;
}
