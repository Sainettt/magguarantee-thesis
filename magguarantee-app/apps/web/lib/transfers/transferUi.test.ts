import { describe, expect, it } from 'vitest';
import { RoleSchema, type Role } from '@magguarantee/shared';

import { permissionsFor } from '@/lib/auth/permissions';

import { person, transfer } from './fixtures';
import {
  approveBlockedOnCard,
  approveEffectTeam,
  blockedNoticeKey,
  canTransferFromDetail,
  cardActions,
  cardShowsHistory,
  decidableCount,
  decisionLineKey,
  pendingNoticeState,
  pendingTitle,
  personName,
  plannerCellState,
  type PlannerCellInput,
} from './transferUi';

describe('decidableCount (§17.4.3)', () => {
  it('counts only pending rows the viewer can decide', () => {
    const items = [
      transfer({ viewerCanDecide: true }),
      transfer({ viewerCanDecide: true }),
      // A lider's / an admin's own request, a request to the lider himself —
      // listed, not counted (R4).
      transfer({ viewerBlockedReason: 'requester' }),
      transfer({ viewerBlockedReason: 'target' }),
      // Defensive: a decided row never counts, whatever the flag says.
      transfer({ status: 'approved', viewerCanDecide: true }),
    ];
    expect(decidableCount(items)).toBe(2);
  });

  it('is 0 for an empty inbox', () => {
    expect(decidableCount([])).toBe(0);
  });

  it('counts a resignation whose approval waits for a trip — it can be rejected now (§17.16.6)', () => {
    const items = [
      transfer({
        kind: 'resignation',
        toPlanner: null,
        viewerCanDecide: true,
        approveBlockedBy: 'active_trip',
      }),
      transfer({ kind: 'resignation', toPlanner: null, viewerCanDecide: true }),
    ];
    expect(decidableCount(items)).toBe(2);
  });
});

describe('plannerCellState (§17.2.2 E1–E4)', () => {
  // docs/25 §3 B4 — the filer check reads PERMISSIONS (`request` + `fleet.write`);
  // the role only picks the sentence. Inputs are what `/auth/me` sends today.
  const cell = (
    viewerRole: Role | undefined,
    rest: Omit<PlannerCellInput, 'viewerRole' | 'viewerPermissions'>,
    lider = false,
  ) =>
    plannerCellState({
      viewerRole,
      viewerPermissions: viewerRole ? permissionsFor(viewerRole, lider) : [],
      ...rest,
    });

  it('E1 — opiekun, active vehicle, no pending → request button', () => {
    expect(
      cell('opiekun', {
        vehicleActive: true,
        history: 'ready',
        hasPending: false,
      }),
    ).toEqual({ reason: 'locked', action: 'request' });
  });

  it('E1 while the history loads → skeleton instead of the button', () => {
    expect(
      cell('opiekun', {
        vehicleActive: true,
        history: 'loading',
        hasPending: false,
      }).action,
    ).toBe('skeleton');
  });

  it('E1 when the history failed → the button stays (the api re-checks)', () => {
    expect(
      cell('opiekun', {
        vehicleActive: true,
        history: 'unavailable',
        hasPending: false,
      }).action,
    ).toBe('request');
  });

  it('E2 — admin, any active vehicle, no pending → the same button, his own reason (D9)', () => {
    expect(
      cell('admin', {
        vehicleActive: true,
        history: 'ready',
        hasPending: false,
      }),
    ).toEqual({ reason: 'lockedAdmin', action: 'request' });
  });

  it('E2 — the same skeleton while the history loads, the button when it failed', () => {
    const base = { vehicleActive: true, hasPending: false };
    expect(cell('admin', { ...base, history: 'loading' })).toEqual({
      reason: 'lockedAdmin',
      action: 'skeleton',
    });
    expect(cell('admin', { ...base, history: 'unavailable' })).toEqual({
      reason: 'lockedAdmin',
      action: 'request',
    });
  });

  it('E3 — a switched-off vehicle: inactive reason, no action (not even a skeleton), any role', () => {
    for (const viewerRole of ['admin', 'opiekun', 'pracownik'] as const) {
      for (const history of ['loading', 'ready', 'unavailable'] as const) {
        expect(
          cell(viewerRole, {
            vehicleActive: false,
            history,
            hasPending: false,
          }),
        ).toEqual({ reason: 'lockedInactive', action: null });
      }
    }
  });

  it.each([
    ['opiekun', 'locked'],
    ['admin', 'lockedAdmin'],
  ] as const)('E4 — %s: a pending request removes the button, the reason stays', (viewerRole, reason) => {
    expect(
      cell(viewerRole, {
        vehicleActive: true,
        history: 'ready',
        hasPending: true,
      }),
    ).toEqual({ reason, action: null });
  });

  it.each(['pracownik', 'planista', undefined] as const)(
    'roles outside the edit form filers (%s) never get the button',
    (viewerRole) => {
      expect(
        cell(viewerRole, {
          vehicleActive: true,
          history: 'ready',
          hasPending: false,
        }),
      ).toEqual({ reason: 'locked', action: null });
    },
  );

  it('a lider planista holds `decide` but still files from the detail modal, not here', () => {
    expect(
      cell('planista', { vehicleActive: true, history: 'ready', hasPending: false }, true),
    ).toEqual({ reason: 'locked', action: null });
  });

  // Frozen pre-B4 rule (role-keyed) — the new one must agree for every
  // role × lider × vehicle state × history × pending.
  function legacyCell({
    viewerRole,
    vehicleActive,
    history,
    hasPending,
  }: Omit<PlannerCellInput, 'viewerPermissions'>) {
    const reason = !vehicleActive
      ? 'lockedInactive'
      : viewerRole === 'admin'
        ? 'lockedAdmin'
        : 'locked';
    const canFile =
      (viewerRole === 'opiekun' || viewerRole === 'admin') && vehicleActive;
    if (!canFile) return { reason, action: null };
    if (history === 'loading') return { reason, action: 'skeleton' };
    if (hasPending) return { reason, action: null };
    return { reason, action: 'request' };
  }

  it('≡ the pre-B4 role rule for every input', () => {
    const roles: (Role | undefined)[] = [undefined, ...RoleSchema.options];
    for (const viewerRole of roles) {
      for (const lider of [false, true]) {
        for (const vehicleActive of [false, true]) {
          for (const history of ['loading', 'ready', 'unavailable'] as const) {
            for (const hasPending of [false, true]) {
              const rest = { vehicleActive, history, hasPending };
              expect(cell(viewerRole, rest, lider)).toEqual(
                legacyCell({ viewerRole, ...rest }),
              );
            }
          }
        }
      }
    }
  });
});

describe('canTransferFromDetail (§17.6.3)', () => {
  const me = '00000000-0000-4000-8000-00000000abcd';
  const base = {
    viewerRole: 'planista' as const,
    viewerId: me,
    vehicle: { plannerId: me, active: true },
    historyReady: true,
    hasPending: false,
  };

  it('the current planista of an active vehicle without pending → shown', () => {
    expect(canTransferFromDetail(base)).toBe(true);
  });

  it.each([
    ['another planista', { vehicle: { plannerId: 'x', active: true } }],
    ['a switched-off vehicle', { vehicle: { plannerId: me, active: false } }],
    ['a pending request', { hasPending: true }],
    ['history not loaded yet', { historyReady: false }],
    // Both file from the edit form instead (E1 / E2, D9) — one entry per role.
    ['admin (goes through «Edytuj», E2)', { viewerRole: 'admin' as const }],
    ['opiekun (goes through «Edytuj», E1)', { viewerRole: 'opiekun' as const }],
  ])('hidden for %s', (_label, patch) => {
    expect(canTransferFromDetail({ ...base, ...patch })).toBe(false);
  });
});

describe('cardActions (§17.5.3)', () => {
  it('decider + viewerCanDecide → decide', () => {
    expect(cardActions(transfer({ viewerCanDecide: true }), 'decider')).toEqual({
      kind: 'decide',
    });
  });

  it.each(['target', 'requester'] as const)(
    'decider + blocked (%s) → LockNotice with that reason',
    (reason) => {
      expect(
        cardActions(transfer({ viewerBlockedReason: reason }), 'decider'),
      ).toEqual({ kind: 'blocked', reason });
    },
  );

  it('author + viewerCanCancel → cancel', () => {
    expect(cardActions(transfer({ viewerCanCancel: true }), 'author')).toEqual({
      kind: 'cancel',
    });
  });

  it('the author list never shows decide buttons, even for a decider flag', () => {
    expect(cardActions(transfer({ viewerCanDecide: true }), 'author')).toEqual({
      kind: 'none',
    });
  });

  it.each(['approved', 'rejected', 'cancelled'] as const)(
    '%s rows → no actions in either mode',
    (status) => {
      const t = transfer({ status, viewerCanDecide: true, viewerCanCancel: true });
      expect(cardActions(t, 'decider')).toEqual({ kind: 'none' });
      expect(cardActions(t, 'author')).toEqual({ kind: 'none' });
    },
  );
});

describe('blockedNoticeKey (§17.5.4)', () => {
  it('the target planista is told an administrator decides', () => {
    expect(blockedNoticeKey('target', 'planista')).toBe('blockedTarget');
  });

  it('a lider-author is told an administrator decides', () => {
    expect(blockedNoticeKey('requester', 'planista')).toBe('blockedRequester');
  });

  it('an admin-author is told ANOTHER admin or the current lider decides', () => {
    expect(blockedNoticeKey('requester', 'admin')).toBe('blockedRequesterAdmin');
  });
});

describe('pendingNoticeState (§17.2.2 E4)', () => {
  const adminId = '00000000-0000-4000-8000-0000000000ad';
  const admin = { role: 'admin' as const, id: adminId };

  it('admin author → cancel + the «who decides» note, never the review link', () => {
    const tr = transfer({
      requestedBy: person({ id: adminId, role: 'admin' }),
      viewerCanCancel: true,
      viewerBlockedReason: 'requester',
    });
    expect(pendingNoticeState(tr, admin)).toEqual({
      showAdminAuthorNote: true,
      action: 'cancel',
    });
  });

  it('admin who is not the author → the review link only', () => {
    expect(pendingNoticeState(transfer({ viewerCanDecide: true }), admin)).toEqual({
      showAdminAuthorNote: false,
      action: 'review',
    });
  });

  it('admin author without the cancel flag (defensive) → no link, no cancel', () => {
    const tr = transfer({ requestedBy: person({ id: adminId, role: 'admin' }) });
    expect(pendingNoticeState(tr, admin)).toEqual({
      showAdminAuthorNote: true,
      action: null,
    });
  });

  it.each(['opiekun', 'planista'] as const)('%s author → cancel, no note', (role) => {
    const me = '00000000-0000-4000-8000-0000000000aa';
    const tr = transfer({ requestedBy: person({ id: me, role }), viewerCanCancel: true });
    expect(pendingNoticeState(tr, { role, id: me })).toEqual({
      showAdminAuthorNote: false,
      action: 'cancel',
    });
  });

  it('a non-author opiekun → nothing', () => {
    expect(
      pendingNoticeState(transfer(), { role: 'opiekun', id: 'someone-else' }),
    ).toEqual({ showAdminAuthorNote: false, action: null });
  });

  it('unknown viewer (auth still loading) → nothing', () => {
    expect(
      pendingNoticeState(transfer(), { role: undefined, id: undefined }),
    ).toEqual({ showAdminAuthorNote: false, action: null });
  });
});

describe('approveEffectTeam — «Zatwierdź» effectTeam line (Teams T2, §7.9.20 D)', () => {
  const TEAM_A = { id: '00000000-0000-4000-8000-0000000000a1', name: '1.2.2' };
  const TEAM_B = { id: '00000000-0000-4000-8000-0000000000b1', name: '1.2.5' };
  const withTeams = (
    vehicleTeam: typeof TEAM_A | null,
    targetTeam: typeof TEAM_A | null,
  ) => {
    const base = transfer();
    return transfer({
      vehicle: { ...base.vehicle, dispatchTeam: vehicleTeam },
      toPlanner: { ...person({ name: 'Piotr Wiśniewski' }), team: targetTeam },
    });
  };

  it('the new planista has an active team other than the vehicle\'s → the line names it', () => {
    expect(approveEffectTeam(withTeams(TEAM_A, TEAM_B))).toBe('1.2.5');
  });

  it('a vehicle without a team moves into the new planista\'s team → the line', () => {
    expect(approveEffectTeam(withTeams(null, TEAM_B))).toBe('1.2.5');
  });

  it('already in that team → no line', () => {
    expect(approveEffectTeam(withTeams(TEAM_B, TEAM_B))).toBeNull();
  });

  it('the new planista has no active team (api sends null) → no line, the vehicle keeps its team', () => {
    expect(approveEffectTeam(withTeams(TEAM_A, null))).toBeNull();
    expect(approveEffectTeam(withTeams(null, null))).toBeNull();
  });

  it('the default fixture (no teams at all) has no line', () => {
    expect(approveEffectTeam(transfer())).toBeNull();
  });
});

describe('resignation on the request card (2026-11-17, §17.16.1–2)', () => {
  const resignation = (overrides: Parameters<typeof transfer>[0] = {}) =>
    transfer({ kind: 'resignation', toPlanner: null, ...overrides });

  describe('approveBlockedOnCard — the amber note + disabled «Zatwierdź» (D11)', () => {
    it('decider who may decide a pending resignation blocked by a trip → note', () => {
      expect(
        approveBlockedOnCard(
          resignation({ viewerCanDecide: true, approveBlockedBy: 'active_trip' }),
          'decider',
        ),
      ).toBe(true);
    });

    it.each([
      ['no blocker', { viewerCanDecide: true, approveBlockedBy: null }, 'decider'],
      ['may not decide (LockNotice instead)', { viewerBlockedReason: 'requester' as const, approveBlockedBy: 'active_trip' as const }, 'decider'],
      ['the author list', { viewerCanCancel: true, approveBlockedBy: 'active_trip' as const }, 'author'],
      ['decided (defensive)', { status: 'rejected' as const, viewerCanDecide: true, approveBlockedBy: 'active_trip' as const }, 'decider'],
    ] as const)('%s → no note', (_label, overrides, mode) => {
      expect(approveBlockedOnCard(resignation(overrides), mode)).toBe(false);
    });

    it('with the blocker the card still offers decide buttons (Odrzuć stays usable)', () => {
      expect(
        cardActions(
          resignation({ viewerCanDecide: true, approveBlockedBy: 'active_trip' }),
          'decider',
        ),
      ).toEqual({ kind: 'decide' });
    });
  });

  describe('cardShowsHistory — decision 12', () => {
    it('the author\'s approved resignation → no «Historia planistów» (and no action row)', () => {
      const approved = resignation({ status: 'approved' });
      expect(cardShowsHistory(approved, 'author')).toBe(false);
      expect(cardActions(approved, 'author')).toEqual({ kind: 'none' });
    });

    it.each([
      ['author, pending resignation', resignation({ status: 'pending' }), 'author'],
      ['author, rejected resignation', resignation({ status: 'rejected' }), 'author'],
      ['author, cancelled resignation', resignation({ status: 'cancelled' }), 'author'],
      ['decider, approved resignation', resignation({ status: 'approved' }), 'decider'],
      ['author, approved transfer', transfer({ status: 'approved' }), 'author'],
    ] as const)('%s → «Historia planistów» stays', (_label, tr, mode) => {
      expect(cardShowsHistory(tr, mode)).toBe(true);
    });
  });

  describe('decisionLineKey — who closed it', () => {
    const author = person({ name: 'Anna Nowak' });
    const lider = person({ name: 'Marek Nowicki', lider: true });

    it('approved / rejected → the decider; without one (deleted) → no line', () => {
      expect(decisionLineKey(resignation({ status: 'approved', decidedBy: lider }))).toBe('approvedBy');
      expect(decisionLineKey(resignation({ status: 'rejected', decidedBy: lider }))).toBe('rejectedBy');
      expect(decisionLineKey(resignation({ status: 'approved', decidedBy: null }))).toBeNull();
    });

    it('cancelled by the author → cancelledAt', () => {
      expect(
        decisionLineKey(
          resignation({
            status: 'cancelled',
            requestedBy: author,
            decidedBy: author,
            cancelCause: 'author',
          }),
        ),
      ).toBe('cancelledAt');
    });

    it('cancelled by a direct removal (decision 9) → cancelledByUnassign', () => {
      expect(
        decisionLineKey(
          resignation({
            status: 'cancelled',
            requestedBy: author,
            decidedBy: lider,
            cancelCause: 'unassign',
          }),
        ),
      ).toBe('cancelledByUnassign');
    });

    it('cancelled by a deactivation → cancelledBy (W9), as for a transfer', () => {
      const admin = person({ role: 'admin' });
      expect(
        decisionLineKey(
          resignation({
            status: 'cancelled',
            requestedBy: author,
            decidedBy: admin,
            cancelCause: 'deactivation',
          }),
        ),
      ).toBe('cancelledBy');
      expect(
        decisionLineKey(transfer({ status: 'cancelled', decidedBy: admin })),
      ).toBe('cancelledBy');
    });

    it('`unassign` without a known remover falls back to cancelledAt; pending → none', () => {
      expect(
        decisionLineKey(resignation({ status: 'cancelled', decidedBy: null, cancelCause: 'unassign' })),
      ).toBe('cancelledAt');
      expect(decisionLineKey(resignation())).toBeNull();
    });
  });

  describe('pendingTitle — the notice and the badge title (§17.16.5)', () => {
    it('a resignation has its own title, no target', () => {
      expect(pendingTitle(resignation())).toEqual({ key: 'pendingTitleResignation' });
    });

    it('a transfer names its target', () => {
      expect(pendingTitle(transfer())).toEqual({
        key: 'pendingTitle',
        values: { to: 'Piotr Wiśniewski' },
      });
    });
  });

  it('approveEffectTeam — a resignation moves the vehicle nowhere', () => {
    expect(
      approveEffectTeam(
        resignation({
          vehicle: { ...transfer().vehicle, dispatchTeam: { id: 't', name: '1.2.3' } },
        }),
      ),
    ).toBeNull();
  });
});

describe('personName', () => {
  it('prefers the name, falls back to the login, em-dash for none', () => {
    expect(personName({ name: 'Anna Nowak', login: 'anowak' })).toBe('Anna Nowak');
    expect(personName({ name: null, login: 'anowak' })).toBe('anowak');
    expect(personName({ name: '  ', login: 'anowak' })).toBe('anowak');
    expect(personName(null)).toBe('—');
  });
});
