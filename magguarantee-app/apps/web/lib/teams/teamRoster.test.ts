import { describe, expect, it } from 'vitest';
import {
  UpdateTeamSchema,
  type LookupDispatcherDto,
  type LookupPlannerDto,
  type LookupUserDto,
  type TeamMemberDto,
} from '@magguarantee/shared';

import {
  buildRosterOptions,
  dispatcherOtherTeams,
  personLabel,
  plannerMoves,
  plannerOtherTeam,
  rosterChanged,
  teamRosterPatch,
} from './teamRoster';

const TEAM = { id: '00000000-0000-4000-8000-0000000000aa', name: '1.2.2', active: true };
const OTHER = { id: '00000000-0000-4000-8000-0000000000bb', name: '1.2.3', active: true };

const anna: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000001',
  login: 'anowak',
  name: 'Anna Nowak',
  lider: false,
  team: OTHER,
};
const piotr: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000002',
  login: 'pwisniewski',
  name: 'Piotr Wiśniewski',
  lider: false,
  team: TEAM,
};
const ewa: LookupPlannerDto = {
  id: '00000000-0000-4000-8000-000000000003',
  login: 'ewa',
  name: null,
  lider: true,
  team: null,
};
const LOOKUP = [anna, piotr, ewa];

/** A roster member as `TeamDto` carries him. */
const member = (
  user: { id: string; login: string; name: string | null },
  active = true,
): TeamMemberDto => ({ id: user.id, login: user.login, name: user.name, active });

const jan = { id: '00000000-0000-4000-8000-000000000009', login: 'jkowalski', name: 'Jan Kowalski' };

const describeOther = (teamId: string | null) => (p: LookupPlannerDto) => {
  const team = plannerOtherTeam(p, teamId);
  return team === null ? undefined : `obecnie: ${team}`;
};

describe('personLabel', () => {
  it('name, else login (blank name counts as missing)', () => {
    expect(personLabel(anna)).toBe('Anna Nowak');
    expect(personLabel(ewa)).toBe('ewa');
    expect(personLabel({ login: 'x', name: '   ' })).toBe('x');
  });
});

describe('plannerOtherTeam', () => {
  it('edit: only a team other than the edited one', () => {
    expect(plannerOtherTeam(anna, TEAM.id)).toBe('1.2.3');
    expect(plannerOtherTeam(piotr, TEAM.id)).toBeNull();
    expect(plannerOtherTeam(ewa, TEAM.id)).toBeNull();
  });

  it('create (no team id yet): any team', () => {
    expect(plannerOtherTeam(anna, null)).toBe('1.2.3');
    expect(plannerOtherTeam(piotr, null)).toBe('1.2.2');
    expect(plannerOtherTeam(ewa, null)).toBeNull();
  });
});

describe('buildRosterOptions — planiści (§7.9.15)', () => {
  it('edit: «obecnie: …» only on a planista of another team', () => {
    const options = buildRosterOptions({
      lookup: LOOKUP,
      roster: [member(piotr)],
      selected: [piotr.id],
      inactiveSuffix: '(nieaktywny)',
      describe: describeOther(TEAM.id),
    });
    expect(options).toEqual([
      { value: anna.id, label: 'Anna Nowak', description: 'obecnie: 1.2.3' },
      { value: piotr.id, label: 'Piotr Wiśniewski' },
      { value: ewa.id, label: 'ewa' },
    ]);
  });

  it('create: «obecnie: …» on every planista who has a team', () => {
    const options = buildRosterOptions({
      lookup: LOOKUP,
      roster: [],
      selected: [],
      inactiveSuffix: '(nieaktywny)',
      describe: describeOther(null),
    });
    expect(options.map((o) => o.description)).toEqual([
      'obecnie: 1.2.3',
      'obecnie: 1.2.2',
      undefined,
    ]);
  });

  it('a selected roster member the lookup does not list stays, marked inactive', () => {
    const options = buildRosterOptions({
      lookup: LOOKUP,
      roster: [member(piotr), member(jan, false)],
      selected: [piotr.id, jan.id],
      inactiveSuffix: '(nieaktywny)',
      describe: describeOther(TEAM.id),
    });
    expect(options).toContainEqual({ value: jan.id, label: 'Jan Kowalski (nieaktywny)' });
    expect(options).toHaveLength(LOOKUP.length + 1);
  });

  it('once removed, the unlisted member is gone — he cannot be added back', () => {
    const options = buildRosterOptions({
      lookup: LOOKUP,
      roster: [member(piotr), member(jan, false)],
      selected: [piotr.id],
      inactiveSuffix: '(nieaktywny)',
    });
    expect(options.map((o) => o.value)).not.toContain(jan.id);
  });

  it('an unlisted member who is still active gets no inactive suffix', () => {
    const options = buildRosterOptions({
      lookup: LOOKUP,
      roster: [member(jan, true)],
      selected: [jan.id],
      inactiveSuffix: '(nieaktywny)',
    });
    expect(options).toContainEqual({ value: jan.id, label: 'Jan Kowalski' });
  });

  it('while the lookup loads there are no options (nobody painted as missing)', () => {
    expect(
      buildRosterOptions({
        lookup: undefined,
        roster: [member(piotr), member(jan, false)],
        selected: [piotr.id, jan.id],
        inactiveSuffix: '(nieaktywny)',
      }),
    ).toEqual([]);
  });

  it('dispatchers: plain lookup users, no description', () => {
    const dispatchers: LookupUserDto[] = [
      { id: jan.id, login: jan.login, name: jan.name, lider: false },
    ];
    expect(
      buildRosterOptions({
        lookup: dispatchers,
        roster: [],
        selected: [],
        inactiveSuffix: '(nieaktywny)',
      }),
    ).toEqual([{ value: jan.id, label: 'Jan Kowalski' }]);
  });
});

describe('dispatcherOtherTeams — «także w: …» (T3, §7.9.21)', () => {
  const INACTIVE = { id: '00000000-0000-4000-8000-0000000000cc', name: '1.2.9', active: false };
  /** In three teams: the edited one, another, and an inactive one. */
  const marek: LookupDispatcherDto = {
    id: '00000000-0000-4000-8000-000000000011',
    login: 'mzielinski',
    name: 'Marek Zieliński',
    lider: false,
    teams: [TEAM, OTHER, INACTIVE],
  };
  /** Only in the edited team. */
  const kasia: LookupDispatcherDto = {
    id: '00000000-0000-4000-8000-000000000012',
    login: 'kasia',
    name: 'Kasia Lis',
    lider: false,
    teams: [TEAM],
  };
  /** In no team. */
  const olek: LookupDispatcherDto = {
    id: '00000000-0000-4000-8000-000000000013',
    login: 'olek',
    name: null,
    lider: false,
    teams: [],
  };

  it('no other teams → no hint', () => {
    expect(dispatcherOtherTeams(olek, TEAM.id)).toEqual([]);
    expect(dispatcherOtherTeams(kasia, TEAM.id)).toEqual([]);
  });

  it('edit: the edited team is left out; the rest in the api order, inactive included', () => {
    expect(dispatcherOtherTeams(marek, TEAM.id)).toEqual(['1.2.3', '1.2.9']);
    expect(dispatcherOtherTeams(marek, OTHER.id)).toEqual(['1.2.2', '1.2.9']);
  });

  it('create (no team id yet): every team he is in', () => {
    expect(dispatcherOtherTeams(marek, null)).toEqual(['1.2.2', '1.2.3', '1.2.9']);
    expect(dispatcherOtherTeams(kasia, null)).toEqual(['1.2.2']);
    expect(dispatcherOtherTeams(olek, null)).toEqual([]);
  });

  it('an api from before T3 (row without `teams`) → no hint', () => {
    const legacy = { ...olek, teams: undefined } as unknown as LookupDispatcherDto;
    expect(dispatcherOtherTeams(legacy, TEAM.id)).toEqual([]);
  });

  it('feeds the option description — and only the description (no move for dispatchers)', () => {
    const alsoIn = (d: LookupDispatcherDto) => {
      const others = dispatcherOtherTeams(d, TEAM.id);
      return others.length === 0 ? undefined : `także w: ${others.join(', ')}`;
    };
    expect(
      buildRosterOptions<LookupDispatcherDto>({
        lookup: [marek, kasia, olek],
        roster: [member(marek), member(kasia)],
        selected: [marek.id, kasia.id],
        inactiveSuffix: '(nieaktywny)',
        describe: alsoIn,
      }),
    ).toEqual([
      { value: marek.id, label: 'Marek Zieliński', description: 'także w: 1.2.3, 1.2.9' },
      { value: kasia.id, label: 'Kasia Lis' },
      { value: olek.id, label: 'olek' },
    ]);
  });

  it('a dispatcher kept here and in other teams changes nothing in the PATCH', () => {
    // Only THIS team's roster is ever sent — his other teams are not in it.
    expect(
      teamRosterPatch(
        { dispatchers: [{ id: marek.id }], planners: [] },
        { dispatcherIds: [marek.id, olek.id], plannerIds: [] },
      ),
    ).toEqual({ dispatcherIds: [marek.id, olek.id] });
  });
});

describe('plannerMoves — the move box (§7.9.15)', () => {
  it('edit: only selected planiści who are in another team, in selection order', () => {
    const third = { ...ewa, id: '00000000-0000-4000-8000-000000000004', name: 'Ola', team: OTHER };
    expect(plannerMoves([...LOOKUP, third], TEAM.id, [third.id, piotr.id, anna.id, ewa.id])).toEqual([
      { id: third.id, name: 'Ola', team: '1.2.3' },
      { id: anna.id, name: 'Anna Nowak', team: '1.2.3' },
    ]);
  });

  it('an unselected planista of another team is not in the box', () => {
    expect(plannerMoves(LOOKUP, TEAM.id, [piotr.id])).toEqual([]);
  });

  it('create: every selected planista who has a team', () => {
    expect(plannerMoves(LOOKUP, null, [piotr.id, ewa.id])).toEqual([
      { id: piotr.id, name: 'Piotr Wiśniewski', team: '1.2.2' },
    ]);
  });

  it('nothing while the lookup loads; unknown (inactive) ids and repeats are skipped', () => {
    expect(plannerMoves(undefined, TEAM.id, [anna.id])).toEqual([]);
    expect(plannerMoves(LOOKUP, TEAM.id, [jan.id, anna.id, anna.id])).toEqual([
      { id: anna.id, name: 'Anna Nowak', team: '1.2.3' },
    ]);
  });
});

describe('rosterChanged', () => {
  it('compares sets: order and repeats do not count', () => {
    expect(rosterChanged(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(rosterChanged(['a', 'b'], ['a', 'b', 'b'])).toBe(false);
    expect(rosterChanged([], [])).toBe(false);
  });

  it('an added, removed or swapped id is a change', () => {
    expect(rosterChanged(['a'], ['a', 'b'])).toBe(true);
    expect(rosterChanged(['a', 'b'], ['a'])).toBe(true);
    expect(rosterChanged(['a', 'b'], ['a', 'c'])).toBe(true);
    expect(rosterChanged(['a'], [])).toBe(true);
  });
});

describe('teamRosterPatch — PATCH roster keys', () => {
  const team = {
    dispatchers: [{ id: 'd1' }, { id: 'd2' }],
    planners: [{ id: 'p1' }],
  };

  it('untouched rosters are not sent (a rename keeps an inactive member)', () => {
    expect(
      teamRosterPatch(team, { dispatcherIds: ['d2', 'd1'], plannerIds: ['p1'] }),
    ).toEqual({});
  });

  it('each changed roster is sent on its own', () => {
    expect(
      teamRosterPatch(team, { dispatcherIds: ['d1', 'd2'], plannerIds: ['p1', 'p2'] }),
    ).toEqual({ plannerIds: ['p1', 'p2'] });
    expect(
      teamRosterPatch(team, { dispatcherIds: ['d1'], plannerIds: ['p1'] }),
    ).toEqual({ dispatcherIds: ['d1'] });
  });

  it('emptying a roster sends [] (which clears it)', () => {
    expect(
      teamRosterPatch(team, { dispatcherIds: ['d1', 'd2'], plannerIds: [] }),
    ).toEqual({ plannerIds: [] });
  });

  it('the keys are real PATCH fields (a rename would leave one behind)', () => {
    expect(Object.keys(UpdateTeamSchema.shape)).toEqual(
      expect.arrayContaining(['dispatcherIds', 'plannerIds']),
    );
  });
});
