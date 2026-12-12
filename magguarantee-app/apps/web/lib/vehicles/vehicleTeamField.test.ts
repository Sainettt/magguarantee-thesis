import { describe, expect, it } from 'vitest';
import { VehicleEditFormSchema, type LookupPlannerDto } from '@magguarantee/shared';

import {
  vehicleTeamAfterPlannerChange,
  vehicleTeamField,
  vehicleTeamFieldLocked,
  vehicleTeamFieldManual,
  vehicleTeamSubmitValue,
  type VehicleTeamField,
} from './vehicleTeamField';

const ACTIVE_TEAM = { id: '00000000-0000-4000-8000-0000000000aa', name: '1.2.2', active: true };
const INACTIVE_TEAM = { id: '00000000-0000-4000-8000-0000000000bb', name: '1.2.9', active: false };
const OTHER_TEAM_ID = '00000000-0000-4000-8000-0000000000cc';

/** In an active team. */
const anna: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000001',
  login: 'anowak',
  name: 'Anna Nowak',
  lider: false,
  team: ACTIVE_TEAM,
};
/** In an inactive team — counts as «bez zespołu». */
const piotr: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000002',
  login: 'pwisniewski',
  name: 'Piotr Wiśniewski',
  lider: false,
  team: INACTIVE_TEAM,
};
/** In no team. */
const ewa: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000003',
  login: 'ewa',
  name: null,
  lider: false,
  team: null,
};
const PLANNERS = [anna, piotr, ewa];

const Z2: VehicleTeamField = { kind: 'fromPlanner', team: { id: ACTIVE_TEAM.id, name: '1.2.2' } };

describe('vehicleTeamField — the Z1–Z4 faces (§7.9.20 A)', () => {
  it('Z1: create without a planista → «choose the planista first»', () => {
    expect(vehicleTeamField({ mode: 'create', plannerId: undefined, planners: PLANNERS })).toEqual({
      kind: 'pickPlanner',
    });
    // Nothing picked in the planista field yet (`''`).
    expect(vehicleTeamField({ mode: 'create', plannerId: '', planners: PLANNERS })).toEqual({
      kind: 'pickPlanner',
    });
  });

  it('Z1 does not wait for the lookup', () => {
    expect(vehicleTeamField({ mode: 'create', plannerId: '', planners: undefined })).toEqual({
      kind: 'pickPlanner',
    });
  });

  it('Z2 on create: the planista\'s active team, locked (no `active` leaks into the ref)', () => {
    expect(vehicleTeamField({ mode: 'create', plannerId: anna.id, planners: PLANNERS })).toEqual(Z2);
  });

  it('Z2 on edit: the same — the vehicle\'s planista has an active team', () => {
    expect(vehicleTeamField({ mode: 'edit', plannerId: anna.id, planners: PLANNERS })).toEqual(Z2);
  });

  it('Z3: create, the planista is in no team → manual, plain hint', () => {
    expect(vehicleTeamField({ mode: 'create', plannerId: ewa.id, planners: PLANNERS })).toEqual({
      kind: 'manual',
      inactiveTeam: null,
    });
  });

  it('Z3: create, the planista\'s team is inactive → manual, the hint names the team', () => {
    expect(vehicleTeamField({ mode: 'create', plannerId: piotr.id, planners: PLANNERS })).toEqual({
      kind: 'manual',
      inactiveTeam: '1.2.9',
    });
  });

  it('Z4: edit, no team / inactive team → the manual choice stays (decision 2026-11-13)', () => {
    expect(vehicleTeamField({ mode: 'edit', plannerId: ewa.id, planners: PLANNERS })).toEqual({
      kind: 'manual',
      inactiveTeam: null,
    });
    expect(vehicleTeamField({ mode: 'edit', plannerId: piotr.id, planners: PLANNERS })).toEqual({
      kind: 'manual',
      inactiveTeam: '1.2.9',
    });
  });

  it('edit of a vehicle without a planista (A6, nothing picked) → noPlanner', () => {
    expect(vehicleTeamField({ mode: 'edit', plannerId: null, planners: PLANNERS })).toEqual({
      kind: 'noPlanner',
    });
    // An edit always has an answer — «no answer» reads as «no planista».
    expect(vehicleTeamField({ mode: 'edit', plannerId: '', planners: PLANNERS })).toEqual({
      kind: 'noPlanner',
    });
  });

  it('create, «Bez planisty (na razie)» (null) → noPlanner (A2), not Z1', () => {
    expect(vehicleTeamField({ mode: 'create', plannerId: null, planners: PLANNERS })).toEqual({
      kind: 'noPlanner',
    });
    // Does not wait for the lookup either.
    expect(vehicleTeamField({ mode: 'create', plannerId: null, planners: undefined })).toEqual({
      kind: 'noPlanner',
    });
  });

  it('A6, a planista picked on edit → his face (no vehicle team to fall back on)', () => {
    expect(vehicleTeamField({ mode: 'edit', plannerId: anna.id, planners: PLANNERS })).toEqual(Z2);
    expect(vehicleTeamField({ mode: 'edit', plannerId: ewa.id, planners: PLANNERS })).toEqual({
      kind: 'manual',
      inactiveTeam: null,
    });
  });

  it('a planista the lookup does not list (deactivated user) → manual (the api stays authoritative)', () => {
    expect(
      vehicleTeamField({
        mode: 'edit',
        plannerId: '00000000-0000-4000-8000-000000000099',
        planners: PLANNERS,
      }),
    ).toEqual({ kind: 'manual', inactiveTeam: null });
  });

  it('the lookup still loading → `loading`; failed → manual', () => {
    expect(vehicleTeamField({ mode: 'edit', plannerId: anna.id, planners: undefined })).toEqual({
      kind: 'loading',
    });
    expect(vehicleTeamField({ mode: 'create', plannerId: anna.id, planners: undefined })).toEqual({
      kind: 'loading',
    });
    expect(
      vehicleTeamField({
        mode: 'edit',
        plannerId: anna.id,
        planners: undefined,
        plannersFailed: true,
      }),
    ).toEqual({ kind: 'manual', inactiveTeam: null });
  });
});

describe('vehicleTeamField — edit falls back to `vehicle.planner.team` (T3)', () => {
  /** A deactivated planista — `/lookups/planisci` does not list him. */
  const GONE = '00000000-0000-4000-8000-000000000099';
  const edit = (plannerTeam: LookupPlannerDto['team'] | undefined) =>
    vehicleTeamField({ mode: 'edit', plannerId: GONE, planners: PLANNERS, plannerTeam });

  it('not in the lookup, his team active → Z2 (what the api will apply)', () => {
    expect(edit(ACTIVE_TEAM)).toEqual(Z2);
  });

  it('not in the lookup, his team inactive → Z4, the hint names the team', () => {
    expect(edit(INACTIVE_TEAM)).toEqual({ kind: 'manual', inactiveTeam: '1.2.9' });
  });

  it('not in the lookup, in no team → Z4, plain hint', () => {
    expect(edit(null)).toEqual({ kind: 'manual', inactiveTeam: null });
  });

  it('not in the lookup and the vehicle does not say (older api) → manual, as before', () => {
    expect(edit(undefined)).toEqual({ kind: 'manual', inactiveTeam: null });
  });

  it('the lookup still loading or failed → the vehicle\'s answer, not `loading`', () => {
    expect(
      vehicleTeamField({
        mode: 'edit',
        plannerId: GONE,
        planners: undefined,
        plannerTeam: ACTIVE_TEAM,
      }),
    ).toEqual(Z2);
    expect(
      vehicleTeamField({
        mode: 'edit',
        plannerId: anna.id,
        planners: undefined,
        plannersFailed: true,
        plannerTeam: INACTIVE_TEAM,
      }),
    ).toEqual({ kind: 'manual', inactiveTeam: '1.2.9' });
  });

  it('the lookup lists him → the lookup wins (it is re-read on every team change)', () => {
    // Anna's team was deactivated meanwhile; the vehicle still says «active».
    const annaInactive = { ...anna, team: INACTIVE_TEAM };
    expect(
      vehicleTeamField({
        mode: 'edit',
        plannerId: anna.id,
        planners: [annaInactive],
        plannerTeam: ACTIVE_TEAM,
      }),
    ).toEqual({ kind: 'manual', inactiveTeam: '1.2.9' });
  });

  it('create ignores it (the form\'s pick has no vehicle)', () => {
    expect(
      vehicleTeamField({
        mode: 'create',
        plannerId: GONE,
        planners: PLANNERS,
        plannerTeam: ACTIVE_TEAM,
      }),
    ).toEqual({ kind: 'manual', inactiveTeam: null });
  });
});

describe('vehicleTeamFieldLocked / vehicleTeamFieldManual', () => {
  it('Z1 and Z2 are locked inputs; manual, noPlanner and loading are not', () => {
    expect(vehicleTeamFieldLocked({ kind: 'pickPlanner' })).toBe(true);
    expect(vehicleTeamFieldLocked(Z2)).toBe(true);
    expect(vehicleTeamFieldLocked({ kind: 'manual', inactiveTeam: null })).toBe(false);
    expect(vehicleTeamFieldLocked({ kind: 'noPlanner' })).toBe(false);
    expect(vehicleTeamFieldLocked({ kind: 'loading' })).toBe(false);
  });

  it('the manual select (with «Bez zespołu») — Z3 / Z4 and noPlanner only', () => {
    expect(vehicleTeamFieldManual({ kind: 'manual', inactiveTeam: '1.2.9' })).toBe(true);
    expect(vehicleTeamFieldManual({ kind: 'noPlanner' })).toBe(true);
    expect(vehicleTeamFieldManual({ kind: 'pickPlanner' })).toBe(false);
    expect(vehicleTeamFieldManual(Z2)).toBe(false);
    expect(vehicleTeamFieldManual({ kind: 'loading' })).toBe(false);
  });
});

describe('vehicleTeamSubmitValue — `dispatchTeamId` in the body', () => {
  it('Z2 create: the planista\'s team, whatever the form holds', () => {
    expect(vehicleTeamSubmitValue(Z2, '')).toBe(ACTIVE_TEAM.id);
    expect(vehicleTeamSubmitValue(Z2, OTHER_TEAM_ID)).toBe(ACTIVE_TEAM.id);
  });

  it('Z2 edit of a vehicle without a team: still the planista\'s team (the api aligns it anyway)', () => {
    const value = vehicleTeamSubmitValue(Z2, undefined);
    expect(value).toBe(ACTIVE_TEAM.id);
    const parsed = VehicleEditFormSchema.safeParse({ dispatchTeamId: value });
    const teamIssue = parsed.success
      ? undefined
      : parsed.error.issues.find((issue) => issue.path[0] === 'dispatchTeamId');
    expect(teamIssue).toBeUndefined();
  });

  it('Z3 / Z4 / noPlanner: the manual pick as it is', () => {
    for (const manual of [
      { kind: 'manual', inactiveTeam: null },
      { kind: 'noPlanner' },
    ] as VehicleTeamField[]) {
      expect(vehicleTeamSubmitValue(manual, OTHER_TEAM_ID)).toBe(OTHER_TEAM_ID);
      // The placeholder stays `''` — the schema refuses it (teamChoiceRequired).
      expect(vehicleTeamSubmitValue(manual, '')).toBe('');
      expect(vehicleTeamSubmitValue(manual, undefined)).toBeUndefined();
    }
  });

  it('Z1 / loading: the form value untouched (Z1 never submits without a planista)', () => {
    expect(vehicleTeamSubmitValue({ kind: 'pickPlanner' }, '')).toBe('');
    expect(vehicleTeamSubmitValue({ kind: 'loading' }, OTHER_TEAM_ID)).toBe(OTHER_TEAM_ID);
  });
});

describe('vehicleTeamAfterPlannerChange — create, another planista picked', () => {
  it('→ Z2: his team goes in', () => {
    expect(
      vehicleTeamAfterPlannerChange(
        vehicleTeamField({ mode: 'create', plannerId: anna.id, planners: PLANNERS }),
      ),
    ).toBe(ACTIVE_TEAM.id);
  });

  it('→ Z3 (no team / inactive), «Bez planisty» or back to Z1: an empty pick', () => {
    for (const plannerId of [ewa.id, piotr.id, '', null]) {
      expect(
        vehicleTeamAfterPlannerChange(
          vehicleTeamField({ mode: 'create', plannerId, planners: PLANNERS }),
        ),
      ).toBe('');
    }
  });

  it('a manual face starts with the given value; Z2 ignores it', () => {
    const START = 'start-value';
    expect(vehicleTeamAfterPlannerChange({ kind: 'noPlanner' }, START)).toBe(START);
    expect(vehicleTeamAfterPlannerChange({ kind: 'manual', inactiveTeam: null }, START)).toBe(START);
    expect(vehicleTeamAfterPlannerChange(Z2, START)).toBe(ACTIVE_TEAM.id);
  });
});
