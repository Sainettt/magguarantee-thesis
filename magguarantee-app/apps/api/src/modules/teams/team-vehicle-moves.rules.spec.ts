import { plannersEnteringTeam } from './team-vehicle-moves.rules';

describe('plannersEnteringTeam (T2)', () => {
  it('an active team: only those not in the roster before', () => {
    expect(
      plannersEnteringTeam({ wasActive: true, isActive: true, before: ['a', 'b'], after: ['b', 'c'] }),
    ).toEqual(['c']);
  });

  it('removals never enter', () => {
    expect(
      plannersEnteringTeam({ wasActive: true, isActive: true, before: ['a', 'b'], after: [] }),
    ).toEqual([]);
  });

  it('a new team (wasActive=false, before=[]): every listed planista, deduplicated', () => {
    expect(
      plannersEnteringTeam({ wasActive: false, isActive: true, before: [], after: ['a', 'b', 'a'] }),
    ).toEqual(['a', 'b']);
  });

  it('reactivation: every planista of the roster re-enters', () => {
    expect(
      plannersEnteringTeam({ wasActive: false, isActive: true, before: ['a', 'b'], after: ['a', 'b'] }),
    ).toEqual(['a', 'b']);
  });

  it.each([
    ['stays inactive', false],
    ['is deactivated', true],
  ])('a team that %s: nobody enters', (_label, wasActive) => {
    expect(
      plannersEnteringTeam({ wasActive, isActive: false, before: [], after: ['a', 'b'] }),
    ).toEqual([]);
  });
});
