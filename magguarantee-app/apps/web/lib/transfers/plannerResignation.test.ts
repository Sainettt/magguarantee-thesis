import { describe, expect, it } from 'vitest';

import { ApiResponseError } from '@/lib/api/client';

import { person, transfer } from './fixtures';
import {
  RESIGN_ERROR_KEY,
  closedByApprovedResignation,
  detailPlannerActions,
  isOwnPendingResignation,
  lostVehicleAccess,
  resignDialogView,
  resignEffects,
  resignErrorKind,
  resignationApproveEffects,
  type DetailPlannerInput,
} from './plannerResignation';

function problem(status: number, code?: string): ApiResponseError {
  return new ApiResponseError(status, 'detail', {
    detail: 'detail',
    ...(code ? { extensions: { code } } : {}),
  });
}

describe('detailPlannerActions — footer buttons + «Planista» hints (§7.9.24 A, R1–R6)', () => {
  const ME = person({ name: 'Anna Nowak', login: 'anowak' });
  const OPIEKUN = person({ role: 'opiekun' });
  const base: DetailPlannerInput = {
    viewerRole: 'planista',
    viewerId: ME.id,
    vehicle: { plannerId: ME.id, active: true },
    historyReady: true,
    resign: { allowed: true },
    pending: null,
  };
  const ownResignation = transfer({
    kind: 'resignation',
    toPlanner: null,
    requestedBy: ME,
  });
  const foreignTransfer = transfer({ requestedBy: OPIEKUN });

  it('R1 — the current planista, enabled vehicle, journal answered, nothing pending → both buttons', () => {
    expect(detailPlannerActions(base)).toEqual({ transfer: true, resign: true, hint: null });
  });

  it('R1, but the api did not allow the resignation (stale prop) → only «Przekaż ciągnik»', () => {
    expect(detailPlannerActions({ ...base, resign: { allowed: false } })).toEqual({
      transfer: true,
      resign: false,
      hint: null,
    });
  });

  it('R2 — the journal is still loading → no buttons, no hint', () => {
    expect(
      detailPlannerActions({
        ...base,
        historyReady: false,
        resign: undefined,
        pending: ownResignation,
      }),
    ).toEqual({ transfer: false, resign: false, hint: null });
  });

  it('R3 — a pending transfer (any author) → no buttons, the «other request» hint', () => {
    expect(
      detailPlannerActions({ ...base, resign: { allowed: false }, pending: foreignTransfer }),
    ).toEqual({ transfer: false, resign: false, hint: 'pendingOther' });
  });

  it('R3 — his own pending TRANSFER is still «another request» for a resignation', () => {
    const ownTransfer = transfer({ requestedBy: ME });
    expect(detailPlannerActions({ ...base, pending: ownTransfer }).hint).toBe('pendingOther');
  });

  it('R4 — his own pending resignation → no buttons, the «yours awaits» hint', () => {
    expect(
      detailPlannerActions({ ...base, resign: { allowed: false }, pending: ownResignation }),
    ).toEqual({ transfer: false, resign: false, hint: 'pendingOwn' });
  });

  it('R5 — a switched-off vehicle → no buttons and no hint, even with a pending request', () => {
    expect(
      detailPlannerActions({
        ...base,
        vehicle: { plannerId: ME.id, active: false },
        pending: ownResignation,
      }),
    ).toEqual({ transfer: false, resign: false, hint: null });
  });

  it.each(['dyspozytor', 'opiekun', 'admin'] as const)(
    'R6 — %s viewer → nothing changes: no buttons, no hint',
    (role) => {
      expect(
        detailPlannerActions({
          ...base,
          viewerRole: role,
          viewerId: OPIEKUN.id,
          pending: foreignTransfer,
        }),
      ).toEqual({ transfer: false, resign: false, hint: null });
    },
  );

  it('R6 — a planista (e.g. a lider) who is not the current one → nothing', () => {
    const other = person({ lider: true });
    expect(
      detailPlannerActions({ ...base, viewerId: other.id, pending: ownResignation }),
    ).toEqual({ transfer: false, resign: false, hint: null });
    expect(detailPlannerActions({ ...base, viewerId: other.id })).toEqual({
      transfer: false,
      resign: false,
      hint: null,
    });
  });

  it('auth still loading (no viewer) → nothing', () => {
    expect(
      detailPlannerActions({ ...base, viewerRole: undefined, viewerId: undefined }),
    ).toEqual({ transfer: false, resign: false, hint: null });
  });
});

describe('resignEffects — the dialog consequences (§7.9.24 B)', () => {
  it('with a team: trips first, then the team, the fleet, until-the-decision', () => {
    const effects = resignEffects('1.2.3');
    expect(effects.map((e) => e.key)).toEqual([
      'resign.effectTrips',
      'unassign.effectTeam',
      'resign.effectFleet',
      'resign.effectUntil',
    ]);
    expect(effects[1]).toEqual({ key: 'unassign.effectTeam', values: { team: '1.2.3' } });
  });

  it.each([null, undefined, ''])('without a team (%s): no team line', (team) => {
    expect(resignEffects(team).map((e) => e.key)).toEqual([
      'resign.effectTrips',
      'resign.effectFleet',
      'resign.effectUntil',
    ]);
  });
});

describe('resignErrorKind — api refusals (docs/13, docs/29 §13.2)', () => {
  it.each([
    [409, 'PLANNER_TRANSFER_ALREADY_PENDING', 'alreadyPending'],
    [403, 'PLANNER_RESIGNATION_FORBIDDEN', 'notCurrent'],
    [422, 'PLANNER_TRANSFER_VEHICLE_INACTIVE', 'vehicleInactive'],
    [422, 'PLANNER_TRANSFER_REASON_INVALID', 'reasonInvalid'],
  ])('%i %s → %s', (status, code, kind) => {
    expect(resignErrorKind(problem(status, code))).toBe(kind);
  });

  it('falls back on the status: 409 pending, 403 / 404 «not yours any more»', () => {
    expect(resignErrorKind(problem(409))).toBe('alreadyPending');
    expect(resignErrorKind(problem(403))).toBe('notCurrent');
    expect(resignErrorKind(problem(404))).toBe('notCurrent');
  });

  it('network / 5xx / 400 / an unknown 422 → generic (toast, the dialog stays)', () => {
    expect(resignErrorKind(new TypeError('Failed to fetch'))).toBe('generic');
    expect(resignErrorKind(problem(500))).toBe('generic');
    expect(resignErrorKind(problem(400))).toBe('generic');
    expect(resignErrorKind(problem(422, 'SOMETHING_ELSE'))).toBe('generic');
  });
});

describe('resignDialogView — the dialog after a refusal (§7.9.24 B)', () => {
  it('no refusal → the form, the primary, «Anuluj»', () => {
    expect(resignDialogView(null)).toEqual({
      formDisabled: false,
      showSubmit: true,
      dismiss: 'cancel',
      alertKey: null,
    });
  });

  it.each([
    ['alreadyPending', 'request.errors.alreadyPending'],
    ['notCurrent', 'resign.errors.notCurrent'],
    ['vehicleInactive', 'resign.errors.vehicleInactive'],
  ] as const)('%s → the slot says %s, the primary is removed, the reason is read-only', (block, key) => {
    expect(resignDialogView(block)).toEqual({
      formDisabled: true,
      showSubmit: false,
      dismiss: 'close',
      alertKey: key,
    });
    expect(RESIGN_ERROR_KEY[block]).toBe(key);
  });
});

describe('approved while the card is open (§7.9.24 C)', () => {
  const ME = person();
  const mine = transfer({ kind: 'resignation', toPlanner: null, requestedBy: ME });

  it('isOwnPendingResignation — only his own resignation', () => {
    expect(isOwnPendingResignation(mine, ME.id)).toBe(true);
    expect(isOwnPendingResignation(mine, person().id)).toBe(false);
    expect(isOwnPendingResignation(transfer({ requestedBy: ME }), ME.id)).toBe(false);
    expect(isOwnPendingResignation(null, ME.id)).toBe(false);
    expect(isOwnPendingResignation(mine, undefined)).toBe(false);
  });

  it('lostVehicleAccess — 403 / 404 only', () => {
    expect(lostVehicleAccess(problem(403))).toBe(true);
    expect(lostVehicleAccess(problem(404))).toBe(true);
    expect(lostVehicleAccess(problem(500))).toBe(false);
    expect(lostVehicleAccess(new TypeError('Failed to fetch'))).toBe(false);
  });

  it('closes on a lost vehicle OR journal — but only while his resignation was pending', () => {
    expect(
      closedByApprovedResignation({
        ownPendingResignation: true,
        vehicleError: problem(403),
        historyError: null,
      }),
    ).toBe(true);
    expect(
      closedByApprovedResignation({
        ownPendingResignation: true,
        vehicleError: null,
        historyError: problem(403),
      }),
    ).toBe(true);
    // Without his pending resignation: the existing behaviour (error toast).
    expect(
      closedByApprovedResignation({
        ownPendingResignation: false,
        vehicleError: problem(403),
        historyError: problem(403),
      }),
    ).toBe(false);
    // A network failure is not «approved».
    expect(
      closedByApprovedResignation({
        ownPendingResignation: true,
        vehicleError: new TypeError('Failed to fetch'),
        historyError: problem(500),
      }),
    ).toBe(false);
  });
});

describe('resignationApproveEffects — «Zatwierdź» in the words of the removal (§17.16.3)', () => {
  it('with a team: five lines, trips first, «loses access» names the planista', () => {
    const effects = resignationApproveEffects({ teamName: '1.2.3', from: 'Anna Nowak' });
    expect(effects).toEqual([
      { key: 'unassign.effectTrips' },
      { key: 'unassign.effectTeam', values: { team: '1.2.3' } },
      { key: 'unassign.effectAssign' },
      { key: 'approve.effectAccessResignation', values: { from: 'Anna Nowak' } },
      { key: 'unassign.effectHistory' },
    ]);
  });

  it('without a team: no team line', () => {
    expect(
      resignationApproveEffects({ teamName: null, from: 'A' }).map((e) => e.key),
    ).toEqual([
      'unassign.effectTrips',
      'unassign.effectAssign',
      'approve.effectAccessResignation',
      'unassign.effectHistory',
    ]);
  });
});
