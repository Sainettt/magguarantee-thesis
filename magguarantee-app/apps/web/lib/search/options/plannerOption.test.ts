// docs/14 §26.7 — the «Planista» option: label fallback, «login · zespół X» /
// «bez zespołu» (an inactive team too, SS8), the «Lider» badge (SS7), the
// team found by the search, the order.

import type { LookupPlannerDto } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import { filterSearchSelectOptions, searchSelectOptionMatches } from '@/components/ui/searchSelectModel';

import { plannerOption, plannerOptions, type PlannerOptionTexts } from './plannerOption';

const LIDER = 'LIDER-BADGE';
const TEXTS: PlannerOptionTexts = {
  team: (team) => `zespół ${team}`,
  noTeam: 'bez zespołu',
  liderBadge: LIDER,
};

const NORTH = { id: '00000000-0000-4000-8000-0000000000a1', name: 'Północ', active: true };

function planner(over: Partial<LookupPlannerDto> = {}): LookupPlannerDto {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    login: 'a.nowak',
    name: 'Anna Nowak',
    lider: false,
    team: NORTH,
    ...over,
  };
}

describe('plannerOption — the two lines', () => {
  it('value = id; label = name; second line «login · zespół X»', () => {
    const option = plannerOption(planner(), TEXTS);
    expect(option.value).toBe('00000000-0000-4000-8000-000000000001');
    expect(option.label).toBe('Anna Nowak');
    expect(option.description).toBe('a.nowak · zespół Północ');
  });

  it('no name (or a blank one) — the login is the label and is not repeated below', () => {
    for (const name of [null, '  ']) {
      const option = plannerOption(planner({ name }), TEXTS);
      expect(option.label).toBe('a.nowak');
      expect(option.description).toBe('zespół Północ');
    }
  });

  it('no team → «bez zespołu»', () => {
    expect(plannerOption(planner({ team: null }), TEXTS).description).toBe('a.nowak · bez zespołu');
  });

  it('an INACTIVE team → «bez zespołu», not its name (SS8)', () => {
    const option = plannerOption(planner({ team: { ...NORTH, active: false } }), TEXTS);
    expect(option.description).toBe('a.nowak · bez zespołu');
  });

  it('a row that carries no team at all — the login alone (or nothing)', () => {
    const { team: _team, ...withoutTeam } = planner();
    void _team;
    expect(plannerOption(withoutTeam, TEXTS).description).toBe('a.nowak');
    expect(plannerOption({ ...withoutTeam, name: null }, TEXTS)).not.toHaveProperty('description');
  });

  it('a leader gets the «Lider» badge; nobody else', () => {
    expect(plannerOption(planner({ lider: true }), TEXTS).badge).toBe(LIDER);
    expect(plannerOption(planner(), TEXTS)).not.toHaveProperty('badge');
  });

  it('never pinned, never disabled, no keywords', () => {
    const option = plannerOption(planner({ lider: true }), TEXTS);
    expect(option.pinned).toBeUndefined();
    expect(option.disabledReason).toBeUndefined();
    expect(option.keywords).toBeUndefined();
  });
});

describe('plannerOption — what the search finds (§26.13)', () => {
  it.each([
    ['the name without diacritics', 'nowak anna'],
    ['the login', 'a.nowak'],
    ['the glued login', 'anowak'],
    ['the team', 'polnoc'],
    ['name + team', 'anna północ'],
  ])('%s — «%s»', (_name, query) => {
    expect(searchSelectOptionMatches(plannerOption(planner(), TEXTS), query)).toBe(true);
  });

  it('an inactive team is not found by its name (the line says «bez zespołu»)', () => {
    const option = plannerOption(planner({ team: { ...NORTH, active: false } }), TEXTS);
    expect(searchSelectOptionMatches(option, 'polnoc')).toBe(false);
    expect(searchSelectOptionMatches(option, 'bez zespolu')).toBe(true);
  });

  it('not the badge text', () => {
    expect(searchSelectOptionMatches(plannerOption(planner({ lider: true }), TEXTS), 'lider')).toBe(false);
  });
});

describe('plannerOptions', () => {
  it('keeps the api order — no sorting, also when filtered', () => {
    const list = [
      planner({ id: 'z', login: 'z.zielinski', name: 'Zenon Zieliński' }),
      planner({ id: 'a', login: 'a.adamska', name: 'Alicja Adamska', team: null }),
      planner({ id: 'm', login: 'm.malinowski', name: 'Marek Malinowski' }),
    ];
    const options = plannerOptions(list, TEXTS);
    expect(options.map((o) => o.value)).toEqual(['z', 'a', 'm']);
    expect(filterSearchSelectOptions(options, 'północ').map((o) => o.value)).toEqual(['z', 'm']);
  });

  it('an empty list → no options', () => {
    expect(plannerOptions([], TEXTS)).toEqual([]);
  });
});
