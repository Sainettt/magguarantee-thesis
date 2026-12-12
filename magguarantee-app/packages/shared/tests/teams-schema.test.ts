// Company-wide teams (2026-11-12, stage T1) — wire contracts of `/teams` and
// the team / planista lookups: the `plannerIds` roster body, the `planners`
// roster on the DTOs, the member `active` flag, and the planista's `team` on
// `/lookups/planisci`. `VehicleDispatchTeamSchema` stays as it was.

import { describe, expect, it } from 'vitest';

import {
  LookupDispatcherSchema,
  LookupPlannerSchema,
  LookupUserSchema,
} from '../src/schemas/lookups';
import { VehicleDtoSchema } from '../src/schemas/vehicles';
import {
  CreateTeamSchema,
  LookupTeamSchema,
  TEAM_PLANNERS_MAX,
  TeamDtoSchema,
  TeamPlannerImpactRequestSchema,
  TeamPlannerImpactSchema,
  UpdateTeamSchema,
  VehicleDispatchTeamSchema,
} from '../src/schemas/teams';

const U1 = '7d0f5d0e-8f2a-4a8b-9c4e-2b1a3c4d5e6f';
const U2 = '0b8f6a2e-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const T1 = '3f1e2d3c-4b5a-4c7d-8e9f-a0b1c2d3e4f5';
const AT = '2026-11-12T10:00:00.000Z';

const member = (id: string, active = true) => ({ id, name: 'Jan', login: `l-${id.slice(0, 4)}`, active });

describe('CreateTeamSchema / UpdateTeamSchema — plannerIds', () => {
  it('accepts plannerIds next to dispatcherIds, and without them', () => {
    expect(CreateTeamSchema.parse({ name: '1.23', plannerIds: [U1], dispatcherIds: [U2] })).toEqual({
      name: '1.23',
      plannerIds: [U1],
      dispatcherIds: [U2],
    });
    expect(CreateTeamSchema.parse({ name: '1.23' })).toEqual({ name: '1.23' });
  });

  it('an absent key stays absent (= "do not touch"); [] is kept (= "empty the roster")', () => {
    expect(UpdateTeamSchema.parse({ name: 'x' })).not.toHaveProperty('plannerIds');
    expect(UpdateTeamSchema.parse({ dispatcherIds: [U1] })).not.toHaveProperty('plannerIds');
    expect(UpdateTeamSchema.parse({ plannerIds: [] })).toEqual({ plannerIds: [] });
    expect(UpdateTeamSchema.parse({ plannerIds: [U1] })).not.toHaveProperty('dispatcherIds');
  });

  it('refuses a non-uuid id and null', () => {
    expect(UpdateTeamSchema.safeParse({ plannerIds: ['abc'] }).success).toBe(false);
    expect(UpdateTeamSchema.safeParse({ plannerIds: null }).success).toBe(false);
    expect(CreateTeamSchema.safeParse({ name: '1', plannerIds: [123] }).success).toBe(false);
  });

  it(`caps the list at ${TEAM_PLANNERS_MAX}`, () => {
    const ids = (n: number) => Array.from({ length: n }, () => U1);
    expect(TEAM_PLANNERS_MAX).toBe(50);
    expect(UpdateTeamSchema.safeParse({ plannerIds: ids(50) }).success).toBe(true);
    expect(UpdateTeamSchema.safeParse({ plannerIds: ids(51) }).success).toBe(false);
  });

  it('stays strict — an unknown key is refused', () => {
    expect(UpdateTeamSchema.safeParse({ planners: [U1] }).success).toBe(false);
  });
});

describe('TeamDtoSchema / LookupTeamSchema — both rosters', () => {
  const dto = {
    id: T1,
    name: '1.23',
    active: true,
    dispatchers: [member(U1)],
    planners: [member(U2, false)],
    vehicleCount: 3,
    createdAt: AT,
    updatedAt: AT,
  };

  it('parses planners and the member active flag on both rosters', () => {
    expect(TeamDtoSchema.parse(dto)).toEqual(dto);
  });

  it('requires planners and the member active flag', () => {
    const { planners: _planners, ...withoutPlanners } = dto;
    expect(TeamDtoSchema.safeParse(withoutPlanners).success).toBe(false);
    expect(
      TeamDtoSchema.safeParse({ ...dto, dispatchers: [{ id: U1, name: null, login: 'd' }] }).success,
    ).toBe(false);
  });

  it('the lookup carries both rosters too', () => {
    const lookup = { id: T1, name: '1.23', active: false, dispatchers: [], planners: [member(U2)] };
    expect(LookupTeamSchema.parse(lookup)).toEqual(lookup);
    expect(LookupTeamSchema.safeParse({ ...lookup, planners: undefined }).success).toBe(false);
  });

  it('the team embedded on a vehicle is unchanged — no planners, dispatchers without active', () => {
    const embedded = { id: T1, name: '1.23', active: true, dispatchers: [{ id: U1, name: null, login: 'd' }] };
    expect(VehicleDispatchTeamSchema.parse({ ...embedded, planners: [member(U2)] })).toEqual(embedded);
  });
});

describe('LookupPlannerSchema — /lookups/planisci', () => {
  const row = { id: U1, login: 'p1', name: 'P1', lider: false };

  it('adds team: { id, name, active } | null to the plain picker row', () => {
    const team = { id: T1, name: '1.23', active: false };
    expect(LookupPlannerSchema.parse({ ...row, team })).toEqual({ ...row, team });
    expect(LookupPlannerSchema.parse({ ...row, team: null })).toEqual({ ...row, team: null });
  });

  it('team is required (null, not absent), team.active too (T2); still parses as a plain LookupUser row', () => {
    expect(LookupPlannerSchema.safeParse(row).success).toBe(false);
    expect(LookupPlannerSchema.safeParse({ ...row, team: { id: T1, name: '1.23' } }).success).toBe(false);
    expect(LookupUserSchema.parse({ ...row, team: null })).toEqual(row);
  });
});

describe('LookupDispatcherSchema — /lookups/dyspozytor (T3, 2026-11-13)', () => {
  const row = { id: U1, login: 'd1', name: 'D1', lider: false };

  it('adds teams: [{ id, name, active }] — several, one or none', () => {
    const teams = [
      { id: T1, name: '1.2.3', active: true },
      { id: U2, name: '1.2.5', active: false },
    ];
    expect(LookupDispatcherSchema.parse({ ...row, teams })).toEqual({ ...row, teams });
    expect(LookupDispatcherSchema.parse({ ...row, teams: [] })).toEqual({ ...row, teams: [] });
  });

  it('teams is required, each with active; still parses as a plain LookupUser row', () => {
    expect(LookupDispatcherSchema.safeParse(row).success).toBe(false);
    expect(
      LookupDispatcherSchema.safeParse({ ...row, teams: [{ id: T1, name: '1.2.3' }] }).success,
    ).toBe(false);
    expect(LookupUserSchema.parse({ ...row, teams: [] })).toEqual(row);
  });
});

describe('VehicleDto.planner.team — the planista raw team (T3)', () => {
  const planner = VehicleDtoSchema.shape.planner;
  const base = { id: U1, login: 'p1', name: 'P1' };

  it('carries { id, name, active } of his team, inactive included, or null', () => {
    const team = { id: T1, name: '1.2.3', active: false };
    expect(planner.parse({ ...base, team })).toEqual({ ...base, team });
    expect(planner.parse({ ...base, team: null })).toEqual({ ...base, team: null });
    expect(planner.parse(null)).toBeNull();
  });

  it('team is required on a planner (null, not absent)', () => {
    expect(planner.safeParse(base).success).toBe(false);
  });
});

describe('TeamPlannerImpact — POST /teams/planner-impact (T2)', () => {
  it('the body mirrors the save: every key optional, strict, a real boolean', () => {
    expect(TeamPlannerImpactRequestSchema.parse({})).toEqual({});
    expect(
      TeamPlannerImpactRequestSchema.parse({ teamId: T1, plannerIds: [U1, U2], active: true }),
    ).toEqual({ teamId: T1, plannerIds: [U1, U2], active: true });
    expect(TeamPlannerImpactRequestSchema.safeParse({ active: 'false' }).success).toBe(false);
    expect(TeamPlannerImpactRequestSchema.safeParse({ teamId: 'x' }).success).toBe(false);
    expect(TeamPlannerImpactRequestSchema.safeParse({ dispatcherIds: [U1] }).success).toBe(false);
    const tooMany = Array.from({ length: TEAM_PLANNERS_MAX + 1 }, () => U1);
    expect(TeamPlannerImpactRequestSchema.safeParse({ plannerIds: tooMany }).success).toBe(false);
  });

  it('a row: planista × source team (null = without a team), count ≥ 1', () => {
    const planner = { id: U1, name: 'Anna Nowak', login: 'anowak' };
    const rows = [
      { planner, fromTeam: { id: T1, name: '1.2.3' }, vehicleCount: 4 },
      { planner, fromTeam: null, vehicleCount: 1 },
    ];
    expect(TeamPlannerImpactSchema.parse(rows)).toEqual(rows);
    expect(TeamPlannerImpactSchema.parse([])).toEqual([]);
    expect(TeamPlannerImpactSchema.safeParse([{ ...rows[1], vehicleCount: 0 }]).success).toBe(false);
  });
});
