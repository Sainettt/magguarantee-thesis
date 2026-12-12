// docs/33 §4.4, decisions 14 / 28 — the break facts read off the `w_trasie`
// snapshots: planned day = Warsaw day of the TRUE-UTC `departureAt`, actual day
// = raw date of the WALL-CLOCK `actualDepartureAt` (docs/19 #16). Fixtures are
// zone-independent (DAYs at UTC midnight, instants with explicit offsets), so
// the suite must hold when the jest run is under `TZ=UTC` (containers) and
// `TZ=Europe/Warsaw` (dev machines) — docs/33 §6, UWAGI #31. Jest sandboxes
// `process.env`, so the zone is set on the command line, not here.
//
// Calendar: anchor Mon 02.11.2026 + 10 Polish working days (11.11 holiday) =
// Tue 17.11; anchor Thu 05.11 + 10 = Fri 20.11 (weekend after the deadline).

import { breakDeadlineDay } from '@magguarantee/shared';

import { delegationBreakFacts, type DelegationBreakInput } from './delegation-break';

function day(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}
function iso(d: Date | null): string | null {
  return d === null ? null : d.toISOString().slice(0, 10);
}

describe('delegationBreakFacts', () => {
  const base = (overrides: Partial<DelegationBreakInput> = {}): DelegationBreakInput => ({
    breakAnchorAt: day('2026-11-02'),
    breakDeadlineAt: breakDeadlineDay(day('2026-11-02'), 10),
    departureAt: new Date('2026-11-17T08:00:00+01:00'),
    actualDepartureAt: new Date('2026-11-17T09:00:00Z'),
    ...overrides,
  });

  it('no snapshots → null (old trip / no anchor)', () => {
    expect(delegationBreakFacts(base({ breakAnchorAt: null, breakDeadlineAt: null }))).toBeNull();
    expect(delegationBreakFacts(base({ breakDeadlineAt: null }))).toBeNull();
  });

  it('planned and actual on the deadline day → in time, 10 of 10', () => {
    const f = delegationBreakFacts(base())!;
    expect(iso(f.deadlineDay)).toBe('2026-11-17');
    expect(iso(f.plannedDepartureDay)).toBe('2026-11-17');
    expect(iso(f.actualDepartureDay)).toBe('2026-11-17');
    expect(f).toMatchObject({
      plannedWorkingDays: 10,
      actualWorkingDays: 10,
      limitWorkingDays: 10,
      plannedPastDeadline: false,
      actualPastDeadline: false,
    });
  });

  it('decision 14: planned in time, actually left the next working day → actual past only', () => {
    const f = delegationBreakFacts(
      base({ actualDepartureAt: new Date('2026-11-18T06:00:00Z') }),
    )!;
    expect(f).toMatchObject({
      plannedPastDeadline: false,
      actualPastDeadline: true,
      actualWorkingDays: 11,
    });
  });

  it('planned after the deadline → planned past (and actual, which cannot be earlier)', () => {
    const f = delegationBreakFacts(
      base({
        departureAt: new Date('2026-11-19T08:00:00+01:00'),
        actualDepartureAt: new Date('2026-11-19T08:00:00Z'),
      }),
    )!;
    expect(f).toMatchObject({
      plannedWorkingDays: 12,
      plannedPastDeadline: true,
      actualPastDeadline: true,
    });
  });

  it('decision 28: a weekend right after a Friday deadline is still in time, Monday is not', () => {
    const anchor = day('2026-11-05');
    const deadline = breakDeadlineDay(anchor, 10);
    expect(iso(deadline)).toBe('2026-11-20');
    const sat = delegationBreakFacts({
      breakAnchorAt: anchor,
      breakDeadlineAt: deadline,
      departureAt: new Date('2026-11-21T07:00:00+01:00'),
      actualDepartureAt: new Date('2026-11-21T07:00:00Z'),
    })!;
    expect(sat).toMatchObject({ plannedPastDeadline: false, actualPastDeadline: false });
    const mon = delegationBreakFacts({
      breakAnchorAt: anchor,
      breakDeadlineAt: deadline,
      departureAt: new Date('2026-11-23T07:00:00+01:00'),
      actualDepartureAt: new Date('2026-11-23T07:00:00Z'),
    })!;
    expect(mon).toMatchObject({ plannedPastDeadline: true, actualPastDeadline: true });
  });

  it('night times (docs/19 #16): planned 00:30 CET = previous UTC day, actual wall-clock 23:30', () => {
    const f = delegationBreakFacts(
      base({
        // Wed 18.11 00:30 CET is 17.11 23:30Z — the planned Warsaw day is 18.11.
        departureAt: new Date('2026-11-17T23:30:00Z'),
        // Wall-clock Tue 17.11 23:30 labelled Z — its day is 17.11.
        actualDepartureAt: new Date('2026-11-17T23:30:00Z'),
      }),
    )!;
    expect(iso(f.plannedDepartureDay)).toBe('2026-11-18');
    expect(iso(f.actualDepartureDay)).toBe('2026-11-17');
    expect(f.plannedPastDeadline).toBe(true);
    expect(f.actualPastDeadline).toBe(false);
  });

  it('limit is read off the snapshots (12-day env at snapshot time → 12)', () => {
    const f = delegationBreakFacts(
      base({ breakDeadlineAt: breakDeadlineDay(day('2026-11-02'), 12) }),
    )!;
    expect(f.limitWorkingDays).toBe(12);
    expect(iso(f.deadlineDay)).toBe('2026-11-19');
  });

  it('no actual departure yet → actual fields null, planned ones computed', () => {
    const f = delegationBreakFacts(base({ actualDepartureAt: null }))!;
    expect(f.actualDepartureDay).toBeNull();
    expect(f.actualWorkingDays).toBeNull();
    expect(f.actualPastDeadline).toBeNull();
    expect(f.plannedPastDeadline).toBe(false);
  });
});
