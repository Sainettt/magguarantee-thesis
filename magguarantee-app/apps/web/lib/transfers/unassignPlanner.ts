// «Zdejmij planistę» — stage B of «a vehicle without a planista and a team»
// (docs/14 §7.9.23, docs/29 §12): the pure rules of the button and the dialog,
// kept out of the components so they are unit-tested without rendering.
//
// Who may remove is never derived here: the api answers it per viewer in the
// journal (`unassign.allowed`, the same rule as its 403) — leadership lives on
// the server (docs/28 §9.2 #18). This module only turns that block, the
// journal and an api refusal into "what to render".

import {
  PLANNER_TRANSFER_REASON_INVALID,
  VEHICLE_HAS_ACTIVE_DELEGATION,
  VEHICLE_PLANNER_CHANGED,
  VEHICLE_PLANNER_UNASSIGN_FORBIDDEN,
  type PlannerUnassignBlocker,
  type VehiclePlannerHistoryDto,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { problemCode } from '@/lib/api/problemCode';

// ─── The button (§7.9.23 A) ──────────────────────────────

/**
 * The trigger renders only when the api allowed the removal to THIS viewer.
 * `readForbidden` — the last read of the journal answered 403 (a lider who
 * lost the flag, or the planista changed under him): whatever the cached
 * journal still says, he cannot remove anybody now.
 */
export function canShowUnassign(
  history: Pick<VehiclePlannerHistoryDto, 'unassign'> | undefined,
  opts: { readForbidden?: boolean } = {},
): boolean {
  return history?.unassign.allowed === true && !opts.readForbidden;
}

// ─── Api refusals (docs/13 «Vehicle planner transfers», stage B) ─────

export type UnassignErrorKind =
  /** 422 `VEHICLE_HAS_ACTIVE_DELEGATION` — an unfinished trip (the note, not an error). */
  | 'activeTrip'
  /** 409 `VEHICLE_PLANNER_CHANGED` (removed / changed meanwhile, or none) and 404. */
  | 'stale'
  /** 403 — neither an admin nor the current lider of this planista. */
  | 'forbidden'
  /** 422 on `reason` — shown under the field. */
  | 'reasonInvalid'
  /** Network, 5xx, 400, anything unexpected — toast, the dialog stays open. */
  | 'generic';

export function unassignErrorKind(err: unknown): UnassignErrorKind {
  switch (problemCode(err)) {
    case VEHICLE_HAS_ACTIVE_DELEGATION:
      return 'activeTrip';
    case VEHICLE_PLANNER_CHANGED:
      return 'stale';
    case VEHICLE_PLANNER_UNASSIGN_FORBIDDEN:
      return 'forbidden';
    case PLANNER_TRANSFER_REASON_INVALID:
      return 'reasonInvalid';
    default:
      break;
  }
  if (err instanceof ApiResponseError) {
    // A vehicle that vanished (404) is as stale as a changed planista.
    if (err.status === 409 || err.status === 404) return 'stale';
    // 403 without a code: the permissions guard (a role without `.decide`).
    if (err.status === 403) return 'forbidden';
  }
  return 'generic';
}

/** A refusal that a retry cannot fix — it changes the dialog itself. */
export type UnassignServerBlock = Extract<
  UnassignErrorKind,
  'activeTrip' | 'stale' | 'forbidden'
>;

// ─── The dialog (§7.9.23 B «Состояния») ──────────────────

export interface UnassignDialogView {
  /** The consequences list + «Powód zdjęcia». */
  showForm: boolean;
  /** The reason field is read-only (a refusal already answered). */
  formDisabled: boolean;
  /** `role="note"` in place of the form — an unfinished trip. */
  note: 'blockedActiveTrip' | null;
  /** `role="alert"` above the footer — `transfers.unassign.errors.*`. */
  alert: 'stale' | 'forbidden' | null;
  /** The destructive «Zdejmij planistę» — removed, never disabled (§6.5.13). */
  showConfirm: boolean;
  /** The ghost button: `common.cancel` or, with no primary, `common.close`. */
  dismiss: 'cancel' | 'close';
}

/**
 * - an unfinished trip known in advance (`blockedBy = 'active_trip'`) or
 *   reported by the api (422) — the same explanation, no form, no primary;
 * - 409 / 403 — the alert, the primary removed, the form kept read-only (it
 *   is what the user was about to send);
 * - otherwise the form.
 */
export function unassignDialogView(input: {
  blockedBy: PlannerUnassignBlocker | null | undefined;
  serverBlock: UnassignServerBlock | null;
}): UnassignDialogView {
  if (input.serverBlock === 'stale' || input.serverBlock === 'forbidden') {
    return {
      showForm: true,
      formDisabled: true,
      note: null,
      alert: input.serverBlock,
      showConfirm: false,
      dismiss: 'close',
    };
  }
  if (input.serverBlock === 'activeTrip' || input.blockedBy === 'active_trip') {
    return {
      showForm: false,
      formDisabled: true,
      note: 'blockedActiveTrip',
      alert: null,
      showConfirm: false,
      dismiss: 'close',
    };
  }
  return {
    showForm: true,
    formDisabled: false,
    note: null,
    alert: null,
    showConfirm: true,
    dismiss: 'cancel',
  };
}

// ─── Consequences (§7.9.23 B) ────────────────────────────

/** `transfers.unassign.*` key of one consequence, with its ICU values. */
export type UnassignEffect =
  | { key: 'effectTrips' }
  | { key: 'effectTeam'; values: { team: string } }
  | { key: 'effectAssign' }
  | { key: 'effectHistory' }
  | { key: 'effectPending'; values: { to: string } }
  | { key: 'effectPendingResignation' };

/**
 * The bullet list, the main consequence first: trips blocked · the team stays
 * (only with a team — the vehicle keeps it, decision 4) · who assigns the
 * next planista · past trips keep theirs · the pending request is cancelled
 * (only with one, docs/29 U6). A pending RESIGNATION (2026-11-17, §7.9.24
 * decision 9) gets its own line — it is cancelled too, and approving it
 * instead would keep the planista's request and reason in the journal. The
 * removal itself is not blocked.
 */
export function unassignEffects(input: {
  teamName: string | null | undefined;
  /** The target of a pending TRANSFER. */
  pendingTo: string | null | undefined;
  /** The pending request is the planista's resignation (wins over `pendingTo`). */
  pendingResignation?: boolean;
}): UnassignEffect[] {
  const effects: UnassignEffect[] = [{ key: 'effectTrips' }];
  if (input.teamName) effects.push({ key: 'effectTeam', values: { team: input.teamName } });
  effects.push({ key: 'effectAssign' }, { key: 'effectHistory' });
  if (input.pendingResignation) {
    effects.push({ key: 'effectPendingResignation' });
  } else if (input.pendingTo) {
    effects.push({ key: 'effectPending', values: { to: input.pendingTo } });
  }
  return effects;
}

// ─── The request ─────────────────────────────────────────

/** Body of `POST /vehicles/:id/planner/unassign` (`UnassignVehiclePlannerSchema`). */
export interface UnassignPlannerBody {
  /**
   * The planista the user SEES and removes — a compare-and-set token: if the
   * vehicle's planista is another one by now the api answers 409 instead of
   * removing somebody the user never saw.
   */
  plannerId: string;
  /** Trimmed; 3..500 characters (the form already checked). */
  reason: string;
}

export function unassignRequestBody(plannerId: string, reason: string): UnassignPlannerBody {
  return { plannerId, reason: reason.trim() };
}
