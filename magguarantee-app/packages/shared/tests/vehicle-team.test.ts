// Teams T2 (2026-11-13) — «ciągnik należy do zespołu swojego planisty»: the
// pure rule behind `Vehicle.dispatchTeamId` on create / edit
// (`domain/vehicle-team.ts`).

import { describe, expect, it } from 'vitest';

import {
  effectivePlannerTeam,
  isVehicleAwaitingAssignment,
  resolveVehicleTeamOnCreate,
  resolveVehicleTeamOnUpdate,
  vehicleAssignmentGaps,
} from '../src/domain/vehicle-team';

const PLANNER_TEAM = 'team-planner';
const OTHER_TEAM = 'team-other';

describe('effectivePlannerTeam', () => {
  it('an active team counts', () => {
    const team = { id: PLANNER_TEAM, name: '1.2.2', active: true };
    expect(effectivePlannerTeam(team)).toBe(team);
  });

  it('an INACTIVE team is «bez zespołu»', () => {
    expect(effectivePlannerTeam({ id: PLANNER_TEAM, active: false })).toBeNull();
  });

  it.each([null, undefined])('no team (%s) is «bez zespołu»', (team) => {
    expect(effectivePlannerTeam(team)).toBeNull();
  });
});

describe('resolveVehicleTeamOnCreate', () => {
  it('the planista has a team → his team, the request agreeing with it', () => {
    expect(resolveVehicleTeamOnCreate(PLANNER_TEAM, PLANNER_TEAM)).toEqual({
      teamId: PLANNER_TEAM,
      source: 'planner',
      ignoredRequestedTeamId: null,
    });
  });

  it('the planista has a team → a DIFFERENT requested team is ignored (stale tab)', () => {
    expect(resolveVehicleTeamOnCreate(PLANNER_TEAM, OTHER_TEAM)).toEqual({
      teamId: PLANNER_TEAM,
      source: 'planner',
      ignoredRequestedTeamId: OTHER_TEAM,
    });
  });

  it('the planista has a team → no requested team is fine', () => {
    expect(resolveVehicleTeamOnCreate(PLANNER_TEAM, undefined)).toEqual({
      teamId: PLANNER_TEAM,
      source: 'planner',
      ignoredRequestedTeamId: null,
    });
  });

  it('no team → the manual choice is used', () => {
    expect(resolveVehicleTeamOnCreate(null, OTHER_TEAM)).toEqual({
      teamId: OTHER_TEAM,
      source: 'manual',
      ignoredRequestedTeamId: null,
    });
  });

  it('no team and no choice → null (the api / schema decide whether that is allowed)', () => {
    expect(resolveVehicleTeamOnCreate(null, undefined).teamId).toBeNull();
  });
});

describe('resolveVehicleTeamOnUpdate', () => {
  it('the planista has a team, the vehicle already in it → nothing to write', () => {
    expect(resolveVehicleTeamOnUpdate(PLANNER_TEAM, PLANNER_TEAM, undefined)).toEqual({
      teamId: undefined,
      source: 'planner',
      ignoredRequestedTeamId: null,
    });
  });

  it('the planista has a team, a requested change is ignored', () => {
    expect(resolveVehicleTeamOnUpdate(PLANNER_TEAM, PLANNER_TEAM, OTHER_TEAM)).toEqual({
      teamId: undefined,
      source: 'planner',
      ignoredRequestedTeamId: OTHER_TEAM,
    });
  });

  it.each([
    ['another team', OTHER_TEAM],
    ['no team', null],
  ])('the planista has a team, the vehicle in %s → brought to his team', (_label, current) => {
    expect(resolveVehicleTeamOnUpdate(PLANNER_TEAM, current, undefined)).toEqual({
      teamId: PLANNER_TEAM,
      source: 'planner',
      ignoredRequestedTeamId: null,
    });
  });

  it('the planista has a team, the request names it explicitly → not reported as ignored', () => {
    expect(resolveVehicleTeamOnUpdate(PLANNER_TEAM, OTHER_TEAM, PLANNER_TEAM)).toEqual({
      teamId: PLANNER_TEAM,
      source: 'planner',
      ignoredRequestedTeamId: null,
    });
  });

  it('no team → the requested value is applied', () => {
    expect(resolveVehicleTeamOnUpdate(null, PLANNER_TEAM, OTHER_TEAM)).toEqual({
      teamId: OTHER_TEAM,
      source: 'manual',
      ignoredRequestedTeamId: null,
    });
  });

  it('no team, the PATCH does not touch the team → untouched', () => {
    expect(resolveVehicleTeamOnUpdate(null, OTHER_TEAM, undefined)).toEqual({
      teamId: undefined,
      source: 'manual',
      ignoredRequestedTeamId: null,
    });
  });

  it('no team, an explicit null is passed through (the schema decides whether it is allowed)', () => {
    expect(resolveVehicleTeamOnUpdate(null, OTHER_TEAM, null).teamId).toBeNull();
  });
});

// Stage A (user decisions 2026-11-13) — a vehicle without a planista and / or
// a team; the wyjazd gate and the `awaitingAssignment` flag.
describe('a vehicle without a planista (stage A, 2026-11-13)', () => {
  it('create without a planista → the manual choice, which may be «Bez zespołu» (null)', () => {
    expect(resolveVehicleTeamOnCreate(null, null)).toEqual({
      teamId: null,
      source: 'manual',
      ignoredRequestedTeamId: null,
    });
    expect(resolveVehicleTeamOnCreate(null, OTHER_TEAM).teamId).toBe(OTHER_TEAM);
  });

  it('a planista WITH an active team still wins over an explicit null (nothing reported as ignored)', () => {
    expect(resolveVehicleTeamOnCreate(PLANNER_TEAM, null)).toEqual({
      teamId: PLANNER_TEAM,
      source: 'planner',
      ignoredRequestedTeamId: null,
    });
  });

  it('edit of a vehicle without a planista → the request clears the team (manual null)', () => {
    expect(resolveVehicleTeamOnUpdate(null, OTHER_TEAM, null)).toEqual({
      teamId: null,
      source: 'manual',
      ignoredRequestedTeamId: null,
    });
  });

  it('first planista with an active team → the vehicle moves into it, the request is ignored', () => {
    expect(resolveVehicleTeamOnUpdate(PLANNER_TEAM, null, OTHER_TEAM)).toEqual({
      teamId: PLANNER_TEAM,
      source: 'planner',
      ignoredRequestedTeamId: OTHER_TEAM,
    });
  });
});

describe('vehicleAssignmentGaps / isVehicleAwaitingAssignment', () => {
  it.each([
    ['planista and team', { plannerId: 'p', dispatchTeamId: 't' }, []],
    ['no planista', { plannerId: null, dispatchTeamId: 't' }, ['planner']],
    ['no team', { plannerId: 'p', dispatchTeamId: null }, ['team']],
    ['neither', { plannerId: null, dispatchTeamId: null }, ['planner', 'team']],
  ] as const)('%s', (_label, vehicle, gaps) => {
    expect(vehicleAssignmentGaps(vehicle)).toEqual(gaps);
    expect(isVehicleAwaitingAssignment(vehicle)).toBe(gaps.length > 0);
  });

  it('reads only the two ids — an inactive team is a team (it does not block)', () => {
    const vehicle = { plannerId: 'p', dispatchTeamId: 't', dispatchTeam: { id: 't', active: false } };
    expect(isVehicleAwaitingAssignment(vehicle)).toBe(false);
  });
});
