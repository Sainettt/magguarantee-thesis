// docs/14 §7.9.22 B — the staff badges («Brak planisty» / «Brak zespołu») and
// where the modal's one consequence line goes.

import { describe, expect, it } from 'vitest';

import { staffAssignmentBadges } from './vehicleAssignmentBadges';

const PLANNER = '00000000-0000-4000-8000-000000000001';
const TEAM = '00000000-0000-4000-8000-0000000000aa';

describe('staffAssignmentBadges', () => {
  it('both present → no badge, no line', () => {
    expect(staffAssignmentBadges({ plannerId: PLANNER, dispatchTeamId: TEAM })).toEqual({
      noPlanner: false,
      noTeam: false,
      consequenceUnder: null,
    });
  });

  it('no planista → «Brak planisty», the line under it', () => {
    expect(staffAssignmentBadges({ plannerId: null, dispatchTeamId: TEAM })).toEqual({
      noPlanner: true,
      noTeam: false,
      consequenceUnder: 'planner',
    });
  });

  it('no team → «Brak zespołu», the line under it', () => {
    expect(staffAssignmentBadges({ plannerId: PLANNER, dispatchTeamId: null })).toEqual({
      noPlanner: false,
      noTeam: true,
      consequenceUnder: 'team',
    });
  });

  it('neither → both badges, ONE line — under the first (planista)', () => {
    expect(staffAssignmentBadges({ plannerId: null, dispatchTeamId: null })).toEqual({
      noPlanner: true,
      noTeam: true,
      consequenceUnder: 'planner',
    });
  });

  it('an inactive team is a team — the rule reads only the ids (no badge)', () => {
    // The DTO keeps the inactive team's id; nothing here looks at `active`.
    expect(staffAssignmentBadges({ plannerId: PLANNER, dispatchTeamId: TEAM }).noTeam).toBe(false);
  });
});
