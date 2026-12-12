// Teams T3 (docs/14 §7.9.21) — the viewer's own teams (`me.teams`) and the
// «Zespół» column rule of the dispatcher's «Auta» list.

import { describe, expect, it } from 'vitest';
import type { UserDto } from '@magguarantee/shared';

import { showTeamColumn, viewerTeams } from './viewerTeams';

const A = { id: '00000000-0000-4000-8000-0000000000aa', name: '1.2.2' };
const B = { id: '00000000-0000-4000-8000-0000000000bb', name: '1.2.3' };

describe('viewerTeams', () => {
  it('reads `me.teams` as it is', () => {
    expect(viewerTeams({ teams: [A, B] })).toEqual([A, B]);
    expect(viewerTeams({ teams: [] })).toEqual([]);
  });

  it('no user yet / an api from before T3 (no `teams`) → []', () => {
    expect(viewerTeams(null)).toEqual([]);
    expect(viewerTeams(undefined)).toEqual([]);
    expect(viewerTeams({} as Pick<UserDto, 'teams'>)).toEqual([]);
  });
});

describe('showTeamColumn — «Zespół» only at ≥ 2 teams', () => {
  it('0 teams (or another role) → no column', () => {
    expect(showTeamColumn(viewerTeams({ teams: [] }))).toBe(false);
    expect(showTeamColumn(viewerTeams(null))).toBe(false);
  });

  it('1 team → no column (every row would repeat it)', () => {
    expect(showTeamColumn([A])).toBe(false);
  });

  it('2 and more teams → the column', () => {
    expect(showTeamColumn([A, B])).toBe(true);
    expect(showTeamColumn([A, B, { id: 'c', name: '1.2.4' }])).toBe(true);
  });
});
