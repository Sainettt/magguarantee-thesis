import { describe, expect, it } from 'vitest';
import {
  TeamPlannerImpactRequestSchema,
  type LookupPlannerDto,
  type TeamMemberDto,
  type TeamPlannerImpactDto,
} from '@magguarantee/shared';

import { teamRosterPatch } from './teamRoster';
import {
  impactVehicleTotal,
  moveLines,
  needsMoveConfirmation,
  plannerImpactRequest,
  plannerRemovals,
  reactivationConfirmDisabled,
  reactivationImpactRequest,
  reactivationPreview,
  showInactiveNoMove,
} from './teamVehicleMoves';

const TEAM_ID = '00000000-0000-4000-8000-0000000000aa';
const OTHER = { id: '00000000-0000-4000-8000-0000000000bb', name: '1.2.3' };

const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const P3 = '00000000-0000-4000-8000-000000000003';
const D1 = '00000000-0000-4000-8000-000000000011';

/** The preview body must pass the api's strict schema (no stray save keys). */
const valid = (body: unknown) => TeamPlannerImpactRequestSchema.safeParse(body).success;

describe('plannerImpactRequest — create', () => {
  it('mirrors the POST: the roster and `active`', () => {
    const body = plannerImpactRequest(null, {
      active: true,
      plannerIds: [P1, P2],
    });
    expect(body).toEqual({ plannerIds: [P1, P2], active: true });
    expect(valid(body)).toBe(true);
  });

  it('the save body as a whole (name, dispatchers) does not leak into the preview', () => {
    const save = { name: '1.2.5', active: true, dispatcherIds: [D1], plannerIds: [P1] };
    const body = plannerImpactRequest(null, save);
    expect(body).toEqual({ plannerIds: [P1], active: true });
    expect(valid(body)).toBe(true);
  });

  it('a new team saved inactive moves nothing → no preview (inactiveNoMove instead)', () => {
    expect(plannerImpactRequest(null, { active: false, plannerIds: [P1] })).toBeNull();
  });

  it('a new team without planiści moves nothing → no preview', () => {
    expect(plannerImpactRequest(null, { active: true, plannerIds: [] })).toBeNull();
    expect(plannerImpactRequest(null, { active: true })).toBeNull();
  });
});

describe('plannerImpactRequest — update', () => {
  const team = { dispatchers: [{ id: D1 }], planners: [{ id: P1 }] };

  it('a changed roster: teamId + the roster + active, exactly like the PATCH', () => {
    const values = { dispatcherIds: [D1], plannerIds: [P1, P2] };
    const patch = { name: '1.2.2', active: true, ...teamRosterPatch(team, values) };
    const body = plannerImpactRequest(TEAM_ID, patch);
    expect(body).toEqual({ teamId: TEAM_ID, plannerIds: [P1, P2], active: true });
    expect(valid(body)).toBe(true);
  });

  it('an untouched roster: no `plannerIds` key (the server reads the stored one)', () => {
    const values = { dispatcherIds: [D1], plannerIds: [P1] };
    const patch = { name: 'renamed', active: true, ...teamRosterPatch(team, values) };
    const body = plannerImpactRequest(TEAM_ID, patch);
    // Still asked: `active: true` may reactivate a team deactivated meanwhile.
    expect(body).toEqual({ teamId: TEAM_ID, active: true });
    expect(valid(body)).toBe(true);
  });

  it('a team saved inactive → no preview, whatever the roster', () => {
    expect(plannerImpactRequest(TEAM_ID, { active: false, plannerIds: [P1, P2] })).toBeNull();
  });

  it('`active` absent stays absent (unchanged server-side)', () => {
    expect(plannerImpactRequest(TEAM_ID, { plannerIds: [P2] })).toEqual({
      teamId: TEAM_ID,
      plannerIds: [P2],
    });
  });
});

describe('reactivationImpactRequest (§7.9.20 G)', () => {
  it('{ teamId, active: true } — valid for the api', () => {
    const body = reactivationImpactRequest(TEAM_ID);
    expect(body).toEqual({ teamId: TEAM_ID, active: true });
    expect(valid(body)).toBe(true);
  });
});

const IMPACT: TeamPlannerImpactDto = [
  { planner: { id: P1, login: 'anowak', name: 'Anna Nowak' }, fromTeam: OTHER, vehicleCount: 4 },
  { planner: { id: P1, login: 'anowak', name: 'Anna Nowak' }, fromTeam: null, vehicleCount: 2 },
  { planner: { id: P2, login: 'pwis', name: null }, fromTeam: null, vehicleCount: 1 },
];

describe('the move dialog (§7.9.20 B)', () => {
  it('an empty preview saves without the dialog; anything else asks', () => {
    expect(needsMoveConfirmation([])).toBe(false);
    expect(needsMoveConfirmation(IMPACT)).toBe(true);
  });

  it('a line per planista × source team, in the server order; `from: null` = without a team', () => {
    expect(moveLines(IMPACT)).toEqual([
      { key: `${P1}:${OTHER.id}`, name: 'Anna Nowak', count: 4, from: '1.2.3' },
      { key: `${P1}:none`, name: 'Anna Nowak', count: 2, from: null },
      { key: `${P2}:none`, name: 'pwis', count: 1, from: null },
    ]);
  });

  it('line keys are unique', () => {
    const keys = moveLines(IMPACT).map((line) => line.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('impactVehicleTotal sums every row', () => {
    expect(impactVehicleTotal(IMPACT)).toBe(7);
    expect(impactVehicleTotal([])).toBe(0);
  });
});

describe('showInactiveNoMove', () => {
  it('only for an inactive team with planiści', () => {
    expect(showInactiveNoMove(false, [P1])).toBe(true);
    expect(showInactiveNoMove(false, [])).toBe(false);
    expect(showInactiveNoMove(true, [P1])).toBe(false);
  });
});

describe('plannerRemovals — «nie będzie w żadnym zespole» (§7.9.20 C)', () => {
  const member = (id: string, name: string | null, login: string): TeamMemberDto => ({
    id,
    name,
    login,
    active: true,
  });
  const roster = [member(P1, 'Anna Nowak', 'anowak'), member(P2, null, 'pwis'), member(P3, 'Ola', 'ola')];
  const lookupRow = (
    id: string,
    name: string | null,
    login: string,
    team: LookupPlannerDto['team'],
  ): LookupPlannerDto => ({ id, name, login, lider: false, team });
  const THIS = { id: TEAM_ID, name: '1.2.2', active: true };
  const annaRow = lookupRow(P1, 'Anna Nowak', 'anowak', THIS);
  const lookup = [
    annaRow,
    lookupRow(P2, null, 'pwis', THIS),
    // Moved to another team meanwhile — his removal here is not «no team».
    lookupRow(P3, 'Ola', 'ola', { ...OTHER, active: true }),
  ];

  it('a stored planista taken off is listed; the kept ones are not', () => {
    expect(plannerRemovals(roster, lookup, TEAM_ID, [P2, P3])).toEqual([
      { id: P1, name: 'Anna Nowak' },
    ]);
  });

  it('roster order, login when there is no name', () => {
    expect(plannerRemovals(roster, lookup, TEAM_ID, [])).toEqual([
      { id: P1, name: 'Anna Nowak' },
      { id: P2, name: 'pwis' },
    ]);
  });

  it('skips one the lookup already places in another team', () => {
    expect(plannerRemovals(roster, lookup, TEAM_ID, [P1, P2])).toEqual([]);
  });

  it('an inactive user (not in the lookup) is listed by his roster name', () => {
    expect(plannerRemovals(roster, [annaRow], TEAM_ID, [P1])).toEqual([
      { id: P2, name: 'pwis' },
      { id: P3, name: 'Ola' },
    ]);
  });

  it('while the lookup loads every removed member is listed', () => {
    expect(plannerRemovals(roster, undefined, TEAM_ID, [P1])).toEqual([
      { id: P2, name: 'pwis' },
      { id: P3, name: 'Ola' },
    ]);
  });

  it('nothing removed → no lines', () => {
    expect(plannerRemovals(roster, lookup, TEAM_ID, [P1, P2, P3])).toEqual([]);
  });
});

describe('reactivationPreview (§7.9.20 G)', () => {
  it('loading → skeleton, «Aktywuj» disabled', () => {
    const preview = reactivationPreview({ isPending: true, isError: false, data: undefined });
    expect(preview).toEqual({ kind: 'loading' });
    expect(reactivationConfirmDisabled(preview)).toBe(true);
  });

  it('error → alert, «Aktywuj» stays disabled (also with an older answer at hand)', () => {
    const fresh = reactivationPreview({ isPending: false, isError: true, data: undefined });
    expect(fresh).toEqual({ kind: 'error' });
    expect(reactivationConfirmDisabled(fresh)).toBe(true);
    expect(reactivationPreview({ isPending: false, isError: true, data: IMPACT })).toEqual({
      kind: 'error',
    });
  });

  it('nothing moves → no line, «Aktywuj» enabled', () => {
    const preview = reactivationPreview({ isPending: false, isError: false, data: [] });
    expect(preview).toEqual({ kind: 'none' });
    expect(reactivationConfirmDisabled(preview)).toBe(false);
  });

  it('vehicles move → one total, «Aktywuj» enabled', () => {
    const preview = reactivationPreview({ isPending: false, isError: false, data: IMPACT });
    expect(preview).toEqual({ kind: 'count', count: 7 });
    expect(reactivationConfirmDisabled(preview)).toBe(false);
  });
});
