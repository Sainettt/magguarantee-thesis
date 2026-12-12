// docs/14 §7.9.22 A (stage A, 2026-11-13) — the «Planista» / «Zespół» pair of
// the vehicle form, end to end without rendering: form values → the resolver
// mapping (`vehicleAssignmentSubmitValues`) → the real form schema → the body
// cleaner → the multipart parts the api receives. Plus the one form-wide
// warning and the team value after a planista change.

import { describe, expect, it } from 'vitest';
import {
  CreateVehicleFillModeSchema,
  CreateVehicleSchema,
  VehicleEditFormSchema,
  type LookupPlannerDto,
} from '@magguarantee/shared';

import { toVehicleFormData } from '@/lib/api/vehicleFormData';

import {
  ASSIGNMENT_NONE,
  assignmentBodyValue,
  plannerChoiceForTeam,
  teamValueAfterPlannerChange,
  vehicleAssignmentEditSeed,
  vehicleAssignmentSubmitValues,
  vehicleAssignmentWarningShown,
  vehiclePlannerFieldMode,
  type VehiclePlannerFieldMode,
} from './vehicleAssignmentForm';
import { cleanVehicleFormValues, vehicleEditBody } from './vehicleFormBody';
import { vehicleTeamField, type VehicleTeamField } from './vehicleTeamField';

const ACTIVE_TEAM = { id: '00000000-0000-4000-8000-0000000000aa', name: '1.2.2', active: true };
const INACTIVE_TEAM = { id: '00000000-0000-4000-8000-0000000000bb', name: '1.2.9', active: false };
const OTHER_TEAM_ID = '00000000-0000-4000-8000-0000000000cc';

const anna: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000001',
  login: 'anowak',
  name: 'Anna Nowak',
  lider: false,
  team: ACTIVE_TEAM,
};
const piotr: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000002',
  login: 'pwisniewski',
  name: 'Piotr Wiśniewski',
  lider: false,
  team: INACTIVE_TEAM,
};
const ewa: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000003',
  login: 'ewa',
  name: null,
  lider: false,
  team: null,
};
const PLANNERS = [anna, piotr, ewa];

/** The form values of a complete vehicle as the form holds them (create defaults filled in). */
function formValues(pair: { plannerId?: string; dispatchTeamId?: string }) {
  return {
    carrierId: '11111111-1111-4111-8111-111111111111',
    plateNumber: 'WA0001',
    active: true,
    notes: '',
    certificateL: false,
    euro: 'VI' as const,
    fuelCard: false,
    fuelCardNumber: '',
    fuelCardExpiry: '',
    fuelCardPin: '',
    type: 'STD' as const,
    gb: true,
    it: true,
    fr: false,
    agreement: false,
    rateDe: 0.5,
    rateUe: 0.5,
    rateExport: 0.5,
    rateImport: 0.5,
    ratesPlusTolls: false,
    wasteAllowed: false,
    wasteCountries: [],
    adr: false,
    adrClasses: [],
    gpsDeviceNumber: '',
    sideNumber: '',
    ...pair,
  };
}

/** The «Zespół» face for the form's planista value, as the dialog derives it. */
function faceFor(
  plannerMode: VehiclePlannerFieldMode,
  formPlannerId: string | undefined,
  vehiclePlannerId: string | null = null,
): VehicleTeamField {
  return vehicleTeamField({
    mode: plannerMode === 'choose' ? 'create' : 'edit',
    plannerId: plannerMode === 'locked' ? vehiclePlannerId : plannerChoiceForTeam(formPlannerId),
    planners: PLANNERS,
  });
}

type Outcome =
  | { ok: true; parts: Map<string, string>; keys: string[] }
  | { ok: false; errorPaths: string[] };

/** form values → resolver mapping → schema → clean (→ PATCH body) → multipart parts. */
function submit(
  plannerMode: VehiclePlannerFieldMode,
  pair: { plannerId?: string; dispatchTeamId?: string },
  vehiclePlannerId: string | null = null,
): Outcome {
  const values = formValues(pair);
  const mapped = vehicleAssignmentSubmitValues(values, {
    plannerMode,
    teamField: faceFor(plannerMode, pair.plannerId, vehiclePlannerId),
  });
  const schema = plannerMode === 'choose' ? CreateVehicleSchema : VehicleEditFormSchema;
  const parsed = schema.safeParse(mapped);
  if (!parsed.success) {
    return { ok: false, errorPaths: parsed.error.issues.map((i) => i.path.join('.')) };
  }
  const cleaned = cleanVehicleFormValues(parsed.data);
  const body = plannerMode === 'choose' ? cleaned : vehicleEditBody(cleaned, plannerMode);
  const fd = toVehicleFormData(body);
  return { ok: true, parts: partsOf(fd), keys: keysOf(fd) };
}

/** The text parts of a body (the tsconfig `lib` has no `dom.iterable` — `forEach`). */
function partsOf(fd: FormData): Map<string, string> {
  const parts = new Map<string, string>();
  fd.forEach((value, key) => parts.set(key, String(value)));
  return parts;
}

function keysOf(fd: FormData): string[] {
  const keys: string[] = [];
  fd.forEach((_value, key) => keys.push(key));
  return keys;
}

function expectOk(o: Outcome): Extract<Outcome, { ok: true }> {
  if (!o.ok) throw new Error(`refused: ${o.errorPaths.join(', ')}`);
  return o;
}

describe('vehiclePlannerFieldMode', () => {
  it('create → choose; edit with a planista → locked (A5); edit without → firstAssign (A6)', () => {
    expect(vehiclePlannerFieldMode({ isEdit: false, vehiclePlannerId: undefined })).toBe('choose');
    expect(vehiclePlannerFieldMode({ isEdit: true, vehiclePlannerId: anna.id })).toBe('locked');
    expect(vehiclePlannerFieldMode({ isEdit: true, vehiclePlannerId: null })).toBe('firstAssign');
  });
});

describe('the select values', () => {
  it('«na razie brak» is null in the body; the placeholder and ids stay', () => {
    expect(assignmentBodyValue(ASSIGNMENT_NONE)).toBeNull();
    expect(assignmentBodyValue('')).toBe('');
    expect(assignmentBodyValue(anna.id)).toBe(anna.id);
    expect(assignmentBodyValue(undefined)).toBeUndefined();
  });

  it('the planista value the team face follows: none → null, no answer → empty', () => {
    expect(plannerChoiceForTeam(ASSIGNMENT_NONE)).toBeNull();
    expect(plannerChoiceForTeam('')).toBe('');
    expect(plannerChoiceForTeam(undefined)).toBe('');
    expect(plannerChoiceForTeam(anna.id)).toBe(anna.id);
  });
});

describe('create (standalone / wizard / locked carrier — one form) — §7.9.22 A1–A4', () => {
  it('A1: no answer on «Planista» → the form does not go out (error on plannerId)', () => {
    const o = submit('choose', { plannerId: '', dispatchTeamId: '' });
    expect(o.ok).toBe(false);
    if (!o.ok) expect(o.errorPaths).toContain('plannerId');
  });

  it('A2: «Bez planisty», team not answered yet → error on dispatchTeamId only', () => {
    const o = submit('choose', { plannerId: ASSIGNMENT_NONE, dispatchTeamId: '' });
    expect(o.ok).toBe(false);
    if (!o.ok) expect(o.errorPaths).toEqual(['dispatchTeamId']);
  });

  it('A2: «Bez planisty» + «Bez zespołu» → both as EMPTY parts (= null)', () => {
    const o = expectOk(submit('choose', { plannerId: ASSIGNMENT_NONE, dispatchTeamId: ASSIGNMENT_NONE }));
    expect(o.parts.get('plannerId')).toBe('');
    expect(o.parts.get('dispatchTeamId')).toBe('');
  });

  it('A2: «Bez planisty» + a team → plannerId empty, the team id', () => {
    const o = expectOk(submit('choose', { plannerId: ASSIGNMENT_NONE, dispatchTeamId: OTHER_TEAM_ID }));
    expect(o.parts.get('plannerId')).toBe('');
    expect(o.parts.get('dispatchTeamId')).toBe(OTHER_TEAM_ID);
  });

  it('A3: a planista with an active team → his id + his team, whatever the form held', () => {
    const o = expectOk(submit('choose', { plannerId: anna.id, dispatchTeamId: '' }));
    expect(o.parts.get('plannerId')).toBe(anna.id);
    expect(o.parts.get('dispatchTeamId')).toBe(ACTIVE_TEAM.id);
  });

  it('A4: a planista without an active team → his id + the manual pick or an empty part', () => {
    for (const planner of [ewa, piotr]) {
      const picked = expectOk(submit('choose', { plannerId: planner.id, dispatchTeamId: OTHER_TEAM_ID }));
      expect(picked.parts.get('plannerId')).toBe(planner.id);
      expect(picked.parts.get('dispatchTeamId')).toBe(OTHER_TEAM_ID);
      const none = expectOk(submit('choose', { plannerId: planner.id, dispatchTeamId: ASSIGNMENT_NONE }));
      expect(none.parts.get('dispatchTeamId')).toBe('');
    }
  });

  it('A4: the team placeholder left as it is → error on dispatchTeamId', () => {
    const o = submit('choose', { plannerId: ewa.id, dispatchTeamId: '' });
    expect(o.ok).toBe(false);
    if (!o.ok) expect(o.errorPaths).toEqual(['dispatchTeamId']);
  });

  it('the service value never leaves the form', () => {
    const o = expectOk(submit('choose', { plannerId: ASSIGNMENT_NONE, dispatchTeamId: ASSIGNMENT_NONE }));
    expect([...o.parts.values()]).not.toContain(ASSIGNMENT_NONE);
  });
});

describe('edit — §7.9.22 A5 (the vehicle has a planista)', () => {
  it('Z2: no plannerId part (docs/29 R1), his team', () => {
    const o = expectOk(submit('locked', { dispatchTeamId: ASSIGNMENT_NONE }, anna.id));
    expect(o.keys).not.toContain('plannerId');
    expect(o.parts.get('dispatchTeamId')).toBe(ACTIVE_TEAM.id);
  });

  it('Z4: no plannerId part; «Bez zespołu» → an empty part (clears the team), a pick → its id', () => {
    const none = expectOk(submit('locked', { dispatchTeamId: ASSIGNMENT_NONE }, ewa.id));
    expect(none.keys).not.toContain('plannerId');
    expect(none.parts.get('dispatchTeamId')).toBe('');
    const picked = expectOk(submit('locked', { dispatchTeamId: OTHER_TEAM_ID }, piotr.id));
    expect(picked.parts.get('dispatchTeamId')).toBe(OTHER_TEAM_ID);
  });

  it('a stray plannerId in the form values is still not sent', () => {
    const o = expectOk(submit('locked', { plannerId: ewa.id, dispatchTeamId: OTHER_TEAM_ID }, anna.id));
    expect(o.keys).not.toContain('plannerId');
  });
});

describe('edit — §7.9.22 A6 (the vehicle has no planista)', () => {
  it('still «Bez planisty» → NO plannerId part (nothing to do), the team as picked', () => {
    const none = expectOk(submit('firstAssign', { plannerId: ASSIGNMENT_NONE, dispatchTeamId: ASSIGNMENT_NONE }));
    expect(none.keys).not.toContain('plannerId');
    expect(none.parts.get('dispatchTeamId')).toBe('');
    const team = expectOk(submit('firstAssign', { plannerId: ASSIGNMENT_NONE, dispatchTeamId: OTHER_TEAM_ID }));
    expect(team.keys).not.toContain('plannerId');
    expect(team.parts.get('dispatchTeamId')).toBe(OTHER_TEAM_ID);
  });

  it('a planista with an active team → the first assignment + his team (A3)', () => {
    const o = expectOk(submit('firstAssign', { plannerId: anna.id, dispatchTeamId: ASSIGNMENT_NONE }));
    expect(o.parts.get('plannerId')).toBe(anna.id);
    expect(o.parts.get('dispatchTeamId')).toBe(ACTIVE_TEAM.id);
  });

  it('a planista without an active team → the first assignment + the manual pick (A4)', () => {
    const o = expectOk(submit('firstAssign', { plannerId: ewa.id, dispatchTeamId: ASSIGNMENT_NONE }));
    expect(o.parts.get('plannerId')).toBe(ewa.id);
    expect(o.parts.get('dispatchTeamId')).toBe('');
  });
});

describe('vehicleEditBody', () => {
  it('drops carrierId and gpsDeviceNumber; plannerId only for the first assignment', () => {
    const cleaned = { carrierId: 'c', gpsDeviceNumber: '123', plannerId: anna.id, plateNumber: 'X' };
    expect(vehicleEditBody(cleaned, 'firstAssign')).toEqual({ plannerId: anna.id, plateNumber: 'X' });
    expect(vehicleEditBody(cleaned, 'locked')).toEqual({ plateNumber: 'X' });
    expect(vehicleEditBody({ plannerId: null, plateNumber: 'X' }, 'firstAssign')).toEqual({
      plateNumber: 'X',
    });
  });
});

describe('cleanVehicleFormValues', () => {
  it('keeps a null planista / team, drops every other blank, coerces the rates', () => {
    expect(
      cleanVehicleFormValues({
        plannerId: null,
        dispatchTeamId: null,
        notes: null,
        sideNumber: '',
        fuelCardPin: undefined,
        rateDe: '0.75',
        wasteCountries: [],
      }),
    ).toEqual({ plannerId: null, dispatchTeamId: null, rateDe: 0.75, wasteCountries: [] });
  });
});

describe('toVehicleFormData', () => {
  it('a null planista / team is an EMPTY part; other nulls are omitted', () => {
    const fd = toVehicleFormData({ plannerId: null, dispatchTeamId: null, notes: null, gb: true });
    expect(fd.get('plannerId')).toBe('');
    expect(fd.get('dispatchTeamId')).toBe('');
    expect(fd.has('notes')).toBe(false);
    expect(fd.get('gb')).toBe('true');
  });

  it('undefined ids are omitted (= not given)', () => {
    const fd = toVehicleFormData({ plannerId: undefined, dispatchTeamId: undefined });
    expect(keysOf(fd)).toEqual([]);
  });
});

describe('vehicleAssignmentWarningShown — ONE warning for the pair', () => {
  const Z2: VehicleTeamField = { kind: 'fromPlanner', team: { id: ACTIVE_TEAM.id, name: '1.2.2' } };
  const manual: VehicleTeamField = { kind: 'manual', inactiveTeam: null };
  const noPlanner: VehicleTeamField = { kind: 'noPlanner' };

  it('no answer yet (placeholders) → none', () => {
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'choose',
        plannerValue: '',
        teamField: { kind: 'pickPlanner' },
        teamValue: '',
      }),
    ).toBe(false);
  });

  it('«Bez planisty» → shown, even before the team is answered', () => {
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'choose',
        plannerValue: ASSIGNMENT_NONE,
        teamField: noPlanner,
        teamValue: '',
      }),
    ).toBe(true);
  });

  it('«Bez planisty» + «Bez zespołu» → still one (a boolean, not a list)', () => {
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'choose',
        plannerValue: ASSIGNMENT_NONE,
        teamField: noPlanner,
        teamValue: ASSIGNMENT_NONE,
      }),
    ).toBe(true);
  });

  it('a planista + «Bez zespołu» in a manual face → shown; a team picked → none', () => {
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'choose',
        plannerValue: ewa.id,
        teamField: manual,
        teamValue: ASSIGNMENT_NONE,
      }),
    ).toBe(true);
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'choose',
        plannerValue: ewa.id,
        teamField: manual,
        teamValue: OTHER_TEAM_ID,
      }),
    ).toBe(false);
  });

  it('Z2 never warns — the stale «Bez zespołu» value of a locked face does not count', () => {
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'locked',
        plannerValue: undefined,
        teamField: Z2,
        teamValue: ASSIGNMENT_NONE,
      }),
    ).toBe(false);
  });

  it('A5 Z4 «Bez zespołu» → shown; A6 still «Bez planisty» → shown', () => {
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'locked',
        plannerValue: undefined,
        teamField: manual,
        teamValue: ASSIGNMENT_NONE,
      }),
    ).toBe(true);
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'firstAssign',
        plannerValue: ASSIGNMENT_NONE,
        teamField: noPlanner,
        teamValue: OTHER_TEAM_ID,
      }),
    ).toBe(true);
  });
});

describe('teamValueAfterPlannerChange', () => {
  const create = (plannerValue: string) =>
    teamValueAfterPlannerChange({
      mode: 'create',
      plannerValue,
      teamField: faceFor('choose', plannerValue),
    });
  const edit = (plannerValue: string, vehicleTeamId: string | null) =>
    teamValueAfterPlannerChange({
      mode: 'edit',
      plannerValue,
      teamField: faceFor('firstAssign', plannerValue),
      vehicleTeamId,
    });

  it('create: Z2 → his team; anything else → the placeholder', () => {
    expect(create(anna.id)).toBe(ACTIVE_TEAM.id);
    expect(create(ewa.id)).toBe('');
    expect(create(ASSIGNMENT_NONE)).toBe('');
    expect(create('')).toBe('');
  });

  it('edit (A6): Z2 → his team; a planista without one → «Bez zespołu»', () => {
    expect(edit(anna.id, OTHER_TEAM_ID)).toBe(ACTIVE_TEAM.id);
    expect(edit(piotr.id, OTHER_TEAM_ID)).toBe(ASSIGNMENT_NONE);
  });

  it('edit (A6): back to «Bez planisty» → the vehicle\'s own team returns (or «Bez zespołu»)', () => {
    expect(edit(ASSIGNMENT_NONE, OTHER_TEAM_ID)).toBe(OTHER_TEAM_ID);
    expect(edit(ASSIGNMENT_NONE, null)).toBe(ASSIGNMENT_NONE);
  });
});

describe('vehicleAssignmentEditSeed', () => {
  it('A6 starts on «Bez planisty»; A5 holds no plannerId; no team → «Bez zespołu»', () => {
    expect(vehicleAssignmentEditSeed({ plannerId: null, dispatchTeamId: null })).toEqual({
      plannerId: ASSIGNMENT_NONE,
      dispatchTeamId: ASSIGNMENT_NONE,
    });
    expect(vehicleAssignmentEditSeed({ plannerId: anna.id, dispatchTeamId: OTHER_TEAM_ID })).toEqual({
      dispatchTeamId: OTHER_TEAM_ID,
    });
  });
});

// docs/37 decision 2, docs/14 §19.12.9 W7 — a create in «Tryb uzupełniania
// danych»: only carrier + plate are required, so «Wybierz…» left as it is on
// «Planista» / «Zespół» goes out exactly like «na razie brak» (`null`, an
// EMPTY part), with the same team face and the same warning. No mark (they are
// not `pendingFields`). The strict create is untouched (A1 above).
describe('create in the data-fill mode — an unanswered select is «na razie brak» (W7)', () => {
  /** As `submit`, through the api's relaxed create schema and `emptyIsNone`. */
  function submitInMode(pair: { plannerId?: string; dispatchTeamId?: string }): Outcome {
    const values = formValues(pair);
    const teamField = vehicleTeamField({
      mode: 'create',
      plannerId: plannerChoiceForTeam(pair.plannerId, true),
      planners: PLANNERS,
    });
    const mapped = vehicleAssignmentSubmitValues(values, {
      plannerMode: 'choose',
      teamField,
      emptyIsNone: true,
    });
    const parsed = CreateVehicleFillModeSchema.safeParse(mapped);
    if (!parsed.success) {
      return { ok: false, errorPaths: parsed.error.issues.map((i) => i.path.join('.')) };
    }
    const fd = toVehicleFormData(cleanVehicleFormValues(parsed.data));
    return { ok: true, parts: partsOf(fd), keys: keysOf(fd) };
  }

  it('both left on «Wybierz…» → saved, both as EMPTY parts (= null), like «Bez planisty / zespołu»', () => {
    const o = expectOk(submitInMode({ plannerId: '', dispatchTeamId: '' }));
    expect(o.parts.get('plannerId')).toBe('');
    expect(o.parts.get('dispatchTeamId')).toBe('');
    const explicit = expectOk(
      submitInMode({ plannerId: ASSIGNMENT_NONE, dispatchTeamId: ASSIGNMENT_NONE }),
    );
    expect(o.parts).toEqual(explicit.parts);
  });

  it('an unanswered planista gives the team the «Bez planisty» face (the manual select, not Z1)', () => {
    expect(plannerChoiceForTeam('', true)).toBeNull();
    expect(plannerChoiceForTeam(undefined, true)).toBeNull();
    expect(plannerChoiceForTeam(anna.id, true)).toBe(anna.id);
    // Strict — the placeholder is still «no answer yet».
    expect(plannerChoiceForTeam('', false)).toBe('');
  });

  it('planista unanswered + a team picked → plannerId empty, the team id', () => {
    const o = expectOk(submitInMode({ plannerId: '', dispatchTeamId: OTHER_TEAM_ID }));
    expect(o.parts.get('plannerId')).toBe('');
    expect(o.parts.get('dispatchTeamId')).toBe(OTHER_TEAM_ID);
  });

  it('a planista picked: his active team (Z2) as before; without one the empty team is «Bez zespołu»', () => {
    const z2 = expectOk(submitInMode({ plannerId: anna.id, dispatchTeamId: '' }));
    expect(z2.parts.get('plannerId')).toBe(anna.id);
    expect(z2.parts.get('dispatchTeamId')).toBe(ACTIVE_TEAM.id);
    const manual = expectOk(submitInMode({ plannerId: ewa.id, dispatchTeamId: '' }));
    expect(manual.parts.get('plannerId')).toBe(ewa.id);
    expect(manual.parts.get('dispatchTeamId')).toBe('');
  });

  it('the strict create still refuses the placeholders (an explicit answer is required)', () => {
    const o = submit('choose', { plannerId: '', dispatchTeamId: '' });
    expect(o.ok).toBe(false);
    if (!o.ok) expect(o.errorPaths).toContain('plannerId');
  });

  it('`emptyIsNone` never touches an edit (A5 / A6 have no placeholder)', () => {
    const values = formValues({ plannerId: '', dispatchTeamId: '' });
    const a6 = vehicleAssignmentSubmitValues(values, {
      plannerMode: 'firstAssign',
      teamField: { kind: 'noPlanner' },
      emptyIsNone: true,
    });
    expect(a6).not.toHaveProperty('plannerId');
    expect(a6.dispatchTeamId).toBe('');
  });

  it('the warning line shows for the unanswered pair — in the mode only', () => {
    const noPlanner: VehicleTeamField = { kind: 'noPlanner' };
    const input = { plannerMode: 'choose' as const, plannerValue: '', teamField: noPlanner, teamValue: '' };
    expect(vehicleAssignmentWarningShown({ ...input, emptyIsNone: true })).toBe(true);
    expect(vehicleAssignmentWarningShown({ ...input, emptyIsNone: false })).toBe(false);
    // A planista with an active team (Z2) — nothing is missing, no warning.
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'choose',
        plannerValue: anna.id,
        teamField: { kind: 'fromPlanner', team: { id: ACTIVE_TEAM.id, name: '1.2.2' } },
        teamValue: '',
        emptyIsNone: true,
      }),
    ).toBe(false);
    // A planista without a team, «Zespół» left on «Wybierz…» → the warning.
    expect(
      vehicleAssignmentWarningShown({
        plannerMode: 'choose',
        plannerValue: ewa.id,
        teamField: { kind: 'manual', inactiveTeam: null },
        teamValue: '',
        emptyIsNone: true,
      }),
    ).toBe(true);
  });
});
