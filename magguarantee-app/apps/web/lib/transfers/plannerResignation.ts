// «Zrezygnuj z ciągnika» (docs/14 §7.9.24, §17.16; docs/29 §13) — the pure
// rules of the planista's side (button, hints, dialog, refusals, the toast when
// his resignation is approved while the vehicle card is open) and the
// resignation copy of the decider's «Zatwierdź», kept out of the components so
// they are unit-tested without rendering.
//
// Who may file is never derived here: the api answers it per viewer in the
// journal (`resign.allowed`, the same rule as its 403 / 409 / 422) and the
// server re-checks under a row lock on submit. This module only turns that
// block, the journal and an api refusal into "what to render".

import {
  PLANNER_RESIGNATION_FORBIDDEN,
  PLANNER_TRANSFER_ALREADY_PENDING,
  PLANNER_TRANSFER_REASON_INVALID,
  PLANNER_TRANSFER_VEHICLE_INACTIVE,
  type PlannerTransferDto,
  type Role,
  type VehiclePlannerResignDto,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { classifyApiError } from '@/lib/api/errors';
import { problemCode } from '@/lib/api/problemCode';

import { canTransferFromDetail } from './transferUi';

// ─── The vehicle card footer + «Planista» row (§7.9.24 A, R1–R6) ─────

/**
 * The line under «Planista» for the vehicle's CURRENT planista when a request
 * is pending: R3 `pendingOther` — somebody's transfer (he could resign once it
 * is decided); R4 `pendingOwn` — his own resignation (+ the «Moje wnioski»
 * link, where he can cancel it).
 */
export type ResignHint = 'pendingOther' | 'pendingOwn';

export interface DetailPlannerInput {
  viewerRole: Role | undefined;
  viewerId: string | undefined;
  vehicle: { plannerId: string | null; active: boolean };
  /** The journal answered successfully (W5 — no button before it did). */
  historyReady: boolean;
  /** `resign` of that answer — the server's verdict for this viewer. */
  resign: Pick<VehiclePlannerResignDto, 'allowed'> | undefined;
  /** The vehicle's pending request (either kind), if any. */
  pending: Pick<PlannerTransferDto, 'kind' | 'requestedBy'> | null;
}

export interface DetailPlannerActions {
  /** «Przekaż ciągnik» (§17.6.3). */
  transfer: boolean;
  /** «Zrezygnuj z ciągnika» (§7.9.24 A) — left of «Przekaż ciągnik». */
  resign: boolean;
  hint: ResignHint | null;
}

/**
 * One gate for both footer buttons (§7.9.24 A — the widened
 * `canTransferFromDetail`): the current planista (role + id), an enabled
 * vehicle, the journal answered, nothing pending. «Zrezygnuj» additionally
 * needs the api's `resign.allowed` — if the two ever disagree (a stale vehicle
 * prop), the server's answer wins and the button is not offered.
 *
 * Hints — only for the current planista (only he could file), only once the
 * journal answered, never on a switched-off vehicle (R5: the modal header
 * already says «Wyłączony», and a deactivation cancels the pending request).
 */
export function detailPlannerActions(input: DetailPlannerInput): DetailPlannerActions {
  const transfer = canTransferFromDetail({
    viewerRole: input.viewerRole,
    viewerId: input.viewerId,
    vehicle: input.vehicle,
    historyReady: input.historyReady,
    hasPending: input.pending !== null,
  });
  const resign = transfer && input.resign?.allowed === true;

  // scope: the vehicle's CURRENT planista (role + id) — he alone may file.
  const isCurrent =
    input.viewerRole === 'planista' &&
    input.viewerId !== undefined &&
    input.vehicle.plannerId === input.viewerId;
  let hint: ResignHint | null = null;
  if (isCurrent && input.vehicle.active && input.historyReady && input.pending) {
    // A resignation is only ever filed by the planista himself (DB CHECK); a
    // foreign one would mean the planista changed — then it reads as «other».
    hint =
      input.pending.kind === 'resignation' &&
      input.pending.requestedBy.id === input.viewerId
        ? 'pendingOwn'
        : 'pendingOther';
  }
  return { transfer, resign, hint };
}

// ─── The dialog (§7.9.24 B) ──────────────────────────────

/** `transfers.*` key of one consequence, with its ICU values. */
export type ResignEffect =
  | { key: 'resign.effectTrips' }
  | { key: 'unassign.effectTeam'; values: { team: string } }
  | { key: 'resign.effectFleet' }
  | { key: 'resign.effectUntil' };

/**
 * The bullet list, the main consequence first: trips blocked after the
 * approval · the team stays (only with a team) · the vehicle leaves his fleet
 * · nothing changes until the decision.
 */
export function resignEffects(teamName: string | null | undefined): ResignEffect[] {
  const effects: ResignEffect[] = [{ key: 'resign.effectTrips' }];
  if (teamName) effects.push({ key: 'unassign.effectTeam', values: { team: teamName } });
  effects.push({ key: 'resign.effectFleet' }, { key: 'resign.effectUntil' });
  return effects;
}

export type ResignErrorKind =
  /** 409 — a request of EITHER kind is pending for the vehicle. */
  | 'alreadyPending'
  /**
   * 403 `PLANNER_RESIGNATION_FORBIDDEN` — he is not (any more) the vehicle's
   * planista; the api re-checks under the vehicle's row lock, so this is also
   * the answer to «the vehicle was taken from you while the dialog was open».
   * A 404 (the vehicle is gone) reads the same.
   */
  | 'notCurrent'
  /** 422 — the vehicle was switched off. */
  | 'vehicleInactive'
  /** 422 on `reason` — under the field. */
  | 'reasonInvalid'
  /** Network, 5xx, anything unexpected — a toast, the dialog stays open. */
  | 'generic';

export function resignErrorKind(err: unknown): ResignErrorKind {
  switch (problemCode(err)) {
    case PLANNER_TRANSFER_ALREADY_PENDING:
      return 'alreadyPending';
    case PLANNER_RESIGNATION_FORBIDDEN:
      return 'notCurrent';
    case PLANNER_TRANSFER_VEHICLE_INACTIVE:
      return 'vehicleInactive';
    case PLANNER_TRANSFER_REASON_INVALID:
      return 'reasonInvalid';
    default:
      break;
  }
  if (err instanceof ApiResponseError) {
    if (err.status === 409) return 'alreadyPending';
    if (err.status === 403 || err.status === 404) return 'notCurrent';
  }
  return 'generic';
}

/** A refusal that a retry cannot fix — it changes the dialog itself. */
export type ResignServerBlock = Extract<
  ResignErrorKind,
  'alreadyPending' | 'notCurrent' | 'vehicleInactive'
>;

/** `transfers.*` key of the footer error slot per refusal (§7.9.24 B). */
export const RESIGN_ERROR_KEY = {
  alreadyPending: 'request.errors.alreadyPending',
  notCurrent: 'resign.errors.notCurrent',
  vehicleInactive: 'resign.errors.vehicleInactive',
} as const satisfies Record<ResignServerBlock, string>;

export interface ResignDialogView {
  /** The reason stays visible but read-only (what he was about to send). */
  formDisabled: boolean;
  /** «Zgłoś rezygnację» — removed after a final refusal, never disabled. */
  showSubmit: boolean;
  /** The ghost button: `common.cancel` or, with no primary, `common.close`. */
  dismiss: 'cancel' | 'close';
  /** `transfers.*` key of the `role="alert"` slot. */
  alertKey: (typeof RESIGN_ERROR_KEY)[ResignServerBlock] | null;
}

export function resignDialogView(block: ResignServerBlock | null): ResignDialogView {
  if (block === null) {
    return { formDisabled: false, showSubmit: true, dismiss: 'cancel', alertKey: null };
  }
  return {
    formDisabled: true,
    showSubmit: false,
    dismiss: 'close',
    alertKey: RESIGN_ERROR_KEY[block],
  };
}

// ─── Approved while the card was open (§7.9.24 C) ────────

/** The vehicle's pending request is the viewer's OWN resignation. */
export function isOwnPendingResignation(
  pending: Pick<PlannerTransferDto, 'kind' | 'requestedBy'> | null | undefined,
  viewerId: string | undefined,
): boolean {
  return (
    pending?.kind === 'resignation' &&
    viewerId !== undefined &&
    pending.requestedBy.id === viewerId
  );
}

/** The live re-read says the viewer can no longer see the vehicle (403 / 404). */
export function lostVehicleAccess(err: unknown): boolean {
  const kind = classifyApiError(err);
  return kind === 'forbidden' || kind === 'notFound';
}

/**
 * Close the card with `toast.info(resign.approvedWhileOpen)` instead of an
 * error: the cached journal still holds HIS pending resignation and a live
 * re-read of the vehicle or of its journal lost access — the approval took
 * the vehicle from him. Any other failure keeps the existing behaviour.
 */
export function closedByApprovedResignation(input: {
  ownPendingResignation: boolean;
  vehicleError: unknown;
  historyError: unknown;
}): boolean {
  if (!input.ownPendingResignation) return false;
  return (
    (input.vehicleError != null && lostVehicleAccess(input.vehicleError)) ||
    (input.historyError != null && lostVehicleAccess(input.historyError))
  );
}

// ─── The decider's «Zatwierdź» (§17.16.3) ────────────────

/** `transfers.*` key of one consequence of approving a resignation. */
export type ResignationApproveEffect =
  | { key: 'unassign.effectTrips' }
  | { key: 'unassign.effectTeam'; values: { team: string } }
  | { key: 'unassign.effectAssign' }
  | { key: 'approve.effectAccessResignation'; values: { from: string } }
  | { key: 'unassign.effectHistory' };

/**
 * The outcome IS the removal (§7.9.23), so are the words: trips blocked
 * (first) · the team stays (only with a team) · who assigns the next planista
 * · the planista loses the vehicle and its journal · past trips keep theirs.
 */
export function resignationApproveEffects(input: {
  teamName: string | null | undefined;
  from: string;
}): ResignationApproveEffect[] {
  const effects: ResignationApproveEffect[] = [{ key: 'unassign.effectTrips' }];
  if (input.teamName) {
    effects.push({ key: 'unassign.effectTeam', values: { team: input.teamName } });
  }
  effects.push(
    { key: 'unassign.effectAssign' },
    { key: 'approve.effectAccessResignation', values: { from: input.from } },
    { key: 'unassign.effectHistory' },
  );
  return effects;
}
