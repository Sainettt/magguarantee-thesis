import { describe, expect, it } from 'vitest';
import { UnassignVehiclePlannerSchema } from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';

import { fid, plannerHistory } from './fixtures';
import {
  canShowUnassign,
  unassignDialogView,
  unassignEffects,
  unassignErrorKind,
  unassignRequestBody,
} from './unassignPlanner';

function problem(status: number, code?: string): ApiResponseError {
  return new ApiResponseError(status, 'detail', {
    detail: 'detail',
    ...(code ? { extensions: { code } } : {}),
  });
}

describe('canShowUnassign (§7.9.23 A — only when the api allowed it)', () => {
  it('allowed → shown (also while an unfinished trip blocks: the dialog explains)', () => {
    expect(canShowUnassign(plannerHistory({ unassign: { allowed: true, blockedBy: null } }))).toBe(
      true,
    );
    expect(
      canShowUnassign(plannerHistory({ unassign: { allowed: true, blockedBy: 'active_trip' } })),
    ).toBe(true);
  });

  it('not allowed (opiekun, a planista, no planista) → hidden', () => {
    expect(canShowUnassign(plannerHistory())).toBe(false);
  });

  it('nothing loaded yet → hidden', () => {
    expect(canShowUnassign(undefined)).toBe(false);
  });

  it('a later re-read answered 403 → hidden, whatever the cached journal says', () => {
    expect(
      canShowUnassign(plannerHistory({ unassign: { allowed: true, blockedBy: null } }), {
        readForbidden: true,
      }),
    ).toBe(false);
  });
});

describe('unassignDialogView (§7.9.23 B «Состояния»)', () => {
  it('normal: form + destructive primary, «Anuluj»', () => {
    expect(unassignDialogView({ blockedBy: null, serverBlock: null })).toEqual({
      showForm: true,
      formDisabled: false,
      note: null,
      alert: null,
      showConfirm: true,
      dismiss: 'cancel',
    });
  });

  it('unfinished trip known in advance: the note instead of the form, no primary, «Zamknij»', () => {
    const view = unassignDialogView({ blockedBy: 'active_trip', serverBlock: null });
    expect(view).toEqual({
      showForm: false,
      formDisabled: true,
      note: 'blockedActiveTrip',
      alert: null,
      showConfirm: false,
      dismiss: 'close',
    });
  });

  it('the 422 VEHICLE_HAS_ACTIVE_DELEGATION renders exactly like «known in advance»', () => {
    expect(unassignDialogView({ blockedBy: null, serverBlock: 'activeTrip' })).toEqual(
      unassignDialogView({ blockedBy: 'active_trip', serverBlock: null }),
    );
  });

  it.each(['stale', 'forbidden'] as const)(
    '%s (409 / 403): alert, primary removed, the reason read-only',
    (block) => {
      expect(unassignDialogView({ blockedBy: null, serverBlock: block })).toEqual({
        showForm: true,
        formDisabled: true,
        note: null,
        alert: block,
        showConfirm: false,
        dismiss: 'close',
      });
    },
  );

  it('a 409 / 403 alert outranks a trip block the re-read brought in', () => {
    expect(unassignDialogView({ blockedBy: 'active_trip', serverBlock: 'stale' }).alert).toBe(
      'stale',
    );
  });

  it('`blockedBy` still unknown (journal not loaded) → the form', () => {
    expect(unassignDialogView({ blockedBy: undefined, serverBlock: null }).showConfirm).toBe(true);
  });
});

describe('unassignEffects (§7.9.23 B)', () => {
  const keys = (effects: ReturnType<typeof unassignEffects>) => effects.map((e) => e.key);

  it('with a team and a pending request: all five, the main consequence first', () => {
    const effects = unassignEffects({ teamName: '1.2.3', pendingTo: 'Piotr Wiśniewski' });
    expect(keys(effects)).toEqual([
      'effectTrips',
      'effectTeam',
      'effectAssign',
      'effectHistory',
      'effectPending',
    ]);
    expect(effects[1]).toEqual({ key: 'effectTeam', values: { team: '1.2.3' } });
    expect(effects[4]).toEqual({ key: 'effectPending', values: { to: 'Piotr Wiśniewski' } });
  });

  it('without a team: no «stays in team» line', () => {
    expect(keys(unassignEffects({ teamName: null, pendingTo: 'X' }))).toEqual([
      'effectTrips',
      'effectAssign',
      'effectHistory',
      'effectPending',
    ]);
  });

  it('without a pending request: no «cancelled» line', () => {
    expect(keys(unassignEffects({ teamName: '1.2.3', pendingTo: null }))).toEqual([
      'effectTrips',
      'effectTeam',
      'effectAssign',
      'effectHistory',
    ]);
  });

  it('neither: the three that always apply', () => {
    expect(keys(unassignEffects({ teamName: undefined, pendingTo: undefined }))).toEqual([
      'effectTrips',
      'effectAssign',
      'effectHistory',
    ]);
  });

  it('a pending RESIGNATION (2026-11-17, decision 9): its own last line, no «transfer to» line', () => {
    expect(
      unassignEffects({ teamName: '1.2.3', pendingTo: null, pendingResignation: true }),
    ).toEqual([
      { key: 'effectTrips' },
      { key: 'effectTeam', values: { team: '1.2.3' } },
      { key: 'effectAssign' },
      { key: 'effectHistory' },
      { key: 'effectPendingResignation' },
    ]);
    // Defensive: the resignation line wins over a stray target.
    expect(
      keys(unassignEffects({ teamName: null, pendingTo: 'X', pendingResignation: true })),
    ).toEqual(['effectTrips', 'effectAssign', 'effectHistory', 'effectPendingResignation']);
  });
});

describe('unassignRequestBody', () => {
  it('the planista on screen + the trimmed reason — accepted by the strict wire schema', () => {
    const plannerId = fid();
    const body = unassignRequestBody(plannerId, '  Planista zrezygnował.  \n');
    expect(body).toEqual({ plannerId, reason: 'Planista zrezygnował.' });
    expect(UnassignVehiclePlannerSchema.safeParse(body).success).toBe(true);
  });

  it('carries no other key (the body is `.strict()`)', () => {
    expect(Object.keys(unassignRequestBody(fid(), 'abc')).sort()).toEqual(['plannerId', 'reason']);
  });
});

describe('unassignErrorKind (docs/13 — stage B codes)', () => {
  it.each([
    [422, 'VEHICLE_HAS_ACTIVE_DELEGATION', 'activeTrip'],
    [409, 'VEHICLE_PLANNER_CHANGED', 'stale'],
    [403, 'VEHICLE_PLANNER_UNASSIGN_FORBIDDEN', 'forbidden'],
    [422, 'PLANNER_TRANSFER_REASON_INVALID', 'reasonInvalid'],
  ])('%i %s → %s', (status, code, kind) => {
    expect(unassignErrorKind(problem(status, code))).toBe(kind);
  });

  it('un-coded: 409 / 404 stale, 403 (permissions guard) forbidden', () => {
    expect(unassignErrorKind(problem(409))).toBe('stale');
    expect(unassignErrorKind(problem(404))).toBe('stale');
    expect(unassignErrorKind(problem(403))).toBe('forbidden');
  });

  it('network / 5xx / 400 / unknown → generic (toast, the dialog stays)', () => {
    expect(unassignErrorKind(new TypeError('Failed to fetch'))).toBe('generic');
    expect(unassignErrorKind(problem(500))).toBe('generic');
    expect(unassignErrorKind(problem(400))).toBe('generic');
    expect(unassignErrorKind(problem(422))).toBe('generic');
    expect(unassignErrorKind(new Error('boom'))).toBe('generic');
  });
});
